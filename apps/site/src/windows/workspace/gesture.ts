// SPDX-License-Identifier: MIT
export let cancelDrag: (() => void) | undefined;

// Keep pointer capture on a stable element, even if a title disappears or
// a divider gets rebuilt. Native clicks still work below the drag threshold.
export function gesture(
  main: HTMLElement,
  focus: HTMLElement | undefined,
  e: PointerEvent,
  begin: () => { move: (ev: PointerEvent) => void; end: (commit: boolean) => void },
  threshold = 5,
) {
  if (e.button !== 0 || !e.isPrimary || cancelDrag) return;
  const handle = e.currentTarget as HTMLElement;
  const source = handle.isConnected ? handle : main;
  // Firefox otherwise keeps sending Escape to the guest during capture.
  // Let the native mouse down focus the grip without adding a tab stop.
  if (source.tabIndex < 0) source.tabIndex = -1;
  const pointer = e.pointerId;
  let session: ReturnType<typeof begin> | undefined;
  const listeners = new AbortController();
  const options = { signal: listeners.signal, capture: true };
  function finish(commit = false) {
    if (listeners.signal.aborted) return;
    listeners.abort();
    cancelDrag = undefined;
    if (main.hasPointerCapture(pointer)) main.releasePointerCapture(pointer);
    if (!session) return;
    const stop = (ev: MouseEvent) => {
      if (ev.detail) ev.stopImmediatePropagation();
    };
    const clear = () => document.removeEventListener("click", stop, true);
    document.addEventListener("click", stop, true);
    if (commit) setTimeout(clear, 0);
    else document.addEventListener("pointerdown", clear, { capture: true, once: true });
    session.end(commit);
  }
  cancelDrag = () => finish();
  source.setPointerCapture(pointer);
  window.addEventListener(
    "pointermove",
    (ev) => {
      if (ev.pointerId !== pointer) return;
      if (!session) {
        if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < threshold) return;
        main.setPointerCapture(pointer);
        (handle instanceof HTMLButtonElement ? handle : focus)?.focus({
          preventScroll: true,
        });
        session = begin();
      }
      session.move(ev);
    },
    options,
  );
  window.addEventListener(
    "pointerup",
    (ev) => {
      if (ev.pointerId === pointer) finish(true);
    },
    options,
  );
  window.addEventListener(
    "pointercancel",
    (ev) => {
      if (ev.pointerId === pointer) finish();
    },
    options,
  );
  window.addEventListener(
    "lostpointercapture",
    (ev) => {
      if (ev.pointerId === pointer && !main.hasPointerCapture(pointer)) finish();
    },
    options,
  );
}
