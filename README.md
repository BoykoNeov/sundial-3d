# Sundial 3D

A 3D sundial you can place at any geographic coordinates, orient (correctly or
deliberately badly), and compare shadows between two dates at the same clock
time. The astronomy and dial geometry live in a dependency-free **Rust core**
compiled to **WebAssembly**; the web view does no astronomy of its own — every
number and shadow on the page comes out of the Rust module.

Default scene: Sofia and Sydney side by side (opposite hemispheres), 21 June
vs 21 December at 12:00 local clock time, ghost shadow for the second date.

## Run it

Fastest — the single-file build (WebAssembly inlined, no server needed):

```sh
open dist/index.html        # or just double-click it
```

Dev version (separate files, needs HTTP because it fetches the .wasm; run
`./scripts/build-web.sh` once first, `web/pkg/` is build output):

```sh
cd web && python3 -m http.server 8000
# then http://localhost:8000
```

Rebuild everything from source (needs `rustup` + the wasm target once):

```sh
rustup target add wasm32-unknown-unknown
./scripts/build-web.sh      # cargo build -> web/pkg/*.wasm, bundles dist/index.html
```

Native core — tests and a CLI demo:

```sh
cargo test                                   # 45 reference-value tests
cargo run -- 2026-06-21 15:00 42.6977 23.3219 3     # date time lat lon utc-offset
cargo run -- 2026-12-21 12:00 -33.8688 151.2093 11  # Sydney: noon Sun is north
cargo run -- --svg 42.6977 23.3219 0 200 0 "Sofia" > sofia-plate.svg   # printable plate
node scripts/verify-wasm.mjs                 # checks the WASM ABI against known values
node scripts/verify-ui.mjs                   # headless UI smoke test (stub DOM/canvas)
node scripts/verify-browser.mjs              # dist/ in real Chrome (needs playwright or playwright-core)
```

## What you can do

- **Many places at once**: up to 6 dials on one bench, each with its own
  coordinates/timezone/shadow. Presets span both hemispheres, the equator,
  78°N and both poles; latitude/longitude/UTC-offset are free inputs.
- **Dial types**: horizontal (garden), vertical (wall, with wall declination
  −180°…+180°, so north-facing walls too; exactly
  east/west ones have a style parallel to the wall and get no hour lines), equatorial, analemmatic (human
  dial — stand on the date scale, your shadow reads the hour), and general
  inclining/reclining planes (any normal azimuth + tilt from horizontal).
- **Orientation**: whole-dial azimuth rotation, mounting tilt, magnetic-
  declination offset (a slider, or "set up with a compass", which follows the
  field model for the place and date), and a
  gnomon-angle override (a dial built for the wrong latitude). A red dashed
  line shows the true polar axis when the style is misaligned, and the readout
  quantifies the reading error in minutes.
- **Compare dates**: date A vs date B at the same local clock time, ghost
  shadow + second Sun marker, and a diff readout (shadow angle/length, Sun
  altitude, sunrise shift).
- **Local skyline**: draw the houses, trees and hills around a dial on a
  panorama of its sky (or enter them as directions and heights) and see when
  the Sun really reaches the face: periods of direct sun for both dates, a year
  chart of hours a day, and no shadow while the Sun is hidden. Works for walls
  too, which lose the Sun when it goes behind them. Kept in share links.
- **Animation**: scrub the clock, play a day, play a year (watch the analemma
  and the noon shadow breathe). Orbit/zoom camera, top view.
- **Overlays**: sun-path arc, analemma of the nodus shadow at the chosen clock
  time over a year, hour lines + numerals, compass rose with true/magnetic north.
- **WebGL shading + penumbra**: lambert-shaded meshes with a depth buffer; the
  plate's fragment shader casts the gnomon shadow by sampling 32 points across
  the Sun's disc (the visible crescent during an eclipse), so edges soften physically. A slider exaggerates the disc
  (1x is physical — nearly sharp at dial scale). 2D canvas renderer remains as
  a fallback toggle.
- **Historical timezones**: all 498 IANA zones, embedded tzdb transitions
  1899-2035 (deduplicated, varint-packed) — try London in July 1945 (BDST,
  UTC+2), Madrid in 1930 (WET, UTC+0), Kathmandu +05:45, Chatham +13:45.
  Manual offset still available.
