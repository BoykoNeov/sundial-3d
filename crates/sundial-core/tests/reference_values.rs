//! Tests against known astronomical reference values and the classic
//! closed-form sundial formulas. Tolerances reflect the low-precision
//! solar algorithm (~0.01-0.05 deg), not sloppiness in the geometry,
//! which is exact and tested much tighter where it should be.

use sundial_core::dial::{build_frame, project_onto_plane, DialType};
use sundial_core::solar::PolarState;
use sundial_core::{
    evaluate, evaluate_with_skyline, hour_line_angle_formula, julian_day, solar_coordinates,
    solar_position, sunlit_intervals, DialConfig, Skyline, Vec3,
};

fn approx(a: f64, b: f64, tol: f64, what: &str) {
    assert!(
        (a - b).abs() <= tol,
        "{what}: got {a:.4}, expected {b:.4} +/- {tol}"
    );
}

#[test]
fn julian_day_epoch() {
    approx(julian_day(2000, 1, 1, 12.0), 2451545.0, 1e-9, "J2000.0");
    approx(julian_day(1970, 1, 1, 0.0), 2440587.5, 1e-9, "Unix epoch");
}

#[test]
fn declination_at_solstices_and_equinox() {
    let summer = solar_coordinates(julian_day(2024, 6, 21, 12.0)).declination_deg;
    let winter = solar_coordinates(julian_day(2024, 12, 21, 12.0)).declination_deg;
    let equinox = solar_coordinates(julian_day(2024, 3, 20, 12.0)).declination_deg;
    approx(summer, 23.44, 0.1, "June solstice declination");
    approx(winter, -23.44, 0.1, "December solstice declination");
    approx(equinox, 0.0, 0.5, "March equinox declination");
}

#[test]
fn equation_of_time_extremes() {
    // Early November: sundial ~16 min fast. Mid-February: ~14 min slow.
    let nov = solar_coordinates(julian_day(2024, 11, 3, 12.0)).equation_of_time_min;
    let feb = solar_coordinates(julian_day(2024, 2, 11, 12.0)).equation_of_time_min;
    approx(nov, 16.4, 1.0, "equation of time, 3 Nov");
    approx(feb, -14.2, 1.0, "equation of time, 11 Feb");
}

#[test]
fn solar_noon_altitude_madrid_summer() {
    // Madrid lat 40.4168. At apparent noon on the June solstice the Sun's
    // altitude is 90 - |lat - decl| = 90 - |40.42 - 23.44| = 73.0 deg, due south.
    // Solar noon clock time in CEST (UTC+2) is about 14:16; sample around it
    // and take the maximum altitude / azimuth nearest south.
    let mut best = None::<(f64, f64)>;
    for step in 0..=120 {
        let clock_h = 13.5 + step as f64 / 60.0;
        let jd = julian_day(2024, 6, 21, clock_h - 2.0);
        let p = solar_position(jd, 40.4168, -3.7038, 2.0);
        if best.is_none_or(|(alt, _)| p.altitude_deg > alt) {
            best = Some((p.altitude_deg, p.azimuth_deg));
        }
    }
    let (alt, az) = best.unwrap();
    approx(alt, 73.0, 0.3, "Madrid solstice noon altitude");
    approx(az, 180.0, 2.0, "Madrid noon azimuth (south)");
}

#[test]
fn southern_hemisphere_noon_sun_is_north() {
    // Sydney lat -33.87, December solstice: noon altitude
    // 90 - |-33.87 - (-23.44)| = 79.6 deg, Sun to the *north*.
    let mut best = None::<(f64, f64)>;
    for step in 0..=120 {
        let clock_h = 11.0 + step as f64 / 60.0;
        let jd = julian_day(2024, 12, 21, clock_h - 11.0); // AEDT = UTC+11
        let p = solar_position(jd, -33.8688, 151.2093, 11.0);
        if best.is_none_or(|(alt, _)| p.altitude_deg > alt) {
            best = Some((p.altitude_deg, p.azimuth_deg));
        }
    }
    let (alt, az) = best.unwrap();
    approx(alt, 79.6, 0.3, "Sydney solstice noon altitude");
    assert!(
        az < 5.0 || az > 355.0,
        "Sydney noon azimuth should be ~north, got {az}"
    );
}

#[test]
fn polar_day_and_night() {
    // Longyearbyen, Svalbard, lat 78.22.
    let june = solar_position(julian_day(2024, 6, 21, 12.0), 78.2232, 15.6267, 2.0);
    let dec = solar_position(julian_day(2024, 12, 21, 12.0), 78.2232, 15.6267, 1.0);
    assert_eq!(june.polar, PolarState::PolarDay);
    assert_eq!(dec.polar, PolarState::PolarNight);
    approx(june.day_length_min, 1440.0, 1e-9, "polar day length");
    approx(dec.day_length_min, 0.0, 1e-9, "polar night length");
}

#[test]
fn hour_lines_match_closed_form() {
    for (lat, kind) in [
        (40.0, DialType::Horizontal),
        (-33.87, DialType::Horizontal),
        (40.0, DialType::Vertical),
        (51.5, DialType::Equatorial),
        (-33.87, DialType::Equatorial),
        (0.5, DialType::Equatorial),
    ] {
        let mut cfg = DialConfig::new(lat, 0.0);
        cfg.dial_type = kind;
        let frame = build_frame(&cfg);
        for line in &frame.hour_lines {
            assert!(line.valid, "lat {lat} {kind:?} hour {} invalid", line.hour);
            let expected = hour_line_angle_formula(lat, kind, line.hour);
            approx(
                line.angle_from_noon_deg,
                expected,
                0.05,
                &format!("hour line lat {lat} {kind:?} {}h", line.hour),
            );
        }
    }
}

#[test]
fn equatorial_hour_lines_are_15_degrees_per_hour() {
    let mut cfg = DialConfig::new(42.7, 23.3);
    cfg.dial_type = DialType::Equatorial;
    let frame = build_frame(&cfg);
    for line in &frame.hour_lines {
        approx(
            line.angle_from_noon_deg,
            15.0 * (line.hour - 12.0),
            1e-6,
            "equatorial",
        );
    }
    approx(
        frame.correct_gnomon_angle_deg,
        90.0,
        1e-9,
        "equatorial gnomon is a rod",
    );
}

#[test]
fn gnomon_angle_follows_latitude() {
    let frame = build_frame(&DialConfig::new(42.6977, 23.3219)); // Sofia
    approx(
        frame.correct_gnomon_angle_deg,
        42.6977,
        1e-9,
        "horizontal gnomon = latitude",
    );
    let mut cfg = DialConfig::new(42.6977, 23.3219);
    cfg.dial_type = DialType::Vertical;
    let frame = build_frame(&cfg);
    approx(
        frame.correct_gnomon_angle_deg,
        90.0 - 42.6977,
        1e-9,
        "vertical gnomon = 90-lat",
    );
    // Southern horizontal dial: style points south, angle = |latitude|.
    let frame = build_frame(&DialConfig::new(-33.8688, 151.2093));
    approx(
        frame.correct_gnomon_angle_deg,
        33.8688,
        1e-9,
        "Sydney gnomon angle",
    );
    assert!(
        frame.gnomon_tip.y < 0.0,
        "Sydney gnomon tip should lean south"
    );
}

