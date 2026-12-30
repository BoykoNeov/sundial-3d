//! Raw WebAssembly ABI — no wasm-bindgen, no JS glue generator. The web view
//! instantiates the module, calls an export, then reads f64s out of the
//! shared buffer. Its layout is defined in `layout.rs`, which the web view
//! reads through `sundial_layout`.

use crate::dial::{evaluate_with_skyline, DialConfig, DialType};
use crate::layout::{self, BUFFER_LEN};
use crate::skyline::{sunlit_intervals, Skyline, BINS};
use crate::solar::PolarState;
use crate::vec3::Vec3;

static mut BUFFER: [f64; BUFFER_LEN] = [0.0; BUFFER_LEN];

#[no_mangle]
pub extern "C" fn sundial_buffer_ptr() -> *mut f64 {
    // SAFETY: single-threaded wasm; JS reads the buffer between calls.
    core::ptr::addr_of_mut!(BUFFER) as *mut f64
}

#[no_mangle]
pub extern "C" fn sundial_buffer_len() -> usize {
    BUFFER_LEN
}

fn put_vec(b: &mut [f64; BUFFER_LEN], at: usize, v: Vec3) {
    b[at] = v.x;
    b[at + 1] = v.y;
    b[at + 2] = v.z;
}

/// Writes the buffer layout as JSON into the SVG buffer; returns its length.
#[no_mangle]
pub extern "C" fn sundial_layout() -> usize {
    let json = layout::to_json();
    // SAFETY: single-threaded wasm; JS copies the bytes out immediately.
    unsafe {
        let buf = &mut *core::ptr::addr_of_mut!(SVG_BUFFER);
        buf[..json.len()].copy_from_slice(json.as_bytes());
    }
    json.len()
}

/// The skyline around the dial, which `sundial_evaluate`, `sundial_moon` and
/// `sundial_sunlit` look at. Starts flat.
static mut SKYLINE: Skyline = Skyline::FLAT;

fn skyline() -> Skyline {
    // SAFETY: single-threaded wasm; JS writes the heights between calls.
    unsafe { *core::ptr::addr_of!(SKYLINE) }
}

/// `sundial_skyline_len` heights in degrees for JS to fill in.
#[no_mangle]
pub extern "C" fn sundial_skyline_ptr() -> *mut f64 {
    core::ptr::addr_of_mut!(SKYLINE) as *mut f64
}

#[no_mangle]
pub extern "C" fn sundial_skyline_len() -> usize {
    BINS
}

/// When the Sun shines on a face with normal (nx, ny, nz) during the clock
/// date at `jd_utc`. Returns the number of periods written to the buffer.
#[no_mangle]
pub extern "C" fn sundial_sunlit(
    jd_utc: f64,
    tz_offset_h: f64,
    lat_deg: f64,
    lon_deg: f64,
    nx: f64,
    ny: f64,
    nz: f64,
) -> usize {
    let face = Vec3::new(nx, ny, nz);
    let periods = sunlit_intervals(jd_utc, lat_deg, lon_deg, tz_offset_h, face, &skyline());
    // SAFETY: see sundial_buffer_ptr.
    let b = unsafe { &mut *core::ptr::addr_of_mut!(BUFFER) };
    b[layout::SUNLIT_TOTAL_MIN] = periods.iter().map(|(from, to)| to - from).sum();
    let shown = periods.len().min(layout::MAX_SUNLIT);
    for (i, (from, to)) in periods[..shown].iter().enumerate() {
        b[layout::SUNLIT + 2 * i] = *from;
        b[layout::SUNLIT + 2 * i + 1] = *to;
    }
    shown
}

