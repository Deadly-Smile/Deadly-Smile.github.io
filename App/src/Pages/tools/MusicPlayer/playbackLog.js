// On-device playback log: a timeline of what the player and the page went
// through (element events, track loads, Media Session actions, page hidden /
// frozen / discarded), for diagnosing background playback on a phone where
// there are no dev tools. View it at /toolz/music_player?debug=1.
//
// Always on and cheap: a few entries per track, no per-tick events. Kept in
// localStorage so it survives the browser discarding and reloading the tab.
// appendEntry/formatEntry are pure and covered by playbackLog.test.js.

const STORAGE_KEY = "tool:music_player:playbackLog";
export const MAX_ENTRIES = 300;

// Returns a new list with `entry` appended, keeping at most `max` (newest).
export function appendEntry(list, entry, max = MAX_ENTRIES) {
  const kept = list.length >= max ? list.slice(list.length - max + 1) : list.slice();
  kept.push(entry);
  return kept;
}

const pad = (n, width = 2) => String(n).padStart(width, "0");

// "HH:MM:SS.mmm H kind detail" — H = page hidden (screen off / backgrounded), V = visible.
export function formatEntry({ t, hidden, kind, detail }) {
  const d = new Date(t);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
  return `${time} ${hidden ? "H" : "V"} ${kind}${detail ? ` ${detail}` : ""}`;
}

let entries = null;
const listeners = new Set();

function readStored() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const hasBrowserStorage = () => typeof window !== "undefined" && "localStorage" in window;

function store() {
  if (hasBrowserStorage()) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    } catch { /* quota / privacy mode: the in-memory log still works */ }
  }
  for (const fn of listeners) fn(entries);
}

export function getPlaybackLog() {
  if (entries === null) entries = hasBrowserStorage() ? readStored() : [];
  return entries;
}

export function logPlayback(kind, detail = "") {
  const hidden = typeof document !== "undefined" && document.hidden;
  entries = appendEntry(getPlaybackLog(), { t: Date.now(), hidden, kind, detail: String(detail) });
  store();
}

export function clearPlaybackLog() {
  entries = [];
  store();
}

export function subscribePlaybackLog(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