#[test]
fn shadow_projection_overhead_sun() {
    // Sun straight up: shadow of a point is its foot on the plane.
    let p = project_onto_plane(Vec3::new(0.3, -0.2, 1.5), Vec3::UP, Vec3::UP).unwrap();
    approx(p.x, 0.3, 1e-12, "overhead shadow x");
    approx(p.y, -0.2, 1e-12, "overhead shadow y");
    approx(p.z, 0.0, 1e-12, "overhead shadow z");
    // Sun in the plane: no finite shadow.
    assert!(project_onto_plane(Vec3::UP, Vec3::EAST, Vec3::UP).is_none());
}

#[test]
fn correct_dial_reads_apparent_solar_time() {
    // The defining property of a sundial: shadow-indicated time equals
    // apparent solar time, on any date, for every dial type, both hemispheres.
    for (lat, lon, tz) in [
        (42.6977, 23.3219, 3.0),
        (-33.8688, 151.2093, 11.0),
        (64.15, -21.94, 0.0),
    ] {
        for kind in [DialType::Horizontal, DialType::Equatorial] {
            for (month, day) in [(6, 21), (12, 21), (3, 20), (9, 15)] {
                for clock_h in [9.0, 12.0, 15.0, 17.0] {
                    let mut cfg = DialConfig::new(lat, lon);
                    cfg.dial_type = kind;
                    let jd = julian_day(2024, month, day, clock_h - tz);
                    let ev = evaluate(jd, tz, &cfg);
                    if !ev.shadow.valid {
                        continue; // winter evening etc. — nothing to read
                    }
                    approx(
                        ev.shadow.indicated_solar_time_h,
                        ev.solar.apparent_solar_time_h,
                        0.04, // refraction shifts low-Sun winter readings ~1.6 min
                        &format!(
                            "indicated vs apparent lat {lat} {kind:?} {month}/{day} {clock_h}h"
                        ),
                    );
                }
            }
        }
    }
    // Vertical south wall, northern hemisphere.
    let mut cfg = DialConfig::new(40.4168, -3.7038);
    cfg.dial_type = DialType::Vertical;
    for clock_h in [11.0, 13.0, 16.0] {
        // outside ~11-16 CEST the June Sun is north of the south wall
        let jd = julian_day(2024, 6, 21, clock_h - 2.0);
        let ev = evaluate(jd, 2.0, &cfg);
        assert!(
            ev.shadow.valid,
            "Madrid wall dial {clock_h}h should have a shadow"
        );
        approx(
            ev.shadow.indicated_solar_time_h,
            ev.solar.apparent_solar_time_h,
            0.02,
            "wall dial reading",
        );
    }
}

#[test]
fn misaligned_dial_reads_wrong() {
    // Rotate a Sofia horizontal dial 15 deg clockwise (east of north):
    // the shadow must indicate a noticeably different time.
    let jd = julian_day(2024, 6, 21, 12.0 - 3.0);
    let good = evaluate(jd, 3.0, &DialConfig::new(42.6977, 23.3219));
    let mut cfg = DialConfig::new(42.6977, 23.3219);
    cfg.azimuth_deg = 15.0;
    let bad = evaluate(jd, 3.0, &cfg);
    let err_min =
        (bad.shadow.indicated_solar_time_h - good.solar.apparent_solar_time_h).abs() * 60.0;
    assert!(
        err_min > 10.0,
        "15 deg misalignment should cost >10 min, got {err_min:.1}"
    );

    // Wrong-latitude gnomon (built for 20 deg, used in Sofia) also errs,
    // and the error changes through the day.
    let mut cfg = DialConfig::new(42.6977, 23.3219);
    cfg.gnomon_angle_override_deg = Some(20.0);
    let errs: Vec<f64> = [9.0, 15.0]
        .iter()
        .map(|&h| {
            let ev = evaluate(julian_day(2024, 6, 21, h - 3.0), 3.0, &cfg);
            (ev.shadow.indicated_solar_time_h - ev.solar.apparent_solar_time_h) * 60.0
        })
        .collect();
    assert!(
        errs.iter().any(|e| e.abs() > 5.0),
        "wrong gnomon errors: {errs:?}"
    );
}

#[test]
fn night_has_no_shadow() {
    // Sofia, 03:00 clock in June: Sun well below the horizon.
    let jd = julian_day(2024, 6, 21, 3.0 - 3.0);
    let ev = evaluate(jd, 3.0, &DialConfig::new(42.6977, 23.3219));
    assert!(!ev.shadow.sun_above_horizon);
    assert!(!ev.shadow.valid);
    assert!(ev.shadow.indicated_solar_time_h.is_nan());
}

#[test]
fn declining_wall_hour_lines_are_asymmetric() {
    // A wall declining 30 deg west of south: morning and afternoon hour
    // lines are no longer mirror images, but the dial still reads true.
    let mut cfg = DialConfig::new(51.5074, -0.1278); // London
    cfg.dial_type = DialType::Vertical;
    cfg.wall_declination_deg = 30.0;
    let frame = build_frame(&cfg);
    let angle = |h: f64| {
        frame
            .hour_lines
            .iter()
            .find(|l| l.hour == h)
            .unwrap()
            .angle_from_noon_deg
    };
    assert!(
        (angle(9.0) + angle(15.0)).abs() > 1.0,
        "declining wall should be asymmetric: 9h {} vs 15h {}",
        angle(9.0),
        angle(15.0)
    );
    let jd = julian_day(2024, 6, 21, 15.0 - 1.0); // BST
    let ev = evaluate(jd, 1.0, &cfg);
    assert!(ev.shadow.valid);
    approx(
        ev.shadow.indicated_solar_time_h,
        ev.solar.apparent_solar_time_h,
        0.02,
        "declining wall reading",
    );
}

#[test]
fn day_length_seasons() {
    // London: ~16h38m at June solstice, ~7h50m at December solstice.
    let june = solar_position(julian_day(2024, 6, 21, 12.0), 51.5074, -0.1278, 1.0);
    let dec = solar_position(julian_day(2024, 12, 21, 12.0), 51.5074, -0.1278, 0.0);
    approx(
        june.day_length_min,
        16.0 * 60.0 + 38.0,
        10.0,
        "London June day length",
    );
    approx(
        dec.day_length_min,
        7.0 * 60.0 + 50.0,
        10.0,
        "London December day length",
    );
}

#[test]
fn north_wall_dial_reads_true_in_morning() {
    // London north-facing wall (declination 180): only gets Sun early/late
    // in summer, but then it must still read apparent solar time.
    let mut cfg = DialConfig::new(51.5074, -0.1278);
    cfg.dial_type = DialType::Vertical;
    cfg.wall_declination_deg = 180.0;
    let jd = julian_day(2024, 6, 21, 7.0 - 1.0); // 07:00 BST
    let ev = evaluate(jd, 1.0, &cfg);
    assert!(
        ev.shadow.valid,
        "north wall should be sunlit at 07:00 BST in June"
    );
    approx(
        ev.shadow.indicated_solar_time_h,
        ev.solar.apparent_solar_time_h,
        0.02,
        "north wall reading",
    );
}

