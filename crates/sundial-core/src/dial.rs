//! Dial geometry and shadow projection.
//!
//! Model: a dial is a plane (unit axes `u`, `v`, normal `n = u x v`) plus a
//! triangular gnomon whose sloping edge — the *style* — should be parallel to
//! Earth's axis. The style's shadow is the time-telling line; the tip of the
//! style (the *nodus*) casts a point shadow that also encodes the date.
//!
//! Construction order matters and mirrors how a real dial is installed:
//!   1. The plane is built for the dial type. A vertical dial's wall
//!      declination rotates the plane, but the style stays polar — that is
//!      exactly why declining-wall hour lines are asymmetric.
//!   2. Hour lines are computed in that correctly-installed frame.
//!   3. Whole-dial azimuth rotation (including a magnetic-north offset) and
//!      mounting tilt then rotate plane, gnomon *and* painted hour lines
//!      together, taking the style out of polar alignment. The shadow then
//!      reads wrong, and `indicated_solar_time_h` quantifies by how much.
//!
//! A gnomon-angle override similarly keeps the painted lines correct for the
//! latitude while tilting the style, to show the error a wrong-latitude
//! gnomon introduces.

use crate::skyline::Skyline;
use crate::solar::{polar_axis, solar_position, sun_vector, SolarPosition};
use crate::vec3::Vec3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DialType {
    Horizontal,
    /// Vertical wall dial. `wall_declination_deg` = 0 faces due south
    /// (northern-hemisphere convention); positive turns the wall's normal
    /// west of south, negative east of south. Use +/-180 for a north wall.
    Vertical,
    /// Plane parallel to the equator, face toward the elevated pole.
    Equatorial,
    /// Analemmatic (human) dial: elliptical hour points on a horizontal
    /// plate; a vertical gnomon (you) stands on the date scale.
    Analemmatic,
    /// General inclining/reclining plane: normal at `plane_azimuth_deg`
    /// compass azimuth, plane `plane_tilt_deg` from horizontal.
    Inclining,
}

