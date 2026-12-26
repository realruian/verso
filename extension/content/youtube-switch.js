globalThis.VersoYouTubeSwitch = page => {
  const { ui, subtitles, toast, send, reducedMotion, shutdown } = page;
  ui.addMessages({
    '字幕偏好读取失败，已停用。请重新开启。': 'Could not read caption settings. Captions are off. Turn them on to retry.',
    'Verso 中文字幕': 'Verso Chinese captions'
  });
  const preference = {};
  const enabled = () => ui.aiCaptionsEnabled(preference);
  let button = null;
  let icon = null;
  let destroyed = false;
  let toolbarBackground = true;
  let toolbarTone = 'auto';
  let lastSurface;
  const keys = ['subtitleOn', 'target', 'subtitleEngine', 'toolbarBackground', 'toolbarTone'];
  let pending = {}; // 首次读取期间的指令和设置变更优先于迟到的快照

  function syncToolbar(force = false) {
    const auto = !toolbarBackground && toolbarTone === 'auto';
    if (!auto && lastSurface === undefined) return;
    if (document.hidden && !force) return;
    const dark = auto && (document.documentElement?.hasAttribute('dark') ||
      (location.pathname === '/watch' && !!document.querySelector('ytd-watch-flexy[theater]:not([hidden])')));
    if (force || lastSurface !== dark) {
      // 设置切回彩色或指定颜色时，也必须重新绘制已有的标签页专属图标。
      lastSurface = dark;
      send({ type: 'VERSO_TOOLBAR_SURFACE', dark }).catch(() => { if (lastSurface === dark) lastSurface = undefined; });
    }
  }

  const defaultTarget = () => {
    const ui = (chrome.i18n?.getUILanguage?.() || 'zh-CN').toLowerCase();
    return ui.startsWith('zh') ? (/tw|hk|mo|hant/.test(ui) ? 'zh-TW' : 'zh-CN') : ui.split('-')[0];
  };

  function render() {
    if (!button) return;
    const visible = subtitles.isVisible();
    button.setAttribute('aria-label', ui.t('Verso 中文字幕'));
    button.setAttribute('aria-pressed', String(visible));
    button.title = 'Verso · ' + ui.captionLabel(visible ? subtitles.status?.() || 'detecting' : 'off');
    icon.style.opacity = visible ? '1' : '.4';
    icon.style.transition = reducedMotion?.matches ? 'none' : 'opacity 120ms ease';
  }

  function build() {
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'ytp-button';
    button.setAttribute('data-verso-ignore', '');
    button.setAttribute('translate', 'no');
    button.setAttribute('data-verso-captions', 'owned');
    button.addEventListener('verso-retire', destroy, { once: true });
    icon = VersoIcon.mark(26, VersoIcon.markPNG);
    icon.style.cssText = 'display:block;width:26px;height:26px;margin:0;padding:0;pointer-events:none;filter:brightness(0) invert(1)';
    const holder = document.createElement('div');
    holder.style.cssText = 'display:grid;place-items:center;height:100%';
    holder.append(icon);
    button.append(holder);
    button.addEventListener('focus', () => {
      if (button.matches(':focus-visible')) {
        holder.style.outline = '2px solid currentColor';
        holder.style.outlineOffset = '-3px';
      }
    });
    button.addEventListener('blur', () => { holder.style.outline = ''; });
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!event.isTrusted || destroyed || !button.isConnected) return;
      set(!(intent ?? subtitles.isVisible()));
    });
  }

  const controls = new MutationObserver(place);
  const surface = new MutationObserver(() => syncToolbar());
  const discovery = new MutationObserver(records => {
    for (const change of records) {
      for (const node of change.addedNodes) {
        if (node.nodeType === 1 && (node.matches(selectors) || node.querySelector(selectors))) return connect();
      }
    }
  });
  const selectors = '.ytp-subtitles-button,ytd-watch-flexy';
  let bar, flexy, searchTimer;

  function connect() {
    if (destroyed) return;
    if (!chrome.runtime?.id) return shutdown(false);
    flexy = document.querySelector('ytd-watch-flexy');
    surface.disconnect();
    if (document.documentElement) surface.observe(document.documentElement, { attributes: true, attributeFilter: ['dark'] });
    if (flexy) surface.observe(flexy, { attributes: true, attributeFilter: ['theater', 'hidden'] });
    syncToolbar();
    place(true);
  }

  function stopSearch() {
    clearTimeout(searchTimer);
    discovery.disconnect();
  }

  function place(reconnect) {
    if (destroyed) return;
    if (!chrome.runtime?.id) return shutdown(false);
    if (flexy && !flexy.isConnected && reconnect !== true) return connect();
    const cc = subtitles.player()?.querySelector('.ytp-subtitles-button');
    const next = cc?.parentElement;
    if (reconnect === true || bar !== next || !bar || !bar.isConnected) {
      controls.disconnect();
      stopSearch();
      bar = next;
      // 只监听控制栏和它的祖先链。缺少播放器时才在文档中寻找新控制栏。
      for (let node = bar; node; node = node.parentElement) controls.observe(node, { childList: true });
      if (!bar || (!flexy && location.pathname === '/watch')) {
        if (document.documentElement) {
          discovery.observe(document.documentElement, { childList: true, subtree: true });
          searchTimer = setTimeout(stopSearch, 10000);
        }
      }
    }
    if (!bar) return button?.remove();
    if (!button) build();
    for (const node of [...bar.children]) {
      if (node === button || node === cc || node.localName !== 'button') continue;
      const owner = node.getAttribute('data-verso-captions');
      if (owner === 'owned') {
        node.dispatchEvent(new Event('verso-retire'));
        node.remove();
      } else if (owner != null || (node.className?.split(' ').includes('ytp-button') &&
          node.getAttribute('aria-label') === 'Verso 中文字幕')) {
        // 旧版定时器仍会把按钮移到 CC 前，保留隐藏节点让其停止争抢位置。
        node.style.display = 'none';
        node.disabled = true;
      }
    }
    let sibling = button.nextElementSibling;
    while (sibling?.disabled && sibling.style.display === 'none') sibling = sibling.nextElementSibling;
    if (sibling === cc) return;
    bar.insertBefore(button, cc);
    render();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    controls.disconnect();
    stopSearch();
    surface.disconnect();
    for (const name of events) document.removeEventListener(name, connect, true);
    button?.remove();
  }
  const events = ['yt-navigate-finish', 'yt-player-updated', 'visibilitychange', 'fullscreenchange', 'loadedmetadata'];

  let revision = 0, intent;
  async function set(value) {
    const on = value === true;
    const mine = ++revision;
    intent = on;
    if (pending) pending.subtitleOn = false;
    if (!on) {
      preference.subtitleOn = false;
      if (subtitles.isVisible()) subtitles.hide();
      render();
    }
    const result = await send({ type: 'VERSO_SAVE_SUBTITLE', enabled: on }).catch(() => null);
    if (destroyed || mine !== revision) return { ok: false, active: false };
    intent = undefined;
    const saved = result?.persisted === true && result.active === on;
    preference.subtitleOn = saved && on;
    preference.subtitleEngine = 'ai';
    if (pending) Object.assign(pending, preference, { paused: false });
    if (saved && on) {
      if (!page.target) page.target = defaultTarget();
      if (!subtitles.isVisible()) subtitles.start({ subtitleEngine: 'ai' });
    } else if (subtitles.isVisible()) subtitles.hide();
    render();
    if (!saved) toast.show('stopped', 'caption');
    else if (!on) toast.show('已关闭中文字幕', 'done');
    else if (!subtitles.status || ['waiting', 'detecting', 'native'].includes(subtitles.status())) {
      toast.show(subtitles.status?.() || 'detecting', 'caption');
    }
    return saved ? result : { ok: false, active: false, persisted: false, error: '未能保存字幕' };
  }

  (async () => {
    let stored = await send({ type: 'VERSO_GET_PREFERENCES' }).catch(() => null);
    if (!stored || stored.error) {
      stored = { subtitleOn: false };
      if (!destroyed && !revision) toast.show('字幕偏好读取失败，已停用。请重新开启。', 'done');
    }
    if (destroyed) return;
    const settings = { ...stored, ...pending };
    pending = null;
    toolbarBackground = settings.toolbarBackground !== false;
    toolbarTone = settings.toolbarTone || 'auto';
    preference.subtitleOn = settings.subtitleOn;
    preference.subtitleEngine = settings.subtitleEngine;
    if (!page.target) page.target = settings.target || defaultTarget();
    if (enabled() && !settings.paused && !subtitles.isVisible()) subtitles.start({ subtitleEngine: 'ai' });
    for (const name of events) document.addEventListener(name, connect, true);
    connect();
  })();

  function onSettings(changes, area) {
    if (area !== 'local' || destroyed) return;
    if (intent !== undefined) {
      changes = { ...changes };
      delete changes.subtitleOn;
      delete changes.subtitleEngine;
    }
    if (pending) {
      for (const key of keys) if (changes[key]) pending[key] = changes[key].newValue;
      return;
    }
    if (changes.toolbarBackground || changes.toolbarTone || changes.themeColor) {
      if (changes.toolbarBackground) toolbarBackground = changes.toolbarBackground.newValue !== false;
      if (changes.toolbarTone) toolbarTone = changes.toolbarTone.newValue || 'auto';
      syncToolbar(true);
    }
    if (changes.target?.newValue && page.mode === 'idle') page.target = changes.target.newValue;
    const wasEnabled = enabled();
    if (changes.subtitleOn) preference.subtitleOn = changes.subtitleOn.newValue;
    if (changes.subtitleEngine) preference.subtitleEngine = changes.subtitleEngine.newValue;
    if (wasEnabled !== enabled()) {
      if (enabled()) subtitles.start({ subtitleEngine: 'ai', paused: page.mode === 'original' });
      else subtitles.hide();
      render();
    }
  }

  return {
    set,
    onSettings,
    render,
    pause() {
      if (pending) pending.paused = true;
      subtitles.pause();
      render();
    },
    resume() {
      // Resuming page translation is not a change to the saved caption service.
      if (pending) {
        pending.paused = false;
        return;
      }
      if (enabled()) subtitles.start({ subtitleEngine: 'ai' });
      render();
    },
    destroy
  };
};