#[test]
fn dst_aware_timezones() {
    use sundial_core::offset_for_local;
    let at = |zone, y, m, d| offset_for_local(zone, y, m, d, 720.0);
    // Europe/Madrid (1): CEST in June, CET in December.
    assert_eq!(at(1, 2026, 6, 21), (2.0, true));
    assert_eq!(at(1, 2026, 12, 21), (1.0, false));
    // Transition Sundays 2026: 29 Mar (forward), 25 Oct (back).
    assert_eq!(offset_for_local(1, 2026, 3, 29, 90.0), (1.0, false)); // 01:30 CET
    assert_eq!(offset_for_local(1, 2026, 3, 29, 210.0), (2.0, true)); // 03:30 CEST
    assert_eq!(offset_for_local(1, 2026, 10, 25, 90.0), (2.0, true)); // ambiguous -> DST
    assert_eq!(offset_for_local(1, 2026, 10, 25, 240.0), (1.0, false)); // 04:00 CET
                                                                        // Sofia (2), London (3).
    assert_eq!(at(2, 2026, 6, 21), (3.0, true));
    assert_eq!(at(2, 2026, 1, 21), (2.0, false));
    assert_eq!(at(3, 2026, 6, 21), (1.0, true));
    assert_eq!(at(3, 2026, 12, 21), (0.0, false));
    // Sydney (8): DST in January (southern summer), standard in June.
    assert_eq!(at(8, 2026, 1, 21), (11.0, true));
    assert_eq!(at(8, 2026, 6, 21), (10.0, false));
    assert_eq!(at(8, 2026, 12, 21), (11.0, true));
    // Cairo (5) since 2023, New York (11), Auckland (12).
    assert_eq!(at(5, 2026, 6, 21), (3.0, true));
    assert_eq!(at(5, 2026, 1, 21), (2.0, false));
    assert_eq!(at(11, 2026, 7, 4), (-4.0, true));
    assert_eq!(at(11, 2026, 1, 4), (-5.0, false));
    assert_eq!(at(12, 2026, 1, 21), (13.0, true));
    assert_eq!(at(12, 2026, 7, 21), (12.0, false));
    // Fixed zones never move.
    assert_eq!(at(4, 2026, 6, 21), (0.0, false)); // Reykjavik
    assert_eq!(at(7, 2026, 6, 21), (8.0, false)); // Singapore
}

#[test]
fn printable_svg_plate() {
    let cfg = DialConfig::new(42.6977, 23.3219); // Sofia horizontal
    let svg = sundial_core::generate_svg(&cfg, 200.0);
    assert!(svg.starts_with("<svg"), "svg header");
    assert!(
        svg.contains("mm\""),
        "true print size in mm: {}",
        &svg[..200]
    );
    assert!(svg.contains("{{TITLE}}"), "title placeholder for caller");
    assert!(svg.contains("50 mm"), "scale bar");
    assert!(svg.contains("Gnomon template"), "gnomon template");
    assert!(
        svg.contains("Jun solstice") && svg.contains("Dec solstice"),
        "date curves"
    );
    for hour in ["4", "9", "12", "15", "20"] {
        assert!(svg.contains(&format!(">{hour}</text>")), "numeral {hour}");
    }
    // Vertical declining wall + southern hemisphere must also generate.
    let mut wall = DialConfig::new(51.5074, -0.1278);
    wall.dial_type = DialType::Vertical;
    wall.wall_declination_deg = 30.0;
    let svg = sundial_core::generate_svg(&wall, 300.0);
    assert!(
        svg.contains("wall declination +30.0"),
        "wall declination noted"
    );
    let sydney = sundial_core::generate_svg(&DialConfig::new(-33.8688, 151.2093), 200.0);
    assert!(
        sydney.contains("tip pointing south"),
        "southern gnomon instruction"
    );
}

#[test]
fn clock_time_curves_and_engraving_options() {
    use sundial_core::{
        clock_from_apparent, clock_time_curve, generate_svg_with_options, SvgOptions,
    };
    // Sofia apparent 13:31 at clock 15:00 EEST was the earlier CLI example:
    // clock = apparent - (4*(23.32-45) + EoT)/60, EoT ~ -1.8 -> ~15.0.
    approx(
        clock_from_apparent(13.52, 23.3219, 3.0, -1.8),
        15.0,
        0.03,
        "clock from apparent",
    );

    let cfg = DialConfig::new(42.6977, 23.3219);
    let curve = clock_time_curve(&cfg, 12.0, 2.0, 2026); // noon standard time
    assert!(curve.len() > 300, "noon curve points: {}", curve.len());
    // Figure-8: east-west extent is real (equation of time swings the shadow).
    let xs: Vec<f64> = curve.iter().map(|p| p.0).collect();
    let spread =
        xs.iter().cloned().fold(f64::MIN, f64::max) - xs.iter().cloned().fold(f64::MAX, f64::min);
    assert!(spread > 0.05, "analemma width {spread}");
    // A curve point matches the actual nodus shadow at that clock time.
    let (du, dv, doy) = curve.iter().find(|p| p.2 == 172).unwrap(); // ~21 June
    let jd = julian_day(2026, 1, 1, 12.0 - 2.0) + *doy as f64;
    let ev = evaluate(jd, 2.0, &cfg);
    approx(*du, ev.shadow.tip_shadow.x, 0.02, "curve du vs shadow");
    approx(*dv, ev.shadow.tip_shadow.y, 0.02, "curve dv vs shadow");

    let svg = generate_svg_with_options(
        &cfg,
        200.0,
        SvgOptions {
            roman_numerals: true,
            zodiac_curves: true,
            clock_tz_offset_h: Some(2.0),
            exotic_hours: true,
        },
    );
    assert!(
        svg.contains(">XII</text>") && svg.contains(">IIII</text>"),
        "roman numerals"
    );
    assert!(
        svg.contains("Cancer") && svg.contains("Capricorn"),
        "zodiac curves"
    );
    assert!(
        svg.contains("figure-8s read clock time"),
        "clock curve note"
    );
    assert!(
        svg.contains("Italian hours from sunset"),
        "exotic hours note"
    );
}

