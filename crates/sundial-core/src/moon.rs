//! Lunar position (Meeus, Astronomical Algorithms ch. 47): the periodic
//! terms above ~0.0003 deg / ~1 km, the planetary additive terms and
//! nutation, good to roughly 0.003 deg — which is what eclipse circumstances
//! need, the Sun being only 0.53 deg wide. Also phase/age and the classic
//! moon-dial correction.

use crate::solar::{
    delta_t_seconds, norm180, norm360, refraction_deg, solar_coordinates, solar_position,
    sun_vector,
};
use crate::vec3::Vec3;

#[derive(Clone, Copy, Debug)]
pub struct MoonPosition {
    pub right_ascension_deg: f64,
    pub declination_deg: f64,
    pub ecliptic_longitude_deg: f64,
    pub ecliptic_latitude_deg: f64,
    pub distance_km: f64,
    /// Topocentric altitude (parallax-corrected) including refraction, degrees.
    pub altitude_deg: f64,
    pub azimuth_deg: f64,
    /// Unit vector toward the apparent (topocentric, refracted) Moon, ENU —
    /// the direction moonlight casts its shadow from.
    pub vector: Vec3,
    /// Same direction without refraction, for Sun-Moon separations.
    pub geometric_vector: Vec3,
    /// Observer-to-Moon distance, km (up to 1.7% closer than geocentric).
    pub topocentric_distance_km: f64,
    /// Topocentric hour angle, degrees.
    pub hour_angle_deg: f64,
    /// Illuminated fraction of the disc, 0..1.
    pub illumination: f64,
    /// Days since new moon (from elongation), 0..29.53.
    pub age_days: f64,
    /// Sun-Moon elongation, degrees.
    pub elongation_deg: f64,
    /// Exact correction: solar time = moon-dial reading + this, hours,
    /// in -12..12 (add 24 to compare with the classic table past full moon).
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
        280.46061837 + 360.98564736629 * (jd_utc - 2451545.0) + 0.000387933 * t * t
            - t * t * t / 38710000.0,
    )
}

/// Meeus table 47.A: multiples of (D, M, M', F), then the longitude sine
/// coefficient (1e-6 deg) and the distance cosine coefficient (1e-3 km).
const LONGITUDE_DISTANCE_TERMS: &[([i8; 4], i32, i32)] = &[
    ([0, 0, 1, 0], 6288774, -20905355),
    ([2, 0, -1, 0], 1274027, -3699111),
    ([2, 0, 0, 0], 658314, -2955968),
    ([0, 0, 2, 0], 213618, -569925),
    ([0, 1, 0, 0], -185116, 48888),
    ([0, 0, 0, 2], -114332, -3149),
    ([2, 0, -2, 0], 58793, 246158),
    ([2, -1, -1, 0], 57066, -152138),
    ([2, 0, 1, 0], 53322, -170733),
    ([2, -1, 0, 0], 45758, -204586),
    ([0, 1, -1, 0], -40923, -129620),
    ([1, 0, 0, 0], -34720, 108743),
    ([0, 1, 1, 0], -30383, 104755),
    ([2, 0, 0, -2], 15327, 10321),
    ([0, 0, 1, 2], -12528, 0),
    ([0, 0, 1, -2], 10980, 79661),
    ([4, 0, -1, 0], 10675, -34782),
    ([0, 0, 3, 0], 10034, -23210),
    ([4, 0, -2, 0], 8548, -21636),
    ([2, 1, -1, 0], -7888, 24208),
    ([2, 1, 0, 0], -6766, 30824),
    ([1, 0, -1, 0], -5163, -8379),
    ([1, 1, 0, 0], 4987, -16675),
    ([2, -1, 1, 0], 4036, -12831),
    ([2, 0, 2, 0], 3994, -10445),
    ([4, 0, 0, 0], 3861, -11650),
    ([2, 0, -3, 0], 3665, 14403),
    ([0, 1, -2, 0], -2689, -7003),
    ([2, 0, -1, 2], -2602, 0),
    ([2, -1, -2, 0], 2390, 10056),
    ([1, 0, 1, 0], -2348, 6322),
    ([2, -2, 0, 0], 2236, -9884),
    ([0, 1, 2, 0], -2120, 5751),
    ([0, 2, 0, 0], -2069, 0),
    ([2, -2, -1, 0], 2048, -4950),
    ([2, 0, 1, -2], -1773, 4130),
    ([2, 0, 0, 2], -1595, 0),
    ([4, -1, -1, 0], 1215, -3958),
    ([0, 0, 2, 2], -1110, 0),
    ([3, 0, -1, 0], -892, 3258),
    ([2, 1, 1, 0], -810, 2616),
    ([4, -1, -2, 0], 759, -1897),
    ([0, 2, -1, 0], -713, -2117),
    ([2, 2, -1, 0], -700, 2354),
    ([2, 1, -2, 0], 691, 0),
    ([2, -1, 0, -2], 596, 0),
    ([4, 0, 1, 0], 549, -1423),
    ([0, 0, 4, 0], 537, -1117),
    ([4, -1, 0, 0], 520, -1571),
    ([1, 0, -2, 0], -487, -1739),
    ([0, 0, 2, -2], -381, -4421),
    ([2, 0, -1, -2], 0, 8752),
];

