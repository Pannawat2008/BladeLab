/**
 * Pure TypeScript 2-Stage Gear Ratio Calculator & ISO 21771 / DIN 3960
 * Profile Shift Engine for BladeLab Gearbox Studio.
 */

import type { GearboxConfig } from "./state.ts";

export type GearCenterDistanceMode = "fixed" | "free";
export type GearShiftMode = "profile_fdm" | "profile_zero" | "unshifted_gap";
export type GearCalcSortBy = "error" | "pinion" | "contact" | "symmetric";
export type GearFeasibilityTier =
  | "standard"
  | "robust"
  | "caution"
  | "borderline"
  | "impractical";

export interface GearStageSolution {
  z_wheel: number;
  z_pinion: number;
  z_sum: number;
  ratio: number;
  r_wheel_mm: number;
  r_pinion_mm: number;
  ra_wheel_mm: number;
  ra_pinion_mm: number;
  rf_wheel_mm: number;
  rf_pinion_mm: number;
  a_nom_mm: number;
  a_work_mm: number;
  center_offset_mm: number;
  alpha_w_deg: number;
  x_pinion: number;
  x_wheel: number;
  x_sum: number;
  x_pinion_min: number;
  tip_shortening_k: number;
  top_land_pinion_mm: number;
  backlash_jt_mm: number;
  contact_ratio: number;
  is_hunting: boolean;
  has_undercut: boolean;
}

export interface TwoStageGearCandidate {
  id: string;
  stage1: GearStageSolution;
  stage2: GearStageSolution;
  total_ratio: number;
  error_pct: number;
  min_pinion_teeth: number;
  min_pinion_root_dia_mm: number;
  min_contact_ratio: number;
  is_symmetric: boolean;
  is_hunting_both: boolean;
  feasibility: GearFeasibilityTier;
  feasibility_note: string;
}

export interface GearCalcQuery {
  target_ratio: number;
  show_all: boolean;
  tolerance_pct: number;
  module_mm: number;
  pressure_angle_deg: number;
  center_mode: GearCenterDistanceMode;
  center_distance_mm: number;
  center_distance_gap_mm: number;
  allow_z_sum_pm1: boolean;
  min_pinion_teeth: number;
  max_wheel_teeth?: number;
  shift_mode: GearShiftMode;
  fdm_target_backlash_mm?: number;
  symmetric_only: boolean;
  no_undercut_only: boolean;
  hunting_only: boolean;
  swap_stages: boolean;
  sort_by: GearCalcSortBy;
  max_results?: number;
}

