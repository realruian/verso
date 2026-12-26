const $ = selector => document.querySelector(selector);
const { t, problem } = Verso;
Verso.addMessages({
  '正在读取页面…': 'Checking page…',
  '正在读取服务…': 'Checking service…',
  '未能读取翻译服务，请重试。': 'Couldn’t check your translation service. Try again.',
  '重新读取': 'Check again', '读取失败': 'Unavailable',
  '重译选中段落': 'Retranslate selected paragraph',
  '页面响应超时，请重试或刷新网页。': 'Page timed out. Try again or reload the page.',
  '扩展已更新，旧页面保留了上次的内容。请先保存网页中的输入，再刷新网页。': 'Verso was updated. This tab still has content from the previous session. Save your work before reloading.',
  '页面已变化，请重新打开 Verso。': 'The page has changed. Reopen Verso.',
  '网页与扩展的连接已中断。请先保存网页中的输入，再刷新网页。': 'The page lost its connection to Verso. Save your work before reloading.',
  '我已保存，刷新网页': 'I’ve saved my work. Reload',
  '设置': 'Settings', '网页': 'Page', '视频': 'Video', '翻译为': 'Translate to',
  '自动检测': 'Auto-detect', '显示方式': 'Display', '双语对照': 'Bilingual', '仅译文': 'Translation only',
  '翻译模型': 'Model', '打开翻译服务': 'Open services', '随滚动翻译': 'Translate as you scroll',
  '翻译范围与用量': 'Translation scope and usage',
  '更新统计': 'Update count', '正在本机统计…': 'Counting on this device…',
  '暂时无法统计，请重试。': 'Couldn’t count this page. Try again.',
  '已发现 1 段': '1 section found', '已发现 {n} 段': '{n} sections found',
  '原文 1 个字符': '1 source character', '原文 {n} 个字符': '{n} source characters',
  '已完成 {n}': '{n} done', '排队中 {n}': '{n} queued', '翻译中 {n}': '{n} in progress', '失败 {n}': '{n} failed',
  '附近约 1 段，{chars}。滚动时继续翻译。': 'About 1 section nearby, {chars}. Scroll to translate more.',
  '附近约 {n} 段，{chars}。滚动时继续翻译。': 'About {n} sections nearby, {chars}. Scroll to translate more.',
  '随滚动翻译附近段落。': 'Nearby sections translate as you scroll.',
  '整页模式会尝试翻译所有已发现的段落。': 'Whole page mode tries to translate every section found.',
  '显示上次翻译的统计。': 'Showing counts from the last translation.',
  '含 1 个可访问的嵌入页。': 'Includes 1 accessible embedded page.',
  '含 {n} 个可访问的嵌入页。': 'Includes {n} accessible embedded pages.',
  '部分内容未计入。': 'Some content was not counted.',
  '仅在本机统计。加载或隐藏内容时数字会变，缓存和重试会影响实际用量。':
    'Counted locally. Loading or hiding text changes totals. Cache hits and retries affect usage.',
  '{count} 段待译': '{count} left',
  '关闭后将尝试翻译整页，可能增加用量。': 'Turn off to translate the whole page. This may increase usage.',
  '开启后，滚动到附近时再翻译。': 'Turn on to translate sections as you approach them.',
  '翻译服务': 'Service',
  '配置翻译服务': 'Set up translation', '未配置密钥': 'No API key',
  '重试失败的 1 段': 'Retry 1 section', '重试失败的 {count} 段': 'Retry {count} sections',
  '中文字幕': 'Chinese captions',
  '请先配置翻译服务，再开启中文字幕。': 'Set up translation before turning on Chinese captions.',
  '记住本站的字幕开关': 'Remember captions on this site',
  '下次沿用开关状态。翻译时会向所选 AI 服务发送字幕，可能收费。': 'Use this choice on future visits. Captions go to your AI service when on. Charges may apply.',
  '包含嵌入播放器 {hosts}。': 'Includes embedded players on {hosts}.',
  '允许访问播放器 {host}': 'Allow access to player at {host}',
  '未授权。仍可在本页手动开启字幕。': 'Access declined. You can still turn on captions for this page.',
  '未能保存本站偏好，请重试。': 'Could not save this site preference. Try again.',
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
  '重试': 'Retry', '无法打开，请从扩展设置中查看。': 'Open Settings from the extension menu.'
});
const ui = {
  host: $('#host'), target: $('#target'), primary: $('#primary'), action: $('#action'), key: $('#key'),
  status: $('#status'), display: $('#display'), engine: $('#engine'), lazy: $('#lazy'), restore: $('#restore-original'),
  scopeRow: $('#scope-row'), scopeHint: $('#scope-hint'), scopeCount: $('#scope-count'),
  usage: $('#usage'), usageSummary: $('#usage-summary'), usageProgress: $('#usage-progress'),
  usageScope: $('#usage-scope'), usageNote: $('#usage-note'), usageRefresh: $('#usage-refresh'),
  captions: $('#captions'), subtitleRow: $('#subtitle-row'), hint: $('#caption-hint'), captionService: $('#caption-service'),
  remember: $('#remember-captions'), rememberRow: $('#remember-row'), rememberHint: $('#remember-hint'), access: $('#access-player'),
  refreshSelection: $('#refresh-selection'), feedback: $('#feedback'), resolve: $('#resolve'), languages: $('#languages'), options: $('#page-options')
};
let tab, settings;
let settingsRequest, serviceState = '';
let checking = true;
let blocked = '', failure = '';
let pending = null;
let mediaOnly = false;
let resolution = '';
let servicePrimary = false;
let retryRequest;
let successTimer, retryTimer;
let successHidden = false;
let page = { mode: 'idle' };
const showingTranslation = () => page.mode === 'translating' || page.mode === 'translated';
// A saved choice belongs to this page. A preference change in another tab
// must not turn “Show translation” into a new request.
const deferTarget = () => ['original', 'stale', 'error'].includes(page.mode);
const nextTarget = () => deferTarget() && page.desiredTarget !== page.target && page.desiredTarget;
let mainDocument, checkingDocument, navigated = false, probingDocument = false;
const players = new Map();
// A progress message or countdown may arrive while a preference is saving.
// Keep the user's choice visible until that write succeeds or rolls back.
const edits = {};
const committed = {};
let editId = 0;
let site = '', embedded = '', mediaMessage = '', savingSite = false;
let youtube = false, detected = false, remembered = false;
let embedOrigins = [], savedEmbeds = [];
let siteRevision = 0;
function readSitePreference(records) {
  const preference = records?.[site];
  remembered = !!preference;
  savedEmbeds = Array.isArray(preference?.embeds) ? preference.embeds : [];
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  const service = changes.aiKey || changes.aiBase || changes.aiModel;
  const reading = ['target', 'display', 'scope'].filter(key => changes[key]);
  if (settings) {
    for (const key of reading) settings[key] = Verso.preference(key, changes[key].newValue);
    if (service) refreshService();
    else if (reading.length) render();
  } else if (service || reading.length || changes.uiLanguage) {
    // The first snapshot may already be out of date before the tab query returns.
    settingsRequest = send({ type: 'VERSO_POPUP_SETTINGS' });
  }
  if (!site || !changes.captionSites) return;
  // A different window can forget this site while its player is being probed.
  siteRevision++;
  readSitePreference(changes.captionSites.newValue);
  renderRememberHint();
  renderCaptions();
});

