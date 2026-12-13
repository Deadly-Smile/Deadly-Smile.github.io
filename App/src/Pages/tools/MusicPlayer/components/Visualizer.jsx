import { useRef } from "react";
import { useVisualizer, visualizerSupported } from "../hooks/useVisualizer";
import { usePersistentState } from "../../../../Utils/usePersistentState";
import styles from "../MusicPlayer.module.css";

// Click to switch off (saves CPU/battery; playback is untouched) or back on.
export default function Visualizer({ audioRef, isPlaying, visible = true }) {
  const canvasRef = useRef(null);
  const [enabled, setEnabled] = usePersistentState("tool:music_player:visualizer", true);
  const supported = visualizerSupported();
  useVisualizer(audioRef, canvasRef, isPlaying, visible, enabled && supported);

  if (!supported) {
    // Mobile browser without captureStream(): the only way to analyse audio
    // would route it through Web Audio, which stops when the screen locks.
    return (
      <div className={`${styles.visualizerWrap} ${styles.visualizerOff}`}>
        <span>Visualizer unavailable in this browser — it would stop playback when the screen locks</span>
      </div>
    );
  }

  return (
    <div
      className={`${styles.visualizerWrap} ${enabled ? "" : styles.visualizerOff}`}
      onClick={() => setEnabled((v) => !v)}
      title={enabled ? "Click to turn the visualizer off" : "Click to turn the visualizer on"}
      role="button"
    >
      {enabled
        ? <canvas ref={canvasRef} className={styles.visualizerCanvas} />
        : <span>Visualizer off — click to turn on</span>}
    </div>
  );
}
