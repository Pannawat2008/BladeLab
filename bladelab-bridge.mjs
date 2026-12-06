#!/usr/bin/env node
/**
 * BladeLab Local LAN Printer Bridge (Zero-Dependency Node.js 18+ ESM)
 *
 * Allows BladeLab on HTTPS GitHub Pages (https://pannawat2008.github.io/BladeLab/)
 * to securely communicate with LAN Klipper/Moonraker printers and stock unrooted
 * Creality Klipper printers (K1/K1C/K1 Max/K2 Plus/Ender-3 V3) over localhost
 * with CORS + Chrome Private Network Access headers and strict LAN-only SSRF guards.
 *
 * Usage:
 *   node bladelab-bridge.mjs
 *   node bladelab-bridge.mjs --port 7135 --token mysecret
 *   node bladelab-bridge.mjs --slicer "C:\Program Files\OrcaSlicer\orca-slicer.exe"
 */

import http from "node:http";
import net from "node:net";
import dgram from "node:dgram";
import crypto from "node:crypto";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";

export const BRIDGE_VERSION = "1.1.0";
export const DEFAULT_BRIDGE_PORT = 7135;
export const DEFAULT_BRIDGE_HOST = "127.0.0.1";
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_SLICE_BYTES = 50 * 1024 * 1024;

/**
 * Checks whether a hostname or IP belongs strictly to localhost or a private LAN.
 * Prevents SSRF against public internet hosts or cloud metadata endpoints outside link-local.
 */
export function isAllowedLanHost(rawHost) {
  if (typeof rawHost !== "string") return false;
  let host = rawHost.trim().toLowerCase();
  if (!host) return false;
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  if (host === "localhost") return true;
  if (host === "::1") return true;
  if (host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
    return /^[0-9a-f:]+$/.test(host);
  }

  // mDNS .local hostnames only (no slashes, spaces, or public TLDs)
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.local$/.test(host)) {
    return true;
  }

  // Strict IPv4 validation
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4) return false;
  const octets = [Number(ipv4[1]), Number(ipv4[2]), Number(ipv4[3]), Number(ipv4[4])];
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;

  const [a, b] = octets;
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 10) return true; // 10.0.0.0/8 private
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 169 && b === 254 && !(octets[2] === 169 && octets[3] === 254)) return true; // link-local minus cloud metadata 169.254.169.254
  return false;
}

export function isValidPort(port) {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function parsePort(raw, fallback) {
  if (raw === null || raw === undefined || raw === "") return fallback;
  const n = Number.parseInt(String(raw), 10);
  return isValidPort(n) ? n : null;
}

/**
 * Auto-detects locally installed OrcaSlicer or PrusaSlicer CLI binaries.
 */
export function detectLocalSlicers(explicitSlicerPath) {
  const found = [];
  const seen = new Set();
  const addCandidate = (id, name, binPath) => {
    if (!binPath || seen.has(binPath)) return;
    try {
      if (fs.existsSync(binPath) && fs.statSync(binPath).isFile()) {
        seen.add(binPath);
        found.push({ id, name, path: binPath });
      }
    } catch {
      // Ignore permission/stat errors
    }
  };

  if (explicitSlicerPath) {
    const base = path.basename(explicitSlicerPath).toLowerCase();
    const isOrca = base.includes("orca");
    addCandidate(
      isOrca ? "orcaslicer" : "prusaslicer",
      isOrca ? "OrcaSlicer (Custom)" : "PrusaSlicer / Slicer (Custom)",
      explicitSlicerPath,
    );
  }

  const platform = process.platform;
  if (platform === "win32") {
    const progFiles = process.env.ProgramFiles || "C:\\Program Files";
    const localApp = process.env.LOCALAPPDATA || "";
    addCandidate("orcaslicer", "OrcaSlicer", path.join(progFiles, "OrcaSlicer", "orca-slicer.exe"));
    if (localApp) {
      addCandidate("orcaslicer", "OrcaSlicer", path.join(localApp, "Programs", "OrcaSlicer", "orca-slicer.exe"));
    }
    addCandidate("prusaslicer", "PrusaSlicer", path.join(progFiles, "Prusa3D", "PrusaSlicer", "prusa-slicer-console.exe"));
    addCandidate("prusaslicer", "PrusaSlicer", path.join(progFiles, "Prusa3D", "PrusaSlicer", "prusa-slicer.exe"));
  } else if (platform === "darwin") {
    addCandidate("orcaslicer", "OrcaSlicer", "/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer");
    addCandidate("prusaslicer", "PrusaSlicer", "/Applications/PrusaSlicer.app/Contents/MacOS/PrusaSlicer");
  } else {
    for (const dir of ["/usr/bin", "/usr/local/bin", path.join(os.homedir(), ".local", "bin")]) {
      addCandidate("orcaslicer", "OrcaSlicer", path.join(dir, "orca-slicer"));
      addCandidate("prusaslicer", "PrusaSlicer", path.join(dir, "prusa-slicer"));
    }
  }
  return found;
}

function buildCorsHeaders(req) {
  const origin = req.headers.origin;
  return {
    "Access-Control-Allow-Origin": origin ? String(origin) : "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, X-Api-Key, X-BladeLab-Bridge-Token, X-Slice-Filename",
    "Access-Control-Expose-Headers": "X-Slice-Filename, Content-Disposition",
    "Access-Control-Allow-Private-Network": "true",
    Vary: "Origin",
  };
}

function sendJson(req, res, statusCode, payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(statusCode, {
    ...buildCorsHeaders(req),
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(body.length),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readRequestBody(req, maxBytes = MAX_SLICE_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error(`Payload exceeds ${maxBytes} bytes limit`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// ---------------------------------------------------------------------------
// Minimal Zero-Dependency RFC 6455 WebSocket Frame Codec & Bidirectional Relay
// ---------------------------------------------------------------------------

function encodeWsFrame(opcode, payload, mask) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || "");
  const len = buf.length;
  let headerLen = 2;
  if (len >= 126 && len <= 65535) headerLen += 2;
  else if (len > 65535) headerLen += 8;
  if (mask) headerLen += 4;

  const out = Buffer.allocUnsafe(headerLen + len);
  out[0] = 0x80 | (opcode & 0x0f); // FIN=1
  let offset = 2;
  if (len < 126) {
    out[1] = (mask ? 0x80 : 0) | len;
  } else if (len <= 65535) {
    out[1] = (mask ? 0x80 : 0) | 126;
    out.writeUInt16BE(len, 2);
    offset = 4;
  } else {
    out[1] = (mask ? 0x80 : 0) | 127;
    out.writeBigUInt64BE(BigInt(len), 2);
    offset = 10;
  }

  if (mask) {
    const maskKey = crypto.randomBytes(4);
    maskKey.copy(out, offset);
    offset += 4;
    for (let i = 0; i < len; i++) {
      out[offset + i] = buf[i] ^ maskKey[i & 3];
    }
  } else {
    buf.copy(out, offset);
  }
  return out;
}

class WsFrameParser {
  constructor(onFrame) {
    this.buffer = Buffer.alloc(0);
    this.onFrame = onFrame;
    this.fragOpcode = null;
    this.fragChunks = [];
  }

  push(chunk) {
    if (!chunk || chunk.length === 0) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const big = this.buffer.readBigUInt64BE(2);
        if (big > BigInt(32 * 1024 * 1024)) {
          throw new Error("WebSocket frame too large");
        }
        payloadLen = Number(big);
        offset = 10;
      }

      const maskOffset = offset;
      if (masked) offset += 4;
      if (this.buffer.length < offset + payloadLen) return;

      let payload = Buffer.from(this.buffer.subarray(offset, offset + payloadLen));
      if (masked) {
        const key = this.buffer.subarray(maskOffset, maskOffset + 4);
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= key[i & 3];
        }
      }
      this.buffer = this.buffer.subarray(offset + payloadLen);

      // Control frames (ping/pong/close) can be interleaved between fragmented data frames
      if (opcode >= 0x08) {
        this.onFrame(opcode, payload);
        continue;
      }

      if (opcode !== 0x00 && !fin) {
        this.fragOpcode = opcode;
        this.fragChunks = [payload];
      } else if (opcode === 0x00) {
        this.fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragChunks);
          const resolvedOp = this.fragOpcode ?? 0x01;
          this.fragOpcode = null;
          this.fragChunks = [];
          this.onFrame(resolvedOp, full);
        }
      } else {
        this.onFrame(opcode, payload);
      }
    }
  }
}