// The worker validates the endpoint and key. Never infer service readiness from
// a storage event or copy a credential into the popup's settings.
async function refreshService() {
  const request = settingsRequest = send({ type: 'VERSO_POPUP_SETTINGS' });
  if (edits.target) edits.target.keepOriginal = true;
  serviceState = 'checking';
  renderPageService();
  render();
  const result = await request;
  if (request !== settingsRequest) return;
  serviceState = !result || result.error ? 'failed' : '';
  if (!serviceState) {
    settings.configured = result.configured;
    settings.aiModel = result.aiModel;
  }
  renderPageService();
  render();
}
function renderRememberHint() {
  const hosts = (remembered ? savedEmbeds : embedOrigins).flatMap(origin => {
    try {
      const url = new URL(origin);
      return /^https?:$/.test(url.protocol) && origin === url.origin ? [url.host] : [];
    } catch { return []; }
  });
  const label = t('下次沿用开关状态。翻译时会向所选 AI 服务发送字幕，可能收费。');
  ui.rememberHint.textContent = hosts.length ? label + ' ' + t('包含嵌入播放器 {hosts}。', { hosts: hosts.join(', ') }) : label;
}
function renderCaptions() {
  const states = [...players.values()];
  const enabled = states.length ? states.some(state => state.enabled) : !!page.captions;
  if (!pending) ui.captions.checked = enabled;
  const missing = settings?.configured === false;
  const needsKey = missing && !enabled;
  ui.captions.disabled = navigated || !!checkingDocument || checking || !!pending || savingSite || (!detected && !!embedded) || needsKey || (!!serviceState && !enabled);
  const code = Verso.captionSummary(states.map(state => state.code)) || page.captionCode;
  ui.captionService.hidden = servicePrimary || (!needsKey && code !== 'services' && code !== 'payment') || (!detected && !!embedded);
  ui.captionService.disabled = checking || !!pending;
  if (!ui.captionService.hidden) ui.captionService.textContent = t(missing ? '配置翻译服务' : '检查翻译服务');
  const hint = mediaMessage || (!detected && embedded ? Verso.captionLabel('restricted')
    : needsKey ? t('请先配置翻译服务，再开启中文字幕。')
    : code && code !== 'off' ? Verso.captionLabel(code) : t('播放时，将视频已有的字幕译成中文。'));
  if (ui.hint.textContent !== hint) ui.hint.textContent = hint;
  ui.hint.classList.toggle('error', !!mediaMessage || (!detected && !!embedded) ||
    ['empty', 'unreadable', 'unsupported', 'services', 'payment', 'failed', 'limited', 'unsaved', 'disconnected'].includes(code));
  ui.rememberRow.hidden = ui.rememberHint.hidden = !site || youtube || !detected;
  ui.remember.disabled = ui.access.disabled = navigated || checking || !!pending || savingSite;
  if (!savingSite) ui.remember.checked = remembered;
  ui.access.hidden = !embedded;
  if (embedded) ui.access.textContent = t('允许访问播放器 {host}', { host: new URL(embedded).host });
}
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
    return { error: '网页连接中断，请刷新' };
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
  if (navigated) return { message: t('页面已变化，请重新打开 Verso。') };
  if (!blocked && page.needsRefresh) {
    return { message: t('扩展已更新，旧页面保留了上次的内容。请先保存网页中的输入，再刷新网页。'),
      action: page.refreshDocument ? 'reloadPage' : '' };
  }
  if (!blocked && serviceState === 'failed') {
    return { message: t('未能读取翻译服务，请重试。'), action: 'readSettings' };
  }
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
    const info = problem(page.errorCode, page.retryAt);
    return { ...info, message: Verso.failureText(page.failed, info.message) };
  }
  if (page.mode === 'stale') return { message: t('设置已更新，重新翻译后生效。') };
  if (page.incomplete) return problem('网页连接中断，请刷新');
  if (page.mode !== 'translated') return {};
  if (page.noticeCode) return problem(page.noticeCode);
  if (page.blockedFrames) return { message: t('有 {count} 处嵌入内容无法翻译。', { count: page.blockedFrames }) };
  if (page.completion === 'empty') return { message: t('当前页面没有可翻译的文字。') };
  if (successHidden) return {};
  const text = page.completion === 'none' ? '无需翻译' :
    page.completion === 'visible' ? '当前内容已翻译' : '翻译完成';
  return { message: t(text), success: true, brief: true };
}

