importScripts('../shared/languages.js', '../shared/glossary.js', 'validation.js', 'transport.js', 'cache.js', 'providers.js');
importScripts('../shared/appearance.js', 'toolbar.js');

// tabId -> Map(frameId -> 内容脚本上报的状态)。Service Worker 被回收后会丢失，
// 此时向页面重新询问即可，页面才是状态的唯一来源。
const tabFrames = new Map();
const requests = new Map();

function cacheSite(sender) {
  if (sender.frameId !== 0 || sender.tab?.incognito !== false || !sender.url) return '';
  try {
    const url = new URL(sender.url);
    if (url.protocol === 'https:' && !url.port) return url.hostname;
  } catch {}
  return '';
}

async function translate(message, sender) {
  const tabId = sender.tab?.id;
  const source = sender.documentId ?? sender.frameId;
  const kind = message.kind === 'subtitle' ? 'subtitle' : 'page';
  const controller = new AbortController();
  const priority = kind === 'page' && message.prefetch === true ? { visible: false } : null;
  const job = { source, kind, id: message.requestId, controller, priority };
  if (!requests.has(tabId)) requests.set(tabId, new Set());
  const jobs = requests.get(tabId);
  jobs.add(job);
  try {
    // A partial translation belongs to one document. Never fall back to a
    // broadcast or to a frame ID that may already hold a different document.
    const onPartial = kind === 'page' && sender.documentId && Number.isInteger(tabId) &&
      Number.isSafeInteger(job.id) && message.texts?.length > 1 ? items => {
        if (controller.signal.aborted || !jobs.has(job)) return;
        chrome.tabs.sendMessage(tabId, { type: 'VERSO_PARTIAL', requestId: job.id, items },
          { documentId: source }).catch(() => {});
      } : null;
    return await VersoProviders.translate(message.texts, message.target, message.context,
      { engine: message.engine, kind, signal: controller.signal, prefetch: !!priority, priority, onPartial,
        privateTab: !!sender.tab?.incognito, cacheSite: kind === 'page' ? cacheSite(sender) : '' });
  } finally {
    jobs.delete(job);
    if (!jobs.size && requests.get(tabId) === jobs) requests.delete(tabId);
  }
}

const idle = () => ({ mode: 'idle', total: 0, completed: 0, failed: 0, target: '', message: '', blockedFrames: 0 });

function merged(tabId, liveMain) {
  const frames = new Map(tabFrames.get(tabId));
  if (liveMain) frames.set(0, liveMain);
  if (!frames.size) return idle();
  const states = [...frames.values()];
  const main = frames.get(0) || states[0];
  if (states.length === 1 || ['original', 'idle', 'stale'].includes(main.mode)) return main;
  const sum = key => states.reduce((total, state) => total + (state[key] || 0), 0);
  const current = states.find(s => s.mode === 'translating')
    || states.find(s => s.mode === 'error' && s.failed)
    || states.find(s => s.mode === 'translated' && s.message === '已翻译可见内容，滚动时自动继续')
    || states.find(s => s.mode === 'translated' && s.total) || main;
  return { ...main, mode: current.mode, message: current.message, error: current.error,
    backgroundBusy: states.some(state => state.backgroundBusy),
    total: sum('total'), completed: sum('completed'), failed: sum('failed') };
}

function forget(tabId) {
  tabFrames.delete(tabId);
  VersoToolbar.forget(tabId);
}

function updateToolbar(tabId, liveMain) {
  const state = merged(tabId, liveMain);
  // The popup listens only to this aggregate. Most of the time no popup is open.
  chrome.runtime.sendMessage({ type: 'VERSO_TAB_PROGRESS', tabId, state }).catch(() => {});
  VersoToolbar.busy(tabId, state.mode === 'translating' || !!state.backgroundBusy, state);
}

// Subframes have no toast of their own. Relay only status, never their page text.
function reportChildren(tabId) {
  const children = [...(tabFrames.get(tabId) || [])].filter(([id]) => id).map(([, state]) => state);
  const errors = children.filter(s => s.mode === 'error' && s.failed);
  chrome.tabs.sendMessage(tabId, {
    type: 'VERSO_CHILD_STATUS',
    failed: errors.reduce((n, s) => n + s.failed, 0),
    error: errors[0]?.error || errors[0]?.message || '',
    busy: children.some(s => s.mode === 'translating')
  }, { frameId: 0 }).catch(() => {});
}

function mainFrameStatus(tabId) {
  return chrome.tabs.sendMessage(tabId, { type: 'VERSO_STATUS' }, { frameId: 0 }).catch(() => null);
}

