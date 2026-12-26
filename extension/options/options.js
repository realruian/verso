const $ = (selector) => document.querySelector(selector);
const CUSTOM = '__custom__';
const model = $('#model-options');
const custom = $('#ai-custom');
const dialog = $('#connection');
const keyField = $('#ai-key');
const baseField = $('#ai-base');
const connectionModel = $('#connection-model');
const testButton = $('#test');
const saveButton = $('#save-connection');
const toggles = { useRecommendedGlossary: $('#recommended') };
const uiLanguage = $('#ui-language');
const tr = (key, params) => Verso.t(key, params);
const drafts = new Set();
class SettingsError extends Error {}
async function command(request, ms) {
  let timer;
  try {
    return await Promise.race([chrome.runtime.sendMessage(request), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new SettingsError(tr('操作超时，请重试。'))), ms);
    })]);
  } finally { clearTimeout(timer); }
}
async function confirmClear() {
  try {
    if ((await command({ type: 'VERSO_CLEAR_CACHE' }, 12000))?.ok) return true;
  } catch { /* Keep the persistent pending flag for the next startup. */ }
  return false;
}
const pendingWarning = () => tr('缓存已停用，旧记录未确认清除。请重试清除。');
function glossaryStatus(value, { entries, ignored } = Verso.parseGlossary(value), draft = false) {
  if (!ignored.length) return '';
  const lines = ignored.slice(0, 8).join(', ') + (ignored.length > 8 ? '…' : '');
  return draft ? tr('第 {lines} 行重复或格式有误。修正后会自动保存草稿。', { lines })
    : tr('有效 {n} 条。第 {lines} 行重复或格式有误，已忽略 {count} 行。', { n: entries.length, lines, count: ignored.length });
}
function checkGlossary(value, draft = false) {
  const hint = $('#glossary-status'), jump = $('#glossary-jump');
  jump.hidden = true;
  $('#retry-glossary').hidden = true;
  try {
    const parsed = Verso.parseGlossary(value);
    const first = parsed.ignored[0];
    const invalid = draft && !!first;
    hint.textContent = glossaryStatus(value, parsed, draft);
    hint.hidden = !hint.textContent;
    hint.classList.toggle('error', invalid);
    $('#glossary').setAttribute('aria-invalid', String(invalid));
    if (first) {
      jump.dataset.line = String(first);
      jump.textContent = tr('定位到第 {line} 行', { line: first });
      jump.hidden = false;
    }
    return !invalid;
  } catch {
    hint.hidden = false;
    hint.classList.add('error');
    $('#glossary').setAttribute('aria-invalid', 'true');
    hint.textContent = tr('术语表超出限制，修改尚未保存。') + ' ' + tr('术语表最多 2000 行，每行最多 512 字符，共 131072 字符。');
    return false;
  }
}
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
const sites = $('#cache-sites'), saveSites = $('#save-sites'), clearCache = $('#clear-cache');
let siteConflict = false;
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
const changesSeen = { glossary: 0, aiModel: 0, cacheSites: 0 };
let changedDuringLoad = new Map();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  for (const key of Object.keys(changesSeen)) if (key in changes) changesSeen[key]++;
  for (const key of preferenceKeys) {
    if (!(key in changes)) continue;
    const value = changes[key].newValue ?? Verso.defaults[key];
    const previous = committed[key];
    if (key in preferences || key === 'scope' || key === 'glossary') committed[key] = value;
    changedDuringLoad?.set(key, value);
    if (key === 'aiModel') {
      syncModel(value);
      continue;
    }
    if (key === 'glossary' && drafts.has(key)) {
      if (!pendingGlossary && !glossaryPaused() && value !== previous) recheckGlossary(value);
      continue;
    }
    if (key === 'aiBase' || key === 'aiKey' || drafts.has(key)) continue;
    if (key === 'uiLanguage') {
      if (uiLanguage.dataset.saved !== value && !uiLanguage.disabled) languagePending = true;
      uiLanguage.value = uiLanguage.dataset.saved = value;
      continue;
    }
    if (key === 'glossary') {
      $('#glossary').value = value;
      checkGlossary(value);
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
  if (changes.cacheSites) {
    const previous = committed.cacheSites;
    committed.cacheSites = changes.cacheSites.newValue || '';
    changedDuringLoad?.set('cacheSites', committed.cacheSites);
    if (!sites.disabled) {
      if (!drafts.has('cacheSites') || sites.value === committed.cacheSites) finishSites();
      else if (previous !== committed.cacheSites) siteConflict = true;
    }
  }
  const wasPending = committed.cachePending;
  if (changes.cachePending) {
    committed.cachePending = !!changes.cachePending.newValue;
    changedDuringLoad?.set('cachePending', committed.cachePending);
  }
  if ((changes.cacheSites || wasPending !== committed.cachePending) && !sites.disabled && !clearCache.disabled) cacheFeedback();
  if (changes.aiBase || changes.aiKey) syncConnection(changes);
  applyPendingLanguage();
});

