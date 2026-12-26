importScripts('../shared/languages.js', '../shared/glossary.js', '../shared/inline.js', 'validation.js', 'transport.js', 'cache.js', 'terminology.js', 'providers.js');
importScripts('../shared/appearance.js', 'toolbar.js');

// tabId -> Map(frameId -> 内容脚本上报的状态)。Service Worker 被回收后会丢失，
// 此时向页面重新询问即可，页面才是状态的唯一来源。
const tabFrames = new Map();
const disconnected = new WeakSet();
const requests = new Map();
const budgets = new Map();
const protectedStorage = chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  .then(() => true, () => { badge(); return false; });
const publicKeys = ['uiLanguage', 'target', 'display', 'scope', 'themeColor', 'toolbarTone',
  'toolbarBackground', 'subtitleOn', 'subtitleEngine'];
let subtitleWrite = Promise.resolve(), subtitleRevision = 0, temporarilyOff = false;

// A document can post a queued batch before tabs.query finishes notifying it,
// or return from the back/forward cache after the worker has gone to sleep.
// Only counters cross the document boundary. Never persist a per-tab history.
const revisions = { connection: 0, glossary: 0, preset: 0 };
let revisionWrites = Promise.resolve();
function persistRevisions() {
  if (!chrome.storage.session) return;
  const snapshot = { ...revisions };
  revisionWrites = revisionWrites.then(async () => {
    try {
      await chrome.storage.session.set({ versoRevisions: snapshot });
    } catch {
      // If a quota error leaves the old counters in place, a later worker could
      // mistakenly accept a batch from a document in the back/forward cache.
      try { await chrome.storage.session.remove('versoRevisions'); } catch { badge(); }
      VersoTransport.diagnose?.('session');
    }
  });
}
const revisionsReady = (async () => {
  if (!chrome.storage.session) return;
  try {
    const { versoRevisions: saved } = await chrome.storage.session.get('versoRevisions');
    const keys = Object.keys(revisions);
    if (keys.every(key => Number.isSafeInteger(saved?.[key]) && saved[key] >= 0 && saved[key] < Number.MAX_SAFE_INTEGER)) {
      for (const key of keys) revisions[key] = saved[key];
      return;
    }
  } catch { VersoTransport.diagnose?.('session'); }
  // Give missing session data a new generation, distinct from any old queue.
  revisions.connection = Date.now();
  persistRevisions();
})();

function badge(tabId, text = '!') {
  chrome.action?.setBadgeText?.({ tabId, text }).catch(() => {});
}

function bounded(operation, ms = 4500) {
  let timer;
  return Promise.race([operation, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('网页连接超时，请刷新')), ms);
  })]).finally(() => clearTimeout(timer));
}

// A second tabs.query can finish before the first one. Keep only the newest
// preference for each key and origin while one tab list is being read.
let pendingBroadcast;
function broadcast(changes, sites) {
  const batch = pendingBroadcast ||= { changes: {}, sites: new Map() };
  Object.assign(batch.changes, changes);
  if (sites) {
    const before = sites.oldValue || {}, after = sites.newValue || {};
    for (const site of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const old = before[site], next = after[site];
      if (JSON.stringify(old) === JSON.stringify(next)) continue;
      const prior = batch.sites.get(site);
      // An edit to the list of embedded players must not hide an earlier toggle.
      const from = prior && old?.enabled === next?.enabled ? prior.oldValue[site] : old;
      batch.sites.set(site, { oldValue: { [site]: from }, newValue: { [site]: next } });
    }
  }
  return batch.task ||= deliverPreferences(batch);
}

async function deliverPreferences(batch) {
  let tabs;
  try {
    tabs = await chrome.tabs.query({});
    if ([...batch.sites].some(([site, change]) => change.newValue[site]?.enabled)) {
      const confirmed = await VersoCaptionSites.confirmed().catch(() => ({}));
      for (const [site, change] of batch.sites) {
        const next = change.newValue[site];
        if (next?.enabled && JSON.stringify(confirmed[site]) !== JSON.stringify(next)) batch.sites.delete(site);
      }
    }
  }
  finally { pendingBroadcast = null; }
  const general = Object.keys(batch.changes).length > 0;
  await Promise.allSettled(tabs.map(async tab => {
    // Only this tab's origin may be sent. Private windows never inherit site choices.
    const site = batch.sites.size && !tab.incognito && /^https?:/.test(tab.url) && new URL(tab.url).origin;
    const captionSites = site && batch.sites.get(site);
    if (!captionSites && !general) return;
    const changes = captionSites ? { ...batch.changes, captionSites } : batch.changes;
    await chrome.tabs.sendMessage(tab.id, { type: 'VERSO_PREFERENCES_CHANGED', changes });
  }));
}

function saveSubtitle(on) {
  const revision = ++subtitleRevision;
  if (!on) {
    temporarilyOff = true;
    broadcast({ subtitleOn: { newValue: false } }).catch(() => badge());
  }
  const save = async () => {
    try {
      await chrome.storage.local.set({ subtitleOn: on, subtitleEngine: 'ai' });
      if (revision !== subtitleRevision) return { ok: false, active: false, persisted: false };
      temporarilyOff = false;
      broadcast({ subtitleOn: { newValue: on }, subtitleEngine: { newValue: 'ai' } }).catch(() => badge());
      return { ok: true, active: on, persisted: true };
    } catch {
      temporarilyOff = true;
      broadcast({ subtitleOn: { newValue: false } }).catch(() => badge());
      return { ok: false, active: false, persisted: false, error: '未能保存字幕' };
    }
  };
  return (subtitleWrite = subtitleWrite.then(save, save));
}

function abortJobs(tabId) {
  for (const job of requests.get(tabId) || []) job.controller.abort();
  requests.delete(tabId);
}

