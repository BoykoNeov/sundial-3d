//! Printable dial plate as SVG, at true physical size (mm).
//!
//! The plate is generated for a *correctly installed* dial: azimuth, tilt,
//! magnetic offset and gnomon override in the config are ignored, wall
//! declination is honoured. Includes hour + half-hour lines, numerals, date
//! curves (nodus shadow locus at both solstices and the equinoxes), the
//! gnomon base line, a scale bar to verify print scaling, and a to-scale
//! gnomon cutting template with dimensions.
//!
//! The title is left as `{{TITLE}}` for the caller (web view / CLI) to fill,
//! which keeps string passing out of the WASM ABI.

use crate::dial::{build_frame, nodus_shadow_dial_coords, painted_line_direction, DialConfig, DialType};

fn fmt(x: f64) -> String {
    format!("{x:.2}")
}

#[derive(Clone, Copy, Debug, Default)]
pub struct SvgOptions {
    /// Roman numerals (traditional IIII for 4) instead of Arabic.
    pub roman_numerals: bool,
    /// Zodiac date curves (declination lines by sign) instead of
    /// solstice/equinox curves.
    pub zodiac_curves: bool,
    /// Engrave mean-time figure-8 hour curves assuming this fixed UTC
    /// offset (standard time, or +1 for a daylight-time dial).
    pub clock_tz_offset_h: Option<f64>,
    /// Engrave Italian (from sunset) and Babylonian (from sunrise) hour curves.
    pub exotic_hours: bool,
}

fn numeral(hour: f64, roman: bool) -> String {
    if !roman {
        return format!("{hour:.0}");
    }
    match (hour as i32).rem_euclid(12) {
        0 => "XII".into(),
        1 => "I".into(),
        2 => "II".into(),
        3 => "III".into(),
        4 => "IIII".into(), // traditional dial-maker's four
        5 => "V".into(),
        6 => "VI".into(),
        7 => "VII".into(),
        8 => "VIII".into(),
        9 => "IX".into(),
        10 => "X".into(),
        _ => "XI".into(),
    }
}

pub fn generate_svg(cfg: &DialConfig, size_mm: f64) -> String {
    generate_svg_with_options(cfg, size_mm, SvgOptions::default())
}

