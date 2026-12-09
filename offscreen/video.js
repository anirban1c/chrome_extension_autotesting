// Offscreen document for scheduled runs: the service worker has no DOM, so it
// sends frames here to be encoded.
import { frame, start, stop } from '../lib/encoder.js';

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.target !== 'video') return false;
  const handle = { start: async () => { start(); return true; }, frame: () => frame(msg.dataUrl), stop: () => stop(msg.keep) }[msg.cmd];
  if (!handle) return false;
  handle().then(reply, (e) => reply({ error: String(e?.message ?? e) }));
  return true;
});