/// Meeus table 47.B: multiples of (D, M, M', F), latitude sine coefficient.
const LATITUDE_TERMS: &[([i8; 4], i32)] = &[
    ([0, 0, 0, 1], 5128122),
    ([0, 0, 1, 1], 280602),
    ([0, 0, 1, -1], 277693),
    ([2, 0, 0, -1], 173237),
    ([2, 0, -1, 1], 55413),
    ([2, 0, -1, -1], 46271),
    ([2, 0, 0, 1], 32573),
    ([0, 0, 2, 1], 17198),
    ([2, 0, 1, -1], 9266),
    ([0, 0, 2, -1], 8822),
    ([2, -1, 0, -1], 8216),
    ([2, 0, -2, -1], 4324),
    ([2, 0, 1, 1], 4200),
    ([2, 1, 0, -1], -3359),
    ([2, -1, -1, 1], 2463),
    ([2, -1, 0, 1], 2211),
    ([2, -1, -1, -1], 2065),
    ([0, 1, -1, -1], -1870),
    ([4, 0, -1, -1], 1828),
    ([0, 1, 0, 1], -1794),
    ([0, 0, 0, 3], -1749),
    ([0, 1, -1, 1], -1565),
    ([1, 0, 0, 1], -1491),
    ([0, 1, 1, 1], -1475),
    ([0, 1, 1, -1], -1410),
    ([0, 1, 0, -1], -1344),
    ([1, 0, 0, -1], -1335),
    ([0, 0, 3, 1], 1107),
    ([4, 0, 0, -1], 1021),
    ([4, 0, -1, 1], 833),
    ([0, 0, 1, -3], 777),
    ([4, 0, -2, 1], 671),
    ([2, 0, 0, -3], 607),
    ([2, 0, 2, -1], 596),
    ([2, -1, 1, -1], 491),
    ([2, 0, -2, 1], -451),
    ([0, 0, 3, -1], 439),
    ([2, 0, 2, 1], 422),
    ([2, 0, -3, -1], 421),
];

