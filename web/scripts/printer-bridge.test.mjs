import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import crypto from "node:crypto";

import {
  classifyNetworkInterface,
  createBridgeServer,
  isAllowedLanHost,
} from "../public/bladelab-bridge.mjs";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeWsFrame(opcode, payload, mask) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8");
  const len = buf.length;
  const headerLen = (len >= 126 ? 4 : 2) + (mask ? 4 : 0);
  const out = Buffer.allocUnsafe(headerLen + len);
  out[0] = 0x80 | opcode;
  let offset = 2;
  if (len < 126) {
    out[1] = (mask ? 0x80 : 0) | len;
  } else {
    out[1] = (mask ? 0x80 : 0) | 126;
    out.writeUInt16BE(len, 2);
    offset = 4;
  }
  if (mask) {
    const key = crypto.randomBytes(4);
    key.copy(out, offset);
    offset += 4;
    for (let i = 0; i < len; i++) {
      out[offset + i] = buf[i] ^ key[i & 3];
    }
  } else {
    buf.copy(out, offset);
  }
  return out;
}

function attachWsDecoder(socket, onMessage) {
  let buf = Buffer.alloc(0);
  socket.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      }
      const maskOff = off;
      if (masked) off += 4;
      if (buf.length < off + len) return;
      const payload = Buffer.from(buf.subarray(off, off + len));
      if (masked) {
        const key = buf.subarray(maskOff, maskOff + 4);
        for (let i = 0; i < payload.length; i++) payload[i] ^= key[i & 3];
      }
      buf = buf.subarray(off + len);
      if (opcode === 0x01) {
        onMessage(payload.toString("utf8"));
      }
    }
  });
}

function openTestWsClient(port, reqPath) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString("base64");
    const socket = net.connect({ host: "127.0.0.1", port }, () => {
      socket.write(
        [
          `GET ${reqPath} HTTP/1.1`,
          `Host: 127.0.0.1:${port}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Key: ${key}`,
          "Sec-WebSocket-Version: 13",
          "",
          "",
        ].join("\r\n"),
      );
    });

    let headerBuf = Buffer.alloc(0);
    const messages = [];
    const waiters = [];
    let handshaken = false;

    const onData = (chunk) => {
      if (handshaken) return;
      headerBuf = Buffer.concat([headerBuf, chunk]);
      const idx = headerBuf.indexOf("\r\n\r\n");
      if (idx === -1) return;
      const head = headerBuf.subarray(0, idx).toString("latin1");
      const rest = headerBuf.subarray(idx + 4);
      if (!head.includes("101")) {
        socket.destroy();
        reject(new Error(`WS handshake rejected: ${head.split("\r\n")[0]}`));
        return;
      }
      handshaken = true;
      socket.removeListener("data", onData);
      attachWsDecoder(socket, (msg) => {
        if (waiters.length > 0) {
          waiters.shift()(msg);
        } else {
          messages.push(msg);
        }
      });
      if (rest.length > 0) socket.emit("data", rest);

      resolve({
        sendText(str) {
          socket.write(encodeWsFrame(0x01, str, true));
        },
        nextMessage() {
          if (messages.length > 0) return Promise.resolve(messages.shift());
          return new Promise((res) => waiters.push(res));
        },
        close() {
          socket.destroy();
        },
      });
    };

    socket.on("data", onData);
    socket.on("error", reject);
  });
}

test("Bridge SSRF guard strictly allows LAN/localhost/.local and rejects public targets", () => {
  for (const ok of [
    "127.0.0.1",
    "localhost",
    "192.168.1.50",
    "10.0.4.22",
    "172.16.0.1",
    "172.31.255.254",
    "169.254.10.20",
    "k1max.local",
    "creality-v3.local",
  ]) {
    assert.equal(isAllowedLanHost(ok), true, `Expected LAN host allowed: ${ok}`);
  }

  for (const bad of [
    "",
    "8.8.8.8",
    "1.1.1.1",
    "172.32.0.1",
    "192.169.1.1",
    "169.254.169.254",
    "example.com",
    "evil.local.attacker.com",
    "192.168.1.50/foo",
  ]) {
    assert.equal(isAllowedLanHost(bad), false, `Expected public/invalid host blocked: ${bad}`);
  }
});