function retryDelay(tabId, source, size, prefetch) {
  if (!budgets.has(tabId)) budgets.set(tabId, new Map());
  const entries = budgets.get(tabId);
  const now = Date.now();
  for (const [key, entry] of entries) if (entry.until <= now) entries.delete(key);
  const entry = entries.get(source) || { until: now + 60000, count: 0, size: 0 };
  entries.set(source, entry);
  const jobs = [...(requests.get(tabId) || [])].filter(job => job.source === source);
  // Rejected preloads must not consume the remaining foreground allowance.
  if (entry.count >= (prefetch ? 180 : 300) || entry.size + size > 2 * 1024 * 1024) return entry.until - now;
  if (jobs.length >= (prefetch ? 8 : 16)) return 1000;
  entry.count++;
  entry.size += size;
  return 0;
}

function cacheSite(sender) {
  if (sender.frameId !== 0 || sender.tab?.incognito !== false || !sender.url) return '';
  try {
    const url = new URL(sender.url);
    if (url.protocol === 'https:' && !url.port) return url.hostname;
  } catch {}
  return '';
}

async function translate(message, sender) {
  await revisionsReady;
  const tabId = sender.tab?.id;
  const source = sender.documentId;
  const kind = message.kind === 'subtitle' ? 'subtitle' : 'page';
  if (kind === 'page') {
    const expected = operations.get(tabId)?.documents.get(sender.frameId);
    if (expected && source !== expected) throw new Error('请刷新页面');
  }
  const revision = kind === 'page' ? Verso.pageRevision(revisions, message.target) : revisions.connection;
  if ((message.revision ?? 0) !== revision) return { stale: true, revisions: { ...revisions } };
  const payload = JSON.stringify(message);
  const size = typeof TextEncoder === 'function' ? new TextEncoder().encode(payload).length : payload.length * 3;
  const retryAfterMs = retryDelay(tabId, source, size, !!message.prefetch);
  if (retryAfterMs) {
    throw Object.assign(new Error('请求过于频繁'), { status: 429, retryAfterMs });
  }
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(new Error('请求超时')), kind === 'subtitle' ? 15000 : 60000);
  const priority = kind === 'page' && message.prefetch === true ? { visible: false } : null;
  const job = { source, kind, target: message.target, id: message.requestId, operationId: message.operationId, controller, priority };
  if (!requests.has(tabId)) requests.set(tabId, new Set());
  const jobs = requests.get(tabId);
  jobs.add(job);
  try {
    // A previously injected player can outlive its optional host permission.
    // Check before forwarding text, including during a permission-change race.
    if (kind === 'subtitle' && sender.frameId) {
      if (!(await VersoCaptionSites.canReadFrame(sender))) throw new Error('无法访问此页面');
      controller.signal.throwIfAborted();
    }
    // A partial translation belongs to one document. Never fall back to a
    // broadcast or to a frame ID that may already hold a different document.
    const onPartial = kind === 'page' && sender.documentId && Number.isInteger(tabId) &&
      Number.isSafeInteger(job.id) ? items => {
        if (controller.signal.aborted || !jobs.has(job)) return;
        chrome.tabs.sendMessage(tabId, { type: 'VERSO_PARTIAL', requestId: job.id, items },
          { documentId: source }).catch(() => {
            if (!controller.signal.aborted && jobs.has(job) && (job.failures = (job.failures || 0) + 1) === 3) {
              VersoTransport.diagnose?.('partial');
            }
          });
      } : null;
    // Never accept a document identity from the page. Switching between
    // views can change the operation ID without changing the document.
    const op = operations.get(tabId);
    let memory;
    if (kind === 'page' && sender.tab?.incognito === false && source && op &&
        op.operationId === message.operationId && op.documents.get(sender.frameId) === source) {
      op.terms ??= new Map();
      const frame = sender.frameId;
      if (op.terms.get(frame)?.source !== source) op.terms.set(frame, { source });
      memory = op.terms.get(frame);
    }
    return await VersoProviders.translate(message.texts, message.target, message.context,
      { engine: message.engine, kind, fresh: message.fresh === true, signal: controller.signal, prefetch: !!priority, priority, onPartial,
        memory, expectedService: kind === 'page' ? op?.service : undefined,
        privateTab: !!sender.tab?.incognito, cacheSite: kind === 'page' ? cacheSite(sender) : '' });
  } finally {
    clearTimeout(deadline);
    jobs.delete(job);
    if (!jobs.size && requests.get(tabId) === jobs) requests.delete(tabId);
  }
}

const idle = () => ({ mode: 'idle', total: 0, completed: 0, failed: 0, target: '', completion: '', errorCode: '', blockedFrames: 0 });

function failures(states) {
  const errors = states.filter(s => s.mode === 'error' && s.failed);
  const errorCode = Verso.primaryError(errors.map(s => s.errorCode));
  const retryAt = errorCode === 'limited'
    ? errors.reduce((end, s) => s.errorCode === 'limited' ? Math.max(end, s.retryAt || 0) : end, 0) : 0;
  return { errorCode, retryAt, failed: errors.reduce((n, s) => n + s.failed, 0) };
}

function frameCoverage(children, operationId) {
  let coveredFrames = 0, nestedBlocked = 0;
  // Only subtract a nested document from its own parent's candidates. A
  // permitted descendant can itself live below an inaccessible intermediary.
  const parents = new Map();
  for (const child of children) {
    if (!child.blockedFrames) continue;
    nestedBlocked += child.blockedFrames;
    if (child.framePath) parents.set(child.framePath.join('/'), child.blockedFrames);
  }
  if (operationId) for (const child of children) {
    if (!child.directCrossOrigin) continue;
    if (!(child.framePath?.length > 1)) {
      coveredFrames++;
      continue;
    }
    const key = child.framePath.slice(0, -1).join('/');
    const left = parents.get(key);
    if (left) {
      parents.set(key, left - 1);
      nestedBlocked--;
    }
  }
  return { coveredFrames, nestedBlocked };
}

const completionOf = (state, blocked) =>
  blocked && state.completion === 'full' ? 'partial' : state.completion;