#[test]
fn analemmatic_human_dial() {
    use sundial_core::dial::{analemmatic_date_offset, analemmatic_hour_point};
    // Ellipse: noon point north in Sofia, south in Sydney; 18h point east.
    let (du, dv) = analemmatic_hour_point(42.6977, 12.0);
    approx(du, 0.0, 1e-9, "analemmatic noon du");
    assert!(dv > 0.9, "Sofia noon point north: {dv}");
    let (_, dv_syd) = analemmatic_hour_point(-33.8688, 12.0);
    assert!(dv_syd < -0.7, "Sydney noon point south: {dv_syd}");
    let (du18, _) = analemmatic_hour_point(42.6977, 18.0);
    approx(du18, 1.5, 1e-9, "analemmatic 18h point at semi-major axis");
    // Date scale: stand north in June (Sofia), south in December (Sydney summer).
    assert!(analemmatic_date_offset(42.6977, 23.44) > 0.4);
    assert!(analemmatic_date_offset(-33.8688, -23.44) < -0.4);
    // The shadow of the person reads apparent solar time.
    for (lat, lon, tz, month, day, clock) in [
        (42.6977, 23.3219, 3.0, 6, 21, 15.0),
        (42.6977, 23.3219, 2.0, 12, 21, 11.0),
        (-33.8688, 151.2093, 11.0, 12, 21, 15.0),
        (51.5074, -0.1278, 1.0, 9, 15, 10.0),
    ] {
        let mut cfg = DialConfig::new(lat, lon);
        cfg.dial_type = DialType::Analemmatic;
        let ev = evaluate(julian_day(2024, month, day, clock - tz), tz, &cfg);
        assert!(
            ev.shadow.valid,
            "analemmatic shadow lat {lat} {month}/{day}"
        );
        approx(
            ev.shadow.indicated_solar_time_h,
            ev.solar.apparent_solar_time_h,
            0.03,
            &format!("analemmatic reading lat {lat} {month}/{day}"),
        );
    }
}

#[test]
fn inclining_reclining_dial() {
    // Tilt 0 / azimuth 180 = horizontal; tilt 90 / azimuth 180 = south wall.
    let mut cfg = DialConfig::new(40.0, 0.0);
    cfg.dial_type = DialType::Inclining;
    cfg.plane_azimuth_deg = 180.0;
    cfg.plane_tilt_deg = 0.0;
    let frame = build_frame(&cfg);
    for line in &frame.hour_lines {
        approx(
            line.angle_from_noon_deg,
            hour_line_angle_formula(40.0, DialType::Horizontal, line.hour),
            0.05,
            "inclining-as-horizontal hour line",
        );
    }
    cfg.plane_tilt_deg = 90.0;
    let frame = build_frame(&cfg);
    for line in &frame.hour_lines {
        approx(
            line.angle_from_noon_deg,
            hour_line_angle_formula(40.0, DialType::Vertical, line.hour),
            0.05,
            "inclining-as-vertical hour line",
        );
    }
    // A general reclining plane still reads true when correctly installed.
    let mut cfg = DialConfig::new(42.6977, 23.3219);
    cfg.dial_type = DialType::Inclining;
    cfg.plane_azimuth_deg = 160.0;
    cfg.plane_tilt_deg = 45.0;
    let ev = evaluate(julian_day(2024, 6, 21, 13.0 - 3.0), 3.0, &cfg);
    assert!(ev.shadow.valid, "reclining dial shadow");
    approx(
        ev.shadow.indicated_solar_time_h,
        ev.solar.apparent_solar_time_h,
        0.02,
        "reclining dial reading",
    );
}

#[test]
fn spa_reference_vector_and_refraction() {
    // NREL SPA worked example (Reda & Andreas 2004): Golden, Colorado,
    // 2003-10-17 12:30:30 local standard time (UTC-7), elevation 1830 m.
    // SPA: declination -9.31434, topocentric zenith 50.11162 (altitude
    // 39.88838, incl. refraction at 820 mbar/11C), azimuth 194.34024.
    let jd = julian_day(2003, 10, 17, 12.508333 + 7.0);
    let pos = solar_position(jd, 39.742476, -105.1786, -7.0);
    approx(pos.declination_deg, -9.31434, 0.01, "SPA declination");
    approx(pos.azimuth_deg, 194.34024, 0.01, "SPA azimuth");
    approx(
        pos.apparent_altitude_deg,
        39.88838,
        0.02,
        "SPA apparent altitude",
    );
    // Refraction is a function of the *geometric* altitude: 28.9' when that is
    // zero, 34' where the refracted Sun appears on the horizon.
    approx(
        sundial_core::solar::refraction_deg(0.0),
        0.48,
        0.01,
        "refraction at geometric 0",
    );
    approx(
        sundial_core::solar::refraction_deg(-0.575),
        0.575,
        0.01,
        "refraction at apparent 0",
    );
    assert!((0.0..1e-3).contains(&sundial_core::solar::refraction_deg(90.0)));
    assert!(sundial_core::solar::refraction_deg(45.0) < 0.02);
    assert_eq!(sundial_core::solar::refraction_deg(-5.0), 0.0);
    // Delta-T anchors.
    approx(
        sundial_core::solar::delta_t_seconds(julian_day(2000, 1, 1, 12.0)),
        63.8,
        1.0,
        "delta-T 2000",
    );
    approx(
        sundial_core::solar::delta_t_seconds(julian_day(1900, 1, 1, 12.0)),
        -2.7,
        1.0,
        "delta-T 1900",
    );
}

#[test]
fn wmm2025_declination_reference_places() {
    // Approximate WMM2025 declinations for 2026 (NOAA calculator values,
    // rounded): Sofia ~+5.7E, Madrid ~+0.5E (crossed zero in the 2020s), London ~+1.1E, New York ~-12.5,
    // Sydney ~+12.8E, Cape Town ~-26.6, Reykjavik ~-11.3.
    for (name, lat, lon, want) in [
        ("Sofia", 42.6977, 23.3219, 5.6),
        ("Madrid", 40.4168, -3.7038, 0.5),
        ("London", 51.5074, -0.1278, 1.0),
        ("New York", 40.7128, -74.0060, -12.5),
        ("Sydney", -33.8688, 151.2093, 12.8),
        ("Cape Town", -33.9249, 18.4241, -26.6),
        ("Reykjavik", 64.1466, -21.9426, -11.3),
    ] {
        let got = sundial_core::magnetic_declination(lat, lon, 2026.0);
        approx(got, want, 0.6, &format!("WMM declination {name}"));
    }
    // Inclination in Sofia ~60 deg down; total field ~48,100 nT.
    let f = sundial_core::magnetic_field(42.6977, 23.3219, 0.0, 2026.0);
    approx(f.inclination_deg, 60.2, 1.5, "Sofia inclination");
    approx(f.total_nt, 48100.0, 2500.0, "Sofia total field");
    // Secular variation moves declination over the model validity window.
    let d25 = sundial_core::magnetic_declination(51.5074, -0.1278, 2025.0);
    let d30 = sundial_core::magnetic_declination(51.5074, -0.1278, 2030.0);
    assert!(d30 > d25, "London declination increasing: {d25} -> {d30}");
}

