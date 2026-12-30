/* World map: shows day and night, places the selected dial. */
import { $, clamp, fmtLatLon, fmtOffset, wrap } from './util.js';
import { PRESETS, selected, state } from './state.js';
import { wasm, zoneName } from './core.js';
import { render, requestRender } from './render.js';
import { renderDialList, syncControls } from './controls.js';

// Schematic world map (equirectangular) for picking coordinates.
const CONTINENTS = [
  // North America
  [[-168,66],[-140,70],[-125,72],[-110,68],[-95,69],[-85,66],[-80,62],[-78,58],[-65,50],[-60,46],[-70,42],[-74,39],[-76,35],[-80,32],[-81,26],[-84,30],[-89,30],[-94,29],[-97,26],[-97,22],[-94,18],[-90,21],[-87,21],[-88,16],[-83,9],[-79,9],[-83,15],[-90,14],[-95,16],[-102,20],[-105,23],[-110,24],[-114,30],[-117,33],[-122,37],[-124,46],[-130,54],[-150,60],[-165,60]],
  // South America
  [[-79,9],[-72,12],[-64,10],[-52,5],[-44,-3],[-35,-8],[-39,-15],[-40,-22],[-48,-27],[-52,-33],[-58,-39],[-62,-41],[-65,-45],[-67,-50],[-69,-54],[-71,-54],[-74,-50],[-73,-44],[-72,-37],[-71,-30],[-70,-20],[-70,-18],[-75,-15],[-79,-8],[-80,-4],[-80,1],[-77,4]],
  // Africa
  [[-6,35],[10,37],[20,32],[30,31],[34,28],[38,22],[40,15],[43,12],[48,11],[51,12],[48,5],[42,-2],[40,-10],[39,-18],[36,-22],[33,-26],[28,-33],[20,-35],[17,-32],[15,-27],[13,-18],[12,-10],[9,-1],[9,4],[4,6],[-3,5],[-8,5],[-13,8],[-17,15],[-16,21],[-15,27],[-10,31]],
  // Eurasia
  [[-9,43],[-2,44],[0,46],[-5,48],[0,49],[5,53],[8,55],[8,57],[18,56],[21,60],[25,60],[30,60],[28,66],[32,70],[45,68],[60,69],[75,72],[90,75],[105,77],[120,73],[140,72],[160,70],[178,66],[170,60],[158,52],[142,50],[140,40],[129,33],[122,31],[120,25],[108,15],[105,8],[100,6],[98,10],[94,17],[91,22],[86,20],[80,15],[77,8],[72,20],[66,25],[57,27],[52,26],[48,30],[44,29],[42,15],[43,12],[38,20],[35,28],[36,36],[30,36],[27,37],[23,36],[19,40],[12,44],[7,44],[3,43],[-2,37],[-6,36],[-9,37]],
  // Australia
  [[114,-22],[113,-26],[115,-34],[118,-35],[124,-33],[130,-32],[135,-35],[138,-36],[140,-38],[145,-38],[150,-37],[153,-30],[153,-25],[151,-20],[146,-19],[143,-15],[142,-11],[142,-14],[141,-17],[136,-15],[136,-12],[132,-11],[126,-14],[122,-17],[118,-20]],
  // Greenland
  [[-45,60],[-42,65],[-50,70],[-55,72],[-58,76],[-50,80],[-35,82],[-22,76],[-20,70],[-32,68],[-40,63]],
];
let lastMapKey = '';
export function drawMap(sunEval) {
  const map = $('map');
  if (!map || !map.getContext) return;
  const d = selected();
  const key = [d.lat, d.lon, d.id, state.dateA, Math.floor(state.clockMin / 4), sunEval.tz.offset].join('|');
  if (key === lastMapKey) return;
  lastMapKey = key;
  const g = map.getContext('2d');
  const W = map.width, H = map.height;
  const X = lon => (lon + 180) / 360 * W;
  const Y = lat => (90 - lat) / 180 * H;
  g.fillStyle = '#16283d'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#3d5a3a';
  for (const poly of CONTINENTS) {
    g.beginPath();
    poly.forEach(([lon, lat], i) => i ? g.lineTo(X(lon), Y(lat)) : g.moveTo(X(lon), Y(lat)));
    g.closePath(); g.fill();
  }
  // Night side at date A: the Sun stands overhead at (decl, subLon).
  const subLon = wrap(d.lon - sunEval.hourAngle, 360);
  const decl = Math.abs(sunEval.decl) < 0.05 ? 0.05 : sunEval.decl;
  const nightPole = decl > 0 ? H : 0;
  g.fillStyle = 'rgba(4,8,20,.52)';
  g.beginPath(); g.moveTo(0, nightPole);
  for (let lon = -180; lon <= 180; lon += 2) {
    const lat = Math.atan(-Math.cos((lon - subLon) * Math.PI / 180) / Math.tan(decl * Math.PI / 180));
    g.lineTo(X(lon), Y(lat * 180 / Math.PI));
  }
  g.lineTo(W, nightPole); g.closePath(); g.fill();
  g.fillStyle = 'rgba(255,214,110,.3)';
  g.beginPath(); g.arc(X(subLon), Y(decl), 11, 0, 2 * Math.PI); g.fill();
  g.fillStyle = '#ffd66e';
  g.beginPath(); g.arc(X(subLon), Y(decl), 5.5, 0, 2 * Math.PI); g.fill();
  g.strokeStyle = 'rgba(255,255,255,.14)'; g.lineWidth = 1;
  for (let lon = -150; lon <= 150; lon += 30) {
    g.beginPath(); g.moveTo(X(lon), 0); g.lineTo(X(lon), H); g.stroke();
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    g.beginPath(); g.moveTo(0, Y(lat)); g.lineTo(W, Y(lat)); g.stroke();
  }
  g.strokeStyle = 'rgba(232,163,61,.5)';
  g.beginPath(); g.moveTo(0, Y(0)); g.lineTo(W, Y(0)); g.stroke(); // equator
  for (const p of PRESETS) {
    g.fillStyle = 'rgba(255,255,255,.55)';
    g.beginPath(); g.arc(X(p.lon), Y(p.lat), 2.5, 0, 2 * Math.PI); g.fill();
  }
  // Selected dial marker
  const mx = X(d.lon), my = Y(d.lat);
  g.strokeStyle = '#e8a33d'; g.lineWidth = 2;
  g.beginPath(); g.arc(mx, my, 7, 0, 2 * Math.PI); g.stroke();
  g.beginPath();
  g.moveTo(mx - 11, my); g.lineTo(mx + 11, my);
  g.moveTo(mx, my - 11); g.lineTo(mx, my + 11);
  g.stroke();
}

