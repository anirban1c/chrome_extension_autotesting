// Encodes test-run frames (JPEG data URLs) into a small VP9 WebM video. Needs a
// DOM: runs in the side panel, or in the offscreen document for scheduled runs.
// Frames are drawn only when they arrive, so a still page costs almost nothing.
const MAX_WIDTH = 960;
const BITRATE = 150_000;

let session = null; // { canvas, ctx, track, recorder, chunks, done }

export function start() {
  const canvas = document.createElement('canvas');
  const stream = canvas.captureStream(0);
  const [track] = stream.getVideoTracks();
  const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: BITRATE });
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const done = new Promise((resolve) => { recorder.onstop = resolve; });
  session?.track.stop();
  session = { canvas, ctx: canvas.getContext('2d'), track, recorder, chunks, done, frames: 0 };
}

export async function frame(dataUrl) {
  if (!session) return false;
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const s = session;
  if (!s) return false;
  if (!s.frames) {
    const scale = Math.min(1, MAX_WIDTH / bitmap.width);
    s.canvas.width = Math.max(2, Math.round(bitmap.width * scale / 2) * 2);
    s.canvas.height = Math.max(2, Math.round(bitmap.height * scale / 2) * 2);
    s.recorder.start(1000);
  }
  s.ctx.drawImage(bitmap, 0, 0, s.canvas.width, s.canvas.height);
  s.last?.close();
  s.last = bitmap; // redrawn at the end, so the final state is held on screen
  s.track.requestFrame();
  s.frames += 1;
  return true;
}

export async function stop(keep) {
  const s = session;
  session = null;
  if (!s) return { video: null, note: 'Video recording was not running' };
  if (!s.frames) return { video: null, note: 'No video: no frame could be captured' };
  // Hold the last frame for a moment, and let the encoder take it before stopping.
  await new Promise((r) => setTimeout(r, 500));
  // A canvas that was not redrawn gives no frame, so draw the last image again.
  s.ctx.drawImage(s.last, 0, 0, s.canvas.width, s.canvas.height);
  s.last.close();
  s.track.requestFrame();
  await new Promise((r) => setTimeout(r, 100));
  s.recorder.stop();
  await s.done;
  s.track.stop();
  if (!keep) return { video: null };
  const blob = new Blob(s.chunks, { type: 'video/webm' });
  const video = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, 'data:video/webm;base64,'));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return { video, size: blob.size, frames: s.frames };
}