#[test]
fn historical_timezones_from_tzdb() {
    use sundial_core::{abbrev_for_local, offset_for_local};
    // (zone, year, month, day, clock_min, want_offset_h, want_abbrev)
    for (zone, y, m, d, want, ab) in [
        (1, 1930, 7, 1, 0.0, "WET"), // Madrid before 1940: Western European
        (1, 1970, 7, 1, 1.0, "CET"), // no Spanish DST 1950-1973
        (1, 1985, 7, 1, 2.0, "CEST"),
        (3, 1945, 7, 1, 2.0, "BDST"), // British double summer time
        (3, 1970, 1, 15, 1.0, "BST"), // BST all year 1968-1971
        (3, 1960, 1, 15, 0.0, "GMT"),
        (11, 1945, 1, 15, -4.0, "EWT"), // US war time
        (11, 1960, 7, 1, -4.0, "EDT"),
        (8, 1970, 1, 15, 10.0, "AEST"), // Sydney DST began 1971
        (8, 1972, 1, 15, 11.0, "AEDT"),
        (12, 1970, 1, 15, 12.0, "NZST"), // NZ DST began 1974
        (5, 2015, 7, 1, 2.0, "EET"),     // Egypt: no DST 2015-2022
        (5, 2024, 7, 1, 3.0, "EEST"),    // reintroduced 2023
        (2, 1980, 7, 1, 3.0, "EEST"),    // Bulgaria DST from 1979
        (2, 1970, 7, 1, 2.0, "EET"),
        (7, 1980, 6, 1, 7.5, "+0730"), // Singapore +07:30 until 1982
        (7, 1990, 6, 1, 8.0, "+08"),
        (1, 2040, 7, 1, 2.0, "CEST"), // rule-engine extrapolation
        (1, 2040, 1, 15, 1.0, "CET"),
    ] {
        let (offset, _) = offset_for_local(zone, y, m, d, 720.0);
        approx(
            offset,
            want,
            1e-9,
            &format!("zone {zone} {y}-{m}-{d} offset"),
        );
        assert_eq!(
            abbrev_for_local(zone, y, m, d, 720.0),
            ab,
            "zone {zone} {y}-{m}-{d} abbrev"
        );
    }
}

#[test]
fn italian_and_babylonian_hours() {
    use sundial_core::{exotic_hour_curve, exotic_hour_readings, sunrise_hour_angle, ExoticHours};
    // Equinox: H0 = 90, noon reads Italian 18 / Babylonian 6, sunset Italian 24.
    approx(sunrise_hour_angle(42.6977, 0.0), 90.0, 1e-9, "equinox H0");
    let (italian, babylonian) = exotic_hour_readings(12.0, 90.0);
    approx(italian, 18.0, 1e-9, "equinox noon Italian");
    approx(babylonian, 6.0, 1e-9, "equinox noon Babylonian");
    let (italian, _) = exotic_hour_readings(18.0, 90.0);
    approx(italian, 0.0, 1e-9, "equinox sunset Italian = 24 = 0");
    // Sofia June solstice: day ~15.3h, H0 ~115 deg; noon Italian ~16.3.
    let h0 = sunrise_hour_angle(42.6977, 23.44);
    approx(h0, 115.0, 1.5, "Sofia solstice H0");
    let (italian, babylonian) = exotic_hour_readings(12.0, h0);
    approx(italian, 16.3, 0.15, "solstice noon Italian");
    approx(babylonian, 7.7, 0.15, "solstice noon Babylonian");
    // Curves: Italian 18 and Babylonian 6 both pass through the equinox
    // noon nodus shadow; curves are finite families, not single points.
    let cfg = DialConfig::new(42.6977, 23.3219);
    for (kind, hour) in [
        (ExoticHours::Italian, 18.0),
        (ExoticHours::Babylonian, 6.0),
        (ExoticHours::Italian, 21.0),
        (ExoticHours::Babylonian, 3.0),
    ] {
        let curve = exotic_hour_curve(&cfg, kind, hour);
        assert!(
            curve.len() > 40,
            "{kind:?} {hour} curve points: {}",
            curve.len()
        );
    }
    // At the equinox both families pass through the noon nodus shadow:
    // u = 0, v = base + height * tan(latitude).
    let frame = build_frame(&cfg);
    let noon_v = frame.gnomon_tip.y + frame.gnomon_tip.z * 42.6977_f64.to_radians().tan();
    for (kind, hour) in [(ExoticHours::Italian, 18.0), (ExoticHours::Babylonian, 6.0)] {
        let curve = exotic_hour_curve(&cfg, kind, hour);
        let (du, dv, _) = curve.iter().find(|p| p.2 == 0.0).unwrap();
        approx(*du, 0.0, 1e-9, "equinox noon du");
        approx(*dv, noon_v, 1e-9, "equinox noon dv");
        // Hours from the horizon are great circles, so the lines are straight.
        let (a, b) = (curve[0], curve[curve.len() - 1]);
        for p in &curve {
            let cross = (b.0 - a.0) * (p.1 - a.1) - (b.1 - a.1) * (p.0 - a.0);
            approx(
                cross / (b.0 - a.0).hypot(b.1 - a.1),
                0.0,
                1e-9,
                "straight exotic hour line",
            );
        }
    }
    // Before sunrise the Babylonian count continues from yesterday.
    approx(
        exotic_hour_readings(3.0, 90.0).1,
        21.0,
        1e-9,
        "Babylonian before sunrise",
    );
    // Polar day: no sunrise hour angle.
    assert!(sunrise_hour_angle(78.2232, 23.44).is_nan());
}

#[test]
fn moon_phase_age_and_correction() {
    // Full moon 2024-06-22 01:08 UTC; new moon (eclipse) 2024-04-08 18:21 UTC.
    let full = sundial_core::moon_position(julian_day(2024, 6, 22, 1.13), 42.6977, 23.3219);
    assert!(
        full.illumination > 0.97,
        "full illumination {}",
        full.illumination
    );
    approx(full.age_days, 14.8, 0.7, "full moon age");
    approx(
        full.correction_h.abs(),
        12.0,
        0.6,
        "full moon correction ~12h",
    );
    let new = sundial_core::moon_position(julian_day(2024, 4, 8, 18.35), 42.6977, 23.3219);
    assert!(
        new.illumination < 0.03,
        "new illumination {}",
        new.illumination
    );
    assert!(
        new.elongation_deg < 3.0 || new.elongation_deg > 357.0,
        "new elongation {}",
        new.elongation_deg
    );
    // First quarter 2024-06-14 ~05:18 UTC: age ~7.4, correction ~+6h,
    // classic table 7.4*0.8 = 5.9h.
    let q = sundial_core::moon_position(julian_day(2024, 6, 14, 5.3), 42.6977, 23.3219);
    approx(q.age_days, 7.4, 0.7, "first quarter age");
    approx(q.correction_h, 6.0, 0.7, "first quarter correction");
    approx(
        q.classic_correction_h,
        q.age_days * 0.8,
        1e-9,
        "classic table",
    );
    approx(q.illumination, 0.5, 0.08, "quarter illumination");
    // Distance and declination stay in physical ranges over a month.
    for day in 0..30 {
        let m = sundial_core::moon_position(julian_day(2026, 3, 1 + day % 28, 12.0), 0.0, 0.0);
        assert!(
            (356000.0..407000.0).contains(&m.distance_km),
            "distance {}",
            m.distance_km
        );
        assert!(
            m.declination_deg.abs() < 29.0,
            "declination {}",
            m.declination_deg
        );
    }
}

