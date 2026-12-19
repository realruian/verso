(() => {
  const { keys, normalize, draw } = VersoAppearance;
  const url = 'offscreen/scheme.html';
  const documentUrl = chrome.runtime.getURL(url);

  async function paint(settings, dark, tabId) {
    const sizes = [16, 20, 24, 32, 48];
    const entries = await Promise.all(sizes.map(async size => [size, await draw(size, settings, dark)]));
    const imageData = Object.fromEntries(entries);
    return chrome.action.setIcon(tabId == null ? { imageData } : { tabId, imageData });
  }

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
    return chrome.runtime.sendMessage({ type: 'OT_READ_SCHEME' });
  }

  // Serialize document creation/closure and discard superseded color changes.
  let revision = 0;
  let pending = Promise.resolve();
  function refresh() {
    const id = ++revision;
    pending = pending.then(async () => {
      if (id !== revision) return;
      const settings = normalize(await chrome.storage.local.get(keys));
      const watch = !settings.toolbarBackground && settings.toolbarTone === 'auto';
      const dark = await systemDark(watch).catch(() => false);
      if (id !== revision) return;
      await paint(settings, dark);
    }).catch(error => console.warn('Verso 工具栏图标更新失败', error.message));
    return pending;
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && keys.some(key => key in changes)) refresh();
  });
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.url === documentUrl && message?.type === 'OT_SCHEME_CHANGED') refresh();
    // Aside can tint the toolbar independently for a YouTube theater tab.
    if (message?.type !== 'OT_TOOLBAR_SURFACE' || typeof message.dark !== 'boolean' ||
        sender.frameId !== 0 || sender.tab?.id == null ||
        !/^https:\/\/(www|m)\.youtube\.com\//.test(sender.url)) return;
    pending = pending.then(async () => {
      const settings = normalize(await chrome.storage.local.get(keys));
      await paint(settings, message.dark, sender.tab.id);
    }).catch(() => {}); // A tab can close while the worker is waking up.
  });
  chrome.runtime.onStartup.addListener(refresh);
  refresh();
})();
