// Parametric 3D Vector Glyph & Manifold-3D CSG Surface Engraving Engine for Gearbox Studio.
// Stamps crisp, watertight recessed ("engrave") or raised ("emboss") teeth-count labels onto
// perforated, spoked, and solid gear webs without intersecting holes, spokes, bosses, or teeth.

import type { CrossSection, Manifold, ManifoldToplevel, Mesh as ManifoldMesh, Vec2 } from "manifold-3d";
import { getManifoldKernel } from "./nosecone.ts";

export type GearEngraveMode = "off" | "engrave" | "emboss";
export type GearEngraveFace = "top" | "bottom" | "both";
export type GearEngraveLabelStyle = "teeth_t" | "number" | "teeth_module";

export interface GearEngraveSpec {
  mode: GearEngraveMode;
  face: GearEngraveFace;
  depthMm: number;
  fontSizeMm: number;
  text: string;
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
  " ": {
    width: 0.36,
    strokes: [],
  },
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Formats the surface engraving string for a gear according to `style`.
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
  return z2 !== undefined ? `${z1}/${z2}T` : `${z1}T`;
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
  // Cap around p1: from baseAngle - pi/2 to baseAngle + pi/2
  for (let k = 0; k <= capSegs; k++) {
    const a = baseAngle - 0.5 * Math.PI + (Math.PI * k) / capSegs;
    pts.push([x1 + halfW * Math.cos(a), y1 + halfW * Math.sin(a)]);
  }
  // Cap around p0: from baseAngle + pi/2 to baseAngle + 3pi/2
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
  radiusMm: number;
  thetaRad: number;
  rotDeg: number;
  fontSizeMm: number;
}

