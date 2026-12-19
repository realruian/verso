// 弹窗只显示当前标签页的操作。原文 / 译文切换和翻译共用一个主按钮。
const $ = selector => document.querySelector(selector);
const { t, problem } = OpenTranslate;
OpenTranslate.addMessages({
  '设置': 'Settings', '网页': 'Page', '视频': 'Video', '翻译为': 'Translate to',
  '自动检测': 'Auto-detect', '显示方式': 'Display', '双语对照': 'Bilingual', '仅译文': 'Translation only',
  '网页翻译': 'Pages', '随滚动翻译': 'Translate as you scroll',
  '中文字幕': 'Chinese captions', '字幕翻译服务': 'Caption service',
  '开启后发送至': 'When on, sent to', '字幕将发送至': 'Captions sent to',
  '本地文件': 'Local file', '浏览器页面': 'Browser page',
  '自定义模型': 'Custom model', 'Google 翻译': 'Google Translate',
  '翻译中 · {done} / {total} 段': 'Translating · {done} of {total}',
  '翻译中…': 'Translating…', '翻译此页': 'Translate page', '重新翻译': 'Translate again',
  '显示原文': 'Show original', '显示译文': 'Show translation',
  '翻译完成': 'Translated', '可见内容已翻译': 'Visible text translated',
  '页面已是目标语言': 'Language matches',
  '翻译设置已更改': 'Translation settings changed',
  '有 {count} 个嵌入框架无法访问': 'Could not access {count} embedded frame(s).',
  '未能保存偏好，请重试': 'Could not save this change. Try again.',
  '暂时无法读取标签页，请重新打开扩展': 'Reopen Verso to try reading this tab again.',
  '当前页面没有可翻译的文字。': 'There is no translatable text on this page.',
  '检查翻译服务': 'Check services', '扩展详情': 'Extension details',
  '刷新页面': 'Reload page', '重试': 'Retry', '无法打开，请从扩展设置中查看。': 'Open Settings from the extension menu.',
  '{count} 段未完成。{reason}': '{count} segments could not be translated. {reason}'
});
const ui = {
  host: $('#host'), target: $('#target'), primary: $('#primary'), action: $('#action'), key: $('#key'),
  status: $('#status'), display: $('#display'), engine: $('#engine'), lazy: $('#lazy'),
  captions: $('#captions'), subtitleRow: $('#subtitle-row'), subtitle: $('#subtitle'),
  feedback: $('#feedback'), resolve: $('#resolve'), languages: $('#languages'), options: $('#page-options')
};
let tab, settings;
let blocked = '', failure = '';
let pending = null;
let mediaOnly = false;
let resolution = '';
let retryRequest;
let successTimer;
let successHidden = false;
let page = { mode: 'idle' };
const send = message => chrome.runtime.sendMessage(message).catch(error => ({ error: error.message }));

function hostLabel(url) {
  try {
    const parsed = new URL(url);
    if (/^https?:$/.test(parsed.protocol)) return parsed.hostname.replace(/^www\./, '');
    if (parsed.protocol === 'file:') return decodeURIComponent(parsed.pathname.split('/').pop() || t('本地文件'));
  } catch {}
  return t('浏览器页面');
}

function feedback() {
  if (blocked || failure) {
    const text = blocked || failure;
    if (['未能保存偏好，请重试', '暂时无法读取标签页，请重新打开扩展', '当前页面没有可翻译的文字。', '无法打开，请从扩展设置中查看。'].includes(text)) {
      return { message: t(text) };
    }
    return problem(text);
  }
  if (page.mode === 'translating') {
    return { brief: true, message: page.scope === 'full' && page.total
      ? t('翻译中 · {done} / {total} 段', { done: page.completed || 0, total: page.total }) : t('翻译中…') };
  }
  if (page.mode === 'error') {
    const { message, action } = problem(page.error || page.message);
    return { action, message: page.failed > 1 ? t('{count} 段未完成。{reason}', { count: page.failed, reason: message }) : message };
  }
  if (page.mode === 'stale') return { message: t('翻译设置已更改') };
  if (page.mode !== 'translated') return {};
  if (page.notice) return problem(page.notice);
  if (page.blockedFrames) return { message: t('有 {count} 个嵌入框架无法访问', { count: page.blockedFrames }) };
  if (successHidden) return {};
  const text = page.message === '页面已是目标语言' ? page.message :
    page.message === '已翻译可见内容，滚动时自动继续' ? '可见内容已翻译' : '翻译完成';
  return { message: t(text), success: true, brief: true };
}

