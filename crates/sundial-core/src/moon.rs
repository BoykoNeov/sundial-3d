//! Lunar position (Meeus, Astronomical Algorithms ch. 47, main periodic
//! terms): ecliptic longitude/latitude to ~0.3 deg, distance to ~1000 km —
//! plenty for a moonlight shadow and eclipse circumstances at sundial
//! scale. Also phase/age and the classic moon-dial correction.

use crate::solar::{delta_t_seconds, norm180, norm360, solar_coordinates, sun_vector};
use crate::vec3::Vec3;

#[derive(Clone, Copy, Debug)]
pub struct MoonPosition {
    pub right_ascension_deg: f64,
    pub declination_deg: f64,
    pub ecliptic_longitude_deg: f64,
    pub ecliptic_latitude_deg: f64,
    pub distance_km: f64,
    /// Topocentric altitude (parallax-corrected), degrees.
    pub altitude_deg: f64,
    pub azimuth_deg: f64,
    /// Unit vector toward the Moon (topocentric), ENU.
    pub vector: Vec3,
    pub hour_angle_deg: f64,
    /// Illuminated fraction of the disc, 0..1.
    pub illumination: f64,
    /// Days since new moon (from elongation), 0..29.53.
    pub age_days: f64,
    /// Sun-Moon elongation, degrees.
    pub elongation_deg: f64,
    /// Exact correction: solar time = moon-dial reading + this, hours.
    pub correction_h: f64,
    /// Classic rule-of-thumb correction: age in days * 48 minutes.
    pub classic_correction_h: f64,
    /// What a correct sundial reads by moonlight (hours, 0..24).
    pub moon_dial_reading_h: f64,
}

/// Greenwich mean sidereal time, degrees.
pub fn gmst_deg(jd_utc: f64) -> f64 {
    let t = (jd_utc - 2451545.0) / 36525.0;
    norm360(
        280.46061837 + 360.98564736629 * (jd_utc - 2451545.0)
            + 0.000387933 * t * t
            - t * t * t / 38710000.0,
    )
}

