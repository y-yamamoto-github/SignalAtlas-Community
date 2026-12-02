(() => {
  const paths = {
    map: '<path d="m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16m6-14v16"/>',
    list: '<rect x="3.5" y="4" width="17" height="16" rx="2"/><path d="M8 9h.01M8 15h.01M12 9h5m-5 6h5"/>',
    download:
      '<path d="M12 3v11m-4-4 4 4 4-4M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    chevron: '<path d="m6 9 6 6 6-6"/>',
    floor: '<path d="M3 3h18v18H3zm0 9h7m0-9v12m4-2h7m-7 0v8"/>',
    layers: '<path d="m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
    signal: '<path d="M4 19v-3m5 3v-7m5 7V8m5 11V4"/>',
    activity: '<path d="M2 12h4l3-7 5 14 3-7h5"/>',
    pin: '<path d="M20 10c0 5.4-8 11-8 11s-8-5.6-8-11a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
    pointer: '<path d="m4 3 15 9-7 1.5L9 20z"/>',
    arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
    "up-right": '<path d="m5 17 13-13m-8 0h8v8"/>',
    "down-right": '<path d="m5 7 13 13m-8 0h8v-8"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9a2.6 2.6 0 0 1 5 .7c0 2.1-2.7 2.5-2.7 4M12 17h.01"/>',
    image:
      '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 6-6 4 4 3-3 5 5"/>',
    archive: '<path d="M4 8h16v12H4zM3 4h18v4H3zm6 9h6"/>',
    expand: '<path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/>',
    cross:
      '<circle cx="12" cy="12" r="6"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4"/>',
    x: '<path d="m6 6 12 12M18 6 6 18"/>',
    wifi: '<path d="M2 8a16 16 0 0 1 20 0M5.5 12a10.5 10.5 0 0 1 13 0M9 16a5 5 0 0 1 6 0M12 20h.01"/>',
    alert: '<path d="m12 2 10 10-10 10L2 12zM12 8v5m0 3h.01"/>',
    restore: '<path d="M3 12a9 9 0 1 1 3 7M3 5v7h7"/>',
    edit: '<path d="m14 5 5 5M4 20l4-1 12-12a2 2 0 0 0-4-4L4 15z"/>',
    folder: '<path d="M3 6h7l2 2h9v11H3z"/>',
  };
  window.icon = (name) =>
    '<svg aria-hidden="true" class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">' +
    (paths[name] || "") +
    "</svg>";
  document.querySelectorAll("i[data-icon]").forEach((el) => {
    el.innerHTML = window.icon(el.dataset.icon);
  });
})();
