//! sundial-core: solar position, sundial geometry, shadow projection.
//!
//! Frames: all vectors are local ENU (x east, y north, z up), dial centre at
//! the origin. Angles are degrees, times are hours or clock-minutes as named.
//! No dependencies; the same code runs natively (tests, CLI) and as
//! WebAssembly in the web view through the raw ABI in `wasm`.

pub mod dial;
pub mod geomag;
pub mod igrf_data;
pub mod moon;
pub mod solar;
pub mod svg;
pub mod tz;
pub mod tz_data;
pub mod vec3;
#[cfg(target_arch = "wasm32")]
pub mod wasm;

pub use dial::{build_frame, clock_from_apparent, clock_time_curve, evaluate, exotic_hour_curve, exotic_hour_readings, hour_line_angle_formula, sunrise_hour_angle, DialConfig, DialType, Evaluation, ExoticHours};
pub use solar::{julian_day, solar_coordinates, solar_position, PolarState, SolarPosition};
pub use vec3::Vec3;
pub use tz::{abbrev_for_local, offset_for_local};
pub use svg::{generate_svg, generate_svg_with_options, SvgOptions};
pub use geomag::{magnetic_declination, magnetic_field};
pub use moon::{eclipse_circumstances, moon_position, next_eclipse, EclipseKind, MoonPosition};
