/**
 * BladeLab Printer / Device Studio — Unified Moonraker, Stock Creality & Demo Protocol Engine
 * Pure TypeScript with injectable WebSocket/fetch for deterministic Node unit testing.
 */

import {
  DEFAULT_BRIDGE_URL,
  buildCrealityUploadUrl,
  buildCrealityWsUrl,
  buildMoonrakerHttpUrl,
  buildMoonrakerWsUrl,
  createEmptyTelemetry,
  type BedMeshData,
  type BridgeConfig,
  type BridgeHealthStatus,
  type BridgeNetworkInfo,
  type ConfigFileEntry,
  type ConsoleLine,
  type DiscoveredPrinter,
  type FanTelemetry,
  type GcodeFileEntry,
  type OutputPinTelemetry,
  type PrintHistoryEntry,
  type PrintHistoryTotals,
  type PrinterProfile,
  type PrinterTelemetry,
  type WifiScanProgress,
} from "./printer-types.ts";

export interface WsLike {
  readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  send(data: string | ArrayBuffer | Uint8Array): void;
  close(code?: number, reason?: string): void;
}

export type WsCtorLike = new (url: string) => WsLike;
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ClientDeps {
  WebSocketCtor?: WsCtorLike;
  fetchFn?: FetchLike;
}

export interface PrinterAdapterCallbacks {
  onTelemetry: (telemetry: PrinterTelemetry) => void;
  onConsoleLine: (line: ConsoleLine) => void;
  onGcodeHelp?: (help: Record<string, string>) => void;
  onFilesUpdated?: (files: GcodeFileEntry[]) => void;
  onHistoryUpdated?: (jobs: PrintHistoryEntry[], totals: PrintHistoryTotals) => void;
}

export interface PrinterAdapter {
  readonly profile: PrinterProfile;
  connect(): Promise<void>;
  disconnect(): void;
  getTelemetry(): PrinterTelemetry;
  sendGcode(script: string): Promise<void>;
  setHeaterTemp(heater: "extruder" | "heater_bed" | "chamber", target: number): Promise<void>;
  jog(axis: "X" | "Y" | "Z", deltaMm: number, feedrateMmMin?: number): Promise<void>;
  home(axes: "ALL" | "X" | "Y" | "Z" | "XY"): Promise<void>;
  disableMotors(): Promise<void>;
  extrude(lengthMm: number, speedMmS: number): Promise<void>;
  setFanSpeed(channel: string, pct: number): Promise<void>;
  setOutputPin(pinId: string, value01: number): Promise<void>;
  setSpeedFactor(pct: number): Promise<void>;
  setFlowFactor(pct: number): Promise<void>;
  adjustZOffset(deltaMm: number): Promise<void>;
  pausePrint(): Promise<void>;
  resumePrint(): Promise<void>;
  cancelPrint(): Promise<void>;
  emergencyStop(): Promise<void>;
  firmwareRestart(): Promise<void>;
  klipperRestart(): Promise<void>;
  hostReboot(): Promise<void>;
  hostShutdown(): Promise<void>;
  listGcodeFiles(): Promise<GcodeFileEntry[]>;
  uploadGcode(file: File | Blob, filename: string, startPrint: boolean): Promise<void>;
  startPrint(filename: string): Promise<void>;
  deleteGcodeFile(filename: string): Promise<void>;
  listConfigFiles(): Promise<ConfigFileEntry[]>;
  readConfigFile(filePath: string): Promise<string>;
  saveConfigFile(filePath: string, content: string, firmwareRestartAfter: boolean): Promise<void>;
  loadHistory(): Promise<{ jobs: PrintHistoryEntry[]; totals: PrintHistoryTotals }>;
  calibrateBedMesh(profileName?: string): Promise<void>;
  loadBedMesh(profileName: string): Promise<void>;
  clearBedMesh(): Promise<void>;
  excludeObject(name: string): Promise<void>;
  setCrealityAiToggle(key: "aiDetection" | "aiFirstFloor" | "aiPausePrint", enabled: boolean): Promise<void>;
  setCrealitySpeedMode(mode: "silent" | "balanced" | "sport" | "ludicrous"): Promise<void>;
}

const MAX_TEMP_HISTORY = 600;

function resolveFetch(deps?: ClientDeps): FetchLike {
  if (deps?.fetchFn) return deps.fetchFn;
  if (typeof fetch !== "undefined") return fetch.bind(globalThis);
  throw new Error("fetch is not available in this environment");
}

function resolveWsCtor(deps?: ClientDeps): WsCtorLike {
  if (deps?.WebSocketCtor) return deps.WebSocketCtor;
  if (typeof WebSocket !== "undefined") return WebSocket as unknown as WsCtorLike;
  throw new Error("WebSocket is not available in this environment");
}

function bridgeHeaders(profile: PrinterProfile, bridge: BridgeConfig): Record<string, string> {
  const out: Record<string, string> = {};
  if (profile.connection_mode === "bridge" && bridge.token) {
    out["X-BladeLab-Bridge-Token"] = bridge.token;
  }
  if (profile.api_key) {
    out["X-Api-Key"] = profile.api_key;
  }
  return out;
}