pub fn generate_svg_with_options(cfg: &DialConfig, size_mm: f64, opts: SvgOptions) -> String {
    if cfg.dial_type == DialType::Analemmatic {
        return generate_analemmatic_svg(cfg, size_mm, opts);
    }
    let flat = DialConfig {
        azimuth_deg: 0.0,
        magnetic_declination_deg: 0.0,
        tilt_deg: 0.0,
        gnomon_angle_override_deg: None,
        // Smaller gnomon than the 3D view: keeps the winter-solstice date
        // curve on the plate instead of metres beyond it.
        gnomon_base: 0.55,
        ..*cfg
    };
    let frame = build_frame(&flat);
    let size = size_mm.clamp(60.0, 600.0);
    // Dial units: plate radius 1.65 (disc) or width 3.3 (wall rectangle).
    let scale = (size / 2.0) / 1.65; // mm per dial unit
    let plate_h_mm = match cfg.dial_type {
        DialType::Vertical => 2.5 * scale,
        _ => size,
    };
    let margin = 18.0;
    let title_h = 26.0;
    let footer_h = 95.0;
    let page_w = size + 2.0 * margin;
    let page_h = title_h + plate_h_mm + footer_h;
    let cx = page_w / 2.0;
    let cy = title_h + plate_h_mm / 2.0;
    // Dial coordinates -> page mm (v up the page).
    let px = |du: f64| cx + du * scale;
    let py = |dv: f64| cy - dv * scale;

    let mut s = String::new();
    s.push_str(&format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}mm\" height=\"{}mm\" viewBox=\"0 0 {} {}\">\n",
        fmt(page_w), fmt(page_h), fmt(page_w), fmt(page_h)
    ));
    s.push_str("<rect width=\"100%\" height=\"100%\" fill=\"white\"/>\n");
    s.push_str(&format!(
        "<text x=\"{}\" y=\"11\" font-family=\"sans-serif\" font-size=\"7\" font-weight=\"bold\" text-anchor=\"middle\">{{{{TITLE}}}}</text>\n",
        fmt(cx)
    ));
    let kind = match cfg.dial_type {
        DialType::Horizontal => "Horizontal dial".to_string(),
        DialType::Vertical => format!(
            "Vertical wall dial, wall declination {:+.1}° (0 = due south)",
            cfg.wall_declination_deg
        ),
        DialType::Equatorial => "Equatorial dial".to_string(),
        DialType::Inclining => format!(
            "Inclining/reclining dial, plane normal azimuth {:.0}°, plane {:.0}° from horizontal",
            cfg.plane_azimuth_deg, cfg.plane_tilt_deg
        ),
        DialType::Analemmatic => "Analemmatic dial".to_string(),
    };
    s.push_str(&format!(
        "<text x=\"{}\" y=\"19\" font-family=\"sans-serif\" font-size=\"4.2\" text-anchor=\"middle\" fill=\"#444\">{} · latitude {:+.4}° · longitude {:+.4}° · reads apparent solar time</text>\n",
        fmt(cx), kind, cfg.latitude_deg, cfg.longitude_deg
    ));
    if let Some(tz) = opts.clock_tz_offset_h {
        s.push_str(&format!(
            "<text x=\"{}\" y=\"24.5\" font-family=\"sans-serif\" font-size=\"4\" text-anchor=\"middle\" fill=\"#148f77\">teal figure-8s read clock time (UTC{:+.0}) from the nodus shadow</text>\n",
            fmt(cx), tz
        ));
    }

    // Plate outline + clip
    s.push_str("<defs><clipPath id=\"plate\">");
    match cfg.dial_type {
        DialType::Vertical => s.push_str(&format!(
            "<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\"/>",
            fmt(px(-1.65)), fmt(py(1.25)), fmt(3.3 * scale), fmt(2.5 * scale)
        )),
        _ => s.push_str(&format!(
            "<circle cx=\"{}\" cy=\"{}\" r=\"{}\"/>",
            fmt(cx), fmt(cy), fmt(1.65 * scale)
        )),
    }
    s.push_str("</clipPath></defs>\n");
    match cfg.dial_type {
        DialType::Vertical => s.push_str(&format!(
            "<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" fill=\"#fdf6e3\" stroke=\"#333\" stroke-width=\"0.7\"/>\n",
            fmt(px(-1.65)), fmt(py(1.25)), fmt(3.3 * scale), fmt(2.5 * scale)
        )),
        _ => {
            s.push_str(&format!(
                "<circle cx=\"{}\" cy=\"{}\" r=\"{}\" fill=\"#fdf6e3\" stroke=\"#333\" stroke-width=\"0.7\"/>\n",
                fmt(cx), fmt(cy), fmt(1.65 * scale)
            ));
            s.push_str(&format!(
                "<circle cx=\"{}\" cy=\"{}\" r=\"{}\" fill=\"none\" stroke=\"#999\" stroke-width=\"0.3\"/>\n",
                fmt(cx), fmt(cy), fmt(1.52 * scale)
            ));
        }
    }

    s.push_str("<g clip-path=\"url(#plate)\">\n");

    // Date curves: nodus shadow locus at fixed declinations — solstices and
    // equinoxes, or the zodiac ingress declinations if requested.
    let date_curves: Vec<(f64, &str, &str)> = if opts.zodiac_curves {
        vec![
            (23.44, "\u{264b} Cancer", "#c0392b"),
            (20.15, "\u{264a}\u{2652} Gemini/Leo", "#ca6f1e"),
            (11.47, "\u{2649}\u{2653} Taurus/Virgo", "#b7950b"),
            (0.0, "\u{2648}\u{264e} Aries/Libra", "#2471a3"),
            (-11.47, "\u{264f}\u{2653} Scorpio/Pisces", "#1e8449"),
            (-20.15, "\u{2650}\u{2652} Sagittarius/Aquarius", "#117a65"),
            (-23.44, "\u{2651} Capricorn", "#6c3483"),
        ]
    } else {
        vec![
            (23.44, "Jun solstice", "#c0392b"),
            (0.0, "equinoxes", "#2471a3"),
            (-23.44, "Dec solstice", "#1e8449"),
        ]
    };
    for (decl, label, color) in date_curves {
        let mut pts: Vec<String> = Vec::new();
        let mut label_pt: Option<(f64, f64)> = None;
        let mut h = -135.0;
        while h <= 135.0 {
            if let Some((du, dv)) = nodus_shadow_dial_coords(&flat, decl, h) {
                if du.abs() < 2.2 && dv.abs() < 2.2 {
                    pts.push(format!("{},{}", fmt(px(du)), fmt(py(dv))));
                    if h.abs() < 7.5 {
                        label_pt = Some((du, dv));
                    }
                }
            }
            h += 3.0;
        }
        if pts.len() > 2 {
            s.push_str(&format!(
                "<polyline points=\"{}\" fill=\"none\" stroke=\"{}\" stroke-width=\"0.45\" stroke-dasharray=\"2.2 1.4\"/>\n",
                pts.join(" "), color
            ));
            if let Some((du, dv)) = label_pt {
                s.push_str(&format!(
                    "<text x=\"{}\" y=\"{}\" font-family=\"sans-serif\" font-size=\"3.6\" fill=\"{}\" text-anchor=\"middle\">{}</text>\n",
                    fmt(px(du)), fmt(py(dv) + 4.2), color, label
                ));
            }
        }
    }

    // Mean-time figure-8 hour curves: nodus shadow at a fixed clock time
    // through the year. Read clock time where the nodus shadow falls.
    if let Some(tz) = opts.clock_tz_offset_h {
        for clock_hour in 6..=18 {
            let curve = crate::dial::clock_time_curve(&flat, clock_hour as f64, tz, 2026);
            let pts: Vec<String> = curve
                .iter()
                .filter(|(du, dv, _)| du.abs() < 2.2 && dv.abs() < 2.2)
                .map(|(du, dv, _)| format!("{},{}", fmt(px(*du)), fmt(py(*dv))))
                .collect();
            if pts.len() > 4 {
                s.push_str(&format!(
                    "<polyline points=\"{}\" fill=\"none\" stroke=\"#148f77\" stroke-width=\"0.5\"/>\n",
                    pts.join(" ")
                ));
                if let Some((du, dv, _)) = curve.iter().min_by_key(|(_, _, doy)| {
                    (*doy as i32 - 80).abs()
                }) {
                    if du.abs() < 1.6 && dv.abs() < 1.6 {
                        s.push_str(&format!(
                            "<text x=\"{}\" y=\"{}\" font-family=\"sans-serif\" font-size=\"4\" font-weight=\"bold\" fill=\"#148f77\" text-anchor=\"middle\">{}</text>\n",
                            fmt(px(*du)), fmt(py(*dv) - 2.0),
                            numeral(clock_hour as f64, opts.roman_numerals)
                        ));
                    }
                }
            }
        }
    }

    // Italian (rust) and Babylonian (violet) hour curves: nodus shadow locus
    // at a fixed count of hours from sunset / sunrise.
    if opts.exotic_hours {
        use crate::dial::{exotic_hour_curve, ExoticHours};
        for (kind, hours, color, prefix) in [
            (ExoticHours::Italian, 12..=23, "#b03a2e", "I"),
            (ExoticHours::Babylonian, 1..=14, "#6c3483", "B"),
        ] {
            for hour in hours {
                let curve = exotic_hour_curve(&flat, kind, hour as f64);
                let pts: Vec<String> = curve
                    .iter()
                    .filter(|(du, dv, _)| du.abs() < 2.2 && dv.abs() < 2.2)
                    .map(|(du, dv, _)| format!("{},{}", fmt(px(*du)), fmt(py(*dv))))
                    .collect();
                if pts.len() > 4 {
                    s.push_str(&format!(
                        "<polyline points=\"{}\" fill=\"none\" stroke=\"{}\" stroke-width=\"0.4\" opacity=\"0.75\"/>\n",
                        pts.join(" "), color
                    ));
                    if let Some((du, dv, _)) = curve.iter()
                        .min_by(|a, b| a.2.abs().partial_cmp(&b.2.abs()).unwrap())
                    {
                        if du.abs() < 1.6 && dv.abs() < 1.6 {
                            s.push_str(&format!(
                                "<text x=\"{}\" y=\"{}\" font-family=\"sans-serif\" font-size=\"3.4\" fill=\"{}\" text-anchor=\"middle\">{}{}</text>\n",
                                fmt(px(*du)), fmt(py(*dv) - 1.5), color, prefix, hour
                            ));
                        }
                    }
                }
            }
        }
        s.push_str(&format!(
            "<text x=\"{}\" y=\"{}\" font-family=\"sans-serif\" font-size=\"3.8\" text-anchor=\"middle\" fill=\"#666\">I = Italian hours from sunset (24 = sunset) · B = Babylonian hours from sunrise</text>\n",
            fmt(cx), fmt(title_h + size + 4.0)
        ));
    }

    // Half-hour lines (faint, shorter), then hour lines + numerals.
    for half in 0..=32 {
        let hour = 4.0 + half as f64 * 0.5;
        if (hour.fract()).abs() < 1e-9 {
            continue;
        }
        if let Some((du, dv)) = painted_line_direction(&flat, hour) {
            s.push_str(&format!(
                "<line x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\" stroke=\"#bbb\" stroke-width=\"0.3\"/>\n",
                fmt(px(du * 0.9)), fmt(py(dv * 0.9)), fmt(px(du * 1.52)), fmt(py(dv * 1.52))
            ));
        }
    }
    for line in &frame.hour_lines {
        if !line.valid {
            continue;
        }
        let du = line.direction.dot(frame.u);
        let dv = line.direction.dot(frame.v);
        let noon = (line.hour - 12.0).abs() < 1e-9;
        let (stroke, width) = if noon { ("#8a3b2e", 0.9) } else { ("#46341e", 0.5) };
        s.push_str(&format!(
            "<line x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\" stroke=\"{}\" stroke-width=\"{}\"/>\n",
            fmt(px(du * 0.14)), fmt(py(dv * 0.14)), fmt(px(du * 1.75)), fmt(py(dv * 1.75)),
            stroke, width
        ));
        let r_num = 1.34;
        s.push_str(&format!(
            "<text x=\"{}\" y=\"{}\" font-family=\"sans-serif\" font-size=\"5.5\" {} text-anchor=\"middle\" dominant-baseline=\"middle\" fill=\"#333\">{}</text>\n",
            fmt(px(du * r_num)), fmt(py(dv * r_num)),
            if noon { "font-weight=\"bold\"" } else { "" },
            numeral(line.hour, opts.roman_numerals)
        ));
    }

    // Gnomon base line (mount the gnomon along this, perpendicular to plate).
    let base_du = frame.gnomon_base_point.dot(frame.u);
    let base_dv = frame.gnomon_base_point.dot(frame.v);
    s.push_str(&format!(
        "<line x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\" stroke=\"#7a5a1e\" stroke-width=\"1.1\"/>\n",
        fmt(cx), fmt(cy), fmt(px(base_du)), fmt(py(base_dv))
    ));
    s.push_str("</g>\n");

    // Centre mark + north arrow (horizontal dials: align to true north).
    s.push_str(&format!(
        "<circle cx=\"{}\" cy=\"{}\" r=\"1.1\" fill=\"#333\"/>\n",
        fmt(cx), fmt(cy)
    ));
    if cfg.dial_type == DialType::Horizontal {
        // North in dial coordinates for the correctly installed frame.
        let n_du = crate::vec3::Vec3::NORTH.dot(frame.u);
        let n_dv = crate::vec3::Vec3::NORTH.dot(frame.v);
        let (ax, ay) = (px(n_du * 1.78), py(n_dv * 1.78));
        s.push_str(&format!(
            "<line x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\" stroke=\"#c0392b\" stroke-width=\"0.7\"/>\n\
             <text x=\"{}\" y=\"{}\" font-family=\"sans-serif\" font-size=\"6\" font-weight=\"bold\" fill=\"#c0392b\" text-anchor=\"middle\">N</text>\n",
            fmt(px(n_du * 1.6)), fmt(py(n_dv * 1.6)), fmt(ax), fmt(ay),
            fmt(px(n_du * 1.95)), fmt(py(n_dv * 1.95))
        ));
    }

    // --- Footer: scale bar, gnomon template, instructions ---
    let fy = title_h + plate_h_mm + 10.0;
    // Scale bar 50 mm
    s.push_str(&format!(
        "<g font-family=\"sans-serif\" font-size=\"3.6\" fill=\"#333\">\
         <rect x=\"{}\" y=\"{}\" width=\"25\" height=\"2.2\" fill=\"#333\"/>\
         <rect x=\"{}\" y=\"{}\" width=\"25\" height=\"2.2\" fill=\"white\" stroke=\"#333\" stroke-width=\"0.3\"/>\
         <text x=\"{}\" y=\"{}\">0</text><text x=\"{}\" y=\"{}\">25</text>\
         <text x=\"{}\" y=\"{}\">50 mm — check print scale</text></g>\n",
        fmt(margin), fmt(fy), fmt(margin + 25.0), fmt(fy),
        fmt(margin), fmt(fy + 7.0), fmt(margin + 23.0), fmt(fy + 7.0),
        fmt(margin + 48.0), fmt(fy + 7.0)
    ));

    // Gnomon template, same scale as the plate.
    let tip_du = frame.gnomon_tip.dot(frame.u);
    let tip_dv = frame.gnomon_tip.dot(frame.v);
    let tip_h = frame.gnomon_tip.dot(frame.normal);
    // Template axes: horizontal = along gnomon base direction, vertical = height.
    let base_len = (base_du * base_du + base_dv * base_dv).sqrt();
    let tip_along = if base_len > 1e-9 {
        (tip_du * base_du + tip_dv * base_dv) / base_len
    } else {
        0.0
    };
    let gx = margin;
    let gy = fy + 46.0;
    // Same scale as the plate when it fits the footer; otherwise scaled to
    // fit, with true dimensions printed below either way.
    let g_scale = scale
        .min(30.0 / tip_h.abs().max(0.01))
        .min((page_w - 2.0 * margin) / base_len.max(tip_along.abs()).max(0.01));
    let (bx, by) = (gx + base_len * g_scale, gy);
    let (tx, ty) = (gx + tip_along * g_scale, gy - tip_h.abs() * g_scale);
    s.push_str(&format!(
        "<text x=\"{}\" y=\"{}\" font-family=\"sans-serif\" font-size=\"4.2\" font-weight=\"bold\">Gnomon template ({})</text>\n",
        fmt(gx), fmt(fy + 13.0),
        if (g_scale - scale).abs() < 1e-9 {
            "same scale as plate — cut along outline".to_string()
        } else {
            format!("scaled {:.0}% of plate scale — use printed dimensions", g_scale / scale * 100.0)
        }
    ));
    s.push_str(&format!(
        "<polygon points=\"{},{} {},{} {},{}\" fill=\"#f5deb3\" stroke=\"#7a5a1e\" stroke-width=\"0.6\"/>\n",
        fmt(gx), fmt(gy), fmt(bx), fmt(by), fmt(tx), fmt(ty)
    ));
    let style_len_mm = frame.gnomon_tip.length() * scale;
    s.push_str(&format!(
        "<text x=\"{}\" y=\"{}\" font-family=\"sans-serif\" font-size=\"3.8\" fill=\"#333\">base {:.1} mm · height {:.1} mm · style {:.1} mm · style angle {:.1}° to plate</text>\n",
        fmt(gx), fmt(gy + 6.0),
        base_len * scale, tip_h.abs() * scale, style_len_mm, frame.correct_gnomon_angle_deg
    ));

    let instructions: Vec<String> = match cfg.dial_type {
        DialType::Horizontal => vec![
            "Mount the gnomon perpendicular to the plate along the thick base line, style edge uppermost,".into(),
            format!(
                "tip pointing {} (toward the elevated celestial pole). Level the plate and rotate it so the",
                if cfg.latitude_deg >= 0.0 { "north" } else { "south" }
            ),
            "red N arrow / noon line points to true north (not magnetic). The style shadow reads".into(),
            "apparent solar time; add longitude + equation-of-time corrections for clock time.".into(),
        ],
        DialType::Vertical => vec![
            format!(
                "Mount on a vertical wall whose outward normal bears {:.1}° (compass). Gnomon perpendicular",
                (180.0 + cfg.wall_declination_deg).rem_euclid(360.0)
            ),
            "to the plate along the thick base line, style edge uppermost. Reads apparent solar time.".into(),
        ],
        DialType::Inclining => vec![
            format!(
                "Mount the plate with its normal bearing {:.0}° (compass) and tilted {:.0}° from horizontal.",
                cfg.plane_azimuth_deg, cfg.plane_tilt_deg
            ),
            "Gnomon perpendicular to the plate along the thick base line, style edge uppermost.".into(),
            "Reads apparent solar time.".into(),
        ],
        DialType::Analemmatic => vec![],
        DialType::Equatorial => vec![
            "Tilt the plate parallel to the equator (normal toward the elevated celestial pole,".into(),
            format!(
                "{:.1}° from horizontal here); gnomon rod perpendicular through the centre. Reads apparent solar time.",
                cfg.latitude_deg.abs()
            ),
        ],
    };
    let mut iy = gy + 15.0;
    for line in &instructions {
        s.push_str(&format!(
            "<text x=\"{}\" y=\"{}\" font-family=\"sans-serif\" font-size=\"3.8\" fill=\"#444\">{}</text>\n",
            fmt(margin), fmt(iy), line
        ));
        iy += 5.0;
    }
    s.push_str("</svg>\n");
    s
}

