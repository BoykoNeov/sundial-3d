// Loads the built .wasm in Node and checks the ABI against known values.
// Run after scripts/build-web.sh:  node scripts/verify-wasm.mjs
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bytes = await readFile(join(root, 'web/pkg/sundial_core.wasm'));
const { instance } = await WebAssembly.instantiate(bytes, {});
const ex = instance.exports;
const { fields: F, hourLine } = JSON.parse(new TextDecoder().decode(((n) =>
  new Uint8Array(ex.memory.buffer, ex.sundial_svg_ptr(), n))(ex.sundial_layout())));
const buf = () => new Float64Array(ex.memory.buffer, ex.sundial_buffer_ptr(), ex.sundial_buffer_len());

function jd(y, mo, d, hourUtc) {
  return Date.UTC(y, mo - 1, d) / 86400000 + 2440587.5 + hourUtc / 24;
}
function evaluate(jdUtc, tz, lat, lon, type = 0, az = 0, wall = 0, tilt = 0, mag = 0, override = NaN) {
  ex.sundial_evaluate(jdUtc, tz, lat, lon, type, az, wall, tilt, mag, override, 1.0, 180, 45);
  return [...buf()];
}
let failures = 0;
function check(name, got, want, tol) {
  const ok = Math.abs(got - want) <= tol;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: got ${got.toFixed(4)}, want ${want} ±${tol}`);
  if (!ok) failures++;
}

// Sofia, 21 June 2026, 15:00 EEST (UTC+3) — matches the native CLI output.
let b = evaluate(jd(2026, 6, 21, 12), 3, 42.6977, 23.3219);
check('declination', b[F.decl], 23.44, 0.05);
check('altitude', b[F.alt], 63.0, 0.2);
check('apparent solar time h', b[F.apparent], 13.52, 0.02);
check('shadow valid', b[F.shadowValid], 1, 0);
check('indicated = apparent', b[F.indicated], b[F.apparent], 0.02);
check('hour lines count', b[F.hourCount], 17, 0);
// 15h hour line (index 11): atan(sin(42.7°)·tan45°) ≈ 34.1°
check('15h line angle', b[F.hours + 11 * hourLine.length + hourLine.indexOf('angle')], 34.1, 0.2);

// Sydney December: noon Sun to the north, gnomon leans south.
b = evaluate(jd(2026, 12, 21, 1), 11, -33.8688, 151.2093);
check('Sydney indicated = apparent', b[F.indicated], b[F.apparent], 0.02);
console.log(`     Sydney gnomon tip ENU = (${b[F.tip].toFixed(2)}, ${b[F.tip + 1].toFixed(2)}, ${b[F.tip + 2].toFixed(2)}) — y<0 means leaning south`);
if (!(b[F.tip + 1] < 0)) { console.log('FAIL Sydney gnomon should lean south'); failures++; }

// Night: no shadow.
b = evaluate(jd(2026, 6, 21, 0), 3, 42.6977, 23.3219);
check('night shadow invalid', b[F.shadowValid], 0, 0);

// Misalignment shows up as reading error.
b = evaluate(jd(2026, 6, 21, 12), 3, 42.6977, 23.3219, 0, 15);
console.log(`     15° azimuth error -> indicated ${b[F.indicated].toFixed(2)}h vs apparent ${b[F.apparent].toFixed(2)}h`);
if (Math.abs(b[F.indicated] - b[F.apparent]) * 60 < 10) { console.log('FAIL misalignment should cost >10 min'); failures++; }

// A skyline hides the winter noon Sun and splits the day in two.
{
  const heights = () => new Float64Array(ex.memory.buffer, ex.sundial_skyline_ptr(), ex.sundial_skyline_len());
  const noon = jd(2026, 12, 21, 10);
  const sunlit = () => ex.sundial_sunlit(noon, 2, 42.6977, 23.3219, 0, 0, 1);
  check('open country: one period of sun', sunlit(), 1, 0);
  const open = buf()[F.sunlitTotal];
  heights().fill(40, 80, 100); // azimuth 160-200
  check('behind a house: two periods', sunlit(), 2, 0);
  const [t0, t1, t2, t3] = buf().slice(F.sunlit, F.sunlit + 4);
  check('total is the sum of the periods', buf()[F.sunlitTotal], t1 - t0 + t3 - t2, 1e-9);
  check('house takes the middle out', open - buf()[F.sunlitTotal], t2 - t1, 1e-6);
  b = evaluate(noon, 2, 42.6977, 23.3219);
  check('no shadow behind the house', b[F.shadowValid] * 2 + b[F.blocked], 1, 0);
  heights().fill(0);
  b = evaluate(noon, 2, 42.6977, 23.3219);
  check('shadow back without it', b[F.shadowValid] * 2 + b[F.blocked], 2, 0);
}

// DST-aware timezones through the ABI: Madrid CEST vs CET, Sydney AEDT vs AEST.
check('Madrid June offset (CEST)', ex.sundial_tz_offset(1, 2026, 6, 21, 720), 2, 0);
check('Madrid Dec offset (CET)', ex.sundial_tz_offset(1, 2026, 12, 21, 720), 1, 0);
check('Sydney Jan offset (AEDT)', ex.sundial_tz_offset(8, 2026, 1, 21, 720), 11, 0);
check('Sydney June offset (AEST)', ex.sundial_tz_offset(8, 2026, 6, 21, 720), 10, 0);
check('Madrid June is DST', ex.sundial_tz_is_dst(1, 2026, 6, 21, 720), 1, 0);

check('Madrid DST offset', ex.sundial_tz_dst_offset(1), 2, 0);

// Eclipse of 2 Aug 2027 is total at Tarifa (max near 08:47 UTC).
ex.sundial_moon(jd(2027, 8, 2, 8 + 47 / 60), 36.0143, -5.6044);
b = [...buf()];
check('Sun radius (deg)', b[F.sunRadius], 0.263, 0.002);
if (!(b[F.moonRadius] > b[F.sunRadius])) { console.log('FAIL Moon should outsize the Sun'); failures++; }

// Printable SVG plate through the ABI.
{
  const len = ex.sundial_svg(42.6977, 23.3219, 0, 0, 200, 1, 1, 2, 180, 45, 1);
  const svg = new TextDecoder().decode(
    new Uint8Array(ex.memory.buffer, ex.sundial_svg_ptr(), len));
  check('SVG plate generated', svg.startsWith('<svg') && svg.includes('Gnomon template') ? 1 : 0, 1, 0);
  check('SVG has zodiac curves', svg.includes('Capricorn') ? 1 : 0, 1, 0);
  console.log(`     SVG plate: ${len} bytes`);
}

console.log(failures ? `\n${failures} failure(s)` : '\nAll WASM checks passed');
process.exit(failures ? 1 : 0);