function retryLabel() {
  if (nextTarget()) return t('翻译此页');
  if (Verso.errorCode(failure || page.errorCode) === 'noRetry') return t('重新翻译');
  if (!(page.failed > 0)) return t('重试');
  return page.failed === 1 ? t('重试失败的 1 段') : t('重试失败的 {count} 段', { count: page.failed });
}

function renderFeedback({ message = '', action, success, brief }) {
  if (action === 'reload') {
    message = t('网页与扩展的连接已中断。请先保存网页中的输入，再刷新网页。');
    if (page.mode === 'error' && page.errorCode === 'reload') message = Verso.failureText(page.failed, message);
    if (!mainDocument) {
      action = '';
      // YouTube skips the ordinary video probe. Only ask for the top document
      // when offering recovery, never after the user has confirmed a reload.
      if (youtube && !probingDocument) {
        probingDocument = true;
        chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => window === top })
          .then(([frame]) => {
            if (!navigated && frame?.result && frame.frameId === 0 && frame.documentId) {
              mainDocument = frame.documentId;
              render();
            }
          }).catch(() => {});
      }
    }
  }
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
  ui.status.classList.toggle('error', !!failure || (!blocked && (page.mode === 'error' || serviceState === 'failed')));
  // The main button already retries a failed page translation.
  resolution = action === 'retry' && !retryRequest ? '' : action;
  if (servicePrimary && action === 'services') {
    resolution = settings.configured && page.mode === 'error' ? 'retryPage' : '';
  }
  ui.resolve.hidden = !resolution;
  ui.resolve.disabled = !!checkingDocument || !!pending || !!edits.target || serviceState === 'checking';
  ui.restore.hidden = navigated || !!blocked || mediaOnly || !message || !['error', 'stale'].includes(page.mode) ||
    !(page.canRestore ?? page.completed > 0);
  ui.restore.disabled = !!pending;
  if (resolution) ui.resolve.textContent = resolution === 'retryPage' ? retryLabel()
    : t({ services: '检查翻译服务', access: '扩展详情', reload: '我已保存，刷新网页', reloadPage: '我已保存，刷新网页',
      retry: '重试', readSettings: '重新读取' }[resolution]);
}

function renderPageService() {
  const model = Verso.models.find(item => item.id === settings.aiModel);
  const name = model?.label || t('自定义模型');
  const configured = !!settings.configured;
  $('#model-label').textContent = t(configured ? '翻译模型' : '翻译服务');
  $('#model-name').textContent = serviceState ? t(serviceState === 'checking' ? '正在读取服务…' : '读取失败')
    : configured ? name : t('未配置密钥');
  ui.engine.title = t('打开翻译服务') + (serviceState ? '' : ' · ' + settings.aiModel);
  updateServiceIcons();
}

// Only an explicit expansion on an idle page reads the DOM. Count in the
// isolated world and bind the second pass to the same documents, not frame IDs.
let preview;
const countable = n => Number.isSafeInteger(n) && n >= 0;
async function inspectUsage(request) {
  const tabId = tab.id;
  const load = target => chrome.scripting.executeScript({
    target, files: ['content/segments.js'], injectImmediately: true
  });
  const documents = await load({ tabId, allFrames: true }).catch(() => load({ tabId }));
  const main = documents.find(frame => frame.frameId === 0)?.documentId;
  if (!main || request !== preview || !ui.usage.open || pending?.type === 'VERSO_START') return;
  const ids = documents.map(frame => frame.documentId).filter(Boolean);
  const read = documentIds => chrome.scripting.executeScript({
    target: { tabId, documentIds }, injectImmediately: true, args: [request.target],
    func: target => /^(https?|file):$/.test(location.protocol) && globalThis.VersoSegments?.estimate(target)
  });
  const frames = await read(ids).catch(error => {
    if (ids.length === 1 || request !== preview) throw error;
    return read([main]);
  });
  const result = { total: 0, sourceChars: 0, nearby: 0, nearbyChars: 0, includedFrames: 0 };
  let countedMain = false, embeds = 0;
  const remaining = new Set(ids);
  for (const { frameId, documentId, result: item } of frames) {
    if (!item || ![item.total, item.sourceChars, item.nearby, item.nearbyChars, item.embeds].every(countable) ||
        item.nearby > item.total || item.nearbyChars > item.sourceChars || !remaining.delete(documentId)) continue;
    if (frameId === 0 && documentId === main) countedMain = true;
    else if (frameId) result.includedFrames++;
    else continue;
    result.total += item.total;
    result.sourceChars += item.sourceChars;
    result.nearby += item.nearby;
    result.nearbyChars += item.nearbyChars;
    if (item.nearbyUnknown) result.nearbyUnknown = true;
    embeds += item.embeds;
    if (item.partial) result.partial = true;
  }
  if (embeds > result.includedFrames || documents.length > result.includedFrames + 1) result.partial = true;
  return countedMain ? result : null;
}