function openUpstreamWebSocket({ host, port, wsPath, browserSocket, browserHead, acceptKey }) {
  const wsKey = crypto.randomBytes(16).toString("base64");
  const expectedAccept = crypto.createHash("sha1").update(wsKey + WS_GUID).digest("base64");

  const upstream = net.connect({ host, port });
  let handshakeDone = false;
  let headerBuf = Buffer.alloc(0);
  let closed = false;

  const teardown = (failStatus = "") => {
    if (closed) return;
    closed = true;
    if (!handshakeDone && failStatus) {
      try {
        browserSocket.write(`HTTP/1.1 ${failStatus}\r\n\r\n`);
      } catch {}
    }
    try {
      browserSocket.destroy();
    } catch {}
    try {
      upstream.destroy();
    } catch {}
  };

  const browserParser = new WsFrameParser((opcode, payload) => {
    if (!handshakeDone || closed) return;
    if (opcode === 0x08) {
      upstream.write(encodeWsFrame(0x08, payload, true));
      teardown();
    } else if (opcode === 0x09) {
      browserSocket.write(encodeWsFrame(0x0a, payload, false));
    } else if (opcode === 0x01 || opcode === 0x02) {
      upstream.write(encodeWsFrame(opcode, payload, true));
    }
  });

  const upstreamParser = new WsFrameParser((opcode, payload) => {
    if (closed) return;
    if (opcode === 0x08) {
      browserSocket.write(encodeWsFrame(0x08, payload, false));
      teardown();
    } else if (opcode === 0x09) {
      upstream.write(encodeWsFrame(0x0a, payload, true));
    } else if (opcode === 0x01 || opcode === 0x02) {
      browserSocket.write(encodeWsFrame(opcode, payload, false));
    }
  });

  upstream.on("connect", () => {
    const reqLines = [
      `GET ${wsPath} HTTP/1.1`,
      `Host: ${host}:${port}`,
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Key: ${wsKey}`,
      "Sec-WebSocket-Version: 13",
      "",
      "",
    ];
    upstream.write(reqLines.join("\r\n"));
  });

  upstream.on("data", (chunk) => {
    if (closed) return;
    if (!handshakeDone) {
      headerBuf = Buffer.concat([headerBuf, chunk]);
      const idx = headerBuf.indexOf("\r\n\r\n");
      if (idx === -1) {
        if (headerBuf.length > 16384) teardown("502 Bad Gateway");
        return;
      }
      const headText = headerBuf.subarray(0, idx).toString("latin1");
      const rest = headerBuf.subarray(idx + 4);
      headerBuf = Buffer.alloc(0);

      const lines = headText.split("\r\n");
      const statusLine = lines[0] || "";
      if (!statusLine.includes("101")) {
        teardown("502 Bad Gateway");
        return;
      }
      let acceptHeader = "";
      for (let i = 1; i < lines.length; i++) {
        const colon = lines[i].indexOf(":");
        if (colon > 0 && lines[i].slice(0, colon).trim().toLowerCase() === "sec-websocket-accept") {
          acceptHeader = lines[i].slice(colon + 1).trim();
        }
      }
      if (acceptHeader !== expectedAccept) {
        teardown("502 Bad Gateway");
        return;
      }

      handshakeDone = true;
      browserSocket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${acceptKey}`,
          "",
          "",
        ].join("\r\n"),
      );

      if (browserHead && browserHead.length > 0) {
        try {
          browserParser.push(browserHead);
        } catch {
          teardown();
          return;
        }
      }
      if (rest.length > 0) {
        try {
          upstreamParser.push(rest);
        } catch {
          teardown();
          return;
        }
      }
      return;
    }

    try {
      upstreamParser.push(chunk);
    } catch {
      teardown();
    }
  });

  browserSocket.on("data", (chunk) => {
    if (closed) return;
    try {
      browserParser.push(chunk);
    } catch {
      teardown();
    }
  });

  upstream.on("error", () => teardown("502 Bad Gateway"));
  upstream.on("end", () => teardown());
  upstream.on("close", () => teardown());
  browserSocket.on("error", () => teardown());
  browserSocket.on("end", () => teardown());
  browserSocket.on("close", () => teardown());
}

