// Parametric 3D Vector Glyph & Manifold-3D CSG Surface Engraving Engine for Gearbox Studio.
// Stamps crisp, watertight recessed ("engrave") or raised ("emboss") identification markings
// (teeth count, gear ratio, full Z1+Z2 stage specs, module/center/helix, and custom tags)
// onto perforated, spoked, and solid gear webs without intersecting holes, spokes, bosses, or teeth.

import type { CrossSection, Manifold, ManifoldToplevel, Mesh as ManifoldMesh, Vec2 } from "manifold-3d";
import { getManifoldKernel } from "./nosecone.ts";

export type GearEngraveMode = "off" | "engrave" | "emboss";
export type GearEngraveFace = "top" | "bottom" | "both";
export type GearEngraveLabelStyle =
  | "full_train_ratio"
  | "z_sum_ratio"
  | "teeth_ratio"
  | "spec_module"
  | "teeth_module"
  | "teeth_t"
  | "number"
  | "custom";
export type GearEngraveLayout = "auto_bridges" | "opposite_pair" | "curved_arc";
export type GearEngraveStrokeWeight = "normal" | "bold";

export interface GearEngraveTrainContext {
  gearIndex: 1 | 2 | 3;
  stageMode: "compound_2stage" | "direct_1stage";
  z1: number;
  z2p: number;
  z2w: number;
  z3: number;
  totalRatio: number;
  stage1Ratio: number;
  stage2Ratio: number;
  moduleMm: number;
  helixAngleDeg: number;
  helixHand: 1 | -1;
  centerDist12Mm: number;
  centerDist23Mm: number;
  customText?: string;
}

export interface GearEngraveSpec {
  mode: GearEngraveMode;
  face: GearEngraveFace;
  depthMm: number;
  fontSizeMm: number;
  text: string;
  slotTexts?: string[];
  layout?: GearEngraveLayout;
  strokeWeight?: GearEngraveStrokeWeight;
  isSmallPinion?: boolean;
  zBotMm: number;
  zTopMm: number;
  innerRadiusMm: number;
  bottomInnerRadiusMm?: number;
  outerRadiusMm: number;
  spokes: number;
  cutoutStyle: "circular_holes" | "spokes";
  spokeWidthPct: number;
  holeDiameterMm?: number;
  holeBcdRadiusMm?: number;
  rimInnerRadiusMm?: number;
}

interface GlyphDef {
  width: number;
  strokes: Array<Array<[number, number]>>;
}

