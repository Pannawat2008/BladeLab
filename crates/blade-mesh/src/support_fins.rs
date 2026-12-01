//! Parametric vertical breakaway support fins for upright 3D-printed blades.
//!
//! Inspired by `gittrahan/support-fins` Sway Braces (`docs/FIN-SPEC.md`), this
//! module generates thin vertical buttress ribs standing edge-on from each
//! segment's build-plate base (`z_a`) with wide bed-adhesion feet, outer
//! T-flanges on leading/trailing-edge fins, a calibrated breakaway standoff gap
//! (`~0.20 mm`), and 1-layer-tall horizontal breakaway tines (`~0.20 mm` tall)
//! spaced evenly along the height.
//!
//! All geometry is computed directly from [`blade_geom::BladeSurface`] in `f64`
//! without mesh booleans (`D-lead1-005`) and is 100% `wasm32`-clean.

use blade_geom::{BladeSurface, Point3};

use crate::error::MeshError;
use crate::fabrication::{
    compute_split_spans, distance_to_contour, point_in_contour, section_core_station,
    FabricationSpec,
};
use crate::mesh::{Mesh, Triangle};

/// Placement mode for vertical breakaway support fins.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SupportFinMode {
    /// No vertical support fins generated.
    #[default]
    Off,
    /// Fins placed at Leading Edge (LE) and Trailing Edge (TE) only, keeping
    /// the upper and lower aerodynamic airfoil faces completely scar-free.
    Edges,
    /// Fins placed edge-on against the upper and lower airfoil faces for
    /// maximum stiffness across the thin thickness axis.
    Faces,
    /// 4-fin cage combining both Edges (LE + TE) and Faces (Upper + Lower)
    /// for tall or ultra-slender blades.
    Both,
}

/// Parametric configuration for vertical breakaway support fins.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SupportFinSpec {
    /// Fin placement layout (`Off`, `Edges`, `Faces`, or `Both`).
    pub mode: SupportFinMode,
    /// Horizontal breakaway standoff gap between fin inner wall and blade skin in mm.
    pub gap_mm: f64,
    /// Print layer height / 1-layer horizontal tine thickness in mm.
    pub layer_height_mm: f64,
    /// Width of each horizontal breakaway tine bead in mm.
    pub tine_width_mm: f64,
    /// Vertical spacing pitch between horizontal breakaway tines in mm.
    pub tine_spacing_mm: f64,
    /// Fin base depth at the bed as a fraction of segment fin height (e.g. `0.15` = 15%).
    pub depth_ratio: f64,
    /// Vertical rib thickness in mm (`<= 0.1` selects automatic height-scaled
    /// thickness `(1.2 + 0.004 * h).clamp(1.2, 2.4)`).
    pub rib_thickness_mm: f64,
    /// Bed adhesion foot thickness in mm.
    pub foot_height_mm: f64,
    /// Distance in mm to stop below the segment top edge / split joint.
    pub top_clearance_mm: f64,
    /// Height above segment base where the first tine attaches in mm.
    pub grip_start_mm: f64,
    /// Optional absolute Z ceiling in mm (used to stop fins below a bent winglet).
    pub max_span_z_mm: Option<f64>,
    /// Whether to add an outer perpendicular T-flange on LE/TE edge fins.
    pub outer_t_flange: bool,
}

impl Default for SupportFinSpec {
    fn default() -> Self {
        Self {
            mode: SupportFinMode::Off,
            gap_mm: 0.20,
            layer_height_mm: 0.20,
            tine_width_mm: 0.60,
            tine_spacing_mm: 6.0,
            depth_ratio: 0.15,
            rib_thickness_mm: 0.0,
            foot_height_mm: 0.80,
            top_clearance_mm: 1.5,
            grip_start_mm: 6.0,
            max_span_z_mm: None,
            outer_t_flange: true,
        }
    }
}