// ---------------------------------------------------------------------------
// Wi-Fi / LAN Adapter Classification, mDNS/UDP & Rich Fingerprinting
// ---------------------------------------------------------------------------

/**
 * Classifies an OS network interface name so Wi-Fi & Ethernet are scanned before
 * virtual adapters (WSL, Hyper-V, Docker, VMware, VPNs).
 */
export function classifyNetworkInterface(name) {
  const n = String(name || "").toLowerCase();
  if (
    /wsl|docker|vethernet|hyper-v|vmware|vmnet|virtualbox|vbox|tailscale|zerotier|hamachi|utun|\btun\d*|\btap\d*|br-|veth|loopback/.test(
      n,
    )
  ) {
    return "virtual";
  }
  if (/wi-?fi|wlan|wireless|airport|wlp|wlx/.test(n)) {
    return "wifi";
  }
  if (/ethernet|\beth\d*|\ben\d+|\benp\d|\beno\d/.test(n)) {
    return "ethernet";
  }
  return "other";
}

export function listLocalNetworks() {
  const ifaces = os.networkInterfaces();
  const orderWeight = { wifi: 0, ethernet: 1, other: 2, virtual: 3 };
  const raw = [];
  const seenSubnets = new Set();

  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    const kind = classifyNetworkInterface(name);
    for (const addr of list) {
      if (addr.family !== "IPv4" || addr.internal) continue;
      const parts = addr.address.split(".");
      if (parts.length !== 4) continue;
      const subnet = `${parts[0]}.${parts[1]}.${parts[2]}`;
      if (seenSubnets.has(`${name}:${subnet}`)) continue;
      seenSubnets.add(`${name}:${subnet}`);
      raw.push({
        name,
        ip: addr.address,
        subnet,
        kind,
        recommended: false,
      });
    }
  }

  raw.sort((a, b) => orderWeight[a.kind] - orderWeight[b.kind] || a.name.localeCompare(b.name));
  const firstReal = raw.find((n) => n.kind !== "virtual") || raw[0];
  if (firstReal) firstReal.recommended = true;
  return raw;
}

function buildMdnsPtrQuery(serviceName) {
  const labels = serviceName.split(".").filter(Boolean);
  const nameLen = labels.reduce((s, l) => s + 1 + Buffer.byteLength(l, "ascii"), 1);
  const buf = Buffer.alloc(12 + nameLen + 4);
  buf.writeUInt16BE(0, 0); // Transaction ID 0 for mDNS
  buf.writeUInt16BE(0, 2); // Standard query
  buf.writeUInt16BE(1, 4); // QDCOUNT = 1
  let off = 12;
  for (const label of labels) {
    const lb = Buffer.from(label, "ascii");
    buf[off++] = lb.length;
    lb.copy(buf, off);
    off += lb.length;
  }
  buf[off++] = 0;
  buf.writeUInt16BE(12, off); // QTYPE = PTR (12)
  buf.writeUInt16BE(1, off + 2); // QCLASS = IN (1)
  return buf;
}

/**
 * Best-effort UDP multicast (mDNS 224.0.0.251:5353) + Creality broadcast (:2022) probe.
 * Never throws if OS/firewall blocks UDP.
 */
async function discoverViaUdp(broadcastSubnets = [], timeoutMs = 850) {
  const foundHosts = new Map(); // ip -> source ("mdns" | "udp")
  await new Promise((resolve) => {
    let settled = false;
    let sock = null;
    let timer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        sock?.close();
      } catch {}
      resolve();
    };

    try {
      sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
      sock.on("error", () => finish());
      sock.on("message", (_msg, rinfo) => {
        if (rinfo?.address && isAllowedLanHost(rinfo.address)) {
          const src = rinfo.port === 5353 ? "mdns" : "udp";
          if (!foundHosts.has(rinfo.address)) {
            foundHosts.set(rinfo.address, src);
          }
        }
      });

      sock.bind(0, "0.0.0.0", () => {
        try {
          sock.setBroadcast(true);
          sock.setMulticastTTL(2);
          for (const svc of ["_moonraker._tcp.local", "_octoprint._tcp.local", "_http._tcp.local"]) {
            const pkt = buildMdnsPtrQuery(svc);
            sock.send(pkt, 5353, "224.0.0.251", () => {});
          }
          const crealityProbe = Buffer.from("creality_discover");
          sock.send(crealityProbe, 2022, "255.255.255.255", () => {});
          for (const sub of broadcastSubnets) {
            if (/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(sub)) {
              sock.send(crealityProbe, 2022, `${sub}.255`, () => {});
            }
          }
        } catch {
          // Ignore send errors
        }
      });

      timer = setTimeout(finish, timeoutMs);
    } catch {
      finish();
    }
  });
  return foundHosts;
}