const contentFiles = chrome.runtime.getManifest().content_scripts[0].js;
const pageFiles = contentFiles.filter(file => file !== 'content/youtube.js');
async function injectWithin(target, files, milliseconds) {
  let timer;
  try {
    await Promise.race([
      chrome.scripting.executeScript({ target, files, injectImmediately: true }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Injection timed out')), milliseconds);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function inject(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const url = tab.url || '';
  const restricted = Verso.restriction(url);
  if (restricted) throw new Error(restricted);
  const files = !url || /(^|\.)youtube\.com$/.test(new URL(url).hostname) ? contentFiles : pageFiles;
  try {
    // 慢 iframe 不应挡住正文。迟到的注入由内容脚本的 alive 检查去重，
    // 只有本函数返回后才会发送一次翻译指令。
    await injectWithin({ tabId, allFrames: true }, files, 500);
  } catch {
    try {
      await injectWithin({ tabId }, files, 4000);
    } catch {
      if (/^file:/i.test(url)) throw new Error('请在扩展详情页开启“允许访问文件网址”');
      if (/\.pdf($|[?#])/i.test(url)) throw new Error('暂不支持翻译 PDF');
      throw new Error('无法访问此页面，请刷新后再试');
    }
  }
}

async function startTranslation(tabId, target, retryOnly = false) {
  const settings = await Verso.settings();
  await inject(tabId);
  return translateFrames(tabId, target, settings, retryOnly);
}

async function translateFrames(tabId, target, settings, retryOnly = false) {
  // 不带 frameId：同时发给所有已注入的框架
  await chrome.tabs.sendMessage(tabId, {
    type: 'VERSO_TRANSLATE', retryOnly,
    target: target || settings.target,
    display: settings.display,
    scope: settings.scope,
    engine: settings.engine,
    subtitleEngine: settings.subtitleEngine
  });
}

async function setMode(tabId, mode) {
  await chrome.tabs.sendMessage(tabId, { type: 'VERSO_SET_MODE', mode });
}

async function toggle(tabId) {
  const status = await tabState(tabId, true);
  if (!status || status.mode === 'idle' || (status.mode === 'error' && !status.total)) return startTranslation(tabId);
  if (status.mode === 'error' || status.mode === 'stale') return startTranslation(tabId, status.target, status.mode === 'error');
  return setMode(tabId, status.mode === 'original' ? 'translated' : 'original');
}

function fail(tabId, error) {
  tabFrames.set(tabId, new Map([[0, { ...idle(), mode: 'error', message: error.message }]]));
  updateToolbar(tabId);
}

// Replace only the throttled main-frame report. A sleeping worker may have lost
// all reports, so read existing isolated-world counters once, without reinjection.
async function tabState(tabId, requireLive = false) {
  const main = await mainFrameStatus(tabId);
  if (requireLive && !main) return null; // The shortcut must inject again after navigation.
  if (main?.hasFrames && !tabFrames.has(tabId) && !['idle', 'original', 'stale'].includes(main.mode)) {
    let timer;
    try {
      const results = await Promise.race([
        chrome.scripting.executeScript({
          target: { tabId, allFrames: true }, injectImmediately: true,
          func: () => globalThis.__verso?.status?.() || null
        }),
        new Promise(resolve => { timer = setTimeout(() => resolve([]), 250); })
      ]);
      if (results.length && !tabFrames.has(tabId)) {
        const frames = new Map([[0, main]]);
        for (const { frameId, result } of results) {
          if (frameId && result && result.mode !== 'idle') frames.set(frameId, result);
        }
        tabFrames.set(tabId, frames);
      }
    } catch {} // An inaccessible or navigating frame must not block the main page.
    finally { clearTimeout(timer); }
  }
  return merged(tabId, main);
}

const toggleId = 'toggle-translation';
function toggleFromTab(tab) {
  const tabId = tab?.id;
  if (!Number.isInteger(tabId) || tabId < 0) return;
  return toggle(tabId).catch((error) => {
    fail(tabId, error);
    // 页面里无法显示提示（浏览器内部页面等）：打开工具栏弹窗说明原因
    chrome.action?.openPopup?.(tab.windowId != null ? { windowId: tab.windowId } : {})?.catch(() => {});
  });
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== toggleId) return;
  if (tab?.id == null) [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return toggleFromTab(tab);
});

// 只操作打开菜单的标签页。即使右键点击了链接或选区，也按整页翻译处理。
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === toggleId) return toggleFromTab(tab);
});

function menuTitle(language) {
  Verso.setLocale(language);
  return Verso.locale() === 'en' ? 'Translate this page with Verso' : '用 Verso 翻译此页';
}

function updateMenu(language) {
  chrome.contextMenus.update(toggleId, { title: menuTitle(language) }, () => {
    // A freshly installed extension may still be registering the menu.
    void chrome.runtime.lastError;
  });
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.uiLanguage) updateMenu(changes.uiLanguage.newValue);
});
chrome.runtime.onStartup.addListener(async () => updateMenu((await chrome.storage.local.get('uiLanguage')).uiLanguage));
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  const { uiLanguage } = await chrome.storage.local.get('uiLanguage');
  chrome.contextMenus.create({
    id: toggleId,
    title: menuTitle(uiLanguage),
    contexts: ['page', 'frame', 'selection', 'link', 'image', 'video', 'audio'],
    documentUrlPatterns: ['https://*/*', 'http://*/*', 'file:///*']
  });

  if (reason === 'install') await openServices().catch(() => chrome.runtime.openOptionsPage());
});