// Geometric engineering sans-serif stroke font in normalized [0..width] x [0..1] coordinates.
const GLYPH_DEFS: Record<string, GlyphDef> = {
  "0": {
    width: 0.72,
    strokes: [
      [
        [0.36, 1.0],
        [0.14, 0.94],
        [0.04, 0.74],
        [0.04, 0.26],
        [0.14, 0.06],
        [0.36, 0.0],
        [0.58, 0.06],
        [0.68, 0.26],
        [0.68, 0.74],
        [0.58, 0.94],
        [0.36, 1.0],
      ],
    ],
  },
  "1": {
    width: 0.48,
    strokes: [
      [
        [0.08, 0.78],
        [0.28, 1.0],
        [0.28, 0.0],
      ],
      [
        [0.06, 0.0],
        [0.44, 0.0],
      ],
    ],
  },
  "2": {
    width: 0.72,
    strokes: [
      [
        [0.06, 0.76],
        [0.15, 0.94],
        [0.36, 1.0],
        [0.57, 0.94],
        [0.66, 0.76],
        [0.64, 0.58],
        [0.46, 0.40],
        [0.04, 0.0],
        [0.68, 0.0],
      ],
    ],
  },
  "3": {
    width: 0.72,
    strokes: [
      [
        [0.08, 0.84],
        [0.22, 0.97],
        [0.42, 1.0],
        [0.60, 0.92],
        [0.66, 0.75],
        [0.58, 0.58],
        [0.34, 0.52],
      ],
      [
        [0.34, 0.52],
        [0.60, 0.44],
        [0.68, 0.26],
        [0.60, 0.08],
        [0.38, 0.0],
        [0.16, 0.04],
        [0.06, 0.16],
      ],
    ],
  },
  "4": {
    width: 0.74,
    strokes: [
      [
        [0.52, 0.0],
        [0.52, 1.0],
        [0.04, 0.30],
        [0.70, 0.30],
      ],
    ],
  },
  "5": {
    width: 0.72,
    strokes: [
      [
        [0.64, 1.0],
        [0.12, 1.0],
        [0.08, 0.54],
        [0.24, 0.62],
        [0.46, 0.62],
        [0.64, 0.50],
        [0.68, 0.28],
        [0.60, 0.08],
        [0.38, 0.0],
        [0.16, 0.04],
        [0.06, 0.16],
      ],
    ],
  },
  "6": {
    width: 0.72,
    strokes: [
      [
        [0.60, 0.90],
        [0.44, 1.0],
        [0.24, 0.96],
        [0.10, 0.78],
        [0.04, 0.44],
        [0.06, 0.18],
        [0.18, 0.04],
        [0.38, 0.0],
        [0.58, 0.08],
        [0.68, 0.26],
        [0.62, 0.46],
        [0.42, 0.56],
        [0.20, 0.52],
        [0.05, 0.36],
      ],
    ],
  },
  "7": {
    width: 0.70,
    strokes: [
      [
        [0.04, 1.0],
        [0.66, 1.0],
        [0.24, 0.0],
      ],
    ],
  },
  "8": {
    width: 0.72,
    strokes: [
      [
        [0.36, 0.52],
        [0.16, 0.58],
        [0.08, 0.76],
        [0.16, 0.94],
        [0.36, 1.0],
        [0.56, 0.94],
        [0.64, 0.76],
        [0.56, 0.58],
        [0.36, 0.52],
        [0.12, 0.44],
        [0.04, 0.24],
        [0.12, 0.06],
        [0.36, 0.0],
        [0.60, 0.06],
        [0.68, 0.24],
        [0.60, 0.44],
        [0.36, 0.52],
      ],
    ],
  },
  "9": {
    width: 0.72,
    strokes: [
      [
        [0.12, 0.10],
        [0.28, 0.0],
        [0.48, 0.04],
        [0.62, 0.22],
        [0.68, 0.56],
        [0.66, 0.82],
        [0.54, 0.96],
        [0.34, 1.0],
        [0.14, 0.92],
        [0.04, 0.74],
        [0.10, 0.54],
        [0.30, 0.44],
        [0.52, 0.48],
        [0.67, 0.64],
      ],
    ],
  },
  A: {
    width: 0.76,
    strokes: [
      [
        [0.04, 0.0],
        [0.38, 1.0],
        [0.72, 0.0],
      ],
      [
        [0.16, 0.34],
        [0.60, 0.34],
      ],
    ],
  },
  B: {
    width: 0.74,
    strokes: [
      [
        [0.08, 0.0],
        [0.08, 1.0],
        [0.46, 1.0],
        [0.62, 0.92],
        [0.66, 0.76],
        [0.60, 0.60],
        [0.44, 0.53],
        [0.08, 0.53],
      ],
      [
        [0.44, 0.53],
        [0.64, 0.44],
        [0.70, 0.26],
        [0.62, 0.08],
        [0.44, 0.0],
        [0.08, 0.0],
      ],
    ],
  },
  C: {
    width: 0.74,
    strokes: [
      [
        [0.68, 0.80],
        [0.56, 0.95],
        [0.38, 1.0],
        [0.18, 0.92],
        [0.06, 0.70],
        [0.06, 0.30],
        [0.18, 0.08],
        [0.38, 0.0],
        [0.56, 0.05],
        [0.68, 0.20],
      ],
    ],
  },
  D: {
    width: 0.74,
    strokes: [
      [
        [0.08, 0.0],
        [0.08, 1.0],
        [0.40, 1.0],
        [0.60, 0.88],
        [0.68, 0.64],
        [0.68, 0.36],
        [0.60, 0.12],
        [0.40, 0.0],
        [0.08, 0.0],
      ],
    ],
  },
  E: {
    width: 0.68,
    strokes: [
      [
        [0.62, 1.0],
        [0.08, 1.0],
        [0.08, 0.0],
        [0.64, 0.0],
      ],
      [
        [0.08, 0.52],
        [0.52, 0.52],
      ],
    ],
  },
  F: {
    width: 0.66,
    strokes: [
      [
        [0.62, 1.0],
        [0.08, 1.0],
        [0.08, 0.0],
      ],
      [
        [0.08, 0.52],
        [0.50, 0.52],
      ],
    ],
  },
  G: {
    width: 0.76,
    strokes: [
      [
        [0.68, 0.82],
        [0.56, 0.96],
        [0.38, 1.0],
        [0.18, 0.92],
        [0.06, 0.70],
        [0.06, 0.30],
        [0.18, 0.08],
        [0.38, 0.0],
        [0.58, 0.06],
        [0.69, 0.24],
        [0.69, 0.46],
        [0.42, 0.46],
      ],
    ],
  },
  H: {
    width: 0.74,
    strokes: [
      [
        [0.08, 0.0],
        [0.08, 1.0],
      ],
      [
        [0.66, 0.0],
        [0.66, 1.0],
      ],
      [
        [0.08, 0.52],
        [0.66, 0.52],
      ],
    ],
  },
  I: {
    width: 0.44,
    strokes: [
      [
        [0.08, 1.0],
        [0.36, 1.0],
      ],
      [
        [0.22, 1.0],
        [0.22, 0.0],
      ],
      [
        [0.08, 0.0],
        [0.36, 0.0],
      ],
    ],
  },
  J: {
    width: 0.66,
    strokes: [
      [
        [0.58, 1.0],
        [0.58, 0.28],
        [0.48, 0.08],
        [0.30, 0.0],
        [0.14, 0.06],
        [0.06, 0.22],
      ],
    ],
  },
  K: {
    width: 0.74,
    strokes: [
      [
        [0.08, 0.0],
        [0.08, 1.0],
      ],
      [
        [0.66, 1.0],
        [0.08, 0.44],
      ],
      [
        [0.24, 0.60],
        [0.68, 0.0],
      ],
    ],
  },
  L: {
    width: 0.64,
    strokes: [
      [
        [0.08, 1.0],
        [0.08, 0.0],
        [0.60, 0.0],
      ],
    ],
  },
  M: {
    width: 0.88,
    strokes: [
      [
        [0.05, 0.0],
        [0.05, 1.0],
        [0.44, 0.28],
        [0.83, 1.0],
        [0.83, 0.0],
      ],
    ],
  },
  N: {
    width: 0.76,
    strokes: [
      [
        [0.08, 0.0],
        [0.08, 1.0],
        [0.68, 0.0],
        [0.68, 1.0],
      ],
    ],
  },
  O: {
    width: 0.78,
    strokes: [
      [
        [0.39, 1.0],
        [0.16, 0.92],
        [0.05, 0.70],
        [0.05, 0.30],
        [0.16, 0.08],
        [0.39, 0.0],
        [0.62, 0.08],
        [0.73, 0.30],
        [0.73, 0.70],
        [0.62, 0.92],
        [0.39, 1.0],
      ],
    ],
  },
  P: {
    width: 0.72,
    strokes: [
      [
        [0.08, 0.0],
        [0.08, 1.0],
        [0.46, 1.0],
        [0.64, 0.90],
        [0.68, 0.72],
        [0.62, 0.54],
        [0.44, 0.46],
        [0.08, 0.46],
      ],
    ],
  },
  Q: {
    width: 0.78,
    strokes: [
      [
        [0.39, 1.0],
        [0.16, 0.92],
        [0.05, 0.70],
        [0.05, 0.30],
        [0.16, 0.08],
        [0.39, 0.0],
        [0.62, 0.08],
        [0.73, 0.30],
        [0.73, 0.70],
        [0.62, 0.92],
        [0.39, 1.0],
      ],
      [
        [0.48, 0.24],
        [0.74, -0.04],
      ],
    ],
  },
  R: {
    width: 0.74,
    strokes: [
      [
        [0.08, 0.0],
        [0.08, 1.0],
        [0.46, 1.0],
        [0.64, 0.90],
        [0.68, 0.72],
        [0.62, 0.56],
        [0.44, 0.48],
        [0.08, 0.48],
      ],
      [
        [0.40, 0.48],
        [0.68, 0.0],
      ],
    ],
  },
  S: {
    width: 0.72,
    strokes: [
      [
        [0.64, 0.84],
        [0.52, 0.96],
        [0.34, 1.0],
        [0.14, 0.92],
        [0.06, 0.76],
        [0.14, 0.60],
        [0.56, 0.44],
        [0.66, 0.26],
        [0.58, 0.08],
        [0.36, 0.0],
        [0.14, 0.06],
        [0.04, 0.20],
      ],
    ],
  },
  T: {
    width: 0.74,
    strokes: [
      [
        [0.04, 1.0],
        [0.70, 1.0],
      ],
      [
        [0.37, 1.0],
        [0.37, 0.0],
      ],
    ],
  },
  U: {
    width: 0.74,
    strokes: [
      [
        [0.08, 1.0],
        [0.08, 0.30],
        [0.18, 0.08],
        [0.37, 0.0],
        [0.56, 0.08],
        [0.66, 0.30],
        [0.66, 1.0],
      ],
    ],
  },
  V: {
    width: 0.76,
    strokes: [
      [
        [0.04, 1.0],
        [0.38, 0.0],
        [0.72, 1.0],
      ],
    ],
  },
  W: {
    width: 0.94,
    strokes: [
      [
        [0.04, 1.0],
        [0.24, 0.0],
        [0.47, 0.70],
        [0.70, 0.0],
        [0.90, 1.0],
      ],
    ],
  },
  X: {
    width: 0.74,
    strokes: [
      [
        [0.06, 1.0],
        [0.68, 0.0],
      ],
      [
        [0.06, 0.0],
        [0.68, 1.0],
      ],
    ],
  },
  Y: {
    width: 0.74,
    strokes: [
      [
        [0.04, 1.0],
        [0.37, 0.46],
        [0.70, 1.0],
      ],
      [
        [0.37, 0.46],
        [0.37, 0.0],
      ],
    ],
  },
  Z: {
    width: 0.72,
    strokes: [
      [
        [0.06, 1.0],
        [0.66, 1.0],
        [0.06, 0.0],
        [0.66, 0.0],
      ],
    ],
  },
  ":": {
    width: 0.32,
    strokes: [
      [
        [0.16, 0.66],
        [0.16, 0.73],
      ],
      [
        [0.16, 0.16],
        [0.16, 0.23],
      ],
    ],
  },
  "+": {
    width: 0.68,
    strokes: [
      [
        [0.08, 0.50],
        [0.60, 0.50],
      ],
      [
        [0.34, 0.22],
        [0.34, 0.78],
      ],
    ],
  },
  "=": {
    width: 0.68,
    strokes: [
      [
        [0.08, 0.64],
        [0.60, 0.64],
      ],
      [
        [0.08, 0.36],
        [0.60, 0.36],
      ],
    ],
  },
  "/": {
    width: 0.52,
    strokes: [
      [
        [0.06, 0.0],
        [0.46, 1.0],
      ],
    ],
  },
  ".": {
    width: 0.30,
    strokes: [
      [
        [0.15, 0.03],
        [0.15, 0.08],
      ],
    ],
  },
  "-": {
    width: 0.52,
    strokes: [
      [
        [0.08, 0.50],
        [0.44, 0.50],
      ],
    ],
  },
  "(": {
    width: 0.42,
    strokes: [
      [
        [0.34, 1.0],
        [0.16, 0.78],
        [0.10, 0.50],
        [0.16, 0.22],
        [0.34, 0.0],
      ],
    ],
  },
  ")": {
    width: 0.42,
    strokes: [
      [
        [0.08, 1.0],
        [0.26, 0.78],
        [0.32, 0.50],
        [0.26, 0.22],
        [0.08, 0.0],
      ],
    ],
  },
  _: {
    width: 0.64,
    strokes: [
      [
        [0.04, 0.0],
        [0.60, 0.0],
      ],
    ],
  },
  " ": {
    width: 0.36,
    strokes: [],
  },
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Sanitizes free-form text into uppercase engraving glyphs supported by `GLYPH_DEFS`,
 * mapping `×`/`*` -> `X` and `°` -> `D`, collapsing whitespace, and capping length at 18 chars.
 */
export function sanitizeGearEngraveText(raw: string): string {
  const normalized = (raw || "")
    .toUpperCase()
    .replace(/[×*]/g, "X")
    .replace(/°/g, "D")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return "";
  let out = "";
  for (const ch of normalized) {
    if (ch in GLYPH_DEFS) {
      out += ch;
    }
    if (out.length >= 18) break;
  }
  return out.trim();
}

/**
 * Formats an overall gear ratio compactly for surface stamping (`25.00` -> `25:1`,
 * `11.20` -> `11.2:1`, `15.885` -> `15.89:1`).
 */
export function formatCompactGearRatio(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return "1:1";
  const rounded2 = Math.round(ratio * 100) / 100;
  const str = Number(rounded2.toFixed(2)).toString();
  return `${str}:1`;
}

/**
 * Formats a single gear surface engraving string according to `style`.
 */
export function formatGearEngraveLabel(
  style: GearEngraveLabelStyle,
  teeth: number,
  moduleMm: number,
  secondTeeth?: number,
): string {
  const z1 = Math.max(1, Math.round(teeth));
  const z2 = secondTeeth !== undefined ? Math.max(1, Math.round(secondTeeth)) : undefined;
  const mStr = Number(moduleMm.toFixed(2)).toString();

  if (style === "number") {
    return z2 !== undefined ? `${z1}/${z2}` : `${z1}`;
  }
  if (style === "teeth_module") {
    return z2 !== undefined ? `${z1}/${z2} M${mStr}` : `${z1}T M${mStr}`;
  }
  if (style === "z_sum_ratio" && z2 !== undefined) {
    return `${z1}+${z2}=${z1 + z2}`;
  }
  if ((style === "full_train_ratio" || style === "teeth_ratio" || style === "spec_module") && z2 !== undefined) {
    return `${z1}/${z2}T`;
  }
  return z2 !== undefined ? `${z1}/${z2}T` : `${z1}T`;
}

/**
 * Resolves the array of ordered bridge / arc strings stamped onto a gear face.
 * Slot 0 is always the gear's own teeth badge; slots 1..3 hold ratio, Z1+Z2 stages,
 * module/center/helix, or custom text depending on `style`.
 */
export function buildGearEngraveSlotTexts(
  style: GearEngraveLabelStyle,
  ctx: GearEngraveTrainContext,
): string[] {
  const z1 = Math.max(1, Math.round(ctx.z1));
  const z2p = Math.max(1, Math.round(ctx.z2p));
  const z2w = Math.max(1, Math.round(ctx.z2w));
  const z3 = Math.max(1, Math.round(ctx.z3));
  const mStr = Number(ctx.moduleMm.toFixed(2)).toString();
  const a12Str = Number(ctx.centerDist12Mm.toFixed(1)).toString();
  const ratioStr = formatCompactGearRatio(ctx.totalRatio);
  const handStr = ctx.helixAngleDeg > 0.1 ? `${ctx.helixHand === 1 ? "RH" : "LH"} ${Math.round(ctx.helixAngleDeg)}D` : "SPUR";
  const custom = sanitizeGearEngraveText(ctx.customText ?? "");

  const ownTeeth =
    ctx.gearIndex === 1
      ? `${z1}T`
      : ctx.gearIndex === 2
        ? `${z2w}/${z2p}T`
        : `${z3}T`;

  const pair1 = ctx.stageMode === "direct_1stage" ? `${z1}+${z3}` : `${z1}+${z2p}`;
  const sum1 = ctx.stageMode === "direct_1stage" ? `${z1}+${z3}=${z1 + z3}` : `${z1}+${z2p}=${z1 + z2p}`;
  const pair2 = ctx.stageMode === "direct_1stage" ? `M${mStr}` : `${z2w}+${z3}`;
  const sum2 = ctx.stageMode === "direct_1stage" ? `A${a12Str}` : `${z2w}+${z3}=${z2w + z3}`;

  let slots: string[];

  if (style === "full_train_ratio") {
    slots =
      ctx.gearIndex === 3
        ? [ownTeeth, ratioStr]
        : [ownTeeth, ratioStr, pair1, pair2];
  } else if (style === "z_sum_ratio") {
    slots =
      ctx.gearIndex === 3
        ? [ownTeeth, ratioStr]
        : [ownTeeth, ratioStr, sum1, sum2];
  } else if (style === "teeth_ratio") {
    slots = [ownTeeth, ratioStr];
  } else if (style === "spec_module") {
    slots =
      ctx.gearIndex === 3
        ? [ownTeeth, `M${mStr}`]
        : [ownTeeth, ratioStr, `M${mStr} A${a12Str}`, handStr];
  } else if (style === "custom") {
    const tag = custom || "BLADELAB";
    slots =
      ctx.gearIndex === 3
        ? [ownTeeth]
        : [ownTeeth, tag, ratioStr, pair1];
  } else {
    const teethArg = ctx.gearIndex === 1 ? z1 : ctx.gearIndex === 2 ? z2w : z3;
    const secondArg = ctx.gearIndex === 2 ? z2p : undefined;
    const labelStyle: GearEngraveLabelStyle =
      style === "teeth_module" && ctx.gearIndex === 3 ? "teeth_t" : style;
    slots = [formatGearEngraveLabel(labelStyle, teethArg, ctx.moduleMm, secondArg)];
  }

  if (style !== "custom" && custom && ctx.gearIndex !== 3) {
    if (slots.length >= 4) {
      slots[3] = custom;
    } else {
      slots.push(custom);
    }
  }

  return slots.map((s) => sanitizeGearEngraveText(s)).filter((s) => s.length > 0);
}

function measureUnitTextWidth(text: string): number {
  const chars = text.toUpperCase().split("");
  if (chars.length === 0) return 0;
  const tracking = 0.20;
  let total = 0;
  for (let i = 0; i < chars.length; i++) {
    const def = GLYPH_DEFS[chars[i]!] ?? GLYPH_DEFS[" "]!;
    total += def.width;
    if (i < chars.length - 1) total += tracking;
  }
  return total;
}

function buildTextStrokesNormalized(text: string): {
  unitWidth: number;
  polylines: Array<Array<[number, number]>>;
} {
  const chars = text.toUpperCase().split("");
  const unitWidth = measureUnitTextWidth(text);
  const tracking = 0.20;
  const polylines: Array<Array<[number, number]>> = [];
  let cursorX = -0.5 * unitWidth;

  for (let i = 0; i < chars.length; i++) {
    const def = GLYPH_DEFS[chars[i]!] ?? GLYPH_DEFS[" "]!;
    for (const stroke of def.strokes) {
      polylines.push(stroke.map(([lx, ly]) => [cursorX + lx, ly - 0.5]));
    }
    cursorX += def.width + tracking;
  }

  return { unitWidth, polylines };
}

function buildSegmentCapsule2D(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  halfW: number,
  capSegs = 4,
): Vec2[] {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  const pts: Vec2[] = [];

  if (len < 1e-6) {
    const steps = capSegs * 2;
    for (let k = 0; k < steps; k++) {
      const a = (2 * Math.PI * k) / steps;
      pts.push([x0 + halfW * Math.cos(a), y0 + halfW * Math.sin(a)]);
    }
    return pts;
  }

  const baseAngle = Math.atan2(dy, dx);
  for (let k = 0; k <= capSegs; k++) {
    const a = baseAngle - 0.5 * Math.PI + (Math.PI * k) / capSegs;
    pts.push([x1 + halfW * Math.cos(a), y1 + halfW * Math.sin(a)]);
  }
  for (let k = 0; k <= capSegs; k++) {
    const a = baseAngle + 0.5 * Math.PI + (Math.PI * k) / capSegs;
    pts.push([x0 + halfW * Math.cos(a), y0 + halfW * Math.sin(a)]);
  }

  return pts;
}

function buildPlanarTextCrossSection(
  mk: ManifoldToplevel,
  text: string,
  fontSizeMm: number,
  strokeWidthMm: number,
  mirrorX: boolean,
  track: Array<{ delete: () => void }>,
): CrossSection | null {
  const { polylines } = buildTextStrokesNormalized(text);
  const halfW = 0.5 * strokeWidthMm;
  const capsules: CrossSection[] = [];

  for (const poly of polylines) {
    for (let i = 0; i < poly.length - 1; i++) {
      const p0 = poly[i]!;
      const p1 = poly[i + 1]!;
      const x0 = (mirrorX ? -p0[0] : p0[0]) * fontSizeMm;
      const y0 = p0[1] * fontSizeMm;
      const x1 = (mirrorX ? -p1[0] : p1[0]) * fontSizeMm;
      const y1 = p1[1] * fontSizeMm;
      const cap = buildSegmentCapsule2D(x0, y0, x1, y1, halfW, 4);
      const cs = new mk.CrossSection([cap], "Positive");
      track.push(cs);
      if (!cs.isEmpty()) capsules.push(cs);
    }
  }

  if (capsules.length === 0) return null;
  const merged = capsules.length === 1 ? capsules[0]! : mk.CrossSection.union(capsules);
  track.push(merged);
  return merged.isEmpty() ? null : merged;
}

function buildCurvedArcTextCrossSection(
  mk: ManifoldToplevel,
  text: string,
  fontSizeMm: number,
  strokeWidthMm: number,
  arcRadiusMm: number,
  thetaCenterRad: number,
  mirrorX: boolean,
  track: Array<{ delete: () => void }>,
): CrossSection | null {
  const { polylines } = buildTextStrokesNormalized(text);
  const halfW = 0.5 * strokeWidthMm;
  const capsules: CrossSection[] = [];
  const maxSegLen = Math.max(0.25, 0.14 * fontSizeMm);

  const mapPoint = (ux: number, uy: number): [number, number] => {
    const gx = (mirrorX ? -ux : ux) * fontSizeMm;
    const gy = uy * fontSizeMm;
    const rPt = arcRadiusMm + gy;
    const angPt = thetaCenterRad - gx / Math.max(1.0, arcRadiusMm);
    return [rPt * Math.cos(angPt), rPt * Math.sin(angPt)];
  };

  for (const poly of polylines) {
    for (let i = 0; i < poly.length - 1; i++) {
      const p0 = poly[i]!;
      const p1 = poly[i + 1]!;
      const segLen = Math.hypot((p1[0] - p0[0]) * fontSizeMm, (p1[1] - p0[1]) * fontSizeMm);
      const steps = Math.max(1, Math.ceil(segLen / maxSegLen));
      for (let s = 0; s < steps; s++) {
        const t0 = s / steps;
        const t1 = (s + 1) / steps;
        const [x0, y0] = mapPoint(p0[0] + (p1[0] - p0[0]) * t0, p0[1] + (p1[1] - p0[1]) * t0);
        const [x1, y1] = mapPoint(p0[0] + (p1[0] - p0[0]) * t1, p0[1] + (p1[1] - p0[1]) * t1);
        const cap = buildSegmentCapsule2D(x0, y0, x1, y1, halfW, 3);
        const cs = new mk.CrossSection([cap], "Positive");
        track.push(cs);
        if (!cs.isEmpty()) capsules.push(cs);
      }
    }
  }

  if (capsules.length === 0) return null;
  const merged = capsules.length === 1 ? capsules[0]! : mk.CrossSection.union(capsules);
  track.push(merged);
  return merged.isEmpty() ? null : merged;
}

interface PlanarPlacement {
  kind: "planar";
  text: string;
  radiusMm: number;
  thetaRad: number;
  rotDeg: number;
  fontSizeMm: number;
}

interface CurvedPlacement {
  kind: "curved";
  text: string;
  arcRadiusMm: number;
  thetaRad: number;
  fontSizeMm: number;
}

type StampPlacement = PlanarPlacement | CurvedPlacement;

function boxFitsCircularHoleWeb(
  cx: number,
  cy: number,
  rotRad: number,
  halfW: number,
  halfH: number,
  innerR: number,
  outerR: number,
  holeCenters: Array<[number, number]>,
  holeClearR: number,
): boolean {
  const cosR = Math.cos(rotRad);
  const sinR = Math.sin(rotRad);
  const samples: Array<[number, number]> = [
    [-halfW, -halfH],
    [0, -halfH],
    [halfW, -halfH],
    [halfW, 0],
    [halfW, halfH],
    [0, halfH],
    [-halfW, halfH],
    [-halfW, 0],
    [-0.5 * halfW, -halfH],
    [0.5 * halfW, -halfH],
    [-0.5 * halfW, halfH],
    [0.5 * halfW, halfH],
  ];
  for (const [lx, ly] of samples) {
    const wx = cx + lx * cosR - ly * sinR;
    const wy = cy + lx * sinR + ly * cosR;
    const r = Math.hypot(wx, wy);
    if (r < innerR || r > outerR) return false;
    for (const [hx, hy] of holeCenters) {
      if (Math.hypot(wx - hx, wy - hy) < holeClearR) return false;
    }
  }
  return true;
}

function curvedArcFitsCircularHoleWeb(
  arcR: number,
  thetaCenter: number,
  halfW: number,
  halfH: number,
  innerR: number,
  outerR: number,
  holeCenters: Array<[number, number]>,
  holeClearR: number,
): boolean {
  if (arcR - halfH < innerR || arcR + halfH > outerR) return false;
  const maxTheta = halfW / Math.max(1.0, arcR);
  if (maxTheta > 0.42 * Math.PI) return false;
  for (let i = -3; i <= 3; i++) {
    const ang = thetaCenter + (maxTheta * i) / 3;
    for (const dr of [-halfH, 0, halfH]) {
      const rr = arcR + dr;
      const wx = rr * Math.cos(ang);
      const wy = rr * Math.sin(ang);
      for (const [hx, hy] of holeCenters) {
        if (Math.hypot(wx - hx, wy - hy) < holeClearR) return false;
      }
    }
  }
  return true;
}

function buildPreferredBridgeAngles(holeCount: number): number[] {
  if (holeCount === 4) {
    return [0.5 * Math.PI, 1.5 * Math.PI, 0, Math.PI];
  }
  const all = Array.from({ length: holeCount }, (_, i) => (2 * Math.PI * i) / holeCount);
  if (holeCount % 4 === 0) {
    const base = [0.5 * Math.PI, 1.5 * Math.PI, 0, Math.PI];
    const rest = all.filter((a) => base.every((b) => Math.abs(((a - b + Math.PI) % (2 * Math.PI)) - Math.PI) > 1e-3));
    return [...base, ...rest];
  }
  if (holeCount % 2 === 0) {
    const opp = Math.PI;
    const rest = all.filter((a) => Math.abs(a) > 1e-3 && Math.abs(a - opp) > 1e-3);
    return [0, opp, ...rest];
  }
  return all;
}

function solveCircularHoleSingleSlot(
  text: string,
  unitTextWidth: number,
  requestedFontSizeMm: number,
  theta: number,
  innerR: number,
  outerR: number,
  holeCenters: Array<[number, number]>,
  holeClearR: number,
  layout: GearEngraveLayout,
): StampPlacement | null {
  if (layout === "curved_arc") {
    let bestArcFont = 0;
    let bestArcR = 0.5 * (innerR + outerR);
    for (let i = 0; i <= 24; i++) {
      const rTest = innerR + 0.9 + ((outerR - innerR - 1.8) * i) / 24;
      if (rTest <= innerR || rTest >= outerR) continue;
      let lo = 1.4;
      let hi = requestedFontSizeMm;
      if (!curvedArcFitsCircularHoleWeb(rTest, theta, 0.5 * lo * (unitTextWidth + 0.30), 0.65 * lo, innerR, outerR, holeCenters, holeClearR)) {
        continue;
      }
      for (let iter = 0; iter < 12; iter++) {
        const mid = 0.5 * (lo + hi);
        if (curvedArcFitsCircularHoleWeb(rTest, theta, 0.5 * mid * (unitTextWidth + 0.30), 0.65 * mid, innerR, outerR, holeCenters, holeClearR)) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      if (lo > bestArcFont) {
        bestArcFont = lo;
        bestArcR = rTest;
      }
    }
    if (bestArcFont >= 1.5) {
      return {
        kind: "curved",
        text,
        arcRadiusMm: bestArcR,
        thetaRad: theta,
        fontSizeMm: bestArcFont,
      };
    }
  }

  let bestFont = 0;
  let bestR = 0.5 * (innerR + outerR);
  let bestOrient: "tangential" | "radial" = "tangential";
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);

  for (let i = 0; i <= 32; i++) {
    const rTest = innerR + 0.9 + ((outerR - innerR - 1.8) * i) / 32;
    if (rTest <= innerR || rTest >= outerR) continue;
    const cx = rTest * cosT;
    const cy = rTest * sinT;
    for (const orient of ["tangential", "radial"] as const) {
      const rotRad = orient === "tangential" ? theta - 0.5 * Math.PI : theta;
      let lo = 0.5;
      let hi = requestedFontSizeMm;
      if (!boxFitsCircularHoleWeb(cx, cy, rotRad, 0.5 * lo * (unitTextWidth + 0.30), 0.65 * lo, innerR, outerR, holeCenters, holeClearR)) {
        continue;
      }
      for (let iter = 0; iter < 14; iter++) {
        const mid = 0.5 * (lo + hi);
        const halfW = 0.5 * mid * (unitTextWidth + 0.30);
        const halfH = 0.65 * mid;
        if (boxFitsCircularHoleWeb(cx, cy, rotRad, halfW, halfH, innerR, outerR, holeCenters, holeClearR)) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      const score = orient === "tangential" ? lo * 1.35 : lo;
      const bestScore = bestOrient === "tangential" ? bestFont * 1.35 : bestFont;
      if (score > bestScore) {
        bestFont = lo;
        bestR = rTest;
        bestOrient = orient;
      }
    }
  }

  if (bestFont < 1.5) return null;
  const rotRad = bestOrient === "tangential" ? theta - 0.5 * Math.PI : theta;
  return {
    kind: "planar",
    text,
    radiusMm: bestR,
    thetaRad: theta,
    rotDeg: (rotRad * 180) / Math.PI,
    fontSizeMm: bestFont,
  };
}

function solveGearStampPlacements(
  spec: GearEngraveSpec,
  innerR: number,
  requestedFontSizeMm: number,
  slotTexts: string[],
): StampPlacement[] {
  const outerR = spec.outerRadiusMm;
  const validSlots = slotTexts.map(sanitizeGearEngraveText).filter((s) => s.length > 0);
  if (outerR - innerR < 1.8 || validSlots.length === 0) return [];

  const layout: GearEngraveLayout = spec.layout ?? "auto_bridges";
  const holeCount = Math.round(spec.spokes || 0);
  const useCutouts =
    holeCount >= 3 &&
    holeCount <= 8 &&
    (spec.rimInnerRadiusMm ?? outerR) > innerR + 2.0;

  if (useCutouts && spec.cutoutStyle === "circular_holes") {
    const rimInnerR = spec.rimInnerRadiusMm ?? outerR - 3.0;
    const bcdR = clamp(
      spec.holeBcdRadiusMm ?? 0.5 * (innerR + rimInnerR),
      innerR + 1.45,
      rimInnerR - 1.45,
    );
    const reqRHole = 0.5 * (spec.holeDiameterMm ?? 20.0);
    const radialClear = Math.min(bcdR - innerR - 0.45, rimInnerR - bcdR - 0.45);
    const angularClear = bcdR * Math.sin(Math.PI / holeCount - 0.02) - 0.45;
    const effRHole = Math.max(1.2, Math.min(reqRHole, radialClear, angularClear));
    const holeClearR = effRHole + 0.85;

    const holeCenters: Array<[number, number]> = [];
    for (let s = 0; s < holeCount; s++) {
      const thMid = (2 * Math.PI * (s + 0.5)) / holeCount;
      holeCenters.push([bcdR * Math.cos(thMid), bcdR * Math.sin(thMid)]);
    }

    const bridgeAngles = buildPreferredBridgeAngles(holeCount);
    let pairs: Array<{ theta: number; text: string }> = [];

    if (layout === "opposite_pair") {
      const pairAngles =
        holeCount % 4 === 0
          ? [0.5 * Math.PI, 1.5 * Math.PI]
          : holeCount % 2 === 0
            ? [0, Math.PI]
            : [0];
      pairs = pairAngles.map((theta, idx) => ({
        theta,
        text: validSlots[Math.min(idx, validSlots.length - 1)]!,
      }));
    } else if (validSlots.length === 1) {
      const pairAngles =
        holeCount % 4 === 0
          ? [0.5 * Math.PI, 1.5 * Math.PI]
          : holeCount % 2 === 0
            ? [0, Math.PI]
            : [0];
      pairs = pairAngles.map((theta) => ({ theta, text: validSlots[0]! }));
    } else {
      const count = Math.min(validSlots.length, bridgeAngles.length);
      pairs = Array.from({ length: count }, (_, idx) => ({
        theta: bridgeAngles[idx]!,
        text: validSlots[idx]!,
      }));
    }

    const placements: StampPlacement[] = [];
    for (const { theta, text } of pairs) {
      const unitW = measureUnitTextWidth(text);
      if (unitW <= 0) continue;
      const p = solveCircularHoleSingleSlot(
        text,
        unitW,
        requestedFontSizeMm,
        theta,
        innerR,
        outerR,
        holeCenters,
        holeClearR,
        layout,
      );
      if (p) placements.push(p);
    }
    return placements;
  }

  if (useCutouts && spec.cutoutStyle === "spokes") {
    const rimInnerR = spec.rimInnerRadiusMm ?? outerR - 3.0;
    const spokeFrac = clamp((spec.spokeWidthPct ?? 26) / 100, 0.1, 0.65);
    const halfSpokeRad = 0.5 * spokeFrac * ((2 * Math.PI) / holeCount);
    const radialSpan = Math.max(0, rimInnerR - innerR - 1.6);
    if (radialSpan < 2.0) return [];
    const rMid = 0.5 * (innerR + rimInnerR);
    const chordAvail = Math.max(0, 2 * rMid * Math.sin(halfSpokeRad) - 1.2);

    const bridgeAngles = buildPreferredBridgeAngles(holeCount);
    const maxSlots =
      layout === "opposite_pair" || validSlots.length === 1
        ? (holeCount % 2 === 0 ? 2 : 1)
        : Math.min(validSlots.length, bridgeAngles.length);

    const placements: StampPlacement[] = [];
    for (let idx = 0; idx < maxSlots; idx++) {
      const text = validSlots[validSlots.length === 1 ? 0 : idx]!;
      const unitW = measureUnitTextWidth(text);
      if (unitW <= 0) continue;
      const th =
        layout === "opposite_pair" || validSlots.length === 1
          ? holeCount % 4 === 0
            ? [0.5 * Math.PI, 1.5 * Math.PI][idx]!
            : holeCount % 2 === 0
              ? [0, Math.PI][idx]!
              : 0
          : bridgeAngles[idx]!;

      const tanSize = Math.min(
        requestedFontSizeMm,
        radialSpan * 0.72,
        chordAvail / Math.max(0.5, unitW + 0.25),
      );
      const radSize = Math.min(
        requestedFontSizeMm,
        chordAvail * 0.72,
        radialSpan / Math.max(0.5, unitW + 0.25),
      );
      const useRadial = radSize > tanSize * 1.35;
      const fontSize = useRadial ? radSize : tanSize;
      if (fontSize < 1.5) continue;

      placements.push({
        kind: "planar",
        text,
        radiusMm: rMid,
        thetaRad: th,
        rotDeg: ((useRadial ? th : th - 0.5 * Math.PI) * 180) / Math.PI,
        fontSizeMm: fontSize,
      });
    }
    return placements;
  }

  // Solid web or small pinion annulus: concentric curved arc text
  const availR = outerR - innerR;
  const rMid = 0.5 * (innerR + outerR);

  if (validSlots.length === 1) {
    const text = validSlots[0]!;
    const unitW = measureUnitTextWidth(text);
    if (unitW <= 0) return [];
    const maxArcLen = rMid * 1.40 * Math.PI;
    const fontSize = Math.min(
      requestedFontSizeMm,
      availR * 0.60,
      maxArcLen / Math.max(0.5, unitW + 0.25),
    );
    if (fontSize < 1.45) return [];

    const arcAngleRad = (unitW * fontSize) / Math.max(1.0, rMid);
    const angles =
      rMid >= 7.0 && arcAngleRad <= 0.34 * Math.PI
        ? [0.5 * Math.PI, 1.5 * Math.PI]
        : [0.5 * Math.PI];
    return angles.map((th) => ({
      kind: "curved",
      text,
      arcRadiusMm: rMid,
      thetaRad: th,
      fontSizeMm: fontSize,
    }));
  }

  const slotCandidateAngles = [0.5 * Math.PI, 1.5 * Math.PI, 0, Math.PI];
  const candidateCounts =
    spec.isSmallPinion
      ? [2, 1]
      : layout === "opposite_pair"
        ? [2, 1]
        : validSlots.length >= 4
          ? [4, 2, 1]
          : [Math.min(validSlots.length, 4), 2, 1];

  for (const k of candidateCounts) {
    const count = Math.min(k, validSlots.length);
    const maxPerArcAngle = (1.65 * Math.PI) / count;
    const maxArcLen = rMid * maxPerArcAngle;
    const built: CurvedPlacement[] = [];
    let allPrintable = true;

    for (let i = 0; i < count; i++) {
      const text = validSlots[i]!;
      const unitW = measureUnitTextWidth(text);
      if (unitW <= 0) {
        allPrintable = false;
        break;
      }
      const fontSize = Math.min(
        requestedFontSizeMm,
        availR * 0.58,
        maxArcLen / Math.max(0.5, unitW + 0.30),
      );
      const minAllowed = spec.isSmallPinion && count > 1 ? 1.8 : 1.45;
      const arcAngleRad = ((unitW + 0.35) * fontSize) / Math.max(1.0, rMid);
      if (
        fontSize < minAllowed ||
        (spec.isSmallPinion && count > 1 && rMid < 7.5) ||
        (count > 1 && arcAngleRad > 0.72 * ((2 * Math.PI) / count))
      ) {
        allPrintable = false;
        break;
      }
      built.push({
        kind: "curved",
        text,
        arcRadiusMm: rMid,
        thetaRad: slotCandidateAngles[i]!,
        fontSizeMm: fontSize,
      });
    }

    if (allPrintable && built.length === count) {
      return built;
    }
  }

  return [];
}

function buildFaceStampManifold(
  mk: ManifoldToplevel,
  spec: GearEngraveSpec,
  slotTexts: string[],
  face: "top" | "bottom",
  effDepthMm: number,
  track: Array<{ delete: () => void }>,
): Manifold | null {
  const innerR =
    face === "bottom" && spec.bottomInnerRadiusMm !== undefined
      ? spec.bottomInnerRadiusMm
      : spec.innerRadiusMm;
  const placements = solveGearStampPlacements(spec, innerR, spec.fontSizeMm, slotTexts);
  if (placements.length === 0) return null;

  const mirrorX = face === "bottom";
  const isRaisedTop = face === "top" && spec.mode === "emboss";
  const extrudeH = effDepthMm + 0.12;
  const zTranslate =
    face === "bottom"
      ? spec.zBotMm - 0.12
      : isRaisedTop
        ? spec.zTopMm - 0.12
        : spec.zTopMm - effDepthMm;

  const isBold = spec.strokeWeight === "bold";
  const solids: Manifold[] = [];
  for (const p of placements) {
    const strokeW = isBold
      ? clamp(p.fontSizeMm * 0.21, 0.48, 2.4)
      : clamp(p.fontSizeMm * 0.155, 0.36, 2.0);
    if (p.kind === "curved") {
      const cs = buildCurvedArcTextCrossSection(
        mk,
        p.text,
        p.fontSizeMm,
        strokeW,
        p.arcRadiusMm,
        p.thetaRad,
        mirrorX,
        track,
      );
      if (!cs) continue;
      const man = cs.extrude(extrudeH).translate([0, 0, zTranslate]);
      track.push(man);
      solids.push(man);
    } else {
      const cs = buildPlanarTextCrossSection(
        mk,
        p.text,
        p.fontSizeMm,
        strokeW,
        mirrorX,
        track,
      );
      if (!cs) continue;
      const cx = p.radiusMm * Math.cos(p.thetaRad);
      const cy = p.radiusMm * Math.sin(p.thetaRad);
      const man = cs
        .extrude(extrudeH)
        .rotate([0, 0, p.rotDeg])
        .translate([cx, cy, zTranslate]);
      track.push(man);
      solids.push(man);
    }
  }

  if (solids.length === 0) return null;
  const merged = solids.length === 1 ? solids[0]! : mk.Manifold.union(solids);
  track.push(merged);
  return merged.isEmpty() ? null : merged;
}

/**
 * Applies recessed engraving or raised embossing of `spec.slotTexts` / `spec.text` onto
 * a watertight gear submesh via Manifold-3D CSG booleans. Returns `null` if engraving is
 * disabled, empty, unsupported, or the Manifold kernel is not yet initialized.
 */
export function applyGearSurfaceEngraving(
  positions: Float32Array,
  indices: Uint32Array,
  spec: GearEngraveSpec,
): { positions: Float32Array; indices: Uint32Array } | null {
  if (spec.mode === "off") return null;
  const rawSlots =
    spec.slotTexts && spec.slotTexts.length > 0 ? spec.slotTexts : [spec.text];
  const cleanSlots = rawSlots.map(sanitizeGearEngraveText).filter((s) => s.length > 0);
  if (cleanSlots.length === 0) return null;

  const mk = getManifoldKernel();
  if (!mk) return null;

  const faceWidth = spec.zTopMm - spec.zBotMm;
  if (faceWidth < 1.2) return null;

  const maxDepthRatio = spec.face === "both" ? 0.36 : 0.42;
  const effDepth = clamp(spec.depthMm, 0.15, Math.min(2.5, maxDepthRatio * faceWidth));
  if (effDepth < 0.15) return null;

  const track: Array<{ delete: () => void }> = [];
  try {
    const inMesh: ManifoldMesh = new mk.Mesh({
      numProp: 3,
      vertProperties: positions,
      triVerts: indices,
    });
    inMesh.merge();

    const baseMan = new mk.Manifold(inMesh);
    track.push(baseMan);
    if (baseMan.status() !== "NoError" || baseMan.isEmpty()) {
      return null;
    }

    let cur = baseMan;
    const cleanSpec: GearEngraveSpec = {
      ...spec,
      text: cleanSlots[0]!,
      slotTexts: cleanSlots,
    };

    if (spec.face === "top" || spec.face === "both") {
      const topStamp = buildFaceStampManifold(mk, cleanSpec, cleanSlots, "top", effDepth, track);
      if (topStamp) {
        const next = spec.mode === "emboss" ? cur.add(topStamp) : cur.subtract(topStamp);
        track.push(next);
        if (next.status() === "NoError" && !next.isEmpty()) {
          cur = next;
        }
      }
    }

    if (spec.face === "bottom" || spec.face === "both") {
      // Bottom face always recesses upward so zBot === 0 stays flat on the 3D-printer build plate
      const botStamp = buildFaceStampManifold(mk, cleanSpec, cleanSlots, "bottom", effDepth, track);
      if (botStamp) {
        const next = cur.subtract(botStamp);
        track.push(next);
        if (next.status() === "NoError" && !next.isEmpty()) {
          cur = next;
        }
      }
    }

    if (cur === baseMan) {
      return null;
    }

    const outMesh = cur.getMesh();
    const nVerts = outMesh.numVert;
    const outPos = new Float32Array(nVerts * 3);
    const numProp = outMesh.numProp;
    for (let v = 0; v < nVerts; v++) {
      outPos[3 * v] = outMesh.vertProperties[numProp * v]!;
      outPos[3 * v + 1] = outMesh.vertProperties[numProp * v + 1]!;
      outPos[3 * v + 2] = outMesh.vertProperties[numProp * v + 2]!;
    }
    const outIdx = new Uint32Array(outMesh.triVerts);
    return { positions: outPos, indices: outIdx };
  } catch {
    return null;
  } finally {
    for (let i = track.length - 1; i >= 0; i--) {
      try {
        track[i]!.delete();
      } catch {
        // Ignore already-freed Manifold objects
      }
    }
  }
}
