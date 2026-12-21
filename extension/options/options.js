const $ = (selector) => document.querySelector(selector);
const CUSTOM = '__custom__';
const model = $('#model-options');
const custom = $('#ai-custom');
const dialog = $('#connection');
const keyField = $('#ai-key');
const baseField = $('#ai-base');
const testButton = $('#test');
const saveButton = $('#save-connection');
const toggles = { useRecommendedGlossary: $('#recommended') };
const uiLanguage = $('#ui-language');
const tr = (key, params) => Verso.t(key, params);
const drafts = new Set();
let reloading = false;
let languagePending = false;
function reloadOptions() {
  if (reloading) return;
  reloading = true;
  location.reload();
}
function applyPendingLanguage() {
  if (languagePending && !drafts.size && !dialog.open && !$('#confirm-config').open) reloadOptions();
}

for (const { id, label } of Verso.models) model.append(new Option(label, id));

let savedTimer;
const saved = $('#saved');
function hideLater() {
  clearTimeout(savedTimer);
  if (document.hidden || !saved.classList.contains('on')) return;
  savedTimer = setTimeout(() => saved.classList.remove('on'), saved.classList.contains('error') ? 5000 : 1500);
}
saved.addEventListener('pointerenter', () => clearTimeout(savedTimer));
saved.addEventListener('pointerleave', hideLater);
document.addEventListener('visibilitychange', hideLater);
function feedback(text, error = false) {
  saved.classList.toggle('error', error);
  saved.textContent = text;
  saved.classList.add('on');
  hideLater();
}

async function save(values, notify = feedback) {
  try {
    await chrome.storage.local.set(values);
    notify(tr('已保存'));
    return true;
  } catch {
    notify(tr('保存失败，请重试'), true);
    return false;
  }
}

// 阅读偏好、模型和术语表独立保存。密钥与地址只由管理窗口中的「保存」一起提交。
const preferences = { target: '#target', display: '#display' };
const committed = {};
for (const [key, selector] of Object.entries(preferences)) {
  $(selector).addEventListener('change', async ({ target }) => {
    const value = target.value;
    if (!await save({ [key]: value }) && target.value === value) {
      target.value = committed[key];
      updateServiceIcons();
    }
  });
}
$('#lazy').addEventListener('change', async ({ target }) => {
  const checked = target.checked;
  if (!await save({ scope: checked ? 'lazy' : 'full' }) && target.checked === checked) target.checked = committed.scope !== 'full';
});
uiLanguage.addEventListener('change', async () => {
  uiLanguage.disabled = true;
  if (await save({ uiLanguage: uiLanguage.value })) {
    languagePending = true;
    applyPendingLanguage();
  } else {
    uiLanguage.value = uiLanguage.dataset.saved;
    uiLanguage.disabled = false;
  }
});
for (const [key, toggle] of Object.entries(toggles)) {
  toggle.addEventListener('change', async () => {
    const focused = document.activeElement === toggle;
    toggle.disabled = true;
    if (!await save({ [key]: toggle.checked })) toggle.checked = committed[key];
    toggle.disabled = false;
    if (focused && document.activeElement === document.body) toggle.focus({ preventScroll: true });
  });
}

