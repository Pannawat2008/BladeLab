/**
 * BladeLab Printer / Device Studio — Types, Storage, URL Builders & Setup Generators
 * Pure TypeScript with zero DOM dependencies so Node tests can import directly.
 */

export const PRINTER_PROFILES_STORAGE_KEY = "bladelab.printers.v1";
export const BRIDGE_CONFIG_STORAGE_KEY = "bladelab.bridge.v1";
export const DEFAULT_BRIDGE_URL = "http://127.0.0.1:7135";

export type PrinterProtocol = "moonraker" | "creality_stock" | "demo";
export type ConnectionMode = "direct" | "bridge";
export type CameraStreamMode = "mjpeg" | "snapshot" | "webrtc";
export type PrinterConnectionState = "disconnected" | "connecting" | "connected" | "error";

export interface PrinterProfile {
  id: string;
  name: string;
  protocol: PrinterProtocol;
  connection_mode: ConnectionMode;
  host: string;
  port: number;
  use_tls: boolean;
  api_key: string;
  camera_url: string;
  camera_mode: CameraStreamMode;
  camera_rotate: 0 | 90 | 180 | 270;
  camera_flip_h: boolean;
  camera_flip_v: boolean;
  web_ui_url: string;
  bed_x_mm: number;
  bed_y_mm: number;
  max_z_mm: number;
  nozzle_diameter_mm: number;
  is_creality_rooted: boolean;
}

export interface BridgeConfig {
  url: string;
  token: string;
}

export interface HeaterTelemetry {
  name: string;
  actual: number;
  target: number;
  power: number; // 0..1
}

export interface FanTelemetry {
  id: string;
  label: string;
  speed: number; // 0..1
  controllable: boolean;
}

export interface OutputPinTelemetry {
  id: string;
  label: string;
  value: number; // 0..1
  is_pwm: boolean;
}

export interface BedMeshData {
  profile_name: string;
  mesh_min: [number, number];
  mesh_max: [number, number];
  probed_matrix: number[][];
}

export interface ExcludeObjectPoly {
  name: string;
  center: [number, number];
  polygon: Array<[number, number]>;
}

export interface ExcludeObjectState {
  objects: ExcludeObjectPoly[];
  excluded_objects: string[];
  current_object: string | null;
}

export interface PrintJobTelemetry {
  state: "standby" | "printing" | "paused" | "complete" | "cancelled" | "error";
  filename: string;
  progress: number; // 0..1
  print_duration_sec: number;
  total_duration_sec: number;
  remaining_sec: number | null;
  filament_used_mm: number;
  current_layer: number | null;
  total_layer: number | null;
  message: string;
  thumbnail_url: string | null;
}

export interface CrealityTelemetryExtras {
  model: string;
  ai_detection: boolean | null;
  ai_first_floor: boolean | null;
  ai_pause_print: boolean | null;
  speed_mode: "silent" | "balanced" | "sport" | "ludicrous" | null;
}

export interface PrinterCapabilities {
  bed_mesh: boolean;
  exclude_object: boolean;
  config_editor: boolean;
  macros: boolean;
  history: boolean;
  creality_native: boolean;
}

export interface PrinterLimits {
  bed_x_mm: number;
  bed_y_mm: number;
  max_z_mm: number;
  nozzle_diameter_mm: number;
}

export interface TemperatureSample {
  timestamp_ms: number;
  extruder: number;
  extruder_target: number;
  bed: number;
  bed_target: number;
  chamber: number | null;
}

