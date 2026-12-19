// Extension pages share a live palette. The browser action is updated independently in toolbar.js.
globalThis.VersoTheme = (() => {
  const { keys, normalize, luminance } = VersoAppearance;
  const media = matchMedia('(prefers-color-scheme: dark)');
  const root = document.documentElement;
  const listeners = new Set();
  const values = {};
  function render() {
    if (media.matches) root.dataset.theme = 'dark';
    else delete root.dataset.theme;
    const settings = normalize(values);
    const color = settings.themeColor;
    const y = luminance(color);
    root.style.setProperty('--brand', color);
    // Use the same light-background threshold as the toolbar icon.
    root.style.setProperty('--on-action', y > .30 ? '#000' : '#fff');
    root.style.setProperty('--control-thumb-on', y > .68 ? '#36373a' : '#fff');
    const lowContrast = media.matches ? y < .18 : y > .30;
    root.style.setProperty('--focus-outline', lowContrast ? 'var(--foreground)' : color);
    for (const update of listeners) update(settings, media.matches);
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
  }).catch(() => {});
  return {
    subscribe(fn) {
      listeners.add(fn);
      fn(normalize(values), media.matches);
    }
  };
})();