function selectedModel() {
  return model.value === CUSTOM ? custom.value.trim() : model.value;
}
const validModelId = id => Verso.validModel(id);
let modelState = '', modelRevision = 0, pendingModel, lastModelSave;
function syncModel(value) {
  const previous = committed.aiModel;
  committed.aiModel = value;
  if (!pendingModel && !['editing', 'saving'].includes(modelState) && selectedModel() === value) {
    drafts.delete('aiModel');
    modelState = '';
  }
  if (!drafts.has('aiModel') && selectedModel() !== value) {
    renderModel(value);
    updateServiceIcons();
  }
  renderModelStatus();
  if (previous !== value && dialog.open && !original?.stale && savingConnection?.aiModel !== value) {
    // Follow a newer saved choice only while it won't replace a local draft.
    if (![previous, value].includes(connectionModel.value.trim())) return invalidateConnection();
    connectionModel.value = value;
    resetResult();
  }
}
function modelIssue(id) {
  if (!validModelId(id)) return tr('请填写有效的模型 ID');
  return incompatible(id) ? tr('所选模型与官方地址不兼容。') : '';
}
function renderModelStatus() {
  const id = selectedModel();
  const editing = modelState === 'editing';
  const issue = editing && !id ? '' : modelIssue(id);
  const unsaved = drafts.has('aiModel') && modelState !== 'saving' && (!editing || !id || !!issue);
  const failed = modelState === 'failed' && !issue;
  const name = Verso.models.find(item => item.id === committed.aiModel)?.label || committed.aiModel;
  const note = unsaved && tr(failed ? '模型保存失败，当前模型仍为 {model}。' : '未保存，当前模型仍为 {model}。', { model: name });
  const status = $('#model-status');
  const message = [issue, note].filter(Boolean).join(' ');
  $('#model-feedback').hidden = !message;
  if (status.textContent !== message) status.textContent = message;
  status.classList.toggle('error', !!issue || failed);
  $('#restore-model').hidden = !unsaved;
  $('#restore-model').disabled = !!pendingModel;
  $('#retry-model').hidden = !unsaved || !!issue || editing;
  custom.setAttribute('aria-invalid', String(!!issue && model.value === CUSTOM));
  model.setAttribute('aria-invalid', String(!!issue && model.value !== CUSTOM));
}
function editModel(event) {
  modelRevision++;
  if (model.value === CUSTOM && !event?.isComposing && !pendingModel && selectedModel() === committed.aiModel) {
    drafts.delete('aiModel');
    modelState = '';
    renderModelStatus();
    applyPendingLanguage();
    return;
  }
  drafts.add('aiModel');
  modelState = 'editing';
  renderModelStatus();
}
// A second selection may be queued behind a slow storage write. A connection
// test or export must see the final selection, never a transient model.
function saveModel() {
  lastModelSave = commitModel();
  return lastModelSave;
}
async function waitForModel() {
  let last;
  do {
    last = lastModelSave;
    await last;
  } while (last !== lastModelSave);
}
async function commitModel() {
  const id = selectedModel();
  const run = ++modelRevision;
  drafts.add('aiModel');
  while (pendingModel) await pendingModel;
  if (run !== modelRevision || replacingPreferences) return;
  modelState = '';
  if (id !== committed.aiModel) {
    if (modelIssue(id)) return renderModelStatus();
    modelState = 'saving';
    renderModelStatus();
    const before = changesSeen.aiModel;
    pendingModel = save({ aiModel: id }, () => {});
    const ok = await pendingModel;
    pendingModel = null;
    // A newer storage event wins even if another tab switched back to the old ID.
    if (ok && changesSeen.aiModel === before) committed.aiModel = id;
    if (run !== modelRevision) return renderModelStatus();
    modelState = ok ? '' : 'failed';
    if (!ok || committed.aiModel !== id) return renderModelStatus();
    feedback(tr('已保存'));
  }
  drafts.delete('aiModel');
  renderModelStatus();
  applyPendingLanguage();
}
model.addEventListener('change', () => {
  $('#custom-row').hidden = model.value !== CUSTOM;
  if (model.value === CUSTOM && !custom.value.trim()) { editModel(); custom.focus(); }
  else saveModel();
});
custom.addEventListener('input', editModel);
custom.addEventListener('change', saveModel);
$('#retry-model').addEventListener('click', () => {
  if (pendingModel || $('#retry-model').hidden) return;
  (model.value === CUSTOM ? custom : model).focus({ preventScroll: true });
  saveModel();
});
$('#restore-model').addEventListener('click', () => {
  if (pendingModel || $('#restore-model').hidden) return;
  renderModel(committed.aiModel);
  // Use the normal change path to refresh the icon and speed list without a write.
  model.dispatchEvent(new Event('change', { bubbles: true }));
  model.focus({ preventScroll: true });
});