interface CurvedPlacement {
  kind: "curved";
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
  // Check corners and edge midpoints
  const samples: Array<[number, number]> = [
    [-halfW, -halfH],
    [0, -halfH],
    [halfW, -halfH],
    [halfW, 0],
    [halfW, halfH],
    [0, halfH],
    [-halfW, halfH],
    [-halfW, 0],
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

function solveGearStampPlacements(
  spec: GearEngraveSpec,
  innerR: number,
  requestedFontSizeMm: number,
  unitTextWidth: number,
): StampPlacement[] {
  const outerR = spec.outerRadiusMm;
  if (outerR - innerR < 1.8 || unitTextWidth <= 0) return [];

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

    // Bridge sits along theta = 0 (between hole s=holeCount-1 and hole s=0)
    const theta0 = 0;
    let bestFont = 0;
    let bestR = 0.5 * (innerR + outerR);
    let bestRotRad = theta0 - 0.5 * Math.PI;

    for (let i = 0; i <= 32; i++) {
      const rTest = innerR + 0.9 + ((outerR - innerR - 1.8) * i) / 32;
      if (rTest <= innerR || rTest >= outerR) continue;
      for (const orient of ["tangential", "radial"] as const) {
        const rotRad = orient === "tangential" ? theta0 - 0.5 * Math.PI : theta0;
        let lo = 0.5;
        let hi = requestedFontSizeMm;
        if (!boxFitsCircularHoleWeb(rTest, 0, rotRad, 0.5 * lo * (unitTextWidth + 0.3), 0.65 * lo, innerR, outerR, holeCenters, holeClearR)) {
          continue;
        }
        for (let iter = 0; iter < 14; iter++) {
          const mid = 0.5 * (lo + hi);
          const halfW = 0.5 * mid * (unitTextWidth + 0.30);
          const halfH = 0.65 * mid;
          if (boxFitsCircularHoleWeb(rTest, 0, rotRad, halfW, halfH, innerR, outerR, holeCenters, holeClearR)) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        // Slight preference for tangential orientation unless radial gives >35% larger text
        const score = orient === "tangential" ? lo * 1.35 : lo;
        const bestScore = bestRotRad === theta0 - 0.5 * Math.PI ? bestFont * 1.35 : bestFont;
        if (score > bestScore) {
          bestFont = lo;
          bestR = rTest;
          bestRotRad = rotRad;
        }
      }
    }

    if (bestFont < 1.5) return [];
    const angles =
      holeCount % 4 === 0
        ? [0.5 * Math.PI, 1.5 * Math.PI]
        : holeCount % 2 === 0
          ? [0, Math.PI]
          : [0];
    return angles.map((th) => ({
      kind: "planar",
      radiusMm: bestR,
      thetaRad: th,
      rotDeg: ((bestRotRad + th) * 180) / Math.PI,
      fontSizeMm: bestFont,
    }));
  }

  if (useCutouts && spec.cutoutStyle === "spokes") {
    const rimInnerR = spec.rimInnerRadiusMm ?? outerR - 3.0;
    const spokeFrac = clamp((spec.spokeWidthPct ?? 26) / 100, 0.1, 0.65);
    const halfSpokeRad = 0.5 * spokeFrac * ((2 * Math.PI) / holeCount);
    const radialSpan = Math.max(0, rimInnerR - innerR - 1.6);
    if (radialSpan < 2.0) return [];
    const rMid = 0.5 * (innerR + rimInnerR);
    const chordAvail = Math.max(0, 2 * rMid * Math.sin(halfSpokeRad) - 1.2);

    const tanSize = Math.min(
      requestedFontSizeMm,
      radialSpan * 0.72,
      chordAvail / Math.max(0.5, unitTextWidth + 0.25),
    );
    const radSize = Math.min(
      requestedFontSizeMm,
      chordAvail * 0.72,
      radialSpan / Math.max(0.5, unitTextWidth + 0.25),
    );

    const useRadial = radSize > tanSize * 1.35;
    const fontSize = useRadial ? radSize : tanSize;
    if (fontSize < 1.5) return [];

    const angles =
      holeCount % 4 === 0
        ? [0.5 * Math.PI, 1.5 * Math.PI]
        : holeCount % 2 === 0
          ? [0, Math.PI]
          : [0];
    return angles.map((th) => ({
      kind: "planar",
      radiusMm: rMid,
      thetaRad: th,
      rotDeg: ((useRadial ? th : th - 0.5 * Math.PI) * 180) / Math.PI,
      fontSizeMm: fontSize,
    }));
  }

  // Solid web or pinion annulus: concentric curved arc text
  const availR = outerR - innerR;
  const rMid = 0.5 * (innerR + outerR);
  const maxArcLen = rMid * 1.40 * Math.PI;
  const fontSize = Math.min(
    requestedFontSizeMm,
    availR * 0.60,
    maxArcLen / Math.max(0.5, unitTextWidth + 0.25),
  );
  if (fontSize < 1.45) return [];

  const arcAngleRad = (unitTextWidth * fontSize) / Math.max(1.0, rMid);
  const angles =
    rMid >= 7.0 && arcAngleRad <= 0.34 * Math.PI
      ? [0.5 * Math.PI, 1.5 * Math.PI]
      : [0.5 * Math.PI];
  return angles.map((th) => ({
    kind: "curved",
    arcRadiusMm: rMid,
    thetaRad: th,
    fontSizeMm: fontSize,
  }));
}

function buildFaceStampManifold(
  mk: ManifoldToplevel,
  spec: GearEngraveSpec,
  face: "top" | "bottom",
  effDepthMm: number,
  track: Array<{ delete: () => void }>,
): Manifold | null {
  const innerR = face === "bottom" && spec.bottomInnerRadiusMm !== undefined
    ? spec.bottomInnerRadiusMm
    : spec.innerRadiusMm;
  const unitW = measureUnitTextWidth(spec.text);
  const placements = solveGearStampPlacements(spec, innerR, spec.fontSizeMm, unitW);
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

  const solids: Manifold[] = [];
  for (const p of placements) {
    const strokeW = clamp(p.fontSizeMm * 0.155, 0.36, 2.0);
    if (p.kind === "curved") {
      const cs = buildCurvedArcTextCrossSection(
        mk,
        spec.text,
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
        spec.text,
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
 * Applies recessed engraving or raised embossing of `spec.text` onto a watertight gear submesh
 * via Manifold-3D CSG booleans. Returns `null` if engraving is disabled, unsupported, or
 * the Manifold kernel is not yet initialized.
 */
export function applyGearSurfaceEngraving(
  positions: Float32Array,
  indices: Uint32Array,
  spec: GearEngraveSpec,
): { positions: Float32Array; indices: Uint32Array } | null {
  if (spec.mode === "off") return null;
  const cleanText = spec.text.trim();
  if (!cleanText) return null;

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
    const cleanSpec: GearEngraveSpec = { ...spec, text: cleanText };

    if (spec.face === "top" || spec.face === "both") {
      const topStamp = buildFaceStampManifold(mk, cleanSpec, "top", effDepth, track);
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
      const botStamp = buildFaceStampManifold(mk, cleanSpec, "bottom", effDepth, track);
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