function merged(tabId, liveMain) {
  const frames = new Map(tabFrames.get(tabId));
  if (liveMain) frames.set(0, Verso.pageState(liveMain));
  const run = operations.get(tabId);
  if (run?.staleChild) return { ...idle(), needsRefresh: true, refreshDocument: run.documents.get(0) };
  if (frames.has(0) && run?.partial) frames.set(0, { ...frames.get(0), incomplete: true });
  if (!frames.size) return idle();
  const main = frames.get(0) || frames.values().next().value;
  const states = [...frames.values()].filter(state => !main.operationId || state.operationId === main.operationId);
  if (states.length === 1 || main.mode === 'idle') {
    return main.blockedFrames ? { ...main, completion: completionOf(main, main.blockedFrames) } : main;
  }
  const sum = key => states.reduce((total, state) => total + (state[key] || 0), 0);
  const coverage = frameCoverage(states.filter(state => state !== main), main.operationId);
  // Never label a partial character count as the total when an older frame
  // reports only completion numbers. Count frames in this operation only.
  const usage = {
    total: sum('total'), completed: sum('completed'), failed: sum('failed'),
    sourceChars: states.every(s => Number.isSafeInteger(s.sourceChars)) ? sum('sourceChars') : undefined,
    queued: states.every(s => Number.isSafeInteger(s.queued)) ? sum('queued') : undefined,
    blockedFrames: Math.max(0, (main.blockedFrames || 0) - coverage.coveredFrames) + coverage.nestedBlocked,
    includedFrames: states.length - 1
  };
  if (main.mode === 'original') return { ...main, ...usage };
  const canRestore = states.some(s => s.canRestore ?? (s.mode !== 'original' && s.completed > 0));
  if (states.some(state => state.mode === 'stale')) {
    return { ...main, ...usage, mode: 'stale', canRestore, completion: '', errorCode: '', retryAt: 0, deferred: 0 };
  }
  const current = states.find(s => s.mode === 'translating')
    || states.find(s => s.mode === 'error' && s.failed)
    || states.find(s => s.mode === 'translated' && s.completion === 'visible')
    || states.find(s => s.mode === 'translated' && s.total) || main;
  const failure = current.mode === 'error' ? failures(states) : current;
  return { ...main, mode: current.mode, completion: completionOf(current, usage.blockedFrames), canRestore,
    errorCode: failure.errorCode, retryAt: failure.retryAt,
    backgroundBusy: states.some(state => state.backgroundBusy),
    ...usage, deferred: sum('deferred') };
}

function forget(tabId) {
  abortJobs(tabId);
  operations.delete(tabId);
  budgets.delete(tabId);
  tabFrames.delete(tabId);
  VersoToolbar.forget(tabId);
}

function updateToolbar(tabId, liveMain) {
  const state = merged(tabId, liveMain);
  chrome.runtime.sendMessage({ type: 'VERSO_TAB_PROGRESS', tabId, state }).catch(() => {});
  badge(tabId, state.mode === 'error' || state.incomplete ? '!' : '');
  VersoToolbar.busy(tabId, state.mode === 'translating' || !!state.backgroundBusy, state);
}

// Subframes have no toast of their own. Relay only status, never their page text.
function reportChildren(tabId) {
  const frames = tabFrames.get(tabId);
  const operationId = operations.get(tabId)?.operationId || frames?.get(0)?.operationId;
  const children = [...(frames || [])].filter(([id, state]) =>
    id && (!operationId || state.operationId === operationId)).map(([, state]) => state);
  chrome.tabs.sendMessage(tabId, {
    type: 'VERSO_CHILD_STATUS', ...failures(children), operationId,
    ...frameCoverage(children, operationId),
    busy: children.some(s => s.mode === 'translating')
  }, { frameId: 0 }).catch(() => {});
}

function recordProgress(tabId, frameId, state) {
  if (state.mode === 'idle') {
    const frames = tabFrames.get(tabId);
    frames?.delete(frameId);
    if (!frames?.size) tabFrames.delete(tabId);
  } else {
    if (!tabFrames.has(tabId)) tabFrames.set(tabId, new Map());
    tabFrames.get(tabId).set(frameId, state);
  }
  updateToolbar(tabId, frameId ? null : state);
  if (frameId) reportChildren(tabId);
}

function mainFrameStatus(tabId) {
  return bounded(chrome.tabs.sendMessage(tabId, { type: 'VERSO_STATUS' }, { frameId: 0 }), 1400)
    .catch(error => /Receiving end does not exist/i.test(error?.message) ? null : { ...idle(), incomplete: true });
}

const contentFiles = chrome.runtime.getManifest().content_scripts[0].js;
const pageFiles = contentFiles.filter(file => !file.startsWith('content/youtube'));
const operations = new Map();
let serial = 0;
function begin(tabId) {
  const started = Date.now();
  const operationId = serial = Math.max(started, serial + 1);
  const op = { tabId, started, operationId, terms: operations.get(tabId)?.terms,
    documents: new Map(), pending: new Map(), attachments: new Set() };
  operations.set(tabId, op);
  return op;
}
const current = op => operations.get(op.tabId) === op;