const termQuery = $('#term-query');
const termList = $('#term-list');
const termGroups = [];
const searchKey = text => text.normalize('NFKC').toLowerCase().replace(/[\s\u2010\u2011-]+/g, ' ').trim();
function filterTerms() {
  const query = searchKey(termQuery.value);
  const visible = [];
  let matched = 0, total = 0;
  for (const { group, count, rows } of termGroups) {
    let n = 0;
    for (const row of rows) {
      const hit = !query || row.key.includes(query);
      row.label.hidden = row.value.hidden = !hit;
      if (hit) n++;
    }
    total += rows.length;
    matched += n;
    count.textContent = String(n);
    if (n) visible.push(group);
  }
  termList.replaceChildren(...visible);
  termList.hidden = !matched;
  termList.scrollTop = 0;
  $('#term-matches').textContent = !query ? '' : matched ? matched + ' / ' + total : tr('未找到词条');
}
termQuery.addEventListener('input', filterTerms);
$('#recommended-terms').addEventListener('toggle', ({ target }) => {
  if (!target.open || termGroups.length) return;
  for (const [name, pairs] of Object.entries(Verso.recommendedTerms)) {
    const group = document.createElement('div');
    const heading = document.createElement('h3');
    heading.textContent = tr(name);
    const count = document.createElement('span');
    count.textContent = String(pairs.length);
    heading.append(count);
    const terms = document.createElement('dl');
    const rows = [];
    for (const [source, result, ...spellings] of pairs) {
      const label = document.createElement('dt');
      label.lang = 'en';
      label.textContent = source;
      const value = document.createElement('dd');
      if (result) value.lang = 'zh-CN';
      value.textContent = result || tr('保留原文');
      terms.append(label, value);
      rows.push({ label, value, key: searchKey([name, tr(name), source, value.textContent, ...spellings].join('\n')) });
    }
    group.append(heading, terms);
    termGroups.push({ group, count, rows });
  }
  filterTerms();
});

const editor = $('#glossary');
$('#glossary-jump').addEventListener('click', ({ currentTarget: jump }) => {
  if (jump.hidden) return;
  const line = Number(jump.dataset.line);
  const rows = editor.value.split('\n');
  const start = rows.slice(0, line - 1).reduce((n, text) => n + text.length + 1, 0);
  // Focus scrolls a collapsed caret into view, but not an offscreen selection.
  editor.setSelectionRange(start, start);
  editor.focus();
  editor.setSelectionRange(start, start + rows[line - 1].length);
});
let glossaryTimer, pendingGlossary, glossaryReview;
let glossaryBase = '';
let composing = false, composingInput = false, replacingPreferences = false;
const glossaryPaused = () => composing || composingInput || replacingPreferences;
const copyGlossary = $('#copy-glossary'), retryGlossary = $('#retry-glossary');
const restoreGlossary = $('#restore-glossary'), applyGlossary = $('#apply-glossary');

function clearGlossaryTimer() {
  clearTimeout(glossaryTimer);
  glossaryTimer = null;
}

function hideReview() {
  glossaryReview = null;
  $('#glossary-review').hidden = true;
  $('#glossary-conflicts').replaceChildren();
  $('#glossary-preview').textContent = '';
  restoreGlossary.hidden = true;
  applyGlossary.disabled = true;
}

function glossaryMessage(text, error = true) {
  const hint = $('#glossary-status');
  hint.textContent = text;
  hint.classList.toggle('error', error);
  hint.hidden = false;
}

function previewGlossary(review) {
  const { merge, choices } = review;
  const progress = $('#glossary-progress');
  progress.classList.remove('error');
  progress.textContent = merge.conflicts.length
    ? tr('已选择 {n} / {total} 条', { n: choices.size, total: merge.conflicts.length }) : '';
  try {
    review.preview = merge.resolve(choices);
    if (review.preview === '') progress.textContent = tr('保存后，自定义译法将为空。');
  } catch {
    review.preview = null;
    progress.classList.add('error');
    progress.textContent = tr('合并后超出术语表限制。请精简草稿后再保存。');
  }
  $('#glossary-preview').textContent = review.preview ?? '';
  $('#glossary-result').hidden = review.preview === null;
  applyGlossary.disabled = review.preview === null;
}