function probeTcp(host, port, timeoutMs = 350) {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = net.connect({ host, port });
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok ? Math.max(1, Date.now() - start) : null);
    };
    socket.setTimeout(timeoutMs);
    socket.on("connect", () => done(true));
    socket.on("timeout", () => done(false));
    socket.on("error", () => done(false));
  });
}

function probeHttpJson(host, port, reqPath, timeoutMs = 550) {
  return new Promise((resolve) => {
    const req = http.get({ host, port, path: reqPath, timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        resolve(null);
        return;
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          resolve(null);
        }
      });
    });
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.on("error", () => resolve(null));
  });
}

function peekCrealityWs(host, port, timeoutMs = 700) {
  return new Promise((resolve) => {
    const wsKey = crypto.randomBytes(16).toString("base64");
    const socket = net.connect({ host, port });
    let settled = false;
    let handshakeDone = false;
    let headerBuf = Buffer.alloc(0);
    let timer = null;

    const finish = (val) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        socket.destroy();
      } catch {}
      resolve(val);
    };

    const parser = new WsFrameParser((opcode, payload) => {
      if (opcode !== 0x01) return;
      try {
        const pkt = JSON.parse(payload.toString("utf8"));
        if (pkt && typeof pkt === "object" && (pkt.model || pkt.nozzleTemp !== undefined || pkt.hostname)) {
          finish(pkt);
        }
      } catch {
        // Wait for next JSON packet
      }
    });

    timer = setTimeout(() => finish(null), timeoutMs);
    socket.on("error", () => finish(null));
    socket.on("connect", () => {
      socket.write(
        [
          "GET / HTTP/1.1",
          `Host: ${host}:${port}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Key: ${wsKey}`,
          "Sec-WebSocket-Version: 13",
          "",
          "",
        ].join("\r\n"),
      );
    });

    socket.on("data", (chunk) => {
      if (!handshakeDone) {
        headerBuf = Buffer.concat([headerBuf, chunk]);
        const idx = headerBuf.indexOf("\r\n\r\n");
        if (idx === -1) return;
        const headText = headerBuf.subarray(0, idx).toString("latin1");
        const rest = headerBuf.subarray(idx + 4);
        headerBuf = Buffer.alloc(0);
        if (!headText.includes("101")) {
          finish(null);
          return;
        }
        handshakeDone = true;
        try {
          socket.write(encodeWsFrame(0x01, JSON.stringify({ ModeCode: "heart_beat", msg: "1" }), true));
          if (rest.length > 0) parser.push(rest);
        } catch {
          finish(null);
        }
        return;
      }
      try {
        parser.push(chunk);
      } catch {
        finish(null);
      }
    });
  });
}

/**
 * Probes a single LAN host across Klipper/Moonraker, Rooted Creality, and Stock Creality ports,
 * enriching results with live firmware, model, temperatures, and camera availability.
 */