export interface GearCalcResult {
  query: GearCalcQuery;
  nominal_z_sum: number;
  searched_z_sums: number[];
  total_matches: number;
  truncated: boolean;
  candidates: TwoStageGearCandidate[];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

function inv(rad: number): number {
  return Math.tan(rad) - rad;
}

export function defaultGearCalcQuery(
  moduleMm: number = 1.25,
  pressureAngleDeg: number = 20.0,
): GearCalcQuery {
  return {
    target_ratio: 16.0,
    show_all: false,
    tolerance_pct: 5.0,
    module_mm: Number.isFinite(moduleMm) && moduleMm >= 0.4 ? moduleMm : 1.25,
    pressure_angle_deg:
      Number.isFinite(pressureAngleDeg) && pressureAngleDeg >= 14.5
        ? pressureAngleDeg
        : 20.0,
    center_mode: "fixed",
    center_distance_mm: 45.0,
    center_distance_gap_mm: 0.4,
    allow_z_sum_pm1: false,
    min_pinion_teeth: 12,
    max_wheel_teeth: 84,
    shift_mode: "profile_fdm",
    fdm_target_backlash_mm: 0.12,
    symmetric_only: false,
    no_undercut_only: false,
    hunting_only: false,
    swap_stages: false,
    sort_by: "error",
    max_results: 600,
  };
}

/**
 * Evaluates a single involute spur/transverse-helical gear mesh stage
 * per ISO 21771 / DIN 3960 at working center distance `aWorkMm`.
 */
export function evaluateGearStage(params: {
  z_wheel: number;
  z_pinion: number;
  module_mm: number;
  pressure_angle_deg: number;
  a_work_mm: number;
  shift_mode: GearShiftMode;
  fdm_target_backlash_mm?: number;
}): GearStageSolution | null {
  const zw = Math.round(params.z_wheel);
  const zp = Math.round(params.z_pinion);
  const m = params.module_mm;
  const alphaDeg = params.pressure_angle_deg;
  if (zw < zp || zp < 6 || m < 0.3 || alphaDeg < 12 || alphaDeg > 30) {
    return null;
  }

  const zSum = zw + zp;
  const aNom = 0.5 * m * zSum;
  const aWork = params.a_work_mm;
  if (!Number.isFinite(aWork) || aWork <= 0) return null;

  const alpha0 = (alphaDeg * Math.PI) / 180;
  const cosAw = (aNom / aWork) * Math.cos(alpha0);
  if (
    !Number.isFinite(cosAw) ||
    cosAw >= 0.9999 ||
    cosAw < Math.cos((34 * Math.PI) / 180)
  ) {
    return null;
  }

  const aw = Math.acos(cosAw);
  const invAlpha0 = inv(alpha0);
  const invAw = inv(aw);
  const tanAlpha0 = Math.tan(alpha0);
  const xSum0 = (zSum * (invAw - invAlpha0)) / (2 * tanAlpha0);
  const xPinionMin = Math.max(0, 1 - (zp * Math.sin(alpha0) ** 2) / 2);

  let xPinion = 0;
  let xWheel = 0;
  let xSum = 0;
  let k = 0;
  let backlashJt = 0;

  if (params.shift_mode === "unshifted_gap") {
    if (aWork < aNom - 1e-6) {
      return null;
    }
    xPinion = 0;
    xWheel = 0;
    xSum = 0;
    k = 0;
    backlashJt = Math.max(0, 2 * aWork * (invAw - invAlpha0));
  } else {
    const jtTarget =
      params.shift_mode === "profile_zero"
        ? 0
        : clamp(params.fdm_target_backlash_mm ?? 0.12, 0, 0.5);
    xSum =
      (zSum / (2 * tanAlpha0)) *
      (invAw - invAlpha0 - jtTarget / (2 * aWork));

    if (zp < 17) {
      xPinion = clamp(Math.max(xPinionMin + 0.02, 0.5 * xSum), -0.35, 0.6);
    } else {
      xPinion = clamp(0.5 * xSum, -0.35, 0.6);
    }
    xWheel = xSum - xPinion;
    if (xWheel < -0.75 || xWheel > 0.75) {
      return null;
    }

    const y = (aWork - aNom) / m;
    k = Math.max(0, xSum0 - y);
    backlashJt = Math.max(
      0,
      2 * aWork * (invAw - invAlpha0 - (2 * xSum * tanAlpha0) / zSum),
    );
  }

  const rp = 0.5 * m * zp;
  const rw = 0.5 * m * zw;
  const rap = rp + m * (1 + xPinion - k);
  const raw = rw + m * (1 + xWheel - k);
  const rfp = Math.max(0.35 * rp, rp - m * (1.25 - xPinion));
  const rfw = Math.max(0.35 * rw, rw - m * (1.25 - xWheel));

  // Verify radial tip-to-root clearances
  if (aWork - rap - rfw <= 0.05 * m || aWork - raw - rfp <= 0.05 * m) {
    return null;
  }

  const rbp = rp * Math.cos(alpha0);
  const rbw = rw * Math.cos(alpha0);
  if (rap <= rbp || raw <= rbw) {
    return null;
  }

  const aap = Math.acos(rbp / rap);
  const sp = m * (Math.PI / 2 + 2 * xPinion * tanAlpha0);
  const sap = 2 * rap * (sp / (2 * rp) + invAlpha0 - inv(aap));
  const pb = Math.PI * m * Math.cos(alpha0);
  const cr =
    (Math.sqrt(Math.max(0, rap * rap - rbp * rbp)) +
      Math.sqrt(Math.max(0, raw * raw - rbw * rbw)) -
      aWork * Math.sin(aw)) /
    pb;

  if (!Number.isFinite(cr) || cr < 0.85 || !Number.isFinite(sap) || sap <= 0) {
    return null;
  }

  return {
    z_wheel: zw,
    z_pinion: zp,
    z_sum: zSum,
    ratio: zw / zp,
    r_wheel_mm: rw,
    r_pinion_mm: rp,
    ra_wheel_mm: raw,
    ra_pinion_mm: rap,
    rf_wheel_mm: rfw,
    rf_pinion_mm: rfp,
    a_nom_mm: aNom,
    a_work_mm: aWork,
    center_offset_mm: aWork - aNom,
    alpha_w_deg: (aw * 180) / Math.PI,
    x_pinion: xPinion,
    x_wheel: xWheel,
    x_sum: xSum,
    x_pinion_min: xPinionMin,
    tip_shortening_k: k,
    top_land_pinion_mm: sap,
    backlash_jt_mm: backlashJt,
    contact_ratio: cr,
    is_hunting: gcd(zw, zp) === 1,
    has_undercut: zp < 17 && xPinion + 1e-4 < xPinionMin,
  };
}

function classifyFeasibility(
  s1: GearStageSolution,
  s2: GearStageSolution,
  m: number,
): { tier: GearFeasibilityTier; note: string } {
  const minZ = Math.min(s1.z_pinion, s2.z_pinion);
  const minSa = Math.min(s1.top_land_pinion_mm, s2.top_land_pinion_mm);
  const minCr = Math.min(s1.contact_ratio, s2.contact_ratio);
  const hasUndercut = s1.has_undercut || s2.has_undercut;

  if (minZ <= 9 || minSa < 0.2 * m || minCr < 1.1) {
    return {
      tier: "impractical",
      note: `Pointed tips or low contact (${minZ}T, top ${(minSa / m).toFixed(2)}m)`,
    };
  }
  if (minZ === 10 || minSa < 0.25 * m || minCr < 1.2) {
    return {
      tier: "borderline",
      note: `Thin tips / small bore (${minZ}T, εα=${minCr.toFixed(2)})`,
    };
  }
  if (minZ === 11 || hasUndercut) {
    return {
      tier: "caution",
      note: hasUndercut
        ? `Undercut on ${minZ}T unshifted pinion`
        : `Small bore wall on ${minZ}T pinion (Øf ${(2 * Math.min(s1.rf_pinion_mm, s2.rf_pinion_mm)).toFixed(1)} mm)`,
    };
  }
  if (minZ >= 17 && !hasUndercut && minCr >= 1.25) {
    return {
      tier: "standard",
      note: "Standard z ≥ 17, zero undercut",
    };
  }
  return {
    tier: "robust",
    note: `Shifted z=${minZ}+, zero undercut, εα=${minCr.toFixed(2)}`,
  };
}

function preferFirstForStage1(a: GearStageSolution, b: GearStageSolution): boolean {
  if (a.z_pinion !== b.z_pinion) {
    return a.z_pinion > b.z_pinion;
  }
  if (Math.abs(a.ratio - b.ratio) > 1e-9) {
    return a.ratio < b.ratio;
  }
  return a.z_sum <= b.z_sum;
}

/**
 * Solves all feasible 2-stage gear systems matching `query` constraints.
 */
export function solveTwoStageGearSystems(
  rawQuery: Partial<GearCalcQuery> = {},
): GearCalcResult {
  const base = defaultGearCalcQuery(rawQuery.module_mm, rawQuery.pressure_angle_deg);
  const query: GearCalcQuery = {
    ...base,
    ...rawQuery,
    target_ratio: clamp(
      Number.isFinite(rawQuery.target_ratio ?? NaN)
        ? (rawQuery.target_ratio as number)
        : base.target_ratio,
      1.0,
      60.0,
    ),
    tolerance_pct: clamp(
      Number.isFinite(rawQuery.tolerance_pct ?? NaN)
        ? (rawQuery.tolerance_pct as number)
        : base.tolerance_pct,
      0.05,
      100.0,
    ),
    module_mm: clamp(
      Number.isFinite(rawQuery.module_mm ?? NaN)
        ? (rawQuery.module_mm as number)
        : base.module_mm,
      0.4,
      5.0,
    ),
    pressure_angle_deg: clamp(
      Number.isFinite(rawQuery.pressure_angle_deg ?? NaN)
        ? (rawQuery.pressure_angle_deg as number)
        : base.pressure_angle_deg,
      14.5,
      25.0,
    ),
    center_distance_mm: clamp(
      Number.isFinite(rawQuery.center_distance_mm ?? NaN)
        ? (rawQuery.center_distance_mm as number)
        : base.center_distance_mm,
      15.0,
      150.0,
    ),
    center_distance_gap_mm: clamp(
      Number.isFinite(rawQuery.center_distance_gap_mm ?? NaN)
        ? (rawQuery.center_distance_gap_mm as number)
        : base.center_distance_gap_mm,
      -1.0,
      3.0,
    ),
    min_pinion_teeth: Math.round(
      clamp(
        Number.isFinite(rawQuery.min_pinion_teeth ?? NaN)
          ? (rawQuery.min_pinion_teeth as number)
          : base.min_pinion_teeth,
        8,
        24,
      ),
    ),
    max_wheel_teeth: Math.round(
      clamp(rawQuery.max_wheel_teeth ?? base.max_wheel_teeth ?? 84, 30, 120),
    ),
    max_results: Math.round(
      clamp(rawQuery.max_results ?? base.max_results ?? 600, 20, 2000),
    ),
  };

  const m = query.module_mm;
  const nominalZSum = Math.max(
    16,
    Math.round((2 * query.center_distance_mm) / m),
  );
  const searchedZSums: number[] =
    query.center_mode === "fixed"
      ? query.allow_z_sum_pm1 && query.shift_mode !== "unshifted_gap"
        ? [nominalZSum - 1, nominalZSum, nominalZSum + 1]
        : [nominalZSum]
      : [];

  const stages: GearStageSolution[] = [];

  if (query.center_mode === "fixed") {
    const aWork = query.center_distance_mm + query.center_distance_gap_mm;
    for (const zSum of searchedZSums) {
      const maxZp = Math.floor(zSum / 2);
      for (let zp = query.min_pinion_teeth; zp <= maxZp; zp++) {
        const zw = zSum - zp;
        if (zw > (query.max_wheel_teeth ?? 120)) continue;
        const st = evaluateGearStage({
          z_wheel: zw,
          z_pinion: zp,
          module_mm: m,
          pressure_angle_deg: query.pressure_angle_deg,
          a_work_mm: aWork,
          shift_mode: query.shift_mode,
          fdm_target_backlash_mm: query.fdm_target_backlash_mm,
        });
        if (st) stages.push(st);
      }
    }
  } else {
    // Free center distance mode: build practical single stages and prune around sqrt(target)
    const maxZp = Math.min(32, Math.max(query.min_pinion_teeth + 14, 28));
    const maxZw = query.max_wheel_teeth ?? 84;
    const maxSingleRatio = query.target_ratio > 25 ? 7.5 : 6.5;
    for (let zp = query.min_pinion_teeth; zp <= maxZp; zp++) {
      for (let zw = zp; zw <= maxZw; zw++) {
        if (zw / zp > maxSingleRatio) continue;
        const aNom = 0.5 * m * (zw + zp);
        const aWork = aNom + Math.max(0, query.center_distance_gap_mm);
        const st = evaluateGearStage({
          z_wheel: zw,
          z_pinion: zp,
          module_mm: m,
          pressure_angle_deg: query.pressure_angle_deg,
          a_work_mm: aWork,
          shift_mode: query.shift_mode,
          fdm_target_backlash_mm: query.fdm_target_backlash_mm,
        });
        if (st) stages.push(st);
      }
    }
  }

  const allCandidates: TwoStageGearCandidate[] = [];
  const seenKeys = new Set<string>();
  const tolFrac = query.tolerance_pct / 100;
  const minAllowedRatio = query.show_all
    ? 0
    : query.target_ratio * (1 - tolFrac);
  const maxAllowedRatio = query.show_all
    ? Infinity
    : query.target_ratio * (1 + tolFrac);

  for (let i = 0; i < stages.length; i++) {
    const sa = stages[i]!;
    if (query.no_undercut_only && sa.z_pinion < 17) continue;
    if (query.hunting_only && !sa.is_hunting) continue;

    for (let j = i; j < stages.length; j++) {
      const sb = stages[j]!;
      if (query.symmetric_only && i !== j) continue;
      if (query.no_undercut_only && sb.z_pinion < 17) continue;
      if (query.hunting_only && !sb.is_hunting) continue;

      const totalRatio = sa.ratio * sb.ratio;
      if (totalRatio < minAllowedRatio || totalRatio > maxAllowedRatio) continue;

      // In free mode with show_all, cap raw enumeration to prevent huge Cartesian blowup
      if (
        query.center_mode === "free" &&
        query.show_all &&
        allCandidates.length >= 2500
      ) {
        break;
      }

      const firstStronger = preferFirstForStage1(sa, sb);
      let s1 = firstStronger ? sa : sb;
      let s2 = firstStronger ? sb : sa;
      if (query.swap_stages && i !== j) {
        const tmp = s1;
        s1 = s2;
        s2 = tmp;
      }

      const id = `${s1.z_wheel}:${s1.z_pinion}-${s2.z_wheel}:${s2.z_pinion}`;
      if (seenKeys.has(id)) continue;
      seenKeys.add(id);

      const errPct = ((totalRatio - query.target_ratio) / query.target_ratio) * 100;
      const minZ = Math.min(s1.z_pinion, s2.z_pinion);
      const minRootDia = 2 * Math.min(s1.rf_pinion_mm, s2.rf_pinion_mm);
      const minCr = Math.min(s1.contact_ratio, s2.contact_ratio);
      const isSym =
        s1.z_wheel === s2.z_wheel && s1.z_pinion === s2.z_pinion;
      const { tier, note } = classifyFeasibility(s1, s2, m);

      allCandidates.push({
        id,
        stage1: s1,
        stage2: s2,
        total_ratio: totalRatio,
        error_pct: errPct,
        min_pinion_teeth: minZ,
        min_pinion_root_dia_mm: minRootDia,
        min_contact_ratio: minCr,
        is_symmetric: isSym,
        is_hunting_both: s1.is_hunting && s2.is_hunting,
        feasibility: tier,
        feasibility_note: note,
      });
    }
    if (
      query.center_mode === "free" &&
      query.show_all &&
      allCandidates.length >= 2500
    ) {
      break;
    }
  }

  allCandidates.sort((a, b) => {
    if (query.sort_by === "pinion") {
      if (b.min_pinion_teeth !== a.min_pinion_teeth) {
        return b.min_pinion_teeth - a.min_pinion_teeth;
      }
      const errDiff = Math.abs(a.error_pct) - Math.abs(b.error_pct);
      if (Math.abs(errDiff) > 1e-6) return errDiff;
      return b.min_contact_ratio - a.min_contact_ratio;
    }
    if (query.sort_by === "contact") {
      const crDiff = b.min_contact_ratio - a.min_contact_ratio;
      if (Math.abs(crDiff) > 1e-4) return crDiff;
      return Math.abs(a.error_pct) - Math.abs(b.error_pct);
    }
    if (query.sort_by === "symmetric") {
      if (a.is_symmetric !== b.is_symmetric) {
        return a.is_symmetric ? -1 : 1;
      }
      return Math.abs(a.error_pct) - Math.abs(b.error_pct);
    }
    // Default "error" (or ascending ratio when show_all is active)
    if (query.show_all) {
      const rDiff = a.total_ratio - b.total_ratio;
      if (Math.abs(rDiff) > 1e-6) return rDiff;
      return b.min_pinion_teeth - a.min_pinion_teeth;
    }
    const errDiff = Math.abs(a.error_pct) - Math.abs(b.error_pct);
    if (Math.abs(errDiff) > 1e-5) return errDiff;
    if (b.min_pinion_teeth !== a.min_pinion_teeth) {
      return b.min_pinion_teeth - a.min_pinion_teeth;
    }
    return b.min_contact_ratio - a.min_contact_ratio;
  });

  const maxRes = query.max_results ?? 250;
  const truncated = allCandidates.length > maxRes;
  const candidates = truncated ? allCandidates.slice(0, maxRes) : allCandidates;

  return {
    query,
    nominal_z_sum: nominalZSum,
    searched_z_sums: searchedZSums,
    total_matches: allCandidates.length,
    truncated,
    candidates,
  };
}

/**
 * Applies a selected 2-stage gear candidate onto a `GearboxConfig`,
 * setting compound 2-stage tooth counts, ISO 21771 profile shifts,
 * tip shortening factors, and working center-distance offsets.
 */
export function applyGearCandidateToConfig(
  cfg: GearboxConfig,
  candidate: TwoStageGearCandidate,
  shiftMode: GearShiftMode,
  centerGapMm?: number,
): GearboxConfig {
  const s1 = candidate.stage1;
  const s2 = candidate.stage2;
  const prevGap = centerGapMm ?? s1.center_offset_mm;
  const keepBakedBacklash =
    shiftMode !== "unshifted_gap" ||
    Math.abs(s1.center_offset_mm) > 0.05 ||
    Math.abs(s2.center_offset_mm) > 0.05;

  const next: GearboxConfig = {
    ...cfg,
    stage_mode: "compound_2stage",
    g1_teeth: s1.z_wheel,
    g2_pinion_teeth: s1.z_pinion,
    g2_wheel_teeth: s2.z_wheel,
    g3_teeth: s2.z_pinion,
    center_distance_gap_mm: Number(prevGap.toFixed(4)),
    stage1_center_offset_mm: Number(s1.center_offset_mm.toFixed(4)),
    stage2_center_offset_mm: Number(s2.center_offset_mm.toFixed(4)),
    g1_profile_shift: Number(s1.x_wheel.toFixed(4)),
    g2_pinion_profile_shift: Number(s1.x_pinion.toFixed(4)),
    g2_wheel_profile_shift: Number(s2.x_wheel.toFixed(4)),
    g3_profile_shift: Number(s2.x_pinion.toFixed(4)),
    stage1_tip_shortening_k: Number(s1.tip_shortening_k.toFixed(4)),
    stage2_tip_shortening_k: Number(s2.tip_shortening_k.toFixed(4)),
    backlash_mm: keepBakedBacklash ? 0 : cfg.backlash_mm,
  };

  // Auto-center circular lightening holes when wheel tooth count differs from 60T Gear4
  if (s1.z_wheel !== 60) {
    next.g1_hole_bcd_radius_mm = undefined;
  }
  if (s2.z_wheel !== 60) {
    next.g2_hole_bcd_radius_mm = undefined;
  }

  return next;
}

/**
 * Returns true when `cfg` matches a calculator candidate's 4 tooth counts in compound 2-stage mode.
 */
export function matchesGearCandidateConfig(
  cfg: GearboxConfig,
  cand: TwoStageGearCandidate,
): boolean {
  return (
    cfg.stage_mode === "compound_2stage" &&
    cfg.g1_teeth === cand.stage1.z_wheel &&
    cfg.g2_pinion_teeth === cand.stage1.z_pinion &&
    cfg.g2_wheel_teeth === cand.stage2.z_wheel &&
    cfg.g3_teeth === cand.stage2.z_pinion
  );
}
