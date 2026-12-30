//! Geomagnetic field from the World Magnetic Model 2025 (WMM2025, NOAA NCEI
//! / British Geological Survey, public domain). Spherical harmonics to
//! degree 12, Schmidt semi-normalised, epoch 2025.0 with secular variation;
//! valid 2025-2030, extrapolated linearly to 2035 and frozen after that.
//! Coefficients: WMM2025.COF (2024-11-13).

/// [g, h, dg, dh] in nT (and nT/yr) for degree n=1..12, order m=0..n.
const COEFFS: [[f64; 4]; 90] = [
    [-29351.8, 0.0, 12.0, 0.0],
    [-1410.8, 4545.4, 9.7, -21.5],
    [-2556.6, 0.0, -11.6, 0.0],
    [2951.1, -3133.6, -5.2, -27.7],
    [1649.3, -815.1, -8.0, -12.1],
    [1361.0, 0.0, -1.3, 0.0],
    [-2404.1, -56.6, -4.2, 4.0],
    [1243.8, 237.5, 0.4, -0.3],
    [453.6, -549.5, -15.6, -4.1],
    [895.0, 0.0, -1.6, 0.0],
    [799.5, 278.6, -2.4, -1.1],
    [55.7, -133.9, -6.0, 4.1],
    [-281.1, 212.0, 5.6, 1.6],
    [12.1, -375.6, -7.0, -4.4],
    [-233.2, 0.0, 0.6, 0.0],
    [368.9, 45.4, 1.4, -0.5],
    [187.2, 220.2, 0.0, 2.2],
    [-138.7, -122.9, 0.6, 0.4],
    [-142.0, 43.0, 2.2, 1.7],
    [20.9, 106.1, 0.9, 1.9],
    [64.4, 0.0, -0.2, 0.0],
    [63.8, -18.4, -0.4, 0.3],
    [76.9, 16.8, 0.9, -1.6],
    [-115.7, 48.8, 1.2, -0.4],
    [-40.9, -59.8, -0.9, 0.9],
    [14.9, 10.9, 0.3, 0.7],
    [-60.7, 72.7, 0.9, 0.9],
    [79.5, 0.0, -0.0, 0.0],
    [-77.0, -48.9, -0.1, 0.6],
    [-8.8, -14.4, -0.1, 0.5],
    [59.3, -1.0, 0.5, -0.8],
    [15.8, 23.4, -0.1, 0.0],
    [2.5, -7.4, -0.8, -1.0],
    [-11.1, -25.1, -0.8, 0.6],
    [14.2, -2.3, 0.8, -0.2],
    [23.2, 0.0, -0.1, 0.0],
    [10.8, 7.1, 0.2, -0.2],
    [-17.5, -12.6, 0.0, 0.5],
    [2.0, 11.4, 0.5, -0.4],
    [-21.7, -9.7, -0.1, 0.4],
    [16.9, 12.7, 0.3, -0.5],
    [15.0, 0.7, 0.2, -0.6],
    [-16.8, -5.2, -0.0, 0.3],
    [0.9, 3.9, 0.2, 0.2],
    [4.6, 0.0, -0.0, 0.0],
    [7.8, -24.8, -0.1, -0.3],
    [3.0, 12.2, 0.1, 0.3],
    [-0.2, 8.3, 0.3, -0.3],
    [-2.5, -3.3, -0.3, 0.3],
    [-13.1, -5.2, 0.0, 0.2],
    [2.4, 7.2, 0.3, -0.1],
    [8.6, -0.6, -0.1, -0.2],
    [-8.7, 0.8, 0.1, 0.4],
    [-12.9, 10.0, -0.1, 0.1],
    [-1.3, 0.0, 0.1, 0.0],
    [-6.4, 3.3, 0.0, 0.0],
    [0.2, 0.0, 0.1, -0.0],
    [2.0, 2.4, 0.1, -0.2],
    [-1.0, 5.3, -0.0, 0.1],
    [-0.6, -9.1, -0.3, -0.1],
    [-0.9, 0.4, 0.0, 0.1],
    [1.5, -4.2, -0.1, 0.0],
    [0.9, -3.8, -0.1, 0.1],
    [-2.7, 0.9, -0.0, 0.2],
    [-3.9, -9.1, -0.0, -0.0],
    [2.9, 0.0, 0.0, 0.0],
    [-1.5, 0.0, -0.0, -0.0],
    [-2.5, 2.9, 0.0, 0.1],
    [2.4, -0.6, 0.0, -0.0],
    [-0.6, 0.2, 0.0, 0.1],
    [-0.1, 0.5, -0.1, -0.0],
    [-0.6, -0.3, 0.0, -0.0],
    [-0.1, -1.2, -0.0, 0.1],
    [1.1, -1.7, -0.1, -0.0],
    [-1.0, -2.9, -0.1, 0.0],
    [-0.2, -1.8, -0.1, 0.0],
    [2.6, -2.3, -0.1, 0.0],
    [-2.0, 0.0, 0.0, 0.0],
    [-0.2, -1.3, 0.0, -0.0],
    [0.3, 0.7, -0.0, 0.1],
    [1.2, 1.0, -0.0, -0.1],
    [-1.3, -1.4, -0.0, 0.1],
    [0.6, -0.0, 0.0, -0.0],
    [0.6, 0.6, 0.1, -0.0],
    [0.5, -0.1, -0.0, 0.1],
    [-0.1, 0.8, 0.0, 0.0],
    [-0.4, 0.1, -0.0, 0.1],
    [-0.2, -1.0, -0.1, -0.0],
    [-1.3, 0.1, -0.0, 0.0],
    [-0.7, 0.2, -0.1, -0.1],
];