impl DialType {
    pub fn from_i32(v: i32) -> Self {
        match v {
            1 => Self::Vertical,
            2 => Self::Equatorial,
            3 => Self::Analemmatic,
            4 => Self::Inclining,
            _ => Self::Horizontal,
        }
    }
    pub fn to_i32(self) -> i32 {
        match self {
            Self::Horizontal => 0,
            Self::Vertical => 1,
            Self::Equatorial => 2,
            Self::Analemmatic => 3,
            Self::Inclining => 4,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct DialConfig {
    pub latitude_deg: f64,
    pub longitude_deg: f64,
    pub dial_type: DialType,
    /// Whole-dial rotation, compass degrees clockwise from true alignment.
    pub azimuth_deg: f64,
    /// Vertical dials only; see `DialType::Vertical`.
    pub wall_declination_deg: f64,
    /// Mounting tilt about the dial's `u` axis, degrees.
    pub tilt_deg: f64,
    /// Added to `azimuth_deg`: set this to the local magnetic declination to
    /// simulate aligning the dial to a compass instead of true north.
    pub magnetic_declination_deg: f64,
    /// Angle between style and dial plane. `None` = correct for the latitude
    /// and dial type. `Some(x)` forces it (the classic wrong-latitude dial).
    pub gnomon_angle_override_deg: Option<f64>,
    /// Length of the gnomon base along the plane, in dial units.
    pub gnomon_base: f64,
    /// Inclining/reclining dial: compass azimuth of the plane normal.
    pub plane_azimuth_deg: f64,
    /// Inclining/reclining dial: plane angle from horizontal
    /// (0 = horizontal, 90 = vertical).
    pub plane_tilt_deg: f64,
    /// Solar declination for the analemmatic dial's date scale position.
    /// Set by `evaluate`; ignored by other dial types.
    pub declination_deg: f64,
}

impl DialConfig {
    pub fn new(latitude_deg: f64, longitude_deg: f64) -> Self {
        Self {
            latitude_deg,
            longitude_deg,
            dial_type: DialType::Horizontal,
            azimuth_deg: 0.0,
            wall_declination_deg: 0.0,
            tilt_deg: 0.0,
            magnetic_declination_deg: 0.0,
            gnomon_angle_override_deg: None,
            gnomon_base: 1.0,
            plane_azimuth_deg: 180.0,
            plane_tilt_deg: 45.0,
            declination_deg: 0.0,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct HourLine {
    /// Apparent solar time the line marks, hours (4..=20).
    pub hour: f64,
    /// Unit direction of the painted ray from the dial centre, ENU.
    pub direction: Vec3,
    /// Angle in dial coordinates from the noon line, degrees; positive toward
    /// the afternoon side. For a horizontal dial at latitude phi this is
    /// atan(sin(phi) * tan(H)); equatorial dials give exactly H.
    pub angle_from_noon_deg: f64,
    /// False when the line is degenerate (style parallel to the plane).
    pub valid: bool,
    /// Whether the Sun can ever shine on the face within an hour of this
    /// time. A south wall never sees the 04:00 Sun, so engraving that line
    /// would be noise; views and plates skip lines with this unset.
    pub reachable: bool,
}

impl HourLine {
    pub fn engraved(&self) -> bool {
        self.valid && self.reachable
    }
}

/// Below this style-to-plate angle a centre-gnomon dial does not work: every
/// hour line collapses onto the style itself (a horizontal dial on the
/// equator, a wall facing due east or west). Such dials need a style raised
/// parallel to the plate, which this model does not build.
pub const MIN_STYLE_ANGLE_DEG: f64 = 0.25;

/// Painted hours run 04:00-20:00 apparent, i.e. hour angles within +/-120
/// degrees; allow two minutes past the last line.
const MAX_PAINTED_HOUR_ANGLE_DEG: f64 = 120.5;

#[derive(Clone, Debug)]
pub struct DialFrame {
    pub u: Vec3,
    pub v: Vec3,
    pub normal: Vec3,
    /// Style direction actually built (after override/rotation), ENU.
    pub style: Vec3,
    /// Correct polar direction for comparison, ENU.
    pub polar_axis: Vec3,
    /// Gnomon triangle: centre (origin), base point on the plane, tip/nodus.
    pub gnomon_base_point: Vec3,
    pub gnomon_tip: Vec3,
    /// Angle between style and plane as built, degrees.
    pub gnomon_angle_deg: f64,
    /// Angle a correct gnomon would make with this plane, degrees.
    pub correct_gnomon_angle_deg: f64,
    pub hour_lines: Vec<HourLine>,
}

#[derive(Clone, Copy, Debug)]
pub struct Shadow {
    /// Sun is above the horizon, clear of the skyline *and* in front of the
    /// dial face.
    pub valid: bool,
    pub sun_above_horizon: bool,
    pub sun_in_front_of_face: bool,
    /// Up, but hidden by something on the local skyline.
    pub sun_behind_skyline: bool,
    /// Shadow of the gnomon base point and of the nodus, ENU, dial centre at
    /// the origin. The style's shadow is the segment origin -> tip_shadow.
    pub base_shadow: Vec3,
    pub tip_shadow: Vec3,
    /// Direction of the style shadow in dial coordinates, degrees from the
    /// noon line (same convention as `HourLine::angle_from_noon_deg`).
    pub angle_from_noon_deg: f64,
    /// |tip_shadow| in dial units — grows toward morning/evening/winter.
    pub length: f64,
    /// Apparent solar time the shadow *indicates* against the painted hour
    /// lines. Equals true apparent time only when the dial is correctly
    /// aligned with a correct gnomon. NaN when there is no shadow or it falls
    /// outside the painted hours.
    pub indicated_solar_time_h: f64,
}

#[derive(Clone, Debug)]
pub struct Evaluation {
    pub solar: SolarPosition,
    pub frame: DialFrame,
    pub shadow: Shadow,
}

/// Can the Sun light the face (and be up) within an hour of this hour angle,
/// on at least one of the solstices or equinoxes?
fn face_lit_near(lat: f64, normal: Vec3, hour_angle_deg: f64) -> bool {
    [-15.0, -7.5, 0.0, 7.5, 15.0].into_iter().any(|dh| {
        [23.44, 0.0, -23.44].into_iter().any(|decl| {
            let sun = sun_vector(lat, decl, hour_angle_deg + dh);
            sun.z > 0.0 && sun.dot(normal) > 1e-6
        })
    })
}

/// Shadow direction of the style for a given hour angle, in the
/// correctly-installed frame. The direction of a polar style's shadow
/// depends only on hour angle, not declination; a solstice declination is
/// used as reference to avoid the equatorial dial's equinox degeneracy
/// (Sun in the plane of the face) and to orient the ray correctly.
fn style_shadow_direction(
    lat: f64,
    style: Vec3,
    normal: Vec3,
    hour_angle_deg: f64,
) -> Option<Vec3> {
    // The shadow *line* depends only on hour angle, but the *ray* direction
    // flips if the reference Sun is behind the face / below the horizon.
    // Pick the solstice declination that puts the Sun most in front of the
    // face, and if even that is behind, flip the ray back so the direction
    // stays continuous in hour angle (04:00 line pointing south-west, etc.).
    let sun = [23.44, -23.44]
        .into_iter()
        .map(|decl| sun_vector(lat, decl, hour_angle_deg))
        .max_by(|a, b| a.dot(normal).partial_cmp(&b.dot(normal)).unwrap())?;
    let denom = sun.dot(normal);
    if denom.abs() < 1e-9 {
        return None;
    }
    let mut d = style - sun * (style.dot(normal) / denom);
    if denom < 0.0 {
        d = d * -1.0;
    }
    if d.length() < 1e-9 {
        None
    } else {
        Some(d.normalized())
    }
}

fn angle_from_noon(dir: Vec3, u: Vec3, v: Vec3) -> f64 {
    // Noon line points along +v on every dial type we build (north on a
    // northern horizontal dial, up a south wall, ...). Afternoon is +u side
    // in the north; the sign flips naturally in the southern hemisphere
    // because the style (and hence the noon shadow) points south there —
    // handled by measuring against the actual noon-line direction below.
    dir.dot(u).atan2(dir.dot(v)).to_degrees()
}

/// Analemmatic ellipse semi-major axis (east-west), dial units.
pub const ANALEMMATIC_M: f64 = 1.5;

/// Hour point on the analemmatic ellipse, dial coordinates (du east, dv north).
pub fn analemmatic_hour_point(lat_deg: f64, hour: f64) -> (f64, f64) {
    let h = (15.0 * (hour - 12.0)).to_radians();
    (
        ANALEMMATIC_M * h.sin(),
        ANALEMMATIC_M * lat_deg.to_radians().sin() * h.cos(),
    )
}

/// Date-scale displacement of the vertical gnomon from the ellipse centre,
/// north positive: M cos(phi) tan(declination).
pub fn analemmatic_date_offset(lat_deg: f64, declination_deg: f64) -> f64 {
    ANALEMMATIC_M * lat_deg.to_radians().cos() * declination_deg.to_radians().tan()
}

/// The noon point lies north of the ellipse centre in the northern
/// hemisphere and south of it in the southern.
fn analemmatic_noon_sign(lat_deg: f64) -> f64 {
    if lat_deg < 0.0 {
        -1.0
    } else {
        1.0
    }
}

/// Apparent solar time read off an analemmatic dial: where the shadow ray
/// from the gnomon foot (`foot_v` on the date scale) along `(su, sv)` crosses
/// the ellipse of hour points. Solved in closed form.
///
/// In the tropics the foot can stand outside the ellipse and the ray crosses
/// it twice — a real ambiguity of these dials, which a reader settles by
/// knowing morning from afternoon; `near_h` plays that part here.
fn analemmatic_indicated_time(cfg: &DialConfig, foot_v: f64, su: f64, sv: f64, near_h: f64) -> f64 {
    // cross(P(H) - foot, s) = 0 with P = M (sin H, sin(lat) cos H)
    //   =>  sv sin H - su sin(lat) cos H = -su foot_v / M
    let k = cfg.latitude_deg.to_radians().sin();
    let (a, b, c) = (sv, -su * k, -su * foot_v / ANALEMMATIC_M);
    let r = a.hypot(b);
    if r < 1e-12 || c.abs() > r {
        return f64::NAN; // the ray misses the ellipse
    }
    let phase = b.atan2(a); // r sin(H + phase) = c
    let first = (c / r).asin();
    let clock_gap = |h: f64| ((h - near_h + 12.0).rem_euclid(24.0) - 12.0).abs();
    [first - phase, std::f64::consts::PI - first - phase]
        .into_iter()
        .map(|h| crate::solar::norm180(h.to_degrees()))
        .filter(|h| h.abs() <= MAX_PAINTED_HOUR_ANGLE_DEG)
        .filter(|&h| {
            // Ahead of the reader, not behind; and an hour the Sun is up.
            let (pu, pv) = analemmatic_hour_point(cfg.latitude_deg, 12.0 + h / 15.0);
            pu * su + (pv - foot_v) * sv > 0.0
        })
        .map(|h| 12.0 + h / 15.0)
        .min_by(|x, y| clock_gap(*x).total_cmp(&clock_gap(*y)))
        .unwrap_or(f64::NAN)
}

fn build_analemmatic_frame(cfg: &DialConfig) -> DialFrame {
    let (u0, v0, n0) = (Vec3::EAST, Vec3::NORTH, Vec3::UP);
    let d = analemmatic_date_offset(cfg.latitude_deg, cfg.declination_deg);
    let base_point = Vec3::new(0.0, d, 0.0);
    let tip = Vec3::new(0.0, d, 0.95); // the person, roughly
    let noon_sign = analemmatic_noon_sign(cfg.latitude_deg);
    let mut hour_lines = Vec::new();
    for h in 4..=20 {
        let (du, dv) = analemmatic_hour_point(cfg.latitude_deg, h as f64);
        hour_lines.push(HourLine {
            hour: h as f64,
            // For this dial type the "direction" is the hour *point* itself.
            direction: Vec3::new(du, dv, 0.0),
            angle_from_noon_deg: du.atan2(dv * noon_sign).to_degrees(),
            valid: true,
            reachable: face_lit_near(cfg.latitude_deg, n0, 15.0 * (h as f64 - 12.0)),
        });
    }
    let total_azimuth = cfg.azimuth_deg + cfg.magnetic_declination_deg;
    let rot = |p: Vec3| -> Vec3 {
        let p = p.rotate_clockwise_about_up(total_azimuth);
        if cfg.tilt_deg.abs() > 1e-12 {
            let axis = u0.rotate_clockwise_about_up(total_azimuth);
            p.rotate_about_axis(axis, cfg.tilt_deg)
        } else {
            p
        }
    };
    for line in &mut hour_lines {
        line.direction = rot(line.direction);
    }
    DialFrame {
        u: rot(u0),
        v: rot(v0),
        normal: rot(n0),
        style: rot(Vec3::UP),
        polar_axis: polar_axis(cfg.latitude_deg),
        gnomon_base_point: rot(base_point),
        gnomon_tip: rot(tip),
        gnomon_angle_deg: 90.0,
        correct_gnomon_angle_deg: 90.0,
        hour_lines,
    }
}

/// Build the dial frame (plane, gnomon, painted hour lines) for a config.
pub fn build_frame(cfg: &DialConfig) -> DialFrame {
    if cfg.dial_type == DialType::Analemmatic {
        return build_analemmatic_frame(cfg);
    }
    let lat = cfg.latitude_deg;
    let polar = polar_axis(lat);

    // --- 1. Plane in the correctly-installed frame -------------------------
    let (u0, v0, n0) = match cfg.dial_type {
        DialType::Horizontal => (Vec3::EAST, Vec3::NORTH, Vec3::UP),
        DialType::Vertical => {
            // Normal azimuth 180 + wall declination (0 = due south).
            let az = (180.0 + cfg.wall_declination_deg).to_radians();
            let n = Vec3::new(az.sin(), az.cos(), 0.0);
            let u = Vec3::EAST.rotate_clockwise_about_up(cfg.wall_declination_deg);
            (u, Vec3::UP, n)
        }
        DialType::Equatorial => {
            let n = polar;
            let u = Vec3::EAST;
            let v = n.cross(u).normalized();
            (u, v, n)
        }
        DialType::Inclining => {
            let az = cfg.plane_azimuth_deg.to_radians();
            let el = (90.0 - cfg.plane_tilt_deg).to_radians(); // normal elevation
            let n = Vec3::new(el.cos() * az.sin(), el.cos() * az.cos(), el.sin());
            // Horizontal axis across the plane; chosen so azimuth 180 (south
            // plane) gives u = east, matching the vertical dial convention.
            let u = Vec3::new(-az.cos(), az.sin(), 0.0);
            let v = n.cross(u).normalized();
            (u, v, n)
        }
        DialType::Analemmatic => unreachable!("handled above"),
    };

    // Style points along the polar axis, flipped if that would bury it in
    // the dial face (e.g. a north-facing wall): the *line* is what matters.
    let mut style_true = polar;
    if style_true.dot(n0) < 0.0 {
        style_true = style_true * -1.0;
    }
    let correct_angle = style_true
        .dot(n0)
        .clamp(-1.0, 1.0)
        .asin()
        .to_degrees()
        .abs();

    // --- 2. Gnomon triangle -------------------------------------------------
    let proj = style_true - n0 * style_true.dot(n0);
    let proj_dir = if proj.length() > 1e-9 {
        proj.normalized()
    } else {
        v0 // equatorial: style is perpendicular, no preferred base direction
    };
    let style0 = match cfg.gnomon_angle_override_deg {
        Some(a) => {
            let a = a.to_radians();
            (proj_dir * a.cos() + n0 * a.sin()).normalized()
        }
        None => style_true,
    };
    let gnomon_angle = style0.dot(n0).clamp(-1.0, 1.0).asin().to_degrees().abs();

    let base = cfg.gnomon_base.max(0.01);
    let proj_s = style0 - n0 * style0.dot(n0);
    let (mut base_point, mut tip) = if proj_s.length() < 1e-9 {
        // Rod gnomon (equatorial dial, or a 90 deg override).
        (Vec3::ZERO, style0 * base)
    } else {
        let b = proj_dir * base;
        let height = base * style0.dot(n0) / proj_s.length();
        (b, b + n0 * height)
    };
    // Keep near-polar / near-equatorial gnomons drawable: shrink the whole
    // triangle (style direction unchanged) if it would tower off the dial.
    let height = tip.dot(n0).abs();
    if height > 2.2 {
        let k = 2.2 / height;
        base_point = base_point * k;
        tip = tip * k;
    }

    // --- 3. Painted hour lines (correct style, correct installation) -------
    // Noon-line direction defines the zero of angle_from_noon; it is +v in
    // the north and -v in the south (noon shadow points south there).
    let noon_dir = style_shadow_direction(lat, style_true, n0, 0.0).unwrap_or(v0);
    let noon_sign = if noon_dir.dot(v0) < 0.0 { -1.0 } else { 1.0 };
    let readable = correct_angle >= MIN_STYLE_ANGLE_DEG;
    let mut hour_lines = Vec::new();
    for h in 4..=20 {
        let hour_angle = 15.0 * (h as f64 - 12.0);
        let reachable = face_lit_near(lat, n0, hour_angle);
        match style_shadow_direction(lat, style_true, n0, hour_angle) {
            Some(dir) => {
                let ang = angle_from_noon(dir, u0, v0 * noon_sign);
                hour_lines.push(HourLine {
                    hour: h as f64,
                    direction: dir,
                    angle_from_noon_deg: ang,
                    valid: readable,
                    reachable,
                });
            }
            None => hour_lines.push(HourLine {
                hour: h as f64,
                direction: v0,
                angle_from_noon_deg: f64::NAN,
                valid: false,
                reachable,
            }),
        }
    }

    // --- 4. Whole-dial rotation + tilt (style leaves polar alignment) ------
    let total_azimuth = cfg.azimuth_deg + cfg.magnetic_declination_deg;
    let rot = |p: Vec3| -> Vec3 {
        let p = p.rotate_clockwise_about_up(total_azimuth);
        if cfg.tilt_deg.abs() > 1e-12 {
            let axis = u0.rotate_clockwise_about_up(total_azimuth);
            p.rotate_about_axis(axis, cfg.tilt_deg)
        } else {
            p
        }
    };
    for line in &mut hour_lines {
        line.direction = rot(line.direction);
    }

    DialFrame {
        u: rot(u0),
        v: rot(v0),
        normal: rot(n0),
        style: rot(style0),
        polar_axis: polar,
        gnomon_base_point: rot(base_point),
        gnomon_tip: rot(tip),
        gnomon_angle_deg: gnomon_angle,
        correct_gnomon_angle_deg: correct_angle,
        hour_lines,
    }
}

/// Project a point along the Sun's rays onto the dial plane (through origin).
pub fn project_onto_plane(point: Vec3, sun: Vec3, normal: Vec3) -> Option<Vec3> {
    let denom = sun.dot(normal);
    if denom.abs() < 1e-12 {
        return None;
    }
    Some(point - sun * (point.dot(normal) / denom))
}

/// +1 when the noon line runs along +v in dial coordinates, -1 along -v.
fn noon_sign(frame: &DialFrame) -> f64 {
    let down = frame
        .hour_lines
        .iter()
        .any(|l| l.hour == 12.0 && l.direction.dot(frame.v) < 0.0);
    if down {
        -1.0
    } else {
        1.0
    }
}

/// Apparent solar time a shadow direction indicates against the painted hour
/// lines. NaN outside the painted hours (04:00-20:00 apparent, e.g. under the
/// midnight Sun) and on dials whose hour lines are degenerate.
///
/// Exact inversion: hour line, style and the Sun that draws it are coplanar,
/// so removing the style component from the shadow direction leaves the
/// direction *away* from the Sun within the equatorial plane — whose angle
/// from the meridian is the hour angle.
fn indicated_time(cfg: &DialConfig, frame: &DialFrame, shadow_dir: Vec3) -> f64 {
    if frame.correct_gnomon_angle_deg < MIN_STYLE_ANGLE_DEG {
        return f64::NAN;
    }
    // The painted lines turn with the dial, so carry the shadow back into
    // the correctly installed frame through its dial coordinates.
    let flat = build_frame(&installed(cfg));
    let d = flat.u * shadow_dir.dot(frame.u) + flat.v * shadow_dir.dot(frame.v);
    let toward_sun = flat.style * d.dot(flat.style) - d;
    let meridian = sun_vector(cfg.latitude_deg, 0.0, 0.0);
    let hour_angle = (-toward_sun.x).atan2(toward_sun.dot(meridian)).to_degrees();
    if hour_angle.abs() > MAX_PAINTED_HOUR_ANGLE_DEG {
        return f64::NAN;
    }
    12.0 + hour_angle / 15.0
}

/// The same dial, correctly installed: what the hour lines are painted for.
fn installed(cfg: &DialConfig) -> DialConfig {
    DialConfig {
        azimuth_deg: 0.0,
        magnetic_declination_deg: 0.0,
        tilt_deg: 0.0,
        gnomon_angle_override_deg: None,
        ..*cfg
    }
}

/// Everything for one dial at one instant: solar position, frame, shadow.
pub fn evaluate(jd_utc: f64, tz_offset_h: f64, cfg: &DialConfig) -> Evaluation {
    evaluate_with_skyline(jd_utc, tz_offset_h, cfg, &Skyline::FLAT)
}

/// `evaluate` for a dial with things around it that can hide the Sun.
pub fn evaluate_with_skyline(
    jd_utc: f64,
    tz_offset_h: f64,
    cfg: &DialConfig,
    skyline: &Skyline,
) -> Evaluation {
    let solar = solar_position(jd_utc, cfg.latitude_deg, cfg.longitude_deg, tz_offset_h);
    let mut cfg_owned = *cfg;
    cfg_owned.declination_deg = solar.declination_deg;
    let cfg = &cfg_owned;
    let frame = build_frame(cfg);
    let sun = solar.sun_vector;
    // The refracted Sun casts the shadow, so it is also what must be up.
    let above = solar.apparent_altitude_deg > 0.0;
    let in_front = sun.dot(frame.normal) > 1e-9;
    let hidden = skyline.hides(solar.apparent_altitude_deg, solar.azimuth_deg);
    let valid = above && in_front && !hidden;

    let (base_shadow, tip_shadow) = if valid {
        (
            project_onto_plane(frame.gnomon_base_point, sun, frame.normal).unwrap_or(Vec3::ZERO),
            project_onto_plane(frame.gnomon_tip, sun, frame.normal).unwrap_or(Vec3::ZERO),
        )
    } else {
        (Vec3::ZERO, Vec3::ZERO)
    };

    let (angle, length, indicated) = if cfg.dial_type == DialType::Analemmatic {
        if valid {
            let dir = tip_shadow - base_shadow;
            let (su, sv) = (dir.dot(frame.u), dir.dot(frame.v));
            (
                su.atan2(sv * analemmatic_noon_sign(cfg.latitude_deg))
                    .to_degrees(),
                dir.length(),
                analemmatic_indicated_time(
                    cfg,
                    frame.gnomon_base_point.dot(frame.v),
                    su,
                    sv,
                    solar.apparent_solar_time_h,
                ),
            )
        } else {
            (f64::NAN, 0.0, f64::NAN)
        }
    } else if valid && tip_shadow.length() > 1e-9 {
        (
            angle_from_noon(tip_shadow, frame.u, frame.v * noon_sign(&frame)),
            tip_shadow.length(),
            indicated_time(cfg, &frame, tip_shadow.normalized()),
        )
    } else {
        (f64::NAN, 0.0, f64::NAN)
    };

    Evaluation {
        solar,
        frame,
        shadow: Shadow {
            valid,
            sun_above_horizon: above,
            sun_in_front_of_face: in_front,
            sun_behind_skyline: hidden,
            base_shadow,
            tip_shadow,
            angle_from_noon_deg: angle,
            length,
            indicated_solar_time_h: indicated,
        },
    }
}

/// Classic closed-form hour-line angle from the noon line, for the three
/// standard dials (no wall declination). The general vector construction in
/// `build_frame` must agree with these; tests assert that it does.
pub fn hour_line_angle_formula(lat_deg: f64, dial_type: DialType, hour: f64) -> f64 {
    let h = (15.0 * (hour - 12.0)).to_radians();
    let lat = lat_deg.to_radians();
    let k = match dial_type {
        DialType::Horizontal => lat.sin(),
        DialType::Vertical => lat.cos(),
        DialType::Equatorial => 1.0,
        // No closed form in this convention; use painted_line_direction.
        DialType::Analemmatic | DialType::Inclining => return f64::NAN,
    };
    // Positive toward the afternoon side in both hemispheres, so the
    // latitude factor enters by magnitude (the noon line itself flips
    // from north to south across the equator). atan2 form keeps the
    // quadrant: before 06:00 / after 18:00 the lines point back past
    // the east-west line, |angle| > 90 deg.
    (k.abs() * h.sin()).atan2(h.cos()).to_degrees()
}

/// Painted hour-line direction in dial coordinates (du, dv) for a fractional
/// apparent solar hour, correctly installed. Used for half-hour lines and
/// the printable plate.
pub fn painted_line_direction(cfg: &DialConfig, hour: f64) -> Option<(f64, f64)> {
    if cfg.dial_type == DialType::Analemmatic {
        return Some(analemmatic_hour_point(cfg.latitude_deg, hour));
    }
    let frame = build_frame(&installed(cfg));
    let dir = style_shadow_direction(
        cfg.latitude_deg,
        frame.style,
        frame.normal,
        15.0 * (hour - 12.0),
    )?;
    Some((dir.dot(frame.u), dir.dot(frame.v)))
}

/// Nodus (gnomon tip) shadow in dial coordinates for a given declination and
/// hour angle — the locus over hour angle is a date curve on the plate.
/// None when the Sun is below the horizon or behind the face.
pub fn nodus_shadow_dial_coords(
    cfg: &DialConfig,
    declination_deg: f64,
    hour_angle_deg: f64,
) -> Option<(f64, f64)> {
    if cfg.dial_type == DialType::Analemmatic {
        return None; // the "nodus" is a person; date curves don't apply
    }
    let frame = build_frame(&installed(cfg));
    let sun = sun_vector(cfg.latitude_deg, declination_deg, hour_angle_deg);
    if sun.z <= 0.0 || sun.dot(frame.normal) <= 1e-9 {
        return None;
    }
    let shadow = project_onto_plane(frame.gnomon_tip, sun, frame.normal)?;
    Some((shadow.dot(frame.u), shadow.dot(frame.v)))
}

/// Clock time corresponding to an apparent solar time reading, given the
/// longitude correction and equation of time: apparent = clock +
/// 4*(lon - 15*tz) minutes + EoT.
pub fn clock_from_apparent(
    apparent_h: f64,
    longitude_deg: f64,
    tz_offset_h: f64,
    eot_min: f64,
) -> f64 {
    apparent_h - (4.0 * (longitude_deg - 15.0 * tz_offset_h) + eot_min) / 60.0
}

/// Mean-time (clock) hour curve: locus of the nodus shadow at a fixed clock
/// time over a year — the figure-8 analemma correction engraved for that
/// hour, so the dial can be read in clock time. `tz_offset_h` is the fixed
/// offset the engraving assumes (standard time, or standard+1 for a
/// daylight-time dial). Returns (du, dv, day_of_year) points in dial coords.
pub fn clock_time_curve(
    cfg: &DialConfig,
    clock_hour: f64,
    tz_offset_h: f64,
    year: i32,
) -> Vec<(f64, f64, u32)> {
    if cfg.dial_type == DialType::Analemmatic {
        return Vec::new();
    }
    let frame = build_frame(&installed(cfg));
    let mut pts = Vec::new();
    let days = (crate::tz::days_from_civil(year + 1, 1, 1) - crate::tz::days_from_civil(year, 1, 1))
        as u32;
    for doy in 0..days {
        // Julian day of this date at the given clock time.
        let jd = crate::solar::julian_day(year, 1, 1, clock_hour - tz_offset_h) + doy as f64;
        let coords = crate::solar::solar_coordinates(jd);
        let apparent_h = clock_hour
            + (4.0 * (cfg.longitude_deg - 15.0 * tz_offset_h) + coords.equation_of_time_min) / 60.0;
        let hour_angle = 15.0 * (apparent_h - 12.0);
        let sun = sun_vector(cfg.latitude_deg, coords.declination_deg, hour_angle);
        if sun.z <= 0.0 || sun.dot(frame.normal) <= 1e-9 {
            continue;
        }
        if let Some(shadow) = project_onto_plane(frame.gnomon_tip, sun, frame.normal) {
            pts.push((shadow.dot(frame.u), shadow.dot(frame.v), doy));
        }
    }
    pts
}

/// Which exotic hour system: Italian (from sunset, 24 = sunset) or
/// Babylonian (from sunrise, 0 = sunrise).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExoticHours {
    Italian,
    Babylonian,
}

/// Sunrise/sunset hour angle magnitude H0 (degrees) for a declination,
/// geometric horizon. NaN in polar day/night.
pub fn sunrise_hour_angle(lat_deg: f64, declination_deg: f64) -> f64 {
    let cos_h0 = -lat_deg.to_radians().tan() * declination_deg.to_radians().tan();
    if cos_h0 < -1.0 || cos_h0 > 1.0 {
        f64::NAN
    } else {
        cos_h0.acos().to_degrees()
    }
}

/// Italian and Babylonian hour readings for an apparent solar time, given
/// the sunrise hour angle. Italian 24 = sunset; Babylonian 0 = sunrise.
/// At the equinox noon reads Italian 18, Babylonian 6.
pub fn exotic_hour_readings(apparent_h: f64, h0_deg: f64) -> (f64, f64) {
    let italian = (apparent_h + 12.0 - h0_deg / 15.0).rem_euclid(24.0);
    let babylonian = (apparent_h - 12.0 + h0_deg / 15.0).rem_euclid(24.0);
    (italian, babylonian)
}

/// Declination step between neighbouring `exotic_hour_curve` points, degrees.
pub const EXOTIC_DECLINATION_STEP_DEG: f64 = 0.586;

/// Engraved line for one exotic hour: locus of the *nodus* shadow when the
/// Italian/Babylonian reading equals `hour`, as declination sweeps the year —
/// the diagonal families on Renaissance dials. Read with the tip of the
/// shadow, like the date curves. Because "n hours from the horizon" is a
/// great circle, each one is a straight line on any flat dial.
///   Italian:    H = 15*(hour-24) + H0(decl)
///   Babylonian: H = 15*hour - H0(decl)
/// Returns (du, dv, declination_deg) points in dial coordinates.
pub fn exotic_hour_curve(cfg: &DialConfig, kind: ExoticHours, hour: f64) -> Vec<(f64, f64, f64)> {
    if cfg.dial_type == DialType::Analemmatic {
        return Vec::new();
    }
    let frame = build_frame(&installed(cfg));
    let mut pts = Vec::new();
    for i in -40..=40 {
        let decl = i as f64 * EXOTIC_DECLINATION_STEP_DEG;
        let h0 = sunrise_hour_angle(cfg.latitude_deg, decl);
        if !h0.is_finite() {
            continue;
        }
        let hour_angle = match kind {
            ExoticHours::Italian => 15.0 * (hour - 24.0) + h0,
            ExoticHours::Babylonian => 15.0 * hour - h0,
        };
        if hour_angle.abs() >= h0 {
            continue; // before sunrise or after sunset at this declination
        }
        let sun = sun_vector(cfg.latitude_deg, decl, hour_angle);
        if sun.dot(frame.normal) <= 1e-9 {
            continue;
        }
        if let Some(shadow) = project_onto_plane(frame.gnomon_tip, sun, frame.normal) {
            pts.push((shadow.dot(frame.u), shadow.dot(frame.v), decl));
        }
    }
    pts
}
