(() => {
  // 扩展更新或重载后，旧脚本可能还留在页面里：版本不同或已失联就让旧实例退场
  const VERSION = chrome.runtime.getManifest().version;
  const previous = globalThis.__verso;
  // Tell the initiator when a child may have a translation of its own.
  const frameHint = window === top && window.length > 0 ? 'frames' : null;
  if (previous?.alive?.(VERSION)) return frameHint;
  const youtubePage = /^(?:www\.|m\.)?youtube\.com$/i.test(location.hostname);
  // 获取标签信息后可能已跳到 YouTube。让新页面的完整脚本负责初始化。
  if (youtubePage && window === top && !globalThis.VersoYouTubeCaptions) return;
  try { previous?.shutdown?.(); } catch {}

  const ui = Verso;
  const needsRefresh = ui.pageNeedsRefresh();
  // A boolean only. Never attach original text, URLs, tokens or session IDs.
  let marked = false;
  function markPage(on) {
    if (on === marked || !document.documentElement) return;
    marked = on;
    document.documentElement.toggleAttribute('data-verso-page-active', on);
  }
  const reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  ui.addMessages({
    '当前页面没有可翻译的文字。': 'No text to translate on this page.',
    '仅处理了可访问的区域': 'Only accessible sections were processed.',
    '字幕偏好读取失败，已停用。请重新开启。': 'Could not read caption preferences. Turn captions on again.',
    '已启用，等待可用字幕': 'Enabled. Waiting for captions.',
    '偏好已保存，当前页未能应用，请重试。': 'Saved, but could not apply to this page. Retry.',
    '翻译中': 'Translating',
    '正在重试…': 'Retrying…',
    '翻译完成': 'Translation complete',
    '当前内容已翻译': 'Visible text translated',
    '无需翻译': 'No translation needed',
    '已翻译': 'Translated',
    '已翻译 {done} / {total} 段': 'Translated {done} of {total} sections',
    '已显示原文': 'Showing original text',
    '已显示译文': 'Showing translation',
    '翻译为': 'Translate to',
    '收起提示（翻译会继续）': 'Dismiss and keep translating',
    '收起翻译状态栏': 'Dismiss translation status',
    '切换语言失败，请重试': 'Could not change the language. Try again.',
    '重试': 'Retry',
    '重新翻译': 'Translate again',
    '刷新页面': 'Reload page',
    '检查翻译服务': 'Check services',
    '无法打开设置，请从 Verso 弹窗进入翻译服务。': 'Open Services from the Verso popup.',
    '字幕翻译失败。{reason}': 'Caption translation failed. {reason}',
    'Verso 中文字幕': 'Verso Chinese captions',
    '已关闭中文字幕': 'Chinese captions disabled'
  });

  const { BLOCK, KEEP, ATTRS, LETTER, ignored, parentOf, attributeAllowed, allowedMetadata,
    visible, eligible, scan, sourceLength, nearRootMargin } = VersoSegments.page;
  const NO_DUAL = new Set(['title', 'button', 'label', 'legend', 'summary', 'option', 'caption']);
  const UI_AREA = 'nav,[role="navigation"],[role="menu"],[role="menubar"],[role="tablist"],[role="toolbar"],[role="button"],button,select';
  const TRANSLATION_FLAGS = ['class', 'hidden', 'aria-hidden', 'contenteditable', 'translate', 'data-verso-ignore'];
  const { SEGMENT_CHARS, escapeHTML, splitLong, decodeHTML, mapParts } = VersoSegments;
  const MAX_INFLIGHT = 8;

  const QUEUED = 1, INFLIGHT = 2, DONE = 3, FAILED = 4;
  const units = new Set();
  const textUnits = new Map();
  const attrUnits = new WeakMap();      // 元素 -> Map(attr -> unit)
  const recordOf = new WeakMap();
  const unitOfTranslation = new WeakMap();
  const watchers = new Map();           // 元素 -> 依附其可见性的 units
  const memo = new Map();
  let memoChars = 0;
  const now = new Set();                // 正在看的这一屏，最先翻
  const hot = new Set();                // 视口上下附近，其次
  const cold = new Set();               // 其余内容，整页模式下后台补齐
  let mode = 'idle';
  let openingBatch = false;
  let pageDelay = 0; // Per-document latency estimate, excluding quick cache hits.
  let prefetchAfter = 0;
  let prefetchTimer = 0;
  let stale = false;
  let termsOnly = false;
  let pageRevision = 0;
  let captionRevisions = { connection: 0, glossary: 0, preset: 0 };
  let target = '';
  let desiredTarget = '';
  let display = 'bilingual';
  let scope = 'lazy';
  let context = null;
  let contextDirty = false;
  let topicVersion = 0;
  let mainHeading = null;
  let pageSerial = 0;
  const inflight = new Set();
  // A manual refresh can fail while its previous translation is still on screen.
  const refreshing = new Set();
  let total = 0;
  let sourceChars = 0;
  let completed = 0;
  let failed = 0;
  const serviceErrorCodes = new Map(); // 仅存仍失败的单元。具体故障优先于一般漏译提示。
  let operationId = 0;
  let lastErrorCode = '', retryAt = 0;
  const translationId = globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2);
  let notice = '';
  let blockedFrames = 0, coveredFrames = 0, nestedBlocked = 0;
  const hasBlockedFrames = () => blockedFrames > coveredFrames || nestedBlocked > 0;
  let directCrossOrigin = false, framePath;
  let warmup = null;
  let warmupTimer = 0;
  let warmupScroll = null;
  let pumpTimer = 0;
  let scrollUntil = 0;
  let deferredAt = 0;
  let reportTimer = 0;
  let scanTimer = 0;
  let pruneTimer = 0;
  const pruneCandidates = new Set();
  let traditionalPage = false;
  const pendingRoots = new Map();
  const earlyRoots = new Set();
  let recheckPending = false;
  const repaintQueue = new Set();
  const subtitleTarget = () => target === 'zh-TW' ? 'zh-TW' : 'zh-CN';
  const cjkTarget = () => /^(zh|ja|ko)/.test(target);
  const active = () => mode === 'translating' || mode === 'translated' || mode === 'error';
  const backgroundBusy = () => !stale && mode === 'translated' && inflight.size > 0;

  function send(payload) {
    try {
      if (payload.type === 'VERSO_GET_PREFERENCES') {
        return chrome.runtime.sendMessage(payload).then(prefs => {
          if (prefs?.revisions) onStorage({ revisions: prefs.revisions }, 'local');
          return prefs;
        });
      }
      if (payload.type === 'VERSO_TRANSLATE_TEXTS' && payload.kind === 'subtitle') {
        const revision = captionRevisions.connection;
        return chrome.runtime.sendMessage({ ...payload, revision }).then(result => {
          // The worker can learn about a service change before this frame does.
          // Rebuild from the current cue without replaying the old conversation.
          if (result?.stale && result.revisions && revision === captionRevisions.connection) {
            onStorage({ connectionChanged: true, revisions: result.revisions }, 'local', true);
          }
          return result;
        });
      }
      return chrome.runtime.sendMessage(payload);
    } catch {
      if (payload.type !== 'VERSO_CANCEL') shutdown(false);
      return Promise.reject(new Error('扩展已更新，请刷新页面'));
    }
  }

  let communicationFailures = 0;
  function notify(payload) {
    send(payload).then(result => {
      if (result?.ok === false) throw new Error();
      communicationFailures = 0;
    }).catch(() => {
      if (++communicationFailures === 3 && document.visibilityState === 'visible') toast.show('请刷新页面', 'warn', true);
    });
  }

  function releaseBatch(batch, resume) {
    inflight.delete(batch);
    for (const { unit } of batch.items) {
      if (!units.has(unit) || unit.state !== INFLIGHT) continue;
      setUnitState(unit, 0);
      if (resume && active() && unit.anchor.isConnected) enqueue(unit);
    }
  }

  function cancelBatch(batch) {
    notify({ type: 'VERSO_CANCEL', kind: 'page', requestId: batch.requestId });
    releaseBatch(batch, true);
  }

  function cancelDistantBatches() {
    for (const batch of inflight) {
      // 一批内还有可读段落时继续等结果，不因切换范围或滚动重复发送。
      if (batch.items.some(({ unit }) => units.has(unit) && unit.anchor.isConnected && (unit.view || unit.near))) continue;
      cancelBatch(batch);
    }
  }

  function stopPageRequests(resume = false) {
    if (inflight.size) {
      const owner = inflight.values().next().value.operationId;
      notify({ type: 'VERSO_CANCEL', kind: 'page', operationId: owner, resume });
    }
    if (resume && inflight.size && active()) schedulePump();
    for (const batch of inflight) releaseBatch(batch, resume);
    clearFeedback();
    clearTimeout(prefetchTimer);
    scrollUntil = deferredAt = prefetchAfter = 0;
  }

  // Keep progress reports constant-time even on long pages. Recount a block
  // only when it enters the queue or its original records have changed.
  function measureUnit(unit, include) {
    const chars = include ? unit.records.reduce((n, record) => n + sourceLength(record.source), 0) : 0;
    sourceChars += chars - (unit.sourceChars || 0);
    unit.sourceChars = chars;
  }

  function setUnitState(unit, next, failure) {
    const old = unit.state;
    if (old === next) return;
    if (!old || !next) measureUnit(unit, next);
    if (!old) total++;
    else if (!next) total--;
    if (old === DONE) completed--;
    if (old === FAILED) {
      failed--;
      serviceErrorCodes.delete(unit);
      // 删除动态内容时可能没有新请求来触发 finish，仍需更新页面和弹窗。
      if (mode === 'error') schedulePump();
    }
    if (next === DONE) completed++;
    if (next === FAILED) {
      failed++;
      if (failure && failure !== 'untranslated') serviceErrorCodes.set(unit, failure);
    }
    unit.state = next;
    if (next === INFLIGHT && unit.view) startFeedback(unit);
    else if (next !== DONE) stopFeedback(unit);
  }

  function state() {
    // Nearby work may still be waiting for scrolling to settle. Count it until dispatch.
    const queued = now.size + hot.size + cold.size;
    const deferred = scope === 'lazy' && !stale && mode === 'translated' ? queued : 0;
    const busy = backgroundBusy();
    return {
      ...(needsRefresh && { needsRefresh: true }),
      ...(desiredTarget && { desiredTarget }),
      hasFrames: window === top && window.length > 0, directCrossOrigin, ...(framePath && { framePath }),
      mode: stale ? 'stale' : mode, total, sourceChars, queued, completed, failed, deferred, target, display, scope, operationId, blockedFrames,
      canRestore: active() && (completed > 0 || (termsOnly && marked) || [...refreshing].some(unit => ready(unit) && mounted(unit))),
      retryAt: !stale && mode === 'error' && lastErrorCode === 'limited' ? retryAt : 0,
      completion: stale || mode !== 'translated' ? '' : !total ? (sameLanguage ? 'none' : 'empty')
        : deferred || (scope === 'lazy' && busy) ? 'visible' : 'full',
      errorCode: !stale && mode === 'error' ? lastErrorCode : '', noticeCode: stale ? '' : notice,
      reducedMotion: !!reducedMotion?.matches, backgroundBusy: busy,
      captions: youtubeSwitch ? subtitles.isVisible() : videoActive, captionCode
    };
  }

  function report(immediate = false) {
    if (immediate) clearTimeout(reportTimer);
    else if (reportTimer) return;
    reportTimer = setTimeout(() => {
      reportTimer = 0;
      notify({ type: 'VERSO_PROGRESS', state: state() });
      toast.update();
    }, !immediate && (mode === 'translating' || backgroundBusy()) ? 200 : 0);
  }

  function blockOf(el) {
    for (let node = el; node; node = parentOf(node)) if (BLOCK.has(node.localName)) return node;
    return null;
  }

  function insideIgnored(el) {
    for (let node = el; node; node = parentOf(node)) if (ignored(node)) return true;
    return false;
  }

  function insideKeep(el) {
    for (let node = el; node && !BLOCK.has(node.localName); node = parentOf(node)) if (KEEP.has(node.localName)) return true;
    return false;
  }

  let sameLanguage = false;
  const alreadyTarget = text => VersoSegments.page.alreadyTarget(text, target, traditionalPage);

  const touched = new Set();
  const leadingNumbers = new WeakMap();
  let scanGeneration = 0;

  function newUnit(anchor, kind) {
    const unit = { anchor, kind, records: [], state: 0, view: kind === 'title', version: 0, born: scanGeneration, dual: undefined, tr: null };
    units.add(unit);
    if (kind !== 'title') {
      const list = watchers.get(anchor);
      if (list) {
        // 已经观察过的元素不会因新增属性再次收到交叉事件。
        unit.near = list[0].near;
        unit.view = list[0].view;
        list.push(unit);
      } else {
        watchers.set(anchor, [unit]);
        intersection.observe(anchor);
        viewport.observe(anchor);
      }
    }
    return unit;
  }

  // 虚拟列表在节点离开文档后改写内容，观察器收不到这些变更。挂回时按实际值核对。
  function reuse(record, value) {
    if (value !== record.shown) return false;
    const unit = record.unit;
    if (!unit.state || unit.state === DONE) touched.add(unit);
    return true;
  }

  function addText(node, block, keep) {
    if (!block) return;
    const known = recordOf.get(node);
    let carried = null;
    if (known) {
      // YouTube 等站点会把已渲染的节点整体搬到新位置：记录跟着搬到新所在的块
      if (known.unit.anchor === block && known.keep === keep && reuse(known, node.data)) return;
      if (node.data === known.shown) carried = known; // 节点上显示的是我们写的译文：沿用真正的原文
      detachRecord(known);
    }
    const text = carried ? carried.source : node.data;
    if (!text.trim()) return;
    let unit = textUnits.get(block);
    const letters = LETTER.test(text);
    if (!keep && !carried) {
      // 纯数字/符号（如 “Posted <span>3</span> hours ago” 里的 3）只作上下文，单独出现时跳过；
      // 出现在块里第一段文字之前的先记下，等文字出现时一起收进来，否则译文会丢掉开头的数字
      if (!letters && !unit) {
        const early = leadingNumbers.get(block);
        if (early) early.add(node);
        else leadingNumbers.set(block, new Set([node]));
        return;
      }
      if (letters && alreadyTarget(text)) { sameLanguage = true; return; }
    }
    if (!unit) {
      unit = newUnit(block, block.localName === 'title' ? 'title' : 'text');
      textUnits.set(block, unit);
      for (const early of leadingNumbers.get(block) || []) {
        if (early === node || !early.isConnected || recordOf.has(early) || !early.data.trim() ||
            LETTER.test(early.data) || insideIgnored(parentOf(early))) continue;
        const record = { node: early, unit, keep: false, source: early.data, translated: null, shown: early.data };
        recordOf.set(early, record);
        unit.records.push(record);
        unit.unsorted = true;
      }
      leadingNumbers.delete(block);
    }
    const record = carried
      ? { node, unit, keep, source: carried.source, translated: carried.translated, shown: carried.shown }
      : { node, unit, keep, source: text, translated: null, shown: text };
    recordOf.set(node, record);
    unit.records.push(record);
    unit.version += 1;
    unit.dual = undefined;
    unit.flow = null;
    if (unit.born !== scanGeneration) unit.unsorted = true; // 旧块里插入了新节点，需按文档顺序重排
    touched.add(unit);
  }

  function detachRecord(record) {
    const unit = record.unit;
    unit.records = unit.records.filter((item) => item !== record);
    recordOf.delete(record.node);
    if (unit.records.length) invalidate(unit);
    else discardUnit(unit);
  }

  function invalidate(unit) {
    if (unit.invalidated) return;
    stopFeedback(unit);
    unit.invalidated = true;
    unit.version += 1;
    unit.dual = undefined;
    unit.flow = null;
    for (const record of unit.records) record.translated = null;
    touched.add(unit);
  }

  function syncAttribute(el, name) {
    let byName = attrUnits.get(el);
    const known = byName?.get(name);
    if (!attributeAllowed(el, name)) {
      if (known) {
        const record = known.records[0];
        // 按钮新增 name 后应提交原值，改为输入框时则不读写其内容。
        if (name === 'value' && /^(button|reset|submit)$/i.test(el.type) &&
            record.shown !== record.source && el.getAttribute(name) === record.shown) {
          el.setAttribute(name, record.source);
        }
        discardUnit(known);
      }
      return;
    }
    const value = el.getAttribute(name);
    if (known) {
      if (reuse(known.records[0], value)) return;
      discardUnit(known);
    }
    if (!value || !LETTER.test(value) || alreadyTarget(value)) return;
    if (!byName) attrUnits.set(el, (byName = new Map()));
    const unit = newUnit(el, 'attr');
    unit.records.push({ el, attr: name, unit, source: value, translated: null, shown: value });
    byName.set(name, unit);
    touched.add(unit);
  }

  const visitor = {
    addText, syncAttribute, attrUnits, trackHost, watch,
    translation(node) {
      if (!unitOfTranslation.has(node) && node.getAttribute('data-verso-translation') === translationId) node.remove();
    }
  };

  function walk(start, owner, ownerKeep) {
    scan([start, owner, ownerKeep], visitor);
  }

  function scanAll() {
    const title = document.querySelector('head > title');
    if (title?.firstChild?.nodeType === 3) addText(title.firstChild, title, false);
    if (document.body && !ignored(document.documentElement)) walk(document.body, document.body, false);
  }

  const clip = (text, size) => (text || '').replace(/\s+/g, ' ').trim().slice(0, size);

  // 只使用扫描时允许翻译的原文。直接读 textContent 会带入编辑器草稿和双语译文。
  function refreshContext() {
    contextDirty = false;
    mainHeading = document.querySelector('h1');
    const heading = textUnits.get(mainHeading);
    const title = document.querySelector('head > title')?.firstChild;
    const originalTitle = title && recordOf.get(title);
    const description = document.querySelector('meta[name="description"], meta[property="og:description"]');
    const next = {
      traditional: traditionalPage,
      title: !title || !allowedMetadata(title.parentElement) ? '' :
        clip(originalTitle && originalTitle.shown === title.data ? originalTitle.source : document.title, 120),
      host: location.hostname.replace(/^www\./, ''),
      heading: clip(heading?.records.filter(r => r.node.isConnected && permitted(r)).map(r => r.source).join(''), 120),
      description: allowedMetadata(description) ? clip(description.content, 300) : ''
    };
    const previous = context;
    context = next;
    if (!previous) return;
    // 通知数量变化不代表切换文章。继续沿用缓存。
    const topic = title => title.replace(/^\(\d+\)\s*/, '');
    if (topic(previous.title) === topic(next.title) && previous.heading === next.heading &&
        previous.description === next.description && previous.traditional === next.traditional) return;
    memo.clear();
    memoChars = 0;
    topicVersion++;
    stopPageRequests(true);
  }

  function scanRoot(root) {
    if (!root.isConnected) return;
    const titleEl = root.nodeType === 3 ? root.parentElement : root;
    if (titleEl?.localName === 'title') {
      if (titleEl.firstChild?.nodeType === 3) addText(titleEl.firstChild, titleEl, false);
      return;
    }
    if (root.nodeType === 3) {
      const parent = parentOf(root);
      if (parent && !insideIgnored(parent)) addText(root, blockOf(parent), insideKeep(parent));
      return;
    }
    if (insideIgnored(parentOf(root))) return;
    walk(root, blockOf(root), insideKeep(parentOf(root)));
  }

  function sortTouched() {
    for (const unit of touched) {
      if (unit.kind === 'title' || unit.anchor.localName === 'h1') contextDirty = true;
      if (!unit.unsorted) continue;
      unit.records.sort((a, b) => (a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
      unit.unsorted = false;
    }
    scanGeneration += 1;
  }

  function commitTouched(changedRegions) {
    // 站点可能只更新小标题而复用整组按钮。仅复核曾经使用过区域语境的控件。
    for (const unit of touched) {
      const { anchor } = unit;
      // A site may replace just a heading (or the preceding reply) and
      // reuse a paragraph. Recheck only its direct dependent, not the list.
      if (unit.kind === 'text' && /^(p|h[2-6])$/.test(anchor.localName) &&
          !sameSource(unit, proseSources.get(unit))) checkDependent(proseRow(anchor).nextElementSibling);
      const region = anchor.parentElement;
      if (!controlRegions.has(region) || region.firstElementChild !== anchor || !anchor.matches(headingSelector)) continue;
      (changedRegions ??= new Set()).add(region);
    }
    if (changedRegions) for (const region of changedRegions) {
      if (region.isConnected) refreshControls(region);
    }
    sortTouched();
    if (contextDirty) refreshContext();
    for (const unit of touched) {
      // 站内跳转有时复用同一个文本节点。只重新检查被站点改写或挂回的部分。
      if (unit.state === DONE && (unit.topicVersion !== topicVersion || unit.area !== controlArea(unit) ||
          proseMoved(unit))) invalidate(unit);
      if (unit.state) measureUnit(unit, true);
      unit.invalidated = false;
      repaintQueue.add(unit);
      if (!translatable(unit)) {
        clearViewWait(unit);
        now.delete(unit);
        hot.delete(unit);
        cold.delete(unit);
        if (unit.state !== INFLIGHT) setUnitState(unit, 0);
      } else if (active()) enqueue(unit);
      else if (unit.state === DONE && !ready(unit)) setUnitState(unit, 0);
    }
    touched.clear();
    scheduleRepaint();
  }

  const translatable = unit => unit.records.some(record => eligible(record.source, record.keep));

  // details 自身始终有可见的摘要。只登记实际因折叠而跳过的段落，避免反复扫描整棵子树。
  const collapsed = new WeakMap();
  function waitForView(unit) {
    const details = unit.anchor.closest('details:not([open])');
    unit.waitingForView = details || unit.anchor;
    if (!details) return;
    let list = collapsed.get(details);
    if (!list) collapsed.set(details, list = new Set());
    list.add(unit);
  }

  function clearViewWait(unit) {
    if (!unit.waitingForView) return;
    const list = collapsed.get(unit.waitingForView);
    if (list?.delete(unit) && !list.size) collapsed.delete(unit.waitingForView);
    unit.waitingForView = null;
  }

  function enqueue(unit) {
    if (stale || unit.state === QUEUED || unit.state === INFLIGHT) return;
    if (unit.state === DONE && ready(unit)) return;
    if (!translatable(unit)) return;
    clearViewWait(unit);
    setUnitState(unit, QUEUED);
    rewatch(unit.anchor);
    place(unit);
    schedulePump();
  }

  function place(unit) {
    now.delete(unit);
    hot.delete(unit);
    cold.delete(unit);
    (unit.view ? now : unit.near ? hot : cold).add(unit);
  }

  function schedulePump() {
    if (!pumpTimer) pumpTimer = setTimeout(pump, 16);
  }

  function scrolling({ target }) {
    if (scope !== 'lazy' || stale || !active()) return;
    // 首屏加载时，自动定位目录的滚动只影响目录本身。多个容器同时滚动时仍整页等待。
    if (warmup) warmupScroll = warmupScroll && warmupScroll !== target ? document : target;
    scrollUntil = performance.now() + 80;
    // Scrolling beyond a screen should not immediately spend another screen of tokens.
    prefetchAfter = scrollUntil + (pageDelay > 1200 ? 350 : 160);
    if (inflight.size) schedulePump();
  }

  function visibilityObserver(key, margin) {
    return new IntersectionObserver((entries) => {
      let moved = false, entered = false;
      for (const entry of entries) {
        const box = entry.boundingClientRect;
        if (!entry.isIntersecting && !box.width && !box.height) watchProxy(entry.target);
        for (const unit of watchers.get(entry.target) || []) {
          unit[key] = entry.isIntersecting;
          // 整页扫描时被 CSS 隐藏的面板已退出队列。展开时重新校验，无需监听全页样式变化。
          if (entry.isIntersecting && unit.waitingForView && active()) {
            enqueue(unit);
            continue;
          }
          if (unit.state === INFLIGHT && key === 'view') {
            if (unit.view) {
              entered = true;
              startFeedback(unit);
            } else stopFeedback(unit);
          }
          if (unit.state === QUEUED) {
            place(unit);
            moved = true;
          }
        }
      }
      if (entered) for (const batch of inflight) {
        if (!batch.prefetch || batch.promoted || !batch.items.some(({ unit }) => unit.view)) continue;
        batch.promoted = true;
        notify({ type: 'VERSO_PROMOTE', requestId: batch.requestId });
      }
      // 两个观察器回调顺序不固定。首轮位置都就绪后，先发可见段落，再并行预取。
      if (warmup?.delete(key) && !warmup.size) {
        warmup = null;
        clearTimeout(warmupTimer);
        clearTimeout(pumpTimer);
        pump();
      } else if (moved || mode === 'translating') schedulePump();
    }, { rootMargin: margin });
  }
  // 块本身没有盒子（display: contents、被搬空的容器）时，改看其中文字所在的元素
  function watchProxy(anchor) {
    for (const unit of watchers.get(anchor) || []) {
      if (unit.kind !== 'text' || unit.proxied || unit.state === DONE) continue;
      const proxy = unit.records.find((record) => record.node.isConnected)?.node.parentElement;
      if (!proxy || proxy === anchor) continue;
      unit.proxied = proxy;
      const list = watchers.get(proxy);
      if (list) list.push(unit);
      else {
        watchers.set(proxy, [unit]);
        intersection.observe(proxy);
        viewport.observe(proxy);
      }
    }
  }
  const released = new WeakSet();
  function unwatch(el, unit) {
    const list = watchers.get(el);
    if (!list) return;
    const index = list.indexOf(unit);
    if (index >= 0) list.splice(index, 1);
    if (list.length) return;
    watchers.delete(el);
    released.delete(el);
    intersection.unobserve(el);
    viewport.unobserve(el);
  }

  function releaseWatch(anchor) {
    const list = watchers.get(anchor);
    if (!list || list.some((unit) => unit.state !== DONE) || released.has(anchor)) return;
    released.add(anchor);
    intersection.unobserve(anchor);
    viewport.unobserve(anchor);
    for (const unit of list) {
      if (!unit.proxied) continue;
      unwatch(unit.proxied, unit);
      unit.proxied = null;
    }
  }
  function rewatch(anchor) {
    if (!released.has(anchor)) return;
    released.delete(anchor);
    intersection.observe(anchor);
    viewport.observe(anchor);
  }
  const intersection = visibilityObserver('near', nearRootMargin);
  const viewport = visibilityObserver('view', '0px');

  function cleanText(record) {
    const core = record.source.trim();
    // 只有内部含换行时才查样式；pre-wrap 等保留换行（如推文），其余折叠空白以减少字数
    const preserveLines = record.node && core.includes('\n') && /pre|break-spaces/.test(getComputedStyle(record.node.parentElement || document.body).whiteSpace);
    return preserveLines ? core : core.replace(/\s+/g, ' ');
  }

  // 仅用已纳入翻译的区块标题在本地判断短按钮所属功能。不读取输入值、额外的
  // 隐藏文字或整个父节点，也不把标题原文拼进标签。未知场景沿用正常去重。
  const controlSelector = 'button,label,[role="button"],[role="menuitem"]';
  const headingSelector = 'h2,h3,h4,h5,h6,legend,summary';
  const controlRegions = new WeakSet();
  const controlAreas = [
    [/\b(?:banking|financial|savings accounts?)\b/i, 'banking'],
    [/\b(?:rivers?|shoreline|waterways?)\b/i, 'river geography'],
    [/\b(?:git|branches|repositories)\b/i, 'version control'],
    [/\b(?:downloads?|file transfers?)\b/i, 'downloads'],
    [/\b(?:video|media player|playback|audio player)\b/i, 'playback'],
    [/\b(?:jobs?|careers?|job applications?)\b/i, 'job application'],
    [/\b(?:magazine|periodicals?)\b/i, 'magazine'],
    [/\b(?:issue tracker|bug reports?)\b/i, 'issue tracker']
  ];
  function refreshControls(region) {
    for (const button of region.querySelectorAll(controlSelector)) {
      const control = textUnits.get(button);
      if (control?.state === DONE && control.area !== controlArea(control)) touched.add(control);
    }
  }

  function controlArea(unit) {
    if (unit.kind !== 'text' || unit.records.length !== 1 ||
        !/^[a-z]{2,20}$/i.test(unit.records[0].source.trim()) ||
        !unit.anchor.matches(controlSelector)) return '';
    const region = unit.anchor.closest('section,fieldset,dialog,details,[role="group"],[role="region"]');
    if (!region) return '';
    controlRegions.add(region);
    const heading = region.firstElementChild;
    if (!heading?.matches(headingSelector)) return '';
    const record = textUnits.get(heading)?.records.find(r => !r.keep && r.node.isConnected);
    if (!record) return '';
    const title = record.source.slice(0, 80);
    const area = controlAreas.find(([pattern]) => pattern.test(title))?.[1] || '';
    if (area === 'job application' && /^resume$/i.test(unit.records[0].source.trim())) {
      // Distinguish a résumé field from a button to continue the application.
      return unit.anchor.localName === 'label' ? 'job application form' : 'job application action';
    }
    return area;
  }

  function permitted(record) {
    const el = record.el || parentOf(record.node);
    if (!el || !el.isConnected) return false;
    if (el.localName === 'title') return allowedMetadata(el);
    // 折叠的 details 容器本身可见，直接挂在它下面的正文仍未展开。
    if (record.node && el.localName === 'details' && !el.open) return false;
    if (record.el ? !attributeAllowed(el, record.attr) || ignored(el, true) || insideIgnored(parentOf(el)) : insideIgnored(el)) return false;
    return visible(el);
  }

  // Scope prose to sibling paragraphs in the same reading area. Read only
  // original records that have already been admitted by the normal queue.
  // Never walk a parent for text, look ahead to an unrequested paragraph, or
  // include inline code, drafts, controls or the extension's own rendering.
  let proseSources = new WeakMap();
  const nonProse = UI_AREA + ',form,fieldset,dialog,aside,footer,header,table,li,dl,[role="list"],[role="listitem"],[role="grid"],[role="textbox"],[role="feed"]';
  const continuation = /^(?:(?:it|its|this|that|these|those|they|their|he|his|she|her|however|instead|otherwise|therefore|then|but|so)\b|这|那|他|她|它|该|因此|然而|これ|それ|しかし|그것)/iu;
  const shortTerm = /^(?:(?:the|an?)\s+)?[\p{L}\p{M}'’-]{2,24}[.?!。！？]?$/iu;
  const actionLabel = /^(?:(?:read|learn|show|view|see|load) (?:more|less|all|details)|查看更多|展开全文|加载更多)[.…→]?$/iu;
  function excerpt(text, start = false, limit = 152) {
    const edge = start ? text.slice(0, limit) : text.slice(-limit);
    return edge.replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '').replace(/\s+/g, ' ').trim();
  }

  function sameSource(unit, stamp) {
    return stamp && stamp.version === unit.version && stamp.topic === topicVersion && stamp.target === target;
  }

  // Some editors put each paragraph in its own div. Unwrap exactly one
  // layout box, without searching descendants or collecting container text.
  const semanticRow = '[role],[tabindex],[aria-live],[aria-label],[aria-labelledby],[aria-hidden="true"],' +
    '[contenteditable],[inert],[hidden],[popover],[itemprop~="author"],[itemprop~="datePublished"]';
  function wrappedParagraph(box) {
    if (box?.localName !== 'div' || box.childElementCount !== 1 || box.firstElementChild.localName !== 'p' ||
        box.matches(semanticRow) || box.firstElementChild.matches(semanticRow)) return;
    for (const child of box.childNodes) if (child.nodeType === 3 && child.data.trim()) return;
    return box.firstElementChild;
  }

  function proseRow(anchor) {
    return anchor.localName === 'p' && wrappedParagraph(anchor.parentElement) === anchor ? anchor.parentElement : anchor;
  }

  function checkDependent(anchor) {
    const next = textUnits.get(wrappedParagraph(anchor) || anchor);
    if (next?.state === DONE && proseSources.get(next)?.before) touched.add(next);
  }

  function proseContext(unit, first) {
    const { anchor, records } = unit;
    if (unit.kind !== 'text' || anchor.localName !== 'p' || actionLabel.test(first)) return '';
    const row = proseRow(anchor);
    const sibling = row.previousElementSibling;
    const previous = wrappedParagraph(sibling) || sibling;
    const source = textUnits.get(previous);
    const stamp = proseSources.get(source);
    if (!sameSource(source, stamp) || !source.records.length || source.records.length > 12) return '';
    if (row !== anchor || previous !== sibling) {
      if (previous.matches(semanticRow) || anchor.matches(semanticRow)) return '';
      for (let node = row.previousSibling; node && node !== sibling; node = node.previousSibling) {
        if (node.nodeType === 3 && node.data.trim()) return '';
      }
    }
    // Short prose by itself is not a reason to resend the previous line.
    // Keep repeated rows and independent statements eligible for deduplication.
    const section = previous.localName !== 'p';
    const reply = first.length <= 80 && /[?？؟]["'”’」]?\s*$/.test(source.records.at(-1).source.slice(-16));
    // A referent can also sit inside a short clause ("Turn it down.") or be
    // implicit in a definite noun ("The crane was back."). Don't turn a
    // numbered list or a repeated call to action into one request per row.
    const reference = first.length <= 64 && !/\p{N}/u.test(first) &&
      /[.?!。！？]["'”’」]?$/u.test(first) &&
      /\b(?:it|them|him|her|the|this|those|these|we|our|that)\b|これ|それ|彼[女ら]?|그것/iu.test(first);
    if (!section && !reply && !continuation.test(first) && !shortTerm.test(first) && !reference) return '';
    const readingArea = 'article,main,section,[role="article"],[role="main"]';
    const area = anchor.closest(readingArea);
    if (!area || previous.closest(readingArea) !== area || anchor.closest(nonProse) ||
        records.some(r => r.keep || r.node.parentElement?.closest('a,button,label,[role="link"],[role="button"]'))) return '';
    if (!mounted(source) || previous.closest(nonProse) || source.records.some(r =>
      r.keep || !previous.contains(r.node) || !permitted(r) || invisible(r.node.parentElement) ||
      r.node.parentElement?.closest('a,button,label,[role="link"],[role="button"]'))) return '';
    const text = excerpt(source.records.map(r => excerpt(r.source, section)).join(' '), section, 104);
    if (!text || text === first || /@|https?:\/\//i.test(text) || /^(?:[\p{L}\p{M}]+\s+|#)\p{N}+[.:]?$/u.test(text)) return '';
    if (!section && text.length < 48 && !/[.?!。！？؟…]["'”’」]?$/.test(text)) return '';
    return (section ? 'Section: ' : 'Before: ') + text;
  }

  // Frameworks can move a translated paragraph to a different section
  // without changing a single text node. Re-evaluate it only on reuse.
  function proseMoved(unit) {
    const stamp = proseSources.get(unit);
    return stamp && unit.anchor.localName === 'p' && unit.records.length &&
      stamp.before !== proseContext(unit, cleanText(unit.records[0]));
  }

  function segmentOf(parts, area = '', neighbor = '') {
    const html = parts.length === 1 ? escapeHTML(parts[0].piece) : parts.map((part, index) =>
      `<a i=${index}${part.record.keep ? ' class="notranslate"' : ''}>${escapeHTML(part.piece)}</a>`).join('');
    const key = neighbor ? '\0' + neighbor.length + ':' + neighbor + html : area ? area + '\0' + html : html;
    return { parts, html, key, area, neighbor };
  }

  function piecesOf(record) {
    return splitLong(cleanText(record)).map(piece => ({ record, piece }));
  }

  function segmentsOf(unit) {
    if (dropDisconnected(unit)) measureUnit(unit, true);
    if (!translatable(unit)) return [];
    if (unit.records.some(record => !permitted(record))) {
      waitForView(unit);
      return [];
    }
    const segments = [];
    let current = [];
    let length = 0;
    for (const record of unit.records) {
      for (const part of piecesOf(record)) {
        const { piece } = part;
        if (current.length && length + piece.length > SEGMENT_CHARS) {
          segments.push(current);
          current = [];
          length = 0;
        }
        current.push(part);
        length += piece.length + 12;
      }
    }
    if (current.length) segments.push(current);
    unit.area = controlArea(unit);
    // The first screen may promote the lead ahead of its section. Retain
    // that absence of context when only the glossary is being refreshed.
    const prior = proseSources.get(unit);
    const before = sameSource(unit, prior) && !prior.before && !refreshing.has(unit)
      ? '' : proseContext(unit, segments[0][0].piece);
    const split = segments.length > 1 && unit.kind === 'text' && unit.anchor.localName === 'p' &&
      !unit.anchor.closest(nonProse) && !unit.records.some(r => r.keep);
    return segments.map((parts, i) => {
      let neighbor = before;
      if (split && i) neighbor = 'Before: ' + excerpt(segments[i - 1].at(-1).piece);
      else if (split && !neighbor) neighbor = 'After: ' + excerpt(segments[1][0].piece, true);
      return segmentOf(parts, unit.area, neighbor);
    });
  }

  // Only promote an introduction that is already in the observable prefetch
  // range. Avoid layout reads and keep each paragraph intact.
  function prioritizeOpening() {
    const headings = [], titles = [], prose = [], rest = [];
    for (const unit of now) {
      const tag = unit.anchor.localName;
      if (unit.kind === 'title') titles.push(unit);
      else if (unit.kind === 'text' && tag === 'h1') headings.push(unit);
      else if (unit.kind === 'text' && /^(p|blockquote|h[2-6])$/.test(tag)) prose.push(unit);
      else rest.push(unit);
    }
    now.clear();
    for (const group of [headings, titles, prose, rest]) for (const unit of group) now.add(unit);
    if (!headings.length) return;
    const title = headings[0].anchor;
    const region = title.closest('article,main,[role="main"]') || document.body;
    const intro = unit => unit.kind === 'text' && unit.anchor.localName === 'p' &&
      region.contains(unit.anchor) && !unit.anchor.closest('nav,footer,[role="navigation"]') &&
      (title.compareDocumentPosition(unit.anchor) & Node.DOCUMENT_POSITION_FOLLOWING) &&
      unit.records.reduce((n, r) => n + r.source.length, 0) >= 80;
    // Some sites mark the introduction as an aside. A visible summary still
    // matters more than a quote or other content below the fold.
    const bodyIntro = unit => intro(unit) && !unit.anchor.closest('aside,blockquote');
    const visible = prose.find(bodyIntro) || prose.find(intro);
    const lead = visible || (hot.size > 1 && [...hot].find(bodyIntro));
    if (!lead) return;
    const header = [headings[0], ...titles];
    const size = units => units.reduce((sum, u) => sum + u.records.reduce(
      (chars, r) => chars + r.source.length + (u.records.length > 1 ? 12 : 0), 0), 0);
    // On compact pages keep the original request count. On a crowded page
    // let the heading and first substantial paragraph return independently.
    if (now.size <= 8) {
      if (visible && size([...now]) <= ui.visibleBatch[0]) return;
      if (size([...header, lead]) <= 420) return [[...header, lead]];
    }
    return [header, [lead]];
  }

  function waitForPositions() {
    warmup = new Set(['near', 'view']);
    warmupScroll = null;
    clearTimeout(warmupTimer);
    warmupTimer = setTimeout(recoverViewport, 180);
  }

  // Background tabs may not receive IntersectionObserver's first callback.
  // Use a bounded pass on timeout only. Observers take over when the tab wakes.
  function recoverViewport() {
    warmup = null;
    let inspected = 0;
    for (const [anchor, list] of watchers) {
      if (++inspected > 1500) break;
      if (!anchor.isConnected || !list.some(unit => unit.state === QUEUED && !unit.view)) continue;
      const box = anchor.getBoundingClientRect();
      if (!box.height || !box.width || box.top >= innerHeight || box.bottom <= 0 ||
          box.left >= innerWidth || box.right <= 0) continue;
      for (const unit of list) if (unit.state === QUEUED) {
        unit.view = true;
        place(unit);
      }
    }
    schedulePump();
  }

  function takeBatch(skipRoot, focus) {
    const batch = { operationId, items: [], unique: [], results: new Map() };
    const { items, unique, results } = batch;
    const seen = new Set();
    let chars = 0;
    const sources = focus ? [focus] : scope === 'full' ? [now, hot, cold] : [now, hot];
    for (const set of sources) {
      if (skipRoot && set !== now) break;
      const visible = openingBatch && now.size > 8 ? [240, 8]
        : pageDelay > 1200 ? [400, 16] : ui.visibleBatch;
      const [limit, maxItems] = set === now ? visible : [set === hot ? 2500 : 16000, 200];
      for (const unit of set) {
        const queue = focus ? (unit.view ? now : hot) : set;
        if (skipRoot && (unit.kind === 'title' || skipRoot.contains(unit.anchor))) continue;
        const fresh = refreshing.has(unit);
        if (fresh && items.length) return batch;
        const segments = unit.anchor.isConnected ? segmentsOf(unit) : [];
        if (!segments.length) {
          queue.delete(unit);
          setUnitState(unit, 0);
          continue;
        }
        // 服务只接收未命中的唯一片段。重复按钮不挤占首屏名额，长段落仍整段更新。
        const before = unique.length;
        for (const segment of segments) {
          const { html, key } = segment;
          if (seen.has(key)) continue;
          seen.add(key);
          const cached = fresh ? undefined : memo.get(key);
          if (cached !== undefined) {
            memo.delete(key);
            memo.set(key, cached);
            results.set(key, cached);
            continue;
          }
          if (items.length && (chars + html.length > limit || unique.length >= maxItems)) {
            unique.length = before; // 留给下一批，不能只发送该段落的前几个片段
            return batch;
          }
          unique.push(segment);
          chars += html.length;
        }
        queue.delete(unit);
        setUnitState(unit, INFLIGHT);
        if (unit.kind === 'text' && /^(p|h[2-6])$/.test(unit.anchor.localName)) {
          const first = segments[0].neighbor;
          const before = first.startsWith('After: ') ? '' : first;
          proseSources.set(unit, { version: unit.version, topic: topicVersion, target, before });
        }
        batch.prefetch = !focus && set !== now;
        items.push({ unit, segments, version: unit.version, topic: topicVersion });
        if (fresh) { batch.fresh = true; return batch; }
        if (items.length >= 200) return batch;
      }
      // 不用低优先级内容填满当前批次，让首屏能独立返回和显示。
      if (items.length) break;
    }
    return batch;
  }

  function pageFailure() {
    stopPageRequests();
    mode = 'error';
    lastErrorCode = 'reload';
    report(true);
    toast.show(lastErrorCode, 'error', true);
  }
  function pump() {
    try { runPump(); } catch { pageFailure(); }
  }

  function runPump() {
    pumpTimer = 0;
    clearTimeout(prefetchTimer);
    if (stale || !active() || warmup) return;
    flushPageMutations();
    const time = performance.now();
    const wait = scrollUntil - time;
    // 视口回调可能晚于滚动结束。静止正文的首批优先级与是否还要等待滚动分开决定。
    let skipRoot = scope === 'lazy' && warmupScroll !== document ? warmupScroll : null;
    warmupScroll = null;
    const defer = scope === 'lazy' && wait > 0 && (now.size || hot.size || inflight.size) &&
      (!deferredAt || time - deferredAt < 280);
    if (defer) {
      deferredAt ||= time;
      pumpTimer = setTimeout(pump, Math.ceil(wait));
      if (!skipRoot || !now.size) return;
    } else deferredAt = 0;
    if (scope === 'lazy' && scrollUntil && wait <= 0) {
      scrollUntil = 0;
      cancelDistantBatches();
    }
    const opening = openingBatch && now.size && !skipRoot ? prioritizeOpening() : null;
    while (inflight.size < MAX_INFLIGHT && (now.size || hot.size || (scope === 'full' && cold.size))) {
      if (scope === 'lazy' && !now.size && !opening?.length) {
        if (inflight.size >= 2) break;
        if (prefetchAfter > time) {
          // A newly visible paragraph must be able to wake the pump immediately.
          clearTimeout(prefetchTimer);
          prefetchTimer = setTimeout(schedulePump, Math.ceil(prefetchAfter - time));
          break;
        }
      }
      const focus = opening?.shift();
      const batch = takeBatch(skipRoot, focus);
      if (skipRoot && !defer) {
        skipRoot = null;
        if (!batch.items.length) continue;
      }
      if (!batch.items.length && focus) continue;
      if (!batch.items.length) break;
      openingBatch = false;
      batch.requestId = ++pageSerial;
      inflight.add(batch);
      // 滚动补译只更新工具栏，不再弹出进度提示。
      if (inflight.size === 1 && backgroundBusy()) report(true);
      // A child frame's initial report still counted these sections as queued.
      // Share the existing throttle and let a fast completion replace the update.
      else report();
      translateBatch(batch).catch(() => {
        if (inflight.has(batch)) for (const { unit } of batch.items) {
          if (units.has(unit) && unit.state === INFLIGHT) renderFailure(unit);
        }
      }).finally(() => {
        if (inflight.delete(batch)) schedulePump();
      });
      if (skipRoot) break; // 只提前发送首批，余下的短段落和滚动落点一起合批
    }
    if (!inflight.size && !now.size && !hot.size && (scope !== 'full' || !cold.size)) finish();
  }

  function finish() {
    const first = mode === 'translating';
    const recovered = mode === 'error' && !failed;
    const reason = failed ? ui.primaryError(serviceErrorCodes.values()) || 'untranslated' : '';
    const newError = failed && (mode !== 'error' || reason !== lastErrorCode);
    lastErrorCode = reason;
    if (!total) {
      mode = 'translated';
      const empty = '当前页面没有可翻译的文字。';
      report(true);
      if (first || recovered) toast.show(hasBlockedFrames() ? '仅处理了可访问的区域' : sameLanguage ? '无需翻译' : empty, 'done', true);
      return;
    }
    mode = failed ? 'error' : 'translated';
    const pendingScroll = scope !== 'full' && cold.size;
    report(true);
    if (first || newError || recovered) {
      if (!failed && hasBlockedFrames()) return toast.show('仅处理了可访问的区域', 'done', true);
      toast.show(failed ? lastErrorCode : notice || (pendingScroll ? '当前内容已翻译' : '翻译完成'), failed ? 'error' : notice ? 'warn' : 'success', true);
    }
  }

  function applyReady(batch) {
    const ready = [], pending = [];
    for (const item of batch.items) {
      (item.segments.every(s => batch.results.has(s.key)) ? ready : pending).push(item);
    }
    if (!ready.length) return;
    batch.items = pending;
    applyResults(ready, batch.results);
  }

  function remember(batch, index, value) {
    const { key, parts } = batch.unique[index];
    if (parts.length > 1 && !VersoInline(value, parts.length)) return;
    if (batch.results.has(key)) return;
    batch.results.set(key, value);
    memoChars += key.length + value.length;
    if (memo.has(key)) memoChars -= key.length + memo.get(key).length;
    else if (pendingRoots.size) recheckPending = true;
    memo.set(key, value);
    while (memo.size > 8000 || memoChars > 2000000) {
      const oldest = memo.keys().next().value;
      memoChars -= oldest.length + memo.get(oldest).length;
      memo.delete(oldest);
    }
  }

  function partialResults({ requestId, items }) {
    if (!active() || stale || !Array.isArray(items)) return;
    const batch = [...inflight].find(b => b.requestId === requestId);
    if (!batch) return;
    flushPageMutations();
    if (!inflight.has(batch)) return;
    for (const pair of items) {
      if (!Array.isArray(pair)) continue;
      const [position, value] = pair;
      if (!Number.isInteger(position) || position < 0 || position >= batch.partLength) continue;
      const index = (batch.offset || 0) + position;
      if (Number.isInteger(index) && batch.unique[index] && typeof value === 'string' && value.trim()) {
        remember(batch, index, value);
      }
    }
    applyReady(batch);
  }

  async function translateBatch(batch) {
    const { unique, results } = batch;
    let failure;
    try {
      if (unique.length) {
        if (results.size) applyReady(batch);
        const started = performance.now();
        const response = { translations: [] };
        // A single paragraph can exceed one message. Commit it only after reassembly.
        for (let offset = 0; offset < unique.length;) {
          let end = offset, chars = 0;
          while (end < unique.length && end - offset < 200 && chars + unique[end].html.length <= 65536) {
            chars += unique[end++].html.length;
          }
          if (end === offset) throw new Error('译文格式超限');
          const part = unique.slice(offset, end);
          const topic = { ...context };
          if (part.some(s => s.area)) topic.labels = part.map(s => s.area);
          if (part.some(s => s.neighbor)) topic.neighbors = part.map(s => s.neighbor);
          if (offset) batch.requestId = ++pageSerial;
          batch.offset = offset;
          batch.partLength = part.length;
          const result = await send({ type: 'VERSO_TRANSLATE_TEXTS', requestId: batch.requestId, operationId: batch.operationId, revision: pageRevision,
            fresh: batch.fresh, target, context: topic, texts: part.map(s => s.html), prefetch: batch.prefetch });
          if (!inflight.has(batch)) return;
          if (result?.stale) {
            markStale();
            return;
          }
          if (result?.errorCode || result?.error) {
            Object.assign(response, result);
            break;
          }
          if (!Array.isArray(result?.translations) || result.translations.length !== part.length) {
            throw new Error('翻译服务未返回完整译文，请重试');
          }
          response.translations.push(...result.translations);
          if (result.failure) response.failure = result.failure;
          if (result.notice) response.notice = result.notice;
          offset = end;
          if (response.failure && offset < unique.length) {
            response.translations.length = unique.length;
            break;
          }
        }
        if (!inflight.has(batch)) return;
        flushPageMutations();
        if (!inflight.has(batch)) return;
        const delay = response?.retryAfterMs || response?.failure?.retryAfterMs;
        if (Number.isSafeInteger(delay) && delay > 0) retryAt = Math.max(retryAt, Date.now() + delay);
        if (response?.errorCode || response?.error) throw new Error(response.errorCode || response.error);
        if (!Array.isArray(response?.translations) || response.translations.length !== unique.length) {
          throw new Error('翻译服务未返回完整译文，请重试');
        }
        const elapsed = performance.now() - started;
        if (!batch.prefetch && elapsed > 100 && response.translations.some(Boolean)) {
          pageDelay = pageDelay ? pageDelay * .65 + elapsed * .35 : elapsed;
        }
        if (response.failure) failure = ui.errorCode(response.failure.status === 402 ? 'payment' : response.failure.error);
        if (response.notice && !notice) {
          notice = ui.errorCode(response.notice);
          if (mode === 'translated') toast.show(notice, 'warn', true);
        }
        response.translations.forEach((value, index) => {
          if (typeof value === 'string' && value.trim()) remember(batch, index, value);
        });
      }
    } catch (error) {
      flushPageMutations();
      if (!inflight.has(batch)) return;
      failure = ui.errorCode(error?.message);
    }
    applyResults(batch.items, results, failure);
  }

  function mounted(unit) {
    return unit.anchor.isConnected && unit.records.every(record => record.node
      ? record.node.isConnected && recordOf.get(record.node) === record && record.node.data === record.shown
      : attrUnits.get(record.el)?.get(record.attr) === unit && record.el.getAttribute(record.attr) === record.shown);
  }

  function applyResults(batch, results, failure) {
    const painted = [];
    for (const { unit, segments, version, topic } of batch) {
      if (!units.has(unit)) continue;
      if (!mounted(unit)) {
        setUnitState(unit, 0);
        continue;
      }
      if (topic !== topicVersion || unit.version !== version || unit.area !== controlArea(unit) ||
          (proseSources.get(unit)?.before && proseMoved(unit))) {
        setUnitState(unit, 0);
        if (active()) enqueue(unit);
        continue;
      }
      // 以完整段落为单位显示，缺一段不拖累同批的译文和缓存命中项。
      if (segments.some(segment => !results.has(segment.key))) {
        setUnitState(unit, FAILED, failure);
        continue;
      }
      if (!apply(unit, segments, results)) {
        setUnitState(unit, FAILED);
        continue;
      }
      unit.topicVersion = topicVersion;
      refreshing.delete(unit);
      setUnitState(unit, DONE);
      releaseWatch(unit.anchor);
      painted.push(unit);
    }
    if (painted.length) schedulePaint(painted);
    report();
  }

  function fit(original, translated) {
    let core = translated.trim();
    if (target.startsWith('zh') && /\p{Script=Han}\.$/u.test(core)) core = `${core.slice(0, -1)}。`;
    const lead = original.match(/^\s*/)[0];
    const trail = original.match(/\s*$/)[0];
    if (!cjkTarget()) return lead + core + trail;
    return (lead && /^[\x21-\x7e]/.test(core) ? ' ' : '') + core + (trail && /[\x21-\x7e]$/.test(core) ? ' ' : '');
  }

  // flow：按译文语序排列的片段（含所属节点），双语模式据此排出语序正确、链接/代码位置正确的译文
  function apply(unit, segments, results) {
    if (unit.records.length === 1 && segments.length === 1) {
      const record = unit.records[0];
      const value = decodeHTML(results.get(segments[0].key));
      if (!value.trim()) return false;
      record.translated = fit(record.source, value);
      unit.flow = null;
      return true;
    }
    const pieces = new Map(unit.records.map((record) => [record, []]));
    const flow = [];
    for (const segment of segments) {
      const result = results.get(segment.key);
      if (segment.parts.length === 1) {
        const value = decodeHTML(result);
        pieces.get(segment.parts[0].record)?.push(value);
        flow.push({ record: segment.parts[0].record, text: value });
        continue;
      }
      const mapped = mapParts(segment.parts, result);
      if (!mapped) return false;
      const { inPlace, values, order } = mapped;
      segment.parts.forEach((part, index) => pieces.get(part.record)?.push(inPlace[index]));
      let lastId = -1;
      for (const id of order) {
        const part = segment.parts[id];
        const text = values[id];
        const preserve = part.record.keep || (!text.trim() && part.record.node?.parentElement?.closest('a,button,label'));
        flow.push({ record: part.record, text: preserve ? part.piece : text, moved: lastId >= 0 && id !== lastId + 1 });
        lastId = id;
      }
    }
    if (cjkTarget()) for (const item of flow) item.text = item.text.trim();
    unit.flow = flow;
    for (const record of unit.records) {
      if (record.keep) {
        record.translated = record.source;
        continue;
      }
      let value = fit(record.source, pieces.get(record).join(cjkTarget() ? '' : ' '));
      // 链接/按钮文字被并到别处时保留原文，避免可点区域消失
      if (!value.trim() && record.node?.parentElement?.closest('a,button,label')) value = record.source;
      record.translated = value;
    }
    return true;
  }

  const ready = (unit) => unit.records.length > 0 && unit.records.every((record) => record.translated != null);

  function setShown(record, value) {
    if (record.shown === value) return;
    const { node, el, attr } = record;
    // 迟到的译文不能覆盖列表的新数据。清理离屏节点时也只还原自己写过的值。
    if (value !== record.source && !(node || el).isConnected) return;
    if (node) {
      if (node.data !== record.shown) return;
      // 部分站点使用 ::before { content: attr(attr-title) } 叠画标题轮廓。
      // 仅同步与可见原文一致的副本，页面自己改写后的属性不能覆盖。
      const heading = node.parentElement?.closest('h1[attr-title],h2[attr-title],h3[attr-title],h4[attr-title],h5[attr-title],h6[attr-title]');
      if (heading && heading.textContent.trim() === record.shown.trim() &&
          heading.getAttribute('attr-title') === record.shown.trim()) {
        heading.setAttribute('attr-title', value.trim());
      }
      node.data = value;
    } else {
      if (!attributeAllowed(el, attr) || el.getAttribute(attr) !== record.shown) return;
      el.setAttribute(attr, value);
    }
    record.shown = value;
  }

  // 双语只用于正文段落；菜单、按钮、短标签、弹性布局容器原地替换，避免撑乱排版
  function decideDual(unit) {
    if (unit.kind !== 'text' || NO_DUAL.has(unit.anchor.localName)) return false;
    if (unit.anchor.closest(UI_AREA)) return false;
    if (!/^(block|list-item|table-cell|flow-root|table-caption)$/.test(getComputedStyle(unit.anchor).display)) return false;
    // 屏幕阅读器专用的隐藏文字（如 BBC 的 “30 minutes ago”、GitHub 的提示）不放进双语译文
    for (const record of unit.records) record.hidden = invisible(record.node.parentElement) || (record.node.parentElement?.shadowRoot && !record.node.assignedSlot);
    const text = unit.records.filter((record) => !record.hidden && !record.keep).map((record) => record.source).join(' ');
    const words = (text.match(/\p{L}{2,}/gu) || []).length;
    const cjk = (text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) || []).length;
    return words >= 3 || cjk >= 6;
  }

  function invisible(el) {
    if (!el) return true;
    if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return true;
    const rect = el.getBoundingClientRect();
    return rect.width <= 1 || rect.height <= 1;
  }

  const EMPHASIS = new Set(['b', 'strong', 'i', 'em', 'mark', 's']);
  // 送译时每段都去掉了边界空白。保留服务给出的间距，缺失时再核对原文和译文语序。
  function inlineSpace(previous, { record, text, moved }, block) {
    if (!previous) return false;
    if (cjkTarget()) return /[A-Za-z0-9]$/.test(previous.text) && /^[A-Za-z0-9]/.test(text);
    if (previous.record === record || /[\s\p{Ps}\p{Pi}]$/u.test(previous.text) || /^[\s\p{Pe}\p{Pf}.,!?:;%…]/u.test(text)) return false;
    if (/\s$/.test(previous.record.source) || /^\s/.test(record.source)) return true;
    if (moved && target !== 'th' && /[\p{L}\p{M}\p{N}]$/u.test(previous.text) && /^[\p{L}\p{N}]/u.test(text)) return true;
    // <a>...</a> <em>...</em> 之间的纯空白节点没有单独送译。
    let node = record.node;
    while (node && node !== block && !node.previousSibling) node = node.parentNode;
    const gap = node !== block && node?.previousSibling;
    return gap?.nodeType === 3 && !!gap.data && !gap.data.trim();
  }

  function translationElement(unit) {
    const box = document.createElement('verso-tr');
    box.setAttribute('data-verso-translation', translationId);
    box.setAttribute('data-verso-ignore', '');
    box.setAttribute('translate', 'no');
    box.lang = target;
    box.dir = target === 'ar' ? 'rtl' : 'ltr';
    const heading = /^h[1-6]$/.test(unit.anchor.localName);
    box.style.display = 'block';
    box.style.marginBlockStart = heading ? '0.2em' : '0.4em';
    box.style.lineHeight = heading ? '1.35' : cjkTarget() ? '1.6' : '1.5';
    if (heading) box.style.fontSize = '0.85em';
    box.style.whiteSpace = 'normal';
    box.style.overflowWrap = 'anywhere';
    let link = null;
    let linkCopy = null;
    let previous = null;
    for (const part of unit.flow || unit.records.map((item) => ({ record: item, text: item.translated }))) {
      const { record, text } = part;
      if (!text || record.hidden) continue;
      const parent = record.node.parentElement;
      const anchor = parent?.closest('a[href]');
      const ownLink = anchor && anchor !== unit.anchor && unit.anchor.contains(anchor) &&
        ['http:', 'https:', 'mailto:', 'tel:'].includes(anchor.protocol) ? anchor : null;
      if (inlineSpace(previous, part, unit.anchor)) (ownLink && ownLink === link ? linkCopy : box).append(' ');
      previous = part;
      let host = box;
      if (ownLink) {
        if (ownLink !== link) {
          link = ownLink;
          linkCopy = document.createElement('a');
          linkCopy.href = ownLink.href;
          if (ownLink.target) linkCopy.target = ownLink.target;
          if (ownLink.rel) linkCopy.rel = ownLink.rel;
          if (linkCopy.target === '_blank') linkCopy.relList.add('noopener');
          box.append(linkCopy);
        }
        host = linkCopy;
      } else {
        link = null;
      }
      // 只重建语义标签，避免复制站点的 id、样式、事件处理器。
      let content = text;
      for (let el = parent; el && el !== unit.anchor; el = el.parentElement) {
        if (!EMPHASIS.has(el.localName) && !KEEP.has(el.localName)) continue;
        const wrapper = document.createElement(el.localName);
        wrapper.append(content);
        content = wrapper;
      }
      host.append(content);
    }
    return box;
  }

  function insertionPoint(unit) {
    let node = unit.records.at(-1).node;
    while (node.parentNode && node.parentNode !== unit.anchor && node.parentNode.nodeType === 1) node = node.parentNode;
    return node;
  }

  function placeTranslation(unit) {
    const key = unit.records.map((record) => record.translated).join('\u0001');
    if (unit.tr && unit.trKey === key && unit.tr.isConnected) return false;
    unit.tr?.remove();
    unit.tr = translationElement(unit);
    unit.trKey = key;
    unitOfTranslation.set(unit.tr, unit);
    insertionPoint(unit).after(unit.tr);
    return true;
  }

  function removeTranslation(unit) {
    if (!unit.tr) return;
    unit.tr.remove();
    unit.tr = null;
    unit.trKey = '';
  }

  const unchanged = (unit) => unit.records.every((record) => record.hidden || record.translated.replace(/\s+/g, ' ').trim() === record.source.replace(/\s+/g, ' ').trim());

  // 仅对等待较久的可见正文扫光。用遮罩改变字面亮度，保留原节点、链接、选区和站点配色。
  const feedback = new Map();
  const prose = 'p,blockquote,figcaption,dd,li,h1,h2,h3,h4,h5,h6';
  const nonText = ':not(a,abbr,b,bdi,bdo,br,cite,code,del,em,i,ins,kbd,mark,q,ruby,rt,s,small,span,strong,sub,sup,time,u,wbr)';
  // 只接受可计算的 sRGB 颜色。半透明文字先与底色合成，图片或复杂混色保持原样。
  function rgba(color) {
    const match = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(color);
    return match && [+match[1], +match[2], +match[3], Number(match[4] ?? 1)];
  }

  function luminance([r, g, b]) {
    const linear = x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4;
    return .2126 * linear(r / 255) + .7152 * linear(g / 255) + .0722 * linear(b / 255);
  }

  function feedbackAlpha(el) {
    const colors = new Set();
    for (const node of [el, ...el.querySelectorAll('*')]) {
      const style = getComputedStyle(node);
      if (style.maskImage !== 'none' || style.opacity !== '1' || style.backgroundImage !== 'none' ||
          style.backgroundColor !== 'rgba(0, 0, 0, 0)' || style.mixBlendMode !== 'normal' ||
          style.filter !== 'none') return 1;
      colors.add(style.webkitTextFillColor || style.color);
    }
    let bg;
    for (let node = parentOf(el); node; node = parentOf(node)) {
      const style = getComputedStyle(node);
      if (style.opacity !== '1' || style.filter !== 'none' || style.mixBlendMode !== 'normal') return 1;
      if (bg) continue;
      if (style.backgroundImage !== 'none') return 1;
      const color = rgba(style.backgroundColor);
      if (!color || (color[3] !== 0 && color[3] !== 1)) return 1;
      if (color[3]) bg = color;
    }
    if (!bg) {
      // 透明子框架可能透出父页面，不能假设白底。
      if (window !== top || getComputedStyle(document.documentElement).colorScheme !== 'normal') return 1;
      bg = [255, 255, 255];
    }
    const paper = luminance(bg);
    let alpha = .82;
    for (const color of colors) {
      const fg = rgba(color);
      if (!fg) return 1;
      // 包括行内链接，整段取能维持 4.5:1 对比度的最保守档位。
      alpha = [.82, .86, .90, .94].find(a => {
        if (a < alpha) return false;
        const ink = luminance(bg.slice(0, 3).map((v, i) => Math.round(v + (fg[i] - v) * fg[3] * a)));
        return (Math.max(ink, paper) + .05) / (Math.min(ink, paper) + .05) >= 4.5;
      });
      if (!alpha) return 1;
    }
    return alpha;
  }

  function sweepMask(alpha) {
    // 画布宽 250%，44% 到 56% 的余弦光带占正文宽度的 30%。
    const stops = Array.from({ length: 9 }, (_, i) => {
      const weight = (1 - Math.cos(Math.PI * i / 4)) / 2;
      const opacity = alpha + (1 - alpha) * weight;
      return `rgb(0 0 0 / ${opacity.toFixed(3)}) ${44 + i * 1.5}%`;
    });
    return `linear-gradient(90deg, ${stops.join(', ')})`;
  }

  function startFeedback(unit) {
    const el = unit.anchor;
    if (unit.kind !== 'text' || ready(unit) || feedback.has(unit) || reducedMotion?.matches ||
        !el.animate || !('maskPosition' in el.style) || !el.matches(prose + ',div')) return;
    const entry = {};
    feedback.set(unit, entry);
    entry.timer = setTimeout(() => {
      if (!el.isConnected || document.hidden || unit.state !== INFLIGHT ||
          el.closest(UI_AREA) || el.querySelector(nonText + ',' + UI_AREA) || el.getAnimations().length) return;
      // 通用容器也可能只是侧栏标签或操作入口。
      if (el.localName === 'div' && el.textContent.trim().length < 24) return;
      entry.alpha = feedbackAlpha(el);
      if (entry.alpha === 1) return;
      const maskImage = sweepMask(entry.alpha);
      try { entry.motion = el.animate(['100%', '0%'].map(maskPosition => ({
        maskImage, maskSize: '250% 100%', maskPosition
      })), { id: 'verso-wait', duration: 2000, iterations: 2, fill: 'forwards', easing: 'linear' }); } catch { feedback.delete(unit); }
    }, 180);
  }

  function stopFeedback(unit, reveal = false) {
    const entry = feedback.get(unit);
    if (!entry) return;
    feedback.delete(unit);
    clearTimeout(entry.timer);
    if (!entry.motion) return;
    try { entry.motion.cancel(); } catch { return; }
    if (reveal && !reducedMotion?.matches && unit.anchor.isConnected && (unit.tr || !unchanged(unit))) {
      try { (unit.tr || unit.anchor).animate({ opacity: [entry.alpha, 1] },
        { id: 'verso-reveal', duration: 160, easing: 'cubic-bezier(.22,1,.36,1)' }); } catch { /* The translated text is already visible. */ }
    }
  }

  function clearFeedback() {
    for (const unit of feedback.keys()) stopFeedback(unit);
  }
  reducedMotion?.addEventListener?.('change', clearFeedback);

  function paint(unit) {
    const show = active() && ready(unit);
    if (show && !marked && !unchanged(unit)) markPage(true);
    const dual = show && display === 'bilingual' && unit.dual && !unchanged(unit);
    for (const record of unit.records) setShown(record, show && !dual ? record.translated : record.source);
    if (dual) return placeTranslation(unit);
    removeTranslation(unit);
    return false;
  }

  // 浏览器通常会自动锚定。只补偿布局更新后阅读段落仍然存在的位移。
  function readingAnchor() {
    if (document.hidden) return null;
    const el = document.elementFromPoint?.(innerWidth / 2, innerHeight / 4)?.closest(prose);
    if (!el || el.closest(UI_AREA)) return null;
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (/fixed|sticky/.test(style.position)) return null;
      if (node !== el && /auto|scroll/.test(style.overflowY) && node.scrollHeight > node.clientHeight) {
        // 独立滚动的阅读区按容器内坐标补偿，不移动外层页面。
        if (node.scrollTop < 1) return null;
        const offset = () => el.getBoundingClientRect().top - node.getBoundingClientRect().top;
        return { el, scroller: node, offset, top: offset() };
      }
    }
    if (window.scrollY < 1) return null;
    const offset = () => el.getBoundingClientRect().top;
    return { el, scroller: window, offset, top: offset() };
  }

  function renderFailure(unit) {
    for (const record of unit.records) {
      try { setShown(record, record.source); } catch { /* The page may have replaced this node. */ }
      record.translated = null;
    }
    try { removeTranslation(unit); } catch { unit.tr = null; }
    if (active() && units.has(unit)) {
      setUnitState(unit, FAILED, 'reload');
      schedulePump();
    }
    return false;
  }
  function paintSafely(unit) {
    try { return paint(unit); } catch { return renderFailure(unit); }
  }

  function paintUnits(list) {
    if (!list.length) return;
    flushPageMutations();
    if (display === 'bilingual' && active()) {
      for (const unit of list) if (unit.dual === undefined && ready(unit) && unit.anchor.isConnected) unit.dual = decideDual(unit);
    }
    const anchor = readingAnchor();
    const placed = list.filter((unit) => units.has(unit) && paintSafely(unit));
    // 固定高度或截断的卡片放不下双语：改为原地替换
    const cramped = placed.filter((unit) => [unit.anchor, unit.anchor.parentElement].some((el) => {
      if (!el) return false;
      const style = getComputedStyle(el);
      return (/hidden|clip/.test(style.overflowY) || style.webkitLineClamp !== 'none') && el.scrollHeight > el.clientHeight + 2;
    }));
    for (const unit of cramped) {
      unit.dual = false;
      paintSafely(unit);
    }
    if (feedback.size) {
      for (const unit of list) if (unit.state === DONE) stopFeedback(unit, active() && ready(unit));
    }
    if (anchor?.el.isConnected) {
      const delta = anchor.offset() - anchor.top;
      if (Math.abs(delta) >= 1) anchor.scroller.scrollBy({ top: delta, behavior: 'instant' });
    }
  }

  // 多个批次同一帧内返回时合并成一次读写，避免反复强制重排
  const paintQueue = new Set();
  let paintFrame = 0;
  let paintAsTimer = false;
  function schedulePaint(list) {
    for (const unit of list) paintQueue.add(unit);
    if (paintFrame) return;
    const flush = () => {
      paintFrame = 0;
      const pendingList = [...paintQueue].filter((unit) => units.has(unit));
      paintQueue.clear();
      try { paintUnits(pendingList); }
      catch { for (const unit of pendingList) renderFailure(unit); }
    };
    paintAsTimer = document.hidden;
    paintFrame = paintAsTimer ? setTimeout(flush, 50) : requestAnimationFrame(flush);
  }

  function paintAll() {
    paintUnits([...units]);
  }

  function scheduleRepaint() {
    if (!repaintQueue.size) return;
    schedulePaint(repaintQueue);
    repaintQueue.clear();
  }

  // 顶部状态栏只在主框架出现。收起不取消翻译，也不在每次滚动后重新弹出。
  const toast = (() => {
    let host, box, face, badge, label, select, current, announce, fix, close, timer, busyTimer;
    let view, queuedCaption;
    let childFailed = 0, childError = '', childBusy = false, childRetryAt = 0, retryTimer;
    const dismissedErrors = new Set();
    function children(status) {
      if (status.operationId && status.operationId !== operationId) return;
      if (status.operationId && status.operationId === operationId) {
        coveredFrames = status.coveredFrames || 0;
        nestedBlocked = status.nestedBlocked || 0;
      }
      const previous = childFailed, wasBusy = childBusy, previousCode = childError, previousRetry = childRetryAt;
      childFailed = status.failed;
      childError = childFailed ? ui.errorCode(status.errorCode || status.error) : '';
      childRetryAt = childError === 'limited' ? status.retryAt || 0 : 0;
      childBusy = status.busy;
      if (stale || !active() || mode === 'translating') return;
      if (childFailed && (previous !== childFailed || previousCode !== childError || previousRetry !== childRetryAt)) {
        show(ui.primaryError([lastErrorCode, childError]), 'error', true);
      }
      else if (previous && !childFailed && view?.page && view.kind === 'error') {
        if (failed) show(lastErrorCode, 'error', true);
        else if (childBusy) show('正在重试…', 'busy', true);
        else show('翻译完成', 'success', true);
      } else if (!childFailed && !failed && !hasBlockedFrames() && view?.page && view.text === '仅处理了可访问的区域') {
        show('翻译完成', 'success', true);
      } else if (!childFailed && !failed && hasBlockedFrames() && view?.page && view.kind === 'success') {
        show('仅处理了可访问的区域', 'done', true);
      } else if (wasBusy && !childBusy && !childFailed && !failed && (busyTimer || (view?.page && view.kind === 'busy'))) {
        show('翻译完成', 'success', true);
      }
    }
    let dismissed = false;
    const defaultColor = VersoAppearance.normalize({}).themeColor;
    let themeColor;
    function setThemeColor(value) {
      themeColor = VersoAppearance.normalize({ themeColor: value }).themeColor;
      applyTheme();
    }
    function applyTheme() {
      if (!box || !themeColor) return;
      // 仅在原色与浅色或深色面板对比不足 3:1 时，按线性亮度混入黑或白。
      const y = VersoAppearance.luminance(themeColor);
      box.style.setProperty('--brand-light', y > .30 ? `color-mix(in srgb-linear, ${themeColor} ${29 / y}%, black)` : themeColor);
      box.style.setProperty('--brand-dark', y < .18 ? `color-mix(in srgb-linear, ${themeColor} ${82 / (1 - y)}%, white)` : themeColor);
    }
    let languageLoaded = false;
    function setLanguage(value) {
      languageLoaded = true;
      ui.setLocale(value);
      if (select) {
        for (const option of select.options) option.firstChild.data = ui.languageLabel(option.value);
        current.textContent = select.title = ui.languageLabel(select.value);
      }
      youtubeSwitch?.render();
      playerBar?.render();
      if (view) copy();
    }
    if (window === top) {
      send({ type: 'VERSO_GET_PREFERENCES' }).then(stored => {
        if (!stored || stored.error) throw new Error();
        if (!themeColor) setThemeColor(stored.themeColor); // 后到的初始读取不能覆盖新的设置
        if (!languageLoaded) setLanguage(stored.uiLanguage);
      }).catch(() => { if (!languageLoaded) setLanguage('auto'); });
    }
    const customPicker = globalThis.CSS?.supports?.('(appearance: base-select) and selector(select::picker(select))');
    const pickerOpen = () => customPicker && select?.matches(':open');
    const css = `
      :host { all: initial; position: fixed; z-index: 2147483647; top: max(12px, env(safe-area-inset-top));
        left: 50%; transform: translateX(-50%); width: max-content; max-width: calc(100vw - 16px); pointer-events: none; }
      .bar {
        --brand-light: ${defaultColor}; --brand-dark: ${defaultColor}; --brand: var(--brand-light);
        --ink: #1d1d1f; --muted: #68686d; --panel: #fff; --hover: #f3f3f4; --danger: #b02528;
        --out: cubic-bezier(.22,1,.36,1);
        --menu-shadow: 0 8px 24px #10131817, 0 2px 5px #1013180a;
        --shadow: drop-shadow(0 1px 2px #10131821) drop-shadow(0 3px 9px #10131812);
        font: 500 13px/1.45 -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif;
        position: relative; color: var(--ink); color-scheme: light dark; direction: ltr;
        filter: var(--shadow);
        visibility: hidden; opacity: 0; transform: translateY(-4px);
        transition: opacity 140ms ease, transform 140ms ease, visibility 0s 140ms;
      }
      .bar.on { visibility: visible; opacity: 1; transform: none; transition: opacity 160ms ease, transform 200ms var(--out); }
      @starting-style { .bar.on { opacity: 0; transform: translateY(-4px); } }
      /* Clip only the background so the label and the check keep their proportions. */
      .bar::before { content: ""; position: absolute; inset: 0; background: var(--panel);
        clip-path: inset(0 0 round 17px); }
      .on.compact::before { transition: clip-path 200ms var(--out); }
      .compact::before { clip-path: inset(0 calc(50% - 17px) round 17px); }
      .face { display: flex; position: relative; align-items: center; min-height: 34px; box-sizing: border-box;
        gap: 6px; padding: 4px 5px 4px 12px; transition: opacity 120ms ease; }
      .on:not(.compact) .face { pointer-events: auto; }
      .compact .face { opacity: 0; }
      .check { position: absolute; inset: 0; margin: auto; color: var(--brand); opacity: 0;
        transform: scale(.9); }
      .check path { stroke-width: 2.6; }
      .compact .check { opacity: 1; transform: none; transition: opacity 120ms ease 100ms, transform 160ms var(--out) 100ms; }
      .announce { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
      .badge, button { display: grid; place-items: center; flex: none; color: var(--brand); }
      .badge path, .to path { stroke-width: 2; }
      .on.busy .badge { animation: spin .9s linear infinite; }
      .warn .badge, .error .badge { color: var(--danger); }
      .warn, .error { max-width: min(420px, 100vw - 16px); }
      :is(.warn, .error)::before { clip-path: inset(0 0 round 14px); }
      :is(.warn, .error) .face { padding: 6px 6px 6px 12px; gap: 8px; }
      :is(.warn, .error) .status { padding-block: 2px; font-weight: 400; }
      .status { min-width: 0; overflow-wrap: anywhere; text-wrap: pretty; font-variant-numeric: tabular-nums; }
      :is(.busy, .success) .status { flex: none; min-width: 5em; text-align: center; }
      :is(.busy, .success):lang(en) .status { min-width: 6.5em; }
      .to { display: flex; align-items: center; position: relative; gap: 3px; min-width: 0; height: 26px;
        padding: 0 4px; color: var(--muted); border-radius: 7px; font-weight: 400; }
      .to[hidden], button[hidden] { display: none; }
      .to > svg { flex: none; }
      .to span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; font: inherit; }
      @supports (appearance: base-select) and selector(select::picker(select)) {
        select, select::picker(select) { appearance: base-select; }
        select { anchor-name: --verso-target; opacity: 1; color: transparent; background: transparent; border: 0; outline: none; padding: 0; min-width: 0; }
        select::picker-icon, option::checkmark { display: none; }
        .to:has(select:open) { background: var(--hover); }
        select::picker(select) {
          position: fixed; position-anchor: --verso-target; position-area: bottom span-right; justify-self: start;
          position-try-fallbacks: flip-inline;
          box-sizing: border-box; width: min(192px, 100vw - 16px); min-width: 0; max-height: min(352px, 100dvh - 80px);
          overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; margin: 9px 0 5px; padding: 5px;
          border: 1px solid color-mix(in srgb, var(--ink) 11%, var(--panel)); border-radius: 14px; background: var(--panel);
          color: var(--ink); font: inherit; font-size: 14px; line-height: 1.4;
          box-shadow: var(--menu-shadow);
        }
        @media (prefers-reduced-motion: no-preference) {
          select:open::picker(select) { animation: menu-in 160ms var(--out); }
          @keyframes menu-in { from { opacity: 0; } }
        }
        option { display: flex; align-items: center; justify-content: space-between; gap: 8px; box-sizing: border-box;
          min-height: 35px; padding: 6px 10px; border-radius: 7px; background: transparent; color: var(--ink);
          font: inherit; font-weight: 400; cursor: pointer; white-space: normal; overflow-wrap: anywhere; }
        option:hover, option:focus-visible { background: var(--hover); }
        option:focus-visible { outline: 2px solid var(--brand); outline-offset: -2px; }
        option:checked { font-weight: 500; }
        option svg { flex: none; color: var(--muted); }
        option:not(:checked) svg { visibility: hidden; }
      }
      button { border: 0; width: 26px; height: 26px; border-radius: 50%; background: transparent;
        color: var(--muted); cursor: pointer; padding: 0; }
      button, .to { transition: background-color 120ms ease, color 120ms ease; }
      .fix { width: auto; padding-inline: 9px; border-radius: 7px; color: var(--ink);
        font: inherit; font-variant-numeric: tabular-nums; white-space: nowrap; background: var(--hover); }
      .fix:disabled { cursor: default; color: var(--muted); }
      @media (hover: hover) and (pointer: fine) {
        button:hover, .to:hover { background: var(--hover); color: var(--ink); }
        .fix:hover { background: color-mix(in srgb, var(--ink) 11%, var(--panel)); }
      }
      .to:has(select:focus-visible), button:focus-visible { outline: 2px solid var(--brand); outline-offset: 1px; }
      @media (max-width: 440px) {
        :is(.warn, .error):has(.fix:not([hidden])) .face {
          display: grid; grid-template-columns: 16px minmax(0, 1fr) 26px; align-items: start; padding-block: 9px;
        }
        :is(.warn, .error) .badge { padding-top: 3px; }
        .fix { grid-area: 2 / 2; justify-self: start; }
      }
      @keyframes spin { to { transform: rotate(360deg); } }
      @media (prefers-color-scheme: dark) {
        .bar { --ink: #f6f6f7; --muted: #babac0; --brand: var(--brand-dark); --hover: #ffffff0d; --panel: #2a2a2d; --danger: #ff9a98;
          --menu-shadow: 0 8px 24px #0004, 0 2px 5px #0002;
          --shadow: drop-shadow(0 1px 2px #0004) drop-shadow(0 3px 9px #0003); }
      }
      @media (prefers-reduced-motion: reduce) {
        .bar, .bar.on, .bar .check { transform: none; transition: none; }
        .on.compact::before, .face, button, .to, .compact .check { transition: none; }
        .on.busy .badge { animation: none; }
      }`;

    function build() {
      if (host?.isConnected) return;
      host = document.createElement('verso-toast');
      host.setAttribute('data-verso-ignore', '');
      host.setAttribute('data-verso-bound', '');
      const root = host.attachShadow({ mode: 'closed' });
      const make = (tag, className, parent, text) => {
        const el = document.createElement(tag);
        el.className = className;
        if (text) el.textContent = text;
        parent.append(el);
        return el;
      };
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      root.adoptedStyleSheets = [sheet];
      box = make('div', 'bar', root);
      applyTheme();
      announce = make('span', 'announce', box);
      announce.setAttribute('role', 'status');
      announce.setAttribute('aria-atomic', 'true');
      face = make('div', 'face', box);
      badge = make('span', 'badge', face);
      label = make('span', 'status', face);
      label.setAttribute('aria-hidden', 'true');
      const check = VersoIcon('tick', 21);
      check.classList.add('check');
      box.append(check);
      const to = make('div', 'to', face);
      current = make('span', '', to);
      current.setAttribute('aria-hidden', 'true');
      to.append(VersoIcon('down', 12));
      select = make('select', '', to);
      ui.fillSelect(select);
      if (customPicker) {
        for (const option of select.options) option.append(VersoIcon('tick', 16));
      }
      select.addEventListener('change', async () => {
        const code = select.value;
        // Chromium restores focus after dispatching change from the native picker.
        // Release it after the menu closes so a completed toast can still recede.
        const picker = select;
        requestAnimationFrame(() => {
          if (picker === select && !pickerOpen() && !picker.matches(':focus-visible')) picker.blur();
        });
        if (code === target) return;
        current.textContent = select.title = ui.languageLabel(code);
        const result = await send({ type: 'VERSO_CHANGE_TARGET', target: code }).catch(() => null);
        if (!result?.ok && select === picker && select.value === code) {
          select.value = target;
          current.textContent = select.title = ui.languageLabel(target);
          show(result?.saved ? '偏好已保存，当前页未能应用，请重试。' : '切换语言失败，请重试', 'language', true);
        }
      });
      fix = make('button', 'fix', face);
      fix.type = 'button';
      fix.addEventListener('click', recover);
      close = make('button', '', face);
      close.type = 'button';
      close.append(VersoIcon('close', 14));
      close.addEventListener('click', dismiss);
      box.addEventListener('keydown', (event) => {
        event.stopPropagation();
        if (event.key === 'Escape' && !pickerOpen() && event.target.localName !== 'option') dismiss();
      });
      box.addEventListener('focusin', () => clearTimeout(timer));
      // Wait until :focus-within has settled, including focus moves inside the picker.
      box.addEventListener('focusout', () => requestAnimationFrame(scheduleHide));
      face.addEventListener('pointerenter', () => clearTimeout(timer));
      face.addEventListener('pointerleave', scheduleHide);
      document.addEventListener('visibilitychange', scheduleHide);
      window.addEventListener('focus', scheduleHide);
      flushPageMutations();
      ownedHosts.add(host);
      document.documentElement.append(host);
    }

    function paused() {
      return document.hidden || box.matches(':focus-within') || face.matches(':hover') || pickerOpen();
    }

    function scheduleHide() {
      clearTimeout(timer);
      if (!view || !['success', 'done', 'caption'].includes(view.kind)) return;
      if (paused()) {
        // 非活动窗口里的控件失焦可能不触发 focusout。只复查一次，避免提示永久停留。
        if (!document.hidden && !document.hasFocus() && box.matches(':focus-within')) {
          timer = setTimeout(() => { if (!paused()) scheduleHide(); }, 150);
        }
        return;
      }
      if (view.kind === 'success') {
        face.inert = true;
        box.classList.add('compact');
      }
      const delay = view.kind === 'success' ? 850 : Math.min(4000, 1800 + label.textContent.length * 35);
      timer = setTimeout(() => {
        if (!paused()) hide();
      }, delay);
    }

    function copy() {
      clearTimeout(retryTimer);
      const { kind, page, text, count } = view;
      box.lang = ui.locale();
      close.title = ui.t(kind === 'busy' ? '收起提示（翻译会继续）' : '收起翻译状态栏');
      close.setAttribute('aria-label', close.title);
      select.setAttribute('aria-label', ui.t('翻译为'));
      let description = kind === 'caption' ? ui.captionLabel(text) : ui.t(text);
      let countdown;
      if (kind === 'error' || kind === 'warn') {
        const problem = ui.problem(text, page ? Math.max(retryAt, childRetryAt) : 0);
        if (page && kind === 'error' && problem.nextTick) {
          countdown = problem.countdown;
          retryTimer = setTimeout(copy, problem.nextTick);
        }
        const reason = problem.message;
        description = kind === 'warn' ? reason : page
          ? ui.failureText(count, reason)
          : ui.t('字幕翻译失败。{reason}', { reason });
        // 字幕已按退避时间自动重试。提供服务设置入口，避免清空整段字幕缓存。
        view.action = view.errorCode === 'noRetry' && page ? 'restart'
          : !problem.action || problem.action === 'reload' ? problem.action
          : page && kind === 'error' && problem.action !== 'services' && problem.action !== 'access' ? 'retry' : 'services';
      }
      fix.hidden = !view.action;
      fix.disabled = !!countdown || !!view.pending;
      if (view.action) fix.textContent = countdown || ui.t({ retry: '重试', restart: '重新翻译', services: '检查翻译服务', reload: '刷新页面' }[view.action]);
      if (announce.textContent !== description) announce.textContent = description;
      label.title = description;
      label.textContent = kind === 'success' ? ui.t('已翻译') : description;
      if (kind === 'busy') update();
    }

    async function recover() {
      if (view?.action === 'retry' || view?.action === 'restart') {
        if (stale || fix.disabled) return;
        if (childFailed || operationId || view.action === 'restart') {
          const clicked = view;
          const type = desiredTarget || clicked.action === 'restart' ? 'VERSO_RESTART_PAGE' : 'VERSO_RETRY_FRAMES';
          fix.disabled = clicked.pending = true;
          const result = await send({ type, target: desiredTarget || target }).catch(() => null);
          if (view !== clicked) return;
          clicked.pending = false;
          if (!result?.ok) {
            clicked.errorCode = clicked.text = ui.errorCode(result?.error || '请刷新页面');
            clicked.count = 0;
          }
          copy();
        } else if (mode === 'error') {
          beginOperation();
          retry();
        }
      } else if (view?.action === 'reload') {
        location.reload();
      } else if (view?.action === 'services') {
        const clicked = view;
        const result = await send({ type: 'VERSO_OPEN_SETTINGS' }).catch(() => null);
        if (clicked === view && !result?.ok) {
          announce.textContent = label.textContent = ui.t('无法打开设置，请从 Verso 弹窗进入翻译服务。');
        }
      }
    }

    function beginOperation(retryOnly = false) {
      dismissed = false;
      dismissedErrors.clear();
      if (!retryOnly) {
        childFailed = 0;
        childError = '';
        childRetryAt = 0;
        childBusy = false;
      }
    }

    function show(text, kind, page = false) {
      if (!page && view?.page && view.kind === 'error') return;
      if (window !== top && kind !== 'caption') return;
      if (page && (kind === 'success' || kind === 'done')) {
        if (childFailed) { text = childError; kind = 'error'; }
        else if (childBusy) { text = '翻译中'; kind = 'busy'; }
        else if (kind === 'success' && hasBlockedFrames()) { text = '仅处理了可访问的区域'; kind = 'done'; }
      }
      if (kind === 'busy') {
        queuedCaption = null;
      } else if (page && dismissed) return;
      // 已关闭的同类错误只更新工具栏。新的服务故障和用户主动重试仍需提示。
      if (page && dismissedErrors.size && (kind === 'success' || kind === 'done' ||
          (kind === 'error' && dismissedErrors.has(ui.errorCode(text))))) {
        if (view?.page && view.kind === 'error') hide();
        return;
      }
      if (!page && mode === 'translating' && (busyTimer || view?.kind === 'busy')) {
        queuedCaption = kind === 'done' ? null : { text, kind };
        return;
      }
      if (page && queuedCaption && (kind === 'success' || kind === 'done')) {
        ({ text, kind } = queuedCaption);
        page = false;
      }
      queuedCaption = null;
      clearTimeout(busyTimer);
      busyTimer = 0;
      // 快速命中缓存时直接显示结果，避免进度条一闪而过。
      if (kind === 'busy' && !box?.classList.contains('on')) {
        busyTimer = setTimeout(() => {
          busyTimer = 0;
          if (mode === 'translating' || childBusy) present(text, kind, page);
        }, 150);
        return;
      }
      present(text, kind, page);
    }

    function present(text, kind, page) {
      build();
      if (page && kind === 'error' && childFailed) text = ui.primaryError([text, childError]);
      view = { text, kind, page, count: failed + childFailed, errorCode: kind === 'error' ? ui.errorCode(text) : '' };
      const to = select.parentElement;
      if (!pickerOpen()) {
        to.hidden = !page || !['busy', 'success', 'language'].includes(kind);
        if (!to.hidden) {
          current.textContent = ui.languageLabel(target);
          select.title = current.textContent;
          select.value = target;
        }
      }
      box.className = `bar on ${kind === 'language' ? 'error' : kind}`;
      box.inert = face.inert = false;
      const pendingCaption = kind === 'caption' && ['waiting', 'detecting'].includes(text);
      const badgeIcon = kind === 'busy' || pendingCaption ? 'spin'
        : kind === 'success' || kind === 'done' || (kind === 'caption' && text === 'native') ? 'tick' : 'alert';
      badge.replaceChildren(VersoIcon(badgeIcon, 16));
      copy();
      scheduleHide();
    }

    function update() {
      if (view?.page && view.kind === 'error' && mode === 'error' && failed && view.count !== failed + childFailed) {
        view.count = failed + childFailed;
        copy();
        return;
      }
      if (!box?.matches('.on.busy') || mode !== 'translating') return;
      const full = scope === 'full' && total;
      const value = full && completed ? Math.floor(100 * completed / total) + '%'
        : ui.t(view.text === '正在重试…' ? view.text : '翻译中');
      if (label.textContent !== value) label.textContent = value;
      if (full) label.title = ui.t('已翻译 {done} / {total} 段', { done: completed, total });
    }

    function dismiss() {
      if (view?.page && view.kind === 'error') dismissedErrors.add(view.errorCode);
      else if (view?.page && (mode === 'translating' || childBusy)) dismissed = true;
      hide();
    }

    function clearHint() {
      if (view?.kind === 'caption') hide();
      if (queuedCaption?.kind === 'caption') queuedCaption = null;
    }

    function clearCaption(reset = false) {
      clearHint();
      if (reset || queuedCaption?.kind === 'error') queuedCaption = null;
      if (view && !view.page && (view.kind === 'error' || (reset && view.kind === 'warn'))) hide();
    }

    function hide() {
      view = queuedCaption = null;
      clearTimeout(retryTimer);
      clearTimeout(busyTimer);
      busyTimer = 0;
      clearTimeout(timer);
      if (box) {
        box.inert = true;
        box.classList.remove('on');
      }
    }

    function destroy() {
      hide();
      document.removeEventListener('visibilitychange', scheduleHide);
      window.removeEventListener('focus', scheduleHide);
      host?.remove();
      host = box = null;
    }

    return { beginOperation, show, update, hide, destroy, setThemeColor, setLanguage, clearCaption, clearHint, children };
  })();

  // A switch is a user preference. Only a rendered, non-empty translation
  // counts as success. Forward small status codes independently of page progress.
  let captionCode = 'off';
  let playerBar, captionSite, captionFrame, captionRemembered = false, siteRevision = 0;
  const captionState = () => ({ enabled: subtitles ? subtitles.isVisible() : videoActive, code: captionCode });
  function captionChanged(code, force = false) {
    playerBar?.render();
    if (!force && captionCode === code) return;
    captionCode = code;
    youtubeSwitch?.render();
    toast.clearHint();
    if (['empty', 'unreadable', 'chineseTrack', 'unsupported', 'unsaved', 'disconnected', 'restricted'].includes(code) ||
        (window !== top && ['failed', 'services', 'payment', 'limited'].includes(code))) toast.show(code, 'caption');
    if (subtitles || playerBar) send({ type: 'VERSO_CAPTION_STATUS', ...captionState() }).catch(() => {});
  }
  function attachPlayers(request) {
    if (!videoTracks || !globalThis.VersoPlayer) return;
    if (playerBar) return playerBar.request();
    captionSite = request.site;
    captionFrame = request.frame;
    captionRemembered = !!request.remembered;
    ui.setLocale(request.uiLanguage);
    if (mode === 'idle' && request.target) target = request.target;
    playerBar = VersoPlayer.bind({
      list: videoTracks.videos,
      alive: () => !!chrome.runtime?.id && globalThis.__verso?.shutdown === shutdown,
      state: video => ({ enabled: videoActive, code: videoTracks.status(video) }),
      async toggle(enabled, current = () => true) {
        if (!enabled) {
          videoAllowed = false;
          setVideo(false);
        }
        const result = await send({ type: 'VERSO_CAPTION_TOGGLE', enabled, site: captionSite }).catch(() => null);
        if (current() && !result?.ok) captionChanged(result?.code || 'disconnected');
      }
    });
    if (request.enabled) {
      videoAllowed = true;
      if (mode !== 'original') setVideo(true);
    }
    captionChanged(captionCode, true);
  }
  function syncSite(change) {
    if (!captionSite || !playerBar) return;
    const allowed = value => {
      const pref = value?.[captionSite];
      return pref && (captionFrame === captionSite || pref.embeds.includes(captionFrame)) ? pref : null;
    };
    const previous = allowed(change.oldValue);
    const next = allowed(change.newValue);
    // Forgetting a site and saving it again can be coalesced. The last edit
    // need not mention a player that was linked before the first edit.
    if (!previous && !next) {
      const sameSite = Object.hasOwn(change.oldValue || {}, captionSite) || Object.hasOwn(change.newValue || {}, captionSite);
      if (!captionRemembered || !sameSite) return;
    }
    if (previous && next && previous.enabled === next.enabled) return;
    applySite(next);
  }

  function applySite(next, revoked = false) {
    siteRevision++;
    captionRemembered = !!next;
    videoAllowed = next?.enabled === true && !playerBar?.wantsOff?.();
    // 原文模式暂停自动开启。用户仍可单独打开字幕，保存该开关的回执不应把它关掉。
    setVideo(videoAllowed && (mode !== 'original' || videoActive));
    // Forgetting a site ends autoplay. A visit already opened manually from
    // the popup can still be used on this page without another permission.
    if (!next && (revoked || !globalThis.__versoCaptionVisit)) {
      playerBar.destroy();
      playerBar = null;
      globalThis.__versoProbe?.reset(true);
    }
  }

  async function recheckSite(resume) {
    if (!playerBar) return;
    if (!resume) {
      // A storage event may already have removed the remembered embed. Check
      // manual visits too, without stopping a different still-authorized tab.
      const current = playerBar;
      const access = await send({ type: 'VERSO_PLAYER_READY', checkAccess: true }).catch(() => null);
      if (current !== playerBar) return;
      if (!access?.ok) return applySite(null, true);
    }
    if (!captionRemembered) return;
    const revision = ++siteRevision;
    const result = await send({ type: 'VERSO_PLAYER_READY', checkOnly: true }).catch(() => null);
    if (!playerBar || revision !== siteRevision) return;
    if (!result?.ok) applySite(null, true);
    else if (resume) applySite(result);
  }

  const subtitles = window === top && youtubePage
    ? VersoYouTubeCaptions({
      send, toast, subtitleTarget, escapeHTML, decodeHTML, reducedMotion, changed: captionChanged,
      mountHost(player, host) {
        flushPageMutations();
        ownedHosts.add(host);
        player.append(host);
      }
    }) : null;

  // Only the top-level YouTube document uses its dedicated transcript pipeline.
  let videoActive = false;
  let videoAllowed = false;
  let videoEngine = 'ai';
  let videoLanguage = '';
  let videoWarned = false;
  let videoGeneration = 0;
  const videoTracks = youtubePage && window === top ? null : VersoVideoTracks({
    changed: code => captionChanged(code),
    cancel: requestId => notify({ type: 'VERSO_CANCEL', kind: 'subtitle', requestId }),
    async translate(texts, previousLines, job) {
      const generation = videoGeneration;
      const result = await send({
        type: 'VERSO_TRANSLATE_TEXTS', kind: 'subtitle', engine: videoEngine, target: videoLanguage,
        requestId: job?.requestId, context: { host: location.hostname, previousLines }, texts: texts.map(escapeHTML)
      });
      if (result?.error) throw ui.captionError(result);
      if (result?.translations?.length !== texts.length) throw new Error('翻译服务连接中断');
      if (result.notice && !job?.cancelled && generation === videoGeneration && !videoWarned && videoActive) {
        videoWarned = true;
        toast.show(result.notice, 'warn');
      }
      const lines = result.translations.map((value) => decodeHTML(value || '').trim());
      if (result.rejected) lines.rejected = result.rejected;
      if (result.failure) {
        lines.failure = ui.captionError(result.failure);
        lines.failed = result.failure.failed;
      }
      return lines;
    },
    warn: (message) => toast.show(message.replace(/^字幕翻译失败：/, ''), 'error'),
    recovered: () => toast.clearCaption()
  });

  function setVideo(active, engine = videoEngine) {
    if (!videoTracks) return;
    const reset = engine !== videoEngine || videoLanguage !== subtitleTarget();
    videoEngine = engine;
    videoLanguage = subtitleTarget();
    if (!active && !videoActive) return;
    if (!active || reset) {
      if (videoActive) notify({ type: 'VERSO_CANCEL', kind: 'subtitle' });
      videoGeneration += 1;
      videoActive = false;
      videoTracks.hide();
      toast.clearCaption(true);
      videoWarned = false;
    }
    videoActive = active;
    if (active) videoTracks.start();
    else if (globalThis.VersoPlayer) captionChanged('off');
  }

  // Cross-origin windows expose their indexed child windows, not their DOM.
  // Read only numeric positions once, so a grandchild can cover only its own
  // parent's blocked candidate. An unidentifiable branch stays unconfirmed.
  function framePosition() {
    const path = [];
    try {
      for (let frame = window; frame !== top; frame = frame.parent) {
        if (path.length >= 32) return;
        const parent = frame.parent;
        const limit = Math.min(parent.length, 1024);
        let index = 0;
        while (index < limit && parent[index] !== frame) index++;
        if (index === limit) return;
        path.unshift(index);
      }
      return path;
    } catch { /* A frame detached while the operation was starting. */ }
  }

  function countBlockedFrames() {
    if (window !== top) {
      framePath = window.parent !== top || window.length ? framePosition() : undefined;
      directCrossOrigin = (window.parent === top || !!framePath) && !window.frameElement && innerWidth > 1 && innerHeight > 1;
    }
    if (!window.length) return 0;
    let count = 0;
    for (const frame of document.querySelectorAll('iframe')) {
      let blocked = false;
      try { blocked = !frame.contentDocument; } catch { blocked = true; }
      if (blocked && frame.offsetWidth > 1 && frame.offsetHeight > 1) count += 1;
    }
    return count;
  }

  function applySettings(options) {
    if (options.display) display = options.display;
    if (options.scope) scope = options.scope;
  }

  function start(options) {
    const firstScan = !watched.has(document.documentElement);
    if (firstScan) addEventListener('scroll', scrolling, { passive: true, capture: true });
    let waitForViewport = firstScan;
    flushPageMutations();
    watch(document.documentElement);
    applySettings(options);
    const targetChanged = options.target !== target;
    if (stale || targetChanged) {
      // A terminology change still needs an explicit translation action.
      // Keep the previous rendering while the worker checks per-item matches.
      // A different service or language always starts with the source text.
      if (!termsOnly || targetChanged) proseSources = new WeakMap();
      termsOnly = termsOnly && !targetChanged && active();
      pageDelay = 0;
      stale = false;
      stopPageRequests();
      refreshing.clear();
      memo.clear();
      memoChars = 0;
      now.clear();
      hot.clear();
      cold.clear();
      for (const unit of units) {
        // 已译段落不再追踪位置。重新观察后等浏览器更新可见范围，避免先翻旧首屏。
        if (released.has(unit.anchor)) waitForViewport = true;
        setUnitState(unit, 0);
        if (termsOnly && unit.topicVersion === topicVersion && ready(unit)) continue;
        unit.flow = null;
        for (const record of unit.records) record.translated = null;
      }
    }
    openingBatch = true;
    target = options.target;
    traditionalPage = /^zh-(tw|hk|mo|hant)/i.test(document.documentElement.lang);
    mode = 'translating';
    lastErrorCode = '';
    retryAt = 0;
    notice = '';
    sameLanguage = false;
    blockedFrames = countBlockedFrames();
    clearTimeout(scanTimer);
    scanTimer = 0;
    pendingRoots.clear();
    earlyRoots.clear();
    recheckPending = false;
    // 已有记录会直接复用。先按阅读位置还原旧译文，再让扫描器按新语言重新划分混排段落。
    const recheckLanguage = !firstScan && targetChanged && cjkTarget();
    if (recheckLanguage) {
      paintAll();
      flushPageMutations();
      for (const unit of units) {
        if (unit.records.some(r => !r.keep && LETTER.test(r.source) && alreadyTarget(r.source))) discardUnit(unit);
      }
    }
    scanAll();
    sortTouched();
    refreshContext();
    touched.clear();
    for (const unit of units) enqueue(unit);
    if (waitForViewport && watchers.size) waitForPositions();
    schedulePump();
    if (!firstScan && !recheckLanguage) paintAll();
    report(true);
    toast.show('翻译中', 'busy', true);
    youtubeSwitch?.resume();
    setVideo(videoAllowed, options.subtitleEngine);
  }

  function selectedParagraph() {
    if (window !== top || stale || mode !== 'translated') return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
    const anchor = node => {
      const el = node.nodeType === 1 ? node : parentOf(node);
      if (!el) return;
      return unitOfTranslation.get(el.closest('verso-tr')) || textUnits.get(blockOf(el));
    };
    const unit = anchor(selection.anchorNode);
    if (unit && unit === anchor(selection.focusNode) && unit.state === DONE &&
        units.has(unit) && mounted(unit) && unit.records.every(permitted)) return unit;
  }

  function retry() {
    mode = 'translating';
    lastErrorCode = '';
    retryAt = 0;
    for (const unit of units) if (unit.state === FAILED) enqueue(unit);
    schedulePump();
    report(true);
    toast.show('正在重试…', 'busy', true);
  }

  function showOriginal() {
    if (!active()) return;
    mode = 'original';
    stopPageRequests();
    paintAll();
    markPage(false);
    youtubeSwitch?.pause();
    setVideo(false);
    report(true);
    toast.show('已显示原文', 'done');
  }

  function showTranslation() {
    if (!target) return;
    if (stale) return start({ target });
    mode = 'translating';
    paintAll();
    youtubeSwitch?.resume();
    setVideo(videoAllowed);
    // 对照原文只恢复已译内容和中断的队列。失败项保留到用户明确重试。
    for (const unit of units) if (unit.state === 0) enqueue(unit);
    // A shorter original can move unread paragraphs into the prefetch zone.
    // Recheck just these candidates after restoring the translation. A slow
    // redraw can otherwise leave a stale position in the very next request.
    if (scope === 'lazy' && (now.size || hot.size)) {
      const anchors = new Set();
      for (const queue of [now, hot]) for (const unit of queue) {
        if (unit.kind === 'title') continue;
        anchors.add(unit.anchor);
        if (unit.proxied) anchors.add(unit.proxied);
        unit.view = unit.near = false;
        place(unit);
      }
      if (anchors.size) {
        waitForPositions();
        for (const anchor of anchors) {
          intersection.unobserve(anchor);
          viewport.unobserve(anchor);
          intersection.observe(anchor);
          viewport.observe(anchor);
        }
      }
    }
    report(true);
    toast.show('已显示译文', 'busy', true);
    schedulePump();
  }

  // 切入编辑状态立即退出翻译。列表移除的节点可能很快挂回，只登记受影响的单元。
  function releaseSubtree(root, detached = false) {
    const stack = [root];
    while (stack.length) {
      const node = stack.pop();
      if (detached && pendingRoots.delete(node)) earlyRoots.delete(node);
      if (node.nodeType === 1) untrackHost(node);
      if (node.nodeType === 3) {
        const record = recordOf.get(node);
        if (record && detached) pruneCandidates.add(record.unit);
        else if (record) {
          setShown(record, record.source);
          detachRecord(record);
        }
        continue;
      }
      const unit = textUnits.get(node);
      if (unit) {
        if (detached) pruneCandidates.add(unit);
        else discardUnit(unit, true);
      }
      for (const attr of attrUnits.get(node)?.values() || []) {
        if (detached) pruneCandidates.add(attr);
        else discardUnit(attr, true);
      }
      if (node.shadowRoot) stack.push(node.shadowRoot);
      for (let child = node.lastChild; child; child = child.previousSibling) stack.push(child);
    }
  }

  const MAX_EARLY_ROOTS = 256;
  function queueRoot(root) {
    if (!pendingRoots.has(root)) pendingRoots.set(root, topicVersion);
    if (pendingRoots.size > MAX_EARLY_ROOTS) recheckPending = true;
    else if (!recheckPending) earlyRoots.add(root);
  }

  function cachedBlock(el) {
    const node = el.firstChild;
    if (node?.nodeType !== 3 || node !== el.lastChild || el.shadowRoot ||
        !/^(p|li|div|blockquote|dd|figcaption)$/.test(el.localName) || el.hasAttribute('role') ||
        textUnits.has(el) || attrUnits.has(el) || recordOf.has(node) || insideIgnored(el)) return false;
    const hit = record => record.source.length <= SEGMENT_CHARS && !record.source.includes('\n') &&
      memo.has(segmentOf(piecesOf(record)).key);
    return hit({ source: node.data, node }) && ATTRS.every(name => !el.hasAttribute(name) ||
      !attributeAllowed(el, name) || hit({ source: el.getAttribute(name) }));
  }

  function scanCandidates(early) {
    // 同一批中的新行可能逐条挂载。仅预检新增和改写的行，缓存有新命中机会才重查旧行。
    const roots = early && !recheckPending ? earlyRoots : pendingRoots;
    if (early && (!active() || stale || !memo.size || document.hidden || contextDirty || touched.size ||
        !roots.size || pendingRoots.size > MAX_EARLY_ROOTS || document.querySelector('h1') !== mainHeading)) return;
    const candidates = [];
    for (const root of outerRoots(roots)) {
      if (!early || (pendingRoots.get(root) === topicVersion && cachedBlock(root))) candidates.push(root);
    }
    if (!early) pendingRoots.clear();
    earlyRoots.clear();
    recheckPending = false;
    for (const root of candidates) {
      if (early) pendingRoots.delete(root);
      scanRoot(root);
    }
  }

  function scheduleScan(immediate = false) {
    if (!pendingRoots.size || (scanTimer && !immediate)) return;
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      scanTimer = 0;
      scanCandidates(false);
      if (touched.size || contextDirty) commitTouched();
    }, immediate ? 0 : 250);
  }

  const ownedHosts = new WeakSet();
  // 自定义元素可以在写入属性时同步修改别处的 DOM，不能整批清空观察记录。
  function ownMutation(change) {
    const node = change.target;
    if (change.type === 'characterData') return recordOf.get(node)?.shown === node.data;
    if (change.type === 'attributes') {
      const record = attrUnits.get(node)?.get(change.attributeName)?.records[0];
      return record && record.shown === node.getAttribute(change.attributeName);
    }
    for (const added of change.addedNodes) {
      if (!ownedHosts.has(added) && !unitOfTranslation.has(added)) return false;
    }
    for (const removed of change.removedNodes) {
      const unit = unitOfTranslation.get(removed);
      if (!ownedHosts.has(removed) && (!unit || unit.tr === removed)) return false;
    }
    return true;
  }

  function handleMutations(mutations) {
    if (mode === 'idle') return;
    let removed = false, headingChanged = false;
    let changedRegions;
    for (const mutation of mutations) {
      if (ownMutation(mutation)) continue;
      if (hosts.has(mutation.target)) discover(mutation.target);
      // 删除或停用标题后它可能不再进入 touched。只检查曾经关联过短按钮的区块。
      {
        const el = mutation.target.nodeType === 3 ? mutation.target.parentElement : mutation.target;
        if (!recheckPending && pendingRoots.has(el)) earlyRoots.add(el);
        const parent = el?.parentElement;
        if (mutation.type === 'childList' && controlRegions.has(el) &&
            mutation.previousSibling?.nodeType !== 1 && !mutation.previousSibling?.previousElementSibling) {
          (changedRegions ??= new Set()).add(el);
        } else if (controlRegions.has(parent) && parent.firstElementChild === el && el.matches(headingSelector)) {
          (changedRegions ??= new Set()).add(parent);
        }
      }
      if (mutation.type === 'characterData') {
        const record = recordOf.get(mutation.target);
        if (record) {
          const data = mutation.target.data;
          if (insideIgnored(parentOf(mutation.target)) ||
              (!record.keep && LETTER.test(data) && alreadyTarget(data))) {
            detachRecord(record);
            continue;
          }
          // 框架重渲染把原文写回，语境未变时直接恢复已有译文。
          if (data === record.source && record.translated != null) {
            record.shown = data;
            touched.add(record.unit);
            continue;
          }
          record.source = record.shown = data;
          invalidate(record.unit);
        } else if (mutation.target.parentNode) {
          queueRoot(mutation.target);
        }
      } else if (mutation.type === 'attributes') {
        const el = mutation.target;
        const name = mutation.attributeName;
        if (name === 'open') {
          if (el.open && active() && !stale) for (const unit of collapsed.get(el) || []) enqueue(unit);
          continue;
        }
        if (['href', 'rel', 'target'].includes(name)) {
          const owner = textUnits.get(blockOf(el));
          if (owner?.tr && !el.closest('verso-tr')) {
            owner.trKey = null;
            repaintQueue.add(owner);
          }
          continue;
        }
        if (name === 'class' && el.classList.contains('notranslate') === /(?:^|\s)notranslate(?:\s|$)/.test(mutation.oldValue || '')) continue;
        if (name === 'content') {
          if (el.localName === 'meta' && (el.name === 'description' || el.getAttribute('property') === 'og:description')) contextDirty = true;
          continue;
        }
        if (TRANSLATION_FLAGS.includes(name)) {
          if (name === 'translate' && (el === document.documentElement || el === document.body)) continue;
          if (ignored(el, true)) {
            checkDependent(proseRow(el).nextElementSibling);
            releaseSubtree(el);
          }
          else queueRoot(el);
          continue;
        }
        if (name === 'type' || name === 'name') {
          if (el.localName !== 'input') continue;
          const button = attrUnits.get(el)?.get('value');
          if (button && !attributeAllowed(el, 'value')) syncAttribute(el, 'value');
          else if (!button && attributeAllowed(el, 'value')) queueRoot(el);
          continue;
        }
        const unit = attrUnits.get(el)?.get(name);
        if (!unit) {
          if (el.isConnected && el.hasAttribute(name) && attributeAllowed(el, name) &&
              !ignored(el, true) && !insideIgnored(parentOf(el))) syncAttribute(el, name);
          continue;
        }
        const value = el.getAttribute(name);
        const record = unit.records[0];
        if (!value || !attributeAllowed(el, name) || insideIgnored(parentOf(el)) || !LETTER.test(value) || alreadyTarget(value)) {
          discardUnit(unit);
          continue;
        }
        if (value === record.source && record.translated != null) {
          record.shown = value;
          touched.add(unit);
          continue;
        }
        record.source = record.shown = value;
        invalidate(unit);
      } else {
        if (mutation.target === document.head || mutation.target.localName === 'title') contextDirty = true;
        if (mainHeading?.contains(mutation.target)) headingChanged = true;
        // Removing the only paragraph leaves its wrapper in place. The
        // dependent is next to that wrapper, outside the mutation target.
        if (mutation.target.localName === 'div') checkDependent(mutation.target.nextElementSibling);
        for (const node of mutation.addedNodes) {
          if (node.nodeType !== 1 && node.nodeType !== 3) continue;
          queueRoot(node);
        }
        if (mutation.removedNodes.length) {
          if (!mutation.addedNodes.length) {
            const next = mutation.nextSibling;
            checkDependent(next?.nodeType === 1 ? next : next?.nextElementSibling);
          }
          // 纯数字计数器可能长期没有相邻正文，不让旧数字挂在仍存活的块上。
          const early = leadingNumbers.get(blockOf(mutation.target));
          if (early) for (const node of early) if (!node.isConnected) early.delete(node);
        }
        for (const node of mutation.removedNodes) {
          const unit = node.localName === 'verso-tr' && unitOfTranslation.get(node);
          if (unit && unit.tr === node) repaintQueue.add(unit);
          else if (node.isConnected && insideIgnored(parentOf(node))) releaseSubtree(node);
          else if (!node.isConnected) {
            removed = true;
            releaseSubtree(node, true);
          }
        }
      }
    }
    if (changedRegions) for (const region of changedRegions) {
      if (!region.isConnected) continue;
      const heading = region.firstElementChild;
      if (heading?.matches(headingSelector) && !touched.has(textUnits.get(heading))) scanRoot(heading);
    }
    // 列表可能保留正文节点却整体替换标题。先读新标题，不等待下一轮延迟扫描。
    if (headingChanged || (removed && mainHeading && !mainHeading.isConnected)) {
      const heading = document.querySelector('h1');
      if (heading) scanRoot(heading);
      contextDirty = true;
    }
    scanCandidates(true);
    if (changedRegions || touched.size || contextDirty) commitTouched(changedRegions);
    if (repaintQueue.size) scheduleRepaint();
    scheduleScan();
    if (removed && pruneCandidates.size) {
      // 小批搬移保留复用窗口，大批卸载不让旧列表积压数秒。
      if (pruneCandidates.size >= 256) {
        clearTimeout(pruneTimer);
        pruneTimer = setTimeout(prune, 0);
      } else if (!pruneTimer) pruneTimer = setTimeout(prune, 1000);
    }
  }

  function flushPageMutations() {
    const records = observer.takeRecords();
    if (records.length) handleMutations(records);
  }

  // 即使只预检新增行，也要排除已在完整待扫列表中的父树覆盖的子节点。
  function* outerRoots(candidates) {
    for (const root of candidates.keys()) {
      if (!root.isConnected) continue;
      let parent = parentOf(root);
      while (parent && !pendingRoots.has(parent)) parent = parentOf(parent);
      if (!parent) yield root;
    }
  }

  function dropDisconnected(unit) {
    if (!unit.records.some(record => record.node && !record.node.isConnected)) return false;
    unit.records = unit.records.filter(record => {
      if (record.node.isConnected) return true;
      setShown(record, record.source);
      recordOf.delete(record.node);
      return false;
    });
    return true;
  }

  function discardUnit(unit, restore = false) {
    units.delete(unit);
    refreshing.delete(unit);
    clearViewWait(unit);
    setUnitState(unit, 0);
    pruneCandidates.delete(unit);
    if (restore || !unit.anchor.isConnected) {
      for (const record of unit.records) setShown(record, record.source);
    }
    for (const record of unit.records) if (record.node) recordOf.delete(record.node);
    now.delete(unit);
    hot.delete(unit);
    cold.delete(unit);
    touched.delete(unit);
    repaintQueue.delete(unit);
    paintQueue.delete(unit);
    removeTranslation(unit);
    if (unit.kind === 'attr') attrUnits.get(unit.anchor)?.delete(unit.records[0].attr);
    else textUnits.delete(unit.anchor);
    if (unit.anchor === mainHeading || unit.kind === 'title') contextDirty = true;
    unwatch(unit.anchor, unit);
    if (unit.proxied) unwatch(unit.proxied, unit);
  }

  function prune() {
    pruneTimer = 0;
    for (const unit of pruneCandidates) {
      const changed = unit.anchor.isConnected && dropDisconnected(unit);
      if (!unit.anchor.isConnected || !unit.records.length) discardUnit(unit);
      else if (changed) invalidate(unit);
    }
    pruneCandidates.clear();
    if (touched.size || contextDirty) commitTouched();
    for (const batch of inflight) {
      if (batch.items.some(({ unit }) => units.has(unit))) continue;
      cancelBatch(batch);
      schedulePump();
    }
    report();
  }

  const OPTIONS = { childList: true, subtree: true, characterData: true, attributes: true, attributeOldValue: true, attributeFilter: ['href', 'rel', 'target', ...ATTRS, ...TRANSLATION_FLAGS, 'type', 'name', 'content', 'open'] };
  const observer = new MutationObserver(records => {
    try { handleMutations(records); } catch { pageFailure(); }
  });
  const watched = new WeakSet();

  // attachShadow 不会通知外层观察器。只复查扫描中登记的宿主，不修改站点原型。
  const hosts = new Set(), probes = new Set(), genericHosts = new Set();
  const MAX_HOSTS = 512, PROBE_BUDGET = 64;
  let shadowTimer = 0;
  const hostView = new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) discover(entry.target);
  });

  function untrackHost(el) {
    if (!hosts.delete(el)) return;
    probes.delete(el);
    genericHosts.delete(el);
    hostView.unobserve(el);
  }

  function discover(el) {
    if (!hosts.has(el)) return;
    if (!el.isConnected || insideIgnored(el)) return untrackHost(el);
    if (!el.shadowRoot) return;
    untrackHost(el);
    queueRoot(el);
    scheduleScan(true);
  }

  function probeHosts() {
    shadowTimer = 0;
    let budget = PROBE_BUDGET;
    for (const el of probes) {
      probes.delete(el);
      discover(el);
      if (el.firstChild && genericHosts.has(el)) untrackHost(el);
      if (!--budget) break;
    }
    if (probes.size) shadowTimer = setTimeout(probeHosts, 32);
  }

  function trackHost(el) {
    if (el.shadowRoot) return untrackHost(el);
    if (hosts.has(el) || hosts.size >= MAX_HOSTS) return;
    if (!el.localName.includes('-')) {
      if (genericHosts.size >= MAX_HOSTS / 2 || el.childElementCount || !/^(div|span|section|article)$/.test(el.localName)) return;
      genericHosts.add(el);
    }
    hosts.add(el);
    if (!genericHosts.has(el) || !el.firstChild) hostView.observe(el);
    probes.add(el);
    if (!shadowTimer) shadowTimer = setTimeout(probeHosts, 1200);
  }

  function watch(root) {
    if (watched.has(root)) return;
    watched.add(root);
    observer.observe(root, OPTIONS);
  }

  function shutdown(restore = true) {
    stopPageRequests();
    removeEventListener('scroll', scrolling, true);
    removeEventListener('pagehide', pageHidden);
    removeEventListener('pageshow', pageShown);
    reducedMotion?.removeEventListener?.('change', clearFeedback);
    if (restore) {
      try {
        mode = 'original';
        paintAll();
        markPage(false);
      } catch {}
    }
    clearTimeout(warmupTimer);
    clearTimeout(reportTimer);
    clearTimeout(scanTimer);
    clearTimeout(pruneTimer);
    clearTimeout(pumpTimer);
    clearTimeout(shadowTimer);
    hostView.disconnect();
    hosts.clear();
    genericHosts.clear();
    probes.clear();
    if (paintAsTimer) clearTimeout(paintFrame);
    else if (paintFrame) cancelAnimationFrame(paintFrame);
    observer.disconnect();
    intersection.disconnect();
    viewport.disconnect();
    for (const resource of [playerBar, toast, subtitles, videoTracks, youtubeSwitch]) {
      try { resource?.destroy(); } catch { /* Keep releasing the remaining observers. */ }
    }
    playerBar = null;
    globalThis.__versoProbe?.reset();
    mode = 'idle';
    desiredTarget = '';
    try { chrome.runtime.onMessage.removeListener(onMessage); } catch {}
    if (globalThis.__verso?.shutdown === shutdown) delete globalThis.__verso;
  }

  function settingsChanged(changes) {
    const before = display, oldScope = scope;
    applySettings(changes);
    if (before === display && oldScope === scope) return;
    if (before !== display) paintAll();
    // 屏外段落已在 cold 中等待。排版只需重绘，切换范围也不应重试失败项。
    if (oldScope !== scope && active() && !stale) {
      if (scope === 'lazy') cancelDistantBatches();
      schedulePump();
    }
    if (mode !== 'idle') report();
  }
  function markStale(onlyTerms = false) {
    if (mode === 'idle') return;
    // Never downgrade an earlier connection change after a glossary edit.
    termsOnly = onlyTerms && (!stale || termsOnly);
    if (stale) return;
    stale = true;
    stopPageRequests();
    toast.hide();
    report(true);
  }

  function onStorage(changes, area, reconcile = false) {
    if (area !== 'local') return;
    if (changes.themeColor && window === top) toast.setThemeColor(changes.themeColor.newValue);
    if (changes.uiLanguage && window === top) toast.setLanguage(changes.uiLanguage.newValue);
    if (changes.uiLanguage && window !== top) {
      ui.setLocale(changes.uiLanguage.newValue);
      playerBar?.render();
    }
    if (changes.captionSites) syncSite(changes.captionSites);
    if (changes.captionAccess) recheckSite(false);
    const { revisions } = changes;
    // Only an answer to our current request can recover from lost session storage.
    // A late broadcast must never move a player back to an older connection.
    const connectionChanged = revisions ? reconcile || revisions.connection > captionRevisions.connection
      : changes.connectionChanged === true;
    const glossaryChanged = revisions ? revisions.glossary > captionRevisions.glossary : 'glossary' in changes;
    const aiChanged = connectionChanged || glossaryChanged;
    const preset = changes.useRecommendedGlossary;
    const presetChanged = revisions ? revisions.preset > captionRevisions.preset
      : preset && (preset.oldValue === false) !== (preset.newValue === false);
    if (revisions && (aiChanged || presetChanged)) captionRevisions = revisions;
    const pageAIChanged = revisions ? ui.pageRevision(revisions, target) > pageRevision
      : aiChanged || (presetChanged && target === 'zh-CN');
    // 保留现有视图，停止旧队列。只有下次主动翻译，才把网页发给新服务。
    if (pageAIChanged) markStale(revisions ? revisions.connection <= pageRevision : !connectionChanged);
    if (mode === 'idle' && changes.target?.newValue) target = changes.target.newValue;
    const subtitleEngine = changes.subtitleEngine && 'ai';
    const subtitleAIChanged = aiChanged || (presetChanged && subtitleTarget() === 'zh-CN');
    if (subtitleEngine || subtitleAIChanged) subtitles?.setEngine(subtitleEngine, subtitleAIChanged, connectionChanged);
    if (connectionChanged || subtitleAIChanged) {
      videoGeneration++;
      if (videoActive) notify({ type: 'VERSO_CANCEL', kind: 'subtitle' });
      videoTracks?.connectionChanged(connectionChanged);
    }
    if (subtitleEngine || changes.target) setVideo(videoActive, subtitleEngine);
    if (mode === 'idle' && !changes.display && !changes.scope) return;
    const next = {};
    if (changes.display?.newValue) next.display = changes.display.newValue;
    if (changes.scope?.newValue) next.scope = changes.scope.newValue;
    if (next.display || next.scope) settingsChanged(next);
  }


  function onMessage(request, _sender, reply) {
    try {
      return handleMessage(request, reply);
    } catch {
      reply({ ok: false, error: '网页处理失败，请刷新' });
      return false;
    }
  }
  function handleMessage(request, reply) {
    if (needsRefresh && ['VERSO_TRANSLATE', 'VERSO_SET_MODE', 'VERSO_REFRESH_SELECTION'].includes(request?.type)) {
      reply({ ok: false, needsRefresh: true });
      return false;
    }
    if (request?.type === 'VERSO_TRANSLATE' || request?.type === 'VERSO_SET_MODE') {
      if (request.operationId && request.operationId <= operationId) {
        reply({ ok: request.operationId === operationId, operationId });
        return;
      }
      operationId = request.operationId || operationId;
      desiredTarget = '';
      coveredFrames = nestedBlocked = 0;
      if (request.revisions) {
        const next = ui.pageRevision(request.revisions, request.target || target);
        if (next !== pageRevision) markStale(next > pageRevision && request.revisions.connection <= pageRevision);
        if (request.mode === 'translated' || (request.type === 'VERSO_TRANSLATE' && !request.retryOnly)) pageRevision = next;
      }
      toast.beginOperation(request.retryOnly);
    }
    switch (request?.type) {
      case 'VERSO_SET_TARGET':
        // A newer operation (or another document) owns the page now.
        if (request.operationId === operationId && mode !== 'idle' && !needsRefresh) {
          desiredTarget = request.target === target ? '' : request.target;
          report(true);
        }
        reply({ ok: true, desiredTarget });
        break;
      case 'VERSO_PREFERENCES_CHANGED':
        onStorage(request.changes, 'local');
        youtubeSwitch?.onSettings(request.changes, 'local');
        reply({ ok: true });
        break;
      case 'VERSO_PARTIAL':
        partialResults(request);
        reply({ ok: true });
        break;
      case 'VERSO_ATTACH_CAPTIONS':
        if (!playerBar && !videoActive && request.revisions) captionRevisions = request.revisions;
        attachPlayers(request);
        reply({ ok: !!playerBar, ...captionState() });
        break;
      case 'VERSO_SUBTITLES':
        if ('site' in request && (!playerBar || captionSite !== request.site ||
            (request.linked && !request.linked.includes(captionFrame)))) return false;
        if (request.site != null && request.enabled && playerBar?.wantsOff?.()) {
          reply({ ok: false });
          return false;
        }
        siteRevision++;
        if (!videoActive && !youtubeSwitch && request.revisions) captionRevisions = request.revisions;
        if (mode === 'idle' && request.target) target = request.target;
        if (youtubeSwitch) {
          youtubeSwitch.set(request.enabled).then(reply, () => reply({ ok: false, active: false, error: '未能保存字幕' }));
          return true;
        }
        else {
          videoAllowed = request.enabled === true;
          setVideo(videoAllowed, request.subtitleEngine);
          if (!videoAllowed) toast.show('已关闭中文字幕', 'done');
          else if (['waiting', 'detecting', 'native'].includes(captionCode)) toast.show(captionCode, 'caption');
        }
        reply({ ok: true });
        break;
      case 'VERSO_CHILD_STATUS':
        if (window === top) toast.children(request);
        reply({ ok: true });
        break;
      case 'VERSO_TRANSLATE': {
        const retried = !stale && mode === 'error' && request.target === target ? failed : 0;
        if (retried) retry();
        else if (!request.retryOnly) start(request);
        else report(true); // A different frame failed. Leave completed siblings untouched.
        reply({ ok: true, retried, operationId: request.operationId });
        break;
      }
      case 'VERSO_SET_MODE':
        if (request.mode === 'original') showOriginal();
        else showTranslation();
        reply({ ok: true });
        break;
      case 'VERSO_REFRESH_SELECTION': {
        flushPageMutations();
        const unit = request.operationId === operationId && selectedParagraph();
        if (!unit) { reply({ ok: false, error: 'noSelection' }); break; }
        toast.beginOperation(true);
        if (notice === 'review') notice = '';
        mode = 'translating';
        refreshing.add(unit);
        setUnitState(unit, 0);
        enqueue(unit);
        report(true);
        toast.show('正在重试…', 'busy', true);
        reply({ ok: true });
        break;
      }
      case 'VERSO_STATUS':
        reply({ ...state(), selectedParagraph: !!selectedParagraph() });
        break;
      default:
        return false;
    }
    return false;
  }
  chrome.runtime.onMessage.addListener(onMessage);
  function pageHidden(event) {
    if (event.persisted && playerBar && captionRemembered) {
      // A page in the back/forward cache can miss permission and preference changes.
      siteRevision++;
      videoAllowed = false;
      setVideo(false);
    }
    if (playerBar) send({ type: 'VERSO_CAPTION_STATUS', removed: true }).catch(() => {});
    if (!event.persisted) {
      stopPageRequests();
      if (videoActive || subtitles?.isVisible()) notify({ type: 'VERSO_CANCEL', kind: 'subtitle' });
    }
    if (mode !== 'idle' && window !== top) notify({ type: 'VERSO_PROGRESS', state: { ...state(), mode: 'idle' } });
  }
  function pageShown(event) {
    if (!event.persisted) return;
    // Frozen documents can miss broadcasts. Recheck just the public settings
    // before offering a manual refresh of text from an older connection.
    if (!stale && mode !== 'idle') send({ type: 'VERSO_GET_PREFERENCES' }).catch(() => {});
    if (!playerBar) return;
    if (captionRemembered) recheckSite(true);
    else captionChanged(captionCode, true);
  }
  addEventListener('pagehide', pageHidden);
  addEventListener('pageshow', pageShown);

  const youtubeSwitch = subtitles && VersoYouTubeSwitch({
    ui, subtitles, toast, send, reducedMotion, shutdown,
    get mode() { return mode; },
    get target() { return target; },
    set target(value) { target = value; }
  });

  globalThis.__verso = {
    needsRefresh,
    alive(version) {
      try {
        return version === VERSION && Boolean(chrome.runtime?.id);
      } catch {
        return false;
      }
    },
    captionState,
    playersChanged() { playerBar?.request(); videoTracks?.scan(); },
    status: state, shutdown
  };
  return frameHint;
})();