#[test]
fn eclipse_circumstances_and_finder() {
    use sundial_core::{eclipse_circumstances, next_eclipse, EclipseKind};
    // Total eclipse 2024-04-08, Dallas (32.78, -96.80): totality
    // from 18:40:43 to 18:44:33 UTC.
    let dallas = eclipse_circumstances(julian_day(2024, 4, 8, 18.71), 32.7767, -96.7970);
    approx(dallas.obscuration, 1.0, 1e-9, "Dallas obscuration");
    assert_eq!(dallas.kind, EclipseKind::Total);
    // Same instant in Sofia: night, no eclipse geometry.
    let sofia = eclipse_circumstances(julian_day(2024, 4, 8, 18.67), 42.6977, 23.3219);
    assert_eq!(sofia.obscuration, 0.0);
    // Partial eclipse 2025-03-29 ~10:47 UTC in Madrid (magnitude ~0.4).
    let madrid = eclipse_circumstances(julian_day(2025, 3, 29, 10.78), 40.4168, -3.7038);
    assert!(
        madrid.obscuration > 0.1 && madrid.obscuration < 0.8,
        "Madrid 2025 obscuration {}",
        madrid.obscuration
    );
    // Finder from 2026-01-01 for Madrid lands on a real eclipse within 4y
    // (2026-08-12 partial in Spain, or 2027-08-02 near-total in the south).
    let (jd, obsc) = next_eclipse(julian_day(2026, 1, 1, 0.0), 40.4168, -3.7038)
        .expect("an eclipse within 4 years");
    assert!(obsc > 0.05, "finder obscuration {obsc}");
    let (y, m) = (
        2026 + ((jd - julian_day(2026, 1, 1, 0.0)) / 365.25) as i32,
        jd,
    );
    assert!((2026..=2028).contains(&y), "finder year {y} jd {m}");
}

#[test]
fn all_iana_zones_embedded() {
    use sundial_core::tz::{zone_count, zone_name};
    assert!(zone_count() >= 490, "zones: {}", zone_count());
    let id = |name: &str| {
        (0..zone_count() as i32)
            .find(|&i| zone_name(i) == Some(name))
            .unwrap_or_else(|| panic!("zone {name} missing"))
    };
    // Kathmandu +05:45, Chatham +13:45 in summer, St John's -03:30 winter,
    // Kolkata wartime +06:30 in 1942, Lord Howe half-hour DST +11 summer.
    let cases = [
        ("Asia/Kathmandu", 2026, 6, 1, 5.75),
        ("Pacific/Chatham", 2026, 1, 15, 13.75),
        ("Pacific/Chatham", 2026, 6, 15, 12.75),
        ("America/St_Johns", 2026, 1, 15, -3.5),
        ("Asia/Kolkata", 1942, 10, 1, 6.5),
        ("Australia/Lord_Howe", 2026, 1, 15, 11.0),
        ("Australia/Lord_Howe", 2026, 6, 15, 10.5),
        ("Pacific/Kiritimati", 2026, 6, 1, 14.0),
        ("America/Phoenix", 2026, 7, 1, -7.0), // no DST
        ("America/Denver", 2026, 7, 1, -6.0),
    ];
    for (name, y, m, d, want) in cases {
        let (offset, _) = sundial_core::offset_for_local(id(name), y, m, d, 720.0);
        approx(offset, want, 1e-9, &format!("{name} {y}-{m}-{d}"));
    }
}

#[test]
fn igrf_historical_declination() {
    // London declination: ~16.5W in 1900, ~9W in 1950, crossing zero ~2020.
    approx(
        sundial_core::magnetic_declination(51.5074, -0.1278, 1900.0),
        -16.5,
        0.7,
        "London 1900",
    );
    approx(
        sundial_core::magnetic_declination(51.5074, -0.1278, 1950.0),
        -9.1,
        0.7,
        "London 1950",
    );
    approx(
        sundial_core::magnetic_declination(40.4168, -3.7038, 1900.0),
        -15.8,
        0.7,
        "Madrid 1900",
    );
    approx(
        sundial_core::magnetic_declination(42.6977, 23.3219, 1900.0),
        -5.5,
        0.7,
        "Sofia 1900",
    );
    // Continuity across the IGRF/WMM boundary at 2025.
    let before = sundial_core::magnetic_declination(42.6977, 23.3219, 2024.9);
    let after = sundial_core::magnetic_declination(42.6977, 23.3219, 2025.1);
    approx(before, after, 0.15, "IGRF/WMM continuity");
}

#[test]
fn moon_matches_meeus_worked_example() {
    // Meeus example 47.a: 1992-04-12 0h TD. Apparent longitude 133.167265,
    // latitude -3.229126, distance 368409.7 km, RA 134.688470, dec 13.768368.
    let jd_tt = 2448724.5;
    let jd = jd_tt - sundial_core::solar::delta_t_seconds(jd_tt) / 86400.0;
    let m = sundial_core::moon_position(jd, 0.0, 0.0);
    approx(
        m.ecliptic_longitude_deg,
        133.167265,
        0.002,
        "Moon longitude",
    );
    approx(m.ecliptic_latitude_deg, -3.229126, 0.001, "Moon latitude");
    approx(m.distance_km, 368409.7, 10.0, "Moon distance");
    approx(
        m.right_ascension_deg,
        134.688470,
        0.002,
        "Moon right ascension",
    );
    approx(m.declination_deg, 13.768368, 0.002, "Moon declination");
}

#[test]
fn eclipse_finder_matches_ephemeris() {
    // Greatest visible obscuration, cross-checked with PyEphem (magnitudes)
    // for the eclipses of 2026-2030.
    use sundial_core::{eclipse_circumstances, next_eclipse, EclipseKind};
    let mut jd = julian_day(2026, 1, 1, 0.0);
    for (want_jd, want_mag) in [
        (julian_day(2026, 8, 12, 18.0 + 32.2 / 60.0), 0.999), // a hair short of total
        (julian_day(2027, 8, 2, 8.0 + 51.4 / 60.0), 0.880),
        (julian_day(2028, 1, 26, 16.0 + 55.8 / 60.0), 0.903),
        (julian_day(2030, 6, 1, 5.0 + 6.8 / 60.0), 0.716),
    ] {
        // 2027-02-06 is a sliver (<1%) in Madrid and is skipped by the finder.
        let (max, obsc) = next_eclipse(jd, 40.4168, -3.7038).expect("eclipse");
        approx(
            (max - want_jd) * 1440.0,
            0.0,
            2.0,
            "Madrid eclipse maximum, minutes",
        );
        let e = eclipse_circumstances(max, 40.4168, -3.7038);
        approx(e.magnitude, want_mag, 0.01, "Madrid eclipse magnitude");
        approx(e.obscuration, obsc, 1e-9, "finder obscuration");
        jd = max + 0.3;
    }
    // Tarifa 2027 is total; the 2026-08-12 maximum in Sofia is below the
    // horizon but the partial phase is visible at sunset.
    let (jd, _) = next_eclipse(julian_day(2027, 7, 1, 0.0), 36.0143, -5.6044).unwrap();
    assert_eq!(
        eclipse_circumstances(jd, 36.0143, -5.6044).kind,
        EclipseKind::Total
    );
    let (jd, _) = next_eclipse(julian_day(2026, 1, 1, 0.0), 42.6977, 23.3219).unwrap();
    approx(
        jd,
        julian_day(2026, 8, 12, 17.5),
        0.02,
        "Sofia sunset eclipse",
    );
}

