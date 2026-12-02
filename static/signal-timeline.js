(() => {
  "use strict";

  const span = 30_000;
  const maxContentWidth = 1_000_000;
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

  // times contains the retained scan timestamps in chronological order.
  function create(times, width, pausedStart = null) {
    const first = times[0], last = times.at(-1);
    if (!Number.isFinite(first) || !Number.isFinite(last)) return null;
    const maxStart = last - span;
    let minStart = Math.min(first, maxStart);
    const paused = Number.isFinite(pausedStart);
    // A window paused on an early scan may contain leading empty time. Keep it
    // in place until its last retained sample drops out of the scan history.
    if (paused && pausedStart < minStart && pausedStart + span >= first)
      minStart = pausedStart;
    const start = paused ? clamp(pausedStart, minStart, maxStart) : maxStart;
    const duration = maxStart - minStart;
    const viewportWidth = Math.max(1, Math.round(width));
    const maxScroll = Math.min(
      Math.ceil(duration / span * viewportWidth),
      Math.max(0, maxContentWidth - viewportWidth),
    );
    function toScroll(time) {
      return duration ? clamp((time - minStart) / duration, 0, 1) * maxScroll : 0;
    }
    function fromScroll(offset) {
      return maxScroll ? minStart + clamp(offset / maxScroll, 0, 1) * duration : minStart;
    }
    return {
      span, minStart, maxStart, start, end: start + span,
      contentWidth: viewportWidth + maxScroll, maxScroll, toScroll, fromScroll,
    };
  }

  function visibleSamples(samples, start, end) {
    const result = [];
    let before;
    // Use the replaced endpoint's index so linePath preserves scan gaps.
    function boundary(before, after, time, index) {
      const portion = (time - before.time) / (after.time - before.time);
      return { index, time, rssi: before.rssi + (after.rssi - before.rssi) * portion };
    }
    for (const sample of samples) {
      const connected = before && sample.index === before.index + 1;
      if (connected && before.time < start && start < sample.time)
        result.push(boundary(before, sample, start, before.index));
      if (sample.time > end) {
        if (connected && before.time < end && start < end)
          result.push(boundary(before, sample, end, sample.index));
        break;
      }
      if (sample.time >= start) result.push(sample);
      before = sample;
    }
    return result;
  }

  window.AtlasSignalTimeline = Object.freeze({ create, visibleSamples });
})();