// ===========================================================================
// 1. Moonraker (Klipper / Fluidd / Mainsail / Rooted Creality) Adapter
// ===========================================================================

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class MoonrakerAdapter implements PrinterAdapter {
  readonly profile: PrinterProfile;
  private bridge: BridgeConfig;
  private callbacks: PrinterAdapterCallbacks;
  private deps: ClientDeps;
  private telemetry: PrinterTelemetry;
  private ws: WsLike | null = null;
  private rpcId = 1;
  private consoleSeq = 1;
  private pending = new Map<number, PendingRpc>();
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private intentionalClose = false;
  private detectedHeaters = new Set<string>();
  private detectedFans = new Set<string>();
  private detectedPins = new Set<string>();
  private lastSampleTs = 0;

  constructor(
    profile: PrinterProfile,
    bridge: BridgeConfig,
    callbacks: PrinterAdapterCallbacks,
    deps: ClientDeps = {},
  ) {
    this.profile = { ...profile };
    this.bridge = { ...bridge };
    this.callbacks = callbacks;
    this.deps = deps;
    this.telemetry = createEmptyTelemetry(profile);
  }

  getTelemetry(): PrinterTelemetry {
    return this.telemetry;
  }

  private emitConsole(type: ConsoleLine["type"], message: string) {
    this.callbacks.onConsoleLine({
      id: this.consoleSeq++,
      timestamp_ms: Date.now(),
      type,
      message,
    });
  }

  private emitTelemetry() {
    this.callbacks.onTelemetry(this.telemetry);
  }

  async connect(): Promise<void> {
    this.intentionalClose = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.telemetry.connection_state = "connecting";
    this.telemetry.connection_error = null;
    this.emitTelemetry();

    let oneshotToken = "";
    const fetchFn = resolveFetch(this.deps);
    if (this.profile.api_key) {
      try {
        const tokenUrl = buildMoonrakerHttpUrl(this.profile, this.bridge, "/access/oneshot_token");
        const resp = await fetchFn(tokenUrl, {
          headers: bridgeHeaders(this.profile, this.bridge),
        });
        if (resp.ok) {
          const json = (await resp.json()) as { result?: string };
          oneshotToken = json?.result || "";
        }
      } catch {
        // Proceed without oneshot token if endpoint disabled
      }
    }

    const WsCtor = resolveWsCtor(this.deps);
    const wsUrl = buildMoonrakerWsUrl(this.profile, this.bridge, oneshotToken);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const ws = new WsCtor(wsUrl);
      this.ws = ws;

      ws.onopen = async () => {
        this.reconnectAttempt = 0;
        this.telemetry.connection_state = "connected";
        this.telemetry.connection_error = null;
        this.emitConsole("info", `Connected to Moonraker at ${this.profile.host}:${this.profile.port}`);
        this.emitTelemetry();
        try {
          await this.hydrateInitialState();
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.emitConsole("error", `Hydration warning: ${msg}`);
        }
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      ws.onmessage = (ev) => {
        this.handleWsMessage(String(ev.data || ""));
      };

      ws.onerror = () => {
        const errMsg = "WebSocket error connecting to Moonraker";
        this.telemetry.connection_error = errMsg;
        if (!settled) {
          settled = true;
          this.telemetry.connection_state = "error";
          this.emitTelemetry();
          reject(new Error(errMsg));
        }
      };

      ws.onclose = () => {
        this.rejectAllPending(new Error("WebSocket closed"));
        this.ws = null;
        if (this.intentionalClose) {
          this.telemetry.connection_state = "disconnected";
          this.emitTelemetry();
          return;
        }
        if (!settled) {
          settled = true;
          this.telemetry.connection_state = "error";
          this.telemetry.connection_error = "Connection closed before handshake completed";
          this.emitTelemetry();
          reject(new Error("Connection closed"));
          return;
        }
        this.scheduleReconnect();
      };
    });
  }

  disconnect(): void {
    this.intentionalClose = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.rejectAllPending(new Error("Disconnected"));
    if (this.ws) {
      try {
        this.ws.close(1000, "User disconnect");
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
    this.telemetry.connection_state = "disconnected";
    this.emitTelemetry();
  }

  private scheduleReconnect() {
    if (this.intentionalClose || this.reconnectTimer) return;
    const delayMs = Math.min(15_000, 1000 * Math.pow(2, this.reconnectAttempt++));
    this.telemetry.connection_state = "connecting";
    this.telemetry.connection_error = `Reconnecting in ${(delayMs / 1000).toFixed(0)}s...`;
    this.emitTelemetry();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch(() => {
        // Next attempt scheduled via onclose
      });
    }, delayMs);
  }

  private rejectAllPending(err: Error) {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  private rpc<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!this.ws) {
      return Promise.reject(new Error("Moonraker WebSocket is not connected"));
    }
    const id = this.rpcId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC timeout: ${method}`));
      }, 15_000);
      this.pending.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
        timer,
      });
      this.ws!.send(JSON.stringify({ jsonrpc: "2.0", method, params, id }));
    });
  }

  private handleWsMessage(raw: string) {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    if (typeof msg.id === "number" && this.pending.has(msg.id)) {
      const pending = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error && typeof msg.error === "object") {
        const errObj = msg.error as { message?: string };
        pending.reject(new Error(errObj.message || "Moonraker RPC error"));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    const method = typeof msg.method === "string" ? msg.method : "";
    const params = Array.isArray(msg.params) ? msg.params : [];
    if (method === "notify_status_update" && params[0] && typeof params[0] === "object") {
      this.applyPrinterStatus(params[0] as Record<string, unknown>);
      this.emitTelemetry();
    } else if (method === "notify_gcode_response" && typeof params[0] === "string") {
      const line = params[0];
      const isErr = line.startsWith("!!") || line.toLowerCase().startsWith("error");
      this.emitConsole(isErr ? "error" : "response", line);
    } else if (method === "notify_klippy_ready") {
      this.telemetry.klippy_state = "ready";
      this.telemetry.klippy_message = "Printer is ready";
      this.hydrateInitialState().catch(() => {});
    } else if (method === "notify_klippy_shutdown") {
      this.telemetry.klippy_state = "shutdown";
      this.telemetry.klippy_message = "Klipper is in shutdown state";
      this.emitTelemetry();
    } else if (method === "notify_klippy_disconnected") {
      this.telemetry.klippy_state = "disconnected";
      this.telemetry.klippy_message = "Klippy disconnected";
      this.emitTelemetry();
    } else if (method === "notify_filelist_changed") {
      this.listGcodeFiles().catch(() => {});
    } else if (method === "notify_history_changed") {
      this.loadHistory().catch(() => {});
    }
  }

  private async hydrateInitialState(): Promise<void> {
    const serverInfo = (await this.rpc<Record<string, unknown>>("server.info")) || {};
    const klippyState = String(serverInfo.klippy_state || "ready") as PrinterTelemetry["klippy_state"];
    this.telemetry.klippy_state = klippyState;

    try {
      const pInfo = (await this.rpc<Record<string, unknown>>("printer.info")) || {};
      this.telemetry.hostname = String(pInfo.hostname || this.profile.host);
      this.telemetry.firmware_version = String(pInfo.software_version || "");
      this.telemetry.klippy_message = String(pInfo.state_message || "Ready");
    } catch {
      // Ignore if klippy not ready yet
    }

    const objListRes = (await this.rpc<{ objects?: string[] }>("printer.objects.list")) || {};
    const objects = Array.isArray(objListRes.objects) ? objListRes.objects : [];

    this.detectedHeaters.clear();
    this.detectedFans.clear();
    this.detectedPins.clear();
    const macros: string[] = [];

    const subscribeObjects: Record<string, string[] | null> = {
      toolhead: null,
      gcode_move: null,
      motion_report: null,
      print_stats: null,
      virtual_sdcard: null,
      display_status: null,
      bed_mesh: null,
      exclude_object: null,
      idle_timeout: null,
      configfile: ["settings"],
    };

    for (const obj of objects) {
      if (obj === "extruder" || obj === "heater_bed" || obj.startsWith("heater_generic ") || obj.startsWith("temperature_sensor ") || obj.startsWith("temperature_fan ")) {
        this.detectedHeaters.add(obj);
        subscribeObjects[obj] = null;
      } else if (obj === "fan" || obj.startsWith("fan_generic ")) {
        this.detectedFans.add(obj);
        subscribeObjects[obj] = null;
      } else if (obj.startsWith("output_pin ") || obj.startsWith("led ") || obj.startsWith("neopixel ")) {
        this.detectedPins.add(obj);
        subscribeObjects[obj] = null;
      } else if (obj.startsWith("gcode_macro ")) {
        macros.push(obj.slice("gcode_macro ".length));
      }
    }
    this.telemetry.macros = macros.sort((a, b) => a.localeCompare(b));

    const subRes = (await this.rpc<{ status?: Record<string, unknown> }>("printer.objects.subscribe", {
      objects: subscribeObjects,
    })) || {};
    if (subRes.status) {
      this.applyPrinterStatus(subRes.status);
    }

    // Hydrate thermal history
    try {
      const store = (await this.rpc<Record<string, { temperatures?: number[]; targets?: number[] }>>(
        "server.temperature_store",
      )) || {};
      const ext = store.extruder?.temperatures || [];
      const extT = store.extruder?.targets || [];
      const bed = store.heater_bed?.temperatures || [];
      const bedT = store.heater_bed?.targets || [];
      const chamberKey = Object.keys(store).find((k) => k.toLowerCase().includes("chamber"));
      const chm = chamberKey ? store[chamberKey]?.temperatures || [] : [];
      const count = Math.min(MAX_TEMP_HISTORY, Math.max(ext.length, bed.length));
      const now = Date.now();
      const samples = [];
      for (let i = 0; i < count; i++) {
        const ei = ext.length - count + i;
        const bi = bed.length - count + i;
        const ci = chm.length - count + i;
        samples.push({
          timestamp_ms: now - (count - 1 - i) * 1000,
          extruder: ei >= 0 ? Number(ext[ei] ?? 0) : 0,
          extruder_target: ei >= 0 ? Number(extT[ei] ?? 0) : 0,
          bed: bi >= 0 ? Number(bed[bi] ?? 0) : 0,
          bed_target: bi >= 0 ? Number(bedT[bi] ?? 0) : 0,
          chamber: ci >= 0 ? Number(chm[ci] ?? 0) : null,
        });
      }
      if (samples.length > 0) {
        this.telemetry.temp_history = samples;
      }
    } catch {
      // Optional
    }

    // Hydrate gcode console store & help
    try {
      const gStore = (await this.rpc<{ gcode_store?: Array<{ message: string; time: number; type: string }> }>(
        "server.gcode_store",
        { count: 80 },
      )) || {};
      for (const entry of gStore.gcode_store || []) {
        this.callbacks.onConsoleLine({
          id: this.consoleSeq++,
          timestamp_ms: Math.round((entry.time || Date.now() / 1000) * 1000),
          type: entry.type === "command" ? "command" : entry.message?.startsWith("!!") ? "error" : "response",
          message: entry.message,
        });
      }
    } catch {
      // Optional
    }

    try {
      const help = (await this.rpc<Record<string, string>>("printer.gcode.help")) || {};
      this.callbacks.onGcodeHelp?.(help);
    } catch {
      // Optional
    }

    await Promise.allSettled([this.listGcodeFiles(), this.loadHistory()]);
    this.emitTelemetry();
  }

  private applyPrinterStatus(status: Record<string, unknown>) {
    const ext = status.extruder as Record<string, number> | undefined;
    if (ext) {
      if (typeof ext.temperature === "number") this.telemetry.extruder.actual = ext.temperature;
      if (typeof ext.target === "number") this.telemetry.extruder.target = ext.target;
      if (typeof ext.power === "number") this.telemetry.extruder.power = ext.power;
    }

    const bed = status.heater_bed as Record<string, number> | undefined;
    if (bed) {
      if (typeof bed.temperature === "number") this.telemetry.bed.actual = bed.temperature;
      if (typeof bed.target === "number") this.telemetry.bed.target = bed.target;
      if (typeof bed.power === "number") this.telemetry.bed.power = bed.power;
    }

    // Chamber & extra sensors
    for (const key of this.detectedHeaters) {
      if (key === "extruder" || key === "heater_bed") continue;
      const val = status[key] as Record<string, number> | undefined;
      if (!val) continue;
      const lower = key.toLowerCase();
      if (lower.includes("chamber")) {
        const cur = this.telemetry.chamber ?? { name: "Chamber", actual: 0, target: 0, power: 0 };
        if (typeof val.temperature === "number") cur.actual = val.temperature;
        if (typeof val.target === "number") cur.target = val.target;
        if (typeof val.power === "number") cur.power = val.power;
        this.telemetry.chamber = cur;
      } else {
        const label = key.replace(/^temperature_sensor\s+|^temperature_fan\s+|^heater_generic\s+/, "");
        const existing = this.telemetry.extra_sensors.find((s) => s.name === label);
        const rec = existing ?? { name: label, actual: 0, target: 0, power: 0 };
        if (typeof val.temperature === "number") rec.actual = val.temperature;
        if (typeof val.target === "number") rec.target = val.target;
        if (!existing) this.telemetry.extra_sensors.push(rec);
      }
    }

    // Toolhead
    const th = status.toolhead as Record<string, unknown> | undefined;
    if (th) {
      if (Array.isArray(th.position) && th.position.length >= 4) {
        this.telemetry.toolhead.position = [
          Number(th.position[0] ?? 0),
          Number(th.position[1] ?? 0),
          Number(th.position[2] ?? 0),
          Number(th.position[3] ?? 0),
        ];
      }
      if (typeof th.homed_axes === "string") this.telemetry.toolhead.homed_axes = th.homed_axes;
      if (typeof th.max_velocity === "number") this.telemetry.toolhead.max_velocity = th.max_velocity;
    }

    const mr = status.motion_report as Record<string, number> | undefined;
    if (mr) {
      if (typeof mr.live_velocity === "number") this.telemetry.toolhead.live_velocity = mr.live_velocity;
      if (typeof mr.live_extruder_velocity === "number") {
        this.telemetry.toolhead.live_extruder_velocity = mr.live_extruder_velocity;
      }
    }

    const idle = status.idle_timeout as Record<string, string> | undefined;
    if (idle?.state) this.telemetry.toolhead.idle_state = idle.state;

    // gcode_move
    const gm = status.gcode_move as Record<string, unknown> | undefined;
    if (gm) {
      if (typeof gm.speed_factor === "number") this.telemetry.gcode_move.speed_factor = gm.speed_factor;
      if (typeof gm.extrude_factor === "number") this.telemetry.gcode_move.extrude_factor = gm.extrude_factor;
      if (Array.isArray(gm.homing_origin) && typeof gm.homing_origin[2] === "number") {
        this.telemetry.gcode_move.homing_origin_z = gm.homing_origin[2];
      }
    }

    // Print stats / virtual_sdcard / display_status
    const ps = status.print_stats as Record<string, unknown> | undefined;
    if (ps) {
      if (typeof ps.state === "string") {
        this.telemetry.print_job.state = ps.state as PrinterTelemetry["print_job"]["state"];
      }
      if (typeof ps.filename === "string") this.telemetry.print_job.filename = ps.filename;
      if (typeof ps.print_duration === "number") this.telemetry.print_job.print_duration_sec = ps.print_duration;
      if (typeof ps.total_duration === "number") this.telemetry.print_job.total_duration_sec = ps.total_duration;
      if (typeof ps.filament_used === "number") this.telemetry.print_job.filament_used_mm = ps.filament_used;
      const info = ps.info as Record<string, unknown> | undefined;
      if (info) {
        if (typeof info.current_layer === "number") this.telemetry.print_job.current_layer = info.current_layer;
        if (typeof info.total_layer === "number") this.telemetry.print_job.total_layer = info.total_layer;
      }
    }

    const vsd = status.virtual_sdcard as Record<string, unknown> | undefined;
    if (vsd && typeof vsd.progress === "number") {
      this.telemetry.print_job.progress = vsd.progress;
      if (vsd.progress > 0.01 && this.telemetry.print_job.print_duration_sec > 5) {
        this.telemetry.print_job.remaining_sec =
          (this.telemetry.print_job.print_duration_sec * (1 - vsd.progress)) / vsd.progress;
      }
    }

    const ds = status.display_status as Record<string, unknown> | undefined;
    if (ds && typeof ds.message === "string") {
      this.telemetry.print_job.message = ds.message;
    }

    // Fans (including Creality rooted fan0 / fan2 aux / fan1 exhaust)
    const partFan = status.fan as Record<string, number> | undefined;
    if (partFan && typeof partFan.speed === "number") {
      this.telemetry.fans.part.speed = partFan.speed;
    }
    for (const fanObj of this.detectedFans) {
      if (fanObj === "fan") continue;
      const val = status[fanObj] as Record<string, number> | undefined;
      if (!val || typeof val.speed !== "number") continue;
      const shortName = fanObj.replace(/^fan_generic\s+/, "");
      const lower = shortName.toLowerCase();
      if (lower.includes("aux") || lower === "fan2") {
        this.telemetry.fans.aux = { id: fanObj, label: "Aux Side Fan", speed: val.speed, controllable: true };
      } else if (lower.includes("chamber") || lower.includes("exhaust") || lower === "fan1") {
        this.telemetry.fans.exhaust = { id: fanObj, label: "Exhaust / Chamber Fan", speed: val.speed, controllable: true };
      } else if (lower === "fan0" || lower.includes("part")) {
        this.telemetry.fans.part = { id: fanObj, label: "Part Cooling", speed: val.speed, controllable: true };
      } else {
        const existing = this.telemetry.fans.extra.find((f) => f.id === fanObj);
        if (existing) existing.speed = val.speed;
        else this.telemetry.fans.extra.push({ id: fanObj, label: shortName, speed: val.speed, controllable: true });
      }
    }

    // Output pins / LEDs
    for (const pinObj of this.detectedPins) {
      const val = status[pinObj] as Record<string, unknown> | undefined;
      if (!val || typeof val.value !== "number") continue;
      const shortName = pinObj.replace(/^output_pin\s+|^led\s+|^neopixel\s+/, "");
      const lower = shortName.toLowerCase();
      if (lower.includes("led") || lower.includes("light") || lower.includes("caselight")) {
        this.telemetry.outputs.case_led = {
          id: pinObj,
          label: shortName,
          value: val.value,
          is_pwm: true,
        };
      } else {
        const existing = this.telemetry.outputs.extra.find((p) => p.id === pinObj);
        if (existing) existing.value = val.value;
        else this.telemetry.outputs.extra.push({ id: pinObj, label: shortName, value: val.value, is_pwm: true });
      }
    }

    // Bed mesh
    const bm = status.bed_mesh as Record<string, unknown> | undefined;
    if (bm) {
      if (bm.profiles && typeof bm.profiles === "object") {
        this.telemetry.bed_mesh_profiles = Object.keys(bm.profiles as Record<string, unknown>);
      }
      if (Array.isArray(bm.probed_matrix) && bm.probed_matrix.length > 0) {
        this.telemetry.bed_mesh = {
          profile_name: String(bm.profile_name || "default"),
          mesh_min: Array.isArray(bm.mesh_min) ? [Number(bm.mesh_min[0] ?? 0), Number(bm.mesh_min[1] ?? 0)] : [0, 0],
          mesh_max: Array.isArray(bm.mesh_max) ? [Number(bm.mesh_max[0] ?? 220), Number(bm.mesh_max[1] ?? 220)] : [220, 220],
          probed_matrix: bm.probed_matrix as number[][],
        };
      } else if (bm.profile_name === "" && bm.probed_matrix === undefined) {
        this.telemetry.bed_mesh = null;
      }
    }

    // Exclude object
    const eo = status.exclude_object as Record<string, unknown> | undefined;
    if (eo) {
      if (Array.isArray(eo.objects)) {
        this.telemetry.exclude_object.objects = eo.objects as PrinterTelemetry["exclude_object"]["objects"];
      }
      if (Array.isArray(eo.excluded_objects)) {
        this.telemetry.exclude_object.excluded_objects = eo.excluded_objects.map(String);
      }
      if ("current_object" in eo) {
        this.telemetry.exclude_object.current_object = eo.current_object ? String(eo.current_object) : null;
      }
    }

    // Configfile printer limits
    const cf = status.configfile as { settings?: Record<string, Record<string, unknown>> } | undefined;
    if (cf?.settings) {
      const sx = cf.settings.stepper_x?.position_max;
      const sy = cf.settings.stepper_y?.position_max;
      const sz = cf.settings.stepper_z?.position_max;
      const noz = cf.settings.extruder?.nozzle_diameter;
      if (typeof sx === "number" && sx > 0) this.telemetry.limits.bed_x_mm = sx;
      if (typeof sy === "number" && sy > 0) this.telemetry.limits.bed_y_mm = sy;
      if (typeof sz === "number" && sz > 0) this.telemetry.limits.max_z_mm = sz;
      if (typeof noz === "number" && noz > 0) this.telemetry.limits.nozzle_diameter_mm = noz;
    }

    // Append sample at most ~1/sec
    const now = Date.now();
    if (now - this.lastSampleTs >= 900) {
      this.lastSampleTs = now;
      this.telemetry.temp_history.push({
        timestamp_ms: now,
        extruder: this.telemetry.extruder.actual,
        extruder_target: this.telemetry.extruder.target,
        bed: this.telemetry.bed.actual,
        bed_target: this.telemetry.bed.target,
        chamber: this.telemetry.chamber ? this.telemetry.chamber.actual : null,
      });
      if (this.telemetry.temp_history.length > MAX_TEMP_HISTORY) {
        this.telemetry.temp_history.shift();
      }
    }
  }

  async sendGcode(script: string): Promise<void> {
    const clean = script.trim();
    if (!clean) return;
    this.emitConsole("command", clean);
    await this.rpc("printer.gcode.script", { script: clean });
  }

  async setHeaterTemp(heater: "extruder" | "heater_bed" | "chamber", target: number): Promise<void> {
    if (heater === "extruder") {
      await this.sendGcode(`SET_HEATER_TEMPERATURE HEATER=extruder TARGET=${target.toFixed(0)}`);
    } else if (heater === "heater_bed") {
      await this.sendGcode(`SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=${target.toFixed(0)}`);
    } else {
      await this.sendGcode(`SET_HEATER_TEMPERATURE HEATER=chamber_heater TARGET=${target.toFixed(0)}`);
    }
  }

  async jog(axis: "X" | "Y" | "Z", deltaMm: number, feedrateMmMin = 3600): Promise<void> {
    const f = axis === "Z" ? Math.min(feedrateMmMin, 1200) : feedrateMmMin;
    await this.sendGcode(`G91\nG1 ${axis}${deltaMm.toFixed(2)} F${f.toFixed(0)}\nG90`);
  }

  async home(axes: "ALL" | "X" | "Y" | "Z" | "XY"): Promise<void> {
    if (axes === "ALL") await this.sendGcode("G28");
    else if (axes === "XY") await this.sendGcode("G28 X Y");
    else await this.sendGcode(`G28 ${axes}`);
  }

  async disableMotors(): Promise<void> {
    await this.sendGcode("M84");
  }

  async extrude(lengthMm: number, speedMmS: number): Promise<void> {
    const f = Math.max(60, speedMmS * 60);
    await this.sendGcode(`M83\nG1 E${lengthMm.toFixed(1)} F${f.toFixed(0)}\nM82`);
  }

  async setFanSpeed(channel: string, pct: number): Promise<void> {
    const clamped = Math.max(0, Math.min(100, pct));
    if (channel === "fan") {
      await this.sendGcode(`M106 S${Math.round((clamped / 100) * 255)}`);
      return;
    }
    const fanName = channel.replace(/^fan_generic\s+/, "");
    await this.sendGcode(`SET_FAN_SPEED FAN=${fanName} SPEED=${(clamped / 100).toFixed(2)}`);
  }

  async setOutputPin(pinId: string, value01: number): Promise<void> {
    const pinName = pinId.replace(/^output_pin\s+|^led\s+|^neopixel\s+/, "");
    await this.sendGcode(`SET_PIN PIN=${pinName} VALUE=${Math.max(0, Math.min(1, value01)).toFixed(2)}`);
  }

  async setSpeedFactor(pct: number): Promise<void> {
    await this.sendGcode(`M220 S${Math.round(Math.max(10, Math.min(300, pct)))}`);
  }

  async setFlowFactor(pct: number): Promise<void> {
    await this.sendGcode(`M221 S${Math.round(Math.max(50, Math.min(150, pct)))}`);
  }

  async adjustZOffset(deltaMm: number): Promise<void> {
    const sign = deltaMm >= 0 ? "+" : "";
    await this.sendGcode(`SET_GCODE_OFFSET Z_ADJUST=${sign}${deltaMm.toFixed(3)} MOVE=1`);
  }

  async pausePrint(): Promise<void> {
    await this.rpc("printer.print.pause");
  }

  async resumePrint(): Promise<void> {
    await this.rpc("printer.print.resume");
  }

  async cancelPrint(): Promise<void> {
    await this.rpc("printer.print.cancel");
  }

  async emergencyStop(): Promise<void> {
    this.emitConsole("error", "EMERGENCY STOP (M112) TRIGGERED");
    await this.rpc("printer.emergency_stop");
  }

  async firmwareRestart(): Promise<void> {
    await this.rpc("printer.firmware_restart");
  }

  async klipperRestart(): Promise<void> {
    await this.rpc("printer.restart");
  }

  async hostReboot(): Promise<void> {
    await this.rpc("machine.reboot");
  }

  async hostShutdown(): Promise<void> {
    await this.rpc("machine.shutdown");
  }

  async listGcodeFiles(): Promise<GcodeFileEntry[]> {
    const raw = await this.rpc<Array<Record<string, unknown>>>("server.files.list", { root: "gcodes" });
    const res = Array.isArray(raw) ? raw : [];
    const files: GcodeFileEntry[] = res.map((f) => {
      const p = String(f.path || "");
      return {
        path: p,
        name: p.split("/").pop() || p,
        size: Number(f.size || 0),
        modified_epoch: Number(f.modified || 0),
      };
    });
    this.callbacks.onFilesUpdated?.(files);
    return files;
  }

  async uploadGcode(file: File | Blob, filename: string, startPrint: boolean): Promise<void> {
    const fetchFn = resolveFetch(this.deps);
    const form = new FormData();
    form.append("file", file, filename);
    form.append("root", "gcodes");
    if (startPrint) form.append("print", "true");
    const url = buildMoonrakerHttpUrl(this.profile, this.bridge, "/server/files/upload");
    const resp = await fetchFn(url, {
      method: "POST",
      headers: bridgeHeaders(this.profile, this.bridge),
      body: form,
    });
    if (!resp.ok) {
      throw new Error(`Upload failed (${resp.status}): ${await resp.text()}`);
    }
    await this.listGcodeFiles();
  }

  async startPrint(filename: string): Promise<void> {
    await this.rpc("printer.print.start", { filename });
  }

  async deleteGcodeFile(filename: string): Promise<void> {
    await this.rpc("server.files.delete_file", { path: `gcodes/${filename}` });
    await this.listGcodeFiles();
  }

  async listConfigFiles(): Promise<ConfigFileEntry[]> {
    const raw = await this.rpc<Array<Record<string, unknown>>>("server.files.list", { root: "config" });
    const res = Array.isArray(raw) ? raw : [];
    return res.map((f) => ({
      path: String(f.path || ""),
      size: Number(f.size || 0),
      modified_epoch: Number(f.modified || 0),
    }));
  }

  async readConfigFile(filePath: string): Promise<string> {
    const fetchFn = resolveFetch(this.deps);
    const url = buildMoonrakerHttpUrl(this.profile, this.bridge, `/server/files/config/${encodeURIComponent(filePath)}`);
    const resp = await fetchFn(url, {
      headers: bridgeHeaders(this.profile, this.bridge),
    });
    if (!resp.ok) {
      throw new Error(`Could not read ${filePath} (HTTP ${resp.status})`);
    }
    return await resp.text();
  }

  async saveConfigFile(filePath: string, content: string, firmwareRestartAfter: boolean): Promise<void> {
    const fetchFn = resolveFetch(this.deps);
    const form = new FormData();
    form.append("file", new Blob([content], { type: "text/plain" }), filePath);
    form.append("root", "config");
    const url = buildMoonrakerHttpUrl(this.profile, this.bridge, "/server/files/upload");
    const resp = await fetchFn(url, {
      method: "POST",
      headers: bridgeHeaders(this.profile, this.bridge),
      body: form,
    });
    if (!resp.ok) {
      throw new Error(`Failed to save ${filePath} (HTTP ${resp.status})`);
    }
    if (firmwareRestartAfter) {
      await this.firmwareRestart();
    }
  }

  async loadHistory(): Promise<{ jobs: PrintHistoryEntry[]; totals: PrintHistoryTotals }> {
    try {
      const [listRes, totalsRes] = await Promise.all([
        this.rpc<{ jobs?: Array<Record<string, unknown>> }>("server.history.list", { limit: 30 }),
        this.rpc<{ job_totals?: Record<string, number> }>("server.history.totals"),
      ]);
      const jobs: PrintHistoryEntry[] = (listRes?.jobs || []).map((j) => ({
        job_id: String(j.job_id || ""),
        filename: String(j.filename || ""),
        status: String(j.status || ""),
        start_time_epoch: Number(j.start_time || 0),
        total_duration_sec: Number(j.total_duration || 0),
        print_duration_sec: Number(j.print_duration || 0),
        filament_used_mm: Number(j.filament_used || 0),
      }));
      const jt = totalsRes?.job_totals || {};
      const totals: PrintHistoryTotals = {
        total_jobs: Number(jt.total_jobs || jobs.length),
        total_time_sec: Number(jt.total_time || 0),
        total_print_time_sec: Number(jt.total_print_time || 0),
        total_filament_used_mm: Number(jt.total_filament_used || 0),
      };
      this.callbacks.onHistoryUpdated?.(jobs, totals);
      return { jobs, totals };
    } catch {
      const emptyTotals: PrintHistoryTotals = {
        total_jobs: 0,
        total_time_sec: 0,
        total_print_time_sec: 0,
        total_filament_used_mm: 0,
      };
      return { jobs: [], totals: emptyTotals };
    }
  }

  async calibrateBedMesh(profileName = "default"): Promise<void> {
    await this.sendGcode(`BED_MESH_CALIBRATE PROFILE="${profileName}"`);
  }

  async loadBedMesh(profileName: string): Promise<void> {
    await this.sendGcode(`BED_MESH_PROFILE LOAD="${profileName}"`);
  }

  async clearBedMesh(): Promise<void> {
    await this.sendGcode("BED_MESH_CLEAR");
  }

  async excludeObject(name: string): Promise<void> {
    await this.sendGcode(`EXCLUDE_OBJECT NAME="${name}"`);
  }

  async setCrealityAiToggle(): Promise<void> {
    // Only applies on stock Creality firmware
  }

  async setCrealitySpeedMode(mode: "silent" | "balanced" | "sport" | "ludicrous"): Promise<void> {
    const pctMap = { silent: 50, balanced: 100, sport: 125, ludicrous: 150 };
    await this.setSpeedFactor(pctMap[mode]);
  }
}

// ===========================================================================
// 2. Stock Unrooted Creality Klipper OS Adapter (ws://:9999 + HTTP :80)
// ===========================================================================

export class CrealityStockAdapter implements PrinterAdapter {
  readonly profile: PrinterProfile;
  private bridge: BridgeConfig;
  private callbacks: PrinterAdapterCallbacks;
  private deps: ClientDeps;
  private telemetry: PrinterTelemetry;
  private ws: WsLike | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private consoleSeq = 1;
  private lastSampleTs = 0;
  private cachedFiles: GcodeFileEntry[] = [];
  private cachedHistory: PrintHistoryEntry[] = [];

  constructor(
    profile: PrinterProfile,
    bridge: BridgeConfig,
    callbacks: PrinterAdapterCallbacks,
    deps: ClientDeps = {},
  ) {
    this.profile = { ...profile };
    this.bridge = { ...bridge };
    this.callbacks = callbacks;
    this.deps = deps;
    this.telemetry = createEmptyTelemetry(profile);
    this.telemetry.fans.aux = { id: "aux", label: "Aux Side Fan", speed: 0, controllable: true };
    this.telemetry.fans.exhaust = { id: "exhaust", label: "Case / Exhaust Fan", speed: 0, controllable: true };
    this.telemetry.outputs.case_led = { id: "lightSw", label: "Case LED", value: 0, is_pwm: false };
    this.telemetry.chamber = { name: "Chamber", actual: 0, target: 0, power: 0 };
  }

  getTelemetry(): PrinterTelemetry {
    return this.telemetry;
  }

  private emitConsole(type: ConsoleLine["type"], message: string) {
    this.callbacks.onConsoleLine({
      id: this.consoleSeq++,
      timestamp_ms: Date.now(),
      type,
      message,
    });
  }

  private sendPacket(payload: Record<string, unknown>) {
    if (!this.ws) throw new Error("Creality WebSocket is not connected");
    this.ws.send(JSON.stringify(payload));
  }

  async connect(): Promise<void> {
    this.telemetry.connection_state = "connecting";
    this.telemetry.connection_error = null;
    this.callbacks.onTelemetry(this.telemetry);

    const WsCtor = resolveWsCtor(this.deps);
    const wsUrl = buildCrealityWsUrl(this.profile, this.bridge);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const ws = new WsCtor(wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        this.telemetry.connection_state = "connected";
        this.telemetry.klippy_state = "ready";
        this.telemetry.klippy_message = "Stock Creality Klipper OS connected";
        this.emitConsole("info", `Connected to Stock Creality OS (${this.profile.host}:9999)`);
        this.callbacks.onTelemetry(this.telemetry);

        this.sendPacket({ ModeCode: "heart_beat", msg: String(Date.now()) });
        this.sendPacket({ method: "get", params: { reqHistory: 1, reqGcodeFile: 1 } });

        this.heartbeatTimer = setInterval(() => {
          try {
            this.sendPacket({ ModeCode: "heart_beat", msg: String(Date.now()) });
          } catch {
            // Ignore
          }
        }, 5000);

        if (!settled) {
          settled = true;
          resolve();
        }
      };

      ws.onmessage = (ev) => {
        this.parseCrealityPacket(String(ev.data || ""));
      };

      ws.onerror = () => {
        const err = "Creality WebSocket connection error";
        this.telemetry.connection_error = err;
        if (!settled) {
          settled = true;
          this.telemetry.connection_state = "error";
          this.callbacks.onTelemetry(this.telemetry);
          reject(new Error(err));
        }
      };

      ws.onclose = () => {
        if (this.heartbeatTimer) {
          clearInterval(this.heartbeatTimer);
          this.heartbeatTimer = null;
        }
        this.ws = null;
        this.telemetry.connection_state = "disconnected";
        this.callbacks.onTelemetry(this.telemetry);
      };
    });
  }

  disconnect(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close(1000, "User disconnect");
      } catch {
        // Ignore
      }
      this.ws = null;
    }
    this.telemetry.connection_state = "disconnected";
    this.callbacks.onTelemetry(this.telemetry);
  }

  private parseCrealityPacket(raw: string) {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (data.ModeCode === "heart_beat") return;

    const num = (v: unknown): number | null => {
      if (typeof v === "number" && Number.isFinite(v)) return v;
      if (typeof v === "string" && v.trim() !== "") {
        const parsed = Number.parseFloat(v);
        return Number.isFinite(parsed) ? parsed : null;
      }
      return null;
    };

    const noz = num(data.nozzleTemp);
    const nozT = num(data.targetNozzleTemp);
    const bed = num(data.bedTemp0);
    const bedT = num(data.targetBedTemp0);
    const box = num(data.boxTemp);

    if (noz !== null) this.telemetry.extruder.actual = noz;
    if (nozT !== null) this.telemetry.extruder.target = nozT;
    if (bed !== null) this.telemetry.bed.actual = bed;
    if (bedT !== null) this.telemetry.bed.target = bedT;
    if (box !== null && this.telemetry.chamber) this.telemetry.chamber.actual = box;

    if (typeof data.model === "string") {
      this.telemetry.creality.model = data.model;
      this.telemetry.hostname = data.model;
    }
    if (typeof data.hostname === "string") this.telemetry.hostname = data.hostname;
    if (typeof data.modelVersion === "string") this.telemetry.firmware_version = data.modelVersion;

    const stateCode = num(data.state);
    if (stateCode !== null) {
      const map: Record<number, PrinterTelemetry["print_job"]["state"]> = {
        0: "standby",
        1: "printing",
        2: "complete",
        3: "error",
        4: "cancelled",
        5: "paused",
      };
      this.telemetry.print_job.state = map[stateCode] ?? "standby";
    }

    const prog = num(data.printProgress);
    if (prog !== null) this.telemetry.print_job.progress = Math.max(0, Math.min(1, prog / 100));
    if (typeof data.printFileName === "string") {
      this.telemetry.print_job.filename = data.printFileName.split("/").pop() || data.printFileName;
    }
    const jobTime = num(data.printJobTime);
    if (jobTime !== null) this.telemetry.print_job.print_duration_sec = jobTime;
    const leftTime = num(data.printLeftTime);
    if (leftTime !== null) this.telemetry.print_job.remaining_sec = leftTime;
    const layer = num(data.layer);
    if (layer !== null) this.telemetry.print_job.current_layer = layer;
    const totalLayer = num(data.TotalLayer ?? data.totalLayer);
    if (totalLayer !== null) this.telemetry.print_job.total_layer = totalLayer;

    if (typeof data.curPosition === "string") {
      const mx = /X:([-\d.]+)/i.exec(data.curPosition);
      const my = /Y:([-\d.]+)/i.exec(data.curPosition);
      const mz = /Z:([-\d.]+)/i.exec(data.curPosition);
      this.telemetry.toolhead.position = [
        mx ? Number.parseFloat(mx[1]) : this.telemetry.toolhead.position[0],
        my ? Number.parseFloat(my[1]) : this.telemetry.toolhead.position[1],
        mz ? Number.parseFloat(mz[1]) : this.telemetry.toolhead.position[2],
        this.telemetry.toolhead.position[3],
      ];
    }

    // Fans (handle both boolean/0-100/0-255 representations across K1/K2/V3)
    const normFan = (v: unknown): number | null => {
      const n = num(v);
      if (n === null) return null;
      return n > 100 ? Math.min(1, n / 255) : n > 1 ? Math.min(1, n / 100) : Math.max(0, n);
    };
    const pFan = normFan(data.modelFanPct ?? data.fan);
    if (pFan !== null) this.telemetry.fans.part.speed = pFan;
    const aFan = normFan(data.auxiliaryFanPct ?? data.fanAuxiliary);
    if (aFan !== null && this.telemetry.fans.aux) this.telemetry.fans.aux.speed = aFan;
    const cFan = normFan(data.caseFanPct ?? data.fanCase);
    if (cFan !== null && this.telemetry.fans.exhaust) this.telemetry.fans.exhaust.speed = cFan;

    const led = num(data.lightSw);
    if (led !== null && this.telemetry.outputs.case_led) {
      this.telemetry.outputs.case_led.value = led > 0 ? 1 : 0;
    }

    const feedPct = num(data.curFeedratePct);
    if (feedPct !== null) this.telemetry.gcode_move.speed_factor = feedPct / 100;
    const flowPct = num(data.curFlowratePct);
    if (flowPct !== null) this.telemetry.gcode_move.extrude_factor = flowPct / 100;

    if ("aiDetection" in data) this.telemetry.creality.ai_detection = Boolean(data.aiDetection);
    if ("aiFirstFloor" in data) this.telemetry.creality.ai_first_floor = Boolean(data.aiFirstFloor);
    if ("aiPausePrint" in data) this.telemetry.creality.ai_pause_print = Boolean(data.aiPausePrint);

    if (typeof data.gcodeCmdResp === "string" && data.gcodeCmdResp.trim()) {
      this.emitConsole("response", data.gcodeCmdResp.trim());
    }

    if (Array.isArray(data.gcodeFileList)) {
      this.cachedFiles = data.gcodeFileList.map((entry) => {
        const rawStr = typeof entry === "string" ? entry : String((entry as Record<string, unknown>)?.name || "");
        const parts = rawStr.split(":");
        const fullPath = parts[0] || rawStr;
        const size = parts[1] ? Number.parseInt(parts[1], 10) || 0 : Number((entry as Record<string, unknown>)?.size || 0);
        return {
          path: fullPath,
          name: fullPath.split("/").pop() || fullPath,
          size,
          modified_epoch: Date.now() / 1000,
        };
      });
      this.callbacks.onFilesUpdated?.(this.cachedFiles);
    }

    if (Array.isArray(data.historyList)) {
      this.cachedHistory = data.historyList.map((h, idx) => {
        const rec = h as Record<string, unknown>;
        return {
          job_id: String(rec.id || idx),
          filename: String(rec.filename || rec.name || "print.gcode").split("/").pop() || "print.gcode",
          status: String(rec.status || "completed"),
          start_time_epoch: Number(rec.startTime || Date.now() / 1000),
          total_duration_sec: Number(rec.printTime || 0),
          print_duration_sec: Number(rec.printTime || 0),
          filament_used_mm: Number(rec.filamentUsed || 0),
        };
      });
      this.callbacks.onHistoryUpdated?.(this.cachedHistory, {
        total_jobs: this.cachedHistory.length,
        total_time_sec: this.cachedHistory.reduce((s, j) => s + j.total_duration_sec, 0),
        total_print_time_sec: this.cachedHistory.reduce((s, j) => s + j.print_duration_sec, 0),
        total_filament_used_mm: this.cachedHistory.reduce((s, j) => s + j.filament_used_mm, 0),
      });
    }

    const now = Date.now();
    if (now - this.lastSampleTs >= 900) {
      this.lastSampleTs = now;
      this.telemetry.temp_history.push({
        timestamp_ms: now,
        extruder: this.telemetry.extruder.actual,
        extruder_target: this.telemetry.extruder.target,
        bed: this.telemetry.bed.actual,
        bed_target: this.telemetry.bed.target,
        chamber: this.telemetry.chamber ? this.telemetry.chamber.actual : null,
      });
      if (this.telemetry.temp_history.length > MAX_TEMP_HISTORY) {
        this.telemetry.temp_history.shift();
      }
    }

    this.callbacks.onTelemetry(this.telemetry);
  }

  async sendGcode(script: string): Promise<void> {
    const clean = script.trim();
    if (!clean) return;
    this.emitConsole("command", clean);
    this.sendPacket({ method: "set", params: { gcodeCmd: clean } });
  }

  async setHeaterTemp(heater: "extruder" | "heater_bed" | "chamber", target: number): Promise<void> {
    const t = Math.round(Math.max(0, target));
    if (heater === "extruder") {
      this.sendPacket({ method: "set", params: { nozzleTempControl: t } });
    } else if (heater === "heater_bed") {
      this.sendPacket({ method: "set", params: { bedTempControl: { num: 0, val: t } } });
    } else {
      await this.sendGcode(`M141 S${t}`);
    }
  }

  async jog(axis: "X" | "Y" | "Z", deltaMm: number, feedrateMmMin = 3600): Promise<void> {
    const f = axis === "Z" ? Math.min(feedrateMmMin, 1200) : feedrateMmMin;
    await this.sendGcode(`G91\nG1 ${axis}${deltaMm.toFixed(2)} F${f.toFixed(0)}\nG90`);
  }

  async home(axes: "ALL" | "X" | "Y" | "Z" | "XY"): Promise<void> {
    await this.sendGcode(axes === "ALL" ? "G28" : axes === "XY" ? "G28 X Y" : `G28 ${axes}`);
  }

  async disableMotors(): Promise<void> {
    await this.sendGcode("M84");
  }

  async extrude(lengthMm: number, speedMmS: number): Promise<void> {
    await this.sendGcode(`M83\nG1 E${lengthMm.toFixed(1)} F${Math.max(60, speedMmS * 60).toFixed(0)}\nM82`);
  }

  async setFanSpeed(channel: string, pct: number): Promise<void> {
    const clamped = Math.round(Math.max(0, Math.min(100, pct)));
    if (channel === "fan" || channel === "part") {
      this.sendPacket({ method: "set", params: { modelFanPct: clamped } });
    } else if (channel === "aux") {
      this.sendPacket({ method: "set", params: { auxiliaryFanPct: clamped } });
    } else {
      this.sendPacket({ method: "set", params: { caseFanPct: clamped } });
    }
  }

  async setOutputPin(pinId: string, value01: number): Promise<void> {
    if (pinId === "lightSw") {
      this.sendPacket({ method: "set", params: { lightSw: value01 > 0.5 ? 1 : 0 } });
    } else {
      await this.sendGcode(`SET_PIN PIN=${pinId} VALUE=${value01.toFixed(2)}`);
    }
  }

  async setSpeedFactor(pct: number): Promise<void> {
    await this.sendGcode(`M220 S${Math.round(Math.max(10, Math.min(300, pct)))}`);
  }

  async setFlowFactor(pct: number): Promise<void> {
    await this.sendGcode(`M221 S${Math.round(Math.max(50, Math.min(150, pct)))}`);
  }

  async adjustZOffset(deltaMm: number): Promise<void> {
    const sign = deltaMm >= 0 ? "+" : "";
    await this.sendGcode(`SET_GCODE_OFFSET Z_ADJUST=${sign}${deltaMm.toFixed(3)} MOVE=1`);
  }

  async pausePrint(): Promise<void> {
    this.sendPacket({ method: "set", params: { pause: 1 } });
  }

  async resumePrint(): Promise<void> {
    this.sendPacket({ method: "set", params: { pause: 0 } });
  }

  async cancelPrint(): Promise<void> {
    this.sendPacket({ method: "set", params: { stop: 1 } });
  }

  async emergencyStop(): Promise<void> {
    this.emitConsole("error", "EMERGENCY STOP (M112) TRIGGERED");
    this.sendPacket({ method: "set", params: { gcodeCmd: "M112" } });
  }

  async firmwareRestart(): Promise<void> {
    await this.sendGcode("FIRMWARE_RESTART");
  }

  async klipperRestart(): Promise<void> {
    await this.sendGcode("RESTART");
  }

  async hostReboot(): Promise<void> {
    this.sendPacket({ method: "set", params: { reboot: 1 } });
  }

  async hostShutdown(): Promise<void> {
    this.sendPacket({ method: "set", params: { shutdown: 1 } });
  }

  async listGcodeFiles(): Promise<GcodeFileEntry[]> {
    this.sendPacket({ method: "get", params: { reqGcodeFile: 1 } });
    return this.cachedFiles;
  }

  async uploadGcode(file: File | Blob, filename: string, startPrint: boolean): Promise<void> {
    const fetchFn = resolveFetch(this.deps);
    const form = new FormData();
    form.append("file", file, filename);
    const url = buildCrealityUploadUrl(this.profile, this.bridge, filename);
    const resp = await fetchFn(url, {
      method: "POST",
      headers: bridgeHeaders(this.profile, this.bridge),
      body: form,
    });
    if (!resp.ok) {
      throw new Error(`Creality upload failed (${resp.status})`);
    }
    if (startPrint) {
      await this.startPrint(filename);
    } else {
      await this.listGcodeFiles();
    }
  }

  async startPrint(filename: string): Promise<void> {
    const target = filename.startsWith("/") ? filename : `/usr/data/printer_data/gcodes/${filename}`;
    this.sendPacket({ method: "set", params: { opGcodeFile: `printprt:${target}` } });
  }

  async deleteGcodeFile(filename: string): Promise<void> {
    const target = filename.startsWith("/") ? filename : `/usr/data/printer_data/gcodes/${filename}`;
    this.sendPacket({ method: "set", params: { opGcodeFile: `deleteprt:${target}` } });
  }

  async listConfigFiles(): Promise<ConfigFileEntry[]> {
    return [];
  }

  async readConfigFile(): Promise<string> {
    throw new Error("Config file editing requires rooted Klipper + Moonraker.");
  }

  async saveConfigFile(): Promise<void> {
    throw new Error("Config file editing requires rooted Klipper + Moonraker.");
  }

  async loadHistory(): Promise<{ jobs: PrintHistoryEntry[]; totals: PrintHistoryTotals }> {
    this.sendPacket({ method: "get", params: { reqHistory: 1 } });
    return {
      jobs: this.cachedHistory,
      totals: {
        total_jobs: this.cachedHistory.length,
        total_time_sec: this.cachedHistory.reduce((s, j) => s + j.total_duration_sec, 0),
        total_print_time_sec: this.cachedHistory.reduce((s, j) => s + j.print_duration_sec, 0),
        total_filament_used_mm: this.cachedHistory.reduce((s, j) => s + j.filament_used_mm, 0),
      },
    };
  }

  async calibrateBedMesh(): Promise<void> {
    await this.sendGcode("BED_MESH_CALIBRATE");
  }

  async loadBedMesh(): Promise<void> {
    await this.sendGcode("BED_MESH_PROFILE LOAD=default");
  }

  async clearBedMesh(): Promise<void> {
    await this.sendGcode("BED_MESH_CLEAR");
  }

  async excludeObject(): Promise<void> {
    throw new Error("Interactive Exclude Object requires Moonraker.");
  }

  async setCrealityAiToggle(key: "aiDetection" | "aiFirstFloor" | "aiPausePrint", enabled: boolean): Promise<void> {
    this.sendPacket({ method: "set", params: { [key]: enabled ? 1 : 0 } });
  }

  async setCrealitySpeedMode(mode: "silent" | "balanced" | "sport" | "ludicrous"): Promise<void> {
    const map = { silent: 0, balanced: 1, sport: 2, ludicrous: 3 };
    const pctMap = { silent: 50, balanced: 100, sport: 125, ludicrous: 150 };
    this.telemetry.creality.speed_mode = mode;
    this.telemetry.gcode_move.speed_factor = pctMap[mode] / 100;
    this.sendPacket({ method: "set", params: { printSpeedMode: map[mode] } });
    this.callbacks.onTelemetry(this.telemetry);
  }
}

// ===========================================================================
// 3. Interactive Demo Klipper + Creality K1 Max Simulator Adapter
// ===========================================================================

function buildSampleBedMeshMatrix(): number[][] {
  const rows = 7;
  const cols = 7;
  const matrix: number[][] = [];
  for (let r = 0; r < rows; r++) {
    const row: number[] = [];
    const yn = (r / (rows - 1)) * 2 - 1;
    for (let c = 0; c < cols; c++) {
      const xn = (c / (cols - 1)) * 2 - 1;
      const dome = 0.085 * (1 - xn * xn - 0.65 * yn * yn) + 0.025 * xn + 0.015 * Math.sin(yn * 2.2);
      row.push(Number(dome.toFixed(4)));
    }
    matrix.push(row);
  }
  return matrix;
}

export class DemoPrinterAdapter implements PrinterAdapter {
  readonly profile: PrinterProfile;
  private callbacks: PrinterAdapterCallbacks;
  private telemetry: PrinterTelemetry;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private consoleSeq = 1;
  private files: GcodeFileEntry[];
  private configFiles: Record<string, string>;
  private historyJobs: PrintHistoryEntry[];

  constructor(profile: PrinterProfile, callbacks: PrinterAdapterCallbacks) {
    this.profile = { ...profile };
    this.callbacks = callbacks;
    this.telemetry = createEmptyTelemetry(profile);

    this.files = [
      {
        path: "bladelab-R420-asia2026-part1of2.gcode",
        name: "bladelab-R420-asia2026-part1of2.gcode",
        size: 14_820_112,
        modified_epoch: Date.now() / 1000 - 1800,
        estimated_time_sec: 4320,
        layer_count: 280,
      },
      {
        path: "bladelab-R420-asia2026-part2of2.gcode",
        name: "bladelab-R420-asia2026-part2of2.gcode",
        size: 11_210_400,
        modified_epoch: Date.now() / 1000 - 7200,
        estimated_time_sec: 3480,
        layer_count: 240,
      },
      {
        path: "bladelab-nosecone-v2-adaptive.gcode",
        name: "bladelab-nosecone-v2-adaptive.gcode",
        size: 4_520_910,
        modified_epoch: Date.now() / 1000 - 14400,
        estimated_time_sec: 1920,
        layer_count: 145,
      },
      {
        path: "bladelab-gear4-25to1-plate.gcode",
        name: "bladelab-gear4-25to1-plate.gcode",
        size: 7_840_330,
        modified_epoch: Date.now() / 1000 - 86400,
        estimated_time_sec: 2700,
        layer_count: 96,
      },
    ];

    this.configFiles = {
      "printer.cfg": `[include macros.cfg]