async function injectMain(tabId, youtubeOnly = false, expectedDocument) {
  const { url = '' } = await chrome.tabs.get(tabId);
  if (youtubeOnly && !/^https:\/\/(www|m)\.youtube\.com\//.test(url)) throw new Error('无法访问此页面');
  const restricted = Verso.restriction(url);
  if (restricted) throw new Error(restricted);
  const files = !url || /(^|\.)youtube\.com$/.test(new URL(url).hostname) ? contentFiles : pageFiles;
  const target = expectedDocument ? { tabId, documentIds: [expectedDocument] } : { tabId };
  let timer;
  try {
    const [main] = await Promise.race([
      chrome.scripting.executeScript({ target, files, injectImmediately: true }),
      new Promise((_, reject) => { timer = setTimeout(reject, 4000); })
    ]);
    if (main?.frameId !== 0 || !main.documentId) throw new Error();
    return main;
  } catch {
    if (/^file:/i.test(url)) throw new Error('请在扩展详情页开启“允许访问文件网址”');
    if (/\.pdf($|[?#])/i.test(url)) throw new Error('暂不支持翻译 PDF');
    throw new Error('无法访问此页面，请刷新后再试');
  } finally {
    clearTimeout(timer);
  }
}

// An untranslated shell can still have a translated child. Probe just one bit
// in each accessible world and bind recovery to the top document.
async function staleDocument(tabId) {
  const probe = target => bounded(chrome.scripting.executeScript({
    target, injectImmediately: true, func: Verso.pageNeedsRefresh
  }), 280);
  try {
    const frames = await probe({ tabId, allFrames: true }).catch(() => probe({ tabId }));
    if (frames.some(frame => frame.result === true)) {
      return { needsRefresh: true, refreshDocument: frames.find(frame => !frame.frameId)?.documentId };
    }
  } catch { /* Access restrictions are handled when the user starts translation. */ }
}

// 每个已获授权的文档单独报到。子框架之间不互相等待，文档替换后不向相同 frameId 补发。
function discoverFrames(op) {
  op.discovery = bounded(chrome.scripting.executeScript({
    target: { tabId: op.tabId, allFrames: true }, injectImmediately: true,
    args: [op.operationId, op.started],
    func: (operationId, started) => {
      if (window === top || performance.timeOrigin > started) return;
      chrome.runtime.sendMessage({ type: 'VERSO_FRAME_READY', operationId }).catch(() => {});
    }
  }), 2500).catch(() => {
    if (current(op)) { op.partial = true; updateToolbar(op.tabId); }
  });
}

async function deliver(op, frameId, documentId) {
  if (!current(op) || op.cancelled || op.documents.has(frameId)) return;
  op.documents.set(frameId, documentId);
  if (frameId) {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: op.tabId, documentIds: [documentId] }, files: pageFiles, injectImmediately: true
    });
    if (!current(op) || op.cancelled || frame?.documentId !== documentId || frame.frameId !== frameId) return;
  }
  const ack = await bounded(chrome.tabs.sendMessage(op.tabId, op.command, { documentId }));
  if (ack?.needsRefresh) throw Object.assign(new Error('扩展已更新，请刷新网页'), { needsRefresh: true });
  if (!ack?.ok || (ack.operationId && ack.operationId !== op.operationId)) throw new Error('无法访问此页面，请刷新后再试');
  op.retried = (op.retried || 0) + (ack.retried || 0);
  return ack;
}

function deliverChild(op, frameId, documentId) {
  const attachment = deliver(op, frameId, documentId).catch(error => {
    // 已离开的文档不能记成失败。仅向同一个仍存活的文档查询未确认的命令。
    if (!current(op) || op.cancelled) return;
    if (error?.needsRefresh) {
      op.staleChild = true;
      updateToolbar(op.tabId);
      return;
    }
    return bounded(chrome.tabs.sendMessage(op.tabId, { type: 'VERSO_STATUS' }, { documentId }), 1000).then(state => {
      if (!current(op) || op.cancelled || !state || state.operationId !== op.operationId) return;
      recordProgress(op.tabId, frameId, Verso.pageState(state));
    }).catch(() => {
      if (current(op) && !op.cancelled) { op.partial = true; updateToolbar(op.tabId); }
    });
  });
  op.attachments.add(attachment);
  attachment.finally(() => op.attachments.delete(attachment));
}

function readyFrame(message, sender) {
  const op = operations.get(sender.tab?.id);
  if (!op || op.operationId !== message.operationId || !sender.frameId || !sender.documentId ||
      op.cancelled || (sender.documentLifecycle && sender.documentLifecycle !== 'active')) return;
  const { frameId, documentId } = sender;
  if (op.ready) deliverChild(op, frameId, documentId);
  else if (!op.pending.has(frameId)) op.pending.set(frameId, documentId);
}

async function startTranslation(tabId, target, { retryOnly = false, sender, saveTarget = false, expectedDocument } = {}) {
  const op = begin(tabId);
  op.target = target;
  try {
    if (saveTarget) {
      await chrome.storage.local.set({ target });
      op.saved = true;
    }
    if (!current(op) || op.cancelled) return;
    const [settings, main] = await Promise.all([Verso.settings('page'), injectMain(tabId, false, expectedDocument), revisionsReady]);
    if (!current(op) || op.cancelled) return;
    const { documentId } = main;
    if (expectedDocument && expectedDocument !== documentId) {
      operations.delete(tabId);
      return { ok: false, navigated: true };
    }
    if (sender?.documentId && sender.documentId !== documentId) throw new Error('无法访问此页面');
    if (main.result === 'frames') {
      const stale = await staleDocument(tabId);
      if (!current(op) || op.cancelled) return;
      if (stale) {
        operations.delete(tabId);
        return { ok: false, ...stale, saved: !!op.saved };
      }
    }
    // Keep this snapshot inside the worker, separate from the command delivered to the page.
    op.service = { aiModel: settings.aiModel, aiEpoch: settings.aiEpoch };
    op.command = {
      type: 'VERSO_TRANSLATE', operationId: op.operationId, retryOnly, revisions: { ...revisions },
      target: target || settings.target, display: settings.display, scope: settings.scope,
      engine: settings.engine, subtitleEngine: settings.subtitleEngine
    };
    VersoTransport.resume?.();
    if (!retryOnly) tabFrames.delete(tabId);
    discoverFrames(op);
    await deliver(op, 0, documentId);
    if (!current(op) || op.cancelled) return;
    op.ready = true;
    for (const [frameId, id] of op.pending) deliverChild(op, frameId, id);
    op.pending.clear();
    if (retryOnly && !op.retried) {
      await op.discovery;
      await bounded(Promise.all(op.attachments), 2000);
      if (!current(op) || op.cancelled) return;
      if (!op.retried) return { ok: false, error: '未找到可重试的段落' };
    }
    return { ok: true, retried: op.retried, incomplete: !!op.partial };
  } catch (error) {
    if (!current(op) || op.cancelled) return;
    if (op.documents.has(0) && !op.ready && !error?.needsRefresh) VersoTransport.diagnose?.('page');
    operations.delete(tabId);
    if (error?.needsRefresh) return { ok: false, needsRefresh: true, refreshDocument: op.documents.get(0), saved: !!op.saved };
    if (op.saved) return { ok: false, saved: true, error: '偏好已保存' };
    throw error;
  }
}

async function setMode(tabId, mode) {
  const previous = operations.get(tabId);
  const op = begin(tabId);
  op.cancelled = true;
  tabFrames.delete(tabId);
  op.documents = previous?.documents || new Map();
  op.service = previous?.service;
  if (!op.documents.size) {
    const frames = await bounded(chrome.scripting.executeScript({
      target: { tabId, allFrames: true }, func: () => !!globalThis.__verso
    }));
    for (const { frameId, documentId, result } of frames) if (result) op.documents.set(frameId, documentId);
  }
  await revisionsReady;
  const message = { type: 'VERSO_SET_MODE', mode, operationId: op.operationId, revisions: { ...revisions } };
  const main = op.documents.get(0);
  const ack = await bounded(chrome.tabs.sendMessage(tabId, message, main ? { documentId: main } : { frameId: 0 }));
  if (!ack?.ok) throw new Error('请刷新页面');
  await Promise.all([...op.documents].filter(([id]) => id).map(async ([, documentId]) => {
    try {
      const result = await bounded(chrome.tabs.sendMessage(tabId, message, { documentId }), 1500);
      if (!result?.ok) op.partial = true;
    } catch { op.partial = true; }
  }));
  return { ok: true, incomplete: !!op.partial };
}

async function toggle(tabId) {
  const status = await tabState(tabId, true);
  if (status?.needsRefresh) return { ok: false, needsRefresh: true };
  if (!status || status.mode === 'idle') return startTranslation(tabId);
  if (status.mode === 'error' && status.errorCode === 'limited' && status.retryAt > Date.now()) {
    if (status.canRestore ?? status.completed > 0) return setMode(tabId, 'original');
    return { ok: false };
  }
  if (status.desiredTarget && ['original', 'stale', 'error'].includes(status.mode)) {
    return startTranslation(tabId, status.desiredTarget);
  }
  if (status.mode === 'error' && !status.total) return startTranslation(tabId);
  if (status.mode === 'error' || status.mode === 'stale') {
    return startTranslation(tabId, status.target, { retryOnly: status.mode === 'error' });
  }
  return setMode(tabId, status.mode === 'original' ? 'translated' : 'original');
}

function fail(tabId, error) {
  tabFrames.set(tabId, new Map([[0, { ...idle(), mode: 'error', errorCode: Verso.errorCode(error?.message) }]]));
  updateToolbar(tabId);
}

// Replace only the throttled main-frame report. A sleeping worker may have lost
// all reports, so read existing isolated-world counters once, without reinjection.
async function tabState(tabId, requireLive = false) {
  const main = await mainFrameStatus(tabId);
  if (main?.incomplete || (!main && tabFrames.has(tabId) && !requireLive)) {
    const known = tabFrames.get(tabId)?.get(0);
    // An uninitialized document and a synthetic error are not disconnects.
    // Reopening the popup should not count the same lost connection again.
    if (known?.operationId && !disconnected.has(known)) {
      disconnected.add(known);
      VersoTransport.diagnose?.('page');
    }
    return { ...merged(tabId), incomplete: true };
  }
  const op = operations.get(tabId);
  if (!main || main.needsRefresh || op?.staleChild || (main.hasFrames && main.mode === 'idle')) {
    const stale = await staleDocument(tabId);
    if (stale) return { ...(main || idle()), ...stale };
    if (op) op.staleChild = false;
  }
  if (requireLive && !main) return null; // The shortcut must inject again after navigation.
  if (main?.hasFrames && !tabFrames.has(tabId) && !['idle', 'original'].includes(main.mode)) {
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
          if (frameId && result && result.mode !== 'idle') frames.set(frameId, Verso.pageState(result));
        }
        tabFrames.set(tabId, frames);
      }
      if (!results.length) main.incomplete = true;
    } catch { main.incomplete = true; }
    finally { clearTimeout(timer); }
  }
  return merged(tabId, main);
}

