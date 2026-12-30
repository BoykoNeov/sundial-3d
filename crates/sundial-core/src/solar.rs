//! Solar position: Meeus' algorithm (Astronomical Algorithms, ch. 25) with
//! the higher-precision terms: nutation in longitude/obliquity (main terms),
//! aberration, true obliquity, equation of time from right ascension, and
//! Delta-T (TT vs UT) from observed/predicted anchor values. Validated
//! against the NREL SPA worked example to ~0.005 deg. Atmospheric refraction
//! (Saemundsson) is applied to the apparent altitude and the shadow-casting Sun
//! direction; sunrise/sunset use zenith 90.833 deg.

use crate::vec3::Vec3;

pub fn norm360(deg: f64) -> f64 {
    deg.rem_euclid(360.0)
}
pub fn norm180(deg: f64) -> f64 {
    (deg + 180.0).rem_euclid(360.0) - 180.0
}

/// Delta-T = TT - UT1, seconds, interpolated from observed anchor values
/// (Espenak/NASA table, rounded) with a quadratic extrapolation past 2050.
/// A few seconds of error here moves the Sun by ~0.001 deg — negligible for
/// a sundial, but it keeps historical dates honest.
pub fn delta_t_seconds(jd: f64) -> f64 {
    let year = 2000.0 + (jd - 2451545.0) / 365.25;
    const ANCHORS: [(f64, f64); 15] = [
        (1800.0, 13.7),
        (1850.0, 7.1),
        (1900.0, -2.7),
        (1920.0, 21.2),
        (1940.0, 24.3),
        (1960.0, 33.2),
        (1980.0, 50.5),
        (1990.0, 56.9),
        (2000.0, 63.8),
        (2010.0, 66.1),
        (2020.0, 69.4),
        (2030.0, 72.0),
        (2040.0, 79.0),
        (2050.0, 93.0),
        (2100.0, 202.0),
    ];
    if year <= ANCHORS[0].0 {
        return ANCHORS[0].1;
    }
    for w in ANCHORS.windows(2) {
        if year <= w[1].0 {
            let f = (year - w[0].0) / (w[1].0 - w[0].0);
            return w[0].1 + f * (w[1].1 - w[0].1);
        }
    }
    202.0
}

/// Atmospheric refraction in degrees to add to a *geometric* altitude
/// (Saemundsson's formula, Meeus 16.4, standard conditions). Bennett's better
/// known formula is its inverse: it takes the already-refracted altitude and
/// overestimates by ~20% near the horizon if fed a geometric one.
/// ~0.48 deg at geometric altitude 0, ~0.57 where the Sun appears to touch
/// the horizon, ~0.017 at 45.
pub fn refraction_deg(altitude_deg: f64) -> f64 {
    if altitude_deg < -1.0 {
        return 0.0;
    }
    let arcmin = 1.02
        / (altitude_deg + 10.3 / (altitude_deg + 5.11))
            .to_radians()
            .tan();
    (arcmin / 60.0).max(0.0) // the fit dips just below zero at the zenith
}

/// Julian day for a UTC civil date/time. `hour_utc` may be fractional and
/// outside 0..24 (it just shifts the result).
pub fn julian_day(year: i32, month: u32, day: u32, hour_utc: f64) -> f64 {
    // Fliegel & Van Flandern integer algorithm.
    let (y, m) = (year as i64, month as i64);
    let jdn = (1461 * (y + 4800 + (m - 14) / 12)) / 4 + (367 * (m - 2 - 12 * ((m - 14) / 12))) / 12
        - (3 * ((y + 4900 + (m - 14) / 12) / 100)) / 4
        + day as i64
        - 32075;
    jdn as f64 - 0.5 + hour_utc / 24.0
}