function renderFeedback(starting) {
  const { message = '', action, success, brief } = starting ? {} : feedback();
  if (!success && successTimer) {
    clearTimeout(successTimer);
    successTimer = null;
  }
  if (success && !successTimer) {
    successTimer = setTimeout(() => {
      successTimer = null;
      successHidden = true;
      renderFeedback(false);
    }, 1500);
  }
  // Brief updates borrow the domain slot. A persistent error follows the controls
  // so neither its arrival nor a retry can move the button under the pointer.
  let heading = ui.host.title;
  if (brief) {
    const percent = page.scope === 'full' && page.total && !success;
    heading = percent ? t('翻译中…') + ' ' + Math.floor(100 * (page.completed || 0) / page.total) + '%' : message;
  }
  if (ui.host.textContent !== heading) ui.host.textContent = heading;
  ui.feedback.classList.toggle('visually-hidden', !!brief);
  ui.feedback.hidden = !message;
  if (ui.status.textContent !== message) ui.status.textContent = message;
  ui.status.classList.toggle('error', !!failure || (!blocked && page.mode === 'error'));
  // The main button already retries a failed page translation.
  resolution = action === 'retry' && !retryRequest ? '' : action;
  ui.resolve.hidden = !resolution;
  ui.resolve.disabled = !!pending;
  if (resolution) ui.resolve.textContent = t({ services: '检查翻译服务', access: '扩展详情', reload: '刷新页面', retry: '重试' }[resolution]);
}

function renderServices() {
  const model = OpenTranslate.models.find(item => item.id === settings.aiModel);
  const name = model?.label || t('自定义模型');
  for (const select of [ui.engine, ui.subtitle]) {
    const option = select.querySelector('[value="ai"]');
    if (option.textContent !== name) {
      option.textContent = name;
      option.title = name;
    }
    const engine = select === ui.engine ? settings.engine : settings.subtitleEngine;
    if (select.value !== engine) select.value = engine;
    select.title = select.value === 'ai' ? name : t('Google 翻译');
  }
  updateServiceIcons(settings.aiModel);
}

function render() {
  const starting = pending?.type === 'OT_START';
  const active = page.mode === 'translating' || page.mode === 'translated';
  const label = starting ? '翻译中…' : active ? '显示原文' : page.mode === 'original' ? '显示译文'
    : page.mode === 'error' || page.mode === 'stale' ? '重新翻译' : '翻译此页';
  if (ui.action.textContent !== t(label)) ui.action.textContent = t(label);
  ui.languages.hidden = ui.primary.hidden = ui.options.hidden = !!blocked || mediaOnly;
  if (blocked) ui.subtitleRow.hidden = true;
  ui.primary.setAttribute('aria-busy', String(starting));
  ui.primary.disabled = ui.target.disabled = !!(pending || blocked);
  const target = pending?.target || (page.mode !== 'idle' && page.target) || settings.target;
  if (ui.target.value !== target) ui.target.value = target;
  if (ui.display.value !== settings.display) ui.display.value = settings.display;
  ui.lazy.checked = settings.scope === 'lazy';
  if (!pending) ui.captions.checked = !!page.captions;
  ui.subtitle.disabled = !ui.captions.checked || !!pending;
  renderFeedback(starting);
}

async function refreshPage() {
  // 主框架的进度推送会替换 page。查询期间若收到新进度，丢弃旧快照。
  const before = page;
  const state = await send({ type: 'OT_GET_STATE', tabId: tab.id });
  if (page === before && state?.mode) {
    page = state;
    // Reopening a completed page should not replay its success notification.
    successHidden = state.mode === 'translated';
  }
}

function detectPage(url) {
  const { hostname, pathname, searchParams } = new URL(url);
  if (/^(?:www\.|m\.)?youtube\.com$/i.test(hostname)) {
    ui.subtitleRow.hidden = !((pathname === '/watch' && searchParams.has('v')) || /^\/(shorts|live|embed)\/[^/]+/.test(pathname));
    return;
  }
  // Only send media capabilities back to the popup. Never collect page text or track URLs.
  chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true }, func: () => {
      const type = document.contentType || '';
      if (type === 'application/pdf') return 'pdf';
      if (/^(image|audio)\//.test(type)) return 'media';
      if (type.startsWith('video/')) return 'video-only';
      for (const video of document.querySelectorAll('video')) {
        if (video.textTracks.length || video.querySelector('track') || video.closest('.video-js,.plyr,.shaka-video-container') ||
            (!video.loop && (video.controls || video.currentSrc || video.srcObject))) return 'video';
      }
      return '';
    }
  }).catch(() => []).then(frames => {
    const main = frames.find(frame => frame.frameId === 0)?.result;
    // Browser PDF viewers may forbid injection. A .pdf route can still serve HTML.
    if (main === 'pdf' || (main == null && /\.pdf$/i.test(pathname))) blocked = '暂不支持翻译 PDF';
    if (main === 'media') blocked = '当前页面没有可翻译的文字。';
    mediaOnly = main === 'video-only';
    ui.subtitleRow.hidden = !frames.some(({ result }) => result === true || result === 'video' || result === 'video-only');
    render();
  });
}

