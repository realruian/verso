// 弹窗只显示当前标签页的操作。原文 / 译文切换和翻译共用一个主按钮。
const $ = selector => document.querySelector(selector);
const ui = {
  host: $('#host'), target: $('#target'), primary: $('#primary'), action: $('#action'), key: $('#key'),
  status: $('#status'), display: $('#display'), engine: $('#engine'), lazy: $('#lazy'),
  captions: $('#captions'), subtitleRow: $('#subtitle-row'), subtitleChoice: $('#subtitle-choice'), subtitle: $('#subtitle')
};
let tab, settings;
let blocked = '', failure = '';
let pending = null;
let page = { mode: 'idle' };
const send = message => chrome.runtime.sendMessage(message).catch(error => ({ error: error.message }));

function hostLabel(url) {
  try {
    const parsed = new URL(url);
    if (/^https?:$/.test(parsed.protocol)) return parsed.hostname.replace(/^www\./, '');
    if (parsed.protocol === 'file:') return decodeURIComponent(parsed.pathname.split('/').pop() || '本地文件');
  } catch {}
  return '浏览器页面';
}

function statusText() {
  if (blocked || failure) return blocked || failure;
  if (page.mode === 'translating') {
    return page.scope === 'full' && page.total
      ? `翻译中 · ${page.completed || 0} / ${page.total} 段` : '翻译中…';
  }
  if (page.mode === 'original') return '';
  // 只缩短常规完成提示。部分段落失败或服务降级时保留原始说明。
  if (page.message === '整页翻译完成') return '翻译完成';
  if (page.message === '已翻译可见内容，滚动时自动继续') return '可见内容已翻译';
  return page.message || '';
}

function renderServices() {
  const model = OpenTranslate.models.find(item => item.id === settings.aiModel);
  const name = model?.label || '自定义模型';
  for (const select of [ui.engine, ui.subtitle]) {
    const option = select.querySelector('[value="ai"]');
    if (option.textContent !== name) {
      option.textContent = name;
      option.title = name;
    }
    const engine = select === ui.engine ? settings.engine : settings.subtitleEngine;
    if (select.value !== engine) select.value = engine;
    select.title = select.value === 'ai' ? name : 'Google 翻译';
  }
  updateServiceIcons(settings.aiModel);
}

function render() {
  const starting = pending?.type === 'OT_START';
  const active = page.mode === 'translating' || page.mode === 'translated';
  const label = starting ? '翻译中…' : active ? '显示原文' : page.mode === 'original' ? '显示译文'
    : page.mode === 'error' || page.mode === 'stale' ? '重新翻译' : '翻译此页';
  if (ui.action.textContent !== label) ui.action.textContent = label;
  ui.primary.setAttribute('aria-busy', String(starting));
  ui.primary.disabled = ui.target.disabled = !!(pending || blocked);
  const target = pending?.target || (page.mode !== 'idle' && page.target) || settings.target;
  if (ui.target.value !== target) ui.target.value = target;
  if (ui.display.value !== settings.display) ui.display.value = settings.display;
  ui.lazy.checked = settings.scope === 'lazy';
  if (!pending) ui.captions.checked = !!page.captions;
  ui.subtitleChoice.hidden = !ui.captions.checked;
  const text = starting ? '' : statusText();
  if (ui.status.textContent !== text) ui.status.textContent = text;
  ui.status.classList.toggle('error', !!failure || page.mode === 'error');
  ui.status.hidden = !text;
}

async function refreshPage() {
  // 主框架的进度推送会替换 page。查询期间若收到新进度，丢弃旧快照。
  const before = page;
  const state = await send({ type: 'OT_GET_STATE', tabId: tab.id });
  if (page === before && state?.mode) page = state;
}

function detectVideo(url) {
  if (/^https:\/\/([\w-]+\.)*(youtube\.com|x\.com|twitter\.com)\//.test(url)) {
    ui.subtitleRow.hidden = false;
    return;
  }
  // 慢框架可能迟迟不返回。只更新字幕行，不阻塞弹窗或改写翻译状态。
  chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true }, func: () => !!document.querySelector('video')
  }).then(frames => { ui.subtitleRow.hidden = !frames.some(frame => frame.result); }).catch(() => {});
}

async function load() {
  OpenTranslate.fillSelect(ui.target);
  const [[current], stored, commands] = await Promise.all([
    chrome.tabs.query({ active: true, currentWindow: true }), OpenTranslate.settings(), chrome.commands.getAll()
  ]);
  tab = current;
  settings = stored;
  const url = tab?.url || '';
  blocked = tab ? OpenTranslate.restriction(url) : '没有可翻译的页面';
  if (!blocked && /^file:/i.test(url) && !(await new Promise(resolve => chrome.extension.isAllowedFileSchemeAccess(resolve)))) {
    blocked = '请在扩展详情页开启“允许访问文件网址”';
  }
  ui.host.textContent = ui.host.title = hostLabel(url);
  const keys = commands.find(command => command.name === 'toggle-translation')?.shortcut;
  ui.key.textContent = blocked ? '' : keys || '';
  ui.key.hidden = !keys || !!blocked;
  if (!blocked) {
    detectVideo(url);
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
  page = message.state;
  render();
});

async function action(type, extra = {}) {
  if (blocked || !tab || pending) return false;
  failure = '';
  pending = { type, tabId: tab.id, ...extra };
  ui.captions.disabled = true;
  render();
  const result = await send(pending);
  if (!result?.ok) failure = result?.error || '操作失败，请刷新网页后重试';
  else if (type === 'OT_SET_SUBTITLES') page.captions = extra.enabled;
  else if (type === 'OT_START') page.target = extra.target;
  else if (type === 'OT_SET_MODE') await refreshPage();
  pending = null;
  ui.captions.disabled = false;
  render();
  return !!result?.ok;
}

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