const toggleId = 'toggle-translation';
async function toggleFromTab(tab) {
  const tabId = tab?.id;
  if (!Number.isInteger(tabId) || tabId < 0) return;
  try {
    const result = await toggle(tabId);
    if (result?.ok !== false) return;
    // A failed retry must not erase successful sibling frames or silently
    // restart the entire page. Let the user choose from the popup.
    badge(tabId, '!');
  } catch (error) {
    fail(tabId, error);
  }
  return chrome.action?.openPopup?.(tab.windowId != null ? { windowId: tab.windowId } : {})?.catch(() => {});
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== toggleId) return;
  try {
    if (tab?.id == null) [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch { return badge(); }
  if (tab?.id == null) return badge();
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
    if (chrome.runtime.lastError) createMenu(language);
  });
}

function createMenu(language) {
  chrome.contextMenus.create({
    id: toggleId, title: menuTitle(language),
    contexts: ['page', 'frame', 'selection', 'link', 'image', 'video', 'audio'],
    documentUrlPatterns: ['https://*/*', 'http://*/*', 'file:///*']
  }, () => { if (chrome.runtime.lastError) badge(); });
}
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local') return;
  await revisionsReady;
  const connection = !!(changes.aiKey || changes.aiModel || changes.aiBase);
  const preset = changes.useRecommendedGlossary;
  const presetChanged = preset && (preset.oldValue === false) !== (preset.newValue === false);
  const invalidates = target => connection || changes.glossary || (presetChanged && (!target || target === 'zh-CN'));
  for (const op of operations.values()) {
    if (connection) op.service = undefined;
    if ((changes.target && changes.target.newValue !== op.target) || invalidates(op.command?.target || op.target)) {
      op.cancelled = true;
      if (connection || changes.target || presetChanged) op.terms = undefined;
      op.pending.clear();
    }
  }
  if (changes.uiLanguage) updateMenu(changes.uiLanguage.newValue);
  const safe = {};
  for (const key of publicKeys) if (changes[key]) safe[key] = changes[key];
  if (temporarilyOff && safe.subtitleOn) safe.subtitleOn = { newValue: false };
  if (changes.glossary) safe.glossary = {};
  if (changes.useRecommendedGlossary) safe.useRecommendedGlossary = changes.useRecommendedGlossary;
  if (connection || changes.glossary || presetChanged) {
    const next = Math.max(...Object.values(revisions)) + 1;
    if (connection) revisions.connection = next;
    if (changes.glossary) revisions.glossary = next;
    if (presetChanged) revisions.preset = next;
    safe.revisions = { ...revisions };
    persistRevisions();
    if (connection) {
      for (const id of requests.keys()) abortJobs(id);
      safe.connectionChanged = true;
    } else {
      for (const jobs of requests.values()) for (const job of jobs) {
        if (job.kind === 'page' && invalidates(job.target)) job.controller.abort();
      }
    }
  }
  if (changes.captionSites || Object.keys(safe).length) broadcast(safe, changes.captionSites).catch(() => badge());
});
const language = async () => (await chrome.storage.local.get('uiLanguage').catch(() => ({}))).uiLanguage;
chrome.runtime.onStartup.addListener(async () => updateMenu(await language()));
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  createMenu(await language());
  if (reason === 'install') await openServices().catch(() => chrome.runtime.openOptionsPage()).catch(() => badge());
});