test("Local LAN Bridge relays Moonraker HTTP/WS, Stock Creality WS/Upload, Camera MJPEG & strips UI frame headers", async () => {
  const token = "bridge-secret-123";

  // 1. Mock Moonraker + Fluidd UI + Camera HTTP/WS server
  const mockMoonraker = http.createServer((req, res) => {
    if (req.url === "/server/info") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ result: { klippy_state: "ready", api_version: [1, 4, 0] } }));
      return;
    }
    if (req.url === "/server/files/upload" && req.method === "POST") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, received_len: body.length }));
      });
      return;
    }
    if (req.url === "/cam.mjpeg") {
      res.writeHead(200, {
        "Content-Type": "multipart/x-mixed-replace; boundary=frame",
      });
      res.write("--frame\r\nContent-Type: image/jpeg\r\n\r\nFAKEJPEG1\r\n");
      setTimeout(() => {
        res.end("--frame\r\nContent-Type: image/jpeg\r\n\r\nFAKEJPEG2\r\n");
      }, 30);
      return;
    }
    if (req.url === "/ui/") {
      res.writeHead(200, {
        "Content-Type": "text/html",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none';",
      });
      res.end("<h1>Mock Fluidd UI</h1>");
      return;
    }
    res.writeHead(404);
    res.end();
  });

  mockMoonraker.on("upgrade", (req, socket) => {
    const accept = crypto
      .createHash("sha1")
      .update(req.headers["sec-websocket-key"] + WS_GUID)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    attachWsDecoder(socket, (raw) => {
      const msg = JSON.parse(raw);
      socket.write(
        encodeWsFrame(
          0x01,
          JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { echoed_method: msg.method } }),
          false,
        ),
      );
    });
  });

  // 2. Mock Stock Creality :9999 WS + :80 upload server
  const mockCreality = http.createServer((req, res) => {
    if (req.url?.startsWith("/upload/")) {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ uploaded: req.url, bytes: Buffer.concat(chunks).length }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  mockCreality.on("upgrade", (req, socket) => {
    const accept = crypto
      .createHash("sha1")
      .update(req.headers["sec-websocket-key"] + WS_GUID)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.write(
      encodeWsFrame(
        0x01,
        JSON.stringify({ model: "Creality K1C", nozzleTemp: 215.5, bedTemp0: 60.0 }),
        false,
      ),
    );
    attachWsDecoder(socket, (raw) => {
      const pkt = JSON.parse(raw);
      if (pkt.params?.gcodeCmd) {
        socket.write(
          encodeWsFrame(
            0x01,
            JSON.stringify({ gcodeCmdResp: `ok:${pkt.params.gcodeCmd}` }),
            false,
          ),
        );
      }
    });
  });

  await new Promise((r) => mockMoonraker.listen(0, "127.0.0.1", r));
  await new Promise((r) => mockCreality.listen(0, "127.0.0.1", r));
  const mPort = mockMoonraker.address().port;
  const cPort = mockCreality.address().port;

  const bridge = createBridgeServer({ host: "127.0.0.1", port: 0, token });
  await new Promise((r) => bridge.listen(0, "127.0.0.1", r));
  const bPort = bridge.address().port;
  const baseUrl = `http://127.0.0.1:${bPort}`;

  const openSockets = new Set();
  for (const srv of [mockMoonraker, mockCreality, bridge]) {
    srv.on("connection", (sock) => {
      openSockets.add(sock);
      sock.on("close", () => openSockets.delete(sock));
    });
    srv.on("upgrade", (_req, sock) => {
      openSockets.add(sock);
      sock.on("close", () => openSockets.delete(sock));
    });
  }

  try {
    // A. OPTIONS PNA + CORS preflight
    const optRes = await fetch(`${baseUrl}/bridge/health`, {
      method: "OPTIONS",
      headers: { Origin: "https://pannawat2008.github.io" },
    });
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers.get("access-control-allow-private-network"), "true");
    assert.equal(optRes.headers.get("access-control-allow-origin"), "https://pannawat2008.github.io");

    // B. Token auth enforcement
    const unauth = await fetch(`${baseUrl}/bridge/health`);
    assert.equal(unauth.status, 401);

    const healthRes = await fetch(`${baseUrl}/bridge/health`, {
      headers: { "X-BladeLab-Bridge-Token": token },
    });
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.auth_required, true);

    // C. SSRF guard blocks public IP
    const ssrfRes = await fetch(
      `${baseUrl}/bridge/moonraker/http?host=8.8.8.8&port=7125&path=/server/info`,
      { headers: { "X-BladeLab-Bridge-Token": token } },
    );
    assert.equal(ssrfRes.status, 403);

    // D. Moonraker HTTP + upload proxy
    const infoRes = await fetch(
      `${baseUrl}/bridge/moonraker/http?host=127.0.0.1&port=${mPort}&path=/server/info`,
      { headers: { "X-BladeLab-Bridge-Token": token } },
    );
    assert.equal(infoRes.status, 200);
    assert.equal((await infoRes.json()).result.klippy_state, "ready");

    const upRes = await fetch(
      `${baseUrl}/bridge/moonraker/http?host=127.0.0.1&port=${mPort}&path=/server/files/upload`,
      {
        method: "POST",
        headers: {
          "X-BladeLab-Bridge-Token": token,
          "Content-Type": "text/plain",
        },
        body: "G28\nG1 X10",
      },
    );
    assert.equal(upRes.status, 201);
    assert.equal((await upRes.json()).ok, true);

    // E. Moonraker bidirectional WebSocket relay
    const mWs = await openTestWsClient(
      bPort,
      `/bridge/moonraker/ws?host=127.0.0.1&port=${mPort}&path=/websocket&bridge_token=${token}`,
    );
    mWs.sendText(JSON.stringify({ jsonrpc: "2.0", method: "server.info", id: 42 }));
    const mReply = JSON.parse(await mWs.nextMessage());
    assert.equal(mReply.id, 42);
    assert.equal(mReply.result.echoed_method, "server.info");
    mWs.close();

    // F. Stock Creality WebSocket telemetry + gcodeCmd + upload relay
    const cWs = await openTestWsClient(
      bPort,
      `/bridge/creality/ws?host=127.0.0.1&port=${cPort}&bridge_token=${token}`,
    );
    const initialPkt = JSON.parse(await cWs.nextMessage());
    assert.equal(initialPkt.model, "Creality K1C");
    assert.equal(initialPkt.nozzleTemp, 215.5);
    cWs.sendText(JSON.stringify({ method: "set", params: { gcodeCmd: "M105" } }));
    const cmdReply = JSON.parse(await cWs.nextMessage());
    assert.equal(cmdReply.gcodeCmdResp, "ok:M105");
    cWs.close();

    const cUpRes = await fetch(
      `${baseUrl}/bridge/creality/upload?host=127.0.0.1&port=${cPort}&filename=test_blade.gcode`,
      {
        method: "POST",
        headers: { "X-BladeLab-Bridge-Token": token },
        body: "; gcode\nG28\n",
      },
    );
    assert.equal(cUpRes.status, 200);
    const cUpJson = await cUpRes.json();
    assert.equal(cUpJson.uploaded, "/upload/test_blade.gcode");

    // G. Camera MJPEG stream relay
    const camTarget = encodeURIComponent(`http://127.0.0.1:${mPort}/cam.mjpeg`);
    const camRes = await fetch(`${baseUrl}/bridge/camera?url=${camTarget}`, {
      headers: { "X-BladeLab-Bridge-Token": token },
    });
    assert.equal(camRes.status, 200);
    const camBody = await camRes.text();
    assert.ok(camBody.includes("FAKEJPEG1") && camBody.includes("FAKEJPEG2"));

    // H. UI proxy strips X-Frame-Options and frame-ancestors
    const uiRes = await fetch(`${baseUrl}/bridge/ui/127.0.0.1/${mPort}/ui/`, {
      headers: { "X-BladeLab-Bridge-Token": token },
    });
    assert.equal(uiRes.status, 200);
    assert.equal(uiRes.headers.get("x-frame-options"), null);
    const csp = uiRes.headers.get("content-security-policy") || "";
    assert.ok(!csp.toLowerCase().includes("frame-ancestors"));

    // I. Wi-Fi & LAN discovery upgrades: NIC classifier, /bridge/networks, /bridge/probe, /bridge/discover/stream
    assert.equal(classifyNetworkInterface("Wi-Fi"), "wifi");
    assert.equal(classifyNetworkInterface("vEthernet (WSL)"), "virtual");
    assert.equal(classifyNetworkInterface("Ethernet"), "ethernet");

    const netRes = await fetch(`${baseUrl}/bridge/networks`, {
      headers: { "X-BladeLab-Bridge-Token": token },
    });
    assert.equal(netRes.status, 200);
    const netJson = await netRes.json();
    assert.ok(Array.isArray(netJson.networks));

    const blockedProbeRes = await fetch(`${baseUrl}/bridge/probe?host=8.8.8.8`, {
      headers: { "X-BladeLab-Bridge-Token": token },
    });
    assert.equal(blockedProbeRes.status, 403);

    const localProbeRes = await fetch(`${baseUrl}/bridge/probe?host=127.0.0.1`, {
      headers: { "X-BladeLab-Bridge-Token": token },
    });
    assert.equal(localProbeRes.status, 200);
    const localProbeJson = await localProbeRes.json();
    assert.ok(Array.isArray(localProbeJson.printers));

    const streamRes = await fetch(`${baseUrl}/bridge/discover/stream?subnet=127.0.0&max_host=2`, {
      headers: { "X-BladeLab-Bridge-Token": token },
    });
    assert.equal(streamRes.status, 200);
    assert.ok((streamRes.headers.get("content-type") || "").includes("text/event-stream"));
    assert.equal(streamRes.headers.get("access-control-allow-private-network"), "true");
    const streamBody = await streamRes.text();
    assert.ok(streamBody.includes("event: start"));
    assert.ok(streamBody.includes("event: progress"));
    assert.ok(streamBody.includes("event: done"));
  } finally {
    for (const sock of openSockets) {
      try {
        sock.destroy();
      } catch {}
    }
    bridge.closeAllConnections?.();
    mockMoonraker.closeAllConnections?.();
    mockCreality.closeAllConnections?.();
    bridge.close();
    mockMoonraker.close();
    mockCreality.close();
  }
});