pub fn moon_position(jd_utc: f64, lat_deg: f64, lon_deg: f64) -> MoonPosition {
    let jd_tt = jd_utc + delta_t_seconds(jd_utc) / 86400.0;
    let t = (jd_tt - 2451545.0) / 36525.0;
    let l_prime = 218.3164477 + 481267.88123421 * t; // mean longitude
    let d = 297.8501921 + 445267.1114034 * t; // mean elongation
    let m = 357.5291092 + 35999.0502909 * t; // Sun mean anomaly
    let m_prime = 134.9633964 + 477198.8675055 * t; // Moon mean anomaly
    let f = 93.2720950 + 483202.0175233 * t; // argument of latitude
    let e = 1.0 - 0.002516 * t - 0.0000074 * t * t;
    let s = |deg: f64| deg.to_radians().sin();
    let c = |deg: f64| deg.to_radians().cos();

    // Periodic terms (Meeus Table 47.A, largest first), degrees / km.
    let sigma_l = 6.288774 * s(m_prime)
        + 1.274027 * s(2.0 * d - m_prime)
        + 0.658314 * s(2.0 * d)
        + 0.213618 * s(2.0 * m_prime)
        - 0.185116 * e * s(m)
        - 0.114332 * s(2.0 * f)
        + 0.058793 * s(2.0 * d - 2.0 * m_prime)
        + 0.057066 * e * s(2.0 * d - m - m_prime)
        + 0.053322 * s(2.0 * d + m_prime)
        + 0.045758 * e * s(2.0 * d - m)
        - 0.040923 * e * s(m - m_prime)
        - 0.034720 * s(d)
        - 0.030383 * e * s(m + m_prime)
        + 0.015327 * s(2.0 * f - 2.0 * d)
        - 0.012528 * s(m_prime + 2.0 * f)
        + 0.010980 * s(m_prime - 2.0 * f)
        + 0.010675 * s(4.0 * d - m_prime)
        + 0.010034 * s(3.0 * m_prime)
        + 0.008548 * s(4.0 * d - 2.0 * m_prime)
        - 0.007888 * e * s(2.0 * d + m - m_prime)
        - 0.006766 * e * s(2.0 * d + m)
        - 0.005163 * s(d - m_prime)
        + 0.004987 * e * s(d + m)
        + 0.004036 * e * s(2.0 * d - m + m_prime);
    let sigma_b = 5.128122 * s(f)
        + 0.280602 * s(m_prime + f)
        + 0.277693 * s(m_prime - f)
        + 0.173237 * s(2.0 * d - f)
        + 0.055413 * s(2.0 * d + m_prime + f)
        + 0.046271 * s(2.0 * d - m_prime - f)
        + 0.032573 * s(2.0 * d + f)
        + 0.017198 * s(2.0 * m_prime + f)
        + 0.009267 * s(2.0 * d + m_prime - f)
        + 0.008823 * s(2.0 * m_prime - f)
        + 0.008247 * e * s(2.0 * d - m - f)
        + 0.004200 * s(2.0 * d - m_prime + f);
    let sigma_r = -20905.355 * c(m_prime)
        - 3699.111 * c(2.0 * d - m_prime)
        - 2955.968 * c(2.0 * d)
        - 569.925 * c(2.0 * m_prime)
        + 246.158 * e * c(m)
        - 204.586 * c(2.0 * f)
        - 170.733 * c(2.0 * d - 2.0 * m_prime)
        - 152.138 * e * c(2.0 * d - m - m_prime)
        - 129.620 * c(2.0 * d + m_prime)
        + 108.743 * e * c(2.0 * d - m)
        + 104.755 * e * c(m - m_prime)
        + 79.661 * c(d)
        + 72.655 * e * c(m + m_prime)
        - 53.332 * c(2.0 * d - 2.0 * f);

    let lambda = norm360(l_prime + sigma_l);
    let beta = sigma_b;
    let distance_km = 385000.56 + sigma_r;

    let sun = solar_coordinates(jd_utc);
    let eps = sun.obliquity_deg.to_radians();
    let (lam, bet) = (lambda.to_radians(), beta.to_radians());
    let ra = norm360(
        (lam.sin() * eps.cos() - bet.tan() * eps.sin())
            .atan2(lam.cos())
            .to_degrees(),
    );
    let dec = (bet.sin() * eps.cos() + bet.cos() * eps.sin() * lam.sin())
        .asin()
        .to_degrees();

    // Sun RA for elongation/correction.
    let sun_lambda = sun.ecliptic_longitude_deg.to_radians();
    let sun_ra = norm360((eps.cos() * sun_lambda.sin()).atan2(sun_lambda.cos()).to_degrees());
    let elongation = norm360(lambda - sun.ecliptic_longitude_deg);
    // k = (1 - cos elongation)/2: 0 at new, 1 at full (latitude ignored).
    let illumination = (1.0 - elongation.to_radians().cos()) / 2.0;
    let age_days = elongation / 360.0 * 29.53058867;
    let correction_h = norm180(ra - sun_ra) / 15.0;

    let hour_angle = norm180(gmst_deg(jd_utc) + lon_deg - ra);
    // Topocentric correction (Meeus ch. 40): parallax shifts RA/Dec by up
    // to ~1 degree — essential for eclipse geometry.
    let lat_r = lat_deg.to_radians();
    let u = (0.99664719 * lat_r.tan()).atan();
    let rho_sin = 0.99664719 * u.sin();
    let rho_cos = u.cos();
    let sin_pi = 6378.14 / distance_km;
    let (h_r, dec_r) = (hour_angle.to_radians(), dec.to_radians());
    let d_alpha = (-rho_cos * sin_pi * h_r.sin())
        .atan2(dec_r.cos() - rho_cos * sin_pi * h_r.cos());
    let dec_topo = ((dec_r.sin() - rho_sin * sin_pi) * d_alpha.cos())
        .atan2(dec_r.cos() - rho_cos * sin_pi * h_r.cos())
        .to_degrees();
    let hour_angle_topo = hour_angle - d_alpha.to_degrees();
    let v_geom = sun_vector(lat_deg, dec_topo, hour_angle_topo);
    let altitude = v_geom.z.clamp(-1.0, 1.0).asin().to_degrees();
    let azimuth = norm360(v_geom.x.atan2(v_geom.y).to_degrees());
    let (alt_r, az_r) = (altitude.to_radians(), azimuth.to_radians());
    let vector = Vec3::new(
        alt_r.cos() * az_r.sin(),
        alt_r.cos() * az_r.cos(),
        alt_r.sin(),
    );

    MoonPosition {
        right_ascension_deg: ra,
        declination_deg: dec,
        ecliptic_longitude_deg: lambda,
        ecliptic_latitude_deg: beta,
        distance_km,
        altitude_deg: altitude,
        azimuth_deg: azimuth,
        vector,
        hour_angle_deg: hour_angle,
        illumination,
        age_days,
        elongation_deg: elongation,
        correction_h,
        classic_correction_h: age_days * 0.8,
        moon_dial_reading_h: (12.0 + hour_angle / 15.0).rem_euclid(24.0),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EclipseKind {
    None,
    Partial,
    Total,
    Annular,
}

#[derive(Clone, Copy, Debug)]
pub struct EclipseCircumstances {
    /// Topocentric Sun-Moon angular separation, degrees.
    pub separation_deg: f64,
    /// Fraction of the Sun's disc area covered, 0..1.
    pub obscuration: f64,
    /// Eclipse magnitude: fraction of Sun's diameter covered.
    pub magnitude: f64,
    pub kind: EclipseKind,
    pub sun_radius_deg: f64,
    pub moon_radius_deg: f64,
}

/// Circle-circle overlap area as a fraction of the Sun's disc.
fn obscuration(sep: f64, r_sun: f64, r_moon: f64) -> f64 {
    if sep >= r_sun + r_moon {
        return 0.0;
    }
    if sep + r_sun.min(r_moon) <= r_sun.max(r_moon) {
        // One disc inside the other.
        return (r_moon / r_sun).powi(2).min(1.0);
    }
    let d = sep;
    let a1 = r_sun * r_sun
        * ((d * d + r_sun * r_sun - r_moon * r_moon) / (2.0 * d * r_sun))
            .clamp(-1.0, 1.0)
            .acos();
    let a2 = r_moon * r_moon
        * ((d * d + r_moon * r_moon - r_sun * r_sun) / (2.0 * d * r_moon))
            .clamp(-1.0, 1.0)
            .acos();
    let a3 = 0.5
        * ((-d + r_sun + r_moon) * (d + r_sun - r_moon) * (d - r_sun + r_moon)
            * (d + r_sun + r_moon))
            .max(0.0)
            .sqrt();
    ((a1 + a2 - a3) / (std::f64::consts::PI * r_sun * r_sun)).clamp(0.0, 1.0)
}

pub fn eclipse_circumstances(jd_utc: f64, lat_deg: f64, lon_deg: f64) -> EclipseCircumstances {
    let sun = crate::solar::solar_position(jd_utc, lat_deg, lon_deg, 0.0);
    let moon = moon_position(jd_utc, lat_deg, lon_deg);
    let sep = sun
        .sun_vector
        .dot(moon.vector)
        .clamp(-1.0, 1.0)
        .acos()
        .to_degrees();
    let r_sun = 0.2666; // mean apparent radius; +-1.7% over the year
    let r_moon = (1737.4 / moon.distance_km).asin().to_degrees();
    let kind = if sep >= r_sun + r_moon {
        EclipseKind::None
    } else if sep + r_sun <= r_moon {
        EclipseKind::Total
    } else if sep + r_moon <= r_sun {
        EclipseKind::Annular
    } else {
        EclipseKind::Partial
    };
    EclipseCircumstances {
        separation_deg: sep,
        obscuration: obscuration(sep, r_sun, r_moon),
        magnitude: ((r_sun + r_moon - sep) / (2.0 * r_sun)).max(0.0),
        kind,
        sun_radius_deg: r_sun,
        moon_radius_deg: r_moon,
    }
}

/// Next solar eclipse visible (obscuration > 1% with the Sun up) at a place,
/// searching up to ~4 years ahead. Returns (jd_utc of maximum, obscuration).
pub fn next_eclipse(jd_start: f64, lat_deg: f64, lon_deg: f64) -> Option<(f64, f64)> {
    let sep_at = |jd: f64| eclipse_circumstances(jd, lat_deg, lon_deg).separation_deg;
    let mut jd = jd_start;
    let end = jd_start + 1461.0;
    let mut prev_sep = sep_at(jd);
    let mut prev_prev_sep = prev_sep;
    while jd < end {
        jd += 0.25;
        let sep = sep_at(jd);
        // Local minimum in separation, close enough to matter.
        if prev_sep < prev_prev_sep && prev_sep <= sep && prev_sep < 1.6 {
            // Ternary refinement around the minimum.
            let (mut lo, mut hi) = (jd - 0.5, jd);
            for _ in 0..48 {
                let m1 = lo + (hi - lo) / 3.0;
                let m2 = hi - (hi - lo) / 3.0;
                if sep_at(m1) < sep_at(m2) {
                    hi = m2;
                } else {
                    lo = m1;
                }
            }
            let jd_max = (lo + hi) / 2.0;
            let circ = eclipse_circumstances(jd_max, lat_deg, lon_deg);
            let sun = crate::solar::solar_position(jd_max, lat_deg, lon_deg, 0.0);
            if circ.obscuration > 0.01 && sun.apparent_altitude_deg > 0.0 {
                return Some((jd_max, circ.obscuration));
            }
        }
        prev_prev_sep = prev_sep;
        prev_sep = sep;
    }
    None
}