[mcu]
serial: /dev/serial/by-id/usb-Klipper_stm32f401xc_demo

[printer]
kinematics: corexy
max_velocity: 600
max_accel: 20000
square_corner_velocity: 5.0

[stepper_x]
position_max: 300

[stepper_y]
position_max: 300

[stepper_z]
position_max: 300

[extruder]
nozzle_diameter: 0.400
filament_diameter: 1.750
control: pid
pid_Kp: 25.12
pid_Ki: 2.34
pid_Kd: 67.45

[heater_bed]
control: pid
pid_Kp: 62.50
pid_Ki: 1.05
pid_Kd: 412.0

[bed_mesh]
speed: 180
mesh_min: 15, 15
mesh_max: 285, 285
probe_count: 7, 7

[exclude_object]
`,
      "macros.cfg": `[gcode_macro START_PRINT]
gcode:
  G28
  BED_MESH_PROFILE LOAD=default

[gcode_macro END_PRINT]
gcode:
  G91
  G1 Z10 F900
  M104 S0
  M140 S0
  M84
`,
    };

    this.historyJobs = [
      {
        job_id: "job-demo-103",
        filename: "bladelab-gear4-25to1-plate.gcode",
        status: "completed",
        start_time_epoch: Date.now() / 1000 - 90000,
        total_duration_sec: 2684,
        print_duration_sec: 2510,
        filament_used_mm: 9420,
      },
      {
        job_id: "job-demo-102",
        filename: "bladelab-nosecone-v2-adaptive.gcode",
        status: "completed",
        start_time_epoch: Date.now() / 1000 - 172000,
        total_duration_sec: 1945,
        print_duration_sec: 1812,
        filament_used_mm: 6180,
      },
    ];
  }

  getTelemetry(): PrinterTelemetry {
    return this.telemetry;
  }

  private emitConsole(type: ConsoleLine["type"], message: string) {
    this.callbacks.onConsoleLine({
      id: this.consoleSeq++,
      timestamp_ms: Date.now(),
      type,
      message,
    });
  }

  async connect(): Promise<void> {
    const now = Date.now();
    const seededSamples = [];
    for (let i = 180; i >= 0; i--) {
      const t = now - i * 1000;
      const warm = Math.min(1, (180 - i) / 45);
      seededSamples.push({
        timestamp_ms: t,
        extruder: Number((28 + (215 - 28) * warm + Math.sin(i * 0.25) * 0.35).toFixed(1)),
        extruder_target: 215,
        bed: Number((26 + (60 - 26) * warm + Math.cos(i * 0.18) * 0.15).toFixed(1)),
        bed_target: 60,
        chamber: Number((24 + 12 * warm).toFixed(1)),
      });
    }

    this.telemetry = {
      ...createEmptyTelemetry(this.profile),
      connection_state: "connected",
      connection_error: null,
      klippy_state: "ready",
      klippy_message: "Simulated Klipper + Creality K1 Max ready",
      hostname: "creality-k1max-demo",
      firmware_version: "v0.12.0-demo",
      extruder: { name: "Extruder", actual: 215.1, target: 215, power: 0.42 },
      bed: { name: "Heated Bed", actual: 60.0, target: 60, power: 0.28 },
      chamber: { name: "Chamber", actual: 36.2, target: 0, power: 0 },
      toolhead: {
        position: [148.4, 152.1, 24.6, 4821.4],
        homed_axes: "xyz",
        max_velocity: 600,
        live_velocity: 185,
        live_extruder_velocity: 8.4,
        idle_state: "Printing",
      },
      gcode_move: { speed_factor: 1.0, extrude_factor: 1.0, homing_origin_z: -0.04 },
      print_job: {
        state: "printing",
        filename: "bladelab-R420-asia2026-part1of2.gcode",
        progress: 0.42,
        print_duration_sec: 1814,
        total_duration_sec: 1930,
        remaining_sec: 2505,
        filament_used_mm: 7420,
        current_layer: 118,
        total_layer: 280,
        message: "Printing BladeLab Winglet Root Segment",
        thumbnail_url: null,
      },
      fans: {
        part: { id: "fan", label: "Part Cooling", speed: 0.85, controllable: true },
        aux: { id: "fan_generic auxiliary", label: "Aux Side Fan", speed: 0.6, controllable: true },
        exhaust: { id: "fan_generic chamber", label: "Exhaust / Chamber Fan", speed: 0.35, controllable: true },
        extra: [],
      },
      outputs: {
        case_led: { id: "output_pin LED", label: "Case LED", value: 1, is_pwm: false },
        extra: [],
      },
      creality: {
        model: "Creality K1 Max (Demo)",
        ai_detection: true,
        ai_first_floor: true,
        ai_pause_print: false,
        speed_mode: "balanced",
      },
      macros: [
        "START_PRINT",
        "END_PRINT",
        "LOAD_FILAMENT",
        "UNLOAD_FILAMENT",
        "BED_MESH_CALIBRATE",
        "INPUT_SHAPER_CALIBRATE",
        "PID_EXTRUDER_215",
        "PID_BED_60",
        "SAFE_PARK",
        "CLEAN_NOZZLE",
      ],
      bed_mesh: {
        profile_name: "default",
        mesh_min: [15, 15],
        mesh_max: [285, 285],
        probed_matrix: buildSampleBedMeshMatrix(),
      },
      bed_mesh_profiles: ["default", "pla_60c", "asa_100c"],
      exclude_object: {
        objects: [
          {
            name: "blade_part1",
            center: [95, 145],
            polygon: [
              [42, 118],
              [148, 128],
              [148, 166],
              [42, 174],
            ],
          },
          {
            name: "blade_part2",
            center: [215, 145],
            polygon: [
              [164, 124],
              [266, 134],
              [266, 164],
              [164, 170],
            ],
          },
          {
            name: "support_fin_le",
            center: [95, 215],
            polygon: [
              [48, 198],
              [142, 198],
              [142, 232],
              [48, 232],
            ],
          },
          {
            name: "nosecone_v2",
            center: [215, 215],
            polygon: [
              [185, 185],
              [245, 185],
              [245, 245],
              [185, 245],
            ],
          },
        ],
        excluded_objects: [],
        current_object: "blade_part1",
      },
      capabilities: {
        bed_mesh: true,
        exclude_object: true,
        config_editor: true,
        macros: true,
        history: true,
        creality_native: true,
      },
      limits: {
        bed_x_mm: 300,
        bed_y_mm: 300,
        max_z_mm: 300,
        nozzle_diameter_mm: 0.4,
      },
      temp_history: seededSamples,
    };

    this.emitConsole("info", "Connected to BladeLab Interactive Demo Simulator (Creality K1 Max + Klipper).");
    this.emitConsole("response", "// Klipper state: Ready");
    this.callbacks.onGcodeHelp?.({
      G28: "Home specified axes",
      M104: "Set extruder temperature",
      M140: "Set bed temperature",
      M106: "Set part cooling fan speed",
      M220: "Set speed factor percentage",
      M221: "Set flow factor percentage",
      BED_MESH_CALIBRATE: "Probe bed mesh heightmap",
      EXCLUDE_OBJECT: "Cancel an object mid-print",
      FIRMWARE_RESTART: "Restart Klipper host & MCU",
    });
    this.callbacks.onFilesUpdated?.(this.files);
    this.callbacks.onHistoryUpdated?.(this.historyJobs, {
      total_jobs: this.historyJobs.length,
      total_time_sec: 4629,
      total_print_time_sec: 4322,
      total_filament_used_mm: 15600,
    });
    this.callbacks.onTelemetry(this.telemetry);

    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = setInterval(() => this.tick(), 1000);
  }

  disconnect(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.telemetry.connection_state = "disconnected";
    this.callbacks.onTelemetry(this.telemetry);
  }

  private tick() {
    const t = this.telemetry;
    if (t.klippy_state === "ready") {
      // Approach targets smoothly
      const stepTemp = (cur: number, tgt: number, rateUp: number, rateDown: number) => {
        const diff = tgt - cur;
        if (Math.abs(diff) < 0.2) return tgt + (Math.random() - 0.5) * 0.25;
        return cur + (diff > 0 ? Math.min(diff, rateUp) : Math.max(diff, -rateDown));
      };
      t.extruder.actual = Number(stepTemp(t.extruder.actual, t.extruder.target || 24, 3.8, 1.4).toFixed(1));
      t.extruder.power = t.extruder.target > 30 ? (t.extruder.actual < t.extruder.target - 2 ? 1.0 : 0.38) : 0;
      t.bed.actual = Number(stepTemp(t.bed.actual, t.bed.target || 24, 1.4, 0.5).toFixed(1));
      t.bed.power = t.bed.target > 30 ? (t.bed.actual < t.bed.target - 1 ? 0.95 : 0.26) : 0;

      if (t.print_job.state === "printing") {
        t.print_job.print_duration_sec += 1;
        t.print_job.total_duration_sec += 1;
        const speedMult = t.gcode_move.speed_factor;
        t.print_job.progress = Math.min(1, t.print_job.progress + 0.0004 * speedMult);
        t.print_job.current_layer = Math.max(
          1,
          Math.min(t.print_job.total_layer || 280, Math.round(t.print_job.progress * (t.print_job.total_layer || 280))),
        );
        t.print_job.remaining_sec =
          t.print_job.progress >= 1
            ? 0
            : Math.round(((1 - t.print_job.progress) / 0.0004) / Math.max(0.2, speedMult));
        t.print_job.filament_used_mm += 3.2 * speedMult;

        // Orbit simulated toolhead over current object
        const phase = Date.now() / 1100;
        t.toolhead.position = [
          Number((150 + Math.cos(phase) * 58).toFixed(2)),
          Number((150 + Math.sin(phase * 1.4) * 32).toFixed(2)),
          Number((0.2 + (t.print_job.current_layer || 1) * 0.2).toFixed(2)),
          Number((t.toolhead.position[3] + 0.35).toFixed(1)),
        ];
        t.toolhead.live_velocity = Number((180 * speedMult).toFixed(1));
        t.toolhead.idle_state = "Printing";
        const objs = t.exclude_object.objects.filter(
          (o) => !t.exclude_object.excluded_objects.includes(o.name),
        );
        if (objs.length > 0) {
          t.exclude_object.current_object = objs[Math.floor(t.print_job.print_duration_sec / 6) % objs.length].name;
        }
        if (t.print_job.progress >= 1) {
          t.print_job.state = "complete";
          t.toolhead.live_velocity = 0;
          t.toolhead.idle_state = "Ready";
          this.emitConsole("info", `Print completed: ${t.print_job.filename}`);
        }
      }
    }

    t.temp_history.push({
      timestamp_ms: Date.now(),
      extruder: t.extruder.actual,
      extruder_target: t.extruder.target,
      bed: t.bed.actual,
      bed_target: t.bed.target,
      chamber: t.chamber ? t.chamber.actual : null,
    });
    if (t.temp_history.length > MAX_TEMP_HISTORY) t.temp_history.shift();
    this.callbacks.onTelemetry(t);
  }

  async sendGcode(script: string): Promise<void> {
    const lines = script
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (const cmd of lines) {
      this.emitConsole("command", cmd);
      const upper = cmd.toUpperCase();
      if (upper === "M112") {
        await this.emergencyStop();
        return;
      }
      if (upper === "FIRMWARE_RESTART" || upper === "RESTART") {
        this.telemetry.klippy_state = "ready";
        this.telemetry.klippy_message = "Simulated Klipper ready after restart";
        this.emitConsole("response", "// Klipper state: Ready");
        continue;
      }
      if (this.telemetry.klippy_state === "shutdown") {
        this.emitConsole("error", "!! Klipper is shutdown. Run FIRMWARE_RESTART first.");
        continue;
      }
      if (upper.startsWith("G28")) {
        this.telemetry.toolhead.homed_axes = "xyz";
        this.telemetry.toolhead.position = [150, 150, 10, this.telemetry.toolhead.position[3]];
        this.emitConsole("response", "// Homed XYZ");
      } else if (upper.startsWith("M84")) {
        this.telemetry.toolhead.homed_axes = "";
        this.emitConsole("response", "// Steppers disabled");
      } else if (upper.startsWith("M104") || upper.startsWith("M109")) {
        const s = /S(\d+(?:\.\d+)?)/i.exec(cmd);
        if (s) this.telemetry.extruder.target = Number.parseFloat(s[1]);
        this.emitConsole("response", `// Extruder target = ${this.telemetry.extruder.target}°C`);
      } else if (upper.startsWith("M140") || upper.startsWith("M190")) {
        const s = /S(\d+(?:\.\d+)?)/i.exec(cmd);
        if (s) this.telemetry.bed.target = Number.parseFloat(s[1]);
        this.emitConsole("response", `// Bed target = ${this.telemetry.bed.target}°C`);
      } else if (upper.startsWith("M106")) {
        const s = /S(\d+)/i.exec(cmd);
        const raw = s ? Number.parseInt(s[1], 10) : 255;
        this.telemetry.fans.part.speed = Math.max(0, Math.min(1, raw / 255));
      } else if (upper === "M107") {
        this.telemetry.fans.part.speed = 0;
      } else if (upper.startsWith("M220")) {
        const s = /S(\d+(?:\.\d+)?)/i.exec(cmd);
        if (s) this.telemetry.gcode_move.speed_factor = Number.parseFloat(s[1]) / 100;
      } else if (upper.startsWith("M221")) {
        const s = /S(\d+(?:\.\d+)?)/i.exec(cmd);
        if (s) this.telemetry.gcode_move.extrude_factor = Number.parseFloat(s[1]) / 100;
      } else if (upper.startsWith("SET_GCODE_OFFSET")) {
        const adj = /Z_ADJUST=([+-\d.]+)/i.exec(cmd);
        if (adj) {
          this.telemetry.gcode_move.homing_origin_z = Number(
            (this.telemetry.gcode_move.homing_origin_z + Number.parseFloat(adj[1])).toFixed(3),
          );
        }
      } else if (upper.startsWith("BED_MESH_CALIBRATE")) {
        this.telemetry.bed_mesh = {
          profile_name: "default",
          mesh_min: [15, 15],
          mesh_max: [285, 285],
          probed_matrix: buildSampleBedMeshMatrix(),
        };
        this.emitConsole("response", "// Mesh Bed Leveling complete (7x7)");
      } else if (upper.startsWith("BED_MESH_CLEAR")) {
        this.telemetry.bed_mesh = null;
        this.emitConsole("response", "// Bed mesh cleared");
      } else if (upper.startsWith("EXCLUDE_OBJECT")) {
        const m = /NAME=["']?([^"'\s]+)["']?/i.exec(cmd);
        if (m && !this.telemetry.exclude_object.excluded_objects.includes(m[1])) {
          this.telemetry.exclude_object.excluded_objects.push(m[1]);
          this.emitConsole("response", `// Excluded object '${m[1]}'`);
        }
      } else if (upper.startsWith("G1 ") || upper.startsWith("G0 ")) {
        const mx = /X([+-\d.]+)/i.exec(cmd);
        const my = /Y([+-\d.]+)/i.exec(cmd);
        const mz = /Z([+-\d.]+)/i.exec(cmd);
        const me = /E([+-\d.]+)/i.exec(cmd);
        const pos = this.telemetry.toolhead.position;
        this.telemetry.toolhead.position = [
          mx ? Math.max(0, Math.min(300, pos[0] + Number.parseFloat(mx[1]))) : pos[0],
          my ? Math.max(0, Math.min(300, pos[1] + Number.parseFloat(my[1]))) : pos[1],
          mz ? Math.max(0, Math.min(300, pos[2] + Number.parseFloat(mz[1]))) : pos[2],
          me ? pos[3] + Number.parseFloat(me[1]) : pos[3],
        ];
      } else {
        this.emitConsole("response", `ok (${cmd})`);
      }
    }
    this.callbacks.onTelemetry(this.telemetry);
  }

  async setHeaterTemp(heater: "extruder" | "heater_bed" | "chamber", target: number): Promise<void> {
    if (heater === "extruder") this.telemetry.extruder.target = target;
    else if (heater === "heater_bed") this.telemetry.bed.target = target;
    else if (this.telemetry.chamber) this.telemetry.chamber.target = target;
    this.emitConsole("command", `SET_HEATER_TEMPERATURE HEATER=${heater} TARGET=${target}`);
    this.callbacks.onTelemetry(this.telemetry);
  }

  async jog(axis: "X" | "Y" | "Z", deltaMm: number): Promise<void> {
    await this.sendGcode(`G91\nG1 ${axis}${deltaMm.toFixed(2)} F3000\nG90`);
  }

  async home(axes: "ALL" | "X" | "Y" | "Z" | "XY"): Promise<void> {
    await this.sendGcode(axes === "ALL" ? "G28" : `G28 ${axes}`);
  }

  async disableMotors(): Promise<void> {
    await this.sendGcode("M84");
  }

  async extrude(lengthMm: number, speedMmS: number): Promise<void> {
    await this.sendGcode(`M83\nG1 E${lengthMm.toFixed(1)} F${(speedMmS * 60).toFixed(0)}\nM82`);
  }

  async setFanSpeed(channel: string, pct: number): Promise<void> {
    const val = Math.max(0, Math.min(1, pct / 100));
    if (channel === "fan") this.telemetry.fans.part.speed = val;
    else if (channel.includes("aux") && this.telemetry.fans.aux) this.telemetry.fans.aux.speed = val;
    else if (this.telemetry.fans.exhaust) this.telemetry.fans.exhaust.speed = val;
    this.callbacks.onTelemetry(this.telemetry);
  }

  async setOutputPin(pinId: string, value01: number): Promise<void> {
    if (this.telemetry.outputs.case_led && (pinId.includes("LED") || pinId === "lightSw")) {
      this.telemetry.outputs.case_led.value = value01;
    }
    this.callbacks.onTelemetry(this.telemetry);
  }

  async setSpeedFactor(pct: number): Promise<void> {
    await this.sendGcode(`M220 S${Math.round(pct)}`);
  }

  async setFlowFactor(pct: number): Promise<void> {
    await this.sendGcode(`M221 S${Math.round(pct)}`);
  }

  async adjustZOffset(deltaMm: number): Promise<void> {
    await this.sendGcode(`SET_GCODE_OFFSET Z_ADJUST=${deltaMm.toFixed(3)} MOVE=1`);
  }

  async pausePrint(): Promise<void> {
    this.telemetry.print_job.state = "paused";
    this.telemetry.toolhead.live_velocity = 0;
    this.emitConsole("info", "Print paused");
    this.callbacks.onTelemetry(this.telemetry);
  }

  async resumePrint(): Promise<void> {
    this.telemetry.print_job.state = "printing";
    this.emitConsole("info", "Print resumed");
    this.callbacks.onTelemetry(this.telemetry);
  }

  async cancelPrint(): Promise<void> {
    this.telemetry.print_job.state = "cancelled";
    this.telemetry.toolhead.live_velocity = 0;
    this.telemetry.extruder.target = 0;
    this.telemetry.bed.target = 0;
    this.emitConsole("info", "Print cancelled");
    this.callbacks.onTelemetry(this.telemetry);
  }

  async emergencyStop(): Promise<void> {
    this.telemetry.klippy_state = "shutdown";
    this.telemetry.klippy_message = "Shutdown due to M112 Emergency Stop";
    this.telemetry.print_job.state = "error";
    this.telemetry.extruder.target = 0;
    this.telemetry.bed.target = 0;
    this.telemetry.toolhead.live_velocity = 0;
    this.emitConsole("error", "!! Shutdown due to M112 Emergency Stop. Run FIRMWARE_RESTART to recover.");
    this.callbacks.onTelemetry(this.telemetry);
  }

  async firmwareRestart(): Promise<void> {
    await this.sendGcode("FIRMWARE_RESTART");
  }

  async klipperRestart(): Promise<void> {
    await this.sendGcode("RESTART");
  }

  async hostReboot(): Promise<void> {
    this.emitConsole("info", "Simulated host reboot complete.");
  }

  async hostShutdown(): Promise<void> {
    this.emitConsole("info", "Simulated host shutdown acknowledged.");
  }

  async listGcodeFiles(): Promise<GcodeFileEntry[]> {
    this.callbacks.onFilesUpdated?.(this.files);
    return this.files;
  }

  async uploadGcode(file: File | Blob, filename: string, startPrint: boolean): Promise<void> {
    this.files.unshift({
      path: filename,
      name: filename,
      size: file.size || 120_000,
      modified_epoch: Date.now() / 1000,
      layer_count: 160,
    });
    this.callbacks.onFilesUpdated?.(this.files);
    this.emitConsole("info", `Uploaded ${filename}`);
    if (startPrint) await this.startPrint(filename);
  }

  async startPrint(filename: string): Promise<void> {
    this.telemetry.print_job = {
      state: "printing",
      filename,
      progress: 0.02,
      print_duration_sec: 12,
      total_duration_sec: 12,
      remaining_sec: 2400,
      filament_used_mm: 45,
      current_layer: 2,
      total_layer: 200,
      message: `Printing ${filename}`,
      thumbnail_url: null,
    };
    this.telemetry.extruder.target = 215;
    this.telemetry.bed.target = 60;
    this.emitConsole("info", `Started print: ${filename}`);
    this.callbacks.onTelemetry(this.telemetry);
  }

  async deleteGcodeFile(filename: string): Promise<void> {
    this.files = this.files.filter((f) => f.name !== filename && f.path !== filename);
    this.callbacks.onFilesUpdated?.(this.files);
  }

  async listConfigFiles(): Promise<ConfigFileEntry[]> {
    return Object.entries(this.configFiles).map(([p, content]) => ({
      path: p,
      size: content.length,
      modified_epoch: Date.now() / 1000,
    }));
  }

  async readConfigFile(filePath: string): Promise<string> {
    return this.configFiles[filePath] ?? "";
  }

  async saveConfigFile(filePath: string, content: string, firmwareRestartAfter: boolean): Promise<void> {
    this.configFiles[filePath] = content;
    this.emitConsole("info", `Saved ${filePath} (Demo)`);
    if (firmwareRestartAfter) await this.firmwareRestart();
  }

  async loadHistory(): Promise<{ jobs: PrintHistoryEntry[]; totals: PrintHistoryTotals }> {
    const totals: PrintHistoryTotals = {
      total_jobs: this.historyJobs.length,
      total_time_sec: this.historyJobs.reduce((s, j) => s + j.total_duration_sec, 0),
      total_print_time_sec: this.historyJobs.reduce((s, j) => s + j.print_duration_sec, 0),
      total_filament_used_mm: this.historyJobs.reduce((s, j) => s + j.filament_used_mm, 0),
    };
    this.callbacks.onHistoryUpdated?.(this.historyJobs, totals);
    return { jobs: this.historyJobs, totals };
  }

  async calibrateBedMesh(): Promise<void> {
    await this.sendGcode("BED_MESH_CALIBRATE");
  }

  async loadBedMesh(profileName: string): Promise<void> {
    this.telemetry.bed_mesh = {
      profile_name: profileName,
      mesh_min: [15, 15],
      mesh_max: [285, 285],
      probed_matrix: buildSampleBedMeshMatrix(),
    };
    this.emitConsole("response", `// Loaded bed mesh profile '${profileName}'`);
    this.callbacks.onTelemetry(this.telemetry);
  }

  async clearBedMesh(): Promise<void> {
    await this.sendGcode("BED_MESH_CLEAR");
  }

  async excludeObject(name: string): Promise<void> {
    await this.sendGcode(`EXCLUDE_OBJECT NAME=${name}`);
  }

  async setCrealityAiToggle(key: "aiDetection" | "aiFirstFloor" | "aiPausePrint", enabled: boolean): Promise<void> {
    if (key === "aiDetection") this.telemetry.creality.ai_detection = enabled;
    else if (key === "aiFirstFloor") this.telemetry.creality.ai_first_floor = enabled;
    else this.telemetry.creality.ai_pause_print = enabled;
    this.callbacks.onTelemetry(this.telemetry);
  }

  async setCrealitySpeedMode(mode: "silent" | "balanced" | "sport" | "ludicrous"): Promise<void> {
    const pctMap = { silent: 50, balanced: 100, sport: 125, ludicrous: 150 };
    this.telemetry.creality.speed_mode = mode;
    this.telemetry.gcode_move.speed_factor = pctMap[mode] / 100;
    this.emitConsole("info", `Speed mode -> ${mode.toUpperCase()} (${pctMap[mode]}%)`);
    this.callbacks.onTelemetry(this.telemetry);
  }
}

