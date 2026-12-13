// Pure helpers for the media-session keeper (see useAudioPlayer) — covered by
// sessionKeeper.test.js.
//
// The keeper is a second, hidden <audio> element that loops silence while the
// user wants music. On Android, a track change replaces the main element's
// media player; for that moment the page's Media Session would have no player,
// and the browser then drops the notification, stops its foreground media
// service and gives up audio focus — so the next track's play() is refused
// with the screen off. A keeper that is playing the whole time means the
// session is never empty.

// Chromium treats media shorter than 5 s as a "one-shot" sound that doesn't
// hold the session, so the loop must be longer than that.
export const KEEPER_SECONDS = 10;
const KEEPER_SAMPLE_RATE = 8000;

// A mono 8-bit PCM WAV of silence. 8-bit PCM is unsigned, so silence is 128,
// not 0. The keeper must play real (silent) samples unmuted: Chromium leaves
// muted players out of the media session.
export function silentWav(seconds = KEEPER_SECONDS, sampleRate = KEEPER_SAMPLE_RATE) {
  const samples = Math.round(seconds * sampleRate);
  const bytes = new Uint8Array(44 + samples);
  const view = new DataView(bytes.buffer);
  const ascii = (offset, text) => { for (let i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i); };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true); // byte rate = rate × 1 channel × 1 byte
  view.setUint16(32, 1, true); // block align
  view.setUint16(34, 8, true); // bits per sample
  ascii(36, "data");
  view.setUint32(40, samples, true);
  bytes.fill(128, 44);
  return bytes;
}

// On by default on Android only: desktop doesn't need it, and iOS may pause
// the main audio when a second element starts playing. `?keeper=1` / `?keeper=0`
// force it on or off (for testing).
export function keeperEnabled(userAgent = "", search = "") {
  const forced = new URLSearchParams(search).get("keeper");
  if (forced === "1") return true;
  if (forced === "0") return false;
  return /Android/i.test(userAgent);
}