/// gnomon_override_deg: NaN means "correct for the latitude".
#[no_mangle]
pub extern "C" fn sundial_evaluate(
    jd_utc: f64,
    tz_offset_h: f64,
    latitude_deg: f64,
    longitude_deg: f64,
    dial_type: i32,
    azimuth_deg: f64,
    wall_declination_deg: f64,
    tilt_deg: f64,
    magnetic_declination_deg: f64,
    gnomon_override_deg: f64,
    gnomon_base: f64,
    plane_azimuth_deg: f64,
    plane_tilt_deg: f64,
) {
    let cfg = DialConfig {
        latitude_deg,
        longitude_deg,
        dial_type: DialType::from_i32(dial_type),
        azimuth_deg,
        wall_declination_deg,
        tilt_deg,
        magnetic_declination_deg,
        gnomon_angle_override_deg: if gnomon_override_deg.is_nan() {
            None
        } else {
            Some(gnomon_override_deg)
        },
        gnomon_base,
        plane_azimuth_deg,
        plane_tilt_deg,
        declination_deg: 0.0,
    };
    let ev = evaluate_with_skyline(jd_utc, tz_offset_h, &cfg, &skyline());
    let s = &ev.solar;
    let f = &ev.frame;
    let sh = &ev.shadow;
    // SAFETY: see sundial_buffer_ptr.
    let b = unsafe { &mut *core::ptr::addr_of_mut!(BUFFER) };
    b[layout::DECLINATION_DEG] = s.declination_deg;
    b[layout::EQUATION_OF_TIME_MIN] = s.equation_of_time_min;
    b[layout::HOUR_ANGLE_DEG] = s.hour_angle_deg;
    b[layout::ALTITUDE_DEG] = s.altitude_deg;
    b[layout::AZIMUTH_DEG] = s.azimuth_deg;
    b[layout::APPARENT_SOLAR_TIME_H] = s.apparent_solar_time_h;
    b[layout::MEAN_SOLAR_TIME_H] = s.mean_solar_time_h;
    b[layout::SUNRISE_CLOCK_MIN] = s.sunrise_clock_min;
    b[layout::SUNSET_CLOCK_MIN] = s.sunset_clock_min;
    b[layout::SOLAR_NOON_CLOCK_MIN] = s.solar_noon_clock_min;
    b[layout::DAY_LENGTH_MIN] = s.day_length_min;
    b[layout::POLAR] = match s.polar {
        PolarState::PolarNight => -1.0,
        PolarState::Normal => 0.0,
        PolarState::PolarDay => 1.0,
    };
    put_vec(b, layout::SUN, s.sun_vector);
    b[layout::SHADOW_VALID] = sh.valid as i32 as f64;
    b[layout::SUN_ABOVE_HORIZON] = sh.sun_above_horizon as i32 as f64;
    b[layout::SUN_IN_FRONT] = sh.sun_in_front_of_face as i32 as f64;
    b[layout::SUN_BEHIND_SKYLINE] = sh.sun_behind_skyline as i32 as f64;
    b[layout::SHADOW_ANGLE_DEG] = sh.angle_from_noon_deg;
    b[layout::SHADOW_LENGTH] = sh.length;
    b[layout::INDICATED_TIME_H] = sh.indicated_solar_time_h;
    b[layout::GNOMON_ANGLE_DEG] = f.gnomon_angle_deg;
    b[layout::CORRECT_GNOMON_ANGLE_DEG] = f.correct_gnomon_angle_deg;
    put_vec(b, layout::U, f.u);
    put_vec(b, layout::V, f.v);
    put_vec(b, layout::NORMAL, f.normal);
    put_vec(b, layout::STYLE, f.style);
    put_vec(b, layout::POLAR_AXIS, f.polar_axis);
    put_vec(b, layout::GNOMON_BASE_POINT, f.gnomon_base_point);
    put_vec(b, layout::GNOMON_TIP, f.gnomon_tip);
    put_vec(b, layout::BASE_SHADOW, sh.base_shadow);
    put_vec(b, layout::TIP_SHADOW, sh.tip_shadow);
    b[layout::HOUR_LINE_COUNT] = f.hour_lines.len() as f64;
    b[layout::APPARENT_ALTITUDE_DEG] = s.apparent_altitude_deg;
    b[layout::REFRACTION_DEG] = s.refraction_deg;
    for (i, line) in f.hour_lines.iter().enumerate() {
        let at = layout::HOUR_LINES + i * layout::HOUR_LINE.len();
        b[at..at + layout::HOUR_LINE.len()].copy_from_slice(&[
            line.hour,
            line.angle_from_noon_deg,
            line.engraved() as i32 as f64,
            line.direction.dot(f.u),
            line.direction.dot(f.v),
        ]);
    }
}