function showReview(merge, remote) {
  const previous = glossaryReview;
  const choices = new Map();
  const review = glossaryReview = { merge, remote, choices };
  const list = $('#glossary-conflicts');
  list.replaceChildren();
  const prior = new Map(previous?.merge.conflicts.map(item => [item.key, item]));
  merge.conflicts.forEach((item, index) => {
    const old = prior.get(item.key);
    if (old && old.local === item.local && old.remote === item.remote && previous.choices.has(item.key)) {
      choices.set(item.key, previous.choices.get(item.key));
    }
    const row = document.createElement('fieldset'), title = document.createElement('legend');
    const original = document.createElement('small');
    original.textContent = item.base === undefined ? tr('新增词条') : tr('原来是「{line}」', { line: item.base });
    title.append(item.source, original);
    row.append(title);
    for (const side of ['local', 'remote']) {
      const label = document.createElement('label'), radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'glossary-choice-' + index;
      radio.value = side;
      radio.checked = choices.get(item.key) === side;
      radio.addEventListener('change', () => {
        if (row.disabled || !radio.checked || glossaryReview !== review) return;
        choices.set(item.key, side);
        previewGlossary(review);
      });
      const raw = document.createElement('span');
      raw.dir = 'auto';
      raw.textContent = item[side] ?? tr('删除此条');
      label.append(radio, tr(side === 'local' ? '本页草稿' : '另一页'), raw);
      row.append(label);
    }
    list.append(row);
  });
  glossaryMessage(tr(previous ? '另一页又更新了术语表。请重新核对合并结果。'
    : '另一页也修改了以下词条。请逐条选择要保留的版本。'), false);
  $('#glossary-review').hidden = false;
  previewGlossary(review);
}

// A reviewed snapshot is never applied to a different saved version, even
// when the newer edit only touched unrelated words. Show the actual result.
function mergeGlossary(remote) {
  restoreGlossary.hidden = true;
  if (!glossaryReview && (remote === glossaryBase || remote === editor.value)) return editor.value;
  try {
    const merge = VersoGlossaryMerge(glossaryBase, editor.value, remote);
    if (merge.invalid) {
      hideReview();
      glossaryMessage(tr('另一页更新了术语表，部分行无法识别。请先复制草稿，再还原已保存的术语表进行核对。'));
      restoreGlossary.hidden = false;
    } else if (merge.conflicts.length || glossaryReview) {
      showReview(merge, remote);
    } else return merge.resolve();
  } catch {
    hideReview();
    glossaryMessage(tr('合并后超出术语表限制。请精简草稿后再保存。'));
  }
  return null;
}

function finishGlossary(value) {
  clearGlossaryTimer();
  hideReview();
  copyGlossary.hidden = true;
  drafts.delete('glossary');
  if (editor.value !== value) {
    const { selectionStart, selectionEnd, selectionDirection, scrollTop } = editor;
    // A line inserted above the caret should not move typing to another term.
    const old = '\n' + editor.value + '\n', next = '\n' + value + '\n';
    const start = old.lastIndexOf('\n', selectionStart);
    const line = old.slice(start, old.indexOf('\n', selectionStart + 1) + 1);
    const index = next.indexOf(line);
    const shift = index >= 0 && index === next.lastIndexOf(line) ? index - start : 0;
    editor.value = value;
    if (document.activeElement === editor) {
      editor.setSelectionRange(selectionStart + shift, selectionEnd + shift, selectionDirection);
      editor.scrollTop = scrollTop;
    }
  }
  checkGlossary(value);
  applyPendingLanguage();
}

function recheckGlossary(remote) {
  clearGlossaryTimer();
  if (remote === editor.value) return finishGlossary(remote);
  if (checkGlossary(editor.value, true) && mergeGlossary(remote) !== null) {
    glossaryTimer = setTimeout(saveGlossary, 600);
  }
}

// Serialize the read/merge/write transaction across extension windows. The
// last-moment read also handles tabs that haven't received onChanged yet.
async function withGlossaryLock(work) {
  const locks = globalThis.navigator?.locks;
  return locks?.request ? locks.request('verso-glossary', work) : work();
}

async function replacePreferences(values) {
  clearGlossaryTimer();
  replacingPreferences = true;
  try {
    // Wait for the current writer. A queued autosave must yield to the confirmed settings.
    await Promise.all([pendingGlossary, waitForModel()]);
    await withGlossaryLock(() => chrome.storage.local.set(values));
  } catch (error) {
    if (drafts.has('glossary')) glossaryTimer = setTimeout(saveGlossary, 600);
    throw error;
  } finally {
    replacingPreferences = false;
  }
}