// Only the document in which the user selected a language may replace its
// current target on the next explicit start. Other tabs keep their own view.
async function saveTarget({ tabId, operationId, target }) {
  const op = operations.get(tabId);
  const documentId = op?.documents.get(0);
  await chrome.storage.local.set({ target });
  if (op !== operations.get(tabId) || (op && op.operationId !== operationId)) {
    return { ok: true, desiredTarget: '' };
  }
  const ack = await bounded(chrome.tabs.sendMessage(tabId,
    { type: 'VERSO_SET_TARGET', operationId, target }, documentId ? { documentId } : { frameId: 0 }), 1400)
    .catch(() => null);
  return { ok: true, desiredTarget: ack?.desiredTarget === target ? target : '' };
}

async function changeTarget(sender, target) {
  if (sender.frameId !== 0 || sender.tab?.id == null || !Verso.languages.some(item => item.code === target)) {
    throw new Error('无法切换目标语言');
  }
  return startTranslation(sender.tab.id, target, { sender, saveTarget: true });
}

async function setSubtitles(tabId, enabled) {
  const [settings, { documentId }] = await Promise.all([Verso.settings('captions'), injectMain(tabId), revisionsReady]);
  if (enabled) VersoTransport.resume?.();
  const ack = await bounded(chrome.tabs.sendMessage(tabId, { type: 'VERSO_SUBTITLES', enabled,
    subtitleEngine: settings.subtitleEngine, target: settings.target, revisions: { ...revisions } }, { documentId }));
  return ack || { ok: false, error: '请刷新页面' };
}

async function openServices(diagnostics = false) {
  const base = chrome.runtime.getURL('options/options.html');
  const url = base + (diagnostics ? '#diagnostics' : '#services');
  const views = await chrome.runtime.getContexts({ contextTypes: ['TAB'] });
  const existing = views.find(view => view.documentUrl?.split('#')[0] === base && view.tabId >= 0);
  if (existing) {
    try {
      await chrome.tabs.update(existing.tabId, { active: true, url });
      if (existing.windowId >= 0) await chrome.windows.update(existing.windowId, { focused: true }).catch(() => badge());
      return;
    } catch {} // The settings tab may have closed since the lookup.
  }
  await chrome.tabs.create({ url });
}

const actions = {
  VERSO_SET_SUBTITLES: (message) => setSubtitles(message.tabId, message.enabled),
  VERSO_START: (message) => startTranslation(message.tabId, message.target,
    { retryOnly: message.retryOnly === true, expectedDocument: message.documentId }),
  VERSO_SET_MODE: (message) => setMode(message.tabId, message.mode)
};

const integer = n => Number.isSafeInteger(n) && n >= 0;
const languageCode = code => Verso.languages.some(item => item.code === code);
const only = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).every(k => keys.includes(k));
const small = value => typeof value === 'string' && value.length <= 512;
function validTexts(m) {
  if (!Array.isArray(m.texts) || !m.texts.length || m.texts.length > 256 || !languageCode(m.target) ||
      !m.texts.every(t => typeof t === 'string' && !!t.trim() && t.length <= 32768) ||
      m.texts.reduce((n, t) => n + t.length, 0) > 65536 ||
      (m.requestId !== undefined && !integer(m.requestId)) ||
      ![undefined, 'ai'].includes(m.engine) || ![undefined, 'page', 'subtitle'].includes(m.kind) ||
      (m.prefetch !== undefined && (typeof m.prefetch !== 'boolean' || m.kind === 'subtitle'))) return false;
  const c = m.context;
  if (c === undefined) return true;
  const keys = m.kind === 'subtitle' ? ['title', 'host', 'previous', 'previousLines']
    : ['title', 'host', 'heading', 'description', 'labels', 'neighbors', 'traditional'];
  return only(c, keys) && Object.entries(c).every(([key, value]) =>
    key === 'traditional' ? typeof value === 'boolean' : key === 'neighbors'
      ? Array.isArray(value) && value.length === m.texts.length && value.every(s => small(s) && s.length <= 160)
      : ['labels', 'previousLines'].includes(key)
      ? Array.isArray(value) && value.length === m.texts.length && value.every(small) : small(value));
}