// ===========================================================================
// 4. Factory & Bridge Helpers
// ===========================================================================

export function createPrinterAdapter(
  profile: PrinterProfile,
  bridge: BridgeConfig,
  callbacks: PrinterAdapterCallbacks,
  deps: ClientDeps = {},
): PrinterAdapter {
  if (profile.protocol === "demo") {
    return new DemoPrinterAdapter(profile, callbacks);
  }
  if (profile.protocol === "creality_stock") {
    return new CrealityStockAdapter(profile, bridge, callbacks, deps);
  }
  return new MoonrakerAdapter(profile, bridge, callbacks, deps);
}

export async function checkBridgeHealth(
  bridge: BridgeConfig,
  fetchFn?: FetchLike,
): Promise<BridgeHealthStatus> {
  const fn = fetchFn ?? resolveFetch();
  const base = (bridge.url || DEFAULT_BRIDGE_URL).replace(/\/+$/, "");
  const headers: Record<string, string> = {};
  if (bridge.token) headers["X-BladeLab-Bridge-Token"] = bridge.token;
  const resp = await fn(`${base}/bridge/health`, { headers });
  if (!resp.ok) {
    throw new Error(`Bridge health check failed (HTTP ${resp.status})`);
  }
  return (await resp.json()) as BridgeHealthStatus;
}