export interface PrinterTelemetry {
  connection_state: PrinterConnectionState;
  connection_error: string | null;
  klippy_state: "ready" | "startup" | "shutdown" | "error" | "disconnected";
  klippy_message: string;
  hostname: string;
  firmware_version: string;
  extruder: HeaterTelemetry;
  bed: HeaterTelemetry;
  chamber: HeaterTelemetry | null;
  extra_sensors: HeaterTelemetry[];
  toolhead: {
    position: [number, number, number, number];
    homed_axes: string;
    max_velocity: number;
    live_velocity: number;
    live_extruder_velocity: number;
    idle_state: string;
  };
  gcode_move: {
    speed_factor: number; // 1.0 = 100%
    extrude_factor: number; // 1.0 = 100%
    homing_origin_z: number; // baby-step Z offset mm
  };
  print_job: PrintJobTelemetry;
  fans: {
    part: FanTelemetry;
    aux: FanTelemetry | null;
    exhaust: FanTelemetry | null;
    extra: FanTelemetry[];
  };
  outputs: {
    case_led: OutputPinTelemetry | null;
    extra: OutputPinTelemetry[];
  };
  creality: CrealityTelemetryExtras;
  macros: string[];
  bed_mesh: BedMeshData | null;
  bed_mesh_profiles: string[];
  exclude_object: ExcludeObjectState;
  capabilities: PrinterCapabilities;
  limits: PrinterLimits;
  temp_history: TemperatureSample[];
}

export interface GcodeFileEntry {
  path: string;
  name: string;
  size: number;
  modified_epoch: number;
  estimated_time_sec?: number;
  layer_count?: number;
  filament_total_mm?: number;
  slicer?: string;
  thumbnail_url?: string | null;
}

export interface PrintHistoryEntry {
  job_id: string;
  filename: string;
  status: string;
  start_time_epoch: number;
  total_duration_sec: number;
  print_duration_sec: number;
  filament_used_mm: number;
}

export interface PrintHistoryTotals {
  total_jobs: number;
  total_time_sec: number;
  total_print_time_sec: number;
  total_filament_used_mm: number;
}

export interface ConfigFileEntry {
  path: string;
  size: number;
  modified_epoch: number;
}

export interface ConsoleLine {
  id: number;
  timestamp_ms: number;
  type: "command" | "response" | "error" | "info";
  message: string;
}

export interface BridgeNetworkInfo {
  name: string;
  ip: string;
  subnet: string;
  kind: "wifi" | "ethernet" | "virtual" | "other";
  recommended: boolean;
}

export interface WifiScanProgress {
  scanned: number;
  total: number;
  pct: number;
  subnet: string;
  phase: string;
}

export interface DiscoveredPrinter {
  host: string;
  port: number;
  protocol: "moonraker" | "creality_stock";
  label: string;
  camera_url: string;
  web_ui_url: string;
  is_creality_rooted: boolean;
  model?: string;
  hostname?: string;
  firmware?: string;
  status_text?: string;
  nozzle_temp?: number | null;
  bed_temp?: number | null;
  has_camera?: boolean;
  latency_ms?: number;
  discovery_source?: "mdns" | "udp" | "subnet" | "probe" | "browser";
}

export interface BridgeSlicerInfo {
  id: string;
  name: string;
  path: string;
}

export interface BridgeHealthStatus {
  ok: boolean;
  version: string;
  host: string;
  port: number;
  auth_required: boolean;
  slicers: BridgeSlicerInfo[];
}

export interface ConnectionSafetyDiagnosis {
  status: "ok" | "warn" | "blocked";
  title: string;
  detail: string;
}

export function defaultPrinterProfiles(): PrinterProfile[] {
  return [
    {
      id: "demo-k1max",
      name: "Demo — Creality K1 Max (Simulated)",
      protocol: "demo",
      connection_mode: "direct",
      host: "demo.local",
      port: 7125,
      use_tls: false,
      api_key: "",
      camera_url: "",
      camera_mode: "mjpeg",
      camera_rotate: 0,
      camera_flip_h: false,
      camera_flip_v: false,
      web_ui_url: "",
      bed_x_mm: 300,
      bed_y_mm: 300,
      max_z_mm: 300,
      nozzle_diameter_mm: 0.4,
      is_creality_rooted: true,
    },
  ];
}