export async function fingerprintPrinterHost(host, options = {}) {
  const ports = {
    moonraker: options.moonrakerPort ?? 7125,
    fluidd: options.fluiddPort ?? 4408,
    mainsail: options.mainsailPort ?? 4409,
    creality: options.crealityPort ?? 9999,
    camera: options.cameraPort ?? 8080,
    web: options.webPort ?? 80,
  };
  const discoverySource = options.discovery_source || "subnet";
  const timeoutMs = options.timeoutMs ?? 320;

  const [latMoon, latFluidd, latMainsail, latCreality, latCam] = await Promise.all([
    probeTcp(host, ports.moonraker, timeoutMs),
    probeTcp(host, ports.fluidd, timeoutMs),
    probeTcp(host, ports.mainsail, timeoutMs),
    probeTcp(host, ports.creality, timeoutMs),
    probeTcp(host, ports.camera, timeoutMs),
  ]);

  const found = [];
  const hasCamera = latCam !== null;
  const cameraUrl = `http://${host}:${ports.camera}/?action=stream`;

  const queryMoonrakerDetails = async (mPort, isCrealityRooted) => {
    const [info, pInfo, objQuery] = await Promise.all([
      probeHttpJson(host, mPort, "/server/info", 550),
      probeHttpJson(host, mPort, "/printer/info", 550),
      probeHttpJson(host, mPort, "/printer/objects/query?extruder&heater_bed&print_stats", 550),
    ]);
    if (!info?.result) return null;
    const klippy = info.result.klippy_state || "ready";
    const hostname = pInfo?.result?.hostname || "";
    const firmware = pInfo?.result?.software_version || "";
    const st = objQuery?.result?.status || {};
    const nozzleTemp = typeof st.extruder?.temperature === "number" ? Number(st.extruder.temperature.toFixed(1)) : null;
    const bedTemp = typeof st.heater_bed?.temperature === "number" ? Number(st.heater_bed.temperature.toFixed(1)) : null;
    const printState = st.print_stats?.state ? String(st.print_stats.state) : klippy;
    const uiPort = latFluidd !== null ? ports.fluidd : latMainsail !== null ? ports.mainsail : ports.web;
    const displayModel = hostname ? `${hostname}` : isCrealityRooted ? "Creality Rooted Klipper" : "Klipper / Moonraker";

    return {
      host,
      port: mPort,
      protocol: "moonraker",
      label: `${displayModel} (${host}:${mPort})`,
      model: displayModel,
      hostname,
      firmware,
      status_text: String(printState),
      nozzle_temp: nozzleTemp,
      bed_temp: bedTemp,
      has_camera: hasCamera,
      camera_url: cameraUrl,
      web_ui_url: `http://${host}:${uiPort}/`,
      is_creality_rooted: isCrealityRooted,
      latency_ms: latMoon ?? latFluidd ?? latMainsail ?? 1,
      discovery_source: discoverySource,
    };
  };

  if (latMoon !== null) {
    const rec = await queryMoonrakerDetails(ports.moonraker, latFluidd !== null || latCreality !== null);
    if (rec) found.push(rec);
  } else if (latFluidd !== null) {
    const rec = await queryMoonrakerDetails(ports.fluidd, true);
    if (rec) found.push(rec);
  } else if (latMainsail !== null) {
    const rec = await queryMoonrakerDetails(ports.mainsail, true);
    if (rec) found.push(rec);
  }

  if (latCreality !== null && found.length === 0) {
    const pkt = await peekCrealityWs(host, ports.creality, 650);
    const model = pkt?.model ? String(pkt.model) : "Creality Stock Klipper OS";
    const hostname = pkt?.hostname ? String(pkt.hostname) : "";
    const nozzleTemp = typeof pkt?.nozzleTemp === "number" ? Number(pkt.nozzleTemp.toFixed(1)) : null;
    const bedTemp = typeof pkt?.bedTemp0 === "number" ? Number(pkt.bedTemp0.toFixed(1)) : null;
    const stateMap = { 0: "standby", 1: "printing", 2: "complete", 3: "error", 4: "cancelled", 5: "paused" };
    const statusText = typeof pkt?.state === "number" ? stateMap[pkt.state] || "ready" : "ready";
    found.push({
      host,
      port: ports.creality,
      protocol: "creality_stock",
      label: `${model} (${host}:${ports.creality})`,
      model,
      hostname,
      firmware: pkt?.modelVersion ? String(pkt.modelVersion) : "Stock Creality OS",
      status_text: statusText,
      nozzle_temp: nozzleTemp,
      bed_temp: bedTemp,
      has_camera: hasCamera,
      camera_url: cameraUrl,
      web_ui_url: `http://${host}:${ports.web}/`,
      is_creality_rooted: false,
      latency_ms: latCreality,
      discovery_source: discoverySource,
    });
  }

  return found;
}

