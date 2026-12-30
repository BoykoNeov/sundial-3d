/* Live mode and the day/year animations. */
import { $, fmtClockMin } from './util.js';
import { selected, state } from './state.js';
import { tzFor } from './core.js';
import { render } from './render.js';

let liveTimer = null;
function liveTick() {
  const dial = selected();
  const now = new Date();
  // Convert the current instant into the selected dial's timezone (DST-aware).
  const utcIso = now.toISOString().slice(0, 10);
  const utcMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  let offset = tzFor(dial, utcIso, utcMin).offset;
  for (let i = 0; i < 2; i++) {
    const local = new Date(now.getTime() + offset * 3600000);
    const iso = local.toISOString().slice(0, 10);
    const mins = local.getUTCHours() * 60 + local.getUTCMinutes() + local.getUTCSeconds() / 60;
    offset = tzFor(dial, iso, mins).offset;
    state.dateA = iso;
    state.clockMin = mins;
  }
  $('date-a').value = state.dateA;
  $('clock').value = Math.floor(state.clockMin);
  $('clock-label').textContent = fmtClockMin(Math.floor(state.clockMin)) + ' live';
  render();
}
export function setLive(on) {
  state.live = on;
  const btn = $('live');
  if (btn) {
    btn.classList.toggle('live-on', on);
    btn.textContent = on ? '● Live (on)' : '● Live';
    if (!on) $('clock-label').textContent = fmtClockMin(Math.floor(state.clockMin));
  }
  clearInterval(liveTimer);
  liveTimer = null;
  if (on) {
    stopPlay();
    liveTick();
    liveTimer = setInterval(liveTick, 1000);
  }
}

let playTimer = null;
export function stopPlay() {
  clearInterval(playTimer); playTimer = null; state.playing = null;
  $('play-day').textContent = '▶ Play day';
  $('play-year').textContent = '▶ Play year';
}
function togglePlay(kind, btn) {
  const wasPlaying = state.playing;
  stopPlay();
  if (wasPlaying === kind) return;
  setLive(false);
  state.playing = kind;
  btn.textContent = kind === 'day' ? '⏸ Pause day' : '⏸ Pause year';
  playTimer = setInterval(() => {
    if (kind === 'day') {
      state.clockMin = (Math.floor(state.clockMin) + 4) % 1440;
      $('clock').value = state.clockMin;
      $('clock-label').textContent = fmtClockMin(state.clockMin);
    } else {
      const d = new Date(state.dateA + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() + 2);
      state.dateA = d.toISOString().slice(0, 10);
      $('date-a').value = state.dateA;
    }
    render();
  }, 50);
}

/** Clock buttons: live, play a day, play a year. */
export function bindPlayback() {
  $('live').onclick = () => setLive(!state.live);
  $('play-day').onclick = e => togglePlay('day', e.target);
  $('play-year').onclick = e => togglePlay('year', e.target);
}
