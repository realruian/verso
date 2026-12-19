const $ = (selector) => document.querySelector(selector);
const CUSTOM = '__custom__';
const model = $('#model-options');
const custom = $('#ai-custom');
const dialog = $('#connection');
const keyField = $('#ai-key');
const baseField = $('#ai-base');
const testButton = $('#test');
const saveButton = $('#save-connection');
const googleFallback = $('#google-fallback');

OpenTranslate.fillSelect($('#target'));
for (const { id, label } of OpenTranslate.models) model.append(new Option(label, id));
model.append(new Option('自定义模型', CUSTOM));

let savedTimer;
function feedback(text, error = false) {
  const el = $('#saved');
  clearTimeout(savedTimer);
  el.classList.toggle('error', error);
  el.textContent = text;
  el.classList.add('on');
  savedTimer = setTimeout(() => {
    el.classList.remove('on');
    el.textContent = '';
  }, error ? 4500 : 1500);
}

async function save(values) {
  try {
    await chrome.storage.local.set(values);
    feedback('已保存');
    return true;
  } catch {
    feedback('保存失败，请重试', true);
    return false;
  }
}

// 阅读偏好、模型和术语表独立保存。密钥与地址只由管理窗口中的「保存」一起提交。
const preferences = { target: '#target', display: '#display', engine: '#engine', subtitleEngine: '#subtitle-engine' };
for (const [key, selector] of Object.entries(preferences)) {
  $(selector).addEventListener('change', event => save({ [key]: event.target.value }));
}
$('#lazy').addEventListener('change', event => save({ scope: event.target.checked ? 'lazy' : 'full' }));
googleFallback.addEventListener('change', async () => {
  const enabled = googleFallback.checked;
  googleFallback.disabled = true;
  if (!await save({ googleFallback: enabled })) googleFallback.checked = !enabled;
  googleFallback.disabled = false;
});

// 弹窗和页内语言菜单也会修改阅读偏好。只同步即选即存的字段，保留正在编辑的草稿。
const preferenceKeys = [...Object.keys(preferences), 'scope', 'googleFallback'];
let changedDuringLoad = new Set();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  let servicesChanged = false;
  for (const key of preferenceKeys) {
    if (!(key in changes)) continue;
    changedDuringLoad?.add(key);
    const value = changes[key].newValue ?? OpenTranslate.defaults[key];
    if (key === 'googleFallback') {
      googleFallback.checked = value === true;
      continue;
    }
    if (key === 'scope') {
      $('#lazy').checked = value !== 'full';
      continue;
    }
    const select = $(preferences[key]);
    if (select.value === value) continue;
    select.value = value;
    if (key === 'engine' || key === 'subtitleEngine') servicesChanged = true;
  }
  if (servicesChanged) updateServiceIcons();
});

function selectedModel() {
  return model.value === CUSTOM ? custom.value.trim() : model.value;
}
function saveModel() {
  const id = selectedModel();
  if (id) save({ aiModel: id });
  else feedback('请填写模型 ID', true);
}
model.addEventListener('change', () => {
  $('#custom-row').hidden = model.value !== CUSTOM;
  if (model.value === CUSTOM && !custom.value.trim()) custom.focus();
  else saveModel();
});
custom.addEventListener('change', saveModel);

let glossaryTimer;
function saveGlossary() {
  clearTimeout(glossaryTimer);
  glossaryTimer = null;
  save({ glossary: $('#glossary').value });
}
$('#glossary').addEventListener('input', () => {
  clearTimeout(glossaryTimer);
  glossaryTimer = setTimeout(saveGlossary, 600);
});
$('#glossary').addEventListener('change', () => { if (glossaryTimer) saveGlossary(); });

function renderConnection({ aiKey, aiBase }) {
  $('#connection-state').textContent = aiKey?.trim() ? '已配置' : '请在「管理连接」中填写 API Key';
  let name;
  try {
    const url = new URL(aiBase);
    name = url.host === 'aihubmix.com' ? 'aihubmix' : url.host;
  } catch {}
  $('#provider-name').textContent = name || '自定义服务';
}

function setResult(text, kind = '') {
  $('#test-result').className = `conn ${kind}`;
  $('#test-result').textContent = text;
}

function reveal(visible) {
  const button = $('#reveal');
  keyField.type = visible ? 'text' : 'password';
  button.setAttribute('aria-pressed', String(visible));
  button.setAttribute('aria-label', visible ? '隐藏 API Key' : '显示 API Key');
  button.title = visible ? '隐藏 API Key' : '显示 API Key';
}

