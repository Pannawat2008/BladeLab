/**
 * BladeLab Printer / Device Studio UI Controller
 * Manages Left Inspector (#device-inspector) & Right Main Stage (#device-stage)
 * for Rooted Klipper/Moonraker, Stock Creality OS, and Interactive Demo mode.
 */

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { UiStyleMode } from "./state.ts";
import {
  DEFAULT_BRIDGE_URL,
  buildBridgeLauncherBat,
  buildBridgeLauncherSh,
  buildCameraResolvedUrl,
  buildCloudflaredSnippet,
  buildEmbeddedWebUiUrl,
  buildMoonrakerCorsSnippet,
  buildTailscaleSnippet,
  createBlankPrinterProfile,
  createEmptyTelemetry,
  diagnoseConnectionSafety,
  loadBridgeConfigFromStorage,
  loadPrinterProfilesFromStorage,
  parsePrinterHostPort,
  saveBridgeConfigToStorage,
  savePrinterProfilesToStorage,
  type BridgeConfig,
  type BridgeHealthStatus,
  type BridgeNetworkInfo,
  type ConfigFileEntry,
  type ConsoleLine,
  type DiscoveredPrinter,
  type GcodeFileEntry,
  type PrintHistoryEntry,
  type PrintHistoryTotals,
  type PrinterProfile,
  type PrinterProtocol,
  type PrinterTelemetry,
  type WifiScanProgress,
} from "./printer-types.ts";
import {
  checkBridgeHealth,
  createPrinterAdapter,
  listBridgeNetworks,
  probeBrowserLocalPrinters,
  probeSingleLanHost,
  sliceViaBridge,
  streamLanDiscovery,
  type PrinterAdapter,
} from "./printer-client.ts";
import {
  buildBedMeshThreeGeometry,
  inspectThermalChartAtX,
  renderBedMesh2DSvg,
  renderDemoWebcamSvg,
  renderExcludeObjectSvg,
  renderThermalChartSvg,
} from "./printer-charts.ts";

export interface DeviceStudioCallbacks {
  getTheme: () => UiStyleMode;
  onToast: (message: string, isError?: boolean) => void;
  onSyncPrinterToBuildFit: (limits: {
    name: string;
    bed_x_mm: number;
    bed_y_mm: number;
    max_z_mm: number;
    nozzle_diameter_mm: number;
  }) => void;
  onGetPrintableBytes: (
    target: "blade_stl" | "blade_3mf" | "nose_stl" | "gearbox_stl",
  ) => { bytes: Uint8Array; filename: string };
  onTriggerDownloadExport: (
    target: "blade_stl" | "blade_3mf" | "split_stl" | "split_3mf" | "nose_stl" | "gearbox_stl",
  ) => void;
}

export interface DeviceStudioHandle {
  setActive(active: boolean): void;
  setTheme(theme: UiStyleMode): void;
  refreshCadSummary(): void;
}

type InspectorTab = "control" | "macros" | "cad" | "connect";
type StageTab = "overview" | "console" | "bedmesh" | "exclude" | "files" | "config" | "webui";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec < 0) return "–";
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  return `${m}m ${String(r).padStart(2, "0")}s`;
}

function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

