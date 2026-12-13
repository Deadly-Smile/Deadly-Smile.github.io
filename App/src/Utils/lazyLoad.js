import { lazy } from "react";

// React.lazy for code-split pages and tools, so a visit only downloads and
// parses what it opens. That keeps the page's memory small, which matters on
// phones: Android kills the biggest background tabs first, even ones playing
// music.
//
// A tab left open across a deploy asks for chunk files the new deployment no
// longer has, and the import fails. Reload once to pick up the new build
// (the flag stops a reload loop if the chunk is missing for another reason).
const RELOAD_FLAG = "app:chunk-reload";

export function lazyLoad(importer) {
  return lazy(() =>
    importer().then(
      (module) => {
        try { sessionStorage.removeItem(RELOAD_FLAG); } catch { /* storage unavailable */ }
        return module;
      },
      (error) => {
        let reloaded = false;
        try { reloaded = sessionStorage.getItem(RELOAD_FLAG) === "1"; } catch { /* storage unavailable */ }
        if (!reloaded) {
          try { sessionStorage.setItem(RELOAD_FLAG, "1"); } catch { /* storage unavailable */ }
          window.location.reload();
          return new Promise(() => {}); // keep the fallback up until the reload
        }
        throw error;
      }
    )
  );
}
