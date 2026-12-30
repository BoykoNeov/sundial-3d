//! The local skyline: how high the houses, trees and hills around a dial
//! reach in each direction, and when the Sun gets past them onto its face.

use crate::solar::{apparent_sun, solar_coordinates, solar_position, ApparentSun};
use crate::vec3::Vec3;

pub const BINS: usize = 180;
pub const BIN_DEG: f64 = 360.0 / BINS as f64;

/// Height of the skyline in degrees above the level horizon, per bin of
/// `BIN_DEG` of compass azimuth: bin 0 covers 0..2 deg, bin 1 covers 2..4.
#[derive(Clone, Copy, Debug)]
#[repr(transparent)]
pub struct Skyline(pub [f64; BINS]);

impl Skyline {
    /// Open country: nothing above the horizon.
    pub const FLAT: Skyline = Skyline([0.0; BINS]);

    pub fn height_at(&self, azimuth_deg: f64) -> f64 {
        self.0[(azimuth_deg.rem_euclid(360.0) / BIN_DEG) as usize % BINS]
    }

    /// Is a body up, but behind something? (False when it has set.)
    pub fn hides(&self, apparent_altitude_deg: f64, azimuth_deg: f64) -> bool {
        apparent_altitude_deg > 0.0 && apparent_altitude_deg <= self.height_at(azimuth_deg)
    }
}

/// Sampling step, minutes. Shorter gaps and glimpses can go unseen.
const STEP_MIN: f64 = 2.0;

/// When the centre of the Sun's disc is above the horizon, clear of the
/// skyline and in front of a face with normal `face` (ENU): (from, to) in
/// clock minutes from midnight of the date the clock shows at `jd`. Covers
/// the solar day, noon +/- 12 h, so like sunrise and sunset the times can lie
/// outside 0..1440.
pub fn sunlit_intervals(
    jd: f64,
    lat_deg: f64,
    lon_deg: f64,
    tz_offset_h: f64,
    face: Vec3,
    skyline: &Skyline,
) -> Vec<(f64, f64)> {
    let noon = solar_position(jd, lat_deg, lon_deg, tz_offset_h).solar_noon_clock_min;
    let clock_min = (jd + 0.5 + tz_offset_h / 24.0).rem_euclid(1.0) * 1440.0;
    let jd_noon = jd + (noon - clock_min) / 1440.0;
    // Declination and equation of time barely curve within half a day.
    let [before, at_noon, after] = [-0.5, 0.0, 0.5].map(|d| solar_coordinates(jd_noon + d));
    let lit = |from_noon_min: f64| {
        let end = if from_noon_min < 0.0 { before } else { after };
        let f = from_noon_min.abs() / 720.0;
        let mix = |a: f64, b: f64| a + (b - a) * f;
        let decl = mix(at_noon.declination_deg, end.declination_deg);
        let eot_drift = f * (end.equation_of_time_min - at_noon.equation_of_time_min);
        let ApparentSun {
            altitude_deg,
            azimuth_deg,
            vector,
            ..
        } = apparent_sun(lat_deg, decl, (from_noon_min + eot_drift) / 4.0);
        altitude_deg > 0.0
            && vector.dot(face) > 1e-9
            && altitude_deg > skyline.height_at(azimuth_deg)
    };
    // The moment `lit` changes between two samples.
    let edge = |mut lo: f64, mut hi: f64, lit_at_lo: bool| {
        for _ in 0..12 {
            let mid = (lo + hi) / 2.0;
            if lit(mid) == lit_at_lo {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        (lo + hi) / 2.0
    };
    let mut out = Vec::new();
    let mut since = lit(-720.0).then_some(-720.0);
    for i in 1..=(1440.0 / STEP_MIN) as i32 {
        let t = -720.0 + i as f64 * STEP_MIN;
        match (since, lit(t)) {
            (None, true) => since = Some(edge(t - STEP_MIN, t, false)),
            (Some(from), false) => {
                out.push((noon + from, noon + edge(t - STEP_MIN, t, true)));
                since = None;
            }
            _ => {}
        }
    }
    if let Some(from) = since {
        out.push((noon + from, noon + 720.0));
    }
    out
}