/// DST-aware timezone lookup (see tz.rs; the first zone ids are used by PRESETS in web/js/state.js).
#[no_mangle]
pub extern "C" fn sundial_tz_offset(
    zone_id: i32,
    year: i32,
    month: u32,
    day: u32,
    clock_min: f64,
) -> f64 {
    crate::tz::offset_for_local(zone_id, year, month, day, clock_min).0
}

#[no_mangle]
pub extern "C" fn sundial_tz_is_dst(
    zone_id: i32,
    year: i32,
    month: u32,
    day: u32,
    clock_min: f64,
) -> i32 {
    crate::tz::offset_for_local(zone_id, year, month, day, clock_min).1 as i32
}

// --- Printable SVG plate -------------------------------------------------
// Generated into a static buffer; JS reads `sundial_svg_len` bytes from
// `sundial_svg_ptr` and fills the {{TITLE}} placeholder.
const SVG_CAP: usize = 128 * 1024;
static mut SVG_BUFFER: [u8; SVG_CAP] = [0; SVG_CAP];
static mut SVG_LEN: usize = 0;

#[no_mangle]
pub extern "C" fn sundial_svg_ptr() -> *const u8 {
    core::ptr::addr_of!(SVG_BUFFER) as *const u8
}

#[no_mangle]
pub extern "C" fn sundial_svg_len() -> usize {
    unsafe { SVG_LEN }
}

/// Returns the SVG byte length (0 if it somehow exceeds the buffer).
#[no_mangle]
pub extern "C" fn sundial_svg(
    latitude_deg: f64,
    longitude_deg: f64,
    dial_type: i32,
    wall_declination_deg: f64,
    size_mm: f64,
    roman_numerals: i32,
    zodiac_curves: i32,
    clock_tz_offset_h: f64, // NaN = no clock-time curves
    plane_azimuth_deg: f64,
    plane_tilt_deg: f64,
    exotic_hours: i32,
) -> usize {
    let mut cfg = DialConfig::new(latitude_deg, longitude_deg);
    cfg.dial_type = DialType::from_i32(dial_type);
    cfg.wall_declination_deg = wall_declination_deg;
    cfg.plane_azimuth_deg = plane_azimuth_deg;
    cfg.plane_tilt_deg = plane_tilt_deg;
    let svg = crate::svg::generate_svg_with_options(
        &cfg,
        size_mm,
        crate::svg::SvgOptions {
            roman_numerals: roman_numerals != 0,
            zodiac_curves: zodiac_curves != 0,
            clock_tz_offset_h: if clock_tz_offset_h.is_nan() {
                None
            } else {
                Some(clock_tz_offset_h)
            },
            exotic_hours: exotic_hours != 0,
        },
    );
    if svg.len() > SVG_CAP {
        return 0;
    }
    // SAFETY: single-threaded wasm; JS copies the bytes out before next call.
    unsafe {
        let buf = &mut *core::ptr::addr_of_mut!(SVG_BUFFER);
        buf[..svg.len()].copy_from_slice(svg.as_bytes());
        SVG_LEN = svg.len();
        SVG_LEN
    }
}

// --- Mean-time clock curves ----------------------------------------------
const CLOCK_CAP: usize = 366 * 3;
static mut CLOCK_BUFFER: [f64; CLOCK_CAP] = [0.0; CLOCK_CAP];

#[no_mangle]
pub extern "C" fn sundial_clock_curve_ptr() -> *const f64 {
    core::ptr::addr_of!(CLOCK_BUFFER) as *const f64
}

