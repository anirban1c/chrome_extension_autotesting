// Records a test tab as a small video: about two frames a second, taken with
// captureVisibleTab and encoded to VP9 WebM by an offscreen document.

export const FRAME_INTERVAL_MS = 500; // Chrome allows two captureVisibleTab calls a second
const DOCUMENT = 'offscreen/video.html';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The side panel encodes in its own page. A service worker (scheduled runs) has
// no DOM, so it uses an offscreen document.
const local = typeof document !== 'undefined' && typeof MediaRecorder !== 'undefined';
let encoder = null; // lib/encoder.js, loaded on first use

async function send(message) {
  if (local) {
    encoder ??= await import('./encoder.js');
    if (message.cmd === 'start') return encoder.start();
    if (message.cmd === 'frame') return encoder.frame(message.dataUrl);
    return encoder.stop(message.keep);
  }
  const result = await chrome.runtime.sendMessage({ target: 'video', ...message });
  if (result?.error) throw new Error(result.error);
  return result;
}

async function openDocument() {
  if (local) return;
  if (!chrome.offscreen) {
    throw new Error('Chrome has not given this extension the "offscreen" permission. Reload it in chrome://extensions');
  }
  const url = chrome.runtime.getURL(DOCUMENT);
  const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] });
  if (existing.length) return;
  await chrome.offscreen.createDocument({
    url: DOCUMENT, reasons: ['BLOBS'], justification: 'Encode test-run frames into a WebM video',
  });
}

async function closeDocument() {
  if (local || !chrome.offscreen) return;
  await chrome.offscreen.closeDocument().catch(() => {});
}

/**
 * Starts recording tabId. When `mask` is given, each frame is taken only after
 * mask() succeeds (hiding variable values), and unmask() runs after it.
 * Returns { pause, resume, stop(keep) }; stop resolves to { video, note }.
 */
export async function startVideo({ tabId, mask, unmask }) {
  await openDocument();
  await send({ cmd: 'start' });

  let stopped = false;
  let paused = false;
  let note = '';
  let inflight = Promise.resolve();
  let skipped = 0;
  let last = 0; // when the last capture started

  async function captureFrame() {
    const tab = await chrome.tabs.get(tabId);
    const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
    if (active?.id !== tabId) return; // test tab not in front: nothing to see
    if (mask) {
      let hidden = false;
      try {
        hidden = await mask();
      } catch {
        hidden = false;
      }
      if (!hidden) {
        skipped += 1; // never record a frame that may show a secret
        await unmask?.().catch(() => {});
        return;
      }
      await sleep(50); // let the mask paint
    }
    let dataUrl;
    try {
      dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 60 });
    } finally {
      if (mask) await unmask?.().catch(() => {});
    }
    await send({ cmd: 'frame', dataUrl });
  }

  const loop = (async () => {
    while (!stopped) {
      const wait = FRAME_INTERVAL_MS - (Date.now() - last);
      if (wait > 0) await sleep(wait);
      if (stopped) break;
      if (paused) {
        await sleep(50);
        continue;
      }
      last = Date.now();
      inflight = captureFrame().catch((e) => { note = e.message; });
      await inflight;
    }
  })();

  return {
    /** Waits for any frame in progress, so the caller can use captureVisibleTab. */
    async pause() {
      paused = true;
      await inflight;
    },
    resume() {
      paused = false;
      last = Date.now(); // the caller has just used the capture rate limit
    },
    async stop(keep) {
      stopped = true;
      await loop;
      // The end of a run matters most, so it always gets a frame.
      if (keep) {
        await sleep(Math.max(0, FRAME_INTERVAL_MS - (Date.now() - last)));
        await captureFrame().catch((e) => { note = e.message; });
      }
      try {
        const result = await send({ cmd: 'stop', keep });
        const notes = [result?.note, skipped ? `${skipped} frame(s) left out because variable values could not be hidden` : '']
          .filter(Boolean);
        if (!result?.video && keep && note) notes.push(`Last capture error: ${note}`);
        return { video: keep ? result?.video ?? null : null, note: notes.join('. ') };
      } catch (e) {
        return { video: null, note: `No video: ${e.message}` };
      } finally {
        await closeDocument();
      }
    },
  };
}