#[test]
fn sunrise_does_not_depend_on_the_clock() {
    // Tromso near the equinox: declination moves fast enough that using the
    // current instant's value shifted sunrise by minutes through the day.
    // Reference (PyEphem, upper limb with 34' refraction): 05:44.2, 18:01.7.
    for clock_h in [0.5, 12.0, 23.5] {
        let p = solar_position(julian_day(2026, 3, 20, clock_h - 1.0), 69.6, 18.9, 1.0);
        approx(p.sunrise_clock_min, 344.17, 0.2, "Tromso sunrise");
        approx(p.sunset_clock_min, 1081.71, 0.2, "Tromso sunset");
        approx(p.solar_noon_clock_min, 711.85, 0.2, "Tromso solar noon");
    }
    // Kiritimati (157 W on UTC+14): noon must land on the clock's own day.
    let p = solar_position(julian_day(2026, 4, 1, 12.0 - 14.0), 1.87, -157.4, 14.0);
    approx(p.solar_noon_clock_min, 753.6, 0.2, "Kiritimati solar noon");
}

#[test]
fn readings_outside_painted_hours_are_not_guessed() {
    // 66 N, midsummer evening: the last line is 20:00 apparent. Past it the
    // dial has nothing to read; it must not report the nearest line instead.
    let cfg = DialConfig::new(66.0, 0.0);
    for minute in 0..180 {
        let ev = evaluate(
            julian_day(2026, 6, 21, 19.5 + minute as f64 / 60.0),
            0.0,
            &cfg,
        );
        let read = ev.shadow.indicated_solar_time_h;
        if read.is_finite() {
            approx(read, ev.solar.apparent_solar_time_h, 0.02, "late reading");
        } else {
            assert!(ev.solar.apparent_solar_time_h > 20.0);
        }
    }
}

#[test]
fn plate_parallel_to_the_axis_has_no_hour_lines() {
    // Due-east wall, and a horizontal dial on the equator: a centre gnomon
    // lies in the plate and every hour line coincides. No fake reading.
    let mut east = DialConfig::new(42.7, 23.3);
    east.dial_type = DialType::Vertical;
    east.wall_declination_deg = -90.0;
    let ev = evaluate(julian_day(2026, 6, 21, 6.0), 3.0, &east);
    assert!(ev.shadow.valid && ev.shadow.indicated_solar_time_h.is_nan());
    assert!(ev.frame.hour_lines.iter().all(|l| !l.valid));
    let ev = evaluate(
        julian_day(2026, 6, 21, 15.0),
        0.0,
        &DialConfig::new(0.0, 0.0),
    );
    assert!(ev.shadow.indicated_solar_time_h.is_nan());
}

#[test]
fn only_hours_the_sun_can_reach_are_engraved() {
    let mut wall = DialConfig::new(42.7, 23.3);
    wall.dial_type = DialType::Vertical;
    let hours: Vec<f64> = build_frame(&wall)
        .hour_lines
        .iter()
        .filter(|l| l.engraved())
        .map(|l| l.hour)
        .collect();
    assert_eq!(
        (hours[0], *hours.last().unwrap()),
        (6.0, 18.0),
        "south wall"
    );
    assert!(build_frame(&DialConfig::new(42.7, 23.3))
        .hour_lines
        .iter()
        .all(|l| l.engraved()));
}

#[test]
fn analemmatic_dial_reads_true_in_the_tropics() {
    for lat in [-23.0, -10.0, 0.0, 5.0, 18.0] {
        for (month, day) in [(3, 1), (6, 21), (12, 21)] {
            for h in 7..=17 {
                let mut cfg = DialConfig::new(lat, 0.0);
                cfg.dial_type = DialType::Analemmatic;
                let ev = evaluate(julian_day(2026, month, day, h as f64), 0.0, &cfg);
                assert!(ev.shadow.valid);
                approx(
                    ev.shadow.indicated_solar_time_h,
                    ev.solar.apparent_solar_time_h,
                    0.01,
                    &format!("lat {lat} {month}/{day} {h}h"),
                );
            }
        }
    }
}

#[test]
fn timezones_beyond_the_table() {
    use sundial_core::tz::{dst_offset_h, standard_offset_h, zone_count, zone_name};
    use sundial_core::{abbrev_for_local, offset_for_local};
    let id = |name: &str| {
        (0..zone_count() as i32)
            .find(|&i| zone_name(i) == Some(name))
            .unwrap()
    };
    // Every zone, not just the first 13, keeps its DST pattern after 2034.
    for (name, y, m, d, want, ab) in [
        ("Europe/Paris", 2040, 7, 1, 2.0, "CEST"),
        ("Europe/Paris", 2040, 3, 24, 1.0, "CET"), // last Sunday is the 25th
        ("Europe/Paris", 2040, 3, 26, 2.0, "CEST"),
        ("America/Chicago", 2045, 7, 1, -5.0, "CDT"),
        ("America/Santiago", 2040, 7, 1, -4.0, "-04"),
        ("Asia/Kolkata", 2040, 7, 1, 5.5, "IST"),
        ("Pacific/Auckland", 2050, 1, 1, 13.0, "NZDT"),
    ] {
        let z = id(name);
        approx(
            offset_for_local(z, y, m, d, 720.0).0,
            want,
            1e-9,
            &format!("{name} {y}-{m}-{d}"),
        );
        assert_eq!(
            abbrev_for_local(z, y, m, d, 720.0),
            ab,
            "{name} {y}-{m}-{d}"
        );
    }
    // No daylight saving in 1850.
    assert!(!offset_for_local(id("Europe/Madrid"), 1850, 7, 1, 720.0).1);
    assert_eq!(dst_offset_h(id("Asia/Kolkata")), None);
    assert_eq!(dst_offset_h(id("Australia/Lord_Howe")), Some(11.0));
    approx(
        standard_offset_h(id("Australia/Lord_Howe")),
        10.5,
        1e-9,
        "Lord Howe standard",
    );
}

#[test]
fn plate_text_is_right() {
    use sundial_core::{generate_svg_with_options, SvgOptions};
    let mut cfg = DialConfig::new(42.6977, 23.3219);
    cfg.dial_type = DialType::Equatorial;
    let svg = generate_svg_with_options(
        &cfg,
        200.0,
        SvgOptions {
            zodiac_curves: true,
            clock_tz_offset_h: Some(5.5),
            ..Default::default()
        },
    );
    // The equator plane stands at the co-latitude, not the latitude.
    assert!(svg.contains("47.3\u{b0} from horizontal"));
    assert!(svg.contains("UTC+5.5"));
    let svg = generate_svg_with_options(
        &DialConfig::new(42.6977, 23.3219),
        200.0,
        SvgOptions {
            zodiac_curves: true,
            ..Default::default()
        },
    );
    assert!(
        svg.contains("\u{264a}\u{264c} Gemini/Leo")
            && svg.contains("\u{2649}\u{264d} Taurus/Virgo")
    );
}

