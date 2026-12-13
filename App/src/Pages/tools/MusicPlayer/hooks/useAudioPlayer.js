import { useCallback, useEffect, useRef, useState } from "react";
import { getSettings, saveSettings, getLastState, saveLastState } from "../storage";
import { resumeAudioGraph } from "./useVisualizer";
import { keeperEnabled, silentWav } from "../sessionKeeper";
import { logPlayback } from "../playbackLog";

const LAST_STATE_SAVE_INTERVAL_SECONDS = 4;
const MEDIA_ERR_ABORTED = 1;
const HAVE_FUTURE_DATA = 3;
// A hand-over that the browser refuses is retried this many times, this far
// apart, before the player gives up and shows "paused".
const TRANSITION_RETRIES = 3;
const TRANSITION_RETRY_MS = 1000;
// "Playing" without progress and without enough data for this long = stalled.
const STALL_MS = 6000;
const LOGGED_EVENTS = ["play", "playing", "pause", "ended", "waiting", "stalled", "error", "emptied"];

// Playback engine
// ===============
// One main <audio> element for the tool's whole lifetime (the visualizer's
// audio graph can only attach to an element once).
//
// Intent drives state. `intentRef` is what the user asked for (playing or
// not), and `isPlaying` — what the UI, Media Session and visualizer see —
// follows it. Element events only correct it when something outside the
// player stops playback: the OS taking audio focus, headphones unplugged,
// an autoplay refusal. So while one track hands over to the next, isPlaying
// stays true: the lock-screen notification never flickers to "paused" and
// the visualizer doesn't suspend its AudioContext between tracks.
//
// Track changes are imperative and synchronous: load(track) swaps the source
// and calls play() in the same call stack, and at a natural track end that
// call stack is the element's own "ended" event. Never move this into a React
// effect or wait for "loadeddata"/"canplay" before calling play(): a paused
// player in a hidden page may never get there.
//
// Media-session keeper (Android). Swapping src replaces the element's media
// player, and for that moment the page's Media Session has no player at all.
// Android browsers (seen on Brave) then drop the notification, stop their
// foreground media service and give up audio focus, and with the screen off
// the next track's play() is refused: playback stopped after a track or two,
// with no lock-screen controls left to resume it. So while the user wants
// music, a second element loops silence (../sessionKeeper.js) and the session
// is never empty. Its "timeupdate" doubles as a heartbeat that isn't
// throttled like timers in a background page: it drives the retries of a
// refused hand-over and a stall watchdog.
//
// Chromium drops a media element from the page's media session once it has
// *ended* (OS controls show "Stopped", media keys stop reaching the page),
// whereas a *paused* element stays controllable. After the queue runs out,
// a muted play → pause turns the stopped player back into a paused one.
// Verified against Chromium's MPRIS interface on Linux.
function rearmMediaSession(audio, rearmingRef, intentRef) {
  rearmingRef.current = true;
  const wasMuted = audio.muted;
  audio.muted = true;
  audio.play()
    .then(() => { if (!intentRef.current) audio.pause(); }) // the user may have pressed play meanwhile
    .catch(() => {})
    .finally(() => {
      audio.muted = wasMuted;
      rearmingRef.current = false;
    });
}

const describe = (audio) => `t=${audio.currentTime.toFixed(1)} rs=${audio.readyState} ns=${audio.networkState}`;