/// Fills the clock buffer with (du, dv, day_of_year) triples; returns count.
#[no_mangle]
pub extern "C" fn sundial_clock_curve(
    latitude_deg: f64,
    longitude_deg: f64,
    dial_type: i32,
    wall_declination_deg: f64,
    plane_azimuth_deg: f64,
    plane_tilt_deg: f64,
    gnomon_base: f64,
    clock_hour: f64,
    tz_offset_h: f64,
    year: i32,
) -> usize {
    let mut cfg = DialConfig::new(latitude_deg, longitude_deg);
    cfg.dial_type = DialType::from_i32(dial_type);
    cfg.wall_declination_deg = wall_declination_deg;
    cfg.plane_azimuth_deg = plane_azimuth_deg;
    cfg.plane_tilt_deg = plane_tilt_deg;
    cfg.gnomon_base = gnomon_base;
    let pts = crate::dial::clock_time_curve(&cfg, clock_hour, tz_offset_h, year);
    // SAFETY: single-threaded wasm; JS copies points out before next call.
    unsafe {
        let buf = &mut *core::ptr::addr_of_mut!(CLOCK_BUFFER);
        for (i, (du, dv, doy)) in pts.iter().enumerate() {
            buf[i * 3] = *du;
            buf[i * 3 + 1] = *dv;
            buf[i * 3 + 2] = *doy as f64;
        }
    }
    pts.len()
}

// --- WMM2025 geomagnetism -------------------------------------------------
#[no_mangle]
pub extern "C" fn sundial_magnetic_declination(lat_deg: f64, lon_deg: f64, year: f64) -> f64 {
    crate::geomag::magnetic_declination(lat_deg, lon_deg, year)
}

#[no_mangle]
pub extern "C" fn sundial_magnetic_inclination(lat_deg: f64, lon_deg: f64, year: f64) -> f64 {
    crate::geomag::magnetic_field(lat_deg, lon_deg, 0.0, year).inclination_deg
}

// --- Timezone abbreviation -------------------------------------------------
static mut ABBREV_BUFFER: [u8; 16] = [0; 16];
static mut ABBREV_LEN: usize = 0;

#[no_mangle]
pub extern "C" fn sundial_tz_abbrev(
    zone_id: i32,
    year: i32,
    month: u32,
    day: u32,
    clock_min: f64,
) -> usize {
    let abbrev = crate::tz::abbrev_for_local(zone_id, year, month, day, clock_min);
    // SAFETY: single-threaded wasm; JS copies the bytes out immediately.
    unsafe {
        let buf = &mut *core::ptr::addr_of_mut!(ABBREV_BUFFER);
        buf[..abbrev.len()].copy_from_slice(abbrev.as_bytes());
        *core::ptr::addr_of_mut!(ABBREV_LEN) = abbrev.len();
    }
    abbrev.len()
}

#[no_mangle]
pub extern "C" fn sundial_tz_abbrev_ptr() -> *const u8 {
    core::ptr::addr_of!(ABBREV_BUFFER) as *const u8
}

/// Exotic hour curve into the shared clock buffer: (du, dv, declination).
/// kind: 0 = Italian, 1 = Babylonian. Returns point count.
#[no_mangle]
pub extern "C" fn sundial_exotic_curve(
    latitude_deg: f64,
    longitude_deg: f64,
    dial_type: i32,
    wall_declination_deg: f64,
    plane_azimuth_deg: f64,
    plane_tilt_deg: f64,
    gnomon_base: f64,
    kind: i32,
    hour: f64,
) -> usize {
    let mut cfg = DialConfig::new(latitude_deg, longitude_deg);
    cfg.dial_type = DialType::from_i32(dial_type);
    cfg.wall_declination_deg = wall_declination_deg;
    cfg.plane_azimuth_deg = plane_azimuth_deg;
    cfg.plane_tilt_deg = plane_tilt_deg;
    cfg.gnomon_base = gnomon_base;
    let kind = if kind == 0 {
        crate::dial::ExoticHours::Italian
    } else {
        crate::dial::ExoticHours::Babylonian
    };
    let pts = crate::dial::exotic_hour_curve(&cfg, kind, hour);
    // SAFETY: single-threaded wasm; JS copies points out before next call.
    unsafe {
        let buf = &mut *core::ptr::addr_of_mut!(CLOCK_BUFFER);
        for (i, (du, dv, decl)) in pts.iter().enumerate() {
            buf[i * 3] = *du;
            buf[i * 3 + 1] = *dv;
            buf[i * 3 + 2] = *decl;
        }
    }
    pts.len()
}

