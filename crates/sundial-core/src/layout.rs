//! Layout of the f64 buffer shared with the web view: the only place it is
//! written down. `wasm.rs` fills the buffer through these constants, and the
//! view reads the same table at start-up (`sundial_layout`), so adding or
//! moving a field here needs no matching index in JavaScript.

/// Values per painted hour line, in order. `du`/`dv` give the direction in
/// dial coordinates, so the view can draw centre + r*(du*u + dv*v).
pub const HOUR_LINE: [&str; 5] = ["hour", "angle", "engraved", "du", "dv"];
/// The dials paint 04:00-20:00.
pub const MAX_HOUR_LINES: usize = 17;

/// Periods of sun reported for a day; the total always counts them all.
pub const MAX_SUNLIT: usize = 24;

/// `CONSTANT "name in JavaScript" size`, placed one after the other.
macro_rules! layout {
    ($($(#[$doc:meta])* $name:ident $js:literal $size:expr;)*) => {
        layout!(@place 0; $($(#[$doc])* $name $size;)*);
        /// JavaScript name and first index of every field.
        pub const FIELDS: &[(&str, usize)] = &[$(($js, $name)),*];
    };
    (@place $at:expr;) => {
        pub const BUFFER_LEN: usize = $at;
    };
    (@place $at:expr; $(#[$doc:meta])* $name:ident $size:expr; $($rest:tt)*) => {
        $(#[$doc])*
        pub const $name: usize = $at;
        layout!(@place $name + $size; $($rest)*);
    };
}

layout! {
    // --- sundial_evaluate ---
    DECLINATION_DEG "decl" 1;
    EQUATION_OF_TIME_MIN "eot" 1;
    HOUR_ANGLE_DEG "hourAngle" 1;
    /// Geometric altitude, without refraction.
    ALTITUDE_DEG "alt" 1;
    AZIMUTH_DEG "az" 1;
    APPARENT_SOLAR_TIME_H "apparent" 1;
    MEAN_SOLAR_TIME_H "mean" 1;
    SUNRISE_CLOCK_MIN "sunrise" 1;
    SUNSET_CLOCK_MIN "sunset" 1;
    SOLAR_NOON_CLOCK_MIN "noon" 1;
    DAY_LENGTH_MIN "dayLen" 1;
    /// -1 polar night, 0 normal, +1 polar day.
    POLAR "polar" 1;
    /// Vectors are ENU.
    SUN "sun" 3;
    SHADOW_VALID "shadowValid" 1;
    SUN_ABOVE_HORIZON "above" 1;
    SUN_IN_FRONT "inFront" 1;
    SUN_BEHIND_SKYLINE "blocked" 1;
    SHADOW_ANGLE_DEG "shadowAngle" 1;
    SHADOW_LENGTH "shadowLen" 1;
    INDICATED_TIME_H "indicated" 1;
    GNOMON_ANGLE_DEG "gnomonAngle" 1;
    CORRECT_GNOMON_ANGLE_DEG "correctGnomon" 1;
    U "u" 3;
    V "v" 3;
    NORMAL "normal" 3;
    STYLE "style" 3;
    POLAR_AXIS "polarAxis" 3;
    GNOMON_BASE_POINT "basePt" 3;
    GNOMON_TIP "tip" 3;
    BASE_SHADOW "baseShadow" 3;
    TIP_SHADOW "tipShadow" 3;
    APPARENT_ALTITUDE_DEG "apparentAlt" 1;
    REFRACTION_DEG "refraction" 1;
    HOUR_LINE_COUNT "hourCount" 1;
    /// One `HOUR_LINE` record per line.
    HOUR_LINES "hours" HOUR_LINE.len() * MAX_HOUR_LINES;

    // --- sundial_moon; the two calls do not disturb each other's fields ---
    MOON_ALTITUDE_DEG "moonAlt" 1;
    MOON_AZIMUTH_DEG "moonAz" 1;
    MOON_ILLUMINATION "moonIllum" 1;
    MOON_AGE_DAYS "moonAge" 1;
    MOON_CORRECTION_H "moonCorr" 1;
    MOON_CLASSIC_CORRECTION_H "moonClassic" 1;
    MOON_DIAL_READING_H "moonReading" 1;
    MOON_VECTOR "moonVec" 3;
    MOON_DISTANCE_KM "moonDist" 1;
    ECLIPSE_SEPARATION_DEG "eclipseSep" 1;
    /// Also set by sundial_next_eclipse, for the eclipse it found.
    ECLIPSE_OBSCURATION "eclipseObsc" 1;
    ECLIPSE_MAGNITUDE "eclipseMag" 1;
    /// 0 none, 1 partial, 2 total, 3 annular.
    ECLIPSE_KIND "eclipseKind" 1;
    SUN_RADIUS_DEG "sunRadius" 1;
    MOON_RADIUS_DEG "moonRadius" 1;
    MOON_BEHIND_SKYLINE "moonBlocked" 1;

    // --- sundial_sunlit ---
    SUNLIT_TOTAL_MIN "sunlitTotal" 1;
    /// (from, to) in clock minutes.
    SUNLIT "sunlit" 2 * MAX_SUNLIT;
}

/// The table as JSON: `{"fields":{"decl":0,…},"hourLine":["hour",…]}`.
pub fn to_json() -> String {
    let fields: Vec<String> = FIELDS
        .iter()
        .map(|(name, at)| format!("\"{name}\":{at}"))
        .collect();
    format!(
        "{{\"fields\":{{{}}},\"hourLine\":[\"{}\"]}}",
        fields.join(","),
        HOUR_LINE.join("\",\"")
    )
}
