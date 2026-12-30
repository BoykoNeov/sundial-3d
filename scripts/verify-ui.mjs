// Headless UI smoke test: stubs the DOM/canvas, runs the script of
// dist/index.html with the real .wasm, and asserts the scene draws and the readout fills in.
//   node scripts/verify-ui.mjs
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wasmB64 = (await readFile(join(root, 'web/pkg/sundial_core.wasm'))).toString('base64');
const appJs = (await readFile(join(root, 'dist/index.html'), 'utf8'))
  .split('<script>').at(-1).split('</script>')[0];

const drawCalls = { fill: 0, stroke: 0, fillText: 0, arc: 0, texts: [] };
const ctxStub = new Proxy({}, {
  get(_, prop) {
    if (prop === 'createLinearGradient') return () => ({ addColorStop() {} });
    if (prop in drawCalls) return (...args) => {
      drawCalls[prop]++;
      if (prop === 'fillText') drawCalls.texts.push(String(args[0]));
    };
    return () => {};
  },
  set() { return true; },
});

const glCalls = { drawArrays: 0, compileShader: 0, triangles: 0 };
const glStub = new Proxy({}, {
  get(_, prop) {
    if (typeof prop === 'string' && prop === prop.toUpperCase()) return 1; // GL constants
    if (prop === 'getShaderParameter' || prop === 'getProgramParameter') return () => true;
    if (prop === 'getAttribLocation') return () => 0;
    if (prop === 'getUniformLocation') return () => ({});
    if (prop === 'drawArrays') return (mode, first, count) => {
      glCalls.drawArrays++; glCalls.triangles += count;
    };
    if (prop === 'compileShader') return () => { glCalls.compileShader++; };
    return () => ({});
  },
  set() { return true; },
});

class FakeEl {
  constructor(id = '') {
    this.id = id; this.children = []; this.style = {}; this.handlers = {};
    this.value = ''; this.checked = false; this.disabled = false;
    this.textContent = ''; this.innerHTML = ''; this.className = '';
    this.clientWidth = 1100; this.clientHeight = 690; this.width = 640; this.height = 320;
    this.classList = { toggle() {}, add() {}, remove() {} };
  }
  addEventListener(ev, fn) { this.handlers[ev] = fn; }
  appendChild(c) { this.children.push(c); }
  getContext(kind) { return this.id === 'glscene' ? glStub : ctxStub; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 640, height: 320 }; }
  drawImage() {}
  toBlob(cb) { cb({}); }
  querySelector() { return documentStub.getElementById('stage'); }
  closest() { return null; }
  setPointerCapture() {}
}
const elements = new Map();
const documentStub = {
  querySelector(sel) {
    return sel.startsWith('#') ? this.getElementById(sel.slice(1))
                               : this.getElementById('stage');
  },
  querySelectorAll() { return []; },
  getElementById(id) {
    if (!elements.has(id)) elements.set(id, new FakeEl(id));
    return elements.get(id);
  },
  createElement() { return new FakeEl(); },
};
// Mirror the defaults baked into index.html.
const defaults = {
  'date-a': ['2026-06-21'], 'date-b': ['2026-12-21'], clock: ['720'],
};
for (const [id, [v]] of Object.entries(defaults)) documentStub.getElementById(id).value = v;
documentStub.getElementById('compare').checked = true;
for (const id of ['show-sunpath', 'show-analemma', 'show-numerals', 'show-compass', 'show-labels', 'show-webgl'])
  documentStub.getElementById(id).checked = true;

