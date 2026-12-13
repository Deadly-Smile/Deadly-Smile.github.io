// Pure play-queue logic (no React, no DOM) — covered by queue.test.js.
//
// A queue is an immutable value:
//   { ids, currentId, history, upcoming, shuffle }
// - ids:      the tracks the queue was started from, in their listed order
// - history:  ids played before the current one (oldest first), for "previous"
// - upcoming: in shuffle mode, the remaining tracks in their shuffled order
//
// Every function returns a new queue, so the hook can keep the latest one in
// a ref and answer "what plays next?" synchronously — inside the audio
// element's "ended" event, without waiting for a React render.
import { fisherYatesShuffle } from "./utils.js";

export function emptyQueue(shuffle = false) {
  return { ids: [], currentId: null, history: [], upcoming: [], shuffle };
}

export function createQueue(ids, startId, { shuffle = false, shuffleFn = fisherYatesShuffle } = {}) {
  return {
    ids: [...ids],
    currentId: startId ?? null,
    history: [],
    upcoming: shuffle ? shuffleFn(ids.filter((id) => id !== startId)) : [],
    shuffle,
  };
}

// Moves to the next track. Returns { queue, id, ended }:
// - id: the new current track (null only for an empty queue)
// - ended: the queue ran out without repeat-all. The queue then rewinds to
//   its first track (in shuffle mode: the first of a fresh shuffle) rather
//   than clearing it, so the OS media controls keep something to resume;
//   the caller leaves that track paused.
// With repeat-all over a one-track queue, id is the same track again.
export function advance(queue, { repeatAll = false, shuffleFn = fisherYatesShuffle } = {}) {
  const { ids, currentId } = queue;
  if (ids.length === 0) return { queue, id: currentId, ended: true };
  const history = currentId != null ? [...queue.history, currentId] : queue.history;

  if (queue.shuffle) {
    if (queue.upcoming.length > 0) {
      const [id, ...upcoming] = queue.upcoming;
      return { queue: { ...queue, currentId: id, history, upcoming }, id, ended: false };
    }
    if (!repeatAll) {
      const [id, ...upcoming] = shuffleFn(ids);
      return { queue: { ...queue, currentId: id, history, upcoming }, id, ended: true };
    }
    const [id = currentId, ...upcoming] = shuffleFn(ids.filter((x) => x !== currentId));
    return { queue: { ...queue, currentId: id, history, upcoming }, id, ended: false };
  }

  const nextIdx = ids.indexOf(currentId) + 1; // -1 + 1: current track not in the queue → start over
  if (nextIdx < ids.length) {
    const id = ids[nextIdx];
    return { queue: { ...queue, currentId: id, history }, id, ended: false };
  }
  return { queue: { ...queue, currentId: ids[0], history }, id: ids[0], ended: !repeatAll };
}

// Steps back through history. Returns { queue, id } with id null (and the
// queue unchanged) when there's nothing to go back to. In shuffle mode the
// track being left goes back to the front of `upcoming`, so "next" returns
// to it instead of skipping it for the rest of the shuffle.
export function goBack(queue) {
  if (queue.history.length === 0) return { queue, id: null };
  const id = queue.history[queue.history.length - 1];
  const upcoming = queue.shuffle && queue.currentId != null ? [queue.currentId, ...queue.upcoming] : queue.upcoming;
  return { queue: { ...queue, currentId: id, history: queue.history.slice(0, -1), upcoming }, id };
}

// Turning shuffle on keeps the current track and shuffles only what hasn't
// played yet; history is never rewritten.
export function setShuffle(queue, on, { shuffleFn = fisherYatesShuffle } = {}) {
  if (on === queue.shuffle) return queue;
  if (!on) return { ...queue, shuffle: false, upcoming: [] };
  const played = new Set(queue.history);
  const remainder = queue.ids.filter((id) => id !== queue.currentId && !played.has(id));
  return { ...queue, shuffle: true, upcoming: shuffleFn(remainder) };
}

// A track was deleted from the library. If it was the current one, nothing
// is current afterwards (the player unloads it).
export function removeFromQueue(queue, id) {
  const keep = (x) => x !== id;
  return {
    ...queue,
    ids: queue.ids.filter(keep),
    history: queue.history.filter(keep),
    upcoming: queue.upcoming.filter(keep),
    currentId: queue.currentId === id ? null : queue.currentId,
  };
}
