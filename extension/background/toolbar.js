(() => {
  const { keys, normalize, draw } = VersoAppearance;
  const url = 'offscreen/scheme.html';
  const documentUrl = chrome.runtime.getURL(url);

  const failed = () => globalThis.VersoTransport?.diagnose('icon');
  const sizes = [16, 20, 24, 32, 48];
  const frames = new Map();
  const tabs = new Map();
  let settings = normalize({});
  let systemIsDark = false;

  // Chrome keeps a per-tab override after the worker sleeps. Remember only its
  // tab ID and optional theater tone, so future theme changes reach it too.
  const restored = (async () => {
    const saved = await chrome.storage.session?.get('toolbarTabs');
    for (const [id, dark] of saved?.toolbarTabs || []) tabs.set(id, { dark, step: null });
  })().catch(failed);

  function remember() {
    const toolbarTabs = Array.from(tabs, ([id, state]) => [id, state.dark]);
    chrome.storage.session?.set({ toolbarTabs }).catch(failed);
  }

  function illuminate(base, step, appearance) {
    const result = structuredClone(base);
    const tile = appearance.toolbarBackground && appearance.themeColor.slice(1).match(/../g).map(v => parseInt(v, 16));
    const levels = [0, 1, 2].map(ray => .52 + .16 * Math.max(0, Math.min(3, step + 1 - ray * 3)));
    for (const size of sizes) {
      const { data } = result[size];
      // The optical center of the three rays is 3% above the canvas center.
      const lower = Math.round(size * .47);
      for (let row = 0; row < size; row++) {
        for (let x = 0; x < size; x++) {
          const i = (row * size + x) * 4;
          if (!data[i + 3]) continue;
          const amount = levels[row >= lower ? 2 : x < size / 2 ? 0 : 1];
          if (tile) {
            for (let c = 0; c < 3; c++) data[i + c] = tile[c] + amount * (data[i + c] - tile[c]);
          } else data[i + 3] *= amount;
        }
      }
    }
    return result;
  }

  function frame(dark, step) {
    const key = step + (dark ? 8 : 0);
    if (!frames.has(key)) {
      const appearance = settings;
      const image = step ? frame(dark, 0).then(base => illuminate(base, step, appearance))
        : Promise.all(sizes.map(async size => [size, await draw(size, appearance, dark)])).then(Object.fromEntries);
      frames.set(key, image.catch(error => {
        if (settings === appearance) frames.delete(key);
        throw error;
      }));
    }
    return frames.get(key);
  }

  async function paint(tabId, state) {
    const appearance = settings;
    const dark = !settings.toolbarBackground && settings.toolbarTone === 'auto' && (state?.dark ?? systemIsDark);
    const imageData = await frame(dark, state?.step || 0);
    if (settings !== appearance || (state && tabs.get(tabId) !== state)) return;
    return chrome.action.setIcon(state ? { tabId, imageData } : { imageData });
  }

  async function update(tabId, changes) {
    await restored;
    const last = tabs.get(tabId);
    if (!last && !changes.step && changes.dark == null) return;
    const state = { dark: null, step: 0, ...last, ...changes };
    if (!last?.retry && last?.dark === state.dark && last.step === state.step) return;
    state.retry = false;
    tabs.set(tabId, state);
    if (last?.dark !== state.dark) remember();
    await pending;
    if (tabs.get(tabId) === state) await paint(tabId, state).catch(() => { state.retry = true; failed(); }); // The tab can close during rendering.
  }

  globalThis.VersoToolbar = {
    busy(tabId, active, { total, completed = 0, failed = 0, reducedMotion } = {}) {
      // Seven static progress states plus the original mark. No animation
      // timer, redraw on duplicate reports, or background work between batches.
      const progress = total > 0 ? (completed + failed) / total : 0;
      const step = active && !reducedMotion ? 1 + Math.min(6, Math.floor(progress * 7)) : 0;
      return update(tabId, { step });
    },
    async forget(tabId) {
      await restored;
      if (tabs.delete(tabId)) remember();
    }
  };

  // A worker has no matchMedia. Only keep a listener while the icon needs it.
  async function systemDark(watch) {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [documentUrl] });
    if (!watch) {
      if (contexts.length) await chrome.offscreen.closeDocument();
      return false;
    }
    if (!contexts.length) {
      await chrome.offscreen.createDocument({
        url, reasons: ['MATCH_MEDIA'],
        justification: '跟随系统深浅外观切换无底色工具栏图标'
      });
    }
    return chrome.runtime.sendMessage({ type: 'VERSO_READ_SCHEME' });
  }

  // Serialize document creation/closure and discard superseded color changes.
  let revision = 0;
  let pending = restored;
  function refresh(repaintTabs = true) {
    const id = ++revision;
    pending = pending.then(async () => {
      if (id !== revision) return;
      const next = normalize(await chrome.storage.local.get(keys));
      const watch = !next.toolbarBackground && next.toolbarTone === 'auto';
      const dark = await systemDark(watch).catch(() => false);
      if (id !== revision) return;
      settings = next;
      systemIsDark = dark;
      frames.clear();
      await paint();
      if (repaintTabs && id === revision) {
        await Promise.all(Array.from(tabs, ([id, state]) => paint(id, state).catch(() => { state.retry = true; failed(); })));
      }
    }).catch(error => failed());
    return pending;
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && keys.some(key => key in changes)) refresh();
  });
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.id !== chrome.runtime.id) return;
    if (sender.url === documentUrl && message?.type === 'VERSO_SCHEME_CHANGED') refresh();
    // Aside can tint the toolbar independently for a YouTube theater tab.
    if (message?.type !== 'VERSO_TOOLBAR_SURFACE' || typeof message.dark !== 'boolean' ||
        sender.frameId !== 0 || sender.tab?.id == null ||
        !/^https:\/\/(www|m)\.youtube\.com\//.test(sender.url)) return;
    update(sender.tab.id, { dark: message.dark });
  });
  chrome.runtime.onStartup.addListener(refresh);
  refresh(false);
})();