#[derive(Clone, Copy, Debug)]
pub struct MagneticField {
    /// Declination: magnetic north east of true north, degrees.
    pub declination_deg: f64,
    /// Inclination: field dipping below horizontal, degrees (+ down).
    pub inclination_deg: f64,
    /// Horizontal intensity, nT.
    pub horizontal_nt: f64,
    pub total_nt: f64,
}

/// Field at geodetic latitude/longitude (degrees), altitude in metres,
/// decimal year (2025.5 = mid-2025). WMM2025 for 2025-2030, IGRF-14
/// (interpolated 5-year epochs) for 1900-2025, WMM secular variation
/// extrapolated to 2035; a linear trend means nothing decades out, so later
/// years return the 2035 field. At a geographic pole "north" depends on the
/// meridian you arrive along, so the limit along `lon_deg` is returned.
pub fn magnetic_field(lat_deg: f64, lon_deg: f64, altitude_m: f64, year: f64) -> MagneticField {
    let lat_deg = lat_deg.clamp(-89.999, 89.999);
    if year < 2025.0 {
        return igrf_field(lat_deg, lon_deg, altitude_m, year);
    }
    let dt = (year - 2025.0).min(10.0);
    evaluate(lat_deg, lon_deg, altitude_m, 12, |idx, _, _| {
        let [g0, h0, dg, dh] = COEFFS[idx];
        (g0 + dt * dg, h0 + dt * dh)
    })
}

fn igrf_field(lat_deg: f64, lon_deg: f64, altitude_m: f64, year: f64) -> MagneticField {
    let year = year.clamp(1900.0, 2030.0);
    let epoch = ((year - 1900.0) / 5.0).floor() as usize;
    let frac = (year - 1900.0 - epoch as f64 * 5.0) / 5.0;
    let epoch = epoch.min(25);
    // Coefficient index within an epoch: sum_{k<n} (2k+1) + 2m - (m>0).
    let coeff_at = |epoch: usize, n: usize, m: usize| -> (f64, f64) {
        let base = epoch * 195 + (n * n - 1) + if m == 0 { 0 } else { 2 * m - 1 };
        let g = crate::igrf_data::IGRF_COEFFS[base] as f64;
        let h = if m == 0 {
            0.0
        } else {
            crate::igrf_data::IGRF_COEFFS[base + 1] as f64
        };
        (g, h)
    };
    evaluate(lat_deg, lon_deg, altitude_m, 13, |_, n, m| {
        let (g0, h0) = coeff_at(epoch, n, m);
        let (g1, h1) = coeff_at(epoch + 1, n, m);
        (g0 + frac * (g1 - g0), h0 + frac * (h1 - h0))
    })
}