export async function discoverLanPrinters(
  bridge: BridgeConfig,
  fetchFn?: FetchLike,
): Promise<DiscoveredPrinter[]> {
  const fn = fetchFn ?? resolveFetch();
  const base = (bridge.url || DEFAULT_BRIDGE_URL).replace(/\/+$/, "");
  const headers: Record<string, string> = {};
  if (bridge.token) headers["X-BladeLab-Bridge-Token"] = bridge.token;
  const resp = await fn(`${base}/bridge/discover`, { headers });
  if (!resp.ok) {
    throw new Error(`LAN discovery failed (HTTP ${resp.status})`);
  }
  const data = (await resp.json()) as { printers?: DiscoveredPrinter[] };
  return Array.isArray(data.printers) ? data.printers : [];
}

export async function listBridgeNetworks(
  bridge: BridgeConfig,
  fetchFn?: FetchLike,
): Promise<BridgeNetworkInfo[]> {
  const fn = fetchFn ?? resolveFetch();
  const base = (bridge.url || DEFAULT_BRIDGE_URL).replace(/\/+$/, "");
  const headers: Record<string, string> = {};
  if (bridge.token) headers["X-BladeLab-Bridge-Token"] = bridge.token;
  const resp = await fn(`${base}/bridge/networks`, { headers });
  if (!resp.ok) {
    throw new Error(`Network enumeration failed (HTTP ${resp.status})`);
  }
  const data = (await resp.json()) as { networks?: BridgeNetworkInfo[] };
  return Array.isArray(data.networks) ? data.networks : [];
}

