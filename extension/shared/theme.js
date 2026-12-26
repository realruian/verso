globalThis.VersoTheme = (() => {
  const { keys, normalize, luminance } = VersoAppearance;
  const media = matchMedia('(prefers-color-scheme: dark)');
  const root = document.documentElement;
  const listeners = new Set();
  const values = {};
  function publish(fn, settings) {
    try {
      Promise.resolve(fn(settings, media.matches)).catch(() => { root.dataset.previewError = 'true'; });
    } catch { root.dataset.previewError = 'true'; }
  }
  function render() {
    if (media.matches) root.dataset.theme = 'dark';
    else delete root.dataset.theme;
    const settings = normalize(values);
    const color = settings.themeColor;
    const y = luminance(color);
    root.style.setProperty('--brand', color);
    // Preserve the chosen accent on icons and switches. For small white labels,
    // cap button luminance in linear light (4.5:1, with room for rounding).
    const light = y > .30;
    const action = !light && y > .18 ? `color-mix(in srgb-linear, ${color} ${17.7 / y}%, black)` : color;
    root.style.setProperty('--action', action);
    root.style.setProperty('--action-hover', `color-mix(in srgb, var(--action) 93%, ${light ? 'white' : 'black'})`);
    root.style.setProperty('--on-action', light ? '#000' : '#fff');
    root.style.setProperty('--control-thumb-on', light ? '#1d1d1f' : '#fff');
    const blendWithPanel = media.matches ? y < .18 : light;
    root.style.setProperty('--on-edge', blendWithPanel ? 'var(--track-edge)' : 'transparent');
    const lowContrast = media.matches ? y < .24 : y > .24;
    root.style.setProperty('--focus-outline', lowContrast ? 'var(--foreground)' : color);
    for (const update of listeners) publish(update, settings);
  }

  media.addEventListener('change', render);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !keys.some(key => key in changes)) return;
    for (const key of keys) if (key in changes) values[key] = changes[key].newValue;
    render();
  });
  render();
  chrome.storage.local.get(keys).then(stored => {
    for (const key of keys) if (!(key in values)) values[key] = stored[key];
    render();
  }).catch(() => { root.dataset.previewError = 'true'; });
  return {
    subscribe(fn) {
      listeners.add(fn);
      publish(fn, normalize(values));
    }
  };
})();