function downloadTextBlob(content: string, filename: string, mime = "text/plain") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function initDeviceStudio(callbacks: DeviceStudioCallbacks): DeviceStudioHandle {
  const inspectorEl = document.getElementById("device-inspector");
  const stageEl = document.getElementById("device-stage");
  const railDotEl = document.getElementById("rail-device-dot");

  if (!inspectorEl || !stageEl) {
    return {
      setActive: () => {},
      setTheme: () => {},
      refreshCadSummary: () => {},
    };
  }

  let isActive = false;
  let hasAutoConnected = false;
  let theme: UiStyleMode = callbacks.getTheme();

  let profiles: PrinterProfile[] = loadPrinterProfilesFromStorage();
  let activeProfileId: string = profiles[0]?.id || "demo-k1max";
  let bridgeConfig: BridgeConfig = loadBridgeConfigFromStorage();

  let inspectorTab: InspectorTab = "control";
  let stageTab: StageTab = "overview";
  let jogStepMm = 10;
  let extrudeLenMm = 10;
  let extrudeSpeedMmS = 5;

  let adapter: PrinterAdapter | null = null;
  let telemetry: PrinterTelemetry = createEmptyTelemetry(
    profiles.find((p) => p.id === activeProfileId) || profiles[0]!,
  );
  let consoleLines: ConsoleLine[] = [];
  let gcodeHelp: Record<string, string> = {};
  let gcodeFiles: GcodeFileEntry[] = [];
  let historyJobs: PrintHistoryEntry[] = [];
  let historyTotals: PrintHistoryTotals = {
    total_jobs: 0,
    total_time_sec: 0,
    total_print_time_sec: 0,
    total_filament_used_mm: 0,
  };
  let configFiles: ConfigFileEntry[] = [];
  let activeConfigPath = "printer.cfg";
  let activeConfigContent = "";
  let configDirty = false;
  let fileSearch = "";
  let macroSearch = "";
  let hideTempPolls = true;
  let consoleHistory: string[] = [];
  let consoleHistIdx = -1;

  let camPaused = false;
  let camFullscreen = false;
  let snapshotInterval: ReturnType<typeof setInterval> | null = null;
  let snapshotTick = 0;

  let bridgeHealth: BridgeHealthStatus | null = null;
  let bridgeError: string | null = null;
  let discoveredPrinters: DiscoveredPrinter[] = [];
  let isScanningLan = false;
  let wifiModalOpen = false;
  let bridgeNetworks: BridgeNetworkInfo[] = [];
  let selectedSubnet = "";
  let customSubnet = "";
  let wifiProgress: WifiScanProgress | null = null;
  let wifiScanController: AbortController | null = null;
  let wifiScanError: string | null = null;
  let quickProbeInput = "";
  let quickProbeBusy = false;
  let wifiPollTimer: ReturnType<typeof setInterval> | null = null;
  let isSlicing = false;
  let slicePartTarget: "blade_stl" | "blade_3mf" | "nose_stl" | "gearbox_stl" = "blade_stl";
  let sliceLayerHeight = 0.16;
  let sliceInfillPct = 25;
  let sliceAutoStart = false;

  let meshViewMode: "3d" | "2d" = "3d";
  let meshExaggeration = 40;
  let meshWireframe = false;
  let meshZeroPlane = true;

  let editingProfileId: string | null = null;
  let confirmPrompt: { label: string; action: () => Promise<void> } | null = null;

  // Lazy Three.js Bed Mesh context
  let meshRenderer: THREE.WebGLRenderer | null = null;
  let meshScene: THREE.Scene | null = null;
  let meshCamera: THREE.PerspectiveCamera | null = null;
  let meshControls: OrbitControls | null = null;
  let meshSurfaceObj: THREE.Mesh | null = null;
  let meshWireObj: THREE.Mesh | null = null;
  let meshZeroObj: THREE.Mesh | null = null;
  let meshResizeObserver: ResizeObserver | null = null;
  let meshAnimFrame = 0;

  function activeProfile(): PrinterProfile {
    return profiles.find((p) => p.id === activeProfileId) || profiles[0]!;
  }

  function updateRailDot() {
    if (!railDotEl) return;
    const p = activeProfile();
    const state =
      telemetry.connection_state === "connected" && p.protocol === "demo"
        ? "demo"
        : telemetry.connection_state;
    railDotEl.setAttribute("data-state", state);
  }

  function disposeBedMesh3D() {
    if (meshAnimFrame) {
      cancelAnimationFrame(meshAnimFrame);
      meshAnimFrame = 0;
    }
    if (meshResizeObserver) {
      meshResizeObserver.disconnect();
      meshResizeObserver = null;
    }
    if (meshControls) {
      meshControls.dispose();
      meshControls = null;
    }
    if (meshSurfaceObj) {
      meshSurfaceObj.geometry.dispose();
      (meshSurfaceObj.material as THREE.Material).dispose();
      meshSurfaceObj = null;
    }
    if (meshWireObj) {
      meshWireObj.geometry.dispose();
      (meshWireObj.material as THREE.Material).dispose();
      meshWireObj = null;
    }
    if (meshZeroObj) {
      meshZeroObj.geometry.dispose();
      (meshZeroObj.material as THREE.Material).dispose();
      meshZeroObj = null;
    }
    if (meshRenderer) {
      meshRenderer.dispose();
      meshRenderer = null;
    }
    meshScene = null;
    meshCamera = null;
  }

  function syncBedMesh3DData() {
    const wrap = document.getElementById("device-bedmesh-3d-wrap");
    if (!wrap || !isActive || stageTab !== "bedmesh" || meshViewMode !== "3d") {
      disposeBedMesh3D();
      return;
    }

    if (!meshRenderer) {
      try {
        const w = Math.max(280, wrap.clientWidth || 560);
        const h = Math.max(220, wrap.clientHeight || 340);
        meshScene = new THREE.Scene();
        meshScene.background = new THREE.Color(theme === "atelier" ? 0xf4f6f9 : 0x11161f);
        meshCamera = new THREE.PerspectiveCamera(40, w / h, 1, 2000);
        meshCamera.position.set(260, 210, 280);

        meshRenderer = new THREE.WebGLRenderer({ antialias: true });
        meshRenderer.setPixelRatio(Math.min(devicePixelRatio, 2));
        meshRenderer.setSize(w, h);
        wrap.innerHTML = "";
        wrap.appendChild(meshRenderer.domElement);

        meshControls = new OrbitControls(meshCamera, meshRenderer.domElement);
        meshControls.enableDamping = true;
        meshControls.dampingFactor = 0.08;
        meshControls.target.set(0, 0, 0);

        const hemi = new THREE.HemisphereLight(0xffffff, 0x334155, 1.1);
        meshScene.add(hemi);
        const dir = new THREE.DirectionalLight(0xffffff, 0.9);
        dir.position.set(160, 260, 140);
        meshScene.add(dir);

        meshResizeObserver = new ResizeObserver(() => {
          if (!meshRenderer || !meshCamera || !wrap) return;
          const nw = Math.max(200, wrap.clientWidth);
          const nh = Math.max(200, wrap.clientHeight);
          meshCamera.aspect = nw / nh;
          meshCamera.updateProjectionMatrix();
          meshRenderer.setSize(nw, nh);
        });
        meshResizeObserver.observe(wrap);

        const loop = () => {
          if (!meshRenderer || !meshScene || !meshCamera) return;
          meshControls?.update();
          meshRenderer.render(meshScene, meshCamera);
          meshAnimFrame = requestAnimationFrame(loop);
        };
        meshAnimFrame = requestAnimationFrame(loop);
      } catch {
        meshViewMode = "2d";
        renderStage();
        return;
      }
    }

    if (!meshScene) return;
    meshScene.background = new THREE.Color(theme === "atelier" ? 0xf4f6f9 : 0x11161f);

    if (meshSurfaceObj) {
      meshScene.remove(meshSurfaceObj);
      meshSurfaceObj.geometry.dispose();
      (meshSurfaceObj.material as THREE.Material).dispose();
      meshSurfaceObj = null;
    }
    if (meshWireObj) {
      meshScene.remove(meshWireObj);
      meshWireObj.geometry.dispose();
      (meshWireObj.material as THREE.Material).dispose();
      meshWireObj = null;
    }
    if (meshZeroObj) {
      meshScene.remove(meshZeroObj);
      meshZeroObj.geometry.dispose();
      (meshZeroObj.material as THREE.Material).dispose();
      meshZeroObj = null;
    }

    if (!telemetry.bed_mesh) return;
    const bundle = buildBedMeshThreeGeometry(telemetry.bed_mesh, meshExaggeration);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(bundle.positions, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(bundle.colors, 3));
    geo.setIndex(new THREE.BufferAttribute(bundle.indices, 1));
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.45,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });
    meshSurfaceObj = new THREE.Mesh(geo, mat);
    meshScene.add(meshSurfaceObj);

    if (meshWireframe) {
      const wireMat = new THREE.MeshBasicMaterial({
        color: theme === "atelier" ? 0x1e293b : 0xe2e8f0,
        wireframe: true,
        transparent: true,
        opacity: 0.32,
      });
      meshWireObj = new THREE.Mesh(geo.clone(), wireMat);
      meshScene.add(meshWireObj);
    }

    if (meshZeroPlane) {
      const planeGeo = new THREE.PlaneGeometry(bundle.width_mm, bundle.depth_mm);
      planeGeo.rotateX(-Math.PI / 2);
      const planeMat = new THREE.MeshBasicMaterial({
        color: theme === "atelier" ? 0x0284c7 : 0x38bdf8,
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
      });
      meshZeroObj = new THREE.Mesh(planeGeo, planeMat);
      meshScene.add(meshZeroObj);
    }
  }

  function stopSnapshotLoop() {
    if (snapshotInterval) {
      clearInterval(snapshotInterval);
      snapshotInterval = null;
    }
  }

  function syncSnapshotLoop() {
    stopSnapshotLoop();
    const prof = activeProfile();
    if (
      isActive &&
      stageTab === "overview" &&
      !camPaused &&
      prof.protocol !== "demo" &&
      prof.camera_mode === "snapshot" &&
      prof.camera_url
    ) {
      snapshotInterval = setInterval(() => {
        snapshotTick++;
        const img = document.getElementById("device-cam-img") as HTMLImageElement | null;
        if (img) {
          const base = buildCameraResolvedUrl(prof, bridgeConfig);
          const sep = base.includes("?") ? "&" : "?";
          img.src = `${base}${sep}_ts=${Date.now()}_${snapshotTick}`;
        }
      }, 1000);
    }
  }

  async function runAction(label: string, fn: () => Promise<void>) {
    try {
      await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      callbacks.onToast(`${label}: ${msg}`, true);
    }
  }

  function requestConfirm(label: string, action: () => Promise<void>) {
    confirmPrompt = { label, action };
    renderAll();
  }

  async function connectActiveProfile() {
    if (adapter) {
      adapter.disconnect();
      adapter = null;
    }
    const prof = activeProfile();
    consoleLines = [];
    gcodeFiles = [];
    configFiles = [];
    activeConfigContent = "";
    configDirty = false;
    telemetry = createEmptyTelemetry(prof);
    updateRailDot();
    renderAll();

    adapter = createPrinterAdapter(prof, bridgeConfig, {
      onTelemetry: (next) => {
        telemetry = next;
        updateRailDot();
        if (isActive) updateLiveElements();
      },
      onConsoleLine: (line) => {
        consoleLines.push(line);
        if (consoleLines.length > 300) consoleLines.shift();
        if (isActive && (stageTab === "overview" || stageTab === "console")) {
          renderConsoleFeed();
        }
      },
      onGcodeHelp: (help) => {
        gcodeHelp = help;
      },
      onFilesUpdated: (files) => {
        gcodeFiles = files;
        if (isActive && stageTab === "files") renderStage();
      },
      onHistoryUpdated: (jobs, totals) => {
        historyJobs = jobs;
        historyTotals = totals;
        if (isActive && stageTab === "files") renderStage();
      },
    });

    try {
      await adapter.connect();
      if (telemetry.capabilities.config_editor) {
        try {
          configFiles = await adapter.listConfigFiles();
          if (configFiles.some((f) => f.path === "printer.cfg")) {
            activeConfigPath = "printer.cfg";
            activeConfigContent = await adapter.readConfigFile("printer.cfg");
          }
        } catch {
          // Optional
        }
      }
      renderAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      callbacks.onToast(`Printer connect failed: ${msg}`, true);
      renderAll();
    }
  }

  async function refreshBridgeHealth() {
    bridgeError = null;
    try {
      bridgeHealth = await checkBridgeHealth(bridgeConfig);
      renderAll();
      if (wifiModalOpen) updateWifiModalView();
    } catch (err) {
      bridgeHealth = null;
      bridgeError = err instanceof Error ? err.message : String(err);
      renderAll();
      if (wifiModalOpen) updateWifiModalView();
    }
  }

  function wifiIconSvg(): string {
    return `<svg class="wifi-btn-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M1.8 6.2a9.5 9.5 0 0 1 12.4 0"/><path d="M4.2 8.9a6 6 0 0 1 7.6 0"/><path d="M6.6 11.6a2.5 2.5 0 0 1 2.8 0"/><circle cx="8" cy="13.6" r="0.8" fill="currentColor" stroke="none"/></svg>`;
  }

  function mergeDiscoveredPrinters(incoming: DiscoveredPrinter[]) {
    const merged = [...discoveredPrinters];
    for (const item of incoming) {
      const idx = merged.findIndex(
        (d) =>
          d.host.toLowerCase() === item.host.toLowerCase() &&
          d.port === item.port &&
          d.protocol === item.protocol,
      );
      if (idx >= 0) {
        merged[idx] = { ...merged[idx], ...item };
      } else {
        merged.push(item);
      }
    }
    discoveredPrinters = merged;
  }

  function connectDiscoveredPrinter(dp: DiscoveredPrinter) {
    const preferredMode: "direct" | "bridge" =
      dp.discovery_source === "browser" && !bridgeHealth ? "direct" : "bridge";
    const existing = profiles.find(
      (p) =>
        p.protocol === dp.protocol &&
        p.host.toLowerCase() === dp.host.toLowerCase() &&
        p.port === dp.port,
    );
    if (existing) {
      const nextName =
        existing.name.startsWith("New ") && (dp.model || dp.label) ? dp.model || dp.label : existing.name;
      profiles = profiles.map((p) =>
        p.id === existing.id
          ? {
              ...p,
              name: nextName,
              camera_url: existing.camera_url || dp.camera_url,
              web_ui_url: existing.web_ui_url || dp.web_ui_url,
              is_creality_rooted: dp.is_creality_rooted,
              connection_mode: preferredMode,
            }
          : p,
      );
      activeProfileId = existing.id;
      editingProfileId = existing.id;
    } else {
      const created = createBlankPrinterProfile(dp.protocol, {
        name: dp.model || dp.label,
        host: dp.host,
        port: dp.port,
        connection_mode: preferredMode,
        camera_url: dp.camera_url,
        web_ui_url: dp.web_ui_url,
        is_creality_rooted: dp.is_creality_rooted,
      });
      profiles.push(created);
      activeProfileId = created.id;
      editingProfileId = created.id;
    }
    savePrinterProfilesToStorage(profiles);
    closeWifiModal();
    void connectActiveProfile();
    callbacks.onToast(`Connecting to ${dp.model || dp.label} (${dp.host})`);
  }

  function renderWifiDevicesListHtml(): string {
    if (discoveredPrinters.length === 0) {
      if (isScanningLan) {
        return `<div class="wifi-empty-state">Listening for mDNS / Creality UDP beacons and scanning Wi-Fi subnet...</div>`;
      }
      if (!bridgeHealth) {
        return `<div class="wifi-empty-state">No printers found yet. Start the BladeLab Bridge above for automatic full-subnet Wi-Fi scanning, or enter an IP below for quick probe.</div>`;
      }
      return `<div class="wifi-empty-state">No printers found on this subnet yet. Try switching adapters, entering a custom /24 subnet, or using Quick Probe below.</div>`;
    }
    return discoveredPrinters
      .map((dp, idx) => {
        const title = dp.model || dp.label;
        const protoLabel = dp.protocol === "moonraker" ? "Moonraker / Klipper" : "Creality Stock";
        const tempsText =
          typeof dp.nozzle_temp === "number" || typeof dp.bed_temp === "number"
            ? `N ${typeof dp.nozzle_temp === "number" ? dp.nozzle_temp.toFixed(0) : "–"}° · B ${typeof dp.bed_temp === "number" ? dp.bed_temp.toFixed(0) : "–"}°`
            : "";
        return `
          <div class="wifi-device-card">
            <div class="wifi-device-main">
              <div class="wifi-device-title-row">
                <strong>${escapeHtml(title)}</strong>
                ${dp.hostname && dp.hostname !== title ? `<span class="wifi-host-pill">${escapeHtml(dp.hostname)}</span>` : ""}
              </div>
              <div class="wifi-badge-row">
                <span class="wifi-chip wifi-chip-proto" data-proto="${dp.protocol}">${escapeHtml(protoLabel)}</span>
                <span class="wifi-chip mono">${escapeHtml(dp.host)}:${dp.port}</span>
                ${dp.firmware ? `<span class="wifi-chip">${escapeHtml(dp.firmware)}</span>` : ""}
                ${typeof dp.latency_ms === "number" ? `<span class="wifi-chip mono">${dp.latency_ms}ms</span>` : ""}
                ${dp.has_camera ? `<span class="wifi-chip wifi-chip-ok">Cam OK</span>` : ""}
                ${dp.status_text ? `<span class="wifi-chip">${escapeHtml(dp.status_text)}</span>` : ""}
                ${tempsText ? `<span class="wifi-chip mono">${escapeHtml(tempsText)}</span>` : ""}
                ${dp.discovery_source ? `<span class="wifi-chip wifi-chip-src">${escapeHtml(dp.discovery_source.toUpperCase())}</span>` : ""}
              </div>
            </div>
            <button type="button" class="btn-primary btn-mini" data-wifi-connect="${idx}">Connect</button>
          </div>
        `;
      })
      .join("");
  }

  function updateWifiModalProgressDom() {
    const pct = wifiProgress ? Math.max(0, Math.min(100, wifiProgress.pct)) : 0;
    const fill = document.getElementById("dev-wifi-progress-fill");
    const phaseEl = document.getElementById("dev-wifi-phase-text");
    const countEl = document.getElementById("dev-wifi-count-text");
    if (fill) fill.style.width = `${pct}%`;
    if (phaseEl) {
      phaseEl.textContent = wifiProgress?.phase || (isScanningLan ? "Scanning Wi-Fi subnet..." : "Ready");
    }
    if (countEl) {
      countEl.textContent = wifiProgress ? `${wifiProgress.scanned}/${wifiProgress.total} hosts (${pct}%)` : "";
    }
  }

  function bindWifiDeviceCardButtons() {
    const listEl = document.getElementById("dev-wifi-devices-list");
    if (!listEl) return;
    listEl.querySelectorAll<HTMLButtonElement>("[data-wifi-connect]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number.parseInt(btn.dataset.wifiConnect || "0", 10);
        const dp = discoveredPrinters[idx];
        if (dp) connectDiscoveredPrinter(dp);
      });
    });
  }

  function updateWifiModalView() {
    if (!wifiModalOpen || !isActive) {
      document.getElementById("device-wifi-scan-modal")?.remove();
      return;
    }
    let backdrop = document.getElementById("device-wifi-scan-modal");
    if (!backdrop) {
      backdrop = document.createElement("div");
      backdrop.id = "device-wifi-scan-modal";
      backdrop.className = "wifi-modal-backdrop";
      backdrop.setAttribute("role", "dialog");
      backdrop.setAttribute("aria-modal", "true");
      backdrop.setAttribute("aria-labelledby", "dev-wifi-modal-title");
      document.body.appendChild(backdrop);
    }

    const pct = wifiProgress ? Math.max(0, Math.min(100, wifiProgress.pct)) : isScanningLan ? 8 : 0;
    const bridgeOnline = Boolean(bridgeHealth);
    const activeSubnet = customSubnet.trim() || selectedSubnet || "";
    const adapterOptionsHtml = [
      `<option value="" ${selectedSubnet === "" ? "selected" : ""}>Auto (All Recommended Wi-Fi / LAN Subnets)</option>`,
      ...bridgeNetworks.map((n) => {
        const kindTag =
          n.kind === "wifi"
            ? "Wi-Fi"
            : n.kind === "ethernet"
              ? "Ethernet"
              : n.kind === "virtual"
                ? "Virtual / Ignore"
                : "Other";
        return `<option value="${escapeHtml(n.subnet)}" ${selectedSubnet === n.subnet ? "selected" : ""}>${escapeHtml(n.name)} · ${escapeHtml(n.subnet)}.0/24 (${kindTag})</option>`;
      }),
    ].join("");

    backdrop.innerHTML = `
      <div class="wifi-modal-dialog">
        <div class="wifi-modal-head">
          <div class="wifi-modal-title-group">
            <div class="wifi-radar-ring ${isScanningLan ? "scanning" : ""}" aria-hidden="true">
              ${wifiIconSvg()}
            </div>
            <div>
              <h3 id="dev-wifi-modal-title">Wi-Fi Printer Scanner</h3>
              <p class="wifi-modal-sub">Discover Klipper (Moonraker) &amp; Stock Creality printers on your Wi-Fi / LAN</p>
            </div>
          </div>
          <div class="wifi-modal-head-right">
            <span class="wifi-bridge-badge" data-online="${bridgeOnline}">
              ${bridgeOnline ? `Bridge Online (${escapeHtml(bridgeHealth!.version)})` : "Bridge Offline"}
            </span>
            <button id="dev-wifi-close" type="button" class="btn-mini" aria-label="Close Wi-Fi Scanner">Close</button>
          </div>
        </div>

        <div class="wifi-modal-body">
          ${
            bridgeOnline
              ? `
                <div class="wifi-controls-card">
                  <div class="wifi-controls-grid">
                    <div class="field">
                      <label for="dev-wifi-subnet-select">Network Adapter / Subnet</label>
                      <select id="dev-wifi-subnet-select">${adapterOptionsHtml}</select>
                    </div>
                    <div class="field">
                      <label for="dev-wifi-custom-subnet">Custom /24 Prefix (optional)</label>
                      <input id="dev-wifi-custom-subnet" type="text" class="mono" value="${escapeHtml(customSubnet)}" placeholder="e.g. 192.168.1" />
                    </div>
                    <div class="wifi-scan-btn-col">
                      ${
                        isScanningLan
                          ? `<button id="dev-wifi-stop-scan" type="button" class="btn-estop">Stop Scan</button>`
                          : `<button id="dev-wifi-start-scan" type="button" class="btn-primary">Start Wi-Fi Scan</button>`
                      }
                    </div>
                  </div>
                  <div class="wifi-progress-row">
                    <div class="wifi-progress-track">
                      <div id="dev-wifi-progress-fill" class="wifi-progress-fill" style="width: ${pct}%"></div>
                    </div>
                    <div class="wifi-progress-meta">
                      <span id="dev-wifi-phase-text">${escapeHtml(wifiProgress?.phase || (isScanningLan ? `Scanning ${activeSubnet || "auto"}...` : "Click Start Wi-Fi Scan to search mDNS, Creality UDP & ports 7125/9999/80"))}</span>
                      <span id="dev-wifi-count-text" class="mono">${wifiProgress ? `${wifiProgress.scanned}/${wifiProgress.total} hosts (${pct}%)` : ""}</span>
                    </div>
                  </div>
                </div>
              `
              : `
                <div class="wifi-offline-guide">
                  <div class="wifi-offline-head">
                    <div>
                      <strong>Local Bridge Not Detected (${escapeHtml(bridgeConfig.url)})</strong>
                      <p>Web browsers cannot send raw Wi-Fi mDNS/UDP broadcasts directly. Run the lightweight BladeLab Bridge on your PC — this modal auto-detects it every 2.5s.</p>
                    </div>
                    <button id="dev-wifi-recheck-bridge" type="button" class="btn-secondary btn-mini">Recheck Now</button>
                  </div>
                  <div class="wifi-offline-steps">
                    <div class="wifi-step">
                      <span class="wifi-step-num">1</span>
                      <div>
                        <strong>Download Launcher</strong>
                        <div class="device-download-row" style="margin-top: 6px">
                          <a class="btn-mini device-dl-link" href="./bladelab-bridge.mjs" download="bladelab-bridge.mjs">bridge.mjs</a>
                          <button id="dev-wifi-dl-bat" type="button" class="btn-mini">Win .bat</button>
                          <button id="dev-wifi-dl-sh" type="button" class="btn-mini">Mac/Linux .sh</button>
                        </div>
                      </div>
                    </div>
                    <div class="wifi-step">
                      <span class="wifi-step-num">2</span>
                      <div>
                        <strong>Run Locally</strong>
                        <code class="wifi-cmd mono">node bladelab-bridge.mjs</code>
                      </div>
                    </div>
                  </div>
                </div>
              `
          }

          ${wifiScanError ? `<div class="device-notice device-notice-err">${escapeHtml(wifiScanError)}</div>` : ""}

          <div class="wifi-results-section">
            <div class="wifi-section-head">
              <span id="dev-wifi-found-heading">Discovered Printers (${discoveredPrinters.length})</span>
              ${discoveredPrinters.length > 0 ? `<span class="muted mono">${escapeHtml(activeSubnet ? `${activeSubnet}.0/24` : "LAN")}</span>` : ""}
            </div>
            <div id="dev-wifi-devices-list" class="wifi-devices-list">
              ${renderWifiDevicesListHtml()}
            </div>
          </div>

          <div class="wifi-quick-probe">
            <label for="dev-wifi-probe-input">Quick Probe Specific IP, mDNS Hostname, or Tunnel URL</label>
            <div class="wifi-probe-row">
              <input id="dev-wifi-probe-input" type="text" class="mono" value="${escapeHtml(quickProbeInput)}" placeholder="192.168.1.50, k1max.local, or https://printer.ts.net" />
              <button id="dev-wifi-probe-btn" type="button" class="btn-secondary btn-mini" ${quickProbeBusy ? "disabled" : ""}>${quickProbeBusy ? "Probing..." : "Probe Host"}</button>
            </div>
          </div>
        </div>
      </div>
    `;

    backdrop.onclick = (ev) => {
      if (ev.target === backdrop) closeWifiModal();
    };
    document.getElementById("dev-wifi-close")?.addEventListener("click", () => closeWifiModal());
    document.getElementById("dev-wifi-subnet-select")?.addEventListener("change", (ev) => {
      selectedSubnet = (ev.target as HTMLSelectElement).value;
    });
    document.getElementById("dev-wifi-custom-subnet")?.addEventListener("input", (ev) => {
      customSubnet = (ev.target as HTMLInputElement).value;
    });
    document.getElementById("dev-wifi-start-scan")?.addEventListener("click", () => {
      void startWifiScan();
    });
    document.getElementById("dev-wifi-stop-scan")?.addEventListener("click", () => {
      stopWifiScan();
    });
    document.getElementById("dev-wifi-recheck-bridge")?.addEventListener("click", () => {
      void checkAndLoadWifiBridge(true);
    });
    document.getElementById("dev-wifi-dl-bat")?.addEventListener("click", () => {
      downloadTextBlob(buildBridgeLauncherBat(7135, bridgeConfig.token), "start-bladelab-bridge.bat");
    });
    document.getElementById("dev-wifi-dl-sh")?.addEventListener("click", () => {
      downloadTextBlob(buildBridgeLauncherSh(7135, bridgeConfig.token), "start-bladelab-bridge.sh");
    });
    const probeInp = document.getElementById("dev-wifi-probe-input") as HTMLInputElement | null;
    probeInp?.addEventListener("input", () => {
      quickProbeInput = probeInp.value;
    });
    probeInp?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        void runQuickProbe();
      }
    });
    document.getElementById("dev-wifi-probe-btn")?.addEventListener("click", () => {
      void runQuickProbe();
    });
    bindWifiDeviceCardButtons();
  }

  function stopWifiScan() {
    if (wifiScanController) {
      wifiScanController.abort();
      wifiScanController = null;
    }
    isScanningLan = false;
    updateWifiModalView();
    renderInspector();
  }

  async function startWifiScan() {
    if (!bridgeHealth) {
      updateWifiModalView();
      return;
    }
    if (wifiScanController) {
      wifiScanController.abort();
    }
    const chosenSubnet = customSubnet.trim() || selectedSubnet || undefined;
    discoveredPrinters = [];
    wifiScanError = null;
    isScanningLan = true;
    wifiProgress = {
      scanned: 0,
      total: 254,
      pct: 2,
      subnet: chosenSubnet || "auto",
      phase: "Sending mDNS & Creality UDP broadcasts...",
    };
    const ac = new AbortController();
    wifiScanController = ac;
    updateWifiModalView();
    renderInspector();

    try {
      const results = await streamLanDiscovery(
        bridgeConfig,
        { subnet: chosenSubnet, signal: ac.signal },
        {
          onStart: (info) => {
            if (Array.isArray(info.networks) && info.networks.length > 0) {
              bridgeNetworks = info.networks;
            }
            if (wifiProgress && typeof info.total === "number" && info.total > 0) {
              wifiProgress = { ...wifiProgress, total: info.total };
              updateWifiModalProgressDom();
            }
          },
          onProgress: (prog) => {
            wifiProgress = prog;
            updateWifiModalProgressDom();
          },
          onDevice: (device) => {
            mergeDiscoveredPrinters([device]);
            const headingEl = document.getElementById("dev-wifi-found-heading");
            if (headingEl) {
              headingEl.textContent = `Discovered Printers (${discoveredPrinters.length})`;
            }
            const listEl = document.getElementById("dev-wifi-devices-list");
            if (listEl) {
              listEl.innerHTML = renderWifiDevicesListHtml();
              bindWifiDeviceCardButtons();
            }
          },
        },
      );
      if (wifiScanController !== ac) return;
      mergeDiscoveredPrinters(results);
      isScanningLan = false;
      wifiScanController = null;
      wifiProgress = {
        scanned: wifiProgress?.total ?? 254,
        total: wifiProgress?.total ?? 254,
        pct: 100,
        subnet: chosenSubnet || wifiProgress?.subnet || "auto",
        phase: `Scan complete — ${discoveredPrinters.length} printer(s) found`,
      };
      updateWifiModalView();
      renderInspector();
      callbacks.onToast(`Wi-Fi scan complete: ${discoveredPrinters.length} printer(s)`);
    } catch (err) {
      if (ac.signal.aborted) {
        isScanningLan = false;
        wifiScanController = null;
        return;
      }
      isScanningLan = false;
      wifiScanController = null;
      wifiScanError = err instanceof Error ? err.message : String(err);
      updateWifiModalView();
      renderInspector();
    }
  }

  async function runQuickProbe() {
    const target = quickProbeInput.trim();
    if (!target) {
      callbacks.onToast("Enter a printer IP, hostname, or URL to probe", true);
      return;
    }
    quickProbeBusy = true;
    wifiScanError = null;
    updateWifiModalView();
    try {
      const found = bridgeHealth
        ? await probeSingleLanHost(bridgeConfig, target)
        : await probeBrowserLocalPrinters([target]);
      mergeDiscoveredPrinters(found);
      if (found.length > 0) {
        callbacks.onToast(`Found ${found.length} printer service(s) at ${target}`);
      } else {
        wifiScanError = bridgeHealth
          ? `No Klipper/Moonraker or Stock Creality port responded on ${target}.`
          : `No direct Moonraker response at ${target} (browsers on HTTPS often require running the local Bridge for LAN HTTP printers).`;
      }
    } catch (err) {
      wifiScanError = err instanceof Error ? err.message : String(err);
    } finally {
      quickProbeBusy = false;
      updateWifiModalView();
      renderInspector();
    }
  }

  async function checkAndLoadWifiBridge(forceRender = false): Promise<boolean> {
    const wasOnline = Boolean(bridgeHealth);
    try {
      const h = await checkBridgeHealth(bridgeConfig);
      bridgeHealth = h;
      bridgeError = null;
      try {
        bridgeNetworks = await listBridgeNetworks(bridgeConfig);
        if (!selectedSubnet) {
          const rec = bridgeNetworks.find((n) => n.recommended) || bridgeNetworks.find((n) => n.kind === "wifi");
          if (rec) selectedSubnet = rec.subnet;
        }
      } catch {
        // Older bridge version fallback
      }
      if (wifiPollTimer) {
        clearInterval(wifiPollTimer);
        wifiPollTimer = null;
      }
      renderInspector();
      updateWifiModalView();
      return true;
    } catch {
      bridgeHealth = null;
      if (wasOnline || forceRender) {
        updateWifiModalView();
      }
      return false;
    }
  }

  function closeWifiModal() {
    if (wifiScanController) {
      wifiScanController.abort();
      wifiScanController = null;
    }
    if (wifiPollTimer) {
      clearInterval(wifiPollTimer);
      wifiPollTimer = null;
    }
    isScanningLan = false;
    wifiModalOpen = false;
    document.getElementById("device-wifi-scan-modal")?.remove();
    if (isActive) renderInspector();
  }

  function openWifiModal() {
    wifiModalOpen = true;
    wifiScanError = null;
    updateWifiModalView();
    void checkAndLoadWifiBridge().then((ok) => {
      if (!wifiModalOpen) return;
      if (ok) {
        if (!isScanningLan) void startWifiScan();
      } else if (!wifiPollTimer) {
        wifiPollTimer = setInterval(() => {
          if (!wifiModalOpen) {
            if (wifiPollTimer) {
              clearInterval(wifiPollTimer);
              wifiPollTimer = null;
            }
            return;
          }
          void checkAndLoadWifiBridge().then((cameOnline) => {
            if (cameOnline && wifiModalOpen && !isScanningLan) {
              void startWifiScan();
            }
          });
        }, 2500);
      }
    });
  }

  function renderConsoleFeed() {
    const feedEl = document.getElementById("device-console-feed");
    const miniFeedEl = document.getElementById("device-mini-console");
    const filtered = consoleLines.filter((l) => {
      if (!hideTempPolls) return true;
      return !/^(ok\s+)?T:\d/i.test(l.message);
    });
    const makeHtml = (items: ConsoleLine[]) =>
      items
        .map((l) => {
          const ts = new Date(l.timestamp_ms).toLocaleTimeString([], {
            hour12: false,
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
          });
          return `<div class="console-line console-${l.type}"><span class="console-ts">${ts}</span><span>${escapeHtml(l.message)}</span></div>`;
        })
        .join("");

    if (feedEl) {
      feedEl.innerHTML = makeHtml(filtered.slice(-160)) || `<div class="console-empty">No G-code console output yet.</div>`;
      feedEl.scrollTop = feedEl.scrollHeight;
    }
    if (miniFeedEl) {
      miniFeedEl.innerHTML = makeHtml(filtered.slice(-25)) || `<div class="console-empty">Console ready.</div>`;
      miniFeedEl.scrollTop = miniFeedEl.scrollHeight;
    }
  }

  function updateLiveElements() {
    // Fast surgical updates during 1Hz ticks so active inputs/scroll aren't blown away
    const badgeEl = document.getElementById("device-conn-badge");
    if (badgeEl) {
      const prof = activeProfile();
      badgeEl.textContent =
        telemetry.connection_state === "connected"
          ? prof.protocol === "demo"
            ? "Demo Active"
            : `Connected (${telemetry.klippy_state})`
          : telemetry.connection_state.toUpperCase();
      badgeEl.setAttribute("data-state", telemetry.connection_state);
    }

    const nozVal = document.getElementById("dev-noz-actual");
    const nozTgt = document.getElementById("dev-noz-tgt-label");
    const bedVal = document.getElementById("dev-bed-actual");
    const bedTgt = document.getElementById("dev-bed-tgt-label");
    const chmVal = document.getElementById("dev-chm-actual");
    if (nozVal) nozVal.textContent = `${telemetry.extruder.actual.toFixed(1)}°C`;
    if (nozTgt) nozTgt.textContent = `/ ${telemetry.extruder.target.toFixed(0)}°C`;
    if (bedVal) bedVal.textContent = `${telemetry.bed.actual.toFixed(1)}°C`;
    if (bedTgt) bedTgt.textContent = `/ ${telemetry.bed.target.toFixed(0)}°C`;
    if (chmVal) {
      chmVal.textContent = telemetry.chamber ? `${telemetry.chamber.actual.toFixed(1)}°C` : "N/A";
    }

    const posReadout = document.getElementById("dev-pos-readout");
    if (posReadout) {
      const [x, y, z] = telemetry.toolhead.position;
      posReadout.textContent = `X ${x.toFixed(1)}  Y ${y.toFixed(1)}  Z ${z.toFixed(2)}  Homed: ${telemetry.toolhead.homed_axes || "none"}`;
    }

    const jobTitle = document.getElementById("dev-job-filename");
    const jobState = document.getElementById("dev-job-state");
    const jobBar = document.getElementById("dev-job-progress-bar") as HTMLElement | null;
    const jobPct = document.getElementById("dev-job-pct");
    const jobMeta = document.getElementById("dev-job-meta");
    if (jobTitle) jobTitle.textContent = telemetry.print_job.filename || "Idle — No active job";
    if (jobState) jobState.textContent = telemetry.print_job.state.toUpperCase();
    if (jobBar) jobBar.style.width = `${(telemetry.print_job.progress * 100).toFixed(1)}%`;
    if (jobPct) jobPct.textContent = `${(telemetry.print_job.progress * 100).toFixed(1)}%`;
    if (jobMeta) {
      const layerTxt =
        telemetry.print_job.total_layer !== null
          ? `Layer ${telemetry.print_job.current_layer ?? 0}/${telemetry.print_job.total_layer}`
          : "Layer –";
      jobMeta.textContent = `${layerTxt} · Elapsed ${fmtDuration(telemetry.print_job.print_duration_sec)} · Left ${fmtDuration(telemetry.print_job.remaining_sec)}`;
    }

    const thermalWrap = document.getElementById("device-thermal-svg-wrap");
    if (thermalWrap && stageTab === "overview") {
      thermalWrap.innerHTML = renderThermalChartSvg(telemetry.temp_history, theme);
    }

    const demoCamWrap = document.getElementById("device-demo-cam-wrap");
    if (demoCamWrap && stageTab === "overview" && activeProfile().protocol === "demo") {
      demoCamWrap.innerHTML = renderDemoWebcamSvg(telemetry, theme);
    }

    const excludeWrap = document.getElementById("device-exclude-svg-wrap");
    if (excludeWrap && stageTab === "exclude") {
      excludeWrap.innerHTML = renderExcludeObjectSvg(
        telemetry.exclude_object,
        [telemetry.toolhead.position[0], telemetry.toolhead.position[1]],
        telemetry.limits.bed_x_mm,
        telemetry.limits.bed_y_mm,
        theme,
      );
      bindExcludeSvgClicks();
    }
  }

  function renderInspector() {
    const prof = activeProfile();
    const isConnected = telemetry.connection_state === "connected";
    const fansHtml = [
      telemetry.fans.part,
      ...(telemetry.fans.aux ? [telemetry.fans.aux] : []),
      ...(telemetry.fans.exhaust ? [telemetry.fans.exhaust] : []),
      ...telemetry.fans.extra,
    ]
      .map(
        (f) => `
        <div class="device-slider-row">
          <div class="device-slider-head">
            <span>${escapeHtml(f.label)}</span>
            <span class="mono">${Math.round(f.speed * 100)}%</span>
          </div>
          <input type="range" min="0" max="100" step="5" value="${Math.round(f.speed * 100)}" data-fan-id="${escapeHtml(f.id)}" ${!isConnected ? "disabled" : ""} />
        </div>`,
      )
      .join("");

    const crealityControlsHtml = telemetry.capabilities.creality_native
      ? `
        <div class="device-subcard">
          <div class="device-subcard-title">Creality Speed &amp; AI Controls</div>
          <div class="device-btn-grid-4">
            ${(["silent", "balanced", "sport", "ludicrous"] as const)
              .map(
                (m) =>
                  `<button type="button" class="btn-mini ${telemetry.creality.speed_mode === m ? "active" : ""}" data-creality-speed="${m}" ${!isConnected ? "disabled" : ""}>${m[0]!.toUpperCase() + m.slice(1)}</button>`,
              )
              .join("")}
          </div>
          ${
            prof.protocol === "creality_stock" || prof.protocol === "demo"
              ? `<div class="device-toggle-stack">
                  <label class="toggle-label"><input type="checkbox" data-creality-ai="aiDetection" ${telemetry.creality.ai_detection ? "checked" : ""} ${!isConnected ? "disabled" : ""}/><span>AI Spaghetti / Failure Detection</span></label>
                  <label class="toggle-label"><input type="checkbox" data-creality-ai="aiFirstFloor" ${telemetry.creality.ai_first_floor ? "checked" : ""} ${!isConnected ? "disabled" : ""}/><span>AI First-Layer Inspection</span></label>
                  <label class="toggle-label"><input type="checkbox" data-creality-ai="aiPausePrint" ${telemetry.creality.ai_pause_print ? "checked" : ""} ${!isConnected ? "disabled" : ""}/><span>Auto-Pause on AI Alert</span></label>
                </div>`
              : ""
          }
        </div>`
      : "";

    let bodyHtml = "";
    if (inspectorTab === "control") {
      bodyHtml = `
        <div class="device-subcard">
          <div class="device-subcard-head">
            <span class="device-subcard-title">Temperatures</span>
            <div class="toolbar" style="gap: 4px">
              <button type="button" class="btn-mini" id="dev-preset-pla" ${!isConnected ? "disabled" : ""}>PLA</button>
              <button type="button" class="btn-mini" id="dev-preset-petg" ${!isConnected ? "disabled" : ""}>PETG</button>
              <button type="button" class="btn-mini" id="dev-preset-asa" ${!isConnected ? "disabled" : ""}>ASA</button>
              <button type="button" class="btn-mini" id="dev-preset-cool" ${!isConnected ? "disabled" : ""}>Cool</button>
            </div>
          </div>
          <div class="device-temp-row">
            <div>
              <div class="device-temp-label">Extruder</div>
              <div class="mono"><strong id="dev-noz-actual">${telemetry.extruder.actual.toFixed(1)}°C</strong> <span id="dev-noz-tgt-label" class="muted">/ ${telemetry.extruder.target.toFixed(0)}°C</span></div>
            </div>
            <div class="device-inline-input">
              <input id="dev-input-noz-tgt" type="number" min="0" max="350" step="5" value="${telemetry.extruder.target.toFixed(0)}" aria-label="Nozzle Target Temp" />
              <button id="dev-btn-set-noz" type="button" class="btn-mini" ${!isConnected ? "disabled" : ""}>Set</button>
            </div>
          </div>
          <div class="device-temp-row">
            <div>
              <div class="device-temp-label">Heated Bed</div>
              <div class="mono"><strong id="dev-bed-actual">${telemetry.bed.actual.toFixed(1)}°C</strong> <span id="dev-bed-tgt-label" class="muted">/ ${telemetry.bed.target.toFixed(0)}°C</span></div>
            </div>
            <div class="device-inline-input">
              <input id="dev-input-bed-tgt" type="number" min="0" max="130" step="5" value="${telemetry.bed.target.toFixed(0)}" aria-label="Bed Target Temp" />
              <button id="dev-btn-set-bed" type="button" class="btn-mini" ${!isConnected ? "disabled" : ""}>Set</button>
            </div>
          </div>
          <div class="device-temp-row">
            <div>
              <div class="device-temp-label">Chamber</div>
              <div class="mono"><strong id="dev-chm-actual">${telemetry.chamber ? `${telemetry.chamber.actual.toFixed(1)}°C` : "N/A"}</strong></div>
            </div>
            <span class="section-meta">${telemetry.extruder.power > 0 ? `Heat ${Math.round(telemetry.extruder.power * 100)}%` : "Idle"}</span>
          </div>
        </div>

        <div class="device-subcard">
          <div class="device-subcard-head">
            <span class="device-subcard-title">Motion &amp; Homing</span>
            <div class="seg-pill" role="group" aria-label="Jog Step">
              ${[0.1, 1, 10, 50]
                .map(
                  (s) =>
                    `<button type="button" class="btn-mini ${jogStepMm === s ? "active" : ""}" data-jog-step="${s}">${s}</button>`,
                )
                .join("")}
            </div>
          </div>
          <div id="dev-pos-readout" class="device-pos-pill mono">
            X ${telemetry.toolhead.position[0].toFixed(1)}  Y ${telemetry.toolhead.position[1].toFixed(1)}  Z ${telemetry.toolhead.position[2].toFixed(2)}  Homed: ${telemetry.toolhead.homed_axes || "none"}
          </div>
          <div class="device-jog-layout">
            <div class="device-jog-xy">
              <button type="button" class="btn-mini" data-home="ALL" title="Home All Axes" ${!isConnected ? "disabled" : ""}>All</button>
              <button type="button" class="btn-mini" data-jog="Y+" ${!isConnected ? "disabled" : ""}>Y+</button>
              <button type="button" class="btn-mini" data-home="X" title="Home X" ${!isConnected ? "disabled" : ""}>HX</button>
              <button type="button" class="btn-mini" data-jog="X-" ${!isConnected ? "disabled" : ""}>X-</button>
              <button type="button" class="btn-mini" data-home="XY" title="Home XY" ${!isConnected ? "disabled" : ""}>XY</button>
              <button type="button" class="btn-mini" data-jog="X+" ${!isConnected ? "disabled" : ""}>X+</button>
              <button type="button" class="btn-mini" data-home="Y" title="Home Y" ${!isConnected ? "disabled" : ""}>HY</button>
              <button type="button" class="btn-mini" data-jog="Y-" ${!isConnected ? "disabled" : ""}>Y-</button>
              <button type="button" class="btn-mini" id="dev-btn-motors-off" title="Disable Steppers (M84)" ${!isConnected ? "disabled" : ""}>Off</button>
            </div>
            <div class="device-jog-z">
              <button type="button" class="btn-mini" data-jog="Z+" ${!isConnected ? "disabled" : ""}>Z+</button>
              <button type="button" class="btn-mini" data-home="Z" ${!isConnected ? "disabled" : ""}>HZ</button>
              <button type="button" class="btn-mini" data-jog="Z-" ${!isConnected ? "disabled" : ""}>Z-</button>
            </div>
          </div>
        </div>

        <div class="device-subcard">
          <div class="device-subcard-title">Extruder</div>
          <div class="grid-2" style="margin-bottom: 6px">
            <div class="field">
              <label for="dev-ext-len">Length (mm)</label>
              <input id="dev-ext-len" type="number" min="1" max="100" step="1" value="${extrudeLenMm}" />
            </div>
            <div class="field">
              <label for="dev-ext-spd">Speed (mm/s)</label>
              <input id="dev-ext-spd" type="number" min="1" max="30" step="1" value="${extrudeSpeedMmS}" />
            </div>
          </div>
          <div class="grid-2">
            <button id="dev-btn-retract" type="button" class="btn-secondary btn-mini" ${!isConnected ? "disabled" : ""}>Retract</button>
            <button id="dev-btn-extrude" type="button" class="btn-secondary btn-mini" ${!isConnected ? "disabled" : ""}>Extrude</button>
          </div>
        </div>

        <div class="device-subcard">
          <div class="device-subcard-head">
            <span class="device-subcard-title">Fans &amp; Lighting</span>
            ${
              telemetry.outputs.case_led
                ? `<button id="dev-btn-case-led" type="button" class="btn-mini ${telemetry.outputs.case_led.value > 0.5 ? "active" : ""}" ${!isConnected ? "disabled" : ""}>LED ${telemetry.outputs.case_led.value > 0.5 ? "ON" : "OFF"}</button>`
                : ""
            }
          </div>
          ${fansHtml}
        </div>

        ${crealityControlsHtml}

        <div class="device-subcard">
          <div class="device-subcard-title">Klipper System</div>
          <div class="grid-2">
            <button id="dev-btn-fw-restart" type="button" class="btn-secondary btn-mini" ${!isConnected ? "disabled" : ""}>FW Restart</button>
            <button id="dev-btn-klipper-restart" type="button" class="btn-secondary btn-mini" ${!isConnected ? "disabled" : ""}>Klipper Restart</button>
            <button id="dev-btn-host-reboot" type="button" class="btn-secondary btn-mini" ${!isConnected ? "disabled" : ""}>Reboot Host</button>
            <button id="dev-btn-host-shutdown" type="button" class="btn-secondary btn-mini" ${!isConnected ? "disabled" : ""}>Shutdown</button>
          </div>
        </div>
      `;
    } else if (inspectorTab === "macros") {
      const filteredMacros = telemetry.macros.filter((m) =>
        !macroSearch ? true : m.toLowerCase().includes(macroSearch.toLowerCase()),
      );
      bodyHtml = `
        <div class="device-subcard">
          <div class="device-subcard-title">Auto-Discovered Klipper Macros (${telemetry.macros.length})</div>
          <input id="dev-macro-search" type="search" placeholder="Filter macros..." value="${escapeHtml(macroSearch)}" style="margin-bottom: 8px" />
          ${
            !telemetry.capabilities.macros
              ? `<div class="device-notice">Macro discovery requires rooted Klipper + Moonraker. Use the Console tab to run raw G-code on Stock Creality OS.</div>`
              : filteredMacros.length === 0
                ? `<div class="device-notice">No matching macros found.</div>`
                : `<div class="device-macro-grid">
                    ${filteredMacros
                      .map(
                        (m) =>
                          `<button type="button" class="btn-secondary btn-mini device-macro-btn" data-macro-name="${escapeHtml(m)}" ${!isConnected ? "disabled" : ""}>${escapeHtml(m)}</button>`,
                      )
                      .join("")}
                  </div>`
          }
        </div>
      `;
    } else if (inspectorTab === "cad") {
      bodyHtml = `
        <div class="device-subcard">
          <div class="device-subcard-title">Live Printer → BladeLab Build Fit</div>
          <div class="device-kv-grid mono">
            <span>Bed Volume</span><strong>${telemetry.limits.bed_x_mm} × ${telemetry.limits.bed_y_mm} × ${telemetry.limits.max_z_mm} mm</strong>
            <span>Nozzle Ø</span><strong>${telemetry.limits.nozzle_diameter_mm.toFixed(2)} mm (Min TE ≥ ${(telemetry.limits.nozzle_diameter_mm * 2).toFixed(2)} mm)</strong>
          </div>
          <button id="dev-btn-sync-fit" type="button" class="btn-primary btn-mini" style="width: 100%; margin-top: 8px">
            Sync to BladeLab Build Fit
          </button>
        </div>

        <div class="device-subcard">
          <div class="device-subcard-title">Quick Printable Exports</div>
          <div class="grid-2">
            <button type="button" class="btn-secondary btn-mini" data-cad-dl="blade_stl">Blade (.STL)</button>
            <button type="button" class="btn-secondary btn-mini" data-cad-dl="blade_3mf">Blade (.3MF)</button>
            <button type="button" class="btn-secondary btn-mini" data-cad-dl="split_stl">Split + Fins (.STL)</button>
            <button type="button" class="btn-secondary btn-mini" data-cad-dl="split_3mf">Split + Fins (.3MF)</button>
            <button type="button" class="btn-secondary btn-mini" data-cad-dl="nose_stl">Nose Cone (.STL)</button>
            <button type="button" class="btn-secondary btn-mini" data-cad-dl="gearbox_stl">3-Gear Plate (.STL)</button>
          </div>
        </div>

        <div class="device-subcard">
          <div class="device-subcard-head">
            <span class="device-subcard-title">Bridge Auto-Slice &amp; Send</span>
            <span class="section-meta">${bridgeHealth?.slicers?.length ? `${bridgeHealth.slicers.length} slicer(s)` : "Optional CLI"}</span>
          </div>
          <div class="field" style="margin-bottom: 6px">
            <label for="dev-slice-part">BladeLab Part</label>
            <select id="dev-slice-part">
              <option value="blade_stl" ${slicePartTarget === "blade_stl" ? "selected" : ""}>Active Blade (.STL)</option>
              <option value="blade_3mf" ${slicePartTarget === "blade_3mf" ? "selected" : ""}>Active Blade (.3MF)</option>
              <option value="nose_stl" ${slicePartTarget === "nose_stl" ? "selected" : ""}>Nose Cone (.STL)</option>
              <option value="gearbox_stl" ${slicePartTarget === "gearbox_stl" ? "selected" : ""}>Gearbox Plate (.STL)</option>
            </select>
          </div>
          <div class="grid-2" style="margin-bottom: 6px">
            <div class="field">
              <label for="dev-slice-lh">Layer (mm)</label>
              <input id="dev-slice-lh" type="number" min="0.08" max="0.32" step="0.04" value="${sliceLayerHeight}" />
            </div>
            <div class="field">
              <label for="dev-slice-infill">Infill (%)</label>
              <input id="dev-slice-infill" type="number" min="5" max="100" step="5" value="${sliceInfillPct}" />
            </div>
          </div>
          <label class="toggle-label" style="margin-bottom: 8px">
            <input id="dev-slice-autoprint" type="checkbox" ${sliceAutoStart ? "checked" : ""} />
            <span>Start printing immediately after upload</span>
          </label>
          <button id="dev-btn-slice-send" type="button" class="btn-accent-outline btn-mini" style="width: 100%" ${isSlicing || !isConnected || prof.protocol === "demo" ? "disabled" : ""}>
            ${isSlicing ? "Slicing via Bridge..." : "Slice via Bridge & Upload"}
          </button>
          <div class="section-meta" style="margin-top: 6px">
            ${prof.protocol === "demo" ? "Connect a real printer + Local LAN Bridge with OrcaSlicer/PrusaSlicer installed to auto-slice." : bridgeHealth?.slicers?.length ? `Detected: ${escapeHtml(bridgeHealth.slicers.map((s) => s.name).join(", "))}` : "Tip: Drag any exported .gcode into Files & History to upload directly."}
          </div>
        </div>
      `;
    } else {
      // Connect Tab
      const safety = diagnoseConnectionSafety(
        typeof location !== "undefined" ? location.protocol : "https:",
        prof,
        bridgeConfig.url,
      );
      const editTarget = editingProfileId ? profiles.find((p) => p.id === editingProfileId) || prof : prof;
      bodyHtml = `
        <div class="device-subcard">
          <div class="device-subcard-head">
            <span class="device-subcard-title">Printer Profiles</span>
            <div class="toolbar" style="gap: 4px">
              <button id="dev-btn-add-klipper" type="button" class="btn-mini">+ Klipper</button>
              <button id="dev-btn-add-creality" type="button" class="btn-mini">+ Creality</button>
            </div>
          </div>
          <div class="device-profile-list">
            ${profiles
              .map(
                (p) => `
              <div class="device-profile-item ${p.id === activeProfileId ? "active" : ""}">
                <button type="button" class="device-profile-pick" data-pick-profile="${escapeHtml(p.id)}">
                  <strong>${escapeHtml(p.name)}</strong>
                  <span>${p.protocol === "demo" ? "Simulated" : `${escapeHtml(p.host)}:${p.port} · ${p.connection_mode === "bridge" ? "Bridge" : p.use_tls ? "HTTPS" : "HTTP"}`}</span>
                </button>
                ${
                  profiles.length > 1 && p.protocol !== "demo"
                    ? `<button type="button" class="btn-icon" data-del-profile="${escapeHtml(p.id)}" title="Remove Profile" aria-label="Remove Profile">×</button>`
                    : ""
                }
              </div>`,
              )
              .join("")}
          </div>
        </div>

        <div class="device-subcard">
          <div class="device-subcard-head">
            <span class="device-subcard-title">Connection Settings</span>
            <button id="dev-btn-connect-now" type="button" class="btn-primary btn-mini">${isConnected ? "Reconnect" : "Connect"}</button>
          </div>
          <div class="device-safety-box safety-${safety.status}">
            <strong>${escapeHtml(safety.title)}</strong>
            <span>${escapeHtml(safety.detail)}</span>
          </div>
          ${
            editTarget.protocol === "demo"
              ? `<div class="section-meta">Demo Simulator runs offline. Add a Klipper or Creality profile above to connect real hardware.</div>`
              : `
            <div class="field" style="margin-bottom: 6px">
              <label for="dev-prof-name">Printer Name</label>
              <input id="dev-prof-name" type="text" value="${escapeHtml(editTarget.name)}" />
            </div>
            <div class="grid-2" style="margin-bottom: 6px">
              <div class="field">
                <label for="dev-prof-proto">Firmware</label>
                <select id="dev-prof-proto">
                  <option value="moonraker" ${editTarget.protocol === "moonraker" ? "selected" : ""}>Klipper / Moonraker</option>
                  <option value="creality_stock" ${editTarget.protocol === "creality_stock" ? "selected" : ""}>Creality Stock OS</option>
                </select>
              </div>
              <div class="field">
                <label for="dev-prof-mode">Path</label>
                <select id="dev-prof-mode">
                  <option value="bridge" ${editTarget.connection_mode === "bridge" ? "selected" : ""}>Local LAN Bridge</option>
                  <option value="direct" ${editTarget.connection_mode === "direct" ? "selected" : ""}>Direct (HTTPS/LAN)</option>
                </select>
              </div>
            </div>
            <div class="grid-2" style="margin-bottom: 6px">
              <div class="field">
                <label for="dev-prof-host">Host / IP / Tunnel URL</label>
                <input id="dev-prof-host" type="text" value="${escapeHtml(editTarget.host)}" placeholder="192.168.1.50" />
              </div>
              <div class="field">
                <label for="dev-prof-port">Port</label>
                <input id="dev-prof-port" type="number" min="1" max="65535" value="${editTarget.port}" />
              </div>
            </div>
            <div class="grid-2" style="margin-bottom: 6px">
              <label class="toggle-label"><input id="dev-prof-tls" type="checkbox" ${editTarget.use_tls ? "checked" : ""} /><span>Use HTTPS / WSS</span></label>
              <label class="toggle-label"><input id="dev-prof-creality-root" type="checkbox" ${editTarget.is_creality_rooted ? "checked" : ""} /><span>Rooted Creality</span></label>
            </div>
            <div class="field" style="margin-bottom: 6px">
              <label for="dev-prof-cam">Webcam URL</label>
              <input id="dev-prof-cam" type="text" value="${escapeHtml(editTarget.camera_url)}" placeholder="http://192.168.1.50:8080/?action=stream" />
            </div>
            <div class="field" style="margin-bottom: 6px">
              <label for="dev-prof-webui">Fluidd / Mainsail / Creality UI URL</label>
              <input id="dev-prof-webui" type="text" value="${escapeHtml(editTarget.web_ui_url)}" placeholder="http://192.168.1.50/" />
            </div>
            <div class="field" style="margin-bottom: 8px">
              <label for="dev-prof-apikey">Moonraker API Key (optional)</label>
              <input id="dev-prof-apikey" type="password" value="${escapeHtml(editTarget.api_key)}" placeholder="Optional X-Api-Key" />
            </div>
            <button id="dev-btn-save-profile" type="button" class="btn-secondary btn-mini" style="width: 100%">Save Profile</button>`
          }
        </div>

        <div class="device-subcard">
          <div class="device-subcard-head">
            <span class="device-subcard-title">Local LAN Bridge</span>
            <span class="section-meta">${bridgeHealth ? `Online v${escapeHtml(bridgeHealth.version)}` : bridgeError ? "Offline" : "Not checked"}</span>
          </div>
          <div class="grid-2" style="margin-bottom: 6px">
            <div class="field">
              <label for="dev-bridge-url">Bridge URL</label>
              <input id="dev-bridge-url" type="text" value="${escapeHtml(bridgeConfig.url)}" />
            </div>
            <div class="field">
              <label for="dev-bridge-token">Token (optional)</label>
              <input id="dev-bridge-token" type="password" value="${escapeHtml(bridgeConfig.token)}" />
            </div>
          </div>
          <div class="grid-2" style="margin-bottom: 8px">
            <button id="dev-btn-ping-bridge" type="button" class="btn-secondary btn-mini">Check Bridge</button>
            <button id="dev-btn-scan-lan" type="button" class="btn-wifi-scan btn-mini" ${isScanningLan ? "disabled" : ""}>${wifiIconSvg()}<span>${isScanningLan ? "Scanning..." : "Scan Wi-Fi Printers"}</span></button>
          </div>
          ${
            discoveredPrinters.length > 0
              ? `<div class="device-discovered-list">
                  ${discoveredPrinters
                    .map(
                      (dp, idx) => `
                    <div class="device-discovered-row">
                      <div>
                        <strong>${escapeHtml(dp.label)}</strong>
                        <span class="mono">${escapeHtml(dp.host)}:${dp.port}</span>
                      </div>
                      <button type="button" class="btn-primary btn-mini" data-add-discovered="${idx}">Add</button>
                    </div>`,
                    )
                    .join("")}
                </div>`
              : ""
          }
          <div class="device-download-row">
            <a class="btn-mini device-dl-link" href="./bladelab-bridge.mjs" download="bladelab-bridge.mjs">Download bridge.mjs</a>
            <button id="dev-btn-dl-bat" type="button" class="btn-mini">Win .bat</button>
            <button id="dev-btn-dl-sh" type="button" class="btn-mini">Mac/Linux .sh</button>
          </div>
        </div>

        <details class="smart-drawer">
          <summary>Remote HTTPS Tunnel &amp; CORS Setup</summary>
          <div class="smart-drawer-body">
            <div class="device-snippet-block">
              <div class="device-subcard-head">
                <span>1. moonraker.conf</span>
                <button type="button" class="btn-mini" data-copy-snippet="cors">Copy</button>
              </div>
              <pre>${escapeHtml(buildMoonrakerCorsSnippet())}</pre>
            </div>
            <div class="device-snippet-block">
              <div class="device-subcard-head">
                <span>2. Cloudflare Tunnel</span>
                <button type="button" class="btn-mini" data-copy-snippet="cloudflared">Copy</button>
              </div>
              <pre>${escapeHtml(buildCloudflaredSnippet(`http://${prof.host || "192.168.1.50"}:7125`))}</pre>
            </div>
            <div class="device-snippet-block">
              <div class="device-subcard-head">
                <span>3. Tailscale Serve</span>
                <button type="button" class="btn-mini" data-copy-snippet="tailscale">Copy</button>
              </div>
              <pre>${escapeHtml(buildTailscaleSnippet(prof.port || 7125))}</pre>
            </div>
          </div>
        </details>
      `;
    }

    inspectorEl!.innerHTML = `
      <div class="panel-header">
        <div class="brand-title">
          <span class="brand-dot" aria-hidden="true"></span>
          <h2>Device Studio</h2>
          <span id="device-conn-badge" class="device-conn-pill" data-state="${telemetry.connection_state}">
            ${telemetry.connection_state === "connected" ? (prof.protocol === "demo" ? "Demo Active" : `Connected (${telemetry.klippy_state})`) : telemetry.connection_state.toUpperCase()}
          </span>
        </div>
        <button id="dev-btn-estop" type="button" class="btn-estop" title="Immediate Klipper M112 Emergency Stop">E-STOP</button>
      </div>
      <div class="device-inspector-bar">
        <select id="dev-active-printer-select" aria-label="Active Printer Profile">
          ${profiles
            .map(
              (p) =>
                `<option value="${escapeHtml(p.id)}" ${p.id === activeProfileId ? "selected" : ""}>${escapeHtml(p.name)}</option>`,
            )
            .join("")}
        </select>
        <button id="dev-btn-open-wifi-scan" type="button" class="btn-wifi-scan btn-mini" data-open-wifi-scan title="Scan Wi-Fi &amp; LAN Printers">${wifiIconSvg()}<span>Scan Wi-Fi</span></button>
        <button id="dev-btn-reconnect-top" type="button" class="btn-mini">${isConnected ? "Disconnect" : "Connect"}</button>
      </div>
      ${
        confirmPrompt
          ? `<div class="device-confirm-banner" role="alert">
              <span>Confirm: <strong>${escapeHtml(confirmPrompt.label)}</strong>?</span>
              <div class="toolbar" style="gap: 4px">
                <button id="dev-confirm-yes" type="button" class="btn-estop">Confirm</button>
                <button id="dev-confirm-no" type="button" class="btn-mini">Cancel</button>
              </div>
            </div>`
          : ""
      }
      <div class="mode-tabs device-subnav" role="tablist" aria-label="Device Control Tabs">
        <button type="button" role="tab" aria-selected="${inspectorTab === "control"}" class="${inspectorTab === "control" ? "active" : ""}" data-dev-ins-tab="control">Control</button>
        <button type="button" role="tab" aria-selected="${inspectorTab === "macros"}" class="${inspectorTab === "macros" ? "active" : ""}" data-dev-ins-tab="macros">Macros</button>
        <button type="button" role="tab" aria-selected="${inspectorTab === "cad"}" class="${inspectorTab === "cad" ? "active" : ""}" data-dev-ins-tab="cad">CAD Sync</button>
        <button type="button" role="tab" aria-selected="${inspectorTab === "connect"}" class="${inspectorTab === "connect" ? "active" : ""}" data-dev-ins-tab="connect">Connect</button>
      </div>
      <div class="device-inspector-scroll">${bodyHtml}</div>
    `;

    bindInspectorEvents();
  }

  function renderStage() {
    const prof = activeProfile();
    const isConnected = telemetry.connection_state === "connected";
    const camResolved = buildCameraResolvedUrl(prof, bridgeConfig);
    const camTransform = `rotate(${prof.camera_rotate}deg) scaleX(${prof.camera_flip_h ? -1 : 1}) scaleY(${prof.camera_flip_v ? -1 : 1})`;

    let contentHtml = "";
    if (stageTab === "overview") {
      const camContent =
        prof.protocol === "demo"
          ? `<div id="device-demo-cam-wrap" class="device-cam-surface">${renderDemoWebcamSvg(telemetry, theme)}</div>`
          : !camResolved
            ? `<div class="device-cam-empty">No webcam URL configured. Set Camera URL in Connect tab.</div>`
            : `<img id="device-cam-img" src="${escapeHtml(camResolved)}" alt="Printer Webcam Stream" style="transform: ${camTransform}" />`;

      const job = telemetry.print_job;
      contentHtml = `
        <div class="device-overview-grid">
          <div class="device-card ${camFullscreen ? "device-cam-fullscreen" : ""}">
            <div class="device-card-head">
              <span class="device-card-title">Live Webcam</span>
              <div class="toolbar" style="gap: 4px">
                <button id="dev-cam-rot" type="button" class="btn-mini">Rot ${prof.camera_rotate}°</button>
                <button id="dev-cam-fliph" type="button" class="btn-mini ${prof.camera_flip_h ? "active" : ""}">Flip H</button>
                <button id="dev-cam-pause" type="button" class="btn-mini ${camPaused ? "active" : ""}">${camPaused ? "Resume" : "Pause"}</button>
                <button id="dev-cam-fs" type="button" class="btn-mini">${camFullscreen ? "Exit" : "Expand"}</button>
              </div>
            </div>
            <div class="device-cam-box">${camContent}</div>
          </div>

          <div class="device-card">
            <div class="device-card-head">
              <span class="device-card-title">Print Job HUD</span>
              <span id="dev-job-state" class="device-state-chip">${job.state.toUpperCase()}</span>
            </div>
            <div id="dev-job-filename" class="device-job-name">${escapeHtml(job.filename || "Idle — No active job")}</div>
            <div class="device-progress-track">
              <div id="dev-job-progress-bar" class="device-progress-fill" style="width: ${(job.progress * 100).toFixed(1)}%"></div>
            </div>
            <div class="device-job-stats">
              <strong id="dev-job-pct" class="mono">${(job.progress * 100).toFixed(1)}%</strong>
              <span id="dev-job-meta" class="mono">${job.total_layer !== null ? `Layer ${job.current_layer ?? 0}/${job.total_layer}` : "Layer –"} · Elapsed ${fmtDuration(job.print_duration_sec)} · Left ${fmtDuration(job.remaining_sec)}</span>
            </div>
            <div class="device-job-actions">
              <button id="dev-job-pause" type="button" class="btn-secondary btn-mini" ${!isConnected ? "disabled" : ""}>Pause</button>
              <button id="dev-job-resume" type="button" class="btn-secondary btn-mini" ${!isConnected ? "disabled" : ""}>Resume</button>
              <button id="dev-job-cancel" type="button" class="btn-mini device-danger-btn" ${!isConnected ? "disabled" : ""}>Cancel</button>
            </div>
            <div class="device-tuning-grid">
              <div class="device-slider-row">
                <div class="device-slider-head"><span>Speed</span><span class="mono">${Math.round(telemetry.gcode_move.speed_factor * 100)}%</span></div>
                <input id="dev-speed-slider" type="range" min="25" max="200" step="5" value="${Math.round(telemetry.gcode_move.speed_factor * 100)}" ${!isConnected ? "disabled" : ""} />
              </div>
              <div class="device-slider-row">
                <div class="device-slider-head"><span>Flow</span><span class="mono">${Math.round(telemetry.gcode_move.extrude_factor * 100)}%</span></div>
                <input id="dev-flow-slider" type="range" min="75" max="125" step="1" value="${Math.round(telemetry.gcode_move.extrude_factor * 100)}" ${!isConnected ? "disabled" : ""} />
              </div>
            </div>
            <div class="device-zoffset-row">
              <span>Baby-Step Z Offset: <strong class="mono">${telemetry.gcode_move.homing_origin_z >= 0 ? "+" : ""}${telemetry.gcode_move.homing_origin_z.toFixed(3)} mm</strong></span>
              <div class="toolbar" style="gap: 4px">
                <button type="button" class="btn-mini" data-z-nudge="-0.05" ${!isConnected ? "disabled" : ""}>-0.05</button>
                <button type="button" class="btn-mini" data-z-nudge="-0.01" ${!isConnected ? "disabled" : ""}>-0.01</button>
                <button type="button" class="btn-mini" data-z-nudge="0.01" ${!isConnected ? "disabled" : ""}>+0.01</button>
                <button type="button" class="btn-mini" data-z-nudge="0.05" ${!isConnected ? "disabled" : ""}>+0.05</button>
              </div>
            </div>
          </div>

          <div class="device-card">
            <div class="device-card-head">
              <span class="device-card-title">Live Thermal Chart</span>
              <span id="dev-thermal-hover" class="section-meta mono">Hover to inspect</span>
            </div>
            <div id="device-thermal-svg-wrap" class="device-svg-box">
              ${renderThermalChartSvg(telemetry.temp_history, theme)}
            </div>
          </div>

          <div class="device-card">
            <div class="device-card-head">
              <span class="device-card-title">Quick Console</span>
              <button id="dev-open-full-console" type="button" class="btn-mini">Full Console</button>
            </div>
            <div id="device-mini-console" class="device-console-log compact"></div>
            <form id="dev-mini-console-form" class="device-console-input-row">
              <input id="dev-mini-console-input" type="text" placeholder="Send G-code (e.g. G28, M104 S210)..." ${!isConnected ? "disabled" : ""} />
              <button type="submit" class="btn-primary btn-mini" ${!isConnected ? "disabled" : ""}>Send</button>
            </form>
          </div>
        </div>
      `;
    } else if (stageTab === "console") {
      contentHtml = `
        <div class="device-card device-card-fill">
          <div class="device-card-head">
            <span class="device-card-title">G-Code Terminal</span>
            <div class="toolbar" style="gap: 8px">
              <label class="toggle-label"><input id="dev-hide-temp-polls" type="checkbox" ${hideTempPolls ? "checked" : ""} /><span>Filter Temp Polls</span></label>
              <button id="dev-clear-console" type="button" class="btn-mini">Clear</button>
            </div>
          </div>
          <div id="device-console-feed" class="device-console-log full"></div>
          <form id="dev-full-console-form" class="device-console-input-row">
            <input id="dev-full-console-input" type="text" list="dev-gcode-help-list" placeholder="Type G-code command or Klipper macro (Up/Down history)..." ${!isConnected ? "disabled" : ""} />
            <datalist id="dev-gcode-help-list">
              ${Object.keys(gcodeHelp)
                .map((cmd) => `<option value="${escapeHtml(cmd)}">${escapeHtml(gcodeHelp[cmd] || "")}</option>`)
                .join("")}
            </datalist>
            <button type="submit" class="btn-primary btn-mini" ${!isConnected ? "disabled" : ""}>Execute</button>
          </form>
        </div>
      `;
    } else if (stageTab === "bedmesh") {
      const bm = telemetry.bed_mesh;
      const stats = bm ? buildBedMeshThreeGeometry(bm, 1) : null;
      contentHtml = `
        <div class="device-card device-card-fill">
          <div class="device-card-head">
            <div class="toolbar" style="gap: 8px">
              <span class="device-card-title">Bed Mesh Heightmap</span>
              ${
                stats
                  ? `<span class="device-pos-pill mono">Min ${stats.min_z.toFixed(3)} · Max ${stats.max_z.toFixed(3)} · Range ${stats.range_z.toFixed(3)} mm</span>`
                  : ""
              }
            </div>
            <div class="toolbar" style="gap: 6px">
              <div class="seg-pill">
                <button id="dev-mesh-mode-3d" type="button" class="btn-mini ${meshViewMode === "3d" ? "active" : ""}">3D Surface</button>
                <button id="dev-mesh-mode-2d" type="button" class="btn-mini ${meshViewMode === "2d" ? "active" : ""}">2D Matrix</button>
              </div>
              <button id="dev-mesh-calibrate" type="button" class="btn-primary btn-mini" ${!isConnected ? "disabled" : ""}>Calibrate</button>
              <button id="dev-mesh-clear" type="button" class="btn-mini" ${!isConnected ? "disabled" : ""}>Clear</button>
            </div>
          </div>
          ${
            !telemetry.capabilities.bed_mesh
              ? `<div class="device-notice" style="margin-bottom: 10px">Stock unrooted Creality firmware does not expose the live Bed Mesh matrix over WebSocket. Rooted Moonraker or Demo Mode provides full 3D/2D heightmap visualization.</div>`
              : ""
          }
          <div class="device-mesh-controls">
            <label class="toggle-label"><span>Z-Scale ${meshExaggeration}×</span><input id="dev-mesh-scale" type="range" min="10" max="120" step="5" value="${meshExaggeration}" /></label>
            <label class="toggle-label"><input id="dev-mesh-wire" type="checkbox" ${meshWireframe ? "checked" : ""} /><span>Wireframe</span></label>
            <label class="toggle-label"><input id="dev-mesh-zero" type="checkbox" ${meshZeroPlane ? "checked" : ""} /><span>Zero Plane</span></label>
            ${
              telemetry.bed_mesh_profiles.length > 0
                ? `<div class="toolbar" style="gap: 4px">
                    <select id="dev-mesh-profile-select" class="compact-select">
                      ${telemetry.bed_mesh_profiles
                        .map((p) => `<option value="${escapeHtml(p)}" ${bm?.profile_name === p ? "selected" : ""}>${escapeHtml(p)}</option>`)
                        .join("")}
                    </select>
                    <button id="dev-mesh-load" type="button" class="btn-mini" ${!isConnected ? "disabled" : ""}>Load</button>
                  </div>`
                : ""
            }
          </div>
          ${
            meshViewMode === "3d"
              ? `<div id="device-bedmesh-3d-wrap" class="device-mesh-viewport">${!bm ? `<div class="device-cam-empty">No active bed mesh loaded.</div>` : ""}</div>`
              : `<div class="device-mesh-viewport">${renderBedMesh2DSvg(bm, theme)}</div>`
          }
        </div>
      `;
    } else if (stageTab === "exclude") {
      const eo = telemetry.exclude_object;
      contentHtml = `
        <div class="device-card device-card-fill">
          <div class="device-card-head">
            <span class="device-card-title">Exclude Object Build Plate Map</span>
            <span class="section-meta">Click any part on the plate or list to cancel it mid-print</span>
          </div>
          ${
            !telemetry.capabilities.exclude_object
              ? `<div class="device-notice">Exclude Object requires Moonraker + Klipper <code>[exclude_object]</code> enabled in printer.cfg.</div>`
              : `<div class="device-exclude-layout">
                  <div id="device-exclude-svg-wrap" class="device-exclude-canvas">
                    ${renderExcludeObjectSvg(eo, [telemetry.toolhead.position[0], telemetry.toolhead.position[1]], telemetry.limits.bed_x_mm, telemetry.limits.bed_y_mm, theme)}
                  </div>
                  <div class="device-exclude-list">
                    ${
                      eo.objects.length === 0
                        ? `<div class="device-notice">No objects defined in the active print job.</div>`
                        : eo.objects
                            .map((o) => {
                              const excluded = eo.excluded_objects.includes(o.name);
                              const active = eo.current_object === o.name && !excluded;
                              return `<div class="device-exclude-item ${excluded ? "excluded" : active ? "current" : ""}">
                                <div>
                                  <strong class="mono">${escapeHtml(o.name)}</strong>
                                  <span>${excluded ? "Excluded" : active ? "Printing now" : "Pending"}</span>
                                </div>
                                <button type="button" class="btn-mini device-danger-btn" data-exclude-obj="${escapeHtml(o.name)}" ${excluded || !isConnected ? "disabled" : ""}>${excluded ? "Excluded" : "Exclude"}</button>
                              </div>`;
                            })
                            .join("")
                    }
                  </div>
                </div>`
          }
        </div>
      `;
    } else if (stageTab === "files") {
      const visibleFiles = gcodeFiles.filter((f) =>
        !fileSearch ? true : f.name.toLowerCase().includes(fileSearch.toLowerCase()),
      );
      contentHtml = `
        <div class="device-files-grid">
          <div class="device-card">
            <div class="device-card-head">
              <span class="device-card-title">G-Code Files (${visibleFiles.length})</span>
              <div class="toolbar" style="gap: 6px">
                <input id="dev-file-search" type="search" placeholder="Filter .gcode..." value="${escapeHtml(fileSearch)}" style="width: 170px" />
                <button id="dev-btn-refresh-files" type="button" class="btn-mini" ${!isConnected ? "disabled" : ""}>Refresh</button>
              </div>
            </div>
            <div id="dev-gcode-dropzone" class="device-dropzone">
              <span>Drop <code>.gcode</code> here or</span>
              <label class="btn-primary btn-mini" style="cursor: pointer">
                Upload G-Code
                <input id="dev-gcode-upload-input" type="file" accept=".gcode,.g,.gco" hidden />
              </label>
              <label class="toggle-label"><input id="dev-upload-autostart" type="checkbox" /><span>Print after upload</span></label>
            </div>
            <div class="device-table-wrap">
              <table class="device-table">
                <thead>
                  <tr><th>Filename</th><th class="num">Size</th><th class="num">Actions</th></tr>
                </thead>
                <tbody>
                  ${
                    visibleFiles.length === 0
                      ? `<tr><td colspan="3" class="muted" style="text-align: center; padding: 16px">No G-code files found.</td></tr>`
                      : visibleFiles
                          .map(
                            (f) => `<tr>
                              <td class="mono">${escapeHtml(f.name)}</td>
                              <td class="num mono">${fmtBytes(f.size)}</td>
                              <td class="num">
                                <button type="button" class="btn-primary btn-mini" data-print-file="${escapeHtml(f.path)}" ${!isConnected ? "disabled" : ""}>Print</button>
                                <button type="button" class="btn-mini device-danger-btn" data-del-file="${escapeHtml(f.path)}" ${!isConnected ? "disabled" : ""}>Delete</button>
                              </td>
                            </tr>`,
                          )
                          .join("")
                  }
                </tbody>
              </table>
            </div>
          </div>

          <div class="device-card">
            <div class="device-card-head">
              <span class="device-card-title">Print History</span>
              <span class="section-meta mono">${historyTotals.total_jobs} jobs · ${fmtDuration(historyTotals.total_print_time_sec)} · ${(historyTotals.total_filament_used_mm / 1000).toFixed(1)} m</span>
            </div>
            <div class="device-table-wrap">
              <table class="device-table">
                <thead>
                  <tr><th>Job</th><th>Status</th><th class="num">Duration</th></tr>
                </thead>
                <tbody>
                  ${
                    historyJobs.length === 0
                      ? `<tr><td colspan="3" class="muted" style="text-align: center; padding: 16px">No print history recorded yet.</td></tr>`
                      : historyJobs
                          .map(
                            (j) => `<tr>
                              <td class="mono">${escapeHtml(j.filename)}</td>
                              <td>${escapeHtml(j.status)}</td>
                              <td class="num mono">${fmtDuration(j.print_duration_sec)}</td>
                            </tr>`,
                          )
                          .join("")
                  }
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;
    } else if (stageTab === "config") {
      contentHtml = `
        <div class="device-card device-card-fill">
          <div class="device-card-head">
            <div class="toolbar" style="gap: 8px">
              <span class="device-card-title">Klipper Config Editor</span>
              ${
                configFiles.length > 0
                  ? `<select id="dev-config-select" class="compact-select">
                      ${configFiles.map((f) => `<option value="${escapeHtml(f.path)}" ${f.path === activeConfigPath ? "selected" : ""}>${escapeHtml(f.path)}</option>`).join("")}
                    </select>`
                  : ""
              }
              <span id="dev-config-dirty-badge" class="device-dirty-pill" ${configDirty ? "" : "hidden"}>Unsaved</span>
            </div>
            <div class="toolbar" style="gap: 6px">
              <button id="dev-cfg-reload" type="button" class="btn-mini" ${!isConnected || !telemetry.capabilities.config_editor ? "disabled" : ""}>Reload</button>
              <button id="dev-cfg-save" type="button" class="btn-secondary btn-mini" ${!isConnected || !telemetry.capabilities.config_editor ? "disabled" : ""}>Save</button>
              <button id="dev-cfg-save-restart" type="button" class="btn-primary btn-mini" ${!isConnected || !telemetry.capabilities.config_editor ? "disabled" : ""}>Save &amp; FW Restart</button>
            </div>
          </div>
          ${
            !telemetry.capabilities.config_editor
              ? `<div class="device-notice">Raw printer.cfg editing requires rooted Klipper + Moonraker.</div>`
              : `<textarea id="dev-config-textarea" class="device-config-editor mono" spellcheck="false">${escapeHtml(activeConfigContent)}</textarea>`
          }
        </div>
      `;
    } else {
      // Embedded Web UI tab
      const uiUrl = prof.protocol === "demo" ? "" : buildEmbeddedWebUiUrl(prof, bridgeConfig);
      contentHtml = `
        <div class="device-card device-card-fill">
          <div class="device-card-head">
            <span class="device-card-title">Embedded Printer Web UI (Fluidd / Mainsail / Creality Web)</span>
            ${
              uiUrl
                ? `<a class="btn-secondary btn-mini device-dl-link" href="${escapeHtml(uiUrl)}" target="_blank" rel="noopener">Open in New Tab</a>`
                : ""
            }
          </div>
          ${
            prof.protocol === "demo"
              ? `<div class="device-notice">Demo mode uses BladeLab's native Device Studio. Select a real Moonraker or Stock Creality profile in Connect to embed Fluidd, Mainsail, or Creality Web UI here.</div>`
              : `<iframe id="dev-webui-iframe" class="device-webui-frame" src="${escapeHtml(uiUrl)}" title="Embedded Printer Web UI"></iframe>`
          }
        </div>
      `;
    }

    stageEl!.innerHTML = `
      <div class="device-stage-header">
        <div class="mode-tabs device-stage-tabs" role="tablist" aria-label="Device Studio Views">
          ${(
            [
              ["overview", "Overview"],
              ["console", "Console"],
              ["bedmesh", "Bed Mesh"],
              ["exclude", "Exclude Object"],
              ["files", "Files & History"],
              ["config", "Config"],
              ["webui", "Web UI"],
            ] as const
          )
            .map(
              ([id, label]) =>
                `<button type="button" role="tab" aria-selected="${stageTab === id}" class="${stageTab === id ? "active" : ""}" data-dev-stage-tab="${id}">${label}</button>`,
            )
            .join("")}
        </div>
        <div class="device-stage-kpis mono">
          <span>Nozzle ${telemetry.extruder.actual.toFixed(0)}°/${telemetry.extruder.target.toFixed(0)}°</span>
          <span>Bed ${telemetry.bed.actual.toFixed(0)}°/${telemetry.bed.target.toFixed(0)}°</span>
          <span>Speed ${Math.round(telemetry.gcode_move.speed_factor * 100)}%</span>
          <button type="button" class="btn-wifi-scan btn-mini" data-open-wifi-scan title="Scan Wi-Fi &amp; LAN Printers">${wifiIconSvg()}<span>Scan Wi-Fi</span></button>
        </div>
      </div>
      <div class="device-stage-body">${contentHtml}</div>
    `;

    bindStageEvents();
    if (stageTab === "overview" || stageTab === "console") {
      renderConsoleFeed();
    }
    syncSnapshotLoop();
    syncBedMesh3DData();
  }

  function renderAll() {
    renderInspector();
    renderStage();
  }

  function bindExcludeSvgClicks() {
    document.querySelectorAll<SVGGElement>(".exclude-obj-poly").forEach((el) => {
      el.addEventListener("click", () => {
        const name = el.getAttribute("data-object-name");
        if (!name || telemetry.exclude_object.excluded_objects.includes(name)) return;
        requestConfirm(`Exclude object "${name}"`, async () => {
          await adapter?.excludeObject(name);
          callbacks.onToast(`Excluded object ${name}`);
        });
      });
    });
  }

  function readProfileForm(): PrinterProfile | null {
    const prof = editingProfileId ? profiles.find((p) => p.id === editingProfileId) || activeProfile() : activeProfile();
    if (prof.protocol === "demo") return null;
    const rawHost = (document.getElementById("dev-prof-host") as HTMLInputElement | null)?.value || prof.host;
    const rawPort = Number.parseInt(
      (document.getElementById("dev-prof-port") as HTMLInputElement | null)?.value || String(prof.port),
      10,
    );
    const parsed = parsePrinterHostPort(rawHost, Number.isFinite(rawPort) ? rawPort : prof.port);
    const proto = ((document.getElementById("dev-prof-proto") as HTMLSelectElement | null)?.value ||
      prof.protocol) as PrinterProtocol;
    const mode = ((document.getElementById("dev-prof-mode") as HTMLSelectElement | null)?.value ||
      prof.connection_mode) as "direct" | "bridge";
    const useTls =
      (document.getElementById("dev-prof-tls") as HTMLInputElement | null)?.checked ?? parsed.use_tls;
    const isCrealityRooted =
      (document.getElementById("dev-prof-creality-root") as HTMLInputElement | null)?.checked ?? prof.is_creality_rooted;

    return {
      ...prof,
      name: (document.getElementById("dev-prof-name") as HTMLInputElement | null)?.value.trim() || prof.name,
      protocol: proto,
      connection_mode: mode,
      host: parsed.host || prof.host,
      port: Number.isFinite(rawPort) && rawPort > 0 ? rawPort : parsed.port,
      use_tls: useTls,
      is_creality_rooted: isCrealityRooted,
      camera_url: (document.getElementById("dev-prof-cam") as HTMLInputElement | null)?.value.trim() || "",
      web_ui_url: (document.getElementById("dev-prof-webui") as HTMLInputElement | null)?.value.trim() || "",
      api_key: (document.getElementById("dev-prof-apikey") as HTMLInputElement | null)?.value || "",
    };
  }

  function bindInspectorEvents() {
    document.getElementById("dev-btn-estop")?.addEventListener("click", () => {
      void runAction("Emergency Stop", async () => {
        await adapter?.emergencyStop();
        callbacks.onToast("M112 Emergency Stop sent!", true);
      });
    });

    document.getElementById("dev-confirm-yes")?.addEventListener("click", () => {
      const pending = confirmPrompt;
      confirmPrompt = null;
      renderInspector();
      if (pending) void runAction(pending.label, pending.action);
    });
    document.getElementById("dev-confirm-no")?.addEventListener("click", () => {
      confirmPrompt = null;
      renderInspector();
    });

    (document.getElementById("dev-active-printer-select") as HTMLSelectElement | null)?.addEventListener(
      "change",
      (ev) => {
        activeProfileId = (ev.target as HTMLSelectElement).value;
        editingProfileId = activeProfileId;
        void connectActiveProfile();
      },
    );

    document.getElementById("dev-btn-reconnect-top")?.addEventListener("click", () => {
      if (telemetry.connection_state === "connected") {
        adapter?.disconnect();
        renderAll();
      } else {
        void connectActiveProfile();
      }
    });

    inspectorEl!.querySelectorAll<HTMLButtonElement>("[data-dev-ins-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        inspectorTab = btn.dataset.devInsTab as InspectorTab;
        renderInspector();
      });
    });

    // Control tab bindings
    document.getElementById("dev-preset-pla")?.addEventListener("click", () =>
      void runAction("PLA Preset", async () => {
        await adapter?.setHeaterTemp("extruder", 210);
        await adapter?.setHeaterTemp("heater_bed", 60);
      }),
    );
    document.getElementById("dev-preset-petg")?.addEventListener("click", () =>
      void runAction("PETG Preset", async () => {
        await adapter?.setHeaterTemp("extruder", 240);
        await adapter?.setHeaterTemp("heater_bed", 80);
      }),
    );
    document.getElementById("dev-preset-asa")?.addEventListener("click", () =>
      void runAction("ASA Preset", async () => {
        await adapter?.setHeaterTemp("extruder", 255);
        await adapter?.setHeaterTemp("heater_bed", 100);
      }),
    );
    document.getElementById("dev-preset-cool")?.addEventListener("click", () =>
      void runAction("Cooldown", async () => {
        await adapter?.setHeaterTemp("extruder", 0);
        await adapter?.setHeaterTemp("heater_bed", 0);
      }),
    );

    document.getElementById("dev-btn-set-noz")?.addEventListener("click", () => {
      const val = Number.parseFloat(
        (document.getElementById("dev-input-noz-tgt") as HTMLInputElement).value,
      );
      if (Number.isFinite(val)) void runAction("Set Nozzle", () => adapter!.setHeaterTemp("extruder", val));
    });
    document.getElementById("dev-btn-set-bed")?.addEventListener("click", () => {
      const val = Number.parseFloat(
        (document.getElementById("dev-input-bed-tgt") as HTMLInputElement).value,
      );
      if (Number.isFinite(val)) void runAction("Set Bed", () => adapter!.setHeaterTemp("heater_bed", val));
    });

    inspectorEl!.querySelectorAll<HTMLButtonElement>("[data-jog-step]").forEach((btn) => {
      btn.addEventListener("click", () => {
        jogStepMm = Number.parseFloat(btn.dataset.jogStep || "10") || 10;
        renderInspector();
      });
    });

    inspectorEl!.querySelectorAll<HTMLButtonElement>("[data-jog]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const spec = btn.dataset.jog || "";
        const axis = spec[0] as "X" | "Y" | "Z";
        const dir = spec[1] === "-" ? -1 : 1;
        void runAction(`Jog ${spec}`, () => adapter!.jog(axis, dir * jogStepMm));
      });
    });

    inspectorEl!.querySelectorAll<HTMLButtonElement>("[data-home]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const axes = btn.dataset.home as "ALL" | "X" | "Y" | "Z" | "XY";
        void runAction(`Home ${axes}`, () => adapter!.home(axes));
      });
    });

    document.getElementById("dev-btn-motors-off")?.addEventListener("click", () => {
      void runAction("Motors Off", () => adapter!.disableMotors());
    });

    document.getElementById("dev-btn-extrude")?.addEventListener("click", () => {
      extrudeLenMm = Number.parseFloat((document.getElementById("dev-ext-len") as HTMLInputElement).value) || 10;
      extrudeSpeedMmS = Number.parseFloat((document.getElementById("dev-ext-spd") as HTMLInputElement).value) || 5;
      void runAction("Extrude", () => adapter!.extrude(extrudeLenMm, extrudeSpeedMmS));
    });
    document.getElementById("dev-btn-retract")?.addEventListener("click", () => {
      extrudeLenMm = Number.parseFloat((document.getElementById("dev-ext-len") as HTMLInputElement).value) || 10;
      extrudeSpeedMmS = Number.parseFloat((document.getElementById("dev-ext-spd") as HTMLInputElement).value) || 5;
      void runAction("Retract", () => adapter!.extrude(-extrudeLenMm, extrudeSpeedMmS));
    });

    inspectorEl!.querySelectorAll<HTMLInputElement>("[data-fan-id]").forEach((inp) => {
      inp.addEventListener("change", () => {
        const id = inp.dataset.fanId || "fan";
        const pct = Number.parseFloat(inp.value) || 0;
        void runAction("Fan Speed", () => adapter!.setFanSpeed(id, pct));
      });
    });

    document.getElementById("dev-btn-case-led")?.addEventListener("click", () => {
      const pin = telemetry.outputs.case_led;
      if (!pin) return;
      const next = pin.value > 0.5 ? 0 : 1;
      void runAction("Case LED", () => adapter!.setOutputPin(pin.id, next));
    });

    inspectorEl!.querySelectorAll<HTMLButtonElement>("[data-creality-speed]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.crealitySpeed as "silent" | "balanced" | "sport" | "ludicrous";
        void runAction("Speed Mode", () => adapter!.setCrealitySpeedMode(mode));
      });
    });

    inspectorEl!.querySelectorAll<HTMLInputElement>("[data-creality-ai]").forEach((inp) => {
      inp.addEventListener("change", () => {
        const key = inp.dataset.crealityAi as "aiDetection" | "aiFirstFloor" | "aiPausePrint";
        void runAction("Creality AI", () => adapter!.setCrealityAiToggle(key, inp.checked));
      });
    });

    document.getElementById("dev-btn-fw-restart")?.addEventListener("click", () =>
      requestConfirm("Firmware Restart", () => adapter!.firmwareRestart()),
    );
    document.getElementById("dev-btn-klipper-restart")?.addEventListener("click", () =>
      requestConfirm("Restart Klipper", () => adapter!.klipperRestart()),
    );
    document.getElementById("dev-btn-host-reboot")?.addEventListener("click", () =>
      requestConfirm("Reboot Printer Host", () => adapter!.hostReboot()),
    );
    document.getElementById("dev-btn-host-shutdown")?.addEventListener("click", () =>
      requestConfirm("Shutdown Printer Host", () => adapter!.hostShutdown()),
    );

    // Macros tab
    document.getElementById("dev-macro-search")?.addEventListener("input", (ev) => {
      const inp = ev.target as HTMLInputElement;
      const pos = inp.selectionStart ?? inp.value.length;
      macroSearch = inp.value;
      renderInspector();
      const next = document.getElementById("dev-macro-search") as HTMLInputElement | null;
      if (next) {
        next.focus();
        next.setSelectionRange(pos, pos);
      }
    });
    inspectorEl!.querySelectorAll<HTMLButtonElement>("[data-macro-name]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const macro = btn.dataset.macroName;
        if (macro) void runAction(`Macro ${macro}`, () => adapter!.sendGcode(macro));
      });
    });

    // CAD Sync tab
    document.getElementById("dev-btn-sync-fit")?.addEventListener("click", () => {
      callbacks.onSyncPrinterToBuildFit({
        name: activeProfile().name,
        ...telemetry.limits,
      });
    });
    inspectorEl!.querySelectorAll<HTMLButtonElement>("[data-cad-dl]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const t = btn.dataset.cadDl as
          | "blade_stl"
          | "blade_3mf"
          | "split_stl"
          | "split_3mf"
          | "nose_stl"
          | "gearbox_stl";
        callbacks.onTriggerDownloadExport(t);
      });
    });
    document.getElementById("dev-slice-part")?.addEventListener("change", (ev) => {
      slicePartTarget = (ev.target as HTMLSelectElement).value as typeof slicePartTarget;
    });
    document.getElementById("dev-slice-lh")?.addEventListener("change", (ev) => {
      sliceLayerHeight = Number.parseFloat((ev.target as HTMLInputElement).value) || 0.16;
    });
    document.getElementById("dev-slice-infill")?.addEventListener("change", (ev) => {
      sliceInfillPct = Number.parseInt((ev.target as HTMLInputElement).value, 10) || 25;
    });
    document.getElementById("dev-slice-autoprint")?.addEventListener("change", (ev) => {
      sliceAutoStart = (ev.target as HTMLInputElement).checked;
    });
    document.getElementById("dev-btn-slice-send")?.addEventListener("click", () => {
      void runAction("Bridge Auto-Slice", async () => {
        isSlicing = true;
        renderInspector();
        try {
          const { bytes, filename } = callbacks.onGetPrintableBytes(slicePartTarget);
          const { gcodeBytes, gcodeFilename } = await sliceViaBridge(bridgeConfig, bytes, filename, {
            layerHeight: sliceLayerHeight,
            infill: sliceInfillPct,
          });
          const copy = new Uint8Array(gcodeBytes.byteLength);
          copy.set(gcodeBytes);
          const blob = new Blob([copy.buffer], { type: "text/plain" });
          await adapter!.uploadGcode(blob, gcodeFilename, sliceAutoStart);
          callbacks.onToast(`Sliced & uploaded ${gcodeFilename}`);
        } finally {
          isSlicing = false;
          renderInspector();
        }
      });
    });

    // Connect tab
    document.getElementById("dev-btn-add-klipper")?.addEventListener("click", () => {
      const next = createBlankPrinterProfile("moonraker");
      profiles.push(next);
      activeProfileId = next.id;
      editingProfileId = next.id;
      savePrinterProfilesToStorage(profiles);
      renderInspector();
    });
    document.getElementById("dev-btn-add-creality")?.addEventListener("click", () => {
      const next = createBlankPrinterProfile("creality_stock");
      profiles.push(next);
      activeProfileId = next.id;
      editingProfileId = next.id;
      savePrinterProfilesToStorage(profiles);
      renderInspector();
    });
    inspectorEl!.querySelectorAll<HTMLButtonElement>("[data-pick-profile]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeProfileId = btn.dataset.pickProfile || activeProfileId;
        editingProfileId = activeProfileId;
        void connectActiveProfile();
      });
    });
    inspectorEl!.querySelectorAll<HTMLButtonElement>("[data-del-profile]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const delId = btn.dataset.delProfile;
        profiles = profiles.filter((p) => p.id !== delId);
        if (activeProfileId === delId) activeProfileId = profiles[0]!.id;
        editingProfileId = activeProfileId;
        savePrinterProfilesToStorage(profiles);
        void connectActiveProfile();
      });
    });

    document.getElementById("dev-btn-save-profile")?.addEventListener("click", () => {
      const updated = readProfileForm();
      if (!updated) return;
      profiles = profiles.map((p) => (p.id === updated.id ? updated : p));
      savePrinterProfilesToStorage(profiles);
      callbacks.onToast(`Saved ${updated.name}`);
      renderInspector();
    });
    document.getElementById("dev-btn-connect-now")?.addEventListener("click", () => {
      const updated = readProfileForm();
      if (updated) {
        profiles = profiles.map((p) => (p.id === updated.id ? updated : p));
        savePrinterProfilesToStorage(profiles);
      }
      void connectActiveProfile();
    });

    document.getElementById("dev-bridge-url")?.addEventListener("change", (ev) => {
      bridgeConfig.url = ((ev.target as HTMLInputElement).value || DEFAULT_BRIDGE_URL).trim();
      saveBridgeConfigToStorage(bridgeConfig);
    });
    document.getElementById("dev-bridge-token")?.addEventListener("change", (ev) => {
      bridgeConfig.token = (ev.target as HTMLInputElement).value;
      saveBridgeConfigToStorage(bridgeConfig);
    });
    document.getElementById("dev-btn-ping-bridge")?.addEventListener("click", () => {
      void refreshBridgeHealth();
    });
    inspectorEl!.querySelectorAll<HTMLButtonElement>("[data-open-wifi-scan]").forEach((btn) => {
      btn.addEventListener("click", () => openWifiModal());
    });
    document.getElementById("dev-btn-scan-lan")?.addEventListener("click", () => {
      openWifiModal();
    });
    inspectorEl!.querySelectorAll<HTMLButtonElement>("[data-add-discovered]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number.parseInt(btn.dataset.addDiscovered || "0", 10);
        const dp = discoveredPrinters[idx];
        if (!dp) return;
        connectDiscoveredPrinter(dp);
      });
    });

    document.getElementById("dev-btn-dl-bat")?.addEventListener("click", () => {
      downloadTextBlob(buildBridgeLauncherBat(7135, bridgeConfig.token), "start-bladelab-bridge.bat");
    });
    document.getElementById("dev-btn-dl-sh")?.addEventListener("click", () => {
      downloadTextBlob(buildBridgeLauncherSh(7135, bridgeConfig.token), "start-bladelab-bridge.sh");
    });

    inspectorEl!.querySelectorAll<HTMLButtonElement>("[data-copy-snippet]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const kind = btn.dataset.copySnippet;
        const prof = activeProfile();
        const text =
          kind === "cors"
            ? buildMoonrakerCorsSnippet()
            : kind === "cloudflared"
              ? buildCloudflaredSnippet(`http://${prof.host || "192.168.1.50"}:7125`)
              : buildTailscaleSnippet(prof.port || 7125);
        navigator.clipboard?.writeText(text).then(
          () => callbacks.onToast("Copied setup snippet to clipboard"),
          () => callbacks.onToast("Copy failed — select text manually", true),
        );
      });
    });
  }

  function bindStageEvents() {
    stageEl!.querySelectorAll<HTMLButtonElement>("[data-open-wifi-scan]").forEach((btn) => {
      btn.addEventListener("click", () => openWifiModal());
    });
    stageEl!.querySelectorAll<HTMLButtonElement>("[data-dev-stage-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        stageTab = btn.dataset.devStageTab as StageTab;
        renderStage();
      });
    });

    // Overview
    document.getElementById("dev-cam-rot")?.addEventListener("click", () => {
      const prof = activeProfile();
      const nextRot = ((prof.camera_rotate + 90) % 360) as 0 | 90 | 180 | 270;
      profiles = profiles.map((p) => (p.id === prof.id ? { ...p, camera_rotate: nextRot } : p));
      savePrinterProfilesToStorage(profiles);
      renderStage();
    });
    document.getElementById("dev-cam-fliph")?.addEventListener("click", () => {
      const prof = activeProfile();
      profiles = profiles.map((p) => (p.id === prof.id ? { ...p, camera_flip_h: !p.camera_flip_h } : p));
      savePrinterProfilesToStorage(profiles);
      renderStage();
    });
    document.getElementById("dev-cam-pause")?.addEventListener("click", () => {
      camPaused = !camPaused;
      renderStage();
    });
    document.getElementById("dev-cam-fs")?.addEventListener("click", () => {
      camFullscreen = !camFullscreen;
      renderStage();
    });

    document.getElementById("dev-job-pause")?.addEventListener("click", () =>
      void runAction("Pause Print", () => adapter!.pausePrint()),
    );
    document.getElementById("dev-job-resume")?.addEventListener("click", () =>
      void runAction("Resume Print", () => adapter!.resumePrint()),
    );
    document.getElementById("dev-job-cancel")?.addEventListener("click", () =>
      requestConfirm("Cancel Active Print", () => adapter!.cancelPrint()),
    );

    (document.getElementById("dev-speed-slider") as HTMLInputElement | null)?.addEventListener("change", (ev) => {
      const pct = Number.parseInt((ev.target as HTMLInputElement).value, 10) || 100;
      void runAction("Speed Factor", () => adapter!.setSpeedFactor(pct));
    });
    (document.getElementById("dev-flow-slider") as HTMLInputElement | null)?.addEventListener("change", (ev) => {
      const pct = Number.parseInt((ev.target as HTMLInputElement).value, 10) || 100;
      void runAction("Flow Factor", () => adapter!.setFlowFactor(pct));
    });

    stageEl!.querySelectorAll<HTMLButtonElement>("[data-z-nudge]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const d = Number.parseFloat(btn.dataset.zNudge || "0");
        if (d) void runAction("Z Offset", () => adapter!.adjustZOffset(d));
      });
    });

    // Thermal hover crosshair
    const thermalWrap = document.getElementById("device-thermal-svg-wrap");
    thermalWrap?.addEventListener("pointermove", (ev) => {
      const svg = thermalWrap.querySelector("svg");
      const hoverLabel = document.getElementById("dev-thermal-hover");
      if (!svg || !hoverLabel) return;
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0) return;
      const svgX = ((ev.clientX - rect.left) / rect.width) * 560;
      const info = inspectThermalChartAtX(telemetry.temp_history, svgX);
      if (!info) return;
      const line = svg.querySelector<SVGLineElement>(".thermal-crosshair");
      if (line) {
        line.setAttribute("x1", info.svg_x.toFixed(1));
        line.setAttribute("x2", info.svg_x.toFixed(1));
        line.setAttribute("opacity", "1");
      }
      hoverLabel.textContent = `Noz ${info.sample.extruder.toFixed(1)}° · Bed ${info.sample.bed.toFixed(1)}°`;
    });
    thermalWrap?.addEventListener("pointerleave", () => {
      const line = thermalWrap.querySelector<SVGLineElement>(".thermal-crosshair");
      line?.setAttribute("opacity", "0");
      const hoverLabel = document.getElementById("dev-thermal-hover");
      if (hoverLabel) hoverLabel.textContent = "Hover to inspect";
    });

    document.getElementById("dev-open-full-console")?.addEventListener("click", () => {
      stageTab = "console";
      renderStage();
    });

    const wireConsoleForm = (formId: string, inputId: string) => {
      document.getElementById(formId)?.addEventListener("submit", (ev) => {
        ev.preventDefault();
        const inp = document.getElementById(inputId) as HTMLInputElement | null;
        if (!inp || !inp.value.trim()) return;
        const cmd = inp.value.trim();
        consoleHistory.push(cmd);
        consoleHistIdx = consoleHistory.length;
        inp.value = "";
        void runAction("G-code", () => adapter!.sendGcode(cmd));
      });
      document.getElementById(inputId)?.addEventListener("keydown", (ev) => {
        const inp = ev.target as HTMLInputElement;
        if (ev.key === "ArrowUp" && consoleHistory.length > 0) {
          ev.preventDefault();
          consoleHistIdx = Math.max(0, consoleHistIdx - 1);
          inp.value = consoleHistory[consoleHistIdx] || "";
        } else if (ev.key === "ArrowDown" && consoleHistory.length > 0) {
          ev.preventDefault();
          consoleHistIdx = Math.min(consoleHistory.length, consoleHistIdx + 1);
          inp.value = consoleHistory[consoleHistIdx] || "";
        }
      });
    };
    wireConsoleForm("dev-mini-console-form", "dev-mini-console-input");
    wireConsoleForm("dev-full-console-form", "dev-full-console-input");

    document.getElementById("dev-hide-temp-polls")?.addEventListener("change", (ev) => {
      hideTempPolls = (ev.target as HTMLInputElement).checked;
      renderConsoleFeed();
    });
    document.getElementById("dev-clear-console")?.addEventListener("click", () => {
      consoleLines = [];
      renderConsoleFeed();
    });

    // Bed Mesh
    document.getElementById("dev-mesh-mode-3d")?.addEventListener("click", () => {
      meshViewMode = "3d";
      renderStage();
    });
    document.getElementById("dev-mesh-mode-2d")?.addEventListener("click", () => {
      meshViewMode = "2d";
      renderStage();
    });
    document.getElementById("dev-mesh-scale")?.addEventListener("input", (ev) => {
      meshExaggeration = Number.parseInt((ev.target as HTMLInputElement).value, 10) || 40;
      syncBedMesh3DData();
    });
    document.getElementById("dev-mesh-wire")?.addEventListener("change", (ev) => {
      meshWireframe = (ev.target as HTMLInputElement).checked;
      syncBedMesh3DData();
    });
    document.getElementById("dev-mesh-zero")?.addEventListener("change", (ev) => {
      meshZeroPlane = (ev.target as HTMLInputElement).checked;
      syncBedMesh3DData();
    });
    document.getElementById("dev-mesh-calibrate")?.addEventListener("click", () =>
      void runAction("Bed Mesh Calibrate", () => adapter!.calibrateBedMesh()),
    );
    document.getElementById("dev-mesh-clear")?.addEventListener("click", () =>
      void runAction("Clear Bed Mesh", () => adapter!.clearBedMesh()),
    );
    document.getElementById("dev-mesh-load")?.addEventListener("click", () => {
      const sel = document.getElementById("dev-mesh-profile-select") as HTMLSelectElement | null;
      if (sel?.value) void runAction("Load Bed Mesh", () => adapter!.loadBedMesh(sel.value));
    });

    // Exclude Object
    bindExcludeSvgClicks();
    stageEl!.querySelectorAll<HTMLButtonElement>("[data-exclude-obj]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const name = btn.dataset.excludeObj;
        if (!name) return;
        requestConfirm(`Exclude object "${name}"`, async () => {
          await adapter?.excludeObject(name);
          callbacks.onToast(`Excluded object ${name}`);
        });
      });
    });

    // Files & History
    document.getElementById("dev-file-search")?.addEventListener("input", (ev) => {
      const inp = ev.target as HTMLInputElement;
      const pos = inp.selectionStart ?? inp.value.length;
      fileSearch = inp.value;
      renderStage();
      const next = document.getElementById("dev-file-search") as HTMLInputElement | null;
      if (next) {
        next.focus();
        next.setSelectionRange(pos, pos);
      }
    });
    document.getElementById("dev-btn-refresh-files")?.addEventListener("click", () => {
      void runAction("Refresh Files", async () => {
        await adapter?.listGcodeFiles();
        await adapter?.loadHistory();
      });
    });

    const handleUploadFile = async (file: File) => {
      const autoStart = Boolean((document.getElementById("dev-upload-autostart") as HTMLInputElement | null)?.checked);
      await adapter!.uploadGcode(file, file.name, autoStart);
      callbacks.onToast(`Uploaded ${file.name}`);
    };
    document.getElementById("dev-gcode-upload-input")?.addEventListener("change", (ev) => {
      const file = (ev.target as HTMLInputElement).files?.[0];
      if (file) void runAction("Upload G-Code", () => handleUploadFile(file));
    });
    const dz = document.getElementById("dev-gcode-dropzone");
    dz?.addEventListener("dragover", (ev) => {
      ev.preventDefault();
      dz.classList.add("dragover");
    });
    dz?.addEventListener("dragleave", () => dz.classList.remove("dragover"));
    dz?.addEventListener("drop", (ev) => {
      ev.preventDefault();
      dz.classList.remove("dragover");
      const file = ev.dataTransfer?.files?.[0];
      if (file) void runAction("Upload G-Code", () => handleUploadFile(file));
    });

    stageEl!.querySelectorAll<HTMLButtonElement>("[data-print-file]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const path = btn.dataset.printFile;
        if (path) {
          requestConfirm(`Start printing "${path}"`, () => adapter!.startPrint(path));
        }
      });
    });
    stageEl!.querySelectorAll<HTMLButtonElement>("[data-del-file]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const path = btn.dataset.delFile;
        if (path) {
          requestConfirm(`Delete "${path}"`, () => adapter!.deleteGcodeFile(path));
        }
      });
    });

    // Config Editor
    document.getElementById("dev-config-select")?.addEventListener("change", (ev) => {
      const nextPath = (ev.target as HTMLSelectElement).value;
      void runAction("Open Config", async () => {
        activeConfigPath = nextPath;
        activeConfigContent = await adapter!.readConfigFile(nextPath);
        configDirty = false;
        renderStage();
      });
    });
    document.getElementById("dev-config-textarea")?.addEventListener("input", (ev) => {
      activeConfigContent = (ev.target as HTMLTextAreaElement).value;
      if (!configDirty) {
        configDirty = true;
        const badge = document.getElementById("dev-config-dirty-badge");
        if (badge) badge.hidden = false;
      }
    });
    document.getElementById("dev-cfg-reload")?.addEventListener("click", () => {
      void runAction("Reload Config", async () => {
        activeConfigContent = await adapter!.readConfigFile(activeConfigPath);
        configDirty = false;
        renderStage();
      });
    });
    document.getElementById("dev-cfg-save")?.addEventListener("click", () => {
      void runAction("Save Config", async () => {
        await adapter!.saveConfigFile(activeConfigPath, activeConfigContent, false);
        configDirty = false;
        callbacks.onToast(`Saved ${activeConfigPath}`);
        renderStage();
      });
    });
    document.getElementById("dev-cfg-save-restart")?.addEventListener("click", () => {
      requestConfirm(`Save ${activeConfigPath} & Firmware Restart`, async () => {
        await adapter!.saveConfigFile(activeConfigPath, activeConfigContent, true);
        configDirty = false;
        callbacks.onToast(`Saved ${activeConfigPath} and restarted firmware`);
        renderStage();
      });
    });
  }

  // Initial lightweight rail dot render
  updateRailDot();

  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && wifiModalOpen) {
      closeWifiModal();
    }
  });

  return {
    setActive(active: boolean) {
      isActive = active;
      if (active) {
        theme = callbacks.getTheme();
        renderAll();
        if (!hasAutoConnected) {
          hasAutoConnected = true;
          void connectActiveProfile();
        }
      } else {
        closeWifiModal();
        stopSnapshotLoop();
        disposeBedMesh3D();
      }
    },
    setTheme(nextTheme: UiStyleMode) {
      theme = nextTheme;
      if (isActive) {
        renderStage();
      }
    },
    refreshCadSummary() {
      if (isActive && inspectorTab === "cad") {
        renderInspector();
      }
    },
  };
}
