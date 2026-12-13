import { useEffect, useRef, useSyncExternalStore } from "react";
import { CopyBtn } from "../../tk-shared.jsx";
import { clearPlaybackLog, formatEntry, getPlaybackLog, subscribePlaybackLog } from "../playbackLog";

// Debug panel for /toolz/music_player?debug=1: the playback timeline, for
// diagnosing background playback on a phone (no dev tools there). "H" marks
// entries logged while the page was hidden (screen off / app in background).
export default function PlaybackLog() {
  const entries = useSyncExternalStore(subscribePlaybackLog, getPlaybackLog);
  const listRef = useRef(null);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries]);

  const text = () => [`UA: ${navigator.userAgent}`, ...entries.map(formatEntry)].join("\n");

  return (
    <details open style={{ marginTop: "0.5rem", fontSize: "0.75rem" }}>
      <summary style={{ cursor: "pointer", color: "var(--tk-text-dim)" }}>
        Playback log ({entries.length}) — H = page hidden
      </summary>
      <div style={{ display: "flex", gap: "0.5rem", margin: "0.4rem 0" }}>
        <CopyBtn getText={text} label="Copy log" />
        <button type="button" className="tk-action-btn" onClick={clearPlaybackLog}>Clear</button>
      </div>
      <pre
        ref={listRef}
        style={{ maxHeight: "16rem", overflow: "auto", margin: 0, padding: "0.5rem", whiteSpace: "pre-wrap", wordBreak: "break-word", background: "rgba(0,0,0,0.25)", borderRadius: 4 }}
      >
        {entries.length ? entries.map(formatEntry).join("\n") : "No entries yet."}
      </pre>
    </details>
  );
}
