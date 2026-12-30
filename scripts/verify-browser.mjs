// Checks of dist/index.html, and that web/ loads, in a real browser: things the stub DOM of
// verify-ui.mjs cannot see. Needs playwright or playwright-core.
//   node scripts/verify-browser.mjs        (BROWSER_CHANNEL=chrome: installed Chrome)
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright-core'); } catch { playwright = require('playwright'); }

const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', wasm: 'application/wasm' };
let down = false, release = body => body; // the offline checks switch these
const server = createServer(async (req, res) => {
  if (down) { req.socket.destroy(); return; }
  const { pathname } = new URL(req.url, 'http://x'); // normalised: cannot leave the root
  try {
    let body = await readFile(new URL('..' + pathname, import.meta.url));
    if (pathname === '/dist/index.html') body = release(body.toString());
    res.setHeader('content-type', types[pathname.split('.').pop()] ?? 'text/plain').end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`, url = `${origin}/dist/index.html`;

let failures = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${extra}`);
  if (!ok) failures++;
};
const browser = await playwright.chromium.launch({
  channel: process.env.BROWSER_CHANNEL || undefined, args: ['--enable-unsafe-swiftshader'],
});
const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
const errors = [];
const open = async (hash = '') => {
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());
  await page.goto(url + hash);
  await ready(page);
  return page;
};
const ready = page => page.waitForFunction(() => document.querySelector('#readout h2'));
const names = page => page.evaluate(() => __sundial.state.dials.map(d => d.name).join());
const rename = (page, name) => page.fill('#f-name', name);
const settle = page => page.waitForTimeout(700); // longer than the save delay
const reload = async page => { await page.reload(); await ready(page); };