async function saveGlossary(confirm = false) {
  if (glossaryPaused()) return false;
  clearGlossaryTimer();
  // Blur, export or undo can race the previous write. Read the draft only
  // after it finishes, including when the edit returns to the original text.
  while (pendingGlossary) await pendingGlossary;
  if (glossaryPaused()) return false;
  if (!drafts.has('glossary')) return true;
  const review = glossaryReview, draft = editor.value;
  if (review && (!confirm || review.preview === null)) return false;
  if (!checkGlossary(draft, true)) return false;
  const preview = review?.preview;
  const current = () => !glossaryPaused() && editor.value === draft && glossaryReview === review;
  if (review) {
    applyGlossary.disabled = true;
    for (const row of $('#glossary-conflicts').children) row.disabled = true;
  }
  const write = withGlossaryLock(async () => {
    if (!current()) return false;
    // If a delayed notification crossed the read, neither snapshot is known
    // to be newer. Read again while still holding the same lock.
    let version, stored;
    do {
      version = changesSeen.glossary;
      stored = await chrome.storage.local.get('glossary');
    } while (current() && version !== changesSeen.glossary);
    if (!current()) return false;
    const remote = committed.glossary = stored.glossary ?? '';
    const glossary = review && review.remote === remote ? preview : mergeGlossary(remote);
    if (glossary === null) return false;
    if (glossary !== remote) {
      await chrome.storage.local.set({ glossary });
      if (version !== changesSeen.glossary && committed.glossary !== glossary) {
        if (current()) recheckGlossary(committed.glossary);
        return false;
      }
      committed.glossary = glossary;
      // Later keystrokes were made against this draft, without the incoming
      // additions. The next transaction must merge those additions back in.
      glossaryBase = draft;
    }
    if (!current()) return false;
    finishGlossary(glossary);
    feedback(tr(glossary === draft ? '已保存' : '已合并并保存'));
    return true;
  }).catch(() => {
    if (current()) {
      glossaryMessage(tr('保存失败。草稿还在此页，请在关闭前重试。'));
      retryGlossary.hidden = false;
    }
    return false;
  });
  pendingGlossary = write;
  const result = await write;
  if (pendingGlossary === write) pendingGlossary = null;
  if (review && glossaryReview === review) {
    applyGlossary.disabled = false;
    for (const row of $('#glossary-conflicts').children) row.disabled = false;
  }
  return result;
}