export async function probeSingleLanHost(
  bridge: BridgeConfig,
  host: string,
  fetchFn?: FetchLike,
): Promise<DiscoveredPrinter[]> {
  const fn = fetchFn ?? resolveFetch();
  const base = (bridge.url || DEFAULT_BRIDGE_URL).replace(/\/+$/, "");
  const headers: Record<string, string> = {};
  if (bridge.token) headers["X-BladeLab-Bridge-Token"] = bridge.token;
  const resp = await fn(`${base}/bridge/probe?host=${encodeURIComponent(host.trim())}`, { headers });
  if (!resp.ok) {
    let msg = `Host probe failed (HTTP ${resp.status})`;
    try {
      const err = (await resp.json()) as { error?: string };
      if (err.error) msg = err.error;
    } catch {
      // Ignore
    }
    throw new Error(msg);
  }
  const data = (await resp.json()) as { printers?: DiscoveredPrinter[] };
  return Array.isArray(data.printers) ? data.printers : [];
}

export function parseSseEventBlock(block: string): { event: string; data: unknown } | null {
  const lines = block.split(/\r?\n/);
  let eventName = "message";
  const dataLines: string[] = [];
  for (const line of lines) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trim());
    }
  }
  if (dataLines.length === 0) return null;
  const raw = dataLines.join("\n");
  try {
    return { event: eventName, data: JSON.parse(raw) };
  } catch {
    return { event: eventName, data: raw };
  }
}

