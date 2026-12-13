import { useCallback, useRef, useState } from "react";
import { getSettings, saveSettings } from "../storage";
import { emptyQueue, createQueue, advance, goBack, setShuffle, removeFromQueue } from "../queue";

// React binding for the pure queue in ../queue.js.
//
// The latest queue lives in a ref and every operation returns its result
// synchronously, so the player can load the next track inside the audio
// element's "ended" event (and two quick presses of Next each see the queue
// the previous one left, not a stale render's). State mirrors the ref only
// to re-render. All returned functions are stable.
export function useShuffleQueue() {
  const [queue, setQueueState] = useState(() => emptyQueue(getSettings().shuffle));
  const queueRef = useRef(queue);

  const commit = useCallback((next) => {
    queueRef.current = next;
    setQueueState(next);
  }, []);

  const setQueue = useCallback((ids, startId) => {
    commit(createQueue(ids, startId, { shuffle: queueRef.current.shuffle }));
  }, [commit]);

  // → { id, ended }; see advance() in ../queue.js.
  const next = useCallback(({ repeatAll = false } = {}) => {
    const { queue: q, id, ended } = advance(queueRef.current, { repeatAll });
    commit(q);
    return { id, ended };
  }, [commit]);

  // → the previous track's id, or null when there is no history.
  const previous = useCallback(() => {
    const { queue: q, id } = goBack(queueRef.current);
    if (id != null) commit(q);
    return id;
  }, [commit]);

  const toggleShuffle = useCallback(() => {
    const on = !queueRef.current.shuffle;
    saveSettings({ ...getSettings(), shuffle: on });
    commit(setShuffle(queueRef.current, on));
  }, [commit]);

  const remove = useCallback((id) => {
    commit(removeFromQueue(queueRef.current, id));
  }, [commit]);

  const size = useCallback(() => queueRef.current.ids.length, []);

  return {
    currentId: queue.currentId,
    shuffle: queue.shuffle,
    setQueue,
    next,
    previous,
    toggleShuffle,
    remove,
    size,
  };
}