#[derive(Clone, Copy, Debug)]
pub struct SolarCoordinates {
    /// Geocentric declination of the Sun, degrees (+ north).
    pub declination_deg: f64,
    /// Equation of time, minutes: apparent solar time = mean solar time + this.
    /// Sign convention: +16 min in early November (sundial runs fast).
    pub equation_of_time_min: f64,
    pub ecliptic_longitude_deg: f64,
    pub obliquity_deg: f64,
    /// Nutation in longitude, degrees (shared with the lunar position).
    pub nutation_longitude_deg: f64,
    /// Earth-Sun distance, AU.
    pub distance_au: f64,
}

pub fn solar_coordinates(jd: f64) -> SolarCoordinates {
    // Ephemeris quantities are functions of Terrestrial Time.
    let jd_tt = jd + delta_t_seconds(jd) / 86400.0;
    let t = (jd_tt - 2451545.0) / 36525.0; // Julian centuries from J2000.0
    let l0 = norm360(280.46646 + t * (36000.76983 + 0.0003032 * t)); // mean longitude
    let m = 357.52911 + t * (35999.05029 - 0.0001537 * t); // mean anomaly
    let e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t); // eccentricity
    let m_r = m.to_radians();
    let centre = (1.914602 - t * (0.004817 + 0.000014 * t)) * m_r.sin()
        + (0.019993 - 0.000101 * t) * (2.0 * m_r).sin()
        + 0.000289 * (3.0 * m_r).sin();
    let true_long = l0 + centre;
    let true_anomaly = m + centre;
    // Earth-Sun distance, AU (for aberration).
    let radius_au = 1.000001018 * (1.0 - e * e) / (1.0 + e * true_anomaly.to_radians().cos());
    // Nutation, main terms (Meeus ch. 22, arcseconds -> degrees).
    let omega = (125.04 - 1934.136 * t).to_radians(); // Moon's ascending node
    let l_sun = l0.to_radians();
    let l_moon = (218.3165 + 481267.8813 * t).to_radians();
    let d_psi = (-17.20 * omega.sin() - 1.32 * (2.0 * l_sun).sin() - 0.23 * (2.0 * l_moon).sin()
        + 0.21 * (2.0 * omega).sin())
        / 3600.0;
    let d_eps = (9.20 * omega.cos() + 0.57 * (2.0 * l_sun).cos() + 0.10 * (2.0 * l_moon).cos()
        - 0.09 * (2.0 * omega).cos())
        / 3600.0;
    // Apparent longitude: true + nutation - aberration (20.4898"/R).
    let lambda = true_long + d_psi - 20.4898 / (3600.0 * radius_au);
    let eps0 = 23.0 + (26.0 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60.0) / 60.0;
    let eps = eps0 + d_eps;
    let lambda_r = lambda.to_radians();
    let eps_r = eps.to_radians();
    let decl = (eps_r.sin() * lambda_r.sin()).asin().to_degrees();
    let right_ascension = norm360(
        (eps_r.cos() * lambda_r.sin())
            .atan2(lambda_r.cos())
            .to_degrees(),
    );
    // Equation of time from mean longitude vs apparent right ascension
    // (Meeus 28.1), minutes. +16 in November, -14 in February.
    let eot = 4.0 * norm180(l0 - 0.0057183 - right_ascension + d_psi * eps_r.cos());
    SolarCoordinates {
        declination_deg: decl,
        equation_of_time_min: eot,
        ecliptic_longitude_deg: norm360(lambda),
        obliquity_deg: eps,
        nutation_longitude_deg: d_psi,
        distance_au: radius_au,
    }
}

/// Unit vector toward the Sun in ENU from latitude, declination, hour angle.
/// Hour angle: 0 at apparent noon, -90 at 06:00 apparent solar time.
pub fn sun_vector(lat_deg: f64, decl_deg: f64, hour_angle_deg: f64) -> Vec3 {
    let (lat, decl, h) = (
        lat_deg.to_radians(),
        decl_deg.to_radians(),
        hour_angle_deg.to_radians(),
    );
    Vec3::new(
        -decl.cos() * h.sin(),
        decl.sin() * lat.cos() - decl.cos() * lat.sin() * h.cos(),
        decl.sin() * lat.sin() + decl.cos() * lat.cos() * h.cos(),
    )
    .normalized()
}

