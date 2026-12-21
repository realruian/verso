// 弹窗只显示当前标签页的操作。原文 / 译文切换和翻译共用一个主按钮。
const $ = selector => document.querySelector(selector);
const { t, problem } = Verso;
Verso.addMessages({
  '页面响应超时，请重试或刷新网页。': 'Page timed out. Try again or reload the page.',
  '设置': 'Settings', '网页': 'Page', '视频': 'Video', '翻译为': 'Translate to',
  '自动检测': 'Auto-detect', '显示方式': 'Display', '双语对照': 'Bilingual', '仅译文': 'Translation only',
  '翻译模型': 'Model', '打开翻译服务': 'Open services', '随滚动翻译': 'Translate as you scroll',
  '翻译服务': 'Service',
  '配置翻译服务': 'Set up translation', '未配置密钥': 'No API key',
  '重试失败的 1 段': 'Retry 1 section', '重试失败的 {count} 段': 'Retry {count} sections',
  '中文字幕': 'Chinese captions',
  '播放时，将视频已有的字幕译成中文。': 'Translate existing captions into Chinese as the video plays.',
  '本地文件': 'Local file', '浏览器页面': 'Browser page',
  '自定义模型': 'Custom model',
  '翻译中 · {done} / {total} 段': 'Translating · {done} of {total}',
  '翻译中…': 'Translating…', '翻译此页': 'Translate page', '重新翻译': 'Translate again',
  '显示原文': 'Show original', '显示译文': 'Show translation',
  '翻译完成': 'Translated', '当前内容已翻译': 'Visible text translated',
  '无需翻译': 'No translation needed',
  '设置已更新，重新翻译后生效。': 'Translate again to apply the new settings.',
  '有 {count} 处嵌入内容无法翻译。': 'Embedded content skipped: {count}.',
  '保存失败，请重试': 'Couldn’t save. Try again.',
  '无法读取当前页面，请重新打开 Verso。': 'Can’t read this page. Reopen Verso and try again.',
  '当前页面没有可翻译的文字。': 'No text to translate on this page.',
  '检查翻译服务': 'Check services', '扩展详情': 'Extension details',
  '刷新页面': 'Reload page', '重试': 'Retry', '无法打开，请从扩展设置中查看。': 'Open Settings from the extension menu.'
});
const ui = {
  host: $('#host'), target: $('#target'), primary: $('#primary'), action: $('#action'), key: $('#key'),
  status: $('#status'), display: $('#display'), engine: $('#engine'), lazy: $('#lazy'),
  captions: $('#captions'), subtitleRow: $('#subtitle-row'),
  feedback: $('#feedback'), resolve: $('#resolve'), languages: $('#languages'), options: $('#page-options')
};
let tab, settings;
let blocked = '', failure = '';
let pending = null;
let mediaOnly = false;
let resolution = '';
let servicePrimary = false;
let retryRequest;
let successTimer;
let successHidden = false;
let page = { mode: 'idle' };
// 这里只等页面指令的确认，正文翻译由内容脚本独立执行。
async function send(message) {
  let timer;
  try {
    return await Promise.race([
      chrome.runtime.sendMessage(message),
      new Promise(resolve => {
        timer = setTimeout(() => resolve({ error: '页面响应超时，请重试或刷新网页。' }), 8000);
      })
    ]);
  } catch (error) {
    return { error: error.message };
  } finally {
    clearTimeout(timer);
  }
}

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
    if (['页面响应超时，请重试或刷新网页。', '保存失败，请重试', '无法读取当前页面，请重新打开 Verso。', '当前页面没有可翻译的文字。', '无法打开，请从扩展设置中查看。'].includes(text)) {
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
    return { action, message: Verso.failureText(page.failed, message) };
  }
  if (page.mode === 'stale') return { message: t('设置已更新，重新翻译后生效。') };
  if (page.mode !== 'translated') return {};
  if (page.notice) return problem(page.notice);
  if (page.blockedFrames) return { message: t('有 {count} 处嵌入内容无法翻译。', { count: page.blockedFrames }) };
  if (successHidden) return {};
  const text = page.message === '页面已是目标语言' ? '无需翻译' :
    page.message === '已翻译可见内容，滚动时自动继续' ? '当前内容已翻译' : '翻译完成';
  return { message: t(text), success: true, brief: true };
}