export async function streamLanDiscovery(
  bridge: BridgeConfig,
  opts: { subnet?: string; signal?: AbortSignal; maxHost?: number } = {},
  callbacks: {
    onStart?: (info: { subnets?: string[]; total?: number; networks?: BridgeNetworkInfo[] }) => void;
    onProgress?: (progress: WifiScanProgress) => void;
    onDevice?: (device: DiscoveredPrinter) => void;
  } = {},
  fetchFn?: FetchLike,
): Promise<DiscoveredPrinter[]> {
  const fn = fetchFn ?? resolveFetch();
  const base = (bridge.url || DEFAULT_BRIDGE_URL).replace(/\/+$/, "");
  const params = new URLSearchParams();
  if (opts.subnet) params.set("subnet", opts.subnet.trim());
  if (opts.maxHost) params.set("max_host", String(opts.maxHost));
  const qs = params.toString();
  const url = `${base}/bridge/discover/stream${qs ? `?${qs}` : ""}`;
  const headers: Record<string, string> = {};
  if (bridge.token) headers["X-BladeLab-Bridge-Token"] = bridge.token;

  const resp = await fn(url, { headers, signal: opts.signal });
  if (!resp.ok || !resp.body) {
    throw new Error(`Wi-Fi scan stream failed (HTTP ${resp.status})`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const collected: DiscoveredPrinter[] = [];
  let donePrinters: DiscoveredPrinter[] | null = null;

  const handleBlock = (block: string) => {
    const parsed = parseSseEventBlock(block);
    if (!parsed) return;
    if (parsed.event === "start") {
      callbacks.onStart?.(parsed.data as { subnets?: string[]; total?: number; networks?: BridgeNetworkInfo[] });
    } else if (parsed.event === "progress") {
      callbacks.onProgress?.(parsed.data as WifiScanProgress);
    } else if (parsed.event === "device") {
      const dev = parsed.data as DiscoveredPrinter;
      collected.push(dev);
      callbacks.onDevice?.(dev);
    } else if (parsed.event === "done") {
      const d = parsed.data as { printers?: DiscoveredPrinter[] };
      if (Array.isArray(d?.printers)) donePrinters = d.printers;
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sepIdx = buffer.search(/\r?\n\r?\n/);
    while (sepIdx !== -1) {
      const block = buffer.slice(0, sepIdx);
      const match = /\r?\n\r?\n/.exec(buffer.slice(sepIdx));
      buffer = buffer.slice(sepIdx + (match?.[0].length ?? 2));
      handleBlock(block);
      sepIdx = buffer.search(/\r?\n\r?\n/);
    }
  }
  if (buffer.trim()) handleBlock(buffer);
  return donePrinters ?? collected;
}

/**
 * Best-effort direct browser probe for local http:// or https:// Moonraker URLs when no bridge is active.
 */
export async function probeBrowserLocalPrinters(
  targets: string[],
  fetchFn?: FetchLike,
): Promise<DiscoveredPrinter[]> {
  const fn = fetchFn ?? resolveFetch();
  const found: DiscoveredPrinter[] = [];
  await Promise.all(
    targets.map(async (raw) => {
      const trimmed = raw.trim().replace(/\/+$/, "");
      if (!trimmed) return;
      const isHttps = trimmed.startsWith("https://");
      const base = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}:7125`;
      try {
        const ac = new AbortController();
        const t = setTimeout(() => ac.abort(), 900);
        const resp = await fn(`${base}/server/info`, { signal: ac.signal });
        clearTimeout(t);
        if (!resp.ok) return;
        const json = (await resp.json()) as { result?: { klippy_state?: string } };
        if (!json?.result) return;
        const u = new URL(base);
        const port = u.port ? Number.parseInt(u.port, 10) : isHttps ? 443 : 7125;
        found.push({
          host: u.hostname,
          port,
          protocol: "moonraker",
          label: `Moonraker (${u.hostname}:${port})`,
          model: u.hostname,
          status_text: String(json.result.klippy_state || "ready"),
          camera_url: `${u.protocol}//${u.hostname}:8080/?action=stream`,
          web_ui_url: `${u.protocol}//${u.hostname}/`,
          is_creality_rooted: false,
          discovery_source: "browser",
        });
      } catch {
        // Unreachable or blocked by CORS/Mixed-Content
      }
    }),
  );
  return found;
}