async function readUsage(request) {
  let timer, counts;
  try {
    counts = await Promise.race([
      inspectUsage(request),
      new Promise(resolve => { timer = setTimeout(resolve, 3000); })
    ]);
  } catch { /* The page or an embedded document may have navigated away. */ }
  finally { clearTimeout(timer); }
  if (request !== preview) return;
  preview = { target: request.target, counts };
  renderUsage();
}

function renderUsage() {
  ui.usage.hidden = checking || !!blocked || mediaOnly || !!page.needsRefresh;
  const idle = page.mode === 'idle';
  if (!idle || ui.usage.hidden || !ui.usage.open) preview = null;
  if (ui.usage.hidden || !ui.usage.open || pending?.type === 'VERSO_START') return;
  if (idle && !navigated && preview?.target !== ui.target.value) {
    preview = { target: ui.target.value, busy: true };
    readUsage(preview);
  }
  const data = idle ? preview?.counts : page;
  const set = (el, value) => {
    el.hidden = !value;
    if (el.textContent !== value) el.textContent = value;
  };
  const num = (key, n) => t(key, { n: n.toLocaleString(Verso.locale()) });
  const busy = !!preview?.busy;
  ui.usageRefresh.hidden = navigated || !idle;
  // Retain keyboard focus on the refresh button while the count changes.
  ui.usageRefresh.setAttribute('aria-disabled', String(busy));
  if (!countable(data?.total)) {
    set(ui.usageSummary, t(busy ? '正在本机统计…' : '暂时无法统计，请重试。'));
    for (const el of [ui.usageProgress, ui.usageScope, ui.usageNote]) set(el, '');
    return;
  }
  const { total, sourceChars, completed, queued, failed, includedFrames } = data;
  const size = num(total === 1 ? '已发现 1 段' : '已发现 {n} 段', total);
  const chars = n => num(n === 1 ? '原文 1 个字符' : '原文 {n} 个字符', n);
  set(ui.usageSummary, countable(sourceChars) ? size + ' · ' + chars(sourceChars) : size);
  const progress = [];
  const paused = ['stale', 'original'].includes(page.mode);
  if (!idle) {
    progress.push(num('已完成 {n}', completed || 0));
    if (!paused && countable(queued)) {
      progress.push(num('排队中 {n}', queued));
      const active = total - (completed || 0) - (failed || 0) - queued;
      if (active > 0) progress.push(num('翻译中 {n}', active));
    }
    if (failed) progress.push(num('失败 {n}', failed));
  }
  set(ui.usageProgress, progress.join(' · '));
  let scope;
  if (paused) scope = t('显示上次翻译的统计。');
  else if (!ui.lazy.checked) scope = t('整页模式会尝试翻译所有已发现的段落。');
  else if (idle && total && !data.nearbyUnknown) {
    scope = t(data.nearby === 1 ? '附近约 1 段，{chars}。滚动时继续翻译。' : '附近约 {n} 段，{chars}。滚动时继续翻译。',
      { n: data.nearby.toLocaleString(Verso.locale()), chars: chars(data.nearbyChars) });
  } else scope = t('随滚动翻译附近段落。');
  const coverage = [scope];
  if (includedFrames) coverage.push(num(includedFrames === 1 ? '含 1 个可访问的嵌入页。' : '含 {n} 个可访问的嵌入页。', includedFrames));
  if (data.partial || data.incomplete || data.blockedFrames || !countable(sourceChars)) coverage.push(t('部分内容未计入。'));
  set(ui.usageScope, coverage.join(Verso.locale() === 'en' ? ' ' : ''));
  set(ui.usageNote, t('仅在本机统计。加载或隐藏内容时数字会变，缓存和重试会影响实际用量。'));
}
ui.usage.addEventListener('toggle', renderUsage);
ui.usageRefresh.addEventListener('click', () => {
  if (preview?.busy || !ui.usage.open) return;
  preview = null;
  renderUsage();
});
chrome.tabs.onUpdated?.addListener(async (id, info) => {
  if (tab?.id !== id || navigated) return;
  // A child iframe can also change tab.status. Only invalidate the popup if
  // the top document changed. Recheck after commit even for a same-URL reload.
  const doc = mainDocument || page.refreshDocument;
  if (info.url && info.url !== tab.url) navigated = true;
  else if (info.status === 'loading' || (doc && info.status === 'complete')) {
    if (doc) {
      const check = checkingDocument = chrome.scripting.executeScript({
        target: { tabId: id, documentIds: [doc] }, injectImmediately: true,
        func: url => window === top && location.href === url, args: [tab.url]
      }).catch(() => []);
      render();
      const [frame] = await check;
      if (check !== checkingDocument) return;
      checkingDocument = null;
      if (frame?.result !== true || frame.frameId !== 0 || frame.documentId !== doc) navigated = true;
    } else navigated = true;
  } else return;
  if (navigated) preview = retryRequest = null;
  render();
});

