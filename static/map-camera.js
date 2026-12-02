(() => {
  "use strict";

  const minScale = 0.5;
  const maxScale = 4;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  // All distances in the camera are CSS pixels relative to the stage's
  // padding box. The canvas and its DOM pins share the same positioned frame.
  function create(stage, frame, onChange) {
    let viewWidth = 0, viewHeight = 0;
    let fitWidth = 0, fitHeight = 0, scale = 1;
    let width = 0, height = 0, left = 0, top = 0;

    function position(offset, size, viewport) {
      return size <= viewport ? (viewport - size) / 2 : clamp(offset, viewport - size, 0);
    }

    function place(x, y) {
      const w = fitWidth * scale, h = fitHeight * scale;
      const l = position(x, w, viewWidth), t = position(y, h, viewHeight);
      if (width === w && height === h && left === l && top === t) return false;
      width = w;
      height = h;
      left = l;
      top = t;
      frame.style.width = width + "px";
      frame.style.height = height + "px";
      frame.style.left = left + "px";
      frame.style.top = top + "px";
      onChange();
      return true;
    }

    function centerPoint() {
      if (!width || !height) return { x: 0.5, y: 0.5 };
      return { x: (viewWidth / 2 - left) / width, y: (viewHeight / 2 - top) / height };
    }

    function fit(imageWidth, imageHeight) {
      const w = stage.clientWidth, h = stage.clientHeight;
      if (!(imageWidth > 0 && imageHeight > 0 && w > 0 && h > 28)) return;
      const center = centerPoint();
      const fitRatio = Math.min(w * 0.96 / imageWidth, (h - 28) / imageHeight);
      fitWidth = imageWidth * fitRatio;
      fitHeight = imageHeight * fitRatio;
      viewWidth = w;
      viewHeight = h;
      place(w / 2 - center.x * fitWidth * scale, h / 2 - center.y * fitHeight * scale);
    }

    function enabled() {
      return width > 0 && height > 0 && stage.clientWidth > 0 && stage.clientHeight > 28;
    }

    function zoomBy(factor, clientX, clientY) {
      if (!enabled() || !Number.isFinite(factor) || factor <= 0) return false;
      const next = clamp(scale * factor, minScale, maxScale);
      if (next === scale) return false;
      const bounds = stage.getBoundingClientRect();
      const x = Number.isFinite(clientX)
        ? clamp(clientX - bounds.left - stage.clientLeft, 0, viewWidth) : viewWidth / 2;
      const y = Number.isFinite(clientY)
        ? clamp(clientY - bounds.top - stage.clientTop, 0, viewHeight) : viewHeight / 2;
      const ratio = next / scale;
      scale = next;
      return place(x - (x - left) * ratio, y - (y - top) * ratio);
    }

    function canPan() {
      return enabled() && (width > viewWidth || height > viewHeight);
    }

    function panBy(dx, dy) {
      if (!canPan() || !Number.isFinite(dx) || !Number.isFinite(dy)) return false;
      return place(left + dx, top + dy);
    }

    function reveal(x, y) {
      if (!canPan() || !Number.isFinite(x) || !Number.isFinite(y)) return;
      const cx = left + x * width, cy = top + y * height;
      const padX = Math.min(12, viewWidth / 2), padY = Math.min(12, viewHeight / 2);
      panBy(clamp(cx, padX, viewWidth - padX) - cx, clamp(cy, padY, viewHeight - padY) - cy);
    }

    function reset() {
      scale = 1;
      return place((viewWidth - fitWidth) / 2, (viewHeight - fitHeight) / 2);
    }

    function clear() {
      viewWidth = viewHeight = fitWidth = fitHeight = 0;
      reset();
    }

    return { fit, reset, clear, zoomBy, panBy, canPan, enabled, centerPoint, reveal,
      minScale, maxScale, get scale() { return scale; } };
  }

  window.AtlasMapCamera = Object.freeze({ create });
})();