try {
  // --- WebGL: shaders really compile, and a lost context comes back.
  let page = await open();
  const glPixels = () => page.evaluate(() => {
    __sundial.render();
    const gl = document.getElementById('glscene').getContext('webgl');
    if (!gl || gl.isContextLost()) return 0;
    const { drawingBufferWidth: w, drawingBufferHeight: h } = gl, px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const colors = new Set();
    for (let i = 0; i < px.length; i += 4) colors.add(px[i] << 16 | px[i + 1] << 8 | px[i + 2]);
    return colors.size;
  });
  const glShown = () => page.evaluate(() => getComputedStyle(document.getElementById('glscene')).display !== 'none');
  const before = await glPixels();
  check('WebGL scene drawn', before > 50 && await glShown(), `(${before} colours)`);
  await page.evaluate(() => {
    window.lose = document.getElementById('glscene').getContext('webgl').getExtension('WEBGL_lose_context');
    lose.loseContext();
  });
  await page.waitForTimeout(300);
  check('context loss: 2D renderer takes over', !await glShown() && await page.evaluate(() => {
    const c = document.getElementById('scene');
    return c.getContext('2d').getImageData(c.width >> 1, c.height - 5, 1, 1).data[3] === 255;
  }));
  await page.evaluate(() => lose.restoreContext());
  await page.waitForTimeout(300);
  const after = await glPixels();
  check('context restored: WebGL scene is back', after === before && await glShown(), `(${after} colours)`);

  // --- The development version, as separate modules, does the same.
  const dev = await context.newPage();
  dev.on('pageerror', e => errors.push('web/: ' + e.message));
  await dev.goto(`${origin}/web/index.html`);
  await ready(dev);
  check('web/ modules draw the same readout', await dev.innerHTML('#readout') === await page.innerHTML('#readout'));
  await dev.close();

  // --- Drawing a skyline: up to 45 deg from the east edge to the south.
  await page.click('#sky-panel summary');
  await page.locator('#skyline').scrollIntoViewIfNeeded();
  const box = await page.locator('#skyline').boundingBox();
  const spot = (az, alt) => [box.x + 34 + az / 360 * (box.width - 42), box.y + 8 + (90 - alt) / 90 * (box.height - 30)];
  await page.mouse.move(...spot(91, 45)); await page.mouse.down();
  await page.mouse.move(...spot(181, 45), { steps: 4 }); await page.mouse.up();
  await page.mouse.move(...spot(300, 80)); // button up: draws nothing
  const drawn = await page.evaluate(() => [...__sundial.state.dials[0].skyline].map(c => c.charCodeAt(0) - 35));
  check('skyline can be drawn', drawn.every((h, i) => Math.abs(h - (i >= 45 && i <= 90 ? 45 : 0)) <= 1), `(${drawn[45]}, ${drawn[90]})`);
  await page.click('#sky-clear');
  check('skyline can be cleared', await page.evaluate(() => __sundial.state.dials[0].skyline === ''));

  // --- The bench survives a reload.
  await rename(page, 'Mine');
  await reload(page); // at once: saved on the way out
  check('bench survives a reload', await names(page) === 'Mine,Sydney', `(${await names(page)})`);
  check('controls show the restored bench', await page.inputValue('#f-name') === 'Mine');

  // --- A share link is shown as it is, and leaves the saved bench alone.
  const link = '#s=' + await page.evaluate(() => {
    const own = __sundial.encodeState();
    __sundial.state.dials[0].name = 'Theirs';
    const code = __sundial.encodeState();
    __sundial.decodeState(own);
    return code;
  });
  const visitor = await open(link);
  check('share link wins over the saved bench', await names(visitor) === 'Theirs,Sydney');
  await rename(visitor, 'Edited');
  await settle(visitor);
  await visitor.close();
  await reload(page);
  check('share link leaves the saved bench alone', await names(page) === 'Mine,Sydney');

  // --- After "Copy share link" the address bar holds an old copy of the bench.
  await page.click('#share');
  await page.waitForFunction(() => location.hash.startsWith('#s='));
  const shared = await page.evaluate(() => location.hash);
  await rename(page, 'Later');
  await reload(page);
  check('edits after sharing survive a reload', await names(page) === 'Later,Sydney');
  const again = await open(shared);
  check('the shared link still opens what was shared', await names(again) === 'Mine,Sydney');
  await again.close();

  // --- Pasting a link into the open page saves the bench it replaces.
  await rename(page, 'Before paste');
  await page.evaluate(h => { location.hash = h; }, link);
  await page.waitForFunction(() => __sundial.state.dials[0].name === 'Theirs');
  await settle(page);
  await page.close();
  page = await open();
  check('pasted link leaves the saved bench alone', await names(page) === 'Before paste,Sydney');

  // --- The tour's scenes are never saved.
  await page.click('#tour');
  for (let i = 0; i < 3; i++) await page.click('#tour-next');
  await settle(page);
  await reload(page);
  check('leaving mid-tour keeps the bench', await names(page) === 'Before paste,Sydney');

  // --- Reset, and damaged or blocked storage.
  await page.click('#reset-bench');
  check('reset gives the starting scene', await names(page) === 'Sofia,Sydney');
  await settle(page);
  await reload(page);
  check('reset is remembered', await names(page) === 'Sofia,Sydney');
  await page.close();
  await context.addInitScript(() => localStorage.setItem('sundial3d.bench', '%%% not a bench'));
  page = await open();
  check('damaged storage falls back to the defaults', await names(page) === 'Sofia,Sydney');
  await page.close();
  await context.addInitScript(() => Object.defineProperty(window, 'localStorage',
    { get() { throw new DOMException('blocked', 'SecurityError'); } }));
  page = await open();
  await settle(page);
  check('blocked storage is harmless', await names(page) === 'Sofia,Sydney');
  await page.close();

  // --- Offline: a fresh visitor, then no server, then a new release.
  const phone = await browser.newContext({ viewport: { width: 390, height: 800 } });
  page = await phone.newPage();
  page.on('pageerror', e => errors.push('offline: ' + e.message));
  await page.goto(url);
  await page.waitForFunction(() => document.getElementById('offline-status').textContent.startsWith('Ready'));
  await rename(page, 'Garden');
  await page.close();
  const manifest = await (await fetch(`${origin}/manifest.webmanifest`)).json();
  const icons = await Promise.all(manifest.icons.map(i => fetch(`${origin}/${i.src}`)));
  check('manifest and its icons exist', manifest.start_url === 'dist/index.html' && icons.every(r => r.ok));
  down = true;
  page = await phone.newPage();
  page.on('pageerror', e => errors.push('offline: ' + e.message));
  await page.goto(url);
  await ready(page);
  check('opens offline, with the bench', await names(page) === 'Garden,Sydney');
  await page.goto('about:blank');
  await page.goto(`${origin}/${link}`); // the site's entry page, with a share link
  await page.waitForURL('**/dist/index.html#s=*');
  await ready(page);
  check('share link through the entry page opens offline', await names(page) === 'Theirs,Sydney');
  check('no update offered while offline', await page.locator('#update').isHidden());
  await page.goto('about:blank');
  down = false;
  release = () => '<title>Hotel Wi-Fi login</title>';
  await page.goto(url);
  await ready(page);
  await settle(page);
  check('a login page is not taken for a release', await page.locator('#update').isHidden());
  release = body => body.replace('<h1>Sundial 3D</h1>', '<h1>Sundial 4D</h1>');
  await page.goto('about:blank');
  await page.goto(url);
  await page.locator('#update').waitFor(); // still the old page, now offering the new one
  const old = await page.textContent('h1');
  await page.click('#update');
  await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Sundial 4D');
  await ready(page);
  check('a release is offered, then opens on reload', old === 'Sundial 3D' && await names(page) === 'Garden,Sydney');
  check('no script errors', !errors.length, errors.join(' | '));
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `\n${failures} failure(s)` : '\nBrowser checks passed');
process.exit(failures ? 1 : 0);