function renderScope() {
  const lazy = (edits.scope?.value || settings.scope) === 'lazy';
  ui.lazy.checked = lazy;
  // Only show queued work. In-flight and failed items have their own status.
  const count = lazy && !checking && !pending && page.mode === 'translated' && page.scope === 'lazy' &&
    page.completion === 'visible' && Number.isSafeInteger(page.deferred) && page.deferred > 0 ? page.deferred : 0;
  const label = count ? t('{count} 段待译', { count: count.toLocaleString(Verso.locale()) }) : '';
  const help = t(lazy ? '关闭后将尝试翻译整页，可能增加用量。' : '开启后，滚动到附近时再翻译。');
  const hint = label ? label + (Verso.locale() === 'en' ? '. ' : '。') + help : help;
  ui.scopeCount.hidden = !count;
  if (ui.scopeCount.textContent !== label) ui.scopeCount.textContent = label;
  if (ui.scopeHint.textContent !== hint) ui.scopeRow.title = ui.scopeHint.textContent = hint;
}

function render() {
  if (!settings) {
    if (serviceState) {
      ui.languages.hidden = ui.options.hidden = ui.subtitleRow.hidden = true;
      ui.primary.hidden = ui.primary.disabled = true;
      renderFeedback({ message: t(serviceState === 'checking' ? '正在读取服务…' : '未能读取翻译服务，请重试。'),
        action: 'readSettings' });
      ui.restore.hidden = true;
    }
    return;
  }
  const starting = pending?.type === 'VERSO_START';
  const active = showingTranslation();
  const restoreTranslation = page.mode === 'original' && !nextTarget();
  const info = starting || checking ? {} : feedback();
  const missing = !settings.configured;
  // A connection problem shouldn't take away an existing translation or the original.
  servicePrimary = !blocked && !mediaOnly && !starting && !active && !restoreTranslation &&
    (missing || (info.action === 'services' && !retryRequest));
  // A separate warning (e.g. a disconnected iframe) can own the status line.
  // It cannot shorten the page's rate-limit window.
  const cooldown = page.mode === 'error' && page.errorCode === 'limited' ? problem('limited', page.retryAt) : null;
  const waiting = !servicePrimary && !starting && !!cooldown?.countdown;
  clearTimeout(retryTimer);
  if (cooldown?.nextTick) retryTimer = setTimeout(render, cooldown.nextTick);
  const label = checking ? t('正在读取页面…') : waiting ? cooldown.countdown
    : servicePrimary ? t(missing ? '配置翻译服务' : '检查翻译服务')
    : starting ? t('翻译中…') : active ? t('显示原文') : restoreTranslation ? t('显示译文')
    : page.mode === 'error' ? retryLabel() : page.mode === 'stale' ? t('重新翻译') : t('翻译此页');
  if (ui.action.textContent !== label) ui.action.textContent = label;
  ui.key.hidden = !ui.key.textContent || !!blocked || checking || waiting || servicePrimary || (page.mode === 'error' && page.failed > 0);
  ui.primary.setAttribute('aria-describedby', ui.key.hidden ? 'status' : 'key status');
  ui.languages.hidden = ui.primary.hidden = ui.options.hidden = !!blocked || mediaOnly || !!page.needsRefresh;
  if (blocked) ui.subtitleRow.hidden = true;
  ui.primary.setAttribute('aria-busy', String(checking || starting || (!active && serviceState === 'checking') ||
    (servicePrimary && pending?.type === 'VERSO_OPEN_SETTINGS')));
  const unavailable = navigated || !!checkingDocument || checking || !!(pending || blocked || page.needsRefresh);
  ui.display.disabled = ui.lazy.disabled = navigated;
  ui.target.disabled = unavailable || !!serviceState;
  ui.primary.disabled = unavailable || waiting || !!edits.target || (!active && !!(serviceState || edits.display || edits.scope));
  ui.engine.disabled = !!pending;
  ui.refreshSelection.hidden = checking || !!blocked || mediaOnly || page.mode !== 'translated' || !page.selectedParagraph;
  ui.refreshSelection.disabled = unavailable || !!edits.target || !!serviceState || missing;
  const target = edits.target?.value || pending?.target || nextTarget() || (page.mode !== 'idle' && page.target) || settings.target;
  const display = edits.display?.value || settings.display;
  if (ui.target.value !== target) ui.target.value = target;
  if (ui.display.value !== display) ui.display.value = display;
  renderScope();
  renderUsage();
  renderCaptions();
  renderFeedback(info);
  if (resolution === 'retryPage' && cooldown?.countdown) {
    ui.resolve.disabled = true;
    ui.resolve.textContent = cooldown.countdown;
  }
}

async function refreshPage() {
  // 后台合并的进度推送会替换 page。查询期间若收到新进度，丢弃旧快照。
  const before = page;
  const state = await send({ type: 'VERSO_GET_STATE', tabId: tab.id });
  if (page !== before) return;
  if (!state?.mode || state.incomplete) failure = state?.error || '网页连接中断，请刷新';
  if (state?.mode) {
    page = Verso.pageState(state);
    successHidden = state.mode === 'translated';
  }
}