fn evaluate(
    lat_deg: f64,
    lon_deg: f64,
    altitude_m: f64,
    max_degree: usize,
    coeff: impl Fn(usize, usize, usize) -> (f64, f64),
) -> MagneticField {
    // WGS84 geodetic -> geocentric.
    let a = 6378137.0_f64;
    let f = 1.0 / 298.257223563;
    let e2 = f * (2.0 - f);
    let lat = lat_deg.to_radians();
    let rc = a / (1.0 - e2 * lat.sin().powi(2)).sqrt();
    let p = (rc + altitude_m) * lat.cos();
    let z = (rc * (1.0 - e2) + altitude_m) * lat.sin();
    let r = (p * p + z * z).sqrt();
    let lat_gc = (z / r).asin(); // geocentric latitude
    let lon = lon_deg.to_radians();
    let x = lat_gc.sin(); // sin(phi'), Legendre argument
    let cos_lat_gc = lat_gc.cos();

    // Schmidt semi-normalised Legendre functions P[n][m] and dP/dphi'.
    // Built from unnormalised Ferrers functions (no Condon-Shortley sign)
    // times the Schmidt factor sqrt(2 (n-m)! / (n+m)!) for m > 0.
    let mut p_nm = [[0.0_f64; 14]; 14];
    let mut dp_dx = [[0.0_f64; 14]; 14];
    p_nm[0][0] = 1.0;
    for m in 1..=13usize {
        // P_m^m = (2m-1) * sqrt(1-x^2) * P_{m-1}^{m-1}
        let s = (1.0 - x * x).max(0.0).sqrt();
        p_nm[m][m] = (2 * m - 1) as f64 * s * p_nm[m - 1][m - 1];
        dp_dx[m][m] =
            (2 * m - 1) as f64 * (-x / s.max(1e-12) * p_nm[m - 1][m - 1] + s * dp_dx[m - 1][m - 1]);
    }
    for m in 0..=12usize {
        // P_{m+1}^m = x (2m+1) P_m^m
        p_nm[m + 1][m] = x * (2 * m + 1) as f64 * p_nm[m][m];
        dp_dx[m + 1][m] = (2 * m + 1) as f64 * (p_nm[m][m] + x * dp_dx[m][m]);
    }
    for n in 2..=13usize {
        for m in 0..=(n - 2) {
            let a1 = (2 * n - 1) as f64 / (n - m) as f64;
            let a2 = (n + m - 1) as f64 / (n - m) as f64;
            p_nm[n][m] = a1 * x * p_nm[n - 1][m] - a2 * p_nm[n - 2][m];
            dp_dx[n][m] = a1 * (p_nm[n - 1][m] + x * dp_dx[n - 1][m]) - a2 * dp_dx[n - 2][m];
        }
    }
    // Schmidt factors.
    let schmidt = |n: usize, m: usize| -> f64 {
        if m == 0 {
            return 1.0;
        }
        let mut ratio = 1.0;
        for k in (n - m + 1)..=(n + m) {
            ratio /= k as f64;
        }
        (2.0 * ratio).sqrt()
    };

    let (mut b_r, mut b_north_gc, mut b_east) = (0.0, 0.0, 0.0);
    let a_over_r = 6371200.0 / r; // WMM/IGRF reference radius
    let mut idx = 0usize;
    for n in 1..=max_degree {
        let pow = a_over_r.powi(n as i32 + 2);
        for m in 0..=n {
            let (g, h) = coeff(idx, n, m);
            idx += 1;
            let s = schmidt(n, m);
            let p_schmidt = p_nm[n][m] * s;
            let dp_dphi = dp_dx[n][m] * s * cos_lat_gc;
            let (cos_ml, sin_ml) = ((m as f64 * lon).cos(), (m as f64 * lon).sin());
            let gh = g * cos_ml + h * sin_ml;
            b_r += (n + 1) as f64 * pow * gh * p_schmidt;
            b_north_gc -= pow * gh * dp_dphi;
            if m > 0 && cos_lat_gc.abs() > 1e-9 {
                b_east -= pow * (m as f64) * (-g * sin_ml + h * cos_ml) * p_schmidt / cos_lat_gc;
            }
        }
    }
    // Geocentric (north, up) -> geodetic (north, down).
    let delta = lat - lat_gc;
    let x_north = b_north_gc * delta.cos() - b_r * delta.sin();
    let z_down = -(b_north_gc * delta.sin() + b_r * delta.cos());
    let horizontal = (x_north * x_north + b_east * b_east).sqrt();
    MagneticField {
        declination_deg: b_east.atan2(x_north).to_degrees(),
        inclination_deg: z_down.atan2(horizontal).to_degrees(),
        horizontal_nt: horizontal,
        total_nt: (horizontal * horizontal + z_down * z_down).sqrt(),
    }
}

/// Convenience: declination only, at sea level.
pub fn magnetic_declination(lat_deg: f64, lon_deg: f64, year: f64) -> f64 {
    magnetic_field(lat_deg, lon_deg, 0.0, year).declination_deg
}
