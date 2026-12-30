/* The figures and table under the scene. */
import {
  escapeHtml, fmtClockMin, fmtDur, fmtHours, fmtLatLon, fmtOffset, fmtSigned, wrap,
} from './util.js';
import { GNOMON_BASE, state } from './state.js';
import { modelMagnetic, readingError, sunlight } from './core.js';
import { eclipsed, shadowProblem } from './scene.js';

let lastReadoutKey = '';
export function updateReadout(ev) {
  const key = JSON.stringify([ev.dial, state.dateA, state.dateB, state.compare, state.clockMin]);
  if (key === lastReadoutKey) return;
  lastReadoutKey = key;
  const { dial, a, b } = ev;
  const rows = [];
  const row = (label, va, vb) => rows.push(
    `<tr><td>${label}</td><td class="a">${va}</td>${state.compare ? `<td class="b">${vb}</td>` : ''}</tr>`);
  const shadowTxt = e => e.shadowValid
    ? `${fmtSigned(e.shadowAngle, '°')} · ${(e.shadowLen / GNOMON_BASE).toFixed(2)}×`
    : (e.polar === -1 && !e.above ? 'polar night' : !e.above ? 'below horizon' : e.blocked ? 'behind skyline' : 'behind face');
  row('Sun altitude (refracted) / azimuth',
    `${a.apparentAlt.toFixed(1)}° / ${a.az.toFixed(1)}°`, b && `${b.apparentAlt.toFixed(1)}° / ${b.az.toFixed(1)}°`);
  row('Declination', fmtSigned(a.decl, '°', 2), b && fmtSigned(b.decl, '°', 2));
  row('Equation of time', fmtSigned(a.eot, ' min'), b && fmtSigned(b.eot, ' min'));
  row('Apparent solar time', fmtHours(a.apparent), b && fmtHours(b.apparent));
  row('Dial reads (shadow, apparent)', fmtHours(a.indicated), b && fmtHours(b.indicated));
  const clockRead = e => Number.isFinite(e.indicated)
    ? fmtHours(e.indicated - (4 * (dial.lon - 15 * e.tz.offset) + e.eot) / 60) : '—';
  row('Dial reads (clock, corrected)', clockRead(a), b && clockRead(b));
  const errTxt = e => Number.isFinite(e.indicated)
    ? fmtSigned(readingError(e), ' min', 0) : '—';
  row('Reading error vs apparent', errTxt(a), b && errTxt(b));
  row('Shadow angle from noon line · length (× gnomon base)', shadowTxt(a), b && shadowTxt(b));
  row('Sunrise / solar noon / sunset (clock)',
    a.polar !== 0 ? (a.polar > 0 ? 'polar day' : 'polar night')
      : `${fmtClockMin(a.sunrise)} / ${fmtClockMin(a.noon)} / ${fmtClockMin(a.sunset)}`,
    b && (b.polar !== 0 ? (b.polar > 0 ? 'polar day' : 'polar night')
      : `${fmtClockMin(b.sunrise)} / ${fmtClockMin(b.noon)} / ${fmtClockMin(b.sunset)}`));
  const exotic = e => {
    if (!e.dayLen || e.polar !== 0) return '—';
    const h0 = e.dayLen / 8;
    const italian = ((e.apparent + 12 - h0 / 15) % 24 + 24) % 24;
    const babylonian = ((e.apparent - 12 + h0 / 15) % 24 + 24) % 24;
    return `I ${italian.toFixed(2)} · B ${babylonian.toFixed(2)}`;
  };
  row('Italian / Babylonian hour', exotic(a), b && exotic(b));
  const moonRow = (label, fn) => row(label, fn(a), b && fn(b));
  moonRow('Moon age / illumination', e => `${e.moon.age.toFixed(1)} d · ${(e.moon.illum * 100).toFixed(0)}%`);
  moonRow('Moon altitude / azimuth', e => `${e.moon.alt.toFixed(1)}° / ${e.moon.az.toFixed(1)}°`);
  moonRow('Moon-dial reading + correction = solar time', e => {
    if (e.moon.alt <= 0) return 'Moon below horizon';
    // Same day count as the classic table, which runs 0-24 h over a lunation.
    const exact = e.moon.corr + 24 * Math.round((e.moon.classic - e.moon.corr) / 24);
    return `${fmtHours(e.moon.reading)} + ${exact.toFixed(1)}h (classic ${e.moon.classic.toFixed(1)}h)`;
  });
  if (eclipsed(a) || (b && eclipsed(b)))
    moonRow('☀ Eclipse obscuration', e => eclipsed(e)
      ? `${(e.moon.eclipseObsc * 100).toFixed(1)}% (${['', 'partial', 'total', 'annular'][e.moon.eclipseKind]}, magnitude ${e.moon.eclipseMag.toFixed(2)})` : '—');
  row('Magnetic declination (WMM2025 / IGRF-14)', fmtSigned(modelMagnetic(dial, state.dateA), '°', 1),
      b && fmtSigned(modelMagnetic(dial, state.dateB), '°', 1));
  row('Day length', fmtDur(a.dayLen), b && fmtDur(b.dayLen));
  const sunA = sunlight(dial, state.dateA, a), sunB = b && sunlight(dial, state.dateB, b);
  const sunTxt = s => {
    if (!s.periods.length) return 'none';
    const shown = s.periods.slice(0, 4).map(([from, to]) =>
      to - from > 1439 ? 'all day' : `${fmtClockMin(from)}–${fmtClockMin(to)}`).join('<br>');
    return `${fmtDur(s.total)}<br>${shown}${s.periods.length > 4 ? '<br>…' : ''}`;
  };
  row('Direct sun on the dial (clear of the skyline, in front of the face)', sunTxt(sunA), b && sunTxt(sunB));

  let diff = '';
  if (state.compare && b) {
    const parts = [];
    if (a.shadowValid && b.shadowValid) {
      parts.push(`shadow angle differs by ${Math.abs(wrap(a.shadowAngle - b.shadowAngle, 360)).toFixed(1)}°`);
      parts.push(`shadow length ${(a.shadowLen / GNOMON_BASE).toFixed(2)}× vs ${(b.shadowLen / GNOMON_BASE).toFixed(2)}×`);
    }
    parts.push(`Sun altitude differs by ${Math.abs(a.alt - b.alt).toFixed(1)}°`);
    if (Number.isFinite(a.sunrise) && Number.isFinite(b.sunrise))
      parts.push(`sunrise shifts ${fmtSigned(b.sunrise - a.sunrise, ' min', 0)}`);
    diff = `<p class="note">A → B at the same clock time: ${parts.join(' · ')}.</p>`;
  }
  // Offset from the clock's meridian, the short way round (UTC+14 at 157 W).
  const lonGap = wrap(dial.lon - 15 * a.tz.offset, 360);
  const lonCorr = 4 * lonGap;
  const zoneTxt = e => `${escapeHtml(e.tz.abbr)}, ${fmtOffset(e.tz.offset)}`;

  // At a glance: what the dial says, how wrong it is, and why.
  const err = readingError(a), readable = Number.isFinite(a.indicated);
  const degenerate = dial.type !== 3 && a.correctGnomon < 0.25;
  const why = shadowProblem(a) || (degenerate
    ? 'the plate lies parallel to Earth’s axis, so its hour lines coincide — tilt it, or try an equatorial dial'
    : 'the shadow falls outside the painted hours');
  const tile = (label, value, note, cls = '') =>
    `<div class="tile ${cls}"><span>${label}</span><strong>${value}</strong><small>${note}</small></div>`;
  const tiles = [
    tile('Clock', fmtClockMin(Math.floor(state.clockMin)), zoneTxt(a)),
    tile('Dial reads', fmtHours(a.indicated), readable ? 'apparent solar time' : why),
    readable ? tile('Dial error', fmtSigned(err, ' min', Math.abs(err) < 10 ? 1 : 0),
      Math.abs(err) < 1 ? 'well aligned' : 'misaligned — see Orientation', Math.abs(err) < 1 ? 'good' : 'bad')
      : tile('True solar time', fmtHours(a.apparent), 'from the Sun’s position'),
    tile('Sun', `${a.apparentAlt.toFixed(0)}° up`, `toward ${compassPoint(a.az)} (${a.az.toFixed(0)}°)`),
    tile('Daylight', a.polar > 0 ? '24 h' : a.polar < 0 ? 'none' : fmtDur(a.dayLen),
      a.polar !== 0 ? (a.polar > 0 ? 'polar day' : 'polar night') : `${fmtClockMin(a.sunrise)} – ${fmtClockMin(a.sunset)}`),
  ];
  if (dial.skyline || a.dayLen - sunA.total > 15)
    tiles.push(tile('Sun on the dial', sunA.periods.length ? fmtDur(sunA.total) : 'none',
      !sunA.periods.length ? 'shaded or facing away all day' : sunA.periods.length === 1
        ? `${fmtClockMin(sunA.periods[0][0])} – ${fmtClockMin(sunA.periods[0][1])}` : `in ${sunA.periods.length} periods, listed below`));
  document.getElementById('readout').innerHTML = `
    <h2>${escapeHtml(dial.name)} <small>${fmtLatLon(dial)} · ${zoneTxt(a)}${b && b.tz.offset !== a.tz.offset ? ` · date B: ${zoneTxt(b)}` : ''}</small></h2>
    <div class="tiles">${tiles.join('')}</div>
    ${diff}
    <p class="note">Why a dial disagrees with the clock: longitude correction
      ${fmtSigned(lonCorr, ' min', 0)} (you are ${Math.abs(lonGap).toFixed(1)}°
      ${lonGap >= 0 ? 'east' : 'west'} of the ${fmtOffset(a.tz.offset)} meridian)
      and equation of time ${fmtSigned(a.eot, ' min')} on date A, so
      apparent solar time runs ${fmtSigned(lonCorr + a.eot, ' min', 0)} against the clock.
      ${dial.type === 3 ? '' : `Style angle ${a.gnomonAngle.toFixed(1)}° (correct for this dial: ${a.correctGnomon.toFixed(1)}°).`}</p>
    <div class="table-scroll"><table><tr><th></th><th>${state.dateA} (A)</th>${state.compare ? `<th>${state.dateB} (B)</th>` : ''}</tr>
    ${rows.join('')}</table></div>`;
}
const compassPoint = az => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(az / 45) % 8];