export function createBlankPrinterProfile(
  protocol: PrinterProtocol = "moonraker",
  overrides: Partial<PrinterProfile> = {},
): PrinterProfile {
  const isCreality = protocol === "creality_stock";
  const host = overrides.host || "192.168.1.50";
  return {
    id: `printer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: isCreality ? "Creality K1 / V3 (Stock OS)" : "Klipper / Moonraker Printer",
    protocol,
    connection_mode: isCreality ? "bridge" : "direct",
    host,
    port: isCreality ? 9999 : 7125,
    use_tls: false,
    api_key: "",
    camera_url: `http://${host}:8080/?action=stream`,
    camera_mode: "mjpeg",
    camera_rotate: 0,
    camera_flip_h: false,
    camera_flip_v: false,
    web_ui_url: `http://${host}/`,
    bed_x_mm: isCreality ? 220 : 250,
    bed_y_mm: isCreality ? 220 : 250,
    max_z_mm: 250,
    nozzle_diameter_mm: 0.4,
    is_creality_rooted: false,
    ...overrides,
  };
}

export function createEmptyTelemetry(profile: PrinterProfile): PrinterTelemetry {
  return {
    connection_state: "disconnected",
    connection_error: null,
    klippy_state: "disconnected",
    klippy_message: "Not connected",
    hostname: profile.host,
    firmware_version: "",
    extruder: { name: "Extruder", actual: 0, target: 0, power: 0 },
    bed: { name: "Heated Bed", actual: 0, target: 0, power: 0 },
    chamber: null,
    extra_sensors: [],
    toolhead: {
      position: [0, 0, 0, 0],
      homed_axes: "",
      max_velocity: 300,
      live_velocity: 0,
      live_extruder_velocity: 0,
      idle_state: "Idle",
    },
    gcode_move: {
      speed_factor: 1.0,
      extrude_factor: 1.0,
      homing_origin_z: 0,
    },
    print_job: {
      state: "standby",
      filename: "",
      progress: 0,
      print_duration_sec: 0,
      total_duration_sec: 0,
      remaining_sec: null,
      filament_used_mm: 0,
      current_layer: null,
      total_layer: null,
      message: "",
      thumbnail_url: null,
    },
    fans: {
      part: { id: "fan", label: "Part Cooling", speed: 0, controllable: true },
      aux: null,
      exhaust: null,
      extra: [],
    },
    outputs: {
      case_led: null,
      extra: [],
    },
    creality: {
      model: profile.protocol === "creality_stock" ? "Creality Klipper OS" : "",
      ai_detection: null,
      ai_first_floor: null,
      ai_pause_print: null,
      speed_mode: null,
    },
    macros: [],
    bed_mesh: null,
    bed_mesh_profiles: [],
    exclude_object: {
      objects: [],
      excluded_objects: [],
      current_object: null,
    },
    capabilities: {
      bed_mesh: profile.protocol !== "creality_stock",
      exclude_object: profile.protocol !== "creality_stock",
      config_editor: profile.protocol !== "creality_stock",
      macros: profile.protocol !== "creality_stock",
      history: true,
      creality_native: profile.protocol === "creality_stock" || profile.is_creality_rooted,
    },
    limits: {
      bed_x_mm: profile.bed_x_mm,
      bed_y_mm: profile.bed_y_mm,
      max_z_mm: profile.max_z_mm,
      nozzle_diameter_mm: profile.nozzle_diameter_mm,
    },
    temp_history: [],
  };
}

export function loadPrinterProfilesFromStorage(): PrinterProfile[] {
  if (typeof localStorage === "undefined") return defaultPrinterProfiles();
  try {
    const raw = localStorage.getItem(PRINTER_PROFILES_STORAGE_KEY);
    if (!raw) return defaultPrinterProfiles();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return defaultPrinterProfiles();
    return parsed as PrinterProfile[];
  } catch {
    return defaultPrinterProfiles();
  }
}

