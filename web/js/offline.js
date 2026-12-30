/* Offline use: registers the service worker (sw.js in the site root) for the
 * published page, says when it is ready, and offers installation. */
import { $ } from './util.js';

export async function bindOffline() {
  const say = text => { $('offline-status').textContent = text; };
  // Browsers that can install the page themselves say so with this event.
  let installer = null;
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    installer = e; $('install').hidden = false;
  });
  window.addEventListener('appinstalled', () => { $('install').hidden = true; });
  $('install').onclick = () => { $('install').hidden = true; installer.prompt(); };
  $('update').onclick = () => location.reload();

  // The separate files of web/ are for development: never kept.
  if (!window.__WASM_BASE64) { say('Not in the development version.'); return; }
  if (!navigator.serviceWorker || location.protocol === 'file:') {
    say('Opened as a file, this page works offline as it is. Only the published page can be installed.');
    return;
  }
  navigator.serviceWorker.addEventListener('message', e => {
    if (e.data === 'updated') $('update').hidden = false;
  });
  try {
    await navigator.serviceWorker.register('../sw.js');
    const { active } = await navigator.serviceWorker.ready;
    say('Ready: this page now opens without a connection.');
    active.postMessage('check');
  } catch (err) {
    say('Could not be stored for offline use in this browser.');
  }
}