const sandbox = {
  console, setInterval, clearInterval, setTimeout, clearTimeout, atob, btoa, escape, unescape,
  document: documentStub,
  navigator: {},
  location: { hash: '', href: 'http://localhost/' },
  history: { replaceState() {} },
  URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
  Blob: class {},
  TextDecoder,
  window: { __WASM_BASE64: wasmB64, devicePixelRatio: 1, addEventListener() {} },
  WebAssembly, Date, Math, JSON, Number, String, Array, Object, Promise, Error,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(appJs, sandbox);
await new Promise(r => setTimeout(r, 300));

let failures = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${extra}`);
  if (!ok) failures++;
};
check('WebGL shaders compiled', glCalls.compileShader >= 4, `(${glCalls.compileShader})`);
check('WebGL scene drawn', glCalls.drawArrays >= 4 && glCalls.triangles > 500,
  `(${glCalls.drawArrays} draws, ${glCalls.triangles} verts)`);
check('wasm status', elements.get('wasm-status').textContent.includes('Rust core running'),
  `(${elements.get('wasm-status').textContent})`);
check('overlay text drawn', drawCalls.fillText > 20, `(${drawCalls.fillText} texts)`);
// (lines/polygons are WebGL now, asserted above)
check('labels drawn', drawCalls.texts.some(t => t.includes('Sofia')) &&
  drawCalls.texts.some(t => t.includes('Sydney')), `(${drawCalls.texts.slice(0, 6).join(' | ')})`);
const readout = elements.get('readout').innerHTML;
check('readout has apparent solar time', readout.includes('Apparent solar time'));
check('readout compares dates', readout.includes('2026-06-21') && readout.includes('2026-12-21'));
check('readout explains clock gap', readout.includes('longitude correction'));
check('DST-aware readout (Sofia EEST in June, EET in Dec)',
  readout.includes('EEST') && readout.includes('EET'), '');
check('dial chips built', elements.get('dial-list').children.length === 2);

// Simulate scrubbing the clock to 18:00 and switching the selected dial type.
const clock = elements.get('clock');
clock.value = '1080';
clock.handlers.input({ target: clock });
check('clock scrub re-renders', elements.get('readout').innerHTML.includes('18:00'));

// Share-state roundtrip + live mode through the test hook.
const hook = sandbox.window.__sundial;
check('test hook exposed', !!hook);
if (hook) {
  const code = hook.encodeState();
  const before = JSON.stringify(hook.state.dials);
  hook.state.dials[0].lat = 0;
  check('share decode restores dials', hook.decodeState(code) &&
    JSON.stringify(hook.state.dials) === before);
  hook.setLive(true);
  const today = new Date().toISOString().slice(0, 10);
  check('live mode sets a current date', Math.abs(
    new Date(hook.state.dateA) - new Date(today)) <= 86400000, `(${hook.state.dateA})`);
  hook.setLive(false);
}

// Guided tour: walk every step, then finish and check the scene restores.
{
  const hook = sandbox.window.__sundial;
  const dialCount = () => hook.state.dials.length;
  const before = dialCount();
  hook.tourStart();
  check('tour card shows', documentStub.getElementById('tour-card').hidden === false);
  for (let i = 0; i < hook.TOUR_STEPS.length; i++) {
    check(`tour step ${i + 1}`,
          (documentStub.getElementById('tour-title').textContent || '').includes(`${i + 1} /`));
    documentStub.getElementById('tour-next').onclick();
  }
  check('tour card hides after finish', documentStub.getElementById('tour-card').hidden === true);
  check('tour restores the original scene', dialCount() === before);
}

// Eclipse 2027 preset: Madrid vs Tarifa at maximum.
{
  documentStub.getElementById('eclipse-2027').onclick();
  const hook = sandbox.window.__sundial;
  check('eclipse 2027 preset places', hook.state.dials.map(d => d.name).join() === 'Madrid,Tarifa');
  check('eclipse 2027 preset date', hook.state.dateA === '2027-08-02' && hook.state.clockMin === 648);
  check('eclipse 2027 readout obscuration',
        documentStub.getElementById('readout').innerHTML.includes('Eclipse obscuration'));
}
// Every element the script looks up must exist in the page.
{
  const { readFileSync, readdirSync } = await import('node:fs');
  const read = f => readFileSync(new URL(`../web/${f}`, import.meta.url), 'utf8');
  const scripts = readdirSync(new URL('../web/js', import.meta.url)).map(f => read(`js/${f}`)).join('\n');
  const ids = new Set([...read('index.html').matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
  const used = [...scripts.matchAll(/(?:\$|getElementById)\('([\w-]+)'\)/g)].map(m => m[1]);
  check(`page has every id the script uses: ${used.filter(i => !ids.has(i)).join() || 'ok'}`,
        used.every(i => ids.has(i)));
  // Every shared-buffer field the script reads must exist in the core's layout.
  const { instance: { exports: core } } = await WebAssembly.instantiate(Buffer.from(wasmB64, 'base64'));
  const length = core.sundial_layout(); // first: the call may grow, and so replace, the memory
  const { fields, hourLine } = JSON.parse(
    Buffer.from(core.memory.buffer, core.sundial_svg_ptr(), length).toString());
  const reads = o => [...scripts.matchAll(new RegExp(`\\b${o}\\.(\\w+)`, 'g'))].map(m => m[1]);
  const missing = [...reads('F').filter(n => !(n in fields)), ...reads('H').filter(n => !hourLine.includes(n))];
  check(`core has every field the script reads: ${missing.join() || 'ok'}`, reads('F').length > 40 && !missing.length);
}
// Skyline: an obstacle shades the dial, travels in share links, and clears.
{
  const hook = sandbox.window.__sundial, el = id => documentStub.getElementById(id);
  hook.decodeState(hook.encodeState());
  const d = Object.assign(hook.state.dials[0], { lat: 42.6977, lon: 23.3219, zone: 2, type: 0 });
  hook.state.selectedId = d.id; hook.state.dateA = '2026-12-21'; hook.state.clockMin = 720;
  const add = (from, to, height) => {
    Object.assign(el('sky-from'), { value: from }); Object.assign(el('sky-to'), { value: to });
    Object.assign(el('sky-height'), { value: height });
    el('sky-add').onclick();
  };
  add('350', '10', '90'); add('160', '200', '40');
  const marks = [...d.skyline].map((c, i) => c !== '#' ? i : -1).filter(i => i >= 0);
  check('obstacle bins, also across north', marks.length === 30 && marks[0] === 0 && marks.at(-1) === 179 && d.skyline[90] === 'K');
  check('shaded dial says so', el('readout').innerHTML.includes('Sun behind the skyline') && el('readout').innerHTML.includes('in 2 periods'));
  add('0', '400', '10');
  check('bad obstacle is refused', !!el('sky-status').textContent && d.skyline[45] === '#');
  hook.state.chartMetric = 'sunlit';
  hook.render();
  check('sun-on-the-dial chart', drawCalls.texts.some(t => t.includes('average')));
  const kept = d.skyline, code = hook.encodeState();
  hook.decodeState(code);
  check('skyline survives a share link', hook.state.dials[0].skyline === kept && hook.state.chartMetric === 'sunlit');
  hook.state.dials[0].skyline = '<script>';
  hook.decodeState(hook.encodeState());
  check('damaged skyline is dropped', hook.state.dials[0].skyline === '');
}
// Names from a share link are data, never markup.
{
  const hook = sandbox.window.__sundial;
  hook.state.dials[0].name = '<img src=x onerror=alert(1)>';
  hook.state.selectedId = hook.state.dials[0].id;
  hook.render();
  check('dial names are escaped', !documentStub.getElementById('readout').innerHTML.includes('<img'));
}
console.log(failures ? `\n${failures} failure(s)` : '\nUI smoke test passed');
process.exit(failures ? 1 : 0);
