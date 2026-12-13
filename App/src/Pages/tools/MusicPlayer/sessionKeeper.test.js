// No test framework is configured in this project (see CLAUDE.md) — this is a
// plain script exercising the media-session keeper helpers. Run manually with:
//   node src/Pages/tools/MusicPlayer/sessionKeeper.test.js
import { silentWav, keeperEnabled, KEEPER_SECONDS } from "./sessionKeeper.js";

let failures = 0;
function check(name, actual, expected) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  if (!pass) {
    failures++;
    console.error(`✗ ${name}`);
    console.error("  expected:", JSON.stringify(expected));
    console.error("  actual:  ", JSON.stringify(actual));
  } else {
    console.log(`✓ ${name}`);
  }
}

const text = (bytes, start, len) => String.fromCharCode(...bytes.slice(start, start + len));

{
  const wav = silentWav();
  const view = new DataView(wav.buffer);
  const rate = view.getUint32(24, true);
  const dataBytes = view.getUint32(40, true);
  check("RIFF/WAVE/fmt/data markers", [text(wav, 0, 4), text(wav, 8, 4), text(wav, 12, 4), text(wav, 36, 4)], ["RIFF", "WAVE", "fmt ", "data"]);
  check("RIFF size = file size - 8", view.getUint32(4, true), wav.length - 8);
  check("PCM, mono, 8-bit", [view.getUint16(20, true), view.getUint16(22, true), view.getUint16(34, true)], [1, 1, 8]);
  check("byte rate and block align match mono 8-bit", [view.getUint32(28, true), view.getUint16(32, true)], [rate, 1]);
  check("data chunk fills the rest of the file", dataBytes, wav.length - 44);
  // Chromium treats media under 5 s as a one-shot sound that doesn't hold the session.
  check("default length is longer than 5 s", dataBytes / rate > 5, true);
  check("default length is KEEPER_SECONDS", dataBytes / rate, KEEPER_SECONDS);
  check("every sample is 8-bit silence (128)", wav.slice(44).every((b) => b === 128), true);
  check("small enough to keep around (< 100 KB)", wav.length < 100_000, true);
}

{
  const wav = silentWav(2, 4000);
  check("custom length and rate", [new DataView(wav.buffer).getUint32(24, true), wav.length - 44], [4000, 8000]);
}

const ANDROID_BRAVE = "Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const DESKTOP = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

check("on for Android (Chromium-based, e.g. Brave)", keeperEnabled(ANDROID_BRAVE, ""), true);
check("off for iPhone", keeperEnabled(IPHONE, ""), false);
check("off for desktop", keeperEnabled(DESKTOP, ""), false);
check("?keeper=1 forces on", keeperEnabled(DESKTOP, "?keeper=1"), true);
check("?keeper=0 forces off", keeperEnabled(ANDROID_BRAVE, "?keeper=0&debug=1"), false);
check("other values fall back to the default", keeperEnabled(ANDROID_BRAVE, "?keeper=yes"), true);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll checks passed");