pub fn moon_position(jd_utc: f64, lat_deg: f64, lon_deg: f64) -> MoonPosition {
    let jd_tt = jd_utc + delta_t_seconds(jd_utc) / 86400.0;
    let t = (jd_tt - 2451545.0) / 36525.0;
    let poly = |c: [f64; 4]| c[0] + t * (c[1] + t * (c[2] + t * c[3]));
    let l_prime = poly([218.3164477, 481267.88123421, -0.0015786, 1.0 / 538841.0]);
    let d = poly([297.8501921, 445267.1114034, -0.0018819, 1.0 / 545868.0]);
    let m = poly([357.5291092, 35999.0502909, -0.0001536, 1.0 / 24490000.0]);
    let m_prime = poly([134.9633964, 477198.8675055, 0.0087414, 1.0 / 69699.0]);
    let f = poly([93.2720950, 483202.0175233, -0.0036539, -1.0 / 3526000.0]);
    let e = 1.0 - 0.002516 * t - 0.0000074 * t * t;
    let s = |deg: f64| deg.to_radians().sin();
    let argument = |k: &[i8; 4]| {
        (k[0] as f64 * d + k[1] as f64 * m + k[2] as f64 * m_prime + k[3] as f64 * f).to_radians()
    };
    // Terms in the Sun's anomaly shrink with Earth's orbital eccentricity.
    let ecc = |k: &[i8; 4]| e.powi(k[1].unsigned_abs() as i32);

    let a1 = 119.75 + 131.849 * t; // Venus
    let a2 = 53.09 + 479264.290 * t; // Jupiter
    let a3 = 313.45 + 481266.484 * t;
    let (mut sigma_l, mut sigma_r) = (0.0, 0.0);
    for (k, l, r) in LONGITUDE_DISTANCE_TERMS {
        let (sin, cos) = argument(k).sin_cos();
        sigma_l += *l as f64 * ecc(k) * sin;
        sigma_r += *r as f64 * ecc(k) * cos;
    }
    sigma_l += 3958.0 * s(a1) + 1962.0 * s(l_prime - f) + 318.0 * s(a2);
    let mut sigma_b = 0.0;
    for (k, b) in LATITUDE_TERMS {
        sigma_b += *b as f64 * ecc(k) * argument(k).sin();
    }
    sigma_b += -2235.0 * s(l_prime)
        + 382.0 * s(a3)
        + 175.0 * s(a1 - f)
        + 175.0 * s(a1 + f)
        + 127.0 * s(l_prime - m_prime)
        - 115.0 * s(l_prime + m_prime);

    let sun = solar_coordinates(jd_utc);
    let lambda = norm360(l_prime + sigma_l * 1e-6 + sun.nutation_longitude_deg);
    let beta = sigma_b * 1e-6;
    let distance_km = 385000.56 + sigma_r * 1e-3;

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
    let sun_ra = norm360(
        (eps.cos() * sun_lambda.sin())
            .atan2(sun_lambda.cos())
            .to_degrees(),
    );
    let elongation = norm360(lambda - sun.ecliptic_longitude_deg);
    // k = (1 - cos psi)/2 with psi the true Sun-Moon angle: 0 at new, 1 at full.
    let illumination = (1.0 - bet.cos() * elongation.to_radians().cos()) / 2.0;
    let age_days = elongation / 360.0 * 29.53058867;

    // Apparent sidereal time, to match the apparent right ascension.
    let sidereal = gmst_deg(jd_utc) + sun.nutation_longitude_deg * eps.cos();
    let hour_angle = norm180(sidereal + lon_deg - ra);
    // Topocentric correction (Meeus ch. 40): parallax shifts RA/Dec by up
    // to ~1 degree — essential for eclipse geometry.
    let lat_r = lat_deg.to_radians();
    let u = (0.99664719 * lat_r.tan()).atan();
    let rho_sin = 0.99664719 * u.sin();
    let rho_cos = u.cos();
    let sin_pi = 6378.14 / distance_km;
    let (h_r, dec_r) = (hour_angle.to_radians(), dec.to_radians());
    let d_alpha = (-rho_cos * sin_pi * h_r.sin()).atan2(dec_r.cos() - rho_cos * sin_pi * h_r.cos());
    let dec_topo = ((dec_r.sin() - rho_sin * sin_pi) * d_alpha.cos())
        .atan2(dec_r.cos() - rho_cos * sin_pi * h_r.cos())
        .to_degrees();
    let hour_angle_topo = norm180(hour_angle - d_alpha.to_degrees());
    let topocentric_distance_km = distance_km
        * Vec3::new(
            dec_r.cos() * h_r.sin(),
            dec_r.cos() * h_r.cos() - rho_cos * sin_pi,
            dec_r.sin() - rho_sin * sin_pi,
        )
        .length();
    // The dial sees the topocentric Moon, so the correction is measured from it.
    let correction_h = norm180(sidereal + lon_deg - sun_ra - hour_angle_topo) / 15.0;
    let v_geom = sun_vector(lat_deg, dec_topo, hour_angle_topo);
    let altitude_geom = v_geom.z.clamp(-1.0, 1.0).asin().to_degrees();
    let altitude = altitude_geom + refraction_deg(altitude_geom);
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
        geometric_vector: v_geom,
        topocentric_distance_km,
        hour_angle_deg: hour_angle_topo,
        illumination,
        age_days,
        elongation_deg: elongation,
        correction_h,
        classic_correction_h: age_days * 0.8,
        moon_dial_reading_h: (12.0 + hour_angle_topo / 15.0).rem_euclid(24.0),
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
    let a1 = r_sun
        * r_sun
        * ((d * d + r_sun * r_sun - r_moon * r_moon) / (2.0 * d * r_sun))
            .clamp(-1.0, 1.0)
            .acos();
    let a2 = r_moon
        * r_moon
        * ((d * d + r_moon * r_moon - r_sun * r_sun) / (2.0 * d * r_moon))
            .clamp(-1.0, 1.0)
            .acos();
    let a3 = 0.5
        * ((-d + r_sun + r_moon)
            * (d + r_sun - r_moon)
            * (d - r_sun + r_moon)
            * (d + r_sun + r_moon))
            .max(0.0)
            .sqrt();
    ((a1 + a2 - a3) / (std::f64::consts::PI * r_sun * r_sun)).clamp(0.0, 1.0)
}

