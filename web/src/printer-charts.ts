/**
 * BladeLab Printer / Device Studio — Dual-Theme SVG Charts & 3D Bed Mesh Math
 * Pure TypeScript with zero DOM dependencies so Node tests can validate directly.
 */

import type { UiStyleMode } from "./state.ts";
import type {
  BedMeshData,
  ExcludeObjectState,
  PrinterTelemetry,
  TemperatureSample,
} from "./printer-types.ts";

export interface ThermalHoverInfo {
  svg_x: number;
  sample: TemperatureSample;
}

export interface BedMeshGeometryBundle {
  positions: Float32Array;
  indices: Uint32Array;
  colors: Float32Array;
  min_z: number;
  max_z: number;
  range_z: number;
  mean_z: number;
  width_mm: number;
  depth_mm: number;
  rows: number;
  cols: number;
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function colormapRgb(norm01: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, norm01));
  // 5-stop engineering thermal ramp: Blue -> Cyan -> Emerald -> Amber -> Vermilion
  const stops: Array<[number, number, number, number]> = [
    [0.0, 0.15, 0.42, 0.92],
    [0.25, 0.08, 0.72, 0.85],
    [0.5, 0.12, 0.76, 0.48],
    [0.75, 0.96, 0.68, 0.12],
    [1.0, 0.90, 0.24, 0.16],
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i]!;
    const b = stops[i + 1]!;
    if (t <= b[0]) {
      const f = (t - a[0]) / Math.max(1e-6, b[0] - a[0]);
      return [
        a[1] + (b[1] - a[1]) * f,
        a[2] + (b[2] - a[2]) * f,
        a[3] + (b[3] - a[3]) * f,
      ];
    }
  }
  return [0.9, 0.24, 0.16];
}

function rgbCss(rgb: [number, number, number]): string {
  return `rgb(${Math.round(rgb[0] * 255)}, ${Math.round(rgb[1] * 255)}, ${Math.round(rgb[2] * 255)})`;
}

/**
 * Renders the live rolling temperature history SVG chart matching BladeLab's Light/Dark themes.
 */