async function ensureAccess(url) {
  if (url.protocol === 'https:' && /(^|\.)aihubmix\.com$/.test(url.hostname)) return;
  const origins = [`${url.origin}/*`];
  if (await chrome.permissions.contains({ origins })) return;
  if (!(await chrome.permissions.request({ origins }))) throw new Error('未获得访问权限，请允许访问该站点后重试。');
}

// 切换协议、主机或端口时不把原服务的凭据带过去。输入路径变化时保留同站点的密钥。
let original = null;
let revision = 0;
function resetResult() {
  revision += 1;
  testButton.disabled = false;
  saveButton.disabled = false;
  setResult('');
}

function clearOldKey(url) {
  if (!url || !original?.key || original.origin === url.origin || keyField.value.trim() !== original.key) return false;
  keyField.value = '';
  reveal(false);
  setResult('服务地址已更改，请填写新服务的 API Key。');
  return true;
}

function clearDialog() {
  resetResult();
  original = null;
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
    const { aiBase, aiKey } = await OpenTranslate.settings();
    clearDialog();
    manage.disabled = false;
    dialog.showModal();
    original = { origin: OpenTranslate.serviceURL(aiBase)?.origin, key: aiKey.trim() };
    baseField.value = aiBase;
    keyField.value = aiKey;
  } catch {
    feedback('未能打开连接设置，请重试', true);
  } finally {
    manage.disabled = false;
  }
});
$('#cancel-connection').addEventListener('click', closeDialog);
dialog.addEventListener('cancel', event => {
  event.preventDefault();
  closeDialog();
});
dialog.addEventListener('close', () => { if (!dialog.open) clearDialog(); });
$('#reveal').addEventListener('click', () => reveal(keyField.type === 'password'));
keyField.addEventListener('input', resetResult);
baseField.addEventListener('input', () => {
  resetResult();
  clearOldKey(OpenTranslate.serviceURL(baseField.value));
});

async function applyConnection(testOnly) {
  if (!dialog.open || !original) return;
  const url = OpenTranslate.serviceURL(baseField.value);
  if (!url) return setResult('请填写不含账号、密码、查询参数或片段的 HTTPS 地址。本机服务可用 HTTP。', 'error');
  if (clearOldKey(url)) return;
  const config = { aiBase: url.href.replace(/\/+$/, ''), aiKey: keyField.value.trim() };
  if (testOnly && !config.aiKey) return setResult('请先填写 API Key。', 'error');
  if (testOnly && !selectedModel()) return setResult('请先在设置页填写模型 ID。', 'error');
  const run = ++revision;
  testButton.disabled = true;
  saveButton.disabled = true;
  setResult(testOnly ? '正在连接…' : '正在保存…', 'busy');
  try {
    await ensureAccess(url);
    if (run !== revision || !dialog.open) return;
    if (!testOnly) {
      // 地址和密钥一起写入。留空保存时清除旧密钥。
      await chrome.storage.local.set(config);
      if (run !== revision) return;
      renderConnection(config);
      closeDialog();
      feedback('已保存');
      return;
    }
    const response = await chrome.runtime.sendMessage({
      type: 'OT_TEST_AI', config: { ...config, aiModel: selectedModel() }
    });
    if (run !== revision) return;
    if (response?.error) throw new Error(response.error);
    if (!Number.isFinite(response?.ms)) throw new Error('未收到测试结果，请重试。');
    setResult(`已连接，用时 ${(response.ms / 1000).toFixed(1)} 秒`, 'ok');
  } catch (error) {
    if (run === revision) {
      const message = error.message || '操作失败，请重试。';
      setResult(config.aiKey ? message.replaceAll(config.aiKey, '••••') : message, 'error');
    }
  } finally {
    if (run === revision) {
      testButton.disabled = false;
      saveButton.disabled = false;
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
    container.textContent = '未设置';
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

async function load() {
  const settings = await OpenTranslate.settings();
  // 初次读取期间已收到新值的字段不再使用旧快照。
  for (const [key, selector] of Object.entries(preferences)) {
    if (!changedDuringLoad.has(key)) $(selector).value = settings[key];
  }
  if (!changedDuringLoad.has('scope')) $('#lazy').checked = settings.scope !== 'full';
  if (!changedDuringLoad.has('googleFallback')) googleFallback.checked = settings.googleFallback === true;
  changedDuringLoad = null;
  $('#glossary').value = settings.glossary;
  const known = OpenTranslate.models.some(item => item.id === settings.aiModel);
  model.value = known ? settings.aiModel : CUSTOM;
  $('#custom-row').hidden = known;
  if (!known) custom.value = settings.aiModel;
  renderConnection(settings);
  updateServiceIcons();
  renderShortcut();
}
load().catch(() => feedback('未能读取设置，请刷新后重试', true));
