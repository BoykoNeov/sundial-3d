//! Raw WebAssembly ABI — no wasm-bindgen, no JS glue generator. The web view
//! instantiates the module, calls an export, then reads f64s out of the
//! shared buffer. Layout (indices into the buffer) is mirrored in
//! `web/app.js` as the `F` constants; keep the two in sync.
//!
//! `sundial_evaluate` fills:
//!   0 declination_deg        1 equation_of_time_min   2 hour_angle_deg
//!   3 altitude_deg           4 azimuth_deg            5 apparent_solar_time_h
//!   6 mean_solar_time_h      7 sunrise_clock_min      8 sunset_clock_min
//!   9 solar_noon_clock_min  10 day_length_min        11 polar (-1/0/+1)
//!  12..14 sun vector ENU    15 shadow_valid           16 sun_above_horizon
//!  17 sun_in_front          18 shadow_angle_deg      19 shadow_length
//!  20 indicated_time_h      21 gnomon_angle_deg      22 correct_gnomon_angle
//!  23..25 u                 26..28 v                 29..31 normal
//!  32..34 style             35..37 polar_axis        38..40 gnomon_base_point
//!  41..43 gnomon_tip        44..46 base_shadow       47..49 tip_shadow
//!  50 hour_line_count       then per line, from 51, stride 5:
//!     hour, angle_from_noon_deg, engraved, direction_u, direction_v
//!     (direction in dial coordinates, so the view can draw the ray as
//!      centre + r*(du*u + dv*v) in world space)
//! 136 apparent altitude   137 refraction
//! `sundial_moon` fills 140.. (see there); one call does not disturb the other.

use crate::dial::{evaluate, DialConfig, DialType};
use crate::solar::PolarState;

const BUFFER_LEN: usize = 160; // 51 + 17*5 hour lines, then apparent altitude + refraction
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
    let ev = evaluate(jd_utc, tz_offset_h, &cfg);
    let s = &ev.solar;
    let f = &ev.frame;
    let sh = &ev.shadow;
    // SAFETY: see sundial_buffer_ptr.
    let b = unsafe { &mut *(&raw mut BUFFER) };
    b[0] = s.declination_deg;
    b[1] = s.equation_of_time_min;
    b[2] = s.hour_angle_deg;
    b[3] = s.altitude_deg;
    b[4] = s.azimuth_deg;
    b[5] = s.apparent_solar_time_h;
    b[6] = s.mean_solar_time_h;
    b[7] = s.sunrise_clock_min;
    b[8] = s.sunset_clock_min;
    b[9] = s.solar_noon_clock_min;
    b[10] = s.day_length_min;
    b[11] = match s.polar {
        PolarState::PolarNight => -1.0,
        PolarState::Normal => 0.0,
        PolarState::PolarDay => 1.0,
    };
    b[12] = s.sun_vector.x;
    b[13] = s.sun_vector.y;
    b[14] = s.sun_vector.z;
    b[15] = sh.valid as i32 as f64;
    b[16] = sh.sun_above_horizon as i32 as f64;
    b[17] = sh.sun_in_front_of_face as i32 as f64;
    b[18] = sh.angle_from_noon_deg;
    b[19] = sh.length;
    b[20] = sh.indicated_solar_time_h;
    b[21] = f.gnomon_angle_deg;
    b[22] = f.correct_gnomon_angle_deg;
    let vecs = [
        f.u,
        f.v,
        f.normal,
        f.style,
        f.polar_axis,
        f.gnomon_base_point,
        f.gnomon_tip,
        sh.base_shadow,
        sh.tip_shadow,
    ];
    for (i, v) in vecs.iter().enumerate() {
        b[23 + i * 3] = v.x;
        b[24 + i * 3] = v.y;
        b[25 + i * 3] = v.z;
    }
    b[50] = f.hour_lines.len() as f64;
    b[136] = s.apparent_altitude_deg;
    b[137] = s.refraction_deg;
    for (i, line) in f.hour_lines.iter().enumerate() {
        let o = 51 + i * 5;
        b[o] = line.hour;
        b[o + 1] = line.angle_from_noon_deg;
        b[o + 2] = line.engraved() as i32 as f64;
        b[o + 3] = line.direction.dot(f.u);
        b[o + 4] = line.direction.dot(f.v);
    }
}

/// DST-aware timezone lookup (see tz.rs; zone ids mirror ZONES in app.js).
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
/// Fills buffer[140..] with moon/eclipse values (see F in app.js).
#[no_mangle]
pub extern "C" fn sundial_moon(jd_utc: f64, lat_deg: f64, lon_deg: f64) {
    let m = crate::moon::moon_position(jd_utc, lat_deg, lon_deg);
    let e = crate::moon::eclipse_circumstances(jd_utc, lat_deg, lon_deg);
    // SAFETY: single-threaded wasm.
    let b = unsafe { &mut *core::ptr::addr_of_mut!(BUFFER) };
    b[140] = m.altitude_deg;
    b[141] = m.azimuth_deg;
    b[142] = m.illumination;
    b[143] = m.age_days;
    b[144] = m.correction_h;
    b[145] = m.classic_correction_h;
    b[146] = m.moon_dial_reading_h;
    b[147] = m.vector.x;
    b[148] = m.vector.y;
    b[149] = m.vector.z;
    b[150] = m.distance_km;
    b[151] = e.separation_deg;
    b[152] = e.obscuration;
    b[153] = e.magnitude;
    b[154] = match e.kind {
        crate::moon::EclipseKind::None => 0.0,
        crate::moon::EclipseKind::Partial => 1.0,
        crate::moon::EclipseKind::Total => 2.0,
        crate::moon::EclipseKind::Annular => 3.0,
    };
    b[155] = e.sun_radius_deg;
    b[156] = e.moon_radius_deg;
}

/// JD of next eclipse maximum at a place, or NaN. Obscuration in buffer[152].
#[no_mangle]
pub extern "C" fn sundial_next_eclipse(jd_start: f64, lat_deg: f64, lon_deg: f64) -> f64 {
    match crate::moon::next_eclipse(jd_start, lat_deg, lon_deg) {
        Some((jd, obsc)) => {
            // SAFETY: single-threaded wasm.
            let b = unsafe { &mut *core::ptr::addr_of_mut!(BUFFER) };
            b[152] = obsc;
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