const counts = ['total', 'completed', 'failed', 'blockedFrames', 'deferred', 'queued'];
const flags = ['hasFrames', 'directCrossOrigin', 'backgroundBusy', 'reducedMotion', 'captions', 'canRestore', 'needsRefresh'];
function validState(state) {
  return only(state, [...counts, ...flags, 'framePath', 'sourceChars', 'mode', 'message', 'notice', 'error', 'scope', 'display', 'target', 'desiredTarget', 'operationId', 'retryAt', 'completion', 'errorCode', 'noticeCode', 'captionCode']) &&
    (!('framePath' in state) || (Array.isArray(state.framePath) && state.framePath.length > 0 &&
      state.framePath.length <= 32 && state.framePath.every(i => integer(i) && i < 1024))) &&
    ['idle', 'translating', 'translated', 'original', 'error', 'stale'].includes(state.mode) &&
    counts.every(k => !(k in state) || (integer(state[k]) && state[k] <= 10000000)) &&
    (!('sourceChars' in state) || (integer(state.sourceChars) && state.sourceChars <= 1000000000)) &&
    (!('retryAt' in state) || integer(state.retryAt)) &&
    (!('operationId' in state) || integer(state.operationId)) &&
    [undefined, '', 'none', 'empty', 'visible', 'full'].includes(state.completion) &&
    flags.every(k => !(k in state) || typeof state[k] === 'boolean') &&
    (state.desiredTarget === undefined || languageCode(state.desiredTarget)) &&
    (state.target === undefined || state.target === '' || languageCode(state.target)) && [undefined, 'lazy', 'full'].includes(state.scope) &&
    [undefined, 'replace', 'bilingual'].includes(state.display) &&
    ['captionCode', 'errorCode', 'noticeCode', 'message', 'notice', 'error'].every(k => !(k in state) || small(state[k]));
}

// Chrome supplies the sender. Never trust a tab, frame or cache site from page data.
function allowed(m, sender) {
  if (sender.id !== chrome.runtime.id || (sender.frameId !== undefined && !integer(sender.frameId)) ||
      (sender.documentLifecycle && sender.documentLifecycle !== 'active')) return false;
  const url = sender.url?.split('#')[0];
  const page = integer(sender.frameId) && integer(sender.tab?.id) && typeof sender.documentId === 'string' && !!sender.documentId &&
    /^(https?|file):\/\//i.test(url);
  const main = page && sender.frameId === 0;
  const popup = (sender.frameId ?? 0) === 0 && url === chrome.runtime.getURL('popup/popup.html');
  const options = (sender.frameId ?? 0) === 0 && url === chrome.runtime.getURL('options/options.html');
  const fields = (...keys) => only(m, ['type', ...keys]);
  const tab = popup && integer(m.tabId);
  switch (m.type) {
    case 'VERSO_REFRESH_SELECTION': return tab && fields('tabId', 'operationId') && integer(m.operationId);
    case 'VERSO_POPUP_SETTINGS': return popup && fields();
    case 'VERSO_DIAGNOSTICS':
    case 'VERSO_CLEAR_CACHE': return options && fields();
    case 'VERSO_TEST_AI': return options && fields('config') && only(m.config, ['aiBase', 'aiKey', 'aiModel']) &&
      Verso.validKey(m.config.aiKey) && Verso.validModel(m.config.aiModel) && !!Verso.serviceURL(m.config.aiBase);
    case 'VERSO_FRAME_READY': return page && sender.frameId > 0 && fields('operationId') && integer(m.operationId);
    case 'VERSO_ENSURE_YOUTUBE':
    case 'VERSO_GET_STATE': return tab && fields('tabId');
    case 'VERSO_SET_TARGET': return tab && fields('tabId', 'operationId', 'target') && integer(m.operationId) && languageCode(m.target);
    case 'VERSO_SET_SUBTITLES': return tab && fields('tabId', 'enabled') && typeof m.enabled === 'boolean';
    case 'VERSO_SET_MODE': return tab && fields('tabId', 'mode') && ['translated', 'original'].includes(m.mode);
    case 'VERSO_START': return tab && fields('tabId', 'target', 'retryOnly', 'documentId') &&
      (m.documentId === undefined || (typeof m.documentId === 'string' && /^[A-Za-z0-9-]{1,128}$/.test(m.documentId))) &&
      (m.target === undefined || languageCode(m.target)) && (m.retryOnly === undefined || typeof m.retryOnly === 'boolean');
    case 'VERSO_GET_PREFERENCES': return page && fields();
    case 'VERSO_SAVE_SUBTITLE': return main && /^https:\/\/(www|m)\.youtube\.com\//.test(url) &&
      fields('enabled') && typeof m.enabled === 'boolean';
    case 'VERSO_OPEN_SETTINGS': return ((main || popup) && fields()) ||
      (popup && fields('diagnostics') && m.diagnostics === true);
    case 'VERSO_RESTART_PAGE':
    case 'VERSO_CHANGE_TARGET':
    case 'VERSO_RETRY_FRAMES': return main && fields('target') && languageCode(m.target);
    case 'VERSO_TRANSLATE_TEXTS': return page && fields('texts', 'target', 'kind', 'engine', 'prefetch', 'context', 'requestId', 'operationId', 'revision', 'fresh') &&
      (m.revision === undefined || integer(m.revision)) &&
      (m.fresh === undefined || (main && m.kind !== 'subtitle' && typeof m.fresh === 'boolean')) &&
      (m.operationId === undefined || integer(m.operationId)) && validTexts(m);
    case 'VERSO_PROGRESS': return page && fields('state') && validState(m.state);
    case 'VERSO_PROMOTE': return page && fields('requestId') && integer(m.requestId);
    case 'VERSO_CANCEL': return page && fields('kind', 'requestId', 'operationId', 'resume') &&
      (m.operationId === undefined || integer(m.operationId)) && (m.resume === undefined || typeof m.resume === 'boolean') && ['page', 'subtitle'].includes(m.kind) &&
      (m.requestId === undefined || integer(m.requestId));
    default: return false;
  }
}