export function savePrinterProfilesToStorage(profiles: PrinterProfile[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(PRINTER_PROFILES_STORAGE_KEY, JSON.stringify(profiles));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadBridgeConfigFromStorage(): BridgeConfig {
  if (typeof localStorage === "undefined") return { url: DEFAULT_BRIDGE_URL, token: "" };
  try {
    const raw = localStorage.getItem(BRIDGE_CONFIG_STORAGE_KEY);
    if (!raw) return { url: DEFAULT_BRIDGE_URL, token: "" };
    const parsed = JSON.parse(raw) as Partial<BridgeConfig>;
    return {
      url: typeof parsed.url === "string" && parsed.url.trim() ? parsed.url.trim().replace(/\/+$/, "") : DEFAULT_BRIDGE_URL,
      token: typeof parsed.token === "string" ? parsed.token : "",
    };
  } catch {
    return { url: DEFAULT_BRIDGE_URL, token: "" };
  }
}

export function saveBridgeConfigToStorage(cfg: BridgeConfig): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      BRIDGE_CONFIG_STORAGE_KEY,
      JSON.stringify({
        url: (cfg.url || DEFAULT_BRIDGE_URL).trim().replace(/\/+$/, ""),
        token: cfg.token || "",
      }),
    );
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Parses a pasted host, IP:port, or full HTTP/HTTPS URL into normalized host/port/use_tls.
 */
export function parsePrinterHostPort(
  rawInput: string,
  defaultPort = 7125,
): { host: string; port: number; use_tls: boolean } {
  const trimmed = (rawInput || "").trim();
  if (!trimmed) {
    return { host: "", port: defaultPort, use_tls: false };
  }
  if (/^https?:\/\//i.test(trimmed) || /^wss?:\/\//i.test(trimmed)) {
    try {
      const normalized = trimmed.replace(/^wss:\/\//i, "https://").replace(/^ws:\/\//i, "http://");
      const u = new URL(normalized);
      const use_tls = u.protocol === "https:";
      const port = u.port ? Number.parseInt(u.port, 10) : use_tls ? 443 : defaultPort;
      return { host: u.hostname, port: Number.isFinite(port) ? port : defaultPort, use_tls };
    } catch {
      // Fallback below
    }
  }
  const clean = trimmed.replace(/\/+$/, "");
  const colonIdx = clean.lastIndexOf(":");
  if (colonIdx > 0 && !clean.includes("]")) {
    const maybePort = Number.parseInt(clean.slice(colonIdx + 1), 10);
    if (Number.isFinite(maybePort) && maybePort >= 1 && maybePort <= 65535) {
      return { host: clean.slice(0, colonIdx), port: maybePort, use_tls: maybePort === 443 };
    }
  }
  return { host: clean, port: defaultPort, use_tls: defaultPort === 443 };
}

/**
 * Diagnoses Mixed-Content / CORS safety before opening a socket from GitHub Pages (HTTPS).
 */
export function diagnoseConnectionSafety(
  pageProtocol: string,
  profile: PrinterProfile,
  bridgeUrl: string,
): ConnectionSafetyDiagnosis {
  if (profile.protocol === "demo") {
    return {
      status: "ok",
      title: "Interactive Demo Simulator",
      detail: "Runs locally in your browser with simulated Klipper telemetry, 3D bed mesh, and G-code interpreter.",
    };
  }

  if (!profile.host.trim()) {
    return {
      status: "blocked",
      title: "Missing Printer Host",
      detail: "Enter a printer LAN IP (e.g. 192.168.1.50), .local hostname, or HTTPS tunnel domain.",
    };
  }

  if (profile.protocol === "creality_stock" && profile.connection_mode === "direct") {
    return {
      status: pageProtocol === "https:" ? "blocked" : "warn",
      title: "Stock Creality OS Requires Local LAN Bridge",
      detail:
        "Unrooted Creality firmware exposes ws://:9999 without TLS or CORS. Switch Connection Mode to 'Via Local LAN Bridge' and run bladelab-bridge.mjs.",
    };
  }

  if (profile.connection_mode === "bridge") {
    const cleanBridge = (bridgeUrl || DEFAULT_BRIDGE_URL).trim();
    const isLocalBridge =
      /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(cleanBridge) ||
      cleanBridge.startsWith("https://");
    if (!isLocalBridge && pageProtocol === "https:") {
      return {
        status: "blocked",
        title: "Bridge URL Blocked on HTTPS",
        detail: "Browsers allow HTTPS sites to reach http://127.0.0.1 or http://localhost, or an https:// bridge.",
      };
    }
    return {
      status: "ok",
      title: "Local LAN Bridge Path Ready",
      detail: `Relays through ${cleanBridge} with CORS + Private Network Access headers and LAN-only guard.`,
    };
  }

  // Direct Moonraker mode
  if (pageProtocol === "https:" && !profile.use_tls) {
    return {
      status: "blocked",
      title: "Mixed-Content Blocked on GitHub Pages (HTTPS → HTTP)",
      detail:
        "GitHub Pages uses HTTPS, so browsers block plain http:// / ws:// LAN connections. Either enable 'HTTPS / WSS Tunnel' (Cloudflare/Tailscale) or switch Connection Mode to 'Via Local LAN Bridge'.",
    };
  }

  if (profile.use_tls) {
    return {
      status: "ok",
      title: "Direct HTTPS / WSS Tunnel",
      detail: "Ensure moonraker.conf [authorization] cors_domains includes https://pannawat2008.github.io.",
    };
  }

  return {
    status: "ok",
    title: "Direct Local Dev Connection",
    detail: "Direct HTTP/WS connection works from local http:// dev servers when moonraker.conf allows your origin.",
  };
}

function appendBridgeToken(urlStr: string, token: string): string {
  if (!token) return urlStr;
  const sep = urlStr.includes("?") ? "&" : "?";
  return `${urlStr}${sep}bridge_token=${encodeURIComponent(token)}`;
}

export function buildMoonrakerHttpUrl(
  profile: PrinterProfile,
  bridge: BridgeConfig,
  apiPath: string,
): string {
  const cleanPath = apiPath.startsWith("/") ? apiPath : `/${apiPath}`;
  if (profile.connection_mode === "bridge") {
    const base = (bridge.url || DEFAULT_BRIDGE_URL).replace(/\/+$/, "");
    return `${base}/bridge/moonraker/http?host=${encodeURIComponent(profile.host)}&port=${profile.port}&path=${encodeURIComponent(cleanPath)}`;
  }
  const scheme = profile.use_tls ? "https" : "http";
  const omitPort = (profile.use_tls && profile.port === 443) || (!profile.use_tls && profile.port === 80);
  return `${scheme}://${profile.host}${omitPort ? "" : `:${profile.port}`}${cleanPath}`;
}

export function buildMoonrakerWsUrl(
  profile: PrinterProfile,
  bridge: BridgeConfig,
  oneshotToken = "",
): string {
  if (profile.connection_mode === "bridge") {
    const base = (bridge.url || DEFAULT_BRIDGE_URL).replace(/\/+$/, "");
    const wsBase = base.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://");
    const raw = `${wsBase}/bridge/moonraker/ws?host=${encodeURIComponent(profile.host)}&port=${profile.port}&path=${encodeURIComponent("/websocket")}${oneshotToken ? `&token=${encodeURIComponent(oneshotToken)}` : ""}`;
    return appendBridgeToken(raw, bridge.token);
  }
  const scheme = profile.use_tls ? "wss" : "ws";
  const omitPort = (profile.use_tls && profile.port === 443) || (!profile.use_tls && profile.port === 80);
  return `${scheme}://${profile.host}${omitPort ? "" : `:${profile.port}`}/websocket${oneshotToken ? `?token=${encodeURIComponent(oneshotToken)}` : ""}`;
}

export function buildCrealityWsUrl(profile: PrinterProfile, bridge: BridgeConfig): string {
  if (profile.connection_mode === "bridge") {
    const base = (bridge.url || DEFAULT_BRIDGE_URL).replace(/\/+$/, "");
    const wsBase = base.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://");
    return appendBridgeToken(
      `${wsBase}/bridge/creality/ws?host=${encodeURIComponent(profile.host)}&port=${profile.port || 9999}`,
      bridge.token,
    );
  }
  const scheme = profile.use_tls ? "wss" : "ws";
  return `${scheme}://${profile.host}:${profile.port || 9999}/`;
}

export function buildCrealityUploadUrl(
  profile: PrinterProfile,
  bridge: BridgeConfig,
  filename: string,
): string {
  const safeName = encodeURIComponent(filename.split(/[\\/]/).pop() || "bladelab.gcode");
  if (profile.connection_mode === "bridge") {
    const base = (bridge.url || DEFAULT_BRIDGE_URL).replace(/\/+$/, "");
    return `${base}/bridge/creality/upload?host=${encodeURIComponent(profile.host)}&port=80&filename=${safeName}`;
  }
  return `http://${profile.host}:80/upload/${safeName}`;
}

export function buildCameraResolvedUrl(profile: PrinterProfile, bridge: BridgeConfig): string {
  const raw = (profile.camera_url || "").trim();
  if (!raw) return "";
  if (profile.connection_mode === "bridge" && raw.startsWith("http://")) {
    const base = (bridge.url || DEFAULT_BRIDGE_URL).replace(/\/+$/, "");
    return appendBridgeToken(`${base}/bridge/camera?url=${encodeURIComponent(raw)}`, bridge.token);
  }
  return raw;
}

export function buildEmbeddedWebUiUrl(profile: PrinterProfile, bridge: BridgeConfig): string {
  const raw = (profile.web_ui_url || "").trim();
  const fallbackPort = profile.protocol === "creality_stock" ? 80 : profile.port === 7125 ? 80 : profile.port;
  const fallback = raw || `${profile.use_tls ? "https" : "http"}://${profile.host}:${fallbackPort}/`;
  if (profile.connection_mode === "bridge") {
    try {
      const parsed = new URL(fallback);
      if (parsed.protocol === "http:") {
        const base = (bridge.url || DEFAULT_BRIDGE_URL).replace(/\/+$/, "");
        const p = parsed.port ? Number.parseInt(parsed.port, 10) : 80;
        const rawBridgeUi = `${base}/bridge/ui/${encodeURIComponent(parsed.hostname)}/${p}${parsed.pathname}${parsed.search}`;
        return appendBridgeToken(rawBridgeUi, bridge.token);
      }
    } catch {
      // Fallback below
    }
  }
  return fallback;
}

export function buildMoonrakerCorsSnippet(origin = "https://pannawat2008.github.io"): string {
  return `[authorization]
cors_domains:
    ${origin}
    http://localhost:5173
    http://127.0.0.1:5173
trusted_clients:
    127.0.0.1/32
    10.0.0.0/8
    172.16.0.0/12
    192.168.0.0/16`;
}

export function buildCloudflaredSnippet(lanUrl = "http://192.168.1.50:7125"): string {
  return `# Quick temporary HTTPS tunnel (prints a *.trycloudflare.com URL):
cloudflared tunnel --url ${lanUrl}`;
}

export function buildTailscaleSnippet(port = 7125): string {
  return `# Expose Moonraker over your Tailnet HTTPS URL:
tailscale serve --bg ${port}`;
}

export function buildBridgeLauncherBat(port = 7135, token = ""): string {
  const tokenFlag = token ? ` --token "${token}"` : "";
  return `@echo off
title BladeLab Printer Bridge (Port ${port})
cd /d "%~dp0"
where node >nul 2>nul
if %ERRORLEVEL% NEQ 0 (
  echo Node.js 18+ is required. Install from https://nodejs.org/
  pause
  exit /b 1
)
node bladelab-bridge.mjs --port ${port}${tokenFlag}
pause
`;
}

export function buildBridgeLauncherSh(port = 7135, token = ""): string {
  const tokenFlag = token ? ` --token '${token.replace(/'/g, "'\\''")}'` : "";
  return `#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
exec node bladelab-bridge.mjs --port ${port}${tokenFlag}
`;
}