function queueGlossary(event) {
  if (!drafts.has('glossary')) glossaryBase = committed.glossary ?? '';
  drafts.add('glossary');
  clearGlossaryTimer();
  hideReview();
  composingInput = event.isComposing === true;
  $('#glossary-jump').hidden = true;
  $('#glossary-status').hidden = true;
  retryGlossary.hidden = true;
  copyGlossary.hidden = false;
  copyGlossary.disabled = glossaryPaused();
  if (glossaryPaused()) return;
  if (!pendingGlossary && editor.value === committed.glossary) return finishGlossary(editor.value);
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
for (const button of [retryGlossary, applyGlossary]) {
  button.addEventListener('click', async () => {
    if (button.hidden || button.disabled || pendingGlossary) return;
    if (await saveGlossary(true)) editor.focus();
  });
}
restoreGlossary.addEventListener('click', () => {
  if (restoreGlossary.hidden || pendingGlossary || glossaryPaused()) return;
  finishGlossary(committed.glossary);
  editor.focus();
});
// A mouse click should copy the text before blur can save and hide this button.
copyGlossary.addEventListener('mousedown', event => event.preventDefault());
copyGlossary.addEventListener('click', async () => {
  if (copyGlossary.hidden || glossaryPaused()) return;
  const draft = editor.value;
  try {
    await navigator.clipboard.writeText(draft);
    feedback(tr('草稿已复制'));
  } catch {
    if (editor.value !== draft || glossaryPaused()) return;
    editor.focus();
    editor.select();
    feedback(tr('已选中草稿，请手动复制。'));
  }
});

let configured = false;
let hasUsage = false;
function renderConnection({ aiKey, aiBase }) {
  if (aiKey !== undefined) {
    configured = Verso.validKey(aiKey) && !!aiKey.trim();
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
  endpoint = Verso.serviceURL(aiBase)?.origin;
  renderModelStatus();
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
  const origins = [url.protocol + '//' + url.hostname + '/*'];
  if (await chrome.permissions.contains({ origins })) return;
  if (!(await chrome.permissions.request({ origins }))) throw new SettingsError(tr('未获得访问权限，请允许访问该站点后重试。'));
}

async function measureConnection(config) {
  const message = { type: 'VERSO_TEST_AI', config };
  const response = await command(message, 27000);
  if (response?.error) throw new SettingsError(Verso.problem(response.error).message);
  if (!Number.isFinite(response?.ms) || response.ms < 0) throw new SettingsError(tr('未收到测试结果，请重试。'));
  return Math.round(response.ms);
}

// 切换协议、主机或端口时不把原服务的凭据带过去。输入路径变化时保留同站点的密钥。
let original = null;
let keyOrigin, keyCleared = false;
let endpoint, oldOrigin;
const incompatible = (id, origin = endpoint) => origin === Verso.defaults.aiBase && /^(gpt-|claude-)/.test(id);
const permanent = url => url.origin === Verso.defaults.aiBase ||
  (url.protocol === 'https:' && /(^|\.)aihubmix\.com$/.test(url.hostname));
function connectionModelId(url) {
  if (url.origin !== Verso.defaults.aiBase) return connectionModel.value.trim();
  const id = committed.aiModel;
  return !validModelId(id) || incompatible(id, url.origin) ? Verso.defaults.aiModel : id;
}
function showDestination() {
  const url = Verso.serviceURL(baseField.value);
  const preview = $('#destination');
  const official = url?.origin === Verso.defaults.aiBase;
  $('#connection-model-row').hidden = !url || official || !original;
  if (!url || !original || original.stale) { preview.textContent = ''; return; }
  const id = connectionModelId(url);
  const sent = Verso.modelParams(id, url.href).model;
  const origin = url.protocol + '//' + url.hostname + '/*';
  const pathChanged = original.origin === url.origin && original.path !== url.pathname;
  const access = official || sent !== id ? tr('模型 {id} · 授权范围 {origin}', { id: sent, origin }) : tr('授权范围 {origin}', { origin });
  preview.textContent = [url.href, access,
    official && id !== committed.aiModel && tr('将改用默认模型。'), pathChanged && tr('同站路径已更改，请确认密钥适用于新路径。'),
    tr('字幕开启时会改用新连接。保存不会测试连通性。')].filter(Boolean).join(' · ');
}
$('#revoke-access').addEventListener('click', async () => {
  try {
    const { aiBase } = await Verso.settings('connection');
    const url = Verso.serviceURL(aiBase);
    if (!oldOrigin || !url || url.hostname === oldOrigin.hostname || permanent(oldOrigin)) throw new Error();
    const { captionSites = {} } = await chrome.storage.local.get('captionSites');
    for (const [site, pref] of Object.entries(captionSites)) {
      if ([site, ...(pref.embeds || [])].some(value => new URL(value).hostname === oldOrigin.hostname)) throw new Error();
    }
    const origins = [oldOrigin.protocol + '//' + oldOrigin.hostname + '/*'];
    if (!await chrome.permissions.remove({ origins })) throw new Error();
    $('#old-access').hidden = true;
    oldOrigin = null;
  } catch { feedback(tr('未能撤回授权，请在扩展详情中检查。'), true); }
});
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
  invalidateConnection();
}
function invalidateConnection() {
  // A new endpoint must never inherit a stale key or a pending permission grant.
  if (keyField.value.trim() === original.key) keyField.value = '';
  original = { stale: true };
  reveal(false);
  resetResult();
}
function resetResult() {
  showDestination();
  revision += 1;
  for (const field of [baseField, keyField, connectionModel]) field.setAttribute('aria-invalid', 'false');
  testButton.disabled = saveButton.disabled = !!original?.stale;
  updateRemoval();
  if (original?.stale) setResult(tr('其他标签页已更改连接。请取消并重新打开「管理连接」。'), 'error');
  else if (keyCleared) setResult(tr('已清空密钥输入框，请填写新服务的 API Key。'));
  else setResult('');
}

function updateRemoval() {
  const removing = !!original?.key && !keyField.value.trim();
  const changed = removing && original.origin !== Verso.serviceURL(baseField.value)?.origin;
  const warning = $('#remove-warning');
  testButton.disabled = removing || keyCleared || !!original?.stale;
  warning.hidden = !removing;
  warning.textContent = !removing ? '' : tr(changed
    ? '保存新地址会移除本机的旧密钥。再次翻译前需要填写新密钥。'
    : '这将从本机移除密钥。再次翻译前需要重新填写。');
  saveButton.classList.toggle('remove-key', removing);
  saveButton.textContent = tr(!removing ? '保存' : changed ? '保存并移除密钥' : '移除本机密钥');
}

function clearOldKey(url) {
  const key = keyField.value.trim();
  if (!url || !original || !key) return false;
  const switched = keyOrigin && keyOrigin !== url.origin;
  const reused = key === original.key && original.origin !== url.origin;
  // 静默回填不能撤销跨服务清空，需用户重新输入。
  if (!switched && !reused && !keyCleared) return false;
  keyField.value = '';
  keyOrigin = url.origin;
  keyCleared = true;
  reveal(false);
  resetResult();
  return true;
}

function clearDialog() {
  original = null;
  keyOrigin = undefined;
  keyCleared = false;
  resetResult();
  keyField.value = '';
  baseField.value = '';
  connectionModel.value = '';
  reveal(false);
}

function closeDialog() {
  clearDialog();
  dialog.close();
}

$('#manage').addEventListener('click', async () => {
  const manage = $('#manage');
  const opener = document.activeElement === $('#diagnostics-action') ? document.activeElement : manage;
  manage.disabled = true;
  try {
    await waitForModel();
    const before = connectionRevision;
    const beforeModel = changesSeen.aiModel;
    const { aiBase, aiKey, aiModel } = await Verso.settings('connection');
    if (connectionRevision !== before) throw new Error();
    // A successful write can precede its change notification. Preview and
    // test the model from this read unless a newer event already arrived.
    if (changesSeen.aiModel === beforeModel) syncModel(aiModel);
    clearDialog();
    const initial = Verso.serviceURL(aiBase);
    original = { origin: initial?.origin, path: initial?.pathname, key: aiKey.trim() };
    keyOrigin = initial?.origin;
    baseField.value = aiBase;
    keyField.value = aiKey;
    connectionModel.value = committed.aiModel;
    showDestination();
    $('#connection-title').textContent = tr(original.key ? '管理连接' : '配置连接');
    manage.disabled = false;
    opener.focus({ preventScroll: true });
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
keyField.addEventListener('input', () => {
  const url = Verso.serviceURL(baseField.value);
  if (url || !keyField.value.trim()) keyOrigin = url?.origin;
  keyCleared = false;
  resetResult();
});
connectionModel.addEventListener('input', resetResult);
function addressChanged() {
  const url = Verso.serviceURL(baseField.value);
  if (clearOldKey(url)) return;
  if (!keyField.value.trim()) keyOrigin = url?.origin;
  resetResult();
}
$('#official').addEventListener('click', () => {
  keyOrigin ??= Verso.serviceURL(baseField.value)?.origin;
  baseField.value = Verso.defaults.aiBase;
  addressChanged();
  keyField.focus();
});
baseField.addEventListener('input', addressChanged);
baseField.addEventListener('change', () => {
  // 先填密钥时，等地址输入完成再绑定，避免把尚未输完的主机名当成另一个服务。
  const url = Verso.serviceURL(baseField.value);
  if (!clearOldKey(url)) keyOrigin ??= url?.origin;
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
  keyOrigin = url.origin;
  const aiModel = connectionModelId(url);
  showDestination();
  if (!Verso.validKey(keyField.value)) return invalidConnection(keyField, tr('请先填写 API Key。'));
  const config = { aiBase: url.href.replace(/\/+$/, ''), aiKey: keyField.value.trim() };
  const removing = !!original.key && !config.aiKey;
  if (!config.aiKey && (testOnly || !removing)) return invalidConnection(keyField, tr('请先填写 API Key。'));
  // A password manager can clear a field without firing input. Never let
  // an ordinary “Save” click silently turn into a destructive action.
  if (removing && $('#remove-warning').hidden) return updateRemoval();
  // A half-edited model must never prevent local key removal.
  const validId = validModelId(aiModel);
  if (!validId && !removing) return invalidConnection(connectionModel, tr('请填写有效的模型 ID'));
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
      if (validId && aiModel !== committed.aiModel) config.aiModel = aiModel;
      const previous = Verso.serviceURL(original.origin);
      if (original.key !== config.aiKey || original.origin !== url.origin || original.path !== url.pathname) config.aiEpoch = crypto.randomUUID();
      if (config.aiKey && chrome.storage.local.setAccessLevel) {
        await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
        if (run !== revision || !dialog.open) return;
      }
      const beforeModel = changesSeen.aiModel;
      savingConnection = config;
      try { await chrome.storage.local.set(config); }
      finally { if (savingConnection === config) savingConnection = null; }
      if (run !== revision) return;
      renderConnection(config);
      if (previous && previous.hostname !== url.hostname && !permanent(previous)) {
        oldOrigin = previous;
        $('#old-access span').textContent = previous.origin;
        $('#old-access').hidden = false;
      }
      closeDialog();
      if (config.aiModel && changesSeen.aiModel === beforeModel) syncModel(config.aiModel);
      feedback(tr(removing ? '已移除本机密钥' : '已保存'));
      return;
    }
    const ms = await measureConnection({ ...config, aiModel });
    if (run !== revision) return;
    setResult(tr('连接成功 · {ms} ms', { ms }), 'ok');
  } catch (error) {
    if (run === revision) {
      setResult(error instanceof SettingsError ? error.message : tr('操作失败，请重试。'), 'error');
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
  const commands = await chrome.commands.getAll().catch(() => null);
  if (!commands) { $('#shortcut').textContent = tr('读取失败'); return; }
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
$('#change-shortcut').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }).catch(() => feedback(tr('无法打开快捷键设置，请重试。'), true)));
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
  committed.cacheSites = settings.cacheSites;
  committed.cachePending = !!settings.cachePending;
  if (!drafts.has('cacheSites')) {
    $('#cache-sites').value = settings.cacheSites;
    renderCacheState(settings.cacheSites);
  }
  committed.aiModel = settings.aiModel;
  if (!drafts.has('aiModel')) renderModel(settings.aiModel);
  renderConnection(settings);
  checkGlossary(editor.value);
  if (settings.invalidConnection) feedback(tr('未能读取设置，请刷新后重试'), true);
  if (settings.cachePending) cacheFeedback();
  updateServiceIcons();
  renderShortcut();
}
const optionsReady = load().then(() => true, () => {
  for (const field of document.querySelectorAll?.('input, select, textarea, button') || []) field.disabled = true;
  feedback(tr('未能读取设置，请刷新后重试'), true);
  return false;
});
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
  optionsReady.then(async ready => {
    if (!ready) return;
    let changed = false;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'session' && changes.versoUsage) {
        changed = true;
        renderUsage(changes.versoUsage.newValue);
      }
    });
    const { versoUsage } = await chrome.storage.session.get('versoUsage');
    if (!changed) renderUsage(versoUsage);
  }).catch(() => { $('#usage-detail').textContent = tr('用量记录不完整'); });
}