/** Placing the selected dial: map and geolocation. */
export function bindMap() {
  $('geolocate').onclick = () => {
    const status = $('place-status');
    if (!navigator.geolocation) { status.textContent = 'geolocation not available'; return; }
    status.textContent = 'locating…';
    navigator.geolocation.getCurrentPosition(pos => {
      const d = selected();
      d.lat = Math.round(pos.coords.latitude * 10000) / 10000;
      d.lon = Math.round(pos.coords.longitude * 10000) / 10000;
      d.name = 'My location';
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const id = Array.from({ length: wasm.sundial_zone_count() }, (_, i) => i).find(i => zoneName(i) === zone);
      if (id !== undefined) d.zone = id;
      else { d.zone = -1; d.tz = -new Date().getTimezoneOffset() / 60; }
      status.textContent = `${fmtLatLon(d)} (±${Math.round(pos.coords.accuracy)} m)`;
      lastMapKey = '';
      syncControls(); renderDialList(); render();
    }, err => { status.textContent = 'location denied/unavailable'; },
    { timeout: 10000 });
  };
  // World picker: click/drag to place the selected dial.
  const map = $('map');
  let mapDrag = false;
  const mapPlace = e => {
    const rect = map.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    const d = selected();
    d.lon = Math.round((x * 360 - 180) * 100) / 100;
    d.lat = Math.round(clamp(90 - y * 180, -85, 85) * 100) / 100;
    // The old place's timezone and name no longer apply. Zone borders are not
    // in the core, so fall back to nautical time until a zone is picked.
    if (PRESETS.some(p => p.name === d.name)) d.name = 'Custom place';
    d.zone = -1; d.tz = Math.round(d.lon / 15);
    $('place-status').textContent = `${fmtLatLon(d)}: using nautical time ${fmtOffset(d.tz)} — pick a timezone for civil time and DST.`;
    syncControls(); renderDialList(); requestRender();
  };
  map.addEventListener('pointerdown', e => { mapDrag = true; map.setPointerCapture(e.pointerId); mapPlace(e); });
  map.addEventListener('pointermove', e => { if (mapDrag) mapPlace(e); });
  for (const ev of ['pointerup', 'pointercancel']) map.addEventListener(ev, () => mapDrag = false);
}