export async function sliceViaBridge(
  bridge: BridgeConfig,
  modelBytes: Uint8Array,
  filename: string,
  opts: { layerHeight?: number; infill?: number; slicerId?: string } = {},
  fetchFn?: FetchLike,
): Promise<{ gcodeBytes: Uint8Array; gcodeFilename: string }> {
  const fn = fetchFn ?? resolveFetch();
  const base = (bridge.url || DEFAULT_BRIDGE_URL).replace(/\/+$/, "");
  const params = new URLSearchParams({
    filename,
    layer_height: String(opts.layerHeight ?? 0.16),
    infill: String(opts.infill ?? 25),
  });
  if (opts.slicerId) params.set("slicer_id", opts.slicerId);
  const headers: Record<string, string> = {
    "Content-Type": "application/octet-stream",
  };
  if (bridge.token) headers["X-BladeLab-Bridge-Token"] = bridge.token;
  const copy = new Uint8Array(modelBytes.byteLength);
  copy.set(modelBytes);
  const resp = await fn(`${base}/bridge/slice?${params.toString()}`, {
    method: "POST",
    headers,
    body: copy.buffer,
  });
  if (!resp.ok) {
    let msg = `Slice failed (HTTP ${resp.status})`;
    try {
      const errJson = (await resp.json()) as { error?: string };
      if (errJson.error) msg = errJson.error;
    } catch {
      // Ignore
    }
    throw new Error(msg);
  }
  const buf = await resp.arrayBuffer();
  const outName =
    resp.headers.get("X-Slice-Filename") ||
    `${filename.replace(/\.(stl|3mf)$/i, "")}.gcode`;
  return {
    gcodeBytes: new Uint8Array(buf),
    gcodeFilename: outName,
  };
}
