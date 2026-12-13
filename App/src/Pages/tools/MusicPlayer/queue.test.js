// No test framework is configured in this project (see CLAUDE.md) — this is a
// plain script exercising the pure play-queue logic. Run manually with:
//   node src/Pages/tools/MusicPlayer/queue.test.js
import { emptyQueue, createQueue, advance, goBack, setShuffle, removeFromQueue } from "./queue.js";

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

// Deterministic "shuffle": reverse order.
const reverse = (arr) => [...arr].reverse();
const ids = ["a", "b", "c", "d"];

// --- in order ---------------------------------------------------------------
{
  let q = createQueue(ids, "a");
  const played = ["a"];
  for (let i = 0; i < 3; i++) {
    const r = advance(q);
    check(`in order: step ${i + 1} doesn't end`, r.ended, false);
    played.push(r.id);
    q = r.queue;
  }
  // Regression: playback must keep going past the second track, all the way through.
  check("in order: plays every track", played, ["a", "b", "c", "d"]);
  check("in order: history", q.history, ["a", "b", "c"]);

  const end = advance(q);
  check("in order: end of queue rewinds to first track", end.id, "a");
  check("in order: end of queue is reported", end.ended, true);

  const wrap = advance(q, { repeatAll: true });
  check("in order + repeat-all: wraps to first track", [wrap.id, wrap.ended], ["a", false]);
}

{
  const q = createQueue(ids, "c");
  check("starting mid-list continues from there", advance(q).id, "d");
}

{
  const one = createQueue(["solo"], "solo");
  check("one track + repeat-all: same track again", [advance(one, { repeatAll: true }).id, advance(one, { repeatAll: true }).ended], ["solo", false]);
  check("one track, no repeat: ends", advance(one).ended, true);
}

{
  const r = advance(emptyQueue());
  check("empty queue: ends with no track", [r.id, r.ended], [null, true]);
}

{
  const q = createQueue(ids, "zzz");
  check("current track missing from queue: starts over", advance(q).id, "a");
}

{
  // Many tracks: a long run never stalls or repeats early.
  const many = Array.from({ length: 50 }, (_, i) => `t${i}`);
  let q = createQueue(many, "t0");
  const seen = ["t0"];
  for (let i = 1; i < many.length; i++) { const r = advance(q); seen.push(r.id); q = r.queue; }
  check("50 tracks in order: all played once", seen, many);
}

// --- shuffle ----------------------------------------------------------------
{
  let q = createQueue(ids, "b", { shuffle: true, shuffleFn: reverse });
  check("shuffle: upcoming excludes start track", q.upcoming, ["d", "c", "a"]);
  const played = ["b"];
  for (let i = 0; i < 3; i++) {
    const r = advance(q, { shuffleFn: reverse });
    check(`shuffle: step ${i + 1} doesn't end`, r.ended, false);
    played.push(r.id);
    q = r.queue;
  }
  check("shuffle: every track once", played, ["b", "d", "c", "a"]);

  const end = advance(q, { shuffleFn: reverse });
  check("shuffle: end of queue reported", end.ended, true);
  check("shuffle: rewinds to head of a fresh shuffle", end.id, "d");
  check("shuffle: fresh shuffle excludes its head", end.queue.upcoming, ["c", "b", "a"]);

  const wrap = advance(q, { repeatAll: true, shuffleFn: reverse });
  check("shuffle + repeat-all: continues without ending", wrap.ended, false);
  check("shuffle + repeat-all: next round starts with a different track", [wrap.id, wrap.queue.upcoming], ["d", ["c", "b"]]);
}

{
  // Regression: shuffle + repeat-all over one track used to yield a null track.
  const one = createQueue(["solo"], "solo", { shuffle: true, shuffleFn: reverse });
  const r = advance(one, { repeatAll: true, shuffleFn: reverse });
  check("shuffle + repeat-all, one track: same track again", [r.id, r.ended], ["solo", false]);
}

// --- previous ---------------------------------------------------------------
{
  let q = createQueue(ids, "a");
  q = advance(q).queue; // b
  q = advance(q).queue; // c
  const back = goBack(q);
  check("previous: returns last played", back.id, "b");
  check("previous: pops history", back.queue.history, ["a"]);
  check("previous then next: in order resumes at c", advance(back.queue).id, "c");
  check("previous with no history: no-op", goBack(createQueue(ids, "a")).id, null);
}

{
  let q = createQueue(ids, "b", { shuffle: true, shuffleFn: reverse }); // upcoming d c a
  q = advance(q, { shuffleFn: reverse }).queue; // d
  const back = goBack(q);
  check("shuffle previous: back to b", back.id, "b");
  check("shuffle previous: left track returns to front of upcoming", back.queue.upcoming, ["d", "c", "a"]);
  check("shuffle previous then next: back to d", advance(back.queue).id, "d");
}

// --- toggling shuffle -------------------------------------------------------
{
  let q = createQueue(ids, "a");
  q = advance(q).queue; // b, history [a]
  const on = setShuffle(q, true, { shuffleFn: reverse });
  check("shuffle on: keeps current", on.currentId, "b");
  check("shuffle on: only unplayed tracks upcoming", on.upcoming, ["d", "c"]);
  check("shuffle on: history untouched", on.history, ["a"]);
  const off = setShuffle(on, false);
  check("shuffle off: clears upcoming", [off.shuffle, off.upcoming], [false, []]);
  check("shuffle off: in-order next follows list", advance(off).id, "c");
  check("setShuffle same value: identity", setShuffle(q, false) === q, true);
}

// --- deleting tracks --------------------------------------------------------
{
  let q = createQueue(ids, "a", { shuffle: true, shuffleFn: reverse });
  q = advance(q, { shuffleFn: reverse }).queue; // d, history [a], upcoming [c, b]
  const r1 = removeFromQueue(q, "c");
  check("remove upcoming track", [r1.ids, r1.upcoming], [["a", "b", "d"], ["b"]]);
  const r2 = removeFromQueue(q, "a");
  check("remove track from history", r2.history, []);
  const r3 = removeFromQueue(q, "d");
  check("remove current track: nothing current", r3.currentId, null);
}

// --- immutability -----------------------------------------------------------
{
  const q = createQueue(ids, "a");
  const snapshot = JSON.stringify(q);
  advance(q); advance(q, { repeatAll: true }); goBack(q); setShuffle(q, true); removeFromQueue(q, "b");
  check("inputs are never mutated", JSON.stringify(q), snapshot);
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll checks passed");
