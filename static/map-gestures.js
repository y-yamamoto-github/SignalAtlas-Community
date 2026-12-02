(() => {
  "use strict";

  function bind(stage, camera) {
    const pointers = new Map();
    const activeListener = { passive: false };
    let nativeScale = null;
    let dragged = false;
    let suppressClick = false;

    function onMap(event) {
      return camera.enabled() && !event.target.closest(".map-zoom-controls");
    }

    function reset() {
      pointers.clear();
      nativeScale = null;
      dragged = false;
      stage.classList.remove("is-panning");
    }

    stage.addEventListener("wheel", (event) => {
      if (!onMap(event)) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1;
      if (event.ctrlKey) {
        // Chromium and Firefox report trackpad pinches as Ctrl+wheel.
        event.preventDefault();
        if (nativeScale !== null || pointers.size >= 2) return;
        const delta = Math.max(-300, Math.min(300, event.deltaY * unit));
        camera.zoomBy(Math.exp(-delta / 100), event.clientX, event.clientY);
      } else if (camera.canPan() && camera.panBy(-event.deltaX * unit, -event.deltaY * unit)) {
        event.preventDefault();
      }
    }, activeListener);

    // Safari and WKWebView deliver cumulative scale from the start of a pinch.
    stage.addEventListener("gesturestart", (event) => {
      if (!onMap(event)) return;
      event.preventDefault();
      nativeScale = event.scale > 0 ? event.scale : 1;
      suppressClick = true;
    }, activeListener);
    stage.addEventListener("gesturechange", (event) => {
      if (nativeScale === null || !onMap(event)) return;
      event.preventDefault();
      if (!(event.scale > 0) || !Number.isFinite(event.scale)) return;
      const factor = event.scale / nativeScale;
      nativeScale = event.scale;
      // On touchscreens WebKit can send gesture and pointer events together.
      if (pointers.size || factor === 1) return;
      const { clientX: x, clientY: y } = event;
      const rect = stage.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)
        camera.zoomBy(factor, x, y);
      else camera.zoomBy(factor);
    }, activeListener);
    stage.addEventListener("gestureend", (event) => {
      if (nativeScale !== null) event.preventDefault();
      nativeScale = null;
    }, activeListener);

    stage.addEventListener("pointerdown", (event) => {
      if (!onMap(event) || event.button !== 0 || pointers.size >= 2) return;
      if (pointers.size && (event.pointerType !== "touch" || !pointers.values().next().value.touch))
        return;
      const { clientX: x, clientY: y } = event;
      if (!pointers.size) {
        dragged = false;
        suppressClick = false;
      } else {
        dragged = true;
        suppressClick = true;
      }
      pointers.set(event.pointerId, { x, y, startX: x, startY: y, touch: event.pointerType === "touch" });
      // Capturing on the pressed element keeps ordinary pin clicks targeted at that pin.
      if (event.isTrusted) event.target.setPointerCapture(event.pointerId);
    });

    stage.addEventListener("pointermove", (event) => {
      const point = pointers.get(event.pointerId);
      if (!point || !camera.enabled()) return;
      const { clientX: x, clientY: y } = event;
      const dx = x - point.x, dy = y - point.y;
      if (pointers.size === 2) {
        const [first, second] = pointers.values();
        const other = point === first ? second : first;
        const before = Math.hypot(point.x - other.x, point.y - other.y);
        const after = Math.hypot(x - other.x, y - other.y);
        if (before > 1 && after > 1) {
          camera.zoomBy(after / before, (point.x + other.x) / 2, (point.y + other.y) / 2);
        }
        camera.panBy(dx / 2, dy / 2);
      } else {
        if (!dragged && Math.hypot(x - point.startX, y - point.startY) < 5) return;
        dragged = true;
        suppressClick = true;
        if (camera.canPan()) {
          stage.classList.add("is-panning");
          camera.panBy(dx, dy);
        }
      }
      point.x = x;
      point.y = y;
      event.preventDefault();
    }, activeListener);

    function finishPointer(event) {
      if (!pointers.delete(event.pointerId)) return;
      if (event.type === "pointercancel") suppressClick = true;
      if (!pointers.size) {
        dragged = false;
        stage.classList.remove("is-panning");
      }
    }
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
      stage.addEventListener(type, finishPointer);
    stage.addEventListener("click", (event) => {
      // Real subsequent taps start a new pointerdown. Keyboard activation has detail 0.
      if (!suppressClick || event.detail === 0 || event.target.closest(".map-zoom-controls")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
    window.addEventListener("blur", reset);
    return reset;
  }

  window.AtlasMapGestures = Object.freeze({ bind });
})();