function retryLabel() {
  if (!(page.failed > 0)) return t('重试');
  return page.failed === 1 ? t('重试失败的 1 段') : t('重试失败的 {count} 段', { count: page.failed });
}

function renderFeedback({ message = '', action, success, brief }) {
  if (!success && successTimer) {
    clearTimeout(successTimer);
    successTimer = null;
  }
  if (success && !successTimer) {
    successTimer = setTimeout(() => {
      successTimer = null;
      successHidden = true;
      render();
    }, 2000);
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
  if (servicePrimary && action === 'services') {
    resolution = settings.aiKey?.trim() && page.mode === 'error' ? 'retryPage' : '';
  }
  ui.resolve.hidden = !resolution;
  ui.resolve.disabled = !!pending;
  if (resolution) ui.resolve.textContent = resolution === 'retryPage' ? retryLabel()
    : t({ services: '检查翻译服务', access: '扩展详情', reload: '刷新页面', retry: '重试' }[resolution]);
}

function renderPageService() {
  const model = Verso.models.find(item => item.id === settings.aiModel);
  const name = model?.label || t('自定义模型');
  const configured = !!settings.aiKey?.trim();
  $('#model-label').textContent = t(configured ? '翻译模型' : '翻译服务');
  $('#model-name').textContent = configured ? name : t('未配置密钥');
  ui.engine.title = t('打开翻译服务') + ' · ' + settings.aiModel;
  updateServiceIcons(settings.aiModel);
}

function render() {
  const starting = pending?.type === 'VERSO_START';
  const active = page.mode === 'translating' || page.mode === 'translated';
  const info = starting ? {} : feedback();
  const missing = !settings.aiKey?.trim();
  // A connection problem shouldn't take away an existing translation or the original.
  servicePrimary = !blocked && !mediaOnly && !starting && !active && page.mode !== 'original' &&
    (missing || (info.action === 'services' && !retryRequest));
  const label = servicePrimary ? t(missing ? '配置翻译服务' : '检查翻译服务')
    : starting ? t('翻译中…') : active ? t('显示原文') : page.mode === 'original' ? t('显示译文')
    : page.mode === 'error' ? retryLabel() : page.mode === 'stale' ? t('重新翻译') : t('翻译此页');
  if (ui.action.textContent !== label) ui.action.textContent = label;
  ui.key.hidden = !ui.key.textContent || !!blocked || servicePrimary || (page.mode === 'error' && page.failed > 0);
  ui.primary.setAttribute('aria-describedby', ui.key.hidden ? 'status' : 'key status');
  ui.languages.hidden = ui.primary.hidden = ui.options.hidden = !!blocked || mediaOnly;
  if (blocked) ui.subtitleRow.hidden = true;
  ui.primary.setAttribute('aria-busy', String(starting || (servicePrimary && pending?.type === 'VERSO_OPEN_SETTINGS')));
  ui.primary.disabled = ui.target.disabled = !!(pending || blocked);
  ui.engine.disabled = !!pending;
  const target = pending?.target || (page.mode !== 'idle' && page.target) || settings.target;
  if (ui.target.value !== target) ui.target.value = target;
  if (ui.display.value !== settings.display) ui.display.value = settings.display;
  ui.lazy.checked = settings.scope === 'lazy';
  if (!pending) ui.captions.checked = !!page.captions;
  renderFeedback(info);
}

async function refreshPage() {
  // 后台合并的进度推送会替换 page。查询期间若收到新进度，丢弃旧快照。
  const before = page;
  const state = await send({ type: 'VERSO_GET_STATE', tabId: tab.id });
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
    chrome.tabs.query({ active: true, currentWindow: true }), Verso.settings(), chrome.commands.getAll()
  ]);
  tab = current;
  settings = stored;
  Verso.setLocale(settings.uiLanguage);
  Verso.fillSelect(ui.target);
  Verso.localize(document);
  const url = tab?.url || '';
  blocked = tab ? Verso.restriction(url) : '没有可翻译的页面';
  if (!blocked && /^file:/i.test(url) && !(await new Promise(resolve => chrome.extension.isAllowedFileSchemeAccess(resolve)))) {
    blocked = '请在扩展详情页开启“允许访问文件网址”';
  }
  ui.host.textContent = ui.host.title = hostLabel(url);
  const keys = commands.find(command => command.name === 'toggle-translation')?.shortcut;
  ui.key.title = ui.key.textContent = blocked ? '' : keys || '';
  if (!blocked) {
    detectPage(url);
    await refreshPage();
    if (page.captions == null && /^(?:www\.|m\.)?youtube\.com$/.test(new URL(url).hostname)) {
      const preference = await chrome.storage.local.get(['subtitleOn', 'subtitleEngine']);
      if (page.captions != null) return;
      page.captions = Verso.aiCaptionsEnabled(preference);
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
  if (!settings || message?.type !== 'VERSO_TAB_PROGRESS' || !tab || message.tabId !== tab.id || sender.tab) return;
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
    if (type !== 'VERSO_START') retryRequest = { type, extra };
  }
  else if (type === 'VERSO_SET_SUBTITLES') page.captions = extra.enabled;
  else if (type === 'VERSO_START') page.target = extra.target;
  else if (type === 'VERSO_SET_MODE') await refreshPage();
  pending = null;
  ui.captions.disabled = false;
  render();
  if (focused && document.activeElement === document.body && !focused.disabled && !focused.hidden) {
    focused.focus({ preventScroll: true });
  }
  return !!result?.ok;
}

