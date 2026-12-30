//! Tiny CLI demo of the core: `cargo run -- [YYYY-MM-DD] [HH:MM] [lat] [lon] [tz]`
//! Defaults: today-ish solstice in Sofia. Prints the solar readout and what a
//! correctly aligned horizontal dial would show, hour by hour.

use sundial_core::{evaluate, generate_svg, julian_day, DialConfig, DialType};

fn fmt_clock(min: f64) -> String {
    if !min.is_finite() {
        return "--:--".into();
    }
    let m = min.rem_euclid(1440.0);
    format!("{:02}:{:02}", (m / 60.0) as i32, (m % 60.0) as i32)
}
fn fmt_hours(h: f64) -> String {
    if !h.is_finite() {
        return "--:--".into();
    }
    fmt_clock(h * 60.0)
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    // Printable plate: cargo run -- --svg LAT LON TYPE(0/1/2) SIZE_MM [WALL_DECL] [TITLE]
    if args.first().map(|a| a == "--svg").unwrap_or(false) {
        let lat: f64 = args.get(1).and_then(|s| s.parse().ok()).unwrap_or(42.6977);
        let lon: f64 = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(23.3219);
        let kind: i32 = args.get(3).and_then(|s| s.parse().ok()).unwrap_or(0);
        let size: f64 = args.get(4).and_then(|s| s.parse().ok()).unwrap_or(200.0);
        let wall: f64 = args.get(5).and_then(|s| s.parse().ok()).unwrap_or(0.0);
        let title = args.get(6).cloned().unwrap_or_else(|| "Sundial".into());
        let mut cfg = DialConfig::new(lat, lon);
        cfg.dial_type = DialType::from_i32(kind);
        cfg.wall_declination_deg = wall;
        print!("{}", generate_svg(&cfg, size).replace("{{TITLE}}", &title));
        return;
    }
    // Magnetic field: cargo run -- --mag LAT LON [YEAR]
    if args.first().map(|a| a == "--mag").unwrap_or(false) {
        let lat: f64 = args.get(1).and_then(|s| s.parse().ok()).unwrap_or(42.6977);
        let lon: f64 = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(23.3219);
        let year: f64 = args.get(3).and_then(|s| s.parse().ok()).unwrap_or(2026.0);
        let f = sundial_core::magnetic_field(lat, lon, 0.0, year);
        println!(
            "WMM2025 lat {lat} lon {lon} year {year}: declination {:+.2} deg ({}), inclination {:+.2} deg, H {:.0} nT, F {:.0} nT",
            f.declination_deg,
            if f.declination_deg >= 0.0 { "east" } else { "west" },
            f.inclination_deg, f.horizontal_nt, f.total_nt
        );
        return;
    }
    let date = args.first().cloned().unwrap_or_else(|| "2026-06-21".into());
    let time = args.get(1).cloned().unwrap_or_else(|| "12:00".into());
    let lat: f64 = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(42.6977);
    let lon: f64 = args.get(3).and_then(|s| s.parse().ok()).unwrap_or(23.3219);
    let tz: f64 = args.get(4).and_then(|s| s.parse().ok()).unwrap_or(3.0);

    let d: Vec<i32> = date.split('-').filter_map(|s| s.parse().ok()).collect();
    let t: Vec<f64> = time.split(':').filter_map(|s| s.parse().ok()).collect();
    let (y, mo, da) = (d[0], d[1] as u32, d[2] as u32);
    let clock_h = t[0] + t.get(1).copied().unwrap_or(0.0) / 60.0;
    let jd = julian_day(y, mo, da, clock_h - tz);

    let cfg = DialConfig::new(lat, lon);
    let ev = evaluate(jd, tz, &cfg);
    let s = &ev.solar;
    println!("{date} {time} clock (UTC{tz:+})  lat {lat:.4}  lon {lon:.4}");
    println!(
        "declination {:+.2} deg   equation of time {:+.1} min   hour angle {:+.1} deg",
        s.declination_deg, s.equation_of_time_min, s.hour_angle_deg
    );
    println!(
        "Sun altitude {:.2} deg   azimuth {:.2} deg   apparent solar time {}",
        s.altitude_deg,
        s.azimuth_deg,
        fmt_hours(s.apparent_solar_time_h)
    );
    println!(
        "sunrise {}   solar noon {}   sunset {}   day length {}",
        fmt_clock(s.sunrise_clock_min),
        fmt_clock(s.solar_noon_clock_min),
        fmt_clock(s.sunset_clock_min),
        fmt_clock(s.day_length_min)
    );
    if ev.shadow.valid {
        println!(
            "horizontal dial: shadow angle {:+.2} deg from noon line, length {:.2}, reads {}",
            ev.shadow.angle_from_noon_deg,
            ev.shadow.length,
            fmt_hours(ev.shadow.indicated_solar_time_h)
        );
    } else {
        println!("horizontal dial: no shadow (Sun below horizon or behind the face)");
    }
    println!("\nhour lines (angle from noon line, deg):");
    for line in &ev.frame.hour_lines {
        if line.valid {
            print!("  {:02.0}h {:+6.1}", line.hour, line.angle_from_noon_deg);
        }
    }
    println!();
}