function detectPage(url) {
  const { hostname, pathname, searchParams } = new URL(url);
  if (/^(?:www\.|m\.)?youtube\.com$/i.test(hostname)) {
    youtube = true;
    ui.subtitleRow.hidden = !((pathname === '/watch' && searchParams.has('v')) || /^\/(shorts|live|embed)\/[^/]+/.test(pathname));
    return;
  }
  site = !tab.incognito && /^https?:/i.test(url) ? new URL(url).origin : '';
  const before = siteRevision;
  const probe = target => chrome.scripting.executeScript({ target, files: ['content/video-visit.js', 'content/video-probe.js'], injectImmediately: true });
  const inspection = probe({ tabId: tab.id, allFrames: true })
    .catch(() => probe({ tabId: tab.id })).catch(() => { failure = '网页连接中断，请刷新'; return []; });
  return Promise.all([inspection, chrome.storage.local.get('captionSites').catch(() => { failure = '存储不可用'; return {}; })]).then(([frames, stored]) => {
    const root = frames.find(frame => frame.frameId === 0);
    if (!navigated) mainDocument ||= root?.documentId;
    const top = root?.result;
    const main = top?.kind ?? top;
    if (main === 'pdf' || (main == null && /\.pdf$/i.test(pathname))) blocked = '暂不支持翻译 PDF';
    if (main === 'media') blocked = '当前页面没有可翻译的文字。';
    mediaOnly = main === 'video-only';
    const origins = new Set(frames.map(f => f.result?.origin));
    embedded = top?.embeds?.find(value => !origins.has(value)) || '';
    if (siteRevision === before) readSitePreference(stored.captionSites);
    embedOrigins = [];
    detected = false;
    for (const { frameId, result } of frames) {
      const kind = result?.kind ?? result;
      if (kind !== 'video' && kind !== 'video-only') continue;
      detected = true;
      if (frameId && result?.origin && result.origin !== site && /^https?:/.test(result.origin)) embedOrigins.push(result.origin);
      if (result?.status && !players.has(frameId)) players.set(frameId, result.status);
    }
    embedOrigins = [...new Set(embedOrigins)];
    renderRememberHint();
    if (detected && frames.some(f => f.result?.kind && f.result.connected === false) &&
        !frames.some(f => f.result?.connected)) mediaMessage = Verso.captionLabel('disconnected');
    ui.subtitleRow.hidden = !detected && !embedded && !players.size;
    render();
  });
}

async function load() {
  settingsRequest = send({ type: 'VERSO_POPUP_SETTINGS' });
  // The shortcut is only a hint. An unavailable or slow command service must
  // never hold up the page action or the status request.
  chrome.commands.getAll().then(commands => {
    const keys = commands.find(command => command.name === 'toggle-translation')?.shortcut;
    ui.key.title = ui.key.textContent = keys || '';
    if (!checking) render();
  }).catch(() => {});
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = tab?.url || '';
  ui.host.textContent = ui.host.title = hostLabel(url);
  blocked = tab ? Verso.restriction(url) : '没有可翻译的页面';
  if (!blocked && /^file:/i.test(url) && !(await new Promise(resolve => chrome.extension.isAllowedFileSchemeAccess(resolve)))) {
    blocked = '请在扩展详情页开启“允许访问文件网址”';
  }
  const live = !blocked && refreshPage();
  let read, stored;
  do {
    read = settingsRequest;
    stored = await read;
  } while (read !== settingsRequest);
  if (!stored || stored.error) {
    serviceState = 'failed';
    return;
  }
  serviceState = '';
  settings = stored;
  Verso.setLocale(settings.uiLanguage);
  Verso.fillSelect(ui.target);
  Verso.localize(document);
  ui.host.textContent = ui.host.title = hostLabel(url);
  renderPageService();
  if (!blocked) {
    detectPage(url);
    await live;
    if (page.captions == null && /^(?:www\.|m\.)?youtube\.com$/.test(new URL(url).hostname)) {
      showPage();
      const preference = await chrome.storage.local.get(['subtitleOn', 'subtitleEngine']).catch(() => { failure = '存储不可用'; return {}; });
      if (page.captions != null) return;
      const expected = Verso.aiCaptionsEnabled(preference);
      if (/^https:\/\/(www|m)\.youtube\.com\//.test(url)) {
        send({ type: 'VERSO_ENSURE_YOUTUBE', tabId: tab.id }).then(async result => {
          if (!result?.ok) throw new Error();
          if (page.captions == null) await refreshPage();
          if (page.captions == null || (expected && !page.captions && page.mode === 'idle')) failure = '网页连接中断，请刷新';
        }).catch(() => { failure = '网页连接中断，请刷新'; }).finally(render);
      }
    }
  }
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === 'VERSO_CAPTION_STATUS' && tab && sender.tab?.id === tab.id) {
    if (message.removed) {
      players.delete(sender.frameId);
      if (!players.size && !youtube) {
        detected = false;
        page.captions = false;
        page.captionCode = 'off';
        ui.subtitleRow.hidden = !embedded;
      }
    } else {
      players.set(sender.frameId, { enabled: message.enabled, code: message.code });
      if (sender.frameId && /^https?:/.test(sender.origin) && sender.origin !== site && !embedOrigins.includes(sender.origin)) {
        embedOrigins.push(sender.origin);
        renderRememberHint();
      }
      if (mediaMessage === Verso.captionLabel('disconnected')) mediaMessage = '';
    }
    if (players.size && !youtube) {
      detected = true;
      ui.subtitleRow.hidden = false;
    }
    renderCaptions();
    return;
  }
  if (message?.type !== 'VERSO_TAB_PROGRESS' || !tab || message.tabId !== tab.id || sender.tab) return;
  if (page.operationId && message.state.operationId && message.state.operationId < page.operationId) return;
  if (edits.target && message.state.mode === 'original' && page.mode !== 'original') edits.target.keepOriginal = true;
  if (message.state.operationId !== page.operationId || message.state.mode !== 'translated' || page.mode !== 'translated') successHidden = false;
  // An unrelated progress report must not erase a failed user command.
  if (failure && Verso.errorCode(failure) === 'noRetry' &&
      (message.state.operationId !== page.operationId || message.state.mode !== 'error')) failure = '';
  page = Verso.pageState(message.state);
  if (settings && checking) showPage();
  else render();
});