- **Magnetic declination**: WMM2025 (2025-2030) and IGRF-14 (1900-2025),
  auto by place and date — London was -16.5° in 1900, Sofia is +5.7°E in
  2026. Or the manual slider.
- **Exotic hours**: Italian (from sunset) and Babylonian (from sunrise)
  hour curves on the plate and SVG; readout shows both readings.
- **Year charts**: equation of time, day length, sun on the dial, reading error, solar noon,
  declination — with date A/B markers.
- **Moon dial**: lunar position, phase/age, moonlight shadow, classic
  age x 48 min correction table plus the exact correction.
- **Eclipse mode**: Sun-Moon separation, obscuration, scene dimming,
  crescent Sun, fading shadow contrast, and a next-eclipse finder for the
  selected place.
- **Printable plate (SVG)**: download a true-size plate (60-600 mm) with hour
  and half-hour lines, numerals, solstice/equinox date curves, scale bar, and
  a gnomon cutting template with dimensions. Options: Roman numerals
  (traditional IIII), zodiac date curves, and clock-time figure-8s.
- **Clock-time reading**: mean-time figure-8 hour curves (equation of time +
  longitude correction baked in) on the 3D plate and the SVG, assuming
  standard or daylight time; readout shows what the dial reads in clock time.
- **Live + place + sharing**: Live mode follows the real Sun in the selected
  dial's timezone; geolocation and a clickable world picker place dials;
  shareable URL encodes the whole bench; PNG snapshot export.
- **Remembers your bench**: dials and settings are kept in this browser
  between visits. Opening a share link leaves your saved bench alone.
- **Offline**: open the live page once and it keeps working without a signal;
  install it from the browser menu ("Add to Home Screen" / "Install app") to
  have it as an app. It checks for a new version whenever it starts online, and
  offers a reload when there is one.
- **Readouts**: Sun altitude/azimuth, declination, equation of time, apparent
  solar time vs what the dial actually reads, sunrise/solar noon/sunset, day
  length, and *why* the dial disagrees with the clock (longitude correction +
  equation of time).
- **Edge cases**: night and Sun-behind-the-face say so instead of drawing a
  fake shadow; polar day/night; southern-hemisphere gnomon leaning south and
  mirrored hour lines; equator and poles don't blow up.

## Continuous integration

`.github/workflows/ci.yml` runs all the checks on every push and pull request,
and fails if `dist/index.html` is not what the source builds to: run
`./scripts/build-web.sh` and commit the result with any change to `web/` or the
core. `rust-toolchain.toml` pins the compiler so that builds are identical.

## Architecture

```
crates/sundial-core/
  src/solar.rs   Solar coordinates (Meeus low precision), hour angle,
                 altitude/azimuth, sunrise/sunset/noon, polar day/night
  src/dial.rs    Dial planes, gnomon construction, painted hour lines,
                 shadow projection, indicated-time inversion
  src/skyline.rs Local skyline, periods of direct sun on a dial face
  src/tz.rs      Timezones: embedded tzdb transitions (tz_data.rs,
                 generated by scripts/gen-tz.py) + repetition after 2034
  src/moon.rs    Lunar position (Meeus ch. 47), phase, eclipses
  src/geomag.rs  WMM2025 / IGRF-14 geomagnetic field
  src/svg.rs     Printable plate generation (true mm size)
  src/vec3.rs    ENU vectors (x east, y north, z up)
  src/wasm.rs    Raw extern "C" ABI: one evaluate() call fills a shared
                 f64 buffer
  src/layout.rs  Layout of that buffer, defined once; the page reads it from
                 the module at start-up
  src/main.rs    CLI demo
  tests/         Reference values: solstice declination, equation-of-time
                 extremes, Madrid/Sydney noon altitude, closed-form hour
                 lines, "a correct dial reads apparent solar time" across
                 dial types/dates/hemispheres, misalignment error, …
web/
  index.html, style.css           The page
  js/main.js                      Start-up; plain ES modules, no dependencies
  js/core.js                      Loads the wasm and wraps its raw ABI
  js/state.js, share.js           The bench; share links and saving
  js/scene.js, render.js          Camera and geometry shared by the renderers
  js/webgl.js, shaders.js         Renderer with penumbra shadow shader
  js/render2d.js                  2D canvas fallback
  js/controls.js, stage.js, …     Sidebar, mouse/touch, readout, chart, skyline, map, tour
  pkg/sundial_core.wasm           Built core (~370 KiB, mostly tzdb)
scripts/
  build-web.sh / bundle.py        wasm build + single-file bundle
  verify-wasm.mjs / verify-ui.mjs / verify-browser.mjs  Headless checks
dist/index.html                   Single-file build, wasm inlined as base64
sw.js, manifest.webmanifest, icons/  Offline copy and installation of dist/
```