// `track` is the queue's current track; the player follows it on its own when
// it changes without going through load() (restoring the last session, the
// current track being deleted). Callbacks may change every render.
// - onNaturalEnd(): a track finished and repeat-one is off. Must synchronously
//   call load(next, { autoplay: true }) or stopAtEnd(first).
// - onTrackError(trackId, streak): the current track can't be decoded while
//   playing was intended. `streak` counts consecutive failures, so the caller
//   can skip ahead without looping forever over a queue of broken files.
export function useAudioPlayer(track, { repeatMode, onNaturalEnd, onTrackError } = {}) {
  const audioRef = useRef(null);
  if (!audioRef.current && typeof Audio !== "undefined") {
    const audio = new Audio();
    audio.preload = "auto";
    audio.volume = getSettings().volume;
    audioRef.current = audio;
  }
  // Decided once per mount; ?keeper=1 / ?keeper=0 override it for testing.
  const keeperOnRef = useRef(null);
  if (keeperOnRef.current === null) {
    keeperOnRef.current = typeof navigator !== "undefined" && keeperEnabled(navigator.userAgent, window.location.search);
  }
  const keeperRef = useRef(null); // { audio, url } while mounted

  const intentRef = useRef(false);
  const loadedIdRef = useRef(null); // track whose blob is the current src
  const urlRef = useRef(null); // that blob's object URL
  const loadGenRef = useRef(0); // bumped per load, to spot stale play() results
  const pendingSeekRef = useRef(null); // resume position, applied on loadedmetadata
  const hydratedRef = useRef(false);
  const lastSaveRef = useRef(0);
  const errorStreakRef = useRef(0);
  const failedGenRef = useRef(-1); // load generation already reported as broken
  const rearmingRef = useRef(false);
  const startedRef = useRef(false); // the loaded source reached "playing" at least once
  const retryRef = useRef({ pending: false, count: 0, nextAt: 0 });
  const progressRef = useRef({ time: -1, at: 0 });
  const resumeOnVisibleRef = useRef(false);

  const repeatModeRef = useRef(repeatMode);
  repeatModeRef.current = repeatMode;
  const onNaturalEndRef = useRef(onNaturalEnd);
  onNaturalEndRef.current = onNaturalEnd;
  const onTrackErrorRef = useRef(onTrackError);
  onTrackErrorRef.current = onTrackError;

  const [isPlaying, setIsPlaying] = useState(false);
  // The playback position deliberately isn't state here: "timeupdate" fires
  // ~4×/s, and holding it in this hook re-rendered the whole player (track
  // lists included) on every tick. Components that show it subscribe with
  // useAudioTime(); handlers read getCurrentTime().
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(() => getSettings().volume);
  // Set when the previous session was still playing when the page died:
  // { trackId, position }. Playback isn't restarted on its own (browsers
  // block that without a tap anyway); the UI offers to continue.
  const [interrupted, setInterrupted] = useState(null);

  // `playing` in the saved state tells the next session whether this one was
  // still playing when it ended: no clean exit (see "pagehide" below) means
  // the browser killed the page in the background.
  const savePosition = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || loadedIdRef.current == null) return;
    saveLastState({ lastTrackId: loadedIdRef.current, lastPositionSeconds: audio.currentTime, playing: intentRef.current });
  }, []);

  // The keeper follows intent, so every path that starts or stops playback
  // (play, pause, end of queue, an external pause, unload) covers it too.
  const setIntent = useCallback((playing) => {
    const changed = intentRef.current !== playing;
    intentRef.current = playing;
    setIsPlaying(playing);
    if (changed) savePosition();
    if (!playing) retryRef.current = { pending: false, count: 0, nextAt: 0 };
    const keeper = keeperRef.current?.audio;
    if (!keeper) return;
    if (playing && keeper.paused) {
      keeper.play().catch((err) => logPlayback("keeper:play-rejected", err?.name));
    } else if (!playing && !keeper.paused) {
      keeper.pause();
    }
  }, [savePosition]);

  // The loaded file can't be decoded. Reported once per load, and only while
  // playing is intended: a file that fails while paused is reported when
  // play() is pressed (its rejection lands here too).
  const failTrack = useCallback(() => {
    if (!intentRef.current || failedGenRef.current === loadGenRef.current) return;
    failedGenRef.current = loadGenRef.current;
    errorStreakRef.current += 1;
    logPlayback("track-error", `id=${loadedIdRef.current} streak=${errorStreakRef.current}`);
    if (onTrackErrorRef.current) onTrackErrorRef.current(loadedIdRef.current, errorStreakRef.current);
    else setIntent(false);
  }, [setIntent]);

  // The browser stopped the main element although the user wants music.
  // Before the loaded source has ever played, that's a refused hand-over to a
  // new track: with the keeper holding the session, retry from its heartbeat.
  // Otherwise (or once retries run out) it's a real stop: show "paused"; if
  // the page is hidden, resume when it's shown again.
  const handleBrowserStop = useCallback((reason) => {
    const retry = retryRef.current;
    if (retry.pending) return; // already scheduled
    const keeper = keeperRef.current?.audio;
    if (keeper && !keeper.paused && !startedRef.current && retry.count < TRANSITION_RETRIES) {
      retryRef.current = { pending: true, count: retry.count, nextAt: performance.now() + TRANSITION_RETRY_MS };
      logPlayback("handover-refused", `${reason}; retry ${retry.count + 1}/${TRANSITION_RETRIES}`);
      return;
    }
    logPlayback("stopped-by-browser", reason);
    if (typeof document !== "undefined" && document.hidden) resumeOnVisibleRef.current = true;
    setIntent(false);
  }, [setIntent]);

  // Asks the main element to play the loaded source; outcomes are routed by
  // load generation, so a result for a source that was since replaced is ignored.
  const startMain = useCallback(() => {
    const audio = audioRef.current;
    const gen = loadGenRef.current;
    audio.play().catch((err) => {
      // Superseded by a newer track or a pause: that request decides.
      if (gen !== loadGenRef.current || !intentRef.current) return;
      logPlayback("main:play-rejected", err?.name);
      if (err?.name === "AbortError") return; // load interrupted; a newer request follows
      if (err?.name === "NotSupportedError") {
        failTrack();
        return;
      }
      // NotAllowedError: the browser refused to start playback.
      handleBrowserStop(`play() ${err?.name}`);
    });
  }, [failTrack, handleBrowserStop]);

  // play() is requested synchronously so it carries the caller's user
  // activation (a click, a media key) — iOS and autoplay policies need that.
  const play = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || loadedIdRef.current == null) return; // nothing loaded yet
    resumeOnVisibleRef.current = false;
    setIntent(true);
    resumeAudioGraph();
    startMain();
  }, [setIntent, startMain]);

  const pause = useCallback(() => {
    resumeOnVisibleRef.current = false;
    setIntent(false);
    audioRef.current?.pause();
  }, [setIntent]);

  const togglePlay = useCallback(() => {
    if (intentRef.current) pause();
    else play();
  }, [play, pause]);

  // Points the main element at `url` again (a new source, or the same one to
  // recover from a stall). Assigning src runs the load algorithm; no explicit
  // load(), which would abort the play() that follows.
  const setSource = useCallback((url, startAt) => {
    const audio = audioRef.current;
    loadGenRef.current += 1;
    startedRef.current = false;
    retryRef.current = { pending: false, count: 0, nextAt: 0 };
    progressRef.current = { time: -1, at: performance.now() };
    pendingSeekRef.current = startAt > 0 ? startAt : null;
    audio.src = url;
  }, []);

  // Makes `nextTrack` the loaded track. autoplay defaults to "keep doing what
  // we're doing". Loading the already-loaded track restarts it from 0:00.
  const load = useCallback((nextTrack, { autoplay = intentRef.current, startAt = 0 } = {}) => {
    const audio = audioRef.current;
    if (!audio || !nextTrack?.fileBlob) return;

    if (nextTrack.id === loadedIdRef.current) {
      audio.currentTime = startAt;
      if (autoplay) play();
      else pause();
      return;
    }

    if (loadedIdRef.current != null) savePosition();
    logPlayback("load", `id=${nextTrack.id} autoplay=${autoplay}`);
    const previousUrl = urlRef.current;
    const url = URL.createObjectURL(nextTrack.fileBlob);
    urlRef.current = url;
    loadedIdRef.current = nextTrack.id;
    lastSaveRef.current = 0;
    setSource(url, startAt);
    // Revoke the old URL only now that src no longer points at it: revoking
    // the active src fires a real "error" and force-pauses playback.
    if (previousUrl) URL.revokeObjectURL(previousUrl);
    setDuration(0);

    if (autoplay) play();
    else pause();
  }, [play, pause, savePosition, setSource]);

  const unload = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || loadedIdRef.current == null) return;
    savePosition();
    setIntent(false);
    loadGenRef.current += 1;
    loadedIdRef.current = null;
    audio.pause();
    audio.removeAttribute("src");
    audio.load(); // releases the decoder; no src means no "error" event
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    setDuration(0);
  }, [savePosition, setIntent]);

  // End of the queue: `firstTrack` (where the queue rewound to) stays loaded,
  // paused at 0:00, and the media session is re-armed (see above).
  const stopAtEnd = useCallback((firstTrack) => {
    const audio = audioRef.current;
    if (!audio) return;
    const wasEnded = audio.ended;
    logPlayback("queue-end");
    if (firstTrack) load(firstTrack, { autoplay: false });
    else pause();
    audio.currentTime = 0;
    // On a fresh source, play() itself makes the browser load it, so this
    // doesn't depend on the readiness events a hidden page may never get.
    if (wasEnded) rearmMediaSession(audio, rearmingRef, intentRef);
  }, [load, pause]);

  // Native <audio> event wiring — runs once; refs carry the latest callbacks.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const handleTimeUpdate = () => {
      if (Math.abs(audio.currentTime - lastSaveRef.current) >= LAST_STATE_SAVE_INTERVAL_SECONDS) {
        lastSaveRef.current = audio.currentTime;
        savePosition();
      }
    };

    const handleLoadedMetadata = () => {
      setDuration(Number.isFinite(audio.duration) ? audio.duration : 0);
      const seekTo = pendingSeekRef.current;
      pendingSeekRef.current = null;
      if (seekTo != null && seekTo < audio.duration - 1) audio.currentTime = seekTo;
    };

    const handleDurationChange = () => {
      if (Number.isFinite(audio.duration)) setDuration(audio.duration);
    };

    const handleEnded = () => {
      if (repeatModeRef.current === "one") {
        audio.currentTime = 0;
        play();
        return;
      }
      if (onNaturalEndRef.current) onNaturalEndRef.current();
      else setIntent(false);
    };

    const handlePlay = () => {
      if (rearmingRef.current) return; // muted re-arm blip, not a real play
      // Normally we asked for this already. If not (the browser's own media
      // controls), adopt it so the UI doesn't show "paused" while playing.
      if (!intentRef.current) setIntent(true);
    };

    const handlePlaying = () => {
      if (rearmingRef.current) return;
      errorStreakRef.current = 0;
      startedRef.current = true;
      retryRef.current = { pending: false, count: 0, nextAt: 0 };
    };

    const handlePause = () => {
      if (rearmingRef.current) return;
      // Not a real stop: the pause that precedes "ended" (that handler picks
      // what comes next), or a stale one from a source swap that a play()
      // has already superseded.
      if (audio.ended || !audio.paused) return;
      savePosition();
      // Paused by something other than us: OS audio focus, unplugged
      // headphones, a browser policy.
      if (intentRef.current) handleBrowserStop("main paused");
    };

    const handleError = () => {
      const error = audio.error;
      if (!error || error.code === MEDIA_ERR_ABORTED || loadedIdRef.current == null) return;
      failTrack();
    };

    const handlers = {
      timeupdate: handleTimeUpdate,
      loadedmetadata: handleLoadedMetadata,
      durationchange: handleDurationChange,
      ended: handleEnded,
      play: handlePlay,
      playing: handlePlaying,
      pause: handlePause,
      error: handleError,
    };
    for (const [type, fn] of Object.entries(handlers)) audio.addEventListener(type, fn);
    const logMain = (e) => logPlayback(`main:${e.type}`, describe(audio) + (e.type === "error" ? ` code=${audio.error?.code}` : ""));
    for (const type of LOGGED_EVENTS) audio.addEventListener(type, logMain);

    // --- media-session keeper (Android) -------------------------------------
    let keeper = null;
    let keeperUrl = null;
    // The looping keeper fires "playing" on every loop; log only the first.
    let keeperStarting = false;
    const logKeeper = (e) => {
      if (e.type === "play") keeperStarting = true;
      else if (e.type === "playing") {
        if (!keeperStarting) return;
        keeperStarting = false;
      }
      logPlayback(`keeper:${e.type}`);
    };
    // Heartbeat while the keeper plays (~4×/s, even with the screen off).
    const heartbeat = () => {
      if (!intentRef.current || loadedIdRef.current == null) return;
      const now = performance.now();
      const retry = retryRef.current;
      if (retry.pending) {
        if (now < retry.nextAt) return;
        retryRef.current = { pending: false, count: retry.count + 1, nextAt: 0 };
        logPlayback("handover-retry", `${retry.count + 1}/${TRANSITION_RETRIES} ${describe(audio)}`);
        startMain();
        return;
      }
      // Stall watchdog: "playing" but stuck without data — reload in place.
      if (audio.paused || audio.readyState >= HAVE_FUTURE_DATA || audio.currentTime !== progressRef.current.time) {
        progressRef.current = { time: audio.currentTime, at: now };
        return;
      }
      if (now - progressRef.current.at > STALL_MS && urlRef.current) {
        logPlayback("stall-reload", describe(audio));
        setSource(urlRef.current, audio.currentTime);
        startMain();
      }
    };
    if (keeperOnRef.current) {
      keeperUrl = URL.createObjectURL(new Blob([silentWav()], { type: "audio/wav" }));
      keeper = new Audio();
      keeper.loop = true;
      keeper.preload = "auto";
      keeper.src = keeperUrl;
      keeperRef.current = { audio: keeper, url: keeperUrl };
      keeper.addEventListener("timeupdate", heartbeat);
      for (const type of ["play", "playing", "pause", "error"]) keeper.addEventListener(type, logKeeper);
      if (intentRef.current) keeper.play().catch(() => {});
    }

    // A play() refused while the page was hidden is retried once it's shown.
    const handleVisibility = () => {
      if (document.hidden || !resumeOnVisibleRef.current) return;
      resumeOnVisibleRef.current = false;
      if (!intentRef.current && loadedIdRef.current != null) {
        logPlayback("resume-on-visible");
        play();
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    // A clean exit (tab closed, reloaded, navigated away) records "not
    // playing"; a page killed in the background never gets here.
    const handlePageHide = () => {
      if (loadedIdRef.current == null) return;
      saveLastState({ lastTrackId: loadedIdRef.current, lastPositionSeconds: audio.currentTime, playing: false });
    };
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      for (const [type, fn] of Object.entries(handlers)) audio.removeEventListener(type, fn);
      for (const type of LOGGED_EVENTS) audio.removeEventListener(type, logMain);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pagehide", handlePageHide);
      // Releasing the instance: stop and free the decoder. (StrictMode runs
      // this and re-mounts; the effect below then loads the track again.)
      unload();
      if (keeper) {
        keeper.removeEventListener("timeupdate", heartbeat);
        for (const type of ["play", "playing", "pause", "error"]) keeper.removeEventListener(type, logKeeper);
        keeper.pause();
        keeper.removeAttribute("src");
        keeper.load();
        URL.revokeObjectURL(keeperUrl);
        keeperRef.current = null;
      }
    };
  }, [play, setIntent, savePosition, unload, failTrack, handleBrowserStop, startMain, setSource]);

  // Follow the queue's current track when it changed without load().
  useEffect(() => {
    if (!track) {
      unload();
      return;
    }
    if (track.id === loadedIdRef.current) return;
    let startAt = 0;
    if (!hydratedRef.current) {
      // First track of the session: resume where the last session left off.
      hydratedRef.current = true;
      const last = getLastState();
      if (last.lastTrackId === track.id && last.lastPositionSeconds > 0) startAt = last.lastPositionSeconds;
      if (last.playing) {
        logPlayback("interrupted", `previous session ended while playing id=${last.lastTrackId} t=${Number(last.lastPositionSeconds).toFixed(1)}`);
        setInterrupted({ trackId: last.lastTrackId, position: last.lastPositionSeconds });
        saveLastState({ ...last, playing: false }); // report it once
      }
    }
    load(track, { startAt });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the track's identity, not the object
  }, [track?.id, load, unload]);

  const seek = useCallback((time) => {
    const audio = audioRef.current;
    if (!audio || loadedIdRef.current == null) return;
    audio.currentTime = time;
  }, []);

  const getCurrentTime = useCallback(() => audioRef.current?.currentTime ?? 0, []);

  const setVolume = useCallback((v) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = v;
    setVolumeState(v);
    saveSettings({ ...getSettings(), volume: v });
  }, []);

  const dismissInterrupted = useCallback(() => setInterrupted(null), []);

  return {
    audioRef, isPlaying, getCurrentTime, duration, volume, interrupted,
    play, pause, togglePlay, load, stopAtEnd, seek, setVolume, dismissInterrupted,
  };
}