export function renderThermalChartSvg(
  samples: readonly TemperatureSample[],
  theme: UiStyleMode = "atelier",
): string {
  const isAtelier = theme === "atelier";
  const w = 560;
  const h = 190;
  const padL = 14;
  const padR = 40;
  const padT = 22;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const gridStroke = isAtelier ? "rgba(17,24,39,0.10)" : "rgba(148,163,184,0.14)";
  const labelColor = isAtelier ? "#5a6577" : "#818fa3";
  const nozzleColor = isAtelier ? "#dc2626" : "#f87171";
  const bedColor = isAtelier ? "#0284c7" : "#38bdf8";
  const chamberColor = isAtelier ? "#059669" : "#34d399";

  const maxTemp = Math.max(
    100,
    Math.ceil(
      Math.max(
        ...samples.map((s) => Math.max(s.extruder, s.extruder_target, s.bed, s.bed_target, s.chamber ?? 0)),
        80,
      ) / 50,
    ) * 50,
  );

  const mapX = (i: number, n: number) => padL + (n <= 1 ? plotW : (i / (n - 1)) * plotW);
  const mapY = (temp: number) => padT + plotH - (Math.max(0, Math.min(maxTemp, temp)) / maxTemp) * plotH;

  let gridMarkup = "";
  for (let t = 0; t <= maxTemp; t += 50) {
    const y = mapY(t).toFixed(1);
    gridMarkup += `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="${gridStroke}" stroke-width="1"/>`;
    gridMarkup += `<text x="${w - padR + 5}" y="${Number(y) + 3}" fill="${labelColor}" font-family="var(--font-mono)" font-size="9.5">${t}°</text>`;
  }

  let seriesMarkup = "";
  if (samples.length > 0) {
    const n = samples.length;
    const poly = (fn: (s: TemperatureSample) => number | null) =>
      samples
        .map((s, i) => {
          const v = fn(s);
          return v === null ? null : `${mapX(i, n).toFixed(1)},${mapY(v).toFixed(1)}`;
        })
        .filter((p): p is string => p !== null)
        .join(" ");

    const extTarget = poly((s) => s.extruder_target);
    const bedTarget = poly((s) => s.bed_target);
    const extActual = poly((s) => s.extruder);
    const bedActual = poly((s) => s.bed);
    const chmActual = poly((s) => s.chamber);

    if (extTarget) {
      seriesMarkup += `<polyline fill="none" stroke="${nozzleColor}" stroke-opacity="0.45" stroke-width="1.2" stroke-dasharray="3 3" points="${extTarget}"/>`;
    }
    if (bedTarget) {
      seriesMarkup += `<polyline fill="none" stroke="${bedColor}" stroke-opacity="0.45" stroke-width="1.2" stroke-dasharray="3 3" points="${bedTarget}"/>`;
    }
    if (chmActual) {
      seriesMarkup += `<polyline fill="none" stroke="${chamberColor}" stroke-width="1.6" points="${chmActual}"/>`;
    }
    seriesMarkup += `<polyline fill="none" stroke="${bedColor}" stroke-width="2" points="${bedActual}"/>`;
    seriesMarkup += `<polyline fill="none" stroke="${nozzleColor}" stroke-width="2" points="${extActual}"/>`;
  } else {
    seriesMarkup = `<text x="${padL + plotW / 2}" y="${padT + plotH / 2}" text-anchor="middle" fill="${labelColor}" font-size="11">Waiting for temperature telemetry...</text>`;
  }

  const latest = samples[samples.length - 1];
  const legend = latest
    ? `Nozzle ${latest.extruder.toFixed(1)}°/${latest.extruder_target.toFixed(0)}°   Bed ${latest.bed.toFixed(1)}°/${latest.bed_target.toFixed(0)}°${latest.chamber !== null ? `   Chamber ${latest.chamber.toFixed(1)}°` : ""}`
    : "Nozzle / Bed / Chamber";

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="100%" role="img" aria-label="Live Temperature History">
    ${gridMarkup}
    <text x="${padL}" y="13" fill="${labelColor}" font-family="var(--font-mono)" font-size="10">${escapeXml(legend)}</text>
    ${seriesMarkup}
    <line class="thermal-crosshair" x1="-10" y1="${padT}" x2="-10" y2="${padT + plotH}" stroke="${labelColor}" stroke-width="1" stroke-dasharray="2 2" opacity="0"/>
  </svg>`;
}

export function inspectThermalChartAtX(
  samples: readonly TemperatureSample[],
  svgX: number,
): ThermalHoverInfo | null {
  if (samples.length === 0) return null;
  const padL = 14;
  const padR = 40;
  const plotW = 560 - padL - padR;
  const norm = Math.max(0, Math.min(1, (svgX - padL) / plotW));
  const idx = Math.round(norm * (samples.length - 1));
  const sample = samples[idx]!;
  const snappedX = padL + (samples.length <= 1 ? plotW : (idx / (samples.length - 1)) * plotW);
  return { svg_x: snappedX, sample };
}

/**
 * Computes indexed triangle mesh + vertex colors for the Three.js 3D Bed Mesh visualizer.
 */
export function buildBedMeshThreeGeometry(
  mesh: BedMeshData,
  zExaggeration = 40,
): BedMeshGeometryBundle {
  const rows = Math.max(2, mesh.probed_matrix.length);
  const cols = Math.max(2, mesh.probed_matrix[0]?.length ?? 2);
  const widthMm = Math.max(20, mesh.mesh_max[0] - mesh.mesh_min[0]);
  const depthMm = Math.max(20, mesh.mesh_max[1] - mesh.mesh_min[1]);

  let minZ = Infinity;
  let maxZ = -Infinity;
  let sumZ = 0;
  let count = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const z = Number(mesh.probed_matrix[r]?.[c] ?? 0);
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      sumZ += z;
      count++;
    }
  }
  if (!Number.isFinite(minZ)) minZ = 0;
  if (!Number.isFinite(maxZ)) maxZ = 0;
  const rangeZ = Math.max(0, maxZ - minZ);
  const meanZ = count > 0 ? sumZ / count : 0;
  const colorSpan = Math.max(0.05, rangeZ);

  const positions = new Float32Array(rows * cols * 3);
  const colors = new Float32Array(rows * cols * 3);
  const indices = new Uint32Array((rows - 1) * (cols - 1) * 6);

  for (let r = 0; r < rows; r++) {
    const zCoord = -depthMm * 0.5 + (r / (rows - 1)) * depthMm;
    for (let c = 0; c < cols; c++) {
      const xCoord = -widthMm * 0.5 + (c / (cols - 1)) * widthMm;
      const zVal = Number(mesh.probed_matrix[r]?.[c] ?? 0);
      const yHeight = (zVal - meanZ) * zExaggeration;
      const vIdx = r * cols + c;
      positions[vIdx * 3] = xCoord;
      positions[vIdx * 3 + 1] = yHeight;
      positions[vIdx * 3 + 2] = zCoord;

      const norm = (zVal - minZ) / colorSpan;
      const [cr, cg, cb] = colormapRgb(norm);
      colors[vIdx * 3] = cr;
      colors[vIdx * 3 + 1] = cg;
      colors[vIdx * 3 + 2] = cb;
    }
  }

  let k = 0;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = (r + 1) * cols + c;
      const e = d + 1;
      indices[k++] = a;
      indices[k++] = d;
      indices[k++] = b;
      indices[k++] = b;
      indices[k++] = d;
      indices[k++] = e;
    }
  }

  return {
    positions,
    indices,
    colors,
    min_z: minZ,
    max_z: maxZ,
    range_z: rangeZ,
    mean_z: meanZ,
    width_mm: widthMm,
    depth_mm: depthMm,
    rows,
    cols,
  };
}

/**
 * Renders an interactive-looking 2D color-coded Bed Mesh probe matrix SVG.
 */
export function renderBedMesh2DSvg(
  mesh: BedMeshData | null,
  theme: UiStyleMode = "atelier",
): string {
  const isAtelier = theme === "atelier";
  const labelColor = isAtelier ? "#374151" : "#cbd5e1";
  const muted = isAtelier ? "#5a6577" : "#818fa3";
  const border = isAtelier ? "#dde2ea" : "#252e3c";

  if (!mesh || mesh.probed_matrix.length === 0) {
    return `<svg viewBox="0 0 420 280" width="100%" height="100%"><text x="210" y="140" text-anchor="middle" fill="${muted}" font-size="12">No bed mesh loaded. Run BED_MESH_CALIBRATE or load a profile.</text></svg>`;
  }

  const rows = mesh.probed_matrix.length;
  const cols = mesh.probed_matrix[0]?.length ?? 1;
  const bundle = buildBedMeshThreeGeometry(mesh, 1);
  const w = 440;
  const h = 320;
  const pad = 28;
  const cw = (w - pad * 2) / cols;
  const ch = (h - pad * 2 - 20) / rows;
  const colorSpan = Math.max(0.05, bundle.range_z);

  let cells = "";
  for (let r = 0; r < rows; r++) {
    // Klipper row 0 is front (Y min), so draw from bottom up for natural top-down bed orientation
    const drawRow = rows - 1 - r;
    for (let c = 0; c < cols; c++) {
      const zVal = Number(mesh.probed_matrix[r]?.[c] ?? 0);
      const norm = (zVal - bundle.min_z) / colorSpan;
      const fill = rgbCss(colormapRgb(norm));
      const x = pad + c * cw;
      const y = pad + drawRow * ch;
      cells += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${cw.toFixed(1)}" height="${ch.toFixed(1)}" fill="${fill}" fill-opacity="0.82" stroke="${border}" stroke-width="1"/>`;
      if (cols <= 9 && rows <= 9) {
        cells += `<text x="${(x + cw / 2).toFixed(1)}" y="${(y + ch / 2 + 3.5).toFixed(1)}" text-anchor="middle" fill="#0f172a" font-family="var(--font-mono)" font-size="9.5" font-weight="600">${zVal >= 0 ? "+" : ""}${zVal.toFixed(2)}</text>`;
      }
    }
  }

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="100%" role="img" aria-label="2D Bed Mesh Heightmap">
    ${cells}
    <text x="${pad}" y="${h - 8}" fill="${labelColor}" font-family="var(--font-mono)" font-size="10">Profile: ${escapeXml(mesh.profile_name)} · Min ${bundle.min_z.toFixed(3)} mm · Max ${bundle.max_z.toFixed(3)} mm · Range ${bundle.range_z.toFixed(3)} mm</text>
  </svg>`;
}

/**
 * Renders the Exclude Object 2D build-plate footprint SVG with clickable polygons.
 */
export function renderExcludeObjectSvg(
  excludeState: ExcludeObjectState,
  toolheadXY: [number, number],
  bedX: number,
  bedY: number,
  theme: UiStyleMode = "atelier",
): string {
  const isAtelier = theme === "atelier";
  const w = 440;
  const h = 340;
  const pad = 26;
  const plateSize = Math.min(w - pad * 2, h - pad * 2 - 14);
  const ox = (w - plateSize) / 2;
  const oy = pad;
  const maxX = Math.max(50, bedX);
  const maxY = Math.max(50, bedY);

  const plateBg = isAtelier ? "#f8fafc" : "#11161f";
  const gridColor = isAtelier ? "#dde2ea" : "#252e3c";
  const textColor = isAtelier ? "#374151" : "#cbd5e1";
  const accent = isAtelier ? "#0284c7" : "#38bdf8";
  const activeColor = isAtelier ? "#059669" : "#34d399";
  const errColor = isAtelier ? "#dc2626" : "#f87171";

  const px = (x: number) => ox + (Math.max(0, Math.min(maxX, x)) / maxX) * plateSize;
  const py = (y: number) => oy + plateSize - (Math.max(0, Math.min(maxY, y)) / maxY) * plateSize;

  let grid = "";
  for (let i = 0; i <= 6; i++) {
    const gx = ox + (i / 6) * plateSize;
    const gy = oy + (i / 6) * plateSize;
    grid += `<line x1="${gx.toFixed(1)}" y1="${oy}" x2="${gx.toFixed(1)}" y2="${oy + plateSize}" stroke="${gridColor}" stroke-width="1"/>`;
    grid += `<line x1="${ox}" y1="${gy.toFixed(1)}" x2="${ox + plateSize}" y2="${gy.toFixed(1)}" stroke="${gridColor}" stroke-width="1"/>`;
  }

  let polys = "";
  for (const obj of excludeState.objects) {
    const isExcluded = excludeState.excluded_objects.includes(obj.name);
    const isCurrent = excludeState.current_object === obj.name && !isExcluded;
    const stroke = isExcluded ? errColor : isCurrent ? activeColor : accent;
    const fill = isExcluded ? errColor : isCurrent ? activeColor : accent;
    const fillOp = isExcluded ? "0.14" : isCurrent ? "0.32" : "0.18";
    const pts = obj.polygon.map(([x, y]) => `${px(x).toFixed(1)},${py(y).toFixed(1)}`).join(" ");
    const cx = px(obj.center[0]).toFixed(1);
    const cy = py(obj.center[1]).toFixed(1);
    polys += `<g class="exclude-obj-poly" data-object-name="${escapeXml(obj.name)}" style="cursor:pointer">
      <polygon points="${pts}" fill="${fill}" fill-opacity="${fillOp}" stroke="${stroke}" stroke-width="${isCurrent ? 2 : 1.4}" ${isExcluded ? 'stroke-dasharray="4 3"' : ""}/>
      <text x="${cx}" y="${cy}" text-anchor="middle" fill="${textColor}" font-family="var(--font-mono)" font-size="9.5">${escapeXml(obj.name)}</text>
    </g>`;
  }

  const tx = px(toolheadXY[0]).toFixed(1);
  const ty = py(toolheadXY[1]).toFixed(1);

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="100%" role="img" aria-label="Exclude Object Build Plate Map">
    <rect x="${ox}" y="${oy}" width="${plateSize}" height="${plateSize}" rx="4" fill="${plateBg}" stroke="${gridColor}" stroke-width="1.5"/>
    ${grid}
    ${polys}
    <circle cx="${tx}" cy="${ty}" r="5" fill="none" stroke="${errColor}" stroke-width="1.8"/>
    <circle cx="${tx}" cy="${ty}" r="1.8" fill="${errColor}"/>
    <text x="${pad}" y="${h - 8}" fill="${textColor}" font-family="var(--font-mono)" font-size="9.5">${maxX.toFixed(0)}×${maxY.toFixed(0)} mm · ${excludeState.objects.length} obj · ${excludeState.excluded_objects.length} excl · Active: ${escapeXml(excludeState.current_object || "none")}</text>
  </svg>`;
}