No wasm-bindgen/wasm-pack: the core is a plain `cdylib` for
`wasm32-unknown-unknown`, and the JS instantiates it directly. That keeps the
toolchain to `cargo` alone and the ABI explicit.

## The maths in brief

- **Sun**: Meeus' low-precision algorithm (Astronomical Algorithms ch. 25,
  the family NOAA's calculator uses): mean longitude/anomaly, equation of
  centre, apparent ecliptic longitude, obliquity → declination δ and equation
  of time. Hour angle from true solar time
  `TST = UTC + EoT + 4·longitude` minutes. Sunrise/sunset at zenith 90.833°
  (refraction + solar disc); `cos H₀` outside [−1, 1] is polar day/night.
- **Dial**: a plane (axes u, v, normal n) plus a triangular gnomon whose
  sloping edge (the *style*) is parallel to Earth's axis — pointing at the
  elevated celestial pole, so it leans north in Sofia and south in Sydney,
  at angle |latitude| to a horizontal plate.
- **Hour lines**: the style's shadow direction depends only on hour angle,
  not declination, so lines are computed once per configuration. They agree
  with the closed forms — horizontal `tan θ = sin φ · tan H`, vertical
  `tan θ = cos φ · tan H`, equatorial `θ = H` — and the tests assert that.
  A declining wall rotates the plane but not the style, which is exactly why
  its hour lines come out asymmetric (and still read true).
- **Shadow**: project gnomon points along the Sun's rays onto the plane,
  `p' = p − (p·n / s·n)·s`. No shadow when the Sun is below the horizon or
  behind the face. In the WebGL view the plate shader instead samples 32
  points across the Sun's 0.53° disc per fragment and ray-tests each against
  the gnomon (triangle, rod or standing person) — the average visibility is the penumbra.
- **Indicated time**: the hour angle whose painted line lies along the actual
  shadow, in closed form. Correct dial ⇒ indicated = apparent solar time.
  Rotate the dial, tilt it, align it to magnetic north, or build the gnomon
  for the wrong latitude, and the difference is the error you'd live with.

## Accuracy

- Solar position: Meeus with nutation (main terms), aberration, true
  obliquity, equation of time from right ascension, Delta-T anchors.
  Validated against the NREL SPA worked example (Golden, Colorado,
  2003-10-17) to ~0.01 deg. Atmospheric refraction (Saemundsson) is applied to
  the apparent altitude and the shadow-casting direction — near the horizon
  a real dial genuinely reads a minute or two off, and so does this one.
- Magnetic declination: WMM2025 (2025-2030) + IGRF-14 (1900-2025,
  interpolated epochs). CLI: `cargo run -- --mag LAT LON [YEAR]`.
- Moon: Meeus ch. 47 periodic terms with nutation and topocentric parallax;
  within 0.005 deg of PyEphem. Local eclipse magnitudes agree with PyEphem to
  about 0.01 (42 eclipses, 2024-2045). The lunar limb is taken as smooth. The
  eclipse finder looks 10 years ahead for one with the Sun up.
- Timezones: embedded IANA tz database transitions for all 498 zones,
  1899-2035 (wartime double summer time, LMT eras, one-off changes;
  regenerate with `scripts/gen-tz.py`); later years repeat each zone's
  2026-2034 daylight-saving pattern, which cannot follow Ramadan-based rules.
- Sunrise/sunset: fixed zenith 90.833 deg, level horizon at sea level.
- Direct sun on the dial: the skyline has steps of 2 deg in azimuth and 1 deg
  in height, and the Sun counts from when the centre of its disc is clear, so
  open country gives a few minutes less than the day length. Trees are solid.
  The eclipse finder ignores the skyline.
- Indicated time is reported within the painted hours (04:00-20:00
  apparent); outside that it is shown as unreadable rather than guessed.

Live: https://boykoneov.github.io/sundial-3d/