/// Analemmatic (human) dial plate: ellipse of hour points and a date scale
/// along the minor axis. Stand on today's date; your shadow reads the hour.
fn generate_analemmatic_svg(cfg: &DialConfig, size_mm: f64, opts: SvgOptions) -> String {
    use crate::dial::{analemmatic_date_offset, analemmatic_hour_point, ANALEMMATIC_M};
    let size = size_mm.clamp(60.0, 600.0);
    let scale = (size / 2.0) / 1.65;
    let margin = 18.0;
    let title_h = 26.0;
    let footer_h = 62.0;
    let page_w = size + 2.0 * margin;
    let page_h = title_h + size + footer_h;
    let cx = page_w / 2.0;
    let cy = title_h + size / 2.0;
    let px = |du: f64| cx + du * scale;
    let py = |dv: f64| cy - dv * scale;
    let lat = cfg.latitude_deg;
    let ry = (ANALEMMATIC_M * lat.to_radians().sin()).abs() * scale;

    let mut s = String::new();
    s.push_str(&format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}mm\" height=\"{}mm\" viewBox=\"0 0 {} {}\">\n",
        fmt(page_w), fmt(page_h), fmt(page_w), fmt(page_h)
    ));
    s.push_str("<rect width=\"100%\" height=\"100%\" fill=\"white\"/>\n");
    s.push_str(&format!(
        "<text x=\"{}\" y=\"11\" font-family=\"sans-serif\" font-size=\"7\" font-weight=\"bold\" text-anchor=\"middle\">{{{{TITLE}}}}</text>\n",
        fmt(cx)
    ));
    s.push_str(&format!(
        "<text x=\"{}\" y=\"19\" font-family=\"sans-serif\" font-size=\"4.2\" text-anchor=\"middle\" fill=\"#444\">Analemmatic (human) dial · latitude {:+.4}° · longitude {:+.4}° · reads apparent solar time</text>\n",
        fmt(cx), lat, cfg.longitude_deg
    ));
    // Plate + ellipse
    s.push_str(&format!(
        "<circle cx=\"{}\" cy=\"{}\" r=\"{}\" fill=\"#fdf6e3\" stroke=\"#333\" stroke-width=\"0.7\"/>\n",
        fmt(cx), fmt(cy), fmt(1.65 * scale)
    ));
    s.push_str(&format!(
        "<ellipse cx=\"{}\" cy=\"{}\" rx=\"{}\" ry=\"{}\" fill=\"none\" stroke=\"#46341e\" stroke-width=\"0.6\"/>\n",
        fmt(cx), fmt(cy), fmt(ANALEMMATIC_M * scale), fmt(ry.max(1.0))
    ));
    // Hour points + numerals
    for h in 4..=20 {
        let (du, dv) = analemmatic_hour_point(lat, h as f64);
        s.push_str(&format!(
            "<circle cx=\"{}\" cy=\"{}\" r=\"1.6\" fill=\"#46341e\"/>\n",
            fmt(px(du)), fmt(py(dv))
        ));
        let out = 1.14;
        s.push_str(&format!(
            "<text x=\"{}\" y=\"{}\" font-family=\"sans-serif\" font-size=\"5.5\" {} text-anchor=\"middle\" dominant-baseline=\"middle\" fill=\"#333\">{}</text>\n",
            fmt(px(du * out)), fmt(py(dv * out)),
            if h == 12 { "font-weight=\"bold\"" } else { "" },
            numeral(h as f64, opts.roman_numerals)
        ));
    }
    // Date scale along the minor axis, month marks from mid-month declination.
    let d_min = analemmatic_date_offset(lat, -23.44);
    let d_max = analemmatic_date_offset(lat, 23.44);
    s.push_str(&format!(
        "<line x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\" stroke=\"#7a5a1e\" stroke-width=\"1\"/>\n",
        fmt(cx), fmt(py(d_min)), fmt(cx), fmt(py(d_max))
    ));
    let months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
    for (i, name) in months.iter().enumerate() {
        let jd = crate::solar::julian_day(2026, (i + 1) as u32, 15, 12.0);
        let decl = crate::solar::solar_coordinates(jd).declination_deg;
        let d = analemmatic_date_offset(lat, decl);
        s.push_str(&format!(
            "<line x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\" stroke=\"#7a5a1e\" stroke-width=\"0.5\"/>\n\
             <text x=\"{}\" y=\"{}\" font-family=\"sans-serif\" font-size=\"3.6\" fill=\"#7a5a1e\">{}</text>\n",
            fmt(cx - 3.0), fmt(py(d)), fmt(cx + 3.0), fmt(py(d)),
            fmt(cx + 4.5), fmt(py(d) + 1.2), name
        ));
    }
    // North arrow
    s.push_str(&format!(
        "<text x=\"{}\" y=\"{}\" font-family=\"sans-serif\" font-size=\"6\" font-weight=\"bold\" fill=\"#c0392b\" text-anchor=\"middle\">N</text>\n",
        fmt(cx), fmt(py(1.8))
    ));
    // Footer: scale bar + instructions
    let fy = title_h + size + 10.0;
    s.push_str(&format!(
        "<g font-family=\"sans-serif\" font-size=\"3.6\" fill=\"#333\">\
         <rect x=\"{}\" y=\"{}\" width=\"25\" height=\"2.2\" fill=\"#333\"/>\
         <rect x=\"{}\" y=\"{}\" width=\"25\" height=\"2.2\" fill=\"white\" stroke=\"#333\" stroke-width=\"0.3\"/>\
         <text x=\"{}\" y=\"{}\">0</text><text x=\"{}\" y=\"{}\">50 mm — check print scale</text></g>\n",
        fmt(margin), fmt(fy), fmt(margin + 25.0), fmt(fy),
        fmt(margin), fmt(fy + 7.0), fmt(margin + 48.0), fmt(fy + 7.0)
    ));
    let instructions = [
        "Lay the plate level with the red N toward true north. Stand upright on today's date mark",
        "on the centre scale; the direction of your shadow across the ellipse reads apparent solar",
        "time. Works best as a garden dial several metres across — scale the print up accordingly.",
    ];
    let mut iy = fy + 16.0;
    for line in instructions {
        s.push_str(&format!(
            "<text x=\"{}\" y=\"{}\" font-family=\"sans-serif\" font-size=\"3.8\" fill=\"#444\">{}</text>\n",
            fmt(margin), fmt(iy), line
        ));
        iy += 5.0;
    }
    s.push_str("</svg>\n");
    s
}