// A local allowlist. It cannot be enabled by importing someone else's settings.
function renderCacheState(text) {
  const n = new Set(text.split(/\r?\n/).map(name => name.trim()).filter(Boolean)).size;
  $('#cache-state').textContent = tr(!n ? '已关闭' : n === 1 ? '1 个域名' : '{n} 个域名', { n });
}
function cacheFeedback(text = '', error = false) {
  const result = $('#cache-result');
  result.classList.toggle('error', error || siteConflict || !!committed.cachePending);
  result.textContent = [
    siteConflict && tr('另一页刚更新了缓存域名。再次保存会用当前草稿覆盖该列表。'),
    text, committed.cachePending && pendingWarning()
  ].filter(Boolean).join(' ');
}
function finishSites() {
  siteConflict = false;
  sites.value = committed.cacheSites;
  renderCacheState(sites.value);
  saveSites.disabled = true;
  drafts.delete('cacheSites');
  applyPendingLanguage();
}
sites.addEventListener('input', () => {
  sites.setAttribute('aria-invalid', 'false');
  if (sites.value === committed.cacheSites) finishSites();
  else {
    drafts.add('cacheSites');
    $('#cache-state').textContent = tr('未保存');
    saveSites.disabled = false;
  }
  cacheFeedback();
});
function sameSites(unique) {
  const saved = new Set(committed.cacheSites.split('\n').filter(Boolean));
  return saved.size === unique.size && [...unique].every(name => saved.has(name));
}
saveSites.addEventListener('click', async () => {
  const names = sites.value.toLowerCase().split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const host = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
  if (names.some(name => name.length > 253 || !host.test(name))) {
    sites.setAttribute('aria-invalid', 'true');
    sites.focus();
    return cacheFeedback(tr('请每行填写一个域名，如 docs.example.com'), true);
  }
  const unique = new Set(names);
  // The reader checks exact hostnames. A different order or duplicate lines
  // haven't changed access and shouldn't evict this device's translations.
  if (sameSites(unique)) {
    finishSites();
    return cacheFeedback(committed.cachePending ? '' : tr('域名未变，已保留缓存。'));
  }
  const cacheSites = [...unique].join('\n');
  const before = changesSeen.cacheSites;
  saveSites.disabled = sites.disabled = clearCache.disabled = true;
  if (await save({ cacheSites, cachePending: true }, (text, error) => { if (error) cacheFeedback(text, true); })) {
    if (changesSeen.cacheSites === before) committed.cacheSites = cacheSites;
    const cleared = await confirmClear();
    // Clearing the old disk cache can take seconds. Its acknowledgement says
    // nothing about a different allowlist saved by another window meanwhile.
    if (!sameSites(unique)) {
      siteConflict = true;
      saveSites.disabled = false;
      cacheFeedback();
    } else {
      committed.cachePending = !cleared;
      finishSites();
      cacheFeedback(cleared ? tr('已保存') : '');
    }
  } else saveSites.disabled = false;
  sites.disabled = clearCache.disabled = false;
});
clearCache.addEventListener('click', async () => {
  const before = changesSeen.cacheSites;
  clearCache.disabled = true;
  const cleared = await confirmClear();
  if (before === changesSeen.cacheSites) committed.cachePending = !cleared;
  cacheFeedback(cleared && !committed.cachePending ? tr('已清除磁盘缓存') : '');
  clearCache.disabled = false;
});