// --- Moon + eclipse ---------------------------------------------------------
/// Fills the moon and eclipse fields of the shared buffer.
#[no_mangle]
pub extern "C" fn sundial_moon(jd_utc: f64, lat_deg: f64, lon_deg: f64) {
    let m = crate::moon::moon_position(jd_utc, lat_deg, lon_deg);
    let e = crate::moon::eclipse_circumstances(jd_utc, lat_deg, lon_deg);
    // SAFETY: single-threaded wasm.
    let b = unsafe { &mut *core::ptr::addr_of_mut!(BUFFER) };
    b[layout::MOON_ALTITUDE_DEG] = m.altitude_deg;
    b[layout::MOON_AZIMUTH_DEG] = m.azimuth_deg;
    b[layout::MOON_ILLUMINATION] = m.illumination;
    b[layout::MOON_AGE_DAYS] = m.age_days;
    b[layout::MOON_CORRECTION_H] = m.correction_h;
    b[layout::MOON_CLASSIC_CORRECTION_H] = m.classic_correction_h;
    b[layout::MOON_DIAL_READING_H] = m.moon_dial_reading_h;
    put_vec(b, layout::MOON_VECTOR, m.vector);
    b[layout::MOON_DISTANCE_KM] = m.distance_km;
    b[layout::ECLIPSE_SEPARATION_DEG] = e.separation_deg;
    b[layout::ECLIPSE_OBSCURATION] = e.obscuration;
    b[layout::ECLIPSE_MAGNITUDE] = e.magnitude;
    b[layout::ECLIPSE_KIND] = match e.kind {
        crate::moon::EclipseKind::None => 0.0,
        crate::moon::EclipseKind::Partial => 1.0,
        crate::moon::EclipseKind::Total => 2.0,
        crate::moon::EclipseKind::Annular => 3.0,
    };
    b[layout::SUN_RADIUS_DEG] = e.sun_radius_deg;
    b[layout::MOON_RADIUS_DEG] = e.moon_radius_deg;
    b[layout::MOON_BEHIND_SKYLINE] = skyline().hides(m.altitude_deg, m.azimuth_deg) as i32 as f64;
}

/// JD of next eclipse maximum at a place, or NaN. Its obscuration goes
/// in the shared buffer.
#[no_mangle]
pub extern "C" fn sundial_next_eclipse(jd_start: f64, lat_deg: f64, lon_deg: f64) -> f64 {
    match crate::moon::next_eclipse(jd_start, lat_deg, lon_deg) {
        Some((jd, obsc)) => {
            // SAFETY: single-threaded wasm.
            let b = unsafe { &mut *core::ptr::addr_of_mut!(BUFFER) };
            b[layout::ECLIPSE_OBSCURATION] = obsc;
            jd
        }
        None => f64::NAN,
    }
}

// --- All IANA zones ---------------------------------------------------------
#[no_mangle]
pub extern "C" fn sundial_zone_count() -> usize {
    crate::tz::zone_count()
}

/// Writes the zone name into the SVG buffer; returns its length.
#[no_mangle]
pub extern "C" fn sundial_zone_name(zone_id: i32) -> usize {
    let name = crate::tz::zone_name(zone_id).unwrap_or("");
    // SAFETY: single-threaded wasm; JS copies the bytes out immediately.
    // Names can exceed the 16-byte abbrev buffer, so use the SVG buffer.
    unsafe {
        let buf = &mut *core::ptr::addr_of_mut!(SVG_BUFFER);
        buf[..name.len()].copy_from_slice(name.as_bytes());
    }
    name.len()
}

#[no_mangle]
pub extern "C" fn sundial_tz_standard_offset(zone_id: i32) -> f64 {
    crate::tz::standard_offset_h(zone_id)
}

/// Present-day daylight-saving offset of a zone, or NaN if it has no DST.
#[no_mangle]
pub extern "C" fn sundial_tz_dst_offset(zone_id: i32) -> f64 {
    crate::tz::dst_offset_h(zone_id).unwrap_or(f64::NAN)
}