/// Where the Sun appears to stand, refraction included.
#[derive(Clone, Copy, Debug)]
pub struct ApparentSun {
    pub geometric_altitude_deg: f64,
    pub refraction_deg: f64,
    pub altitude_deg: f64,
    /// Compass azimuth: 0 = north, 90 = east, 180 = south.
    pub azimuth_deg: f64,
    /// Unit vector toward the refracted Sun, ENU: the one that casts shadows.
    pub vector: Vec3,
}

pub fn apparent_sun(lat_deg: f64, decl_deg: f64, hour_angle_deg: f64) -> ApparentSun {
    let geometric = sun_vector(lat_deg, decl_deg, hour_angle_deg);
    let geometric_altitude_deg = geometric.z.clamp(-1.0, 1.0).asin().to_degrees();
    let azimuth_deg = norm360(geometric.x.atan2(geometric.y).to_degrees());
    let refraction_deg = refraction_deg(geometric_altitude_deg);
    let altitude_deg = geometric_altitude_deg + refraction_deg;
    let (alt_r, az_r) = (altitude_deg.to_radians(), azimuth_deg.to_radians());
    ApparentSun {
        geometric_altitude_deg,
        refraction_deg,
        altitude_deg,
        azimuth_deg,
        vector: Vec3::new(
            alt_r.cos() * az_r.sin(),
            alt_r.cos() * az_r.cos(),
            alt_r.sin(),
        ),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PolarState {
    Normal,
    PolarDay,
    PolarNight,
}

#[derive(Clone, Copy, Debug)]
pub struct SolarPosition {
    pub declination_deg: f64,
    pub equation_of_time_min: f64,
    pub hour_angle_deg: f64,
    pub altitude_deg: f64,
    /// Altitude including atmospheric refraction.
    pub apparent_altitude_deg: f64,
    pub refraction_deg: f64,
    /// Compass azimuth of the Sun: 0 = north, 90 = east, 180 = south.
    pub azimuth_deg: f64,
    /// Unit vector toward the Sun, ENU.
    pub sun_vector: Vec3,
    /// What a correct sundial reads (hours, 0..24).
    pub apparent_solar_time_h: f64,
    /// Local mean time at this longitude (hours, 0..24).
    pub mean_solar_time_h: f64,
    /// Clock minutes from local midnight of the clock's current date, each
    /// evaluated with the Sun's coordinates at that very event (so they do
    /// not drift as the clock is scrubbed). Sunset can exceed 1440 and
    /// sunrise can be negative. NaN in polar day/night.
    pub sunrise_clock_min: f64,
    pub sunset_clock_min: f64,
    pub solar_noon_clock_min: f64,
    pub day_length_min: f64,
    pub polar: PolarState,
}

/// Full position for an instant. `jd` is UTC; `tz_offset_h` is the clock's
/// offset from UTC (e.g. +1 CET, +2 CEST, -5 EST) and is only used to express
/// sunrise/noon/sunset in clock time. Longitude is degrees east.
pub fn solar_position(jd: f64, lat_deg: f64, lon_deg: f64, tz_offset_h: f64) -> SolarPosition {
    let coords = solar_coordinates(jd);
    let decl = coords.declination_deg;
    let eot = coords.equation_of_time_min;

    let utc_min = (jd + 0.5).fract() * 1440.0;
    // True (apparent) solar time in minutes, NOAA formulation.
    let tst_min = utc_min + eot + 4.0 * lon_deg;
    let hour_angle = norm180(tst_min / 4.0 - 180.0);
    let apparent_h = (tst_min / 60.0).rem_euclid(24.0);
    let mean_h = ((utc_min + 4.0 * lon_deg) / 60.0).rem_euclid(24.0);

    let sun = apparent_sun(lat_deg, decl, hour_angle);

    let (solar_noon_clock_min, sunrise, sunset, day_length, polar) =
        day_events(jd, lat_deg, lon_deg, tz_offset_h);

    SolarPosition {
        declination_deg: decl,
        equation_of_time_min: eot,
        hour_angle_deg: hour_angle,
        altitude_deg: sun.geometric_altitude_deg,
        apparent_altitude_deg: sun.altitude_deg,
        refraction_deg: sun.refraction_deg,
        azimuth_deg: sun.azimuth_deg,
        sun_vector: sun.vector,
        apparent_solar_time_h: apparent_h,
        mean_solar_time_h: mean_h,
        sunrise_clock_min: sunrise,
        sunset_clock_min: sunset,
        solar_noon_clock_min,
        day_length_min: day_length,
        polar,
    }
}

/// Hour angle of sunrise/sunset for zenith 90.833 deg (refraction + solar
/// disc). `Err` carries the polar state when the Sun does not cross it.
fn rise_set_hour_angle(lat_deg: f64, decl_deg: f64) -> Result<f64, PolarState> {
    let (lat, decl) = (lat_deg.to_radians(), decl_deg.to_radians());
    let cos_h0 =
        (90.833_f64.to_radians().cos() - lat.sin() * decl.sin()) / (lat.cos() * decl.cos());
    if cos_h0 < -1.0 {
        Err(PolarState::PolarDay)
    } else if cos_h0 > 1.0 {
        Err(PolarState::PolarNight)
    } else {
        Ok(cos_h0.acos().to_degrees())
    }
}

/// (solar noon, sunrise, sunset, day length, polar state) for the civil date
/// the clock shows at `jd`, in clock minutes from that date's midnight.
fn day_events(
    jd: f64,
    lat_deg: f64,
    lon_deg: f64,
    tz_offset_h: f64,
) -> (f64, f64, f64, f64, PolarState) {
    let clock_min = (jd + 0.5 + tz_offset_h / 24.0).rem_euclid(1.0) * 1440.0;
    let jd_midnight = jd - clock_min / 1440.0;
    let coords_at = |minute: f64| solar_coordinates(jd_midnight + minute / 1440.0);
    let transit = |eot: f64| 720.0 - 4.0 * lon_deg - eot + 60.0 * tz_offset_h;
    // The transit falling on this clock date (offsets far from the longitude,
    // e.g. UTC+14 at 157 W, would otherwise land on a neighbouring day).
    let noon_day = |m: f64| m.rem_euclid(1440.0);
    let mut noon = noon_day(transit(coords_at(720.0).equation_of_time_min));
    noon = noon_day(transit(coords_at(noon).equation_of_time_min));

    let h0 = match rise_set_hour_angle(lat_deg, coords_at(noon).declination_deg) {
        Ok(h0) => h0,
        Err(state) => {
            let length = if state == PolarState::PolarDay {
                1440.0
            } else {
                0.0
            };
            return (noon, f64::NAN, f64::NAN, length, state);
        }
    };
    // Re-evaluate declination and equation of time at each event. If the
    // refinement tips over into polar day/night, keep the last good value.
    let refine = |sign: f64| {
        let mut minute = noon + sign * 4.0 * h0;
        for _ in 0..4 {
            let c = coords_at(minute);
            let Ok(h) = rise_set_hour_angle(lat_deg, c.declination_deg) else {
                break;
            };
            let drift = norm180((transit(c.equation_of_time_min) - noon) / 4.0) * 4.0;
            minute = noon + drift + sign * 4.0 * h;
        }
        minute
    };
    let (sunrise, sunset) = (refine(-1.0), refine(1.0));
    (noon, sunrise, sunset, sunset - sunrise, PolarState::Normal)
}

/// Direction of the elevated celestial pole in ENU — the line a gnomon's
/// style must be parallel to. Northern hemisphere: north and up at the
/// latitude angle. Southern: south and up. On the equator it is horizontal;
/// we return north (a horizontal dial there is degenerate either way).
pub fn polar_axis(lat_deg: f64) -> Vec3 {
    let lat = lat_deg.to_radians();
    let north_pole = Vec3::new(0.0, lat.cos(), lat.sin());
    if lat_deg < 0.0 {
        north_pole * -1.0
    } else {
        north_pole
    }
}