// 同步其他标签页的修改，保留正在编辑的草稿。连接摘要只需要知道是否有密钥。
const preferenceKeys = [...Object.keys(preferences), ...Object.keys(toggles), 'scope', 'glossary', 'aiModel', 'uiLanguage', 'aiBase', 'aiKey'];
let changedDuringLoad = new Map();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  let servicesChanged = false;
  for (const key of preferenceKeys) {
    if (!(key in changes)) continue;
    const value = changes[key].newValue ?? Verso.defaults[key];
    if (key in preferences || key === 'scope' || key === 'glossary') committed[key] = value;
    changedDuringLoad?.set(key, value);
    if (key === 'aiBase' || key === 'aiKey' || drafts.has(key)) continue;
    if (key === 'uiLanguage') {
      if (uiLanguage.dataset.saved !== value && !uiLanguage.disabled) languagePending = true;
      uiLanguage.value = uiLanguage.dataset.saved = value;
      continue;
    }
    if (key === 'glossary') {
      $('#glossary').value = value;
      continue;
    }
    if (key === 'aiModel') {
      if (selectedModel() !== value) {
        renderModel(value);
        servicesChanged = true;
        if (dialog.open && !savingConnection) resetResult();
      }
      continue;
    }
    if (key in toggles) {
      toggles[key].checked = committed[key] = value === true;
      continue;
    }
    if (key === 'scope') {
      $('#lazy').checked = value !== 'full';
      continue;
    }
    const select = $(preferences[key]);
    if (select.value === value) continue;
    select.value = value;
  }
  if (changes.cacheSites && !drafts.has('cacheSites')) {
    $('#cache-sites').value = changes.cacheSites.newValue || '';
    renderCacheState($('#cache-sites').value);
    cacheFeedback('');
    changedDuringLoad?.set('cacheSites', $('#cache-sites').value);
  }
  if (changes.aiBase || changes.aiKey) syncConnection(changes);
  if (servicesChanged) updateServiceIcons();
  applyPendingLanguage();
});

function selectedModel() {
  return model.value === CUSTOM ? custom.value.trim() : model.value;
}
function validModelId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 512 && id === id.trim() &&
    id !== CUSTOM && !/[\x00-\x1f\x7f]/.test(id);
}
async function saveModel() {
  const id = selectedModel();
  if (!validModelId(id)) return feedback(tr('请填写有效的模型 ID'), true);
  if (await save({ aiModel: id }) && selectedModel() === id) {
    drafts.delete('aiModel');
    applyPendingLanguage();
  }
}
model.addEventListener('change', () => {
  drafts.add('aiModel');
  $('#custom-row').hidden = model.value !== CUSTOM;
  if (model.value === CUSTOM && !custom.value.trim()) custom.focus();
  else saveModel();
});
custom.addEventListener('input', () => drafts.add('aiModel'));
custom.addEventListener('change', saveModel);

// Build the read-only list on first expansion, using the same data as the worker.
$('#recommended-terms').addEventListener('toggle', ({ target }) => {
  const list = $('#term-list');
  if (!target.open || list.children.length) return;
  for (const [name, pairs] of Object.entries(Verso.recommendedTerms)) {
    const group = document.createElement('div');
    const heading = document.createElement('h3');
    heading.textContent = tr(name);
    const count = document.createElement('span');
    count.textContent = String(pairs.length);
    heading.append(count);
    const terms = document.createElement('dl');
    for (const [source, result] of pairs) {
      const label = document.createElement('dt');
      label.lang = 'en';
      label.textContent = source;
      const value = document.createElement('dd');
      if (result) value.lang = 'zh-CN';
      value.textContent = result || tr('保留原文');
      terms.append(label, value);
    }
    group.append(heading, terms);
    list.append(group);
  }
});

const editor = $('#glossary');
let glossaryTimer;
let composing = false;
let composingInput = false;
let pendingGlossary;
async function saveGlossary() {
  // Export and visibility changes must respect an unfinished IME candidate too.
  if (composing || composingInput) return false;
  clearTimeout(glossaryTimer);
  glossaryTimer = null;
  // A blur, export or quick undo can arrive before the previous write has
  // reached storage. Never discard the new value against an old snapshot.
  while (pendingGlossary) await pendingGlossary;
  if (composing || composingInput) return false;
  if (!drafts.has('glossary')) return true;
  const glossary = editor.value;
  const current = () => !composing && !composingInput && editor.value === glossary;
  const write = save({ glossary }, (text, error) => {
    if (current()) feedback(text, error);
  });
  pendingGlossary = write;
  const ok = await write;
  if (pendingGlossary === write) pendingGlossary = null;
  if (!ok || !current()) return false;
  drafts.delete('glossary');
  applyPendingLanguage();
  return true;
}
function queueGlossary(event) {
  drafts.add('glossary');
  clearTimeout(glossaryTimer);
  glossaryTimer = null;
  composingInput = event.isComposing === true;
  if (composing || composingInput) return;
  if (!pendingGlossary && editor.value === committed.glossary) {
    drafts.delete('glossary');
    applyPendingLanguage();
    return;
  }
  glossaryTimer = setTimeout(saveGlossary, 600);
}
editor.addEventListener('compositionstart', event => {
  composing = true;
  queueGlossary(event);
});
editor.addEventListener('compositionend', event => {
  composing = false;
  queueGlossary(event);
});
editor.addEventListener('input', queueGlossary);
editor.addEventListener('change', () => { if (glossaryTimer) saveGlossary(); });