async function load() {
  const [[current], stored, commands] = await Promise.all([
    chrome.tabs.query({ active: true, currentWindow: true }), OpenTranslate.settings(), chrome.commands.getAll()
  ]);
  tab = current;
  settings = stored;
  OpenTranslate.setLocale(settings.uiLanguage);
  OpenTranslate.fillSelect(ui.target);
  OpenTranslate.localize(document);
  const url = tab?.url || '';
  blocked = tab ? OpenTranslate.restriction(url) : '没有可翻译的页面';
  if (!blocked && /^file:/i.test(url) && !(await new Promise(resolve => chrome.extension.isAllowedFileSchemeAccess(resolve)))) {
    blocked = '请在扩展详情页开启“允许访问文件网址”';
  }
  ui.host.textContent = ui.host.title = hostLabel(url);
  const keys = commands.find(command => command.name === 'toggle-translation')?.shortcut;
  ui.key.title = ui.key.textContent = blocked ? '' : keys || '';
  ui.key.hidden = !keys || !!blocked;
  if (!blocked) {
    detectPage(url);
    await refreshPage();
    if (page.captions == null && /^(?:www\.|m\.)?youtube\.com$/.test(new URL(url).hostname)) {
      const { subtitleOn } = await chrome.storage.local.get('subtitleOn');
      if (page.captions != null) return;
      page.captions = subtitleOn === true;
      // 扩展刚更新时，已经打开的 YouTube 页面没有新版脚本。点击图标后可原地恢复，
      // 沿用新开页面的工具栏配色和字幕设置，不刷新视频或申请额外的网站访问权限。
      if (/^https:\/\/(www|m)\.youtube\.com\//.test(url)) {
        const files = chrome.runtime.getManifest().content_scripts[0].js;
        chrome.scripting.executeScript({ target: { tabId: tab.id }, files }).catch(() => {});
      }
    }
  }
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (!settings || message?.type !== 'OT_PROGRESS' || !tab || sender.tab?.id !== tab.id || sender.frameId) return;
  if (message.state.mode !== 'translated' || page.mode !== 'translated') successHidden = false;
  // An unrelated progress report must not erase a failed user command.
  page = message.state;
  render();
});

async function action(type, extra = {}) {
  if (blocked || !tab || pending) return false;
  failure = '';
  retryRequest = null;
  pending = { type, tabId: tab.id, ...extra };
  const focused = document.activeElement;
  ui.captions.disabled = true;
  render();
  const result = await send(pending);
  if (!result?.ok) {
    failure = result?.error || '操作失败，请刷新网页后重试';
    if (type !== 'OT_START') retryRequest = { type, extra };
  }
  else if (type === 'OT_SET_SUBTITLES') page.captions = extra.enabled;
  else if (type === 'OT_START') page.target = extra.target;
  else if (type === 'OT_SET_MODE') await refreshPage();
  pending = null;
  ui.captions.disabled = false;
  render();
  if (focused && document.activeElement === document.body && !focused.disabled && !focused.hidden) {
    focused.focus({ preventScroll: true });
  }
  return !!result?.ok;
}

ui.resolve.addEventListener('click', async () => {
  if (pending || !resolution) return;
  try {
    if (resolution === 'retry' && retryRequest) return action(retryRequest.type, retryRequest.extra);
    if (resolution === 'services') {
      const result = await send({ type: 'OT_OPEN_SETTINGS' });
      if (!result?.ok) throw new Error();
    } else if (resolution === 'access') await chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id });
    else if (resolution === 'reload') await chrome.tabs.reload(tab.id);
    window.close();
  } catch {
    if (blocked) blocked = '无法打开，请从扩展设置中查看。';
    else failure = '无法打开，请从扩展设置中查看。';
    render();
  }
});

ui.primary.addEventListener('click', async () => {
  if (page.mode === 'idle' || page.mode === 'error' || page.mode === 'stale') {
    if (await action('OT_START', { target: ui.target.value })) window.close();
    return;
  }
  const mode = page.mode === 'original' ? 'translated' : 'original';
  await action('OT_SET_MODE', { mode });
});

async function change(key, value) {
  failure = '';
  retryRequest = null;
  try {
    await chrome.storage.local.set({ [key]: value });
    if (key === 'engine' && settings.engine !== value && page.mode !== 'idle') {
      page = { ...page, mode: 'stale', message: '翻译设置已更改' };
    }
    settings[key] = value;
    if (key === 'target' && page.mode !== 'idle') return action('OT_START', { target: value });
  } catch {
    failure = '未能保存偏好，请重试';
  }
  if (key === 'engine' || key === 'subtitleEngine') renderServices();
  render();
  return !failure;
}

ui.target.addEventListener('change', () => change('target', ui.target.value));
ui.display.addEventListener('change', () => change('display', ui.display.value));
ui.engine.addEventListener('change', () => change('engine', ui.engine.value));
ui.subtitle.addEventListener('change', () => change('subtitleEngine', ui.subtitle.value));
ui.lazy.addEventListener('change', () => change('scope', ui.lazy.checked ? 'lazy' : 'full'));
ui.captions.addEventListener('change', () => action('OT_SET_SUBTITLES', { enabled: ui.captions.checked }));
$('#settings').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
  window.close();
});
load().catch(() => {
  settings ||= OpenTranslate.defaults;
  blocked = '暂时无法读取标签页，请重新打开扩展';
}).finally(() => {
  renderServices();
  render();
  requestAnimationFrame(() => document.documentElement.classList.remove('loading'));
});