// 页内状态栏切换语言时只通知已注入的框架，沿用弹窗的目标语言设置。
async function changeTarget(sender, target) {
  if (sender.frameId !== 0 || sender.tab?.id == null || !Verso.languages.some(item => item.code === target)) {
    throw new Error('无法切换目标语言');
  }
  await chrome.storage.local.set({ target });
  await translateFrames(sender.tab.id, target, await Verso.settings());
}

async function setSubtitles(tabId, enabled) {
  const settings = await Verso.settings();
  await inject(tabId);
  await chrome.tabs.sendMessage(tabId, { type: 'VERSO_SUBTITLES', enabled, subtitleEngine: settings.subtitleEngine, target: settings.target });
}

async function openServices() {
  const base = chrome.runtime.getURL('options/options.html');
  const url = base + '#services';
  const views = await chrome.runtime.getContexts({ contextTypes: ['TAB'] });
  const existing = views.find(view => view.documentUrl?.split('#')[0] === base && view.tabId >= 0);
  if (existing) {
    try {
      await chrome.tabs.update(existing.tabId, { active: true, url });
      if (existing.windowId >= 0) await chrome.windows.update(existing.windowId, { focused: true });
      return;
    } catch {} // The settings tab may have closed since the lookup.
  }
  await chrome.tabs.create({ url });
}

const actions = {
  VERSO_SET_SUBTITLES: (message) => setSubtitles(message.tabId, message.enabled),
  VERSO_START: (message) => startTranslation(message.tabId, message.target, message.retryOnly === true),
  VERSO_SET_MODE: (message) => setMode(message.tabId, message.mode)
};

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  switch (message?.type) {
    case 'VERSO_CLEAR_CACHE':
      if (sender.url?.split('#')[0] !== chrome.runtime.getURL('options/options.html')) return false;
      VersoCache.clear().then(() => reply({ ok: true }), () => reply({ ok: false }));
      return true;
    case 'VERSO_GET_STATE':
      tabState(message.tabId).then(reply);
      return true;
    case 'VERSO_TRANSLATE_TEXTS':
      translate(message, sender).then(reply, error => {
        const result = { error: error.message };
        if (message.kind === 'subtitle' && Number.isInteger(error.status)) {
          result.status = error.status;
          if (error.retryAfterMs > 0) result.retryAfterMs = error.retryAfterMs;
        }
        reply(result);
      });
      return true;
    case 'VERSO_PROMOTE':
      if (!Number.isSafeInteger(message.requestId)) return false;
      for (const job of requests.get(sender.tab?.id) || []) {
        if (!job.priority || job.priority.visible || job.id !== message.requestId ||
            job.source !== (sender.documentId ?? sender.frameId) || job.controller.signal.aborted) continue;
        job.priority.visible = true;
        job.priority.promote?.();
      }
      return false;
    case 'VERSO_CANCEL':
      for (const job of requests.get(sender.tab?.id) || []) {
        if (job.source !== (sender.documentId ?? sender.frameId) || job.kind !== message.kind) continue;
        if (message.requestId == null || job.id === message.requestId) job.controller.abort();
      }
      return false;
    case 'VERSO_TEST_AI':
      VersoProviders.testAI(message.config)
        .then(reply, (error) => reply({ error: error.message }));
      return true;
    case 'VERSO_OPEN_SETTINGS':
      openServices()
        .then(() => reply({ ok: true }), () => reply({ ok: false }));
      return true;
    case 'VERSO_PROGRESS': {
      const tabId = sender.tab?.id;
      if (tabId == null) return false;
      if (message.state.mode === 'idle') {
        const frames = tabFrames.get(tabId);
        frames?.delete(sender.frameId || 0);
        if (!frames?.size) tabFrames.delete(tabId);
        updateToolbar(tabId, sender.frameId ? null : message.state);
        if (sender.frameId) reportChildren(tabId);
        return false;
      }
      if (!tabFrames.has(tabId)) tabFrames.set(tabId, new Map());
      tabFrames.get(tabId).set(sender.frameId || 0, message.state);
      updateToolbar(tabId);
      if (sender.frameId) reportChildren(tabId);
      return false;
    }
    case 'VERSO_RETRY_FRAMES':
      if (sender.frameId !== 0 || sender.tab?.id == null) return false;
      chrome.tabs.sendMessage(sender.tab.id, { type: 'VERSO_TRANSLATE', target: message.target, retryOnly: true })
        .then(() => reply({ ok: true }), () => reply({ ok: false }));
      return true;
    case 'VERSO_CHANGE_TARGET':
      changeTarget(sender, message.target).then(() => reply({ ok: true }), (error) => reply({ error: error.message }));
      return true;
    case 'VERSO_SET_SUBTITLES':
    case 'VERSO_START':
    case 'VERSO_SET_MODE':
      actions[message.type](message).then(
        () => reply({ ok: true }),
        (error) => {
          fail(message.tabId, error);
          reply({ error: error.message });
        }
      );
      return true;
    default:
      return false;
  }
});

chrome.tabs.onRemoved.addListener(tabId => {
  for (const job of requests.get(tabId) || []) job.controller.abort();
  requests.delete(tabId);
  forget(tabId);
});
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading') forget(tabId);
});
