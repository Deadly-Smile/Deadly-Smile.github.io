// No test framework is configured in this project (see CLAUDE.md) — this is a
// plain script exercising the playback log's pure helpers. Run manually with:
//   node src/Pages/tools/MusicPlayer/playbackLog.test.js
import { appendEntry, formatEntry, MAX_ENTRIES, getPlaybackLog, logPlayback, clearPlaybackLog } from "./playbackLog.js";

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

const e = (i) => ({ t: i, hidden: false, kind: "k", detail: String(i) });

{
  const list = [e(1), e(2)];
  const next = appendEntry(list, e(3));
  check("appends at the end", next.map((x) => x.detail), ["1", "2", "3"]);
  check("doesn't mutate the input", list.length, 2);
}

{
  let list = [];
  for (let i = 0; i < 10; i++) list = appendEntry(list, e(i), 4);
  check("keeps only the newest `max`", list.map((x) => x.detail), ["6", "7", "8", "9"]);
  check("default cap is 300", MAX_ENTRIES, 300);
}

{
  const t = new Date(2026, 11, 14, 3, 4, 5, 67).getTime();
  check("format: hidden page", formatEntry({ t, hidden: true, kind: "main:pause", detail: "t=12.3" }), "03:04:05.067 H main:pause t=12.3");
  check("format: visible, no detail", formatEntry({ t, hidden: false, kind: "mount", detail: "" }), "03:04:05.067 V mount");
}

{
  // In Node there's no localStorage/document: the log still works in memory.
  clearPlaybackLog();
  logPlayback("a", 1);
  logPlayback("b");
  check("works without localStorage", getPlaybackLog().map((x) => [x.kind, x.detail, x.hidden]), [["a", "1", false], ["b", "", false]]);
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll checks passed");