let configured = false;
let hasUsage = false;
function renderConnection({ aiKey, aiBase }) {
  if (aiKey !== undefined) {
    configured = !!aiKey?.trim();
    $('#connection-state').textContent = tr(configured ? '已配置' : '未填写 API Key');
    const manage = $('#manage');
    manage.textContent = tr(configured ? '管理连接' : '配置连接');
    manage.classList.toggle('arc-btn--primary', !configured);
    manage.classList.toggle('arc-btn--secondary', configured);
    $('#speed-setup').hidden = configured;
    $('#speed-content').hidden = !configured;
    $('#session-usage').hidden = !configured && !hasUsage;
  }
  if (aiBase === undefined) return;
  let name;
  try {
    const url = new URL(aiBase);
    name = url.origin === Verso.defaults.aiBase ? 'DeepSeek' : url.host === 'aihubmix.com' ? 'AIHubMix' : url.host;
  } catch {}
  $('#provider-name').textContent = name || tr('自定义服务');
  for (const item of model.options || []) {
    item.hidden = name === 'DeepSeek' && /^(gpt-|claude-)/.test(item.value);
  }
}

function setResult(text, kind = '') {
  $('#test-result').className = `conn ${kind}`;
  $('#test-result').textContent = text;
}

function reveal(visible) {
  const button = $('#reveal');
  keyField.type = visible ? 'text' : 'password';
  button.setAttribute('aria-pressed', String(visible));
  button.title = tr(visible ? '隐藏 API Key' : '显示 API Key');
  button.setAttribute('aria-label', button.title);
}

async function ensureAccess(url) {
  if (url.origin === Verso.defaults.aiBase) return;
  if (url.protocol === 'https:' && /(^|\.)aihubmix\.com$/.test(url.hostname)) return;
  const origins = [`${url.origin}/*`];
  if (await chrome.permissions.contains({ origins })) return;
  if (!(await chrome.permissions.request({ origins }))) throw new Error(tr('未获得访问权限，请允许访问该站点后重试。'));
}

async function measureConnection(config) {
  const message = { type: 'VERSO_TEST_AI', config };
  const response = await chrome.runtime.sendMessage(message).catch(() => null);
  if (response?.error) throw new Error(Verso.problem(response.error).message);
  if (!Number.isFinite(response?.ms) || response.ms < 0) throw new Error(tr('未收到测试结果，请重试。'));
  return Math.round(response.ms);
}

// 切换协议、主机或端口时不把原服务的凭据带过去。输入路径变化时保留同站点的密钥。
let original = null;
let revision = 0;
let savingConnection;
let connectionRevision = 0;
function syncConnection(changes) {
  connectionRevision++;
  const values = {};
  for (const key of ['aiBase', 'aiKey']) {
    if (changes[key]) values[key] = changes[key].newValue ?? Verso.defaults[key];
  }
  renderConnection(values);
  if (!dialog.open || !original || (savingConnection &&
      Object.keys(values).every(key => savingConnection[key] === values[key]))) return;
  // A new endpoint must never inherit a stale key or a pending permission grant.
  if (keyField.value.trim() === original.key) keyField.value = '';
  original = { stale: true };
  reveal(false);
  resetResult();
}
function resetResult() {
  revision += 1;
  for (const field of [baseField, keyField]) field.setAttribute('aria-invalid', 'false');
  testButton.disabled = saveButton.disabled = !!original?.stale;
  updateRemoval();
  if (original?.stale) setResult(tr('其他标签页已更改连接。请取消并重新打开「管理连接」。'), 'error');
  else setResult('');
}