function safeError(error) {
  const status = integer(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 0;
  const raw = typeof error?.message === 'string' ? error.message : '';
  const fixed = ['未能保存字幕', '请求过于频繁', '未找到可重试的段落', '网络超时', Verso.untranslatedPage,
    '浏览器不允许在扩展商店页面运行扩展', '这是浏览器内部页面，无法翻译', '请在扩展详情页开启“允许访问文件网址”',
    '暂不支持翻译 PDF', '无法访问此页面，请刷新后再试', '存储不可用'];
  const category = [/密钥|API Key/i, /超时/i, /网络|连接失败/, /格式|条数|空白|完整译文/, /刷新/, /地址|权限|HTTPS/, /模型/, /频繁/]
    .findIndex(pattern => pattern.test(raw));
  const reason = ['请检查密钥', '请求超时', '网络连接失败', '译文格式错误', '请刷新页面', '请检查服务地址和权限', '请检查模型', '请求过于频繁'][category];
  const result = { ok: false, error: fixed.includes(raw) ? raw : status ? 'AI 服务暂时不可用（' + status + '）' : reason || '操作失败，请重试' };
  if (status) result.status = status;
  if (integer(error?.retryAfterMs) && error.retryAfterMs > 0) result.retryAfterMs = error.retryAfterMs;
  return result;
}

async function dispatch(m, sender) {
  const { tab, frameId, documentId } = sender;
  const id = tab?.id;
  if (m.type === 'VERSO_CANCEL' || m.type === 'VERSO_PROMOTE') {
    const op = operations.get(id);
    if (m.type === 'VERSO_CANCEL' && op && !frameId && !m.resume && m.kind === 'page' && m.requestId == null &&
        m.operationId === op.operationId && documentId === op.documents.get(0)) {
      op.cancelled = true;
      op.pending.clear();
    }
    let matched = 0;
    for (const job of requests.get(id) || []) {
      if (job.source !== documentId || (m.requestId != null && job.id !== m.requestId) || job.controller.signal.aborted) continue;
      if (m.type === 'VERSO_PROMOTE') {
        if (!job.priority || job.priority.visible) continue;
        job.priority.visible = true;
        job.priority.promote?.();
      } else {
        if (job.kind !== m.kind || (m.operationId && m.operationId !== job.operationId)) continue;
        job.controller.abort();
      }
      matched++;
    }
    return { ok: true, matched };
  }
  if (m.type === 'VERSO_FRAME_READY') { readyFrame(m, sender); return { ok: true }; }
  if (m.type === 'VERSO_PROGRESS') {
    const op = operations.get(id);
    const state = Verso.pageState(m.state);
    if (op && state.operationId !== op.operationId) return { ok: false };
    if (!op && state.operationId && state.operationId < tabFrames.get(id)?.get(0)?.operationId) return { ok: false };
    const expected = op?.documents.get(frameId);
    if (expected && documentId !== expected) return { ok: false };
    recordProgress(id, frameId, state);
    return { ok: true };
  }
  if (m.type === 'VERSO_OPEN_SETTINGS') {
    await openServices(m.diagnostics);
    return { ok: true };
  }
  if (m.type === 'VERSO_DIAGNOSTICS') return { protected: await protectedStorage, ...(await VersoTransport.health()) };
  if (!await protectedStorage) throw new Error('存储不可用');
  switch (m.type) {
    case 'VERSO_REFRESH_SELECTION': {
      const op = operations.get(m.tabId);
      if (op && op.operationId !== m.operationId) return { ok: false, error: 'noSelection' };
      const documentId = op?.documents.get(0);
      return bounded(chrome.tabs.sendMessage(m.tabId, { type: m.type, operationId: m.operationId },
        documentId ? { documentId } : { frameId: 0 }));
    }
    case 'VERSO_POPUP_SETTINGS': {
      const { aiKey, aiModel, target, display, scope, uiLanguage } = await Verso.settings('popup');
      return { configured: !!aiKey.trim(), aiModel, target, display, scope, uiLanguage };
    }
    case 'VERSO_GET_PREFERENCES': {
      const [stored] = await Promise.all([chrome.storage.local.get(publicKeys), revisionsReady]);
      const result = Object.fromEntries(publicKeys.filter(k => k in stored).map(k => [k, stored[k]]));
      if (temporarilyOff) result.subtitleOn = false;
      return { ...result, revisions: { ...revisions } };
    }
    case 'VERSO_SAVE_SUBTITLE':
      if (m.enabled) VersoTransport.resume?.();
      return saveSubtitle(m.enabled);
    case 'VERSO_CLEAR_CACHE':
      await VersoCache.clear();
      VersoTransport.resetCache?.();
      return { ok: true };
    case 'VERSO_TEST_AI': return VersoProviders.testAI(m.config);
    case 'VERSO_ENSURE_YOUTUBE': await injectMain(m.tabId, true); return { ok: true };
    case 'VERSO_GET_STATE': return tabState(m.tabId);
    case 'VERSO_SET_TARGET': return saveTarget(m);
    case 'VERSO_TRANSLATE_TEXTS': return translate(m, sender);
    case 'VERSO_CHANGE_TARGET': return changeTarget(sender, m.target);
    case 'VERSO_RETRY_FRAMES': return startTranslation(id, m.target, { retryOnly: true, sender });
    case 'VERSO_RESTART_PAGE': return startTranslation(id, m.target, { sender });
    default: return actions[m.type](m);
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (typeof message?.type !== 'string' || ['VERSO_CAPTION_STATUS', 'VERSO_PLAYER_READY', 'VERSO_REMEMBER_CAPTIONS',
    'VERSO_FORGET_CAPTION_SITE', 'VERSO_CAPTION_TOGGLE', 'VERSO_TOOLBAR_SURFACE', 'VERSO_SCHEME_CHANGED',
    'VERSO_TAB_PROGRESS', 'VERSO_READ_SCHEME'].includes(message.type)) return false;
  if (!allowed(message, sender)) {
    reply?.({ ok: false, error: '无效的扩展请求' });
    return false;
  }
  dispatch(message, sender).then(value => reply?.(value), error => {
    if (message.type === 'VERSO_TRANSLATE_TEXTS') {
      const { error: text, status, retryAfterMs } = safeError(error);
      const code = Verso.errorCode(status ? String(status) : text);
      const result = message.kind === 'subtitle' ? { error: code } : { errorCode: code };
      if (status) result.status = status;
      if (retryAfterMs) result.retryAfterMs = retryAfterMs;
      return reply?.(result);
    }
    if (Object.hasOwn(actions, message.type)) fail(message.tabId, error);
    reply?.({ ...safeError(error), ...(error?.result?.active === false ? { active: false, persisted: false } : {}) });
  });
  return true;
});

chrome.tabs.onRemoved.addListener(forget);
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading') forget(tabId);
});

importScripts('captions.js');