pub fn eclipse_circumstances(jd_utc: f64, lat_deg: f64, lon_deg: f64) -> EclipseCircumstances {
    let sun = solar_coordinates(jd_utc);
    let moon = moon_position(jd_utc, lat_deg, lon_deg);
    let sun_hour_angle = norm180(
        ((jd_utc + 0.5).fract() * 1440.0 + sun.equation_of_time_min) / 4.0 + lon_deg - 180.0,
    );
    // Both directions geometric: refraction lifts two bodies this close
    // together equally, so applying it to only one would fake a separation of
    // up to half a degree. The Sun's own parallax (8.8") just lowers it.
    let mut sun_dir = sun_vector(lat_deg, sun.declination_deg, sun_hour_angle);
    sun_dir.z -= (8.794_f64 / 3600.0).to_radians() / sun.distance_au;
    let sun_dir = sun_dir.normalized();
    // atan2 form: acos loses precision for separations this small.
    let sep = sun_dir
        .cross(moon.geometric_vector)
        .length()
        .atan2(sun_dir.dot(moon.geometric_vector))
        .to_degrees();
    let r_sun = 959.63 / 3600.0 / sun.distance_au;
    let r_moon = (1737.4 / moon.topocentric_distance_km).asin().to_degrees();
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
        magnitude: match kind {
            // By convention the diameter ratio once one disc is inside the other.
            EclipseKind::Total | EclipseKind::Annular => r_moon / r_sun,
            _ => ((r_sun + r_moon - sep) / (2.0 * r_sun)).max(0.0),
        },
        kind,
        sun_radius_deg: r_sun,
        moon_radius_deg: r_moon,
    }
}

/// How far ahead `next_eclipse` looks, years.
pub const ECLIPSE_SEARCH_YEARS: f64 = 10.0;

/// Next solar eclipse visible (obscuration > 1% with the Sun up) at a place.
/// Returns (jd_utc of the greatest visible obscuration, obscuration); that
/// is at sunrise or sunset when the true maximum is below the horizon.
///
/// Walks from new moon to new moon and scans the hours around each one that
/// passes close enough to the ecliptic, so no eclipse can slip between samples.
pub fn next_eclipse(jd_start: f64, lat_deg: f64, lon_deg: f64) -> Option<(f64, f64)> {
    let elongation = |jd: f64| norm180(moon_position(jd, lat_deg, lon_deg).elongation_deg);
    // Obscuration while the Sun is up, plus a sliver for closeness so that
    // the plateau of totality still has its peak in the middle.
    let visible = |jd: f64| {
        let e = eclipse_circumstances(jd, lat_deg, lon_deg);
        if e.obscuration > 0.0
            && solar_position(jd, lat_deg, lon_deg, 0.0).apparent_altitude_deg > 0.0
        {
            e.obscuration + 1e-3 * (1.0 - e.separation_deg)
        } else {
            0.0
        }
    };
    const RATE: f64 = 360.0 / 29.530_588_67; // mean elongation rate, deg/day
    const HALF_WINDOW: f64 = 4.0 / 24.0; // an eclipse is over anywhere by then
    const STEP: f64 = 2.0 / 1440.0;
    // Start from the latest new moon whose window can still reach jd_start.
    let mut guess = jd_start - HALF_WINDOW + norm360(-elongation(jd_start - HALF_WINDOW)) / RATE;
    if guess - 29.0 > jd_start - HALF_WINDOW {
        guess -= 29.530_588_67; // elongation wrapped just past conjunction
    }
    while guess < jd_start + ECLIPSE_SEARCH_YEARS * 365.25 {
        let mut conjunction = guess;
        for _ in 0..6 {
            conjunction -= elongation(conjunction) / RATE;
        }
        guess = conjunction + 29.530_588_67;
        // No eclipse anywhere on Earth beyond |latitude| ~1.6 deg.
        if moon_position(conjunction, lat_deg, lon_deg)
            .ecliptic_latitude_deg
            .abs()
            > 1.65
        {
            continue;
        }
        let mut best = (conjunction, 0.0);
        let mut jd = (conjunction - HALF_WINDOW).max(jd_start);
        while jd <= conjunction + HALF_WINDOW {
            let o = visible(jd);
            if o > best.1 {
                best = (jd, o);
            }
            jd += STEP;
        }
        if best.1 <= 0.01 {
            continue;
        }
        // Refine; `visible` is unimodal within one step of the best sample.
        let (mut lo, mut hi) = ((best.0 - STEP).max(jd_start), best.0 + STEP);
        for _ in 0..30 {
            let (m1, m2) = (lo + (hi - lo) / 3.0, hi - (hi - lo) / 3.0);
            // Ties (both with the Sun down) shrink toward `best`.
            let (o1, o2) = (visible(m1), visible(m2));
            if o1 > o2 || (o1 == o2 && best.0 < (lo + hi) / 2.0) {
                hi = m2;
            } else {
                lo = m1;
            }
            for (jd, o) in [(m1, o1), (m2, o2)] {
                if o > best.1 {
                    best = (jd, o);
                }
            }
        }
        return Some((
            best.0,
            eclipse_circumstances(best.0, lat_deg, lon_deg).obscuration,
        ));
    }
    None
}