function updateRemoval() {
  const removing = !!original?.key && !keyField.value.trim();
  const changed = removing && original.origin !== Verso.serviceURL(baseField.value)?.origin;
  const warning = $('#remove-warning');
  testButton.disabled = removing || !!original?.stale;
  warning.hidden = !removing;
  warning.textContent = !removing ? '' : tr(changed
    ? '保存新地址会移除本机的旧密钥。再次翻译前需要填写新密钥。'
    : '这将从本机移除密钥。再次翻译前需要重新填写。');
  saveButton.classList.toggle('remove-key', removing);
  saveButton.textContent = tr(!removing ? '保存' : changed ? '保存并移除密钥' : '移除本机密钥');
}

function clearOldKey(url) {
  if (!url || !original?.key || original.origin === url.origin || keyField.value.trim() !== original.key) return false;
  keyField.value = '';
  reveal(false);
  updateRemoval();
  return true;
}

function clearDialog() {
  original = null;
  resetResult();
  keyField.value = '';
  baseField.value = '';
  reveal(false);
}

function closeDialog() {
  clearDialog();
  dialog.close();
}

$('#manage').addEventListener('click', async () => {
  const manage = $('#manage');
  manage.disabled = true;
  try {
    const before = connectionRevision;
    const { aiBase, aiKey } = await Verso.settings();
    if (connectionRevision !== before) throw new Error();
    clearDialog();
    original = { origin: Verso.serviceURL(aiBase)?.origin, key: aiKey.trim() };
    baseField.value = aiBase;
    keyField.value = aiKey;
    $('#connection-title').textContent = tr(original.key ? '管理连接' : '配置连接');
    manage.disabled = false;
    manage.focus({ preventScroll: true });
    dialog.showModal();
    if (!original.key && original.origin) keyField.focus();
  } catch {
    clearDialog();
    feedback(tr('未能打开连接设置，请重试'), true);
  } finally {
    manage.disabled = false;
  }
});
$('#cancel-connection').addEventListener('click', closeDialog);
dialog.addEventListener('cancel', event => {
  event.preventDefault();
  closeDialog();
});
dialog.addEventListener('close', () => {
  if (!dialog.open) clearDialog();
  applyPendingLanguage();
});
$('#reveal').addEventListener('click', () => reveal(keyField.type === 'password'));
keyField.addEventListener('input', resetResult);
$('#official').addEventListener('click', () => {
  baseField.value = Verso.defaults.aiBase;
  resetResult();
  clearOldKey(Verso.serviceURL(baseField.value));
  keyField.focus();
});
baseField.addEventListener('input', () => {
  resetResult();
  clearOldKey(Verso.serviceURL(baseField.value));
});

function invalidConnection(field, message) {
  field.setAttribute('aria-invalid', 'true');
  setResult(message, 'error');
  field.focus();
}

async function applyConnection(testOnly) {
  if (!dialog.open || !original || original.stale || saveButton.disabled || (testOnly && testButton.disabled)) return;
  const url = Verso.serviceURL(baseField.value);
  if (!url) return invalidConnection(baseField, tr('请填写不含账号、密码、查询参数或片段的 HTTPS 地址。本机服务可用 HTTP。'));
  if (clearOldKey(url)) return;
  const official = url.origin === Verso.defaults.aiBase;
  const switchModel = official && /^(gpt-|claude-)/.test(selectedModel());
  const config = { aiBase: url.href.replace(/\/+$/, ''), aiKey: keyField.value.trim() };
  const removing = !!original.key && !config.aiKey;
  if (!config.aiKey && (testOnly || !removing)) return invalidConnection(keyField, tr('请先填写 API Key。'));
  // A password manager can clear a field without firing input. Never let
  // an ordinary “Save” click silently turn into a destructive action.
  if (removing && $('#remove-warning').hidden) return updateRemoval();
  if (testOnly && !validModelId(selectedModel())) return setResult(tr('请先在设置页填写模型 ID。'), 'error');
  const run = ++revision;
  keyField.setAttribute('aria-invalid', 'false');
  const focused = document.activeElement;
  testButton.disabled = true;
  saveButton.disabled = true;
  setResult(tr(testOnly ? '正在连接…' : '正在保存…'), 'busy');
  try {
    if (!removing || original.origin !== url.origin) await ensureAccess(url);
    if (run !== revision || !dialog.open) return;
    if (!testOnly) {
      // 地址和密钥一起写入。留空保存时清除旧密钥。
      if (switchModel) config.aiModel = Verso.defaults.aiModel;
      savingConnection = config;
      try { await chrome.storage.local.set(config); }
      finally { if (savingConnection === config) savingConnection = null; }
      if (run !== revision) return;
      renderConnection(config);
      closeDialog();
      feedback(tr(removing ? '已移除本机密钥' : '已保存'));
      return;
    }
    const ms = await measureConnection({ ...config, aiModel: switchModel ? Verso.defaults.aiModel : selectedModel() });
    if (run !== revision) return;
    setResult(tr('连接成功 · {ms} ms', { ms }), 'ok');
  } catch (error) {
    if (run === revision) {
      const message = error.message || tr('操作失败，请重试。');
      setResult(config.aiKey ? message.replaceAll(config.aiKey, '••••') : message, 'error');
    }
  } finally {
    if (run === revision) {
      saveButton.disabled = false;
      updateRemoval();
      if (dialog.open && (focused === testButton || focused === saveButton) &&
          document.activeElement === document.body) focused.focus({ preventScroll: true });
    }
  }
}
testButton.addEventListener('click', () => applyConnection(true));
saveButton.addEventListener('click', () => applyConnection(false));