async function action(type, extra = {}) {
  while (checkingDocument) await checkingDocument;
  if (navigated || checking || blocked || !tab || pending) return false;
  failure = '';
  retryRequest = null;
  pending = { type, tabId: tab.id, ...extra };
  if (type === 'VERSO_START' && mainDocument) pending.documentId = mainDocument;
  const focused = document.activeElement;
  ui.captions.disabled = true;
  render();
  const result = await send(pending);
  if (result?.active === false) page.captions = false;
  if (!result?.ok) {
    if (result?.navigated) navigated = true;
    else if (result?.needsRefresh) page = { ...page, needsRefresh: true, refreshDocument: result.refreshDocument };
    else if (type === 'VERSO_CAPTION_TOGGLE') mediaMessage = Verso.captionLabel(result?.code || 'disconnected');
    else failure = result?.error || '操作失败，请刷新网页后重试';
    if (type !== 'VERSO_START' && type !== 'VERSO_CAPTION_TOGGLE') retryRequest = { type, extra };
  }
  else if (type === 'VERSO_SET_SUBTITLES' || type === 'VERSO_CAPTION_TOGGLE') page.captions = result.active ?? extra.enabled;
  else if (type === 'VERSO_START') page.target = extra.target;
  else if (type === 'VERSO_SET_MODE') await refreshPage();
  if (result?.incomplete) failure = '网页连接中断，请刷新';
  pending = null;
  ui.captions.disabled = false;
  render();
  if (focused && document.activeElement === document.body && !focused.disabled && !focused.hidden) {
    focused.focus({ preventScroll: true });
  }
  return !!result?.ok && !result.incomplete;
}

ui.refreshSelection.addEventListener('click', async () => {
  if (ui.refreshSelection.hidden || ui.refreshSelection.disabled) return;
  if (await action('VERSO_REFRESH_SELECTION', { operationId: page.operationId || 0 })) window.close();
});

async function startPage() {
  if (page.mode === 'error' && page.errorCode === 'limited' && page.retryAt > Date.now()) return;
  const retryOnly = page.mode === 'error' && !nextTarget() && page.failed > 0 && Verso.errorCode(failure || page.errorCode) !== 'noRetry';
  if (await action('VERSO_START', { target: ui.target.value, retryOnly })) window.close();
}

async function resolveIssue(kind, diagnose = false) {
  if (pending || !kind) return;
  try {
    if (kind === 'readSettings') return settings ? refreshService() : initialize();
    if (kind === 'retryPage') return startPage();
    if (kind === 'retry' && retryRequest) return action(retryRequest.type, retryRequest.extra);
    if (kind === 'services') {
      pending = { type: 'VERSO_OPEN_SETTINGS', ...(diagnose && settings?.configured && { diagnostics: true }) };
      render();
      const result = await send(pending);
      if (!result?.ok) await chrome.runtime.openOptionsPage();
      pending = null;
    } else if (kind === 'access') await chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id });
    else if (kind === 'reloadPage' || kind === 'reload') {
      // Bind the user's click to one document. A same-URL navigation may have
      // already replaced the page while this popup was open.
      const upgrade = kind === 'reloadPage';
      const doc = upgrade ? page.refreshDocument : mainDocument;
      pending = { type: 'reloadPage' };
      render();
      const status = upgrade && await send({ type: 'VERSO_GET_STATE', tabId: tab.id });
      const [reloaded] = doc && !navigated && (!upgrade || (status?.needsRefresh && status.refreshDocument === doc))
        ? await chrome.scripting.executeScript({
          target: { tabId: tab.id, documentIds: [doc] }, args: [tab.url],
          func: url => {
            if (window !== top || location.href !== url) return false;
            location.reload();
            return true;
          }
        }).catch(() => []) : [];
      if (!reloaded?.result) {
        pending = null;
        navigated = true;
        render();
        return;
      }
    }
    window.close();
  } catch {
    pending = null;
    if (blocked) blocked = '无法打开，请从扩展设置中查看。';
    else failure = '无法打开，请从扩展设置中查看。';
    render();
  }
}
ui.resolve.addEventListener('click', () => { if (!ui.resolve.disabled) resolveIssue(resolution, true); });
ui.restore.addEventListener('click', () => {
  if (ui.restore.hidden || ui.restore.disabled) return;
  // Saving the language remains useful for the next translation, but a later
  // restore supersedes the automatic translation for this page.
  if (edits.target) edits.target.keepOriginal = true;
  return action('VERSO_SET_MODE', { mode: 'original' });
});