#[test]
fn magnetic_declination_at_the_pole_is_the_meridian_limit() {
    let near = sundial_core::magnetic_declination(89.9, 0.0, 2026.0);
    approx(
        sundial_core::magnetic_declination(90.0, 0.0, 2026.0),
        near,
        1.0,
        "pole",
    );
}

#[test]
fn shared_buffer_layout_is_consistent() {
    use sundial_core::layout::*;
    // Every hour line the dials can produce fits its slot.
    for lat in [-90.0, -33.9, 0.0, 42.7, 90.0] {
        for kind in 0..=4 {
            let mut cfg = DialConfig::new(lat, 0.0);
            cfg.dial_type = DialType::from_i32(kind);
            assert!(build_frame(&cfg).hour_lines.len() <= MAX_HOUR_LINES);
        }
    }
    let mut names: Vec<&str> = FIELDS.iter().map(|f| f.0).collect();
    names.sort_unstable();
    names.dedup();
    assert_eq!(names.len(), FIELDS.len(), "duplicate field name");
    assert!(FIELDS.windows(2).all(|w| w[0].1 < w[1].1));
    assert_eq!(MOON_ALTITUDE_DEG - HOUR_LINES, 17 * 5);
    assert_eq!(BUFFER_LEN, SUNLIT + 2 * MAX_SUNLIT);
    assert!(to_json().starts_with("{\"fields\":{\"decl\":0,\"eot\":1,"));
}

// --- Local skyline ----------------------------------------------------------

const UP: Vec3 = Vec3 {
    x: 0.0,
    y: 0.0,
    z: 1.0,
};
const SOFIA: (f64, f64, f64) = (42.6977, 23.3219, 3.0);

/// A skyline `height` degrees high from azimuth `from` to `to`.
fn obstacle(from: f64, to: f64, height: f64) -> Skyline {
    let mut s = Skyline::FLAT;
    for (i, h) in s.0.iter_mut().enumerate() {
        let centre = (i as f64 + 0.5) * 2.0;
        if from < centre && centre < to {
            *h = height;
        }
    }
    s
}
fn sofia_sun(month: u32, day: u32, face: Vec3, skyline: &Skyline) -> Vec<(f64, f64)> {
    let (lat, lon, tz) = SOFIA;
    sunlit_intervals(
        julian_day(2026, month, day, 9.0),
        lat,
        lon,
        tz,
        face,
        skyline,
    )
}

#[test]
fn open_country_sun_matches_sunrise_and_sunset() {
    let (lat, lon, tz) = SOFIA;
    for (month, day) in [(3, 20), (6, 21), (9, 23), (12, 21)] {
        let s = solar_position(julian_day(2026, month, day, 9.0), lat, lon, tz);
        let lit = sofia_sun(month, day, UP, &Skyline::FLAT);
        assert_eq!(lit.len(), 1);
        // The centre of the disc rises a little after the upper limb.
        approx(lit[0].0 - s.sunrise_clock_min, 1.7, 1.2, "first sun");
        approx(s.sunset_clock_min - lit[0].1, 1.7, 1.2, "last sun");
    }
    // Any hour of the date gives the same answer.
    let at = |h| sunlit_intervals(julian_day(2026, 6, 21, h), lat, lon, tz, UP, &Skyline::FLAT)[0];
    approx(at(-2.9).0, at(20.9).0, 1e-3, "same date, same sunrise");
}

#[test]
fn skyline_edges_are_where_the_sun_crosses_them() {
    let (lat, lon, tz) = SOFIA;
    let skyline = obstacle(160.0, 200.0, 40.0); // a house to the south
    let lit = sofia_sun(12, 21, UP, &skyline);
    assert_eq!(lit.len(), 2, "winter noon Sun (24 deg) is behind it");
    for (minute, edge) in [(lit[0].1, 160.0), (lit[1].0, 200.0)] {
        let jd = julian_day(2026, 12, 21, minute / 60.0 - tz);
        approx(
            solar_position(jd, lat, lon, tz).azimuth_deg,
            edge,
            0.05,
            "azimuth at the edge",
        );
    }
    // The summer noon Sun (71 deg) clears it.
    assert_eq!(sofia_sun(6, 21, UP, &skyline).len(), 1);

    // A level ridge all round: the Sun appears at its height.
    let lit = sofia_sun(6, 21, UP, &obstacle(0.0, 360.0, 20.0));
    let jd = julian_day(2026, 6, 21, lit[0].0 / 60.0 - tz);
    let alt = solar_position(jd, lat, lon, tz).apparent_altitude_deg;
    approx(alt, 20.0, 0.02, "altitude over the ridge");
}

#[test]
fn wall_faces_only_get_the_sun_in_front_of_them() {
    let south_wall = Vec3::new(0.0, -1.0, 0.0);
    let north_wall = Vec3::new(0.0, 1.0, 0.0);
    // At the equinox a south wall sees all of the day but the few minutes when
    // refraction shows the Sun before it reaches due east and after due west.
    let day = sofia_sun(3, 20, UP, &Skyline::FLAT);
    let south = sofia_sun(3, 20, south_wall, &Skyline::FLAT);
    approx(south[0].1 - south[0].0, day[0].1 - day[0].0, 8.0, "equinox");
    // In June the north wall gets early morning and late evening only.
    assert_eq!(sofia_sun(6, 21, north_wall, &Skyline::FLAT).len(), 2);
    assert_eq!(sofia_sun(6, 21, south_wall, &Skyline::FLAT).len(), 1);
}

#[test]
fn polar_day_and_night_sunlight() {
    let sun = |month, skyline: &Skyline| {
        sunlit_intervals(
            julian_day(2026, month, 21, 10.0),
            78.2232,
            15.6267,
            2.0,
            UP,
            skyline,
        )
    };
    let day = sun(6, &Skyline::FLAT);
    approx(day[0].1 - day[0].0, 1440.0, 1e-6, "midnight sun");
    assert!(sun(12, &Skyline::FLAT).is_empty());
    // A mountain to the north takes the midnight sun (11.7 deg) away.
    assert!(
        sun(6, &obstacle(0.0, 360.0, 12.5))
            .iter()
            .map(|(a, b)| b - a)
            .sum::<f64>()
            < 1300.0
    );
}

#[test]
fn no_shadow_behind_the_skyline() {
    let cfg = DialConfig::new(SOFIA.0, SOFIA.1);
    let jd = julian_day(2026, 12, 21, 10.0);
    let open = evaluate(jd, 2.0, &cfg).shadow;
    let shaded = evaluate_with_skyline(jd, 2.0, &cfg, &obstacle(160.0, 200.0, 40.0)).shadow;
    assert!(open.valid && !open.sun_behind_skyline);
    assert!(shaded.sun_above_horizon && shaded.sun_behind_skyline && !shaded.valid);
    assert!(shaded.indicated_solar_time_h.is_nan());
}