async function runLanDiscovery({ subnet, maxHost = 254, signal, onStart, onProgress, onDevice } = {}) {
  const networks = listLocalNetworks();
  let targetSubnets = [];
  if (subnet) {
    targetSubnets = [subnet];
  } else {
    const nonVirtual = networks.filter((n) => n.kind !== "virtual");
    const chosen = nonVirtual.length > 0 ? nonVirtual : networks;
    targetSubnets = [...new Set(chosen.map((n) => n.subnet))].slice(0, 2);
  }

  const hosts = [];
  const hostSource = new Map();
  const safeMax = Math.max(1, Math.min(254, maxHost));
  for (const sub of targetSubnets) {
    for (let i = 1; i <= safeMax; i++) {
      const ip = `${sub}.${i}`;
      hosts.push(ip);
      hostSource.set(ip, "subnet");
    }
  }

  onStart?.({ subnets: targetSubnets, total: hosts.length, networks });

  const found = [];
  const seenKeys = new Set();
  const emitFound = (items) => {
    for (const item of items) {
      const key = `${item.protocol}:${item.host}:${item.port}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      found.push(item);
      onDevice?.(item);
    }
  };

  // Phase 1: Fast UDP mDNS & Creality broadcast discovery
  if (!subnet && !signal?.aborted) {
    onProgress?.({ scanned: 0, total: hosts.length, pct: 2, subnet: targetSubnets[0] || "", phase: "mDNS & Creality UDP" });
    const udpMap = await discoverViaUdp(targetSubnets, 750);
    if (udpMap.size > 0 && !signal?.aborted) {
      await Promise.all(
        [...udpMap.entries()].map(async ([ip, src]) => {
          hostSource.set(ip, src);
          const items = await fingerprintPrinterHost(ip, { discovery_source: src });
          emitFound(items);
        }),
      );
    }
  }

  // Phase 2: Bounded TCP + HTTP/WS subnet sweep
  let cursor = 0;
  let scanned = 0;
  const workerCount = 36;

  async function worker() {
    while (cursor < hosts.length && !signal?.aborted) {
      const ip = hosts[cursor++];
      const src = hostSource.get(ip) || "subnet";
      const items = await fingerprintPrinterHost(ip, { discovery_source: src });
      emitFound(items);
      scanned++;
      if (scanned % 8 === 0 || scanned === hosts.length) {
        onProgress?.({
          scanned,
          total: hosts.length,
          pct: Math.min(100, Math.round((scanned / Math.max(1, hosts.length)) * 100)),
          subnet: targetSubnets[0] || "",
          phase: `Scanning ${targetSubnets.join(", ")}.x`,
        });
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return { printers: found, networks };
}

// ---------------------------------------------------------------------------
// Slicer CLI Hook
// ---------------------------------------------------------------------------

function runSlicerCli(slicer, inputPath, outputPath, opts) {
  return new Promise((resolve, reject) => {
    const args = [];
    if (slicer.id === "orcaslicer") {
      args.push("--slice", "0", "--debug", "2", "--outputdir", path.dirname(outputPath), inputPath);
    } else {
      args.push(
        "--export-gcode",
        `--layer-height=${opts.layerHeight}`,
        `--fill-density=${opts.infill}%`,
        "-o",
        outputPath,
        inputPath,
      );
    }
    execFile(slicer.path, args, { timeout: 120_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`${slicer.name} failed: ${stderr || stdout || err.message}`));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

// ---------------------------------------------------------------------------
// Main Bridge Server Factory
// ---------------------------------------------------------------------------

export function createBridgeServer(options = {}) {
  const host = options.host || DEFAULT_BRIDGE_HOST;
  const port = options.port ?? DEFAULT_BRIDGE_PORT;
  const token = options.token ? String(options.token) : "";
  const explicitSlicer = options.slicer ? String(options.slicer) : undefined;

  const isAuthorized = (req, parsedUrl) => {
    if (!token) return true;
    const hdr = req.headers["x-bladelab-bridge-token"];
    if (typeof hdr === "string" && hdr === token) return true;
    const q = parsedUrl.searchParams.get("bridge_token");
    return q === token;
  };

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const pathname = parsedUrl.pathname;

    if (req.method === "OPTIONS") {
      res.writeHead(204, buildCorsHeaders(req));
      res.end();
      return;
    }

    if (!isAuthorized(req, parsedUrl)) {
      sendJson(req, res, 401, { error: "Unauthorized: invalid or missing bridge token" });
      return;
    }

    try {
      if (pathname === "/bridge/health" && req.method === "GET") {
        sendJson(req, res, 200, {
          ok: true,
          version: BRIDGE_VERSION,
          host,
          port,
          auth_required: Boolean(token),
          slicers: detectLocalSlicers(explicitSlicer),
        });
        return;
      }

      if (pathname === "/bridge/slicers" && req.method === "GET") {
        sendJson(req, res, 200, {
          slicers: detectLocalSlicers(explicitSlicer),
        });
        return;
      }

      if (pathname === "/bridge/networks" && req.method === "GET") {
        sendJson(req, res, 200, { networks: listLocalNetworks() });
        return;
      }

      if (pathname === "/bridge/probe" && req.method === "GET") {
        const targetHost = (parsedUrl.searchParams.get("host") || "").trim();
        if (!isAllowedLanHost(targetHost)) {
          sendJson(req, res, 403, { error: `Blocked non-LAN host: ${targetHost}` });
          return;
        }
        const printers = await fingerprintPrinterHost(targetHost, {
          discovery_source: "probe",
          timeoutMs: 650,
        });
        sendJson(req, res, 200, { printers });
        return;
      }

      if (pathname === "/bridge/discover/stream" && req.method === "GET") {
        const rawSubnet = (parsedUrl.searchParams.get("subnet") || "").trim();
        if (rawSubnet) {
          if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(rawSubnet) || !isAllowedLanHost(`${rawSubnet}.1`)) {
            sendJson(req, res, 403, { error: `Invalid or blocked subnet: ${rawSubnet}` });
            return;
          }
        }
        const maxHostParam = Number.parseInt(parsedUrl.searchParams.get("max_host") || "254", 10);
        const maxHost = Number.isFinite(maxHostParam) ? Math.max(1, Math.min(254, maxHostParam)) : 254;

        res.writeHead(200, {
          ...buildCorsHeaders(req),
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });

        const ac = new AbortController();
        req.on("close", () => ac.abort());
        const writeSse = (eventName, payload) => {
          if (ac.signal.aborted || res.destroyed) return;
          res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
        };

        const startedAt = Date.now();
        const result = await runLanDiscovery({
          subnet: rawSubnet || undefined,
          maxHost,
          signal: ac.signal,
          onStart: (info) => writeSse("start", info),
          onProgress: (prog) => writeSse("progress", prog),
          onDevice: (dev) => writeSse("device", dev),
        });
        writeSse("done", { printers: result.printers, duration_ms: Date.now() - startedAt });
        if (!res.destroyed) res.end();
        return;
      }

      if (pathname === "/bridge/discover" && req.method === "GET") {
        const rawSubnet = (parsedUrl.searchParams.get("subnet") || "").trim();
        if (rawSubnet && (!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(rawSubnet) || !isAllowedLanHost(`${rawSubnet}.1`))) {
          sendJson(req, res, 403, { error: `Invalid or blocked subnet: ${rawSubnet}` });
          return;
        }
        const result = await runLanDiscovery({ subnet: rawSubnet || undefined });
        sendJson(req, res, 200, result);
        return;
      }

      if (pathname === "/bridge/moonraker/http") {
        const targetHost = parsedUrl.searchParams.get("host") || "";
        const targetPort = parsePort(parsedUrl.searchParams.get("port"), 7125);
        const targetPath = parsedUrl.searchParams.get("path") || "/";
        if (!isAllowedLanHost(targetHost)) {
          sendJson(req, res, 403, { error: `Blocked non-LAN host: ${targetHost}` });
          return;
        }
        if (!targetPort) {
          sendJson(req, res, 400, { error: "Invalid port" });
          return;
        }
        if (!targetPath.startsWith("/")) {
          sendJson(req, res, 400, { error: "Path must start with /" });
          return;
        }

        const forwardHeaders = { ...req.headers };
        delete forwardHeaders.host;
        delete forwardHeaders.origin;
        delete forwardHeaders.referer;
        delete forwardHeaders["x-bladelab-bridge-token"];

        const upReq = http.request(
          {
            host: targetHost,
            port: targetPort,
            path: targetPath,
            method: req.method,
            headers: forwardHeaders,
          },
          (upRes) => {
            const outHeaders = { ...upRes.headers, ...buildCorsHeaders(req) };
            delete outHeaders["access-control-allow-origin"];
            outHeaders["Access-Control-Allow-Origin"] = req.headers.origin ? String(req.headers.origin) : "*";
            res.writeHead(upRes.statusCode || 502, outHeaders);
            upRes.pipe(res);
          },
        );
        upReq.on("error", (err) => {
          if (!res.headersSent) {
            sendJson(req, res, 502, { error: `Moonraker upstream error: ${err.message}` });
          } else {
            res.destroy();
          }
        });
        req.pipe(upReq);
        return;
      }

      if (pathname === "/bridge/creality/upload" && req.method === "POST") {
        const targetHost = parsedUrl.searchParams.get("host") || "";
        const targetPort = parsePort(parsedUrl.searchParams.get("port"), 80);
        const rawName = parsedUrl.searchParams.get("filename") || "bladelab.gcode";
        const safeName = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, "_");
        if (!isAllowedLanHost(targetHost)) {
          sendJson(req, res, 403, { error: `Blocked non-LAN host: ${targetHost}` });
          return;
        }
        if (!targetPort) {
          sendJson(req, res, 400, { error: "Invalid port" });
          return;
        }

        const forwardHeaders = { ...req.headers };
        delete forwardHeaders.host;
        delete forwardHeaders.origin;
        delete forwardHeaders.referer;
        delete forwardHeaders["x-bladelab-bridge-token"];

        const upReq = http.request(
          {
            host: targetHost,
            port: targetPort,
            path: `/upload/${encodeURIComponent(safeName)}`,
            method: "POST",
            headers: forwardHeaders,
          },
          (upRes) => {
            const outHeaders = { ...upRes.headers, ...buildCorsHeaders(req) };
            res.writeHead(upRes.statusCode || 502, outHeaders);
            upRes.pipe(res);
          },
        );
        upReq.on("error", (err) => {
          if (!res.headersSent) {
            sendJson(req, res, 502, { error: `Creality upload error: ${err.message}` });
          } else {
            res.destroy();
          }
        });
        req.pipe(upReq);
        return;
      }

      if (pathname === "/bridge/camera" && req.method === "GET") {
        const rawTarget = parsedUrl.searchParams.get("url") || "";
        let camUrl;
        try {
          camUrl = new URL(rawTarget);
        } catch {
          sendJson(req, res, 400, { error: "Invalid camera URL" });
          return;
        }
        if (camUrl.protocol !== "http:" || !isAllowedLanHost(camUrl.hostname)) {
          sendJson(req, res, 403, { error: `Blocked camera target: ${camUrl.hostname}` });
          return;
        }
        const camPort = camUrl.port ? Number.parseInt(camUrl.port, 10) : 80;
        const camReq = http.get(
          {
            host: camUrl.hostname,
            port: camPort,
            path: `${camUrl.pathname}${camUrl.search}`,
          },
          (camRes) => {
            const outHeaders = {
              ...camRes.headers,
              ...buildCorsHeaders(req),
              "Cache-Control": "no-store, no-cache",
            };
            res.writeHead(camRes.statusCode || 502, outHeaders);
            camRes.pipe(res);
          },
        );
        req.on("close", () => camReq.destroy());
        camReq.on("error", (err) => {
          if (!res.headersSent) {
            sendJson(req, res, 502, { error: `Camera stream error: ${err.message}` });
          } else {
            res.destroy();
          }
        });
        return;
      }

      if (pathname.startsWith("/bridge/ui/")) {
        // /bridge/ui/<host>/<port>/<rest...>
        const parts = pathname.slice("/bridge/ui/".length).split("/");
        const targetHost = decodeURIComponent(parts[0] || "");
        const targetPort = parsePort(parts[1], 80);
        const restPath = `/${parts.slice(2).join("/")}${parsedUrl.search}`;
        if (!isAllowedLanHost(targetHost) || !targetPort) {
          sendJson(req, res, 403, { error: `Blocked or invalid UI target: ${targetHost}` });
          return;
        }

        const forwardHeaders = { ...req.headers };
        delete forwardHeaders.host;
        delete forwardHeaders.origin;
        delete forwardHeaders.referer;
        delete forwardHeaders["accept-encoding"];

        const upReq = http.request(
          {
            host: targetHost,
            port: targetPort,
            path: restPath,
            method: req.method,
            headers: forwardHeaders,
          },
          (upRes) => {
            const outHeaders = { ...upRes.headers, ...buildCorsHeaders(req) };
            delete outHeaders["x-frame-options"];
            if (typeof outHeaders["content-security-policy"] === "string") {
              outHeaders["content-security-policy"] = outHeaders["content-security-policy"]
                .replace(/frame-ancestors\s+[^;]+;?/gi, "");
            }
            res.writeHead(upRes.statusCode || 502, outHeaders);
            upRes.pipe(res);
          },
        );
        upReq.on("error", (err) => {
          if (!res.headersSent) {
            sendJson(req, res, 502, { error: `Web UI upstream error: ${err.message}` });
          } else {
            res.destroy();
          }
        });
        req.pipe(upReq);
        return;
      }

      if (pathname === "/bridge/slice" && req.method === "POST") {
        const slicers = detectLocalSlicers(explicitSlicer);
        if (slicers.length === 0) {
          sendJson(req, res, 404, {
            error: "No local OrcaSlicer or PrusaSlicer CLI binary detected. Pass --slicer <path> when launching bladelab-bridge.mjs.",
          });
          return;
        }
        const slicerId = parsedUrl.searchParams.get("slicer_id") || slicers[0].id;
        const slicer = slicers.find((s) => s.id === slicerId) || slicers[0];
        const rawFile = path.basename(parsedUrl.searchParams.get("filename") || "bladelab-part.stl").replace(/[^a-zA-Z0-9._-]/g, "_");
        const layerHeight = Number.parseFloat(parsedUrl.searchParams.get("layer_height") || "0.16") || 0.16;
        const infill = Number.parseInt(parsedUrl.searchParams.get("infill") || "25", 10) || 25;

        const body = await readRequestBody(req, MAX_SLICE_BYTES);
        if (body.length === 0) {
          sendJson(req, res, 400, { error: "Empty STL/3MF payload" });
          return;
        }

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bladelab-slice-"));
        try {
          const inputPath = path.join(tmpDir, rawFile);
          const baseStem = rawFile.replace(/\.(stl|3mf)$/i, "");
          const outputPath = path.join(tmpDir, `${baseStem}.gcode`);
          fs.writeFileSync(inputPath, body);

          await runSlicerCli(slicer, inputPath, outputPath, { layerHeight, infill });
          let producedPath = outputPath;
          if (!fs.existsSync(producedPath)) {
            const gcodes = fs.readdirSync(tmpDir).filter((f) => f.toLowerCase().endsWith(".gcode"));
            if (gcodes.length === 0) {
              throw new Error(`${slicer.name} completed without producing a .gcode file`);
            }
            producedPath = path.join(tmpDir, gcodes[0]);
          }
          const gcodeBytes = fs.readFileSync(producedPath);
          res.writeHead(200, {
            ...buildCorsHeaders(req),
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Length": String(gcodeBytes.length),
            "X-Slice-Filename": `${baseStem}.gcode`,
          });
          res.end(gcodeBytes);
        } finally {
          try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          } catch {}
        }
        return;
      }

      sendJson(req, res, 404, { error: `Unknown bridge endpoint: ${pathname}` });
    } catch (err) {
      sendJson(req, res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  server.on("upgrade", (req, socket, head) => {
    const parsedUrl = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    if (!isAuthorized(req, parsedUrl)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    const pathname = parsedUrl.pathname;
    if (pathname !== "/bridge/moonraker/ws" && pathname !== "/bridge/creality/ws") {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }

    const targetHost = parsedUrl.searchParams.get("host") || "";
    const defaultPort = pathname === "/bridge/creality/ws" ? 9999 : 7125;
    const targetPort = parsePort(parsedUrl.searchParams.get("port"), defaultPort);
    if (!isAllowedLanHost(targetHost) || !targetPort) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }

    const clientWsKey = req.headers["sec-websocket-key"];
    if (typeof clientWsKey !== "string" || !clientWsKey) {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }

    const acceptKey = crypto.createHash("sha1").update(clientWsKey + WS_GUID).digest("base64");

    let wsPath = "/";
    if (pathname === "/bridge/moonraker/ws") {
      const basePath = parsedUrl.searchParams.get("path") || "/websocket";
      const oneshot = parsedUrl.searchParams.get("token") || "";
      wsPath = oneshot
        ? `${basePath}${basePath.includes("?") ? "&" : "?"}token=${encodeURIComponent(oneshot)}`
        : basePath;
    }

    openUpstreamWebSocket({
      host: targetHost,
      port: targetPort,
      wsPath,
      browserSocket: socket,
      browserHead: head,
      acceptKey,
    });
  });

  return server;
}

export function parseCliArgs(argv) {
  const out = {
    port: DEFAULT_BRIDGE_PORT,
    host: DEFAULT_BRIDGE_HOST,
    token: "",
    slicer: "",
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--port" && argv[i + 1]) out.port = Number.parseInt(argv[++i], 10) || DEFAULT_BRIDGE_PORT;
    else if (arg === "--host" && argv[i + 1]) out.host = argv[++i];
    else if (arg === "--token" && argv[i + 1]) out.token = argv[++i];
    else if (arg === "--slicer" && argv[i + 1]) out.slicer = argv[++i];
  }
  return out;
}

const isMain =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const cli = parseCliArgs(process.argv.slice(2));
  if (cli.help) {
    console.log(`BladeLab Local LAN Printer Bridge v${BRIDGE_VERSION}
Usage: node bladelab-bridge.mjs [options]
  --port <port>     Listen port (default: ${DEFAULT_BRIDGE_PORT})
  --host <addr>     Bind address (default: ${DEFAULT_BRIDGE_HOST})
  --token <secret>  Require X-BladeLab-Bridge-Token on every request
  --slicer <path>   Explicit path to OrcaSlicer or PrusaSlicer CLI binary
  --help            Show this help message`);
    process.exit(0);
  }

  const server = createBridgeServer(cli);
  server.listen(cli.port, cli.host, () => {
    const slicers = detectLocalSlicers(cli.slicer || undefined);
    console.log(`BladeLab LAN Bridge v${BRIDGE_VERSION} listening on http://${cli.host}:${cli.port}`);
    console.log(`  Auth token: ${cli.token ? "ENABLED" : "none (localhost-only)"}`);
    console.log(
      `  Local slicers: ${slicers.length > 0 ? slicers.map((s) => `${s.name} (${s.path})`).join(", ") : "none detected"}`,
    );
    console.log("  Keep this window open while using Device Studio from https://pannawat2008.github.io/BladeLab/");
  });
}