ui.primary.addEventListener('click', async () => {
  if (ui.primary.disabled) return;
  if (servicePrimary) return resolveIssue('services', true);
  if (page.mode === 'idle' || page.mode === 'error' || page.mode === 'stale' || nextTarget()) {
    return startPage();
  }
  const mode = page.mode === 'original' ? 'translated' : 'original';
  await action('VERSO_SET_MODE', { mode });
});

async function change(key, value) {
  if (navigated) return false;
  const edit = edits[key] = { value, id: ++editId };
  const operationId = page.operationId || 0;
  const defer = key === 'target' && deferTarget();
  const translate = key === 'target' && showingTranslation();
  let choice;
  failure = '';
  retryRequest = null;
  render();
  try {
    if (defer) {
      choice = await send({ type: 'VERSO_SET_TARGET', tabId: tab.id, operationId, target: value });
      if (!choice?.ok) throw new Error();
    } else await chrome.storage.local.set({ [key]: value });
  } catch {
    if (edits[key] !== edit) return false;
    delete edits[key];
    failure = '保存失败，请重试';
    render();
    return false;
  }
  // The next choice can fail. Remember the latest successful value even if a
  // newer edit is already in flight, but never start work for an old choice.
  if ((committed[key] || 0) < edit.id) {
    committed[key] = edit.id;
    settings[key] = value;
    if (defer && !edit.keepOriginal && operationId === (page.operationId || 0) && deferTarget()) {
      page.desiredTarget = choice.desiredTarget;
    }
  }
  if (edits[key] !== edit) {
    if (!edits[key]) render();
    return false;
  }
  delete edits[key];
  if (translate && !navigated && !edit.keepOriginal && showingTranslation() && operationId === (page.operationId || 0) && settings.configured) {
    if (await action('VERSO_START', { target: value })) return true;
    if (navigated || edits.target || settings.target !== value) return false;
    failure = '偏好已保存';
    retryRequest = { type: 'VERSO_START', extra: { target: value } };
  }
  render();
  return !failure;
}

ui.target.addEventListener('change', () => change('target', ui.target.value));
ui.display.addEventListener('change', () => change('display', ui.display.value));
ui.engine.addEventListener('click', () => resolveIssue('services'));
ui.captionService.addEventListener('click', () => resolveIssue('services', true));
ui.lazy.addEventListener('change', () => change('scope', ui.lazy.checked ? 'lazy' : 'full'));
ui.captions.addEventListener('change', () => {
  if (ui.captions.disabled) return renderCaptions();
  mediaMessage = '';
  const enabled = ui.captions.checked;
  return youtube ? action('VERSO_SET_SUBTITLES', { enabled }) : action('VERSO_CAPTION_TOGGLE', { enabled, site });
});

async function saveSite(remember) {
  const before = siteRevision;
  const response = await send({ type: 'VERSO_REMEMBER_CAPTIONS', tabId: tab.id, site, remember,
    enabled: ui.captions.checked, embeds: remember ? embedOrigins : [] });
  if (!response?.ok) throw new Error();
  if (before !== siteRevision) return;
  remembered = remember;
  savedEmbeds = remember ? [...new Set([...savedEmbeds, ...embedOrigins])] : [];
  renderRememberHint();
}

async function requestAccess(embed) {
  if (pending || savingSite) return;
  const remember = ui.remember.checked;
  const url = new URL(embed || site);
  savingSite = true;
  mediaMessage = '';
  renderCaptions();
  try {
    if ((embed || remember) && !(await chrome.permissions.request({ origins: [url.protocol + '//' + url.hostname + '/*'] }))) {
      mediaMessage = embed ? Verso.captionLabel('restricted') : t('未授权。仍可在本页手动开启字幕。');
      return;
    }
    if (embed) {
      await detectPage(tab.url);
      if (remembered && embedOrigins.includes(embed)) await saveSite(true);
    } else {
      await saveSite(remember);
      if (!remember) {
        players.clear();
        page.captions = false;
        page.captionCode = 'off';
        await detectPage(tab.url);
      }
    }
  } catch {
    mediaMessage = t('未能保存本站偏好，请重试。');
  } finally {
    savingSite = false;
    renderCaptions();
  }
}
ui.remember.addEventListener('change', () => requestAccess(''));
ui.access.addEventListener('click', () => requestAccess(embedded));
$('#settings').addEventListener('click', async () => {
  try {
    await chrome.runtime.openOptionsPage();
    window.close();
  } catch {
    failure = '无法打开，请从扩展设置中查看。';
    render();
  }
});
function showPage() {
  clearTimeout(loadingTimer);
  checking = false;
  render();
  document.documentElement.classList.remove('loading');
}
const loadingTimer = setTimeout(() => {
  if (settings) render();
  else {
    ui.options.hidden = ui.languages.hidden = ui.key.hidden = true;
    ui.primary.disabled = true;
    ui.primary.setAttribute('aria-busy', 'true');
    ui.action.textContent = t('正在读取页面…');
  }
  document.documentElement.classList.remove('loading');
}, 140);
async function initialize() {
  if (serviceState === 'failed') {
    checking = true;
    serviceState = 'checking';
    failure = '';
    page = { mode: 'idle' };
    render();
  }
  try { await load(); }
  catch {
    settings ||= { ...Verso.defaults };
    serviceState = '';
    blocked = '无法读取当前页面，请重新打开 Verso。';
  } finally { showPage(); }
}
initialize();