async function renderShortcut() {
  const commands = await chrome.commands.getAll();
  const shortcut = commands.find(command => command.name === 'toggle-translation')?.shortcut;
  const container = $('#shortcut');
  container.replaceChildren();
  if (!shortcut) {
    container.textContent = tr('未设置');
    return;
  }
  const parts = shortcut.includes('+') ? shortcut.split('+') : shortcut.match(/[⌘⌥⇧⌃]|[^⌘⌥⇧⌃\s]+/gu);
  for (const part of parts) {
    const key = document.createElement('kbd');
    key.className = 'arc-key';
    key.textContent = part;
    container.append(key);
  }
}
$('#change-shortcut').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    reveal(false);
    if (glossaryTimer) saveGlossary();
  } else renderShortcut();
});

function renderModel(id) {
  const known = Verso.models.some(item => item.id === id);
  model.value = known ? id : CUSTOM;
  $('#custom-row').hidden = known;
  custom.value = known ? '' : id;
}

async function load() {
  const [settings] = await Promise.all([Verso.settings(), Verso.ready]);
  Verso.fillSelect($('#target'));
  model.append(new Option(tr('自定义模型'), CUSTOM));
  Object.assign(settings, Object.fromEntries(changedDuringLoad));
  uiLanguage.value = uiLanguage.dataset.saved = settings.uiLanguage;
  // 初次读取期间已收到新值的字段不再使用旧快照。
  for (const [key, selector] of Object.entries(preferences)) {
    $(selector).value = committed[key] = settings[key];
  }
  committed.scope = settings.scope;
  if (!changedDuringLoad.has('scope')) $('#lazy').checked = settings.scope !== 'full';
  for (const [key, toggle] of Object.entries(toggles)) {
    toggle.checked = committed[key] = settings[key] === true;
  }
  $('#term-count').textContent = tr('全部词条（{count}）', { count: Object.values(Verso.recommendedTerms).flat().length });
  changedDuringLoad = null;
  committed.glossary = settings.glossary;
  if (!drafts.has('glossary')) editor.value = settings.glossary;
  if (!drafts.has('cacheSites')) {
    $('#cache-sites').value = settings.cacheSites;
    renderCacheState(settings.cacheSites);
  }
  if (!drafts.has('aiModel')) renderModel(settings.aiModel);
  renderConnection(settings);
  updateServiceIcons();
  renderShortcut();
}
const optionsReady = load().catch(() => feedback(tr('未能读取设置，请刷新后重试'), true));
optionsReady.then(() => document.documentElement?.classList.remove('loading'));