/// Summary telemetry for generated vertical support fins and breakaway tines.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct SupportFinReport {
    /// Total number of vertical fin ribs generated across active segments.
    pub fin_count: usize,
    /// Total number of 1-layer horizontal breakaway tines generated.
    pub tine_count: usize,
    /// Number of blade segments that received fins.
    pub segment_count: usize,
    /// Total volume of the fin ribs, T-flanges, and bed feet in mm³.
    pub fins_volume_mm3: f64,
    /// Total volume of all horizontal tines in mm³.
    pub tines_volume_mm3: f64,
    /// Estimated sacrificial PLA filament mass (`1.24 g/cm³`) in grams.
    pub estimated_mass_g: f64,
    /// Advisory messages (for example, segments too short for vertical fins).
    pub warnings: Vec<String>,
}

/// Output meshes and summary report from [`build_support_fins`].
#[derive(Debug, Clone, PartialEq, Default)]
pub struct SupportFinOutput {
    /// Closed manifold mesh containing all vertical fin bodies, flanges, and feet.
    pub fins_mesh: Mesh,
    /// Closed manifold mesh containing all 1-layer horizontal breakaway tines.
    pub tines_mesh: Mesh,
    /// Build telemetry and warnings.
    pub report: SupportFinReport,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SlotKind {
    LeadingEdge,
    TrailingEdge,
    UpperFace,
    LowerFace,
}

#[derive(Debug, Clone, Copy)]
struct StationSample {
    z: f64,
    anchor: [f64; 2],
    dir: [f64; 2],
    perp: [f64; 2],
    inner_offset: f64,
    depth: f64,
    backing_mm: f64,
    edge_width_mm: f64,
    chord_mm: f64,
}

fn sanitize_finite(val: f64, fallback: f64) -> f64 {
    if val.is_finite() {
        val
    } else {
        fallback
    }
}

/// Twice-signed XY area of a 4-point quad ring (positive = CCW).
fn quad_signed_area_xy(ring: &[Point3; 4]) -> f64 {
    let mut sum = 0.0;
    for i in 0..4 {
        let a = ring[i];
        let b = ring[(i + 1) % 4];
        sum += a.x * b.y - b.x * a.y;
    }
    0.5 * sum
}

/// Appends a closed watertight hexahedral/lofted-quad solid from planar 4-point
/// rings (`rings.len() >= 2`), automatically enforcing CCW XY orientation.
fn append_closed_quad_loft(rings: &[[Point3; 4]], mesh: &mut Mesh) -> Result<(), MeshError> {
    if rings.len() < 2 {
        return Ok(());
    }
    let area = quad_signed_area_xy(&rings[0]);
    if !area.is_finite() || area.abs() < 1e-12 {
        return Ok(());
    }
    let flip = area < 0.0;
    let base = u32::try_from(mesh.vertices.len()).map_err(|_| MeshError::TooManyVertices)?;

    for ring in rings {
        let ordered = if flip {
            [ring[0], ring[3], ring[2], ring[1]]
        } else {
            *ring
        };
        mesh.vertices.extend_from_slice(&ordered);
    }

    // Bottom cap (-z outward normal for CCW ring)
    mesh.triangles.push(Triangle::new(base, base + 2, base + 1));
    mesh.triangles.push(Triangle::new(base, base + 3, base + 2));

    // Side walls
    for s in 0..(rings.len() - 1) {
        let r0 = base + (s as u32) * 4;
        let r1 = base + ((s + 1) as u32) * 4;
        for k in 0..4_u32 {
            let kn = (k + 1) % 4;
            mesh.triangles.push(Triangle::new(r0 + k, r0 + kn, r1 + kn));
            mesh.triangles.push(Triangle::new(r0 + k, r1 + kn, r1 + k));
        }
    }

    // Top cap (+z outward normal for CCW ring)
    let top = base + ((rings.len() - 1) as u32) * 4;
    mesh.triangles.push(Triangle::new(top, top + 1, top + 2));
    mesh.triangles.push(Triangle::new(top, top + 2, top + 3));
    Ok(())
}

fn make_quad_ring(
    inner: [f64; 2],
    outer: [f64; 2],
    perp: [f64; 2],
    half_width: f64,
    z: f64,
) -> [Point3; 4] {
    let wx = perp[0] * half_width;
    let wy = perp[1] * half_width;
    [
        Point3 {
            x: inner[0] - wx,
            y: inner[1] - wy,
            z,
        },
        Point3 {
            x: outer[0] - wx,
            y: outer[1] - wy,
            z,
        },
        Point3 {
            x: outer[0] + wx,
            y: outer[1] + wy,
            z,
        },
        Point3 {
            x: inner[0] + wx,
            y: inner[1] + wy,
            z,
        },
    ]
}

fn normalize_2d(dx: f64, dy: f64, fallback: [f64; 2]) -> [f64; 2] {
    let len = dx.hypot(dy);
    if len.is_finite() && len > 1e-9 {
        [dx / len, dy / len]
    } else {
        fallback
    }
}

fn sample_slot_at_section(
    section: &[Point3],
    z: f64,
    slot: SlotKind,
    gap_mm: f64,
    tine_width_mm: f64,
    depth: f64,
) -> StationSample {
    let n = section.len();
    let n_le = n / 2;
    let le = section[n_le];
    let te_top = section[0];
    let te_bot = section[n - 1];
    let te_mid = [0.5 * (te_top.x + te_bot.x), 0.5 * (te_top.y + te_bot.y)];
    let chord_dx = te_mid[0] - le.x;
    let chord_dy = te_mid[1] - le.y;
    let chord_mm = chord_dx.hypot(chord_dy).max(1.0);
    let chord_unit = normalize_2d(chord_dx, chord_dy, [1.0, 0.0]);
    let te_thickness = te_top.distance_to(&te_bot);

    let (_, core_thick, upper_idx, lower_idx) = section_core_station(section);
    let up_pt = section[upper_idx];
    let lo_pt = section[lower_idx];
    let thick_ref = normalize_2d(
        up_pt.x - lo_pt.x,
        up_pt.y - lo_pt.y,
        [-chord_unit[1], chord_unit[0]],
    );

    let (anchor, mut dir, backing_mm, edge_width_mm) = match slot {
        SlotKind::LeadingEdge => (
            [le.x, le.y],
            [-chord_unit[0], -chord_unit[1]],
            chord_mm,
            tine_width_mm,
        ),
        SlotKind::TrailingEdge => (te_mid, chord_unit, chord_mm, te_thickness),
        SlotKind::UpperFace => {
            let prev = section[(upper_idx + n - 1) % n];
            let next = section[(upper_idx + 1) % n];
            let tang = normalize_2d(next.x - prev.x, next.y - prev.y, chord_unit);
            let mut nrm = [-tang[1], tang[0]];
            if nrm[0] * thick_ref[0] + nrm[1] * thick_ref[1] < 0.0 {
                nrm = [-nrm[0], -nrm[1]];
            }
            ([up_pt.x, up_pt.y], nrm, core_thick.max(1.0), tine_width_mm)
        }
        SlotKind::LowerFace => {
            let prev = section[(lower_idx + n - 1) % n];
            let next = section[(lower_idx + 1) % n];
            let tang = normalize_2d(next.x - prev.x, next.y - prev.y, chord_unit);
            let mut nrm = [-tang[1], tang[0]];
            if nrm[0] * (-thick_ref[0]) + nrm[1] * (-thick_ref[1]) < 0.0 {
                nrm = [-nrm[0], -nrm[1]];
            }
            ([lo_pt.x, lo_pt.y], nrm, core_thick.max(1.0), tine_width_mm)
        }
    };

    dir = normalize_2d(dir[0], dir[1], [1.0, 0.0]);
    let perp = [-dir[1], dir[0]];

    // Concave clearance check: nudge inner edge outward in 0.2 mm steps until
    // it clears the airfoil skin by at least ~85% of gap_mm.
    let mut inner_offset = gap_mm;
    for _ in 0..20 {
        let ix = anchor[0] + dir[0] * inner_offset;
        let iy = anchor[1] + dir[1] * inner_offset;
        if !point_in_contour(section, ix, iy)
            && distance_to_contour(section, ix, iy) >= gap_mm * 0.85
        {
            break;
        }
        inner_offset += 0.2;
    }

    StationSample {
        z,
        anchor,
        dir,
        perp,
        inner_offset,
        depth,
        backing_mm,
        edge_width_mm,
        chord_mm,
    }
}

fn compute_tine_z_levels(
    z_a: f64,
    z_top: f64,
    grip_start: f64,
    spacing: f64,
    layer_h: f64,
) -> Vec<f64> {
    let z_first = z_a + grip_start;
    let z_last = z_top - layer_h;
    if z_last <= z_first + layer_h * 0.5 {
        return Vec::new();
    }
    let span = z_last - z_first;
    // Keep at least 3 tines when there is vertical room for 3 non-overlapping beads.
    let min_for_3 = (span / 2.0).max(layer_h * 2.0);
    let eff_spacing = if span >= layer_h * 6.0 && (span / spacing).floor() < 2.0 {
        spacing.min(min_for_3)
    } else {
        spacing
    };
    let count = ((span / eff_spacing).floor() as usize) + 1;
    let count = count.clamp(2, 512);
    let mut levels = Vec::with_capacity(count);
    for i in 0..count {
        let frac = (i as f64) / ((count - 1) as f64);
        levels.push(z_first + frac * span);
    }
    levels
}

/// Generates parametric vertical breakaway support fins and 1-layer horizontal
/// tines directly from `surface`, matching `fab`'s segmentation and explode gap.
///
/// When `spec.mode == SupportFinMode::Off`, returns empty meshes and a zeroed
/// report without error.
///
/// # Errors
///
/// Returns [`MeshError`] if `surface` has too few sections/points or surface
/// evaluation fails.
pub fn build_support_fins(
    surface: &BladeSurface,
    fab: &FabricationSpec,
    spec: &SupportFinSpec,
) -> Result<SupportFinOutput, MeshError> {
    if spec.mode == SupportFinMode::Off {
        return Ok(SupportFinOutput::default());
    }
    if surface.section_count() < 2 {
        return Err(MeshError::TooFewSections {
            got: surface.section_count(),
        });
    }
    if surface.point_count() < 3 {
        return Err(MeshError::TooFewContourPoints {
            min: 3,
            got: surface.point_count(),
        });
    }

    let gap_mm = sanitize_finite(spec.gap_mm, 0.20).clamp(0.08, 0.80);
    let layer_h = sanitize_finite(spec.layer_height_mm, 0.20).clamp(0.08, 0.60);
    let tine_w = sanitize_finite(spec.tine_width_mm, 0.60).clamp(0.35, 1.50);
    let tine_spacing = sanitize_finite(spec.tine_spacing_mm, 6.0).clamp(2.5, 30.0);
    let depth_ratio = sanitize_finite(spec.depth_ratio, 0.15).clamp(0.06, 0.45);
    let foot_h_req = sanitize_finite(spec.foot_height_mm, 0.80).clamp(0.4, 2.0);
    let top_clear = sanitize_finite(spec.top_clearance_mm, 1.5).clamp(0.5, 80.0);
    let grip_start = sanitize_finite(spec.grip_start_mm, 6.0).clamp(2.0, 60.0);

    let span_start = surface.span_start_mm();
    let span_end = surface.span_end_mm();
    let split_parts = fab.split_parts.clamp(1, 8);
    let split_bounds = compute_split_spans(span_start, span_end, split_parts, fab.split_ratio);

    let part_range: std::ops::Range<usize> = match fab.active_part {
        Some(idx) if idx < split_parts => idx..(idx + 1),
        _ => 0..split_parts,
    };

    let explode_gap =
        if fab.active_part.is_none() && split_parts > 1 && fab.explode_gap_mm.is_finite() {
            fab.explode_gap_mm.max(0.0)
        } else {
            0.0
        };

    let slots: &[SlotKind] = match spec.mode {
        SupportFinMode::Off => &[],
        SupportFinMode::Edges => &[SlotKind::LeadingEdge, SlotKind::TrailingEdge],
        SupportFinMode::Faces => &[SlotKind::UpperFace, SlotKind::LowerFace],
        SupportFinMode::Both => &[
            SlotKind::LeadingEdge,
            SlotKind::TrailingEdge,
            SlotKind::UpperFace,
            SlotKind::LowerFace,
        ],
    };

    let mut fins_mesh = Mesh::default();
    let mut tines_mesh = Mesh::default();
    let mut fin_count = 0_usize;
    let mut tine_count = 0_usize;
    let mut segment_count = 0_usize;
    let mut warnings = Vec::new();

    for part_idx in part_range {
        let z_a = split_bounds[part_idx];
        let z_b = split_bounds[part_idx + 1];
        let z_shift = (part_idx as f64) * explode_gap;

        let mut z_top = z_b - top_clear;
        if let Some(max_z) = spec.max_span_z_mm.filter(|v| v.is_finite()) {
            z_top = z_top.min(max_z);
        }
        let fin_h = z_top - z_a;
        if fin_h < 12.0 {
            warnings.push(format!(
                "Part {} fin height ({fin_h:.1} mm) is below 12 mm minimum; skipped",
                part_idx + 1
            ));
            continue;
        }

        segment_count += 1;
        let rib_th = if !spec.rib_thickness_mm.is_finite() || spec.rib_thickness_mm <= 0.1 {
            (1.2 + 0.004 * fin_h).clamp(1.2, 2.4)
        } else {
            spec.rib_thickness_mm.clamp(0.8, 4.0)
        };
        let half_rib = 0.5 * rib_th;
        let base_depth = (depth_ratio * fin_h)
            .clamp(10.0, 45.0)
            .min(fin_h * 0.65)
            .max(6.0);
        let top_depth = 4.0_f64.min(base_depth * 0.8);
        let steps = ((fin_h / 4.0).ceil() as usize).clamp(8, 64);

        // Pre-sample sections along this segment once for all active slots.
        let mut sec_cache: Vec<(f64, Vec<Point3>)> = Vec::with_capacity(steps + 1);
        for k in 0..=steps {
            let u = (k as f64) / (steps as f64);
            let z = z_a + u * fin_h;
            let sec = surface.section_at_span_mm(z)?;
            sec_cache.push((z, sec));
        }

        let tine_z_levels = compute_tine_z_levels(z_a, z_top, grip_start, tine_spacing, layer_h);

        for &slot in slots {
            let mut samples = Vec::with_capacity(steps + 1);
            for (k, (z, sec)) in sec_cache.iter().enumerate() {
                let u = (k as f64) / (steps as f64);
                let depth = base_depth * (1.0 - u) + top_depth * u;
                samples.push(sample_slot_at_section(sec, *z, slot, gap_mm, tine_w, depth));
            }

            // 1. Main tapered vertical fin rib
            let mut rib_rings = Vec::with_capacity(samples.len());
            for s in &samples {
                let inner = [
                    s.anchor[0] + s.dir[0] * s.inner_offset,
                    s.anchor[1] + s.dir[1] * s.inner_offset,
                ];
                let outer = [inner[0] + s.dir[0] * s.depth, inner[1] + s.dir[1] * s.depth];
                rib_rings.push(make_quad_ring(
                    inner,
                    outer,
                    s.perp,
                    half_rib,
                    s.z + z_shift,
                ));
            }
            append_closed_quad_loft(&rib_rings, &mut fins_mesh)?;
            fin_count += 1;

            // 2. Outer perpendicular T-flange on LE/TE fins for lateral stiffness
            let flange_hw_base = (base_depth * 0.24).clamp(3.5, 7.5);
            let flange_hw_top = (rib_th * 1.1).clamp(1.6, 2.8);
            if spec.outer_t_flange && matches!(slot, SlotKind::LeadingEdge | SlotKind::TrailingEdge)
            {
                let t_flange = (rib_th * 0.85).clamp(1.0, 1.8);
                let mut flange_rings = Vec::with_capacity(samples.len());
                for (k, s) in samples.iter().enumerate() {
                    let u = (k as f64) / (steps as f64);
                    let f_hw = flange_hw_base * (1.0 - u) + flange_hw_top * u;
                    let outer_x = s.anchor[0] + s.dir[0] * (s.inner_offset + s.depth);
                    let outer_y = s.anchor[1] + s.dir[1] * (s.inner_offset + s.depth);
                    let f_in = [outer_x - s.dir[0] * 0.30, outer_y - s.dir[1] * 0.30];
                    let f_out = [
                        outer_x + s.dir[0] * (t_flange - 0.30),
                        outer_y + s.dir[1] * (t_flange - 0.30),
                    ];
                    flange_rings.push(make_quad_ring(f_in, f_out, s.perp, f_hw, s.z + z_shift));
                }
                append_closed_quad_loft(&flange_rings, &mut fins_mesh)?;
            }

            // 3. Bed adhesion foot seated on segment base z_a (clear of blade skin)
            let s0 = samples[0];
            let foot_h = foot_h_req.min(fin_h * 0.25);
            let foot_inner_off = s0.inner_offset.max(0.40);
            let foot_in = [
                s0.anchor[0] + s0.dir[0] * foot_inner_off,
                s0.anchor[1] + s0.dir[1] * foot_inner_off,
            ];
            let foot_out = [
                s0.anchor[0] + s0.dir[0] * (s0.inner_offset + base_depth + 4.0),
                s0.anchor[1] + s0.dir[1] * (s0.inner_offset + base_depth + 4.0),
            ];
            let foot_hw = (half_rib + 3.5)
                .max(flange_hw_base + 1.5)
                .min((s0.chord_mm * 0.28).max(2.5));
            let foot_rings = [
                make_quad_ring(foot_in, foot_out, s0.perp, foot_hw, z_a + z_shift),
                make_quad_ring(foot_in, foot_out, s0.perp, foot_hw, z_a + foot_h + z_shift),
            ];
            append_closed_quad_loft(&foot_rings, &mut fins_mesh)?;

            // 4. 1-layer horizontal breakaway tines
            for &z_t in &tine_z_levels {
                let z_mid = (z_t + 0.5 * layer_h).clamp(z_a, z_top);
                let u = ((z_mid - z_a) / fin_h).clamp(0.0, 1.0);
                let depth_at_u = base_depth * (1.0 - u) + top_depth * u;
                let sec = surface.section_at_span_mm(z_mid)?;
                let st = sample_slot_at_section(&sec, z_mid, slot, gap_mm, tine_w, depth_at_u);

                let bite_in = if slot == SlotKind::TrailingEdge {
                    0.25_f64.min(st.chord_mm * 0.08).max(0.15)
                } else {
                    0.30_f64
                        .min(st.backing_mm * 0.25)
                        .min(st.chord_mm * 0.20)
                        .max(0.15)
                };
                let fin_embed = (depth_at_u * 0.45).clamp(0.6, 1.5);
                let tw = if slot == SlotKind::TrailingEdge {
                    (st.edge_width_mm * 0.85).clamp(0.42, tine_w)
                } else {
                    tine_w
                };

                let p_blade = [
                    st.anchor[0] - st.dir[0] * bite_in,
                    st.anchor[1] - st.dir[1] * bite_in,
                ];
                let p_fin = [
                    st.anchor[0] + st.dir[0] * (st.inner_offset + fin_embed),
                    st.anchor[1] + st.dir[1] * (st.inner_offset + fin_embed),
                ];
                let tine_rings = [
                    make_quad_ring(p_blade, p_fin, st.perp, 0.5 * tw, z_t + z_shift),
                    make_quad_ring(p_blade, p_fin, st.perp, 0.5 * tw, z_t + layer_h + z_shift),
                ];
                append_closed_quad_loft(&tine_rings, &mut tines_mesh)?;
                tine_count += 1;
            }
        }
    }

    let fins_volume_mm3 = fins_mesh.signed_volume_mm3();
    let tines_volume_mm3 = tines_mesh.signed_volume_mm3();
    let estimated_mass_g = (fins_volume_mm3 + tines_volume_mm3) * 0.00124;

    Ok(SupportFinOutput {
        fins_mesh,
        tines_mesh,
        report: SupportFinReport {
            fin_count,
            tine_count,
            segment_count,
            fins_volume_mm3,
            tines_volume_mm3,
            estimated_mass_g,
            warnings,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{check_mesh, merge_meshes, tessellate_fabricated};
    use blade_model::{resolve, AirfoilSpec, Design};

    fn fixture_surface() -> BladeSurface {
        let json = include_str!("../../../fixtures/naca4412-linear.json");
        let design = Design::from_json(json).expect("valid fixture");
        let resolved = resolve(&design).expect("valid resolve");
        let sections = blade_geom::build_sections(&resolved).expect("valid sections");
        blade_geom::loft(&sections).expect("valid loft")
    }

    fn mesh_z_bounds(mesh: &Mesh) -> (f64, f64) {
        let mut min_z = f64::INFINITY;
        let mut max_z = f64::NEG_INFINITY;
        for v in &mesh.vertices {
            min_z = min_z.min(v.z);
            max_z = max_z.max(v.z);
        }
        (min_z, max_z)
    }

    #[test]
    fn support_fin_modes_off_edges_faces_both_are_watertight_solids() {
        let surface = fixture_surface();
        let fab = FabricationSpec::default();
        let blade = tessellate_fabricated(&surface, &fab).unwrap();

        let off = build_support_fins(&surface, &fab, &SupportFinSpec::default()).unwrap();
        assert!(off.fins_mesh.is_empty());
        assert!(off.tines_mesh.is_empty());
        assert_eq!(off.report.fin_count, 0);

        for (mode, expected_fins) in [
            (SupportFinMode::Edges, 2),
            (SupportFinMode::Faces, 2),
            (SupportFinMode::Both, 4),
        ] {
            let spec = SupportFinSpec {
                mode,
                ..SupportFinSpec::default()
            };
            let out = build_support_fins(&surface, &fab, &spec).unwrap();
            assert_eq!(out.report.fin_count, expected_fins);
            assert_eq!(out.report.segment_count, 1);
            assert!(out.report.tine_count >= expected_fins * 10);
            assert!(out.report.estimated_mass_g > 0.1);

            let fins_rep = check_mesh(&out.fins_mesh);
            assert!(
                fins_rep.is_valid_solid(),
                "{mode:?} fins invalid: {:?}",
                fins_rep.issues()
            );
            let tines_rep = check_mesh(&out.tines_mesh);
            assert!(
                tines_rep.is_valid_solid(),
                "{mode:?} tines invalid: {:?}",
                tines_rep.issues()
            );
            let merged = merge_meshes(&[&blade, &out.fins_mesh, &out.tines_mesh]).unwrap();
            let merged_rep = check_mesh(&merged);
            assert!(
                merged_rep.is_valid_solid(),
                "{mode:?} merged invalid: {:?}",
                merged_rep.issues()
            );
        }
    }

    #[test]
    fn support_fins_stay_watertight_across_library_airfoils_and_schmitz() {
        for json in [
            include_str!("../../../fixtures/naca4412-schmitz.json"),
            include_str!("../../../fixtures/naca4412-linear.json"),
        ] {
            let design = Design::from_json(json).unwrap();
            let resolved = resolve(&design).unwrap();
            let sections = blade_geom::build_sections(&resolved).unwrap();
            let surface = blade_geom::loft(&sections).unwrap();
            let out = build_support_fins(
                &surface,
                &FabricationSpec::default(),
                &SupportFinSpec {
                    mode: SupportFinMode::Both,
                    ..SupportFinSpec::default()
                },
            )
            .unwrap();
            assert!(check_mesh(&out.fins_mesh).is_valid_solid());
            assert!(check_mesh(&out.tines_mesh).is_valid_solid());
        }

        let json = include_str!("../../../fixtures/naca4412-linear.json");
        for name in ["SG6043", "SD7062", "E387", "S833"] {
            let mut design = Design::from_json(json).unwrap();
            for st in &mut design.airfoils {
                st.airfoil = AirfoilSpec::Named {
                    name: name.to_string(),
                };
            }
            let resolved = resolve(&design).unwrap();
            let sections = blade_geom::build_sections(&resolved).unwrap();
            let surface = blade_geom::loft(&sections).unwrap();
            let out = build_support_fins(
                &surface,
                &FabricationSpec::default(),
                &SupportFinSpec {
                    mode: SupportFinMode::Both,
                    ..SupportFinSpec::default()
                },
            )
            .unwrap();
            assert!(
                check_mesh(&out.fins_mesh).is_valid_solid(),
                "{name} fins solid"
            );
            assert!(
                check_mesh(&out.tines_mesh).is_valid_solid(),
                "{name} tines solid"
            );
        }
    }

    #[test]
    fn split_blade_seats_each_segment_fins_on_its_own_base_plane() {
        let surface = fixture_surface();
        let bounds =
            compute_split_spans(surface.span_start_mm(), surface.span_end_mm(), 2, Some(0.5));
        let spec = SupportFinSpec {
            mode: SupportFinMode::Both,
            ..SupportFinSpec::default()
        };

        for part in [0_usize, 1_usize] {
            let fab = FabricationSpec {
                split_parts: 2,
                split_ratio: Some(0.5),
                active_part: Some(part),
                ..FabricationSpec::default()
            };
            let out = build_support_fins(&surface, &fab, &spec).unwrap();
            assert_eq!(out.report.segment_count, 1);
            assert_eq!(out.report.fin_count, 4);
            let (min_z, max_z) = mesh_z_bounds(&out.fins_mesh);
            assert!(
                (min_z - bounds[part]).abs() < 1e-9,
                "part {part} fin min_z {min_z} != {}",
                bounds[part]
            );
            assert!(
                max_z <= bounds[part + 1] - spec.top_clearance_mm + 1e-9,
                "part {part} fin max_z {max_z} exceeded ceiling"
            );
            assert!(check_mesh(&out.fins_mesh).is_valid_solid());
            assert!(check_mesh(&out.tines_mesh).is_valid_solid());
        }
    }

    #[test]
    fn max_span_z_clamps_fin_top_for_winglets_and_short_segments_warn_cleanly() {
        let surface = fixture_surface();
        let fab = FabricationSpec::default();
        let spec = SupportFinSpec {
            mode: SupportFinMode::Both,
            max_span_z_mm: Some(540.0),
            ..SupportFinSpec::default()
        };
        let out = build_support_fins(&surface, &fab, &spec).unwrap();
        let (_, max_z) = mesh_z_bounds(&out.fins_mesh);
        assert!(max_z <= 540.0 + 1e-9, "winglet ceiling violated: {max_z}");

        // Ultra-short blade (< 12 mm): returns empty meshes + warning without panicking
        let af = blade_geom::Naca4::new(0.04, 0.4, 0.12)
            .unwrap()
            .surface(40.0, 21)
            .unwrap();
        let s0 = blade_geom::Section3D::from_airfoil(&af, 40.0, 5.0, 0.25, 10.0).unwrap();
        let s1 = blade_geom::Section3D::from_airfoil(&af, 40.0, 5.0, 0.25, 18.0).unwrap();
        let short_surf = blade_geom::loft(&[s0, s1]).unwrap();
        let short_out = build_support_fins(
            &short_surf,
            &fab,
            &SupportFinSpec {
                mode: SupportFinMode::Both,
                ..SupportFinSpec::default()
            },
        )
        .unwrap();
        assert!(short_out.fins_mesh.is_empty());
        assert!(short_out.tines_mesh.is_empty());
        assert_eq!(short_out.report.warnings.len(), 1);
    }
}