/**
 * Generates an animated technical CoreXY webcam placeholder schematic for Demo Mode.
 */
export function renderDemoWebcamSvg(
  telemetry: PrinterTelemetry,
  theme: UiStyleMode = "atelier",
): string {
  const isAtelier = theme === "atelier";
  const bg = isAtelier ? "#e6ebf2" : "#0b0f15";
  const frame = isAtelier ? "#94a3b8" : "#334155";
  const bedCol = isAtelier ? "#cbd5e1" : "#1e293b";
  const accent = isAtelier ? "#0284c7" : "#38bdf8";
  const hot = isAtelier ? "#dc2626" : "#f87171";
  const txt = isAtelier ? "#334155" : "#cbd5e1";

  const xPct = Math.max(0, Math.min(1, telemetry.toolhead.position[0] / Math.max(1, telemetry.limits.bed_x_mm)));
  const headX = 72 + xPct * 176;
  const progressH = Math.max(4, Math.round(telemetry.print_job.progress * 38));

  return `<svg viewBox="0 0 320 180" width="100%" height="100%" role="img" aria-label="Simulated Printer Camera">
    <rect width="320" height="180" fill="${bg}"/>
    <rect x="34" y="16" width="252" height="148" rx="4" fill="none" stroke="${frame}" stroke-width="2"/>
    <polygon points="56,144 264,144 246,120 74,120" fill="${bedCol}" stroke="${frame}" stroke-width="1.2"/>
    <path d="M92,134 L228,134 L218,${134 - progressH} L106,${134 - progressH + 4} Z" fill="${accent}" fill-opacity="0.72" stroke="${accent}" stroke-width="1.2"/>
    <line x1="36" y1="48" x2="284" y2="48" stroke="${frame}" stroke-width="3"/>
    <rect x="${(headX - 12).toFixed(1)}" y="38" width="24" height="22" rx="3" fill="${frame}"/>
    <polygon points="${(headX - 4).toFixed(1)},60 ${(headX + 4).toFixed(1)},60 ${headX.toFixed(1)},70" fill="${hot}"/>
    <text x="44" y="30" fill="${txt}" font-family="var(--font-mono)" font-size="9.5">DEMO CAM · K1 MAX COREXY · ${telemetry.extruder.actual.toFixed(0)}°C</text>
    <text x="44" y="158" fill="${txt}" font-family="var(--font-mono)" font-size="9">X ${telemetry.toolhead.position[0].toFixed(1)}  Y ${telemetry.toolhead.position[1].toFixed(1)}  Z ${telemetry.toolhead.position[2].toFixed(2)}</text>
  </svg>`;
}