function renderUsage(usage = {}) {
  const format = n => (n || 0).toLocaleString(Verso.locale());
  const detail = item => tr('{n} 次请求 · 输入 {i} · 输出 {o}', {
    n: format(item.requests), i: format(item.input), o: format(item.output)
  });
  $('#usage-total').textContent = format(usage.tokens) + ' Tokens';
  $('#usage-detail').textContent = detail(usage);
  const groups = {
    flash: 'DeepSeek Flash', pro: 'DeepSeek V4 Pro', deepseek: tr('DeepSeek 其他模型'),
    aihubmix: 'AIHubMix', other: tr('其他服务'), previous: tr('未分类用量')
  };
  renderGroups('usage', usage.byService, groups);
  renderGroups('purpose', usage.byPurpose, {
    page: tr('网页优先内容'), prefetch: tr('网页后台预取'), subtitle: tr('字幕翻译'),
    repair: tr('网页校验补译'), test: tr('连接测速'), previous: tr('未分类用量')
  });
  hasUsage = !!usage.tokens;
  $('#session-usage').hidden = !configured && !hasUsage;
  $('#usage-details').hidden = $('#usage-groups').hidden && $('#purpose-groups').hidden;
  // Reflect who actually served these requests, even after changing connections.
  $('#deepseek-usage').hidden = !['flash', 'pro', 'deepseek'].some(key => usage.byService?.[key]?.tokens);
  $('#aihubmix-usage').hidden = !usage.byService?.aihubmix?.tokens;

  function renderGroups(id, data, groups) {
    const rows = [];
    for (const [key, name] of Object.entries(groups)) {
      const item = data?.[key];
      if (!item?.tokens) continue;
      const row = document.createElement('div');
      row.className = 'row';
      const label = document.createElement('span');
      label.className = 'row-text';
      const note = document.createElement('small');
      note.textContent = detail(item);
      label.append(name, note);
      const total = document.createElement('strong');
      total.textContent = format(item.tokens) + ' Tokens';
      row.append(label, total);
      rows.push(row);
    }
    $('#' + id + '-list').replaceChildren(...rows);
    $('#' + id + '-groups').hidden = !rows.length;
  }
}
if (chrome.storage.session) {
  optionsReady.then(async () => {
    let changed = false;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'session' && changes.versoUsage) {
        changed = true;
        renderUsage(changes.versoUsage.newValue);
      }
    });
    const { versoUsage } = await chrome.storage.session.get('versoUsage');
    if (!changed) renderUsage(versoUsage);
  }).catch(() => {});
}

// A local allowlist. It cannot be enabled by importing someone else's settings.
const sites = $('#cache-sites'), saveSites = $('#save-sites');
function renderCacheState(text) {
  const n = new Set(text.split(/\r?\n/).map(name => name.trim()).filter(Boolean)).size;
  $('#cache-state').textContent = tr(!n ? '已关闭' : n === 1 ? '1 个域名' : '{n} 个域名', { n });
}
function cacheFeedback(text, error = false) {
  const result = $('#cache-result');
  result.classList.toggle('error', error);
  result.textContent = text;
}
sites.addEventListener('input', () => {
  drafts.add('cacheSites');
  $('#cache-state').textContent = tr('未保存');
  cacheFeedback('');
  sites.setAttribute('aria-invalid', 'false');
  saveSites.disabled = false;
});
saveSites.addEventListener('click', async () => {
  const names = sites.value.toLowerCase().split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const host = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
  if (names.some(name => name.length > 253 || !host.test(name))) {
    sites.setAttribute('aria-invalid', 'true');
    sites.focus();
    return cacheFeedback(tr('请每行填写一个域名，如 docs.example.com'), true);
  }
  const cacheSites = [...new Set(names)].join('\n');
  saveSites.disabled = sites.disabled = true;
  if (await save({ cacheSites }, cacheFeedback)) {
    sites.value = cacheSites;
    renderCacheState(cacheSites);
    drafts.delete('cacheSites');
    applyPendingLanguage();
  } else saveSites.disabled = false;
  sites.disabled = false;
});
$('#clear-cache').addEventListener('click', async ({ currentTarget: button }) => {
  button.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: 'VERSO_CLEAR_CACHE' });
    if (!result?.ok) throw new Error();
    cacheFeedback(tr('已清除磁盘缓存'));
  } catch {
    cacheFeedback(tr('清除失败，请重试'), true);
  } finally { button.disabled = false; }
});