async function startPage() {
  if (await action('VERSO_START', { target: ui.target.value, retryOnly: page.mode === 'error' && page.failed > 0 })) window.close();
}

async function resolveIssue(kind) {
  if (pending || !kind) return;
  try {
    if (kind === 'retryPage') return startPage();
    if (kind === 'retry' && retryRequest) return action(retryRequest.type, retryRequest.extra);
    if (kind === 'services') {
      pending = { type: 'VERSO_OPEN_SETTINGS' };
      render();
      const result = await send(pending);
      if (!result?.ok) await chrome.runtime.openOptionsPage();
      pending = null;
    } else if (kind === 'access') await chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id });
    else if (kind === 'reload') await chrome.tabs.reload(tab.id);
    window.close();
  } catch {
    pending = null;
    if (blocked) blocked = '无法打开，请从扩展设置中查看。';
    else failure = '无法打开，请从扩展设置中查看。';
    render();
  }
}
ui.resolve.addEventListener('click', () => resolveIssue(resolution));

ui.primary.addEventListener('click', async () => {
  if (servicePrimary) return resolveIssue('services');
  if (page.mode === 'idle' || page.mode === 'error' || page.mode === 'stale') {
    return startPage();
  }
  const mode = page.mode === 'original' ? 'translated' : 'original';
  await action('VERSO_SET_MODE', { mode });
});

async function change(key, value) {
  failure = '';
  retryRequest = null;
  try {
    await chrome.storage.local.set({ [key]: value });
    settings[key] = value;
    if (key === 'target' && page.mode !== 'idle' && settings.aiKey?.trim()) return action('VERSO_START', { target: value });
  } catch {
    failure = '保存失败，请重试';
  }
  render();
  return !failure;
}

ui.target.addEventListener('change', () => change('target', ui.target.value));
ui.display.addEventListener('change', () => change('display', ui.display.value));
ui.engine.addEventListener('click', () => resolveIssue('services'));
ui.lazy.addEventListener('change', () => change('scope', ui.lazy.checked ? 'lazy' : 'full'));
ui.captions.addEventListener('change', () => action('VERSO_SET_SUBTITLES', { enabled: ui.captions.checked }));
$('#settings').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
  window.close();
});
load().catch(() => {
  settings ||= Verso.defaults;
  blocked = '无法读取当前页面，请重新打开 Verso。';
}).finally(() => {
  renderPageService();
  render();
  requestAnimationFrame(() => document.documentElement.classList.remove('loading'));
});
