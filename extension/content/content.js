(() => {
  // 扩展更新或重载后，旧脚本可能还留在页面里：版本不同或已失联就让旧实例退场
  const VERSION = chrome.runtime.getManifest().version;
  const previous = globalThis.__verso;
  if (previous?.alive?.(VERSION)) return;
  const youtubePage = /(^|\.)youtube\.com$/.test(location.hostname);
  // 获取标签信息后可能已跳到 YouTube。让新页面的完整脚本负责初始化。
  if (youtubePage && window === top && !globalThis.VersoYouTubeCaptions) return;
  try { previous?.shutdown?.(); } catch {}

  // 多次注入共享脚本时保留当前页的语言和词典。
  const ui = Verso;
  const reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  ui.addMessages({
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
    '刷新页面': 'Reload page',
    '检查翻译服务': 'Check services',
    '无法打开设置，请从 Verso 弹窗进入翻译服务。': 'Open Services from the Verso popup.',
    '字幕翻译失败。{reason}': 'Caption translation failed. {reason}',
    '已开启中文字幕': 'Chinese captions enabled',
    '已关闭中文字幕': 'Chinese captions disabled',
    'Verso 中文字幕': 'Verso Chinese captions',
    'Verso · 中文字幕已开启': 'Verso · Chinese captions on',
    'Verso · 中文字幕已关闭': 'Verso · Chinese captions off'
  });

  // ---------- 规则 ----------
  const BLOCK = new Set(['body', 'title', 'address', 'article', 'aside', 'blockquote', 'button', 'caption', 'dd', 'details', 'dialog', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'label', 'legend', 'li', 'main', 'menu', 'nav', 'ol', 'p', 'section', 'summary', 'table', 'td', 'th', 'tr', 'ul']);
  const SKIP = new Set(['script', 'style', 'noscript', 'template', 'pre', 'textarea', 'input', 'select', 'option', 'svg', 'math', 'canvas', 'video', 'audio', 'iframe', 'object', 'embed', 'head', 'verso-tr', 'verso-toast', 'verso-subtitles']);
  const KEEP = new Set(['code', 'kbd', 'samp', 'var', 'tt']); // 行内代码：随句发送作上下文，但不改写
  const NO_DUAL = new Set(['title', 'button', 'label', 'legend', 'summary', 'option', 'caption']);
  const UI_AREA = 'nav,[role="navigation"],[role="menu"],[role="menubar"],[role="tablist"],[role="toolbar"],[role="button"],button,select';
  const ATTRS = ['placeholder', 'title', 'alt', 'value'];
  const TRANSLATION_FLAGS = ['contenteditable', 'translate', 'data-verso-ignore'];
  const LETTER = /\p{L}/u;
  const { SEGMENT_CHARS, escapeHTML, splitLong, decodeHTML, mapParts } = VersoSegments;
  const MAX_INFLIGHT = 8; // 每页同时在途的批次；服务端另有全局并发闸门

  // ---------- 状态 ----------
  const QUEUED = 1, INFLIGHT = 2, DONE = 3, FAILED = 4;
  const units = new Set();
  const textUnits = new Map();          // 块元素 -> unit
  const attrUnits = new WeakMap();      // 元素 -> Map(attr -> unit)
  const recordOf = new WeakMap();       // 文本节点 -> record
  const unitOfTranslation = new WeakMap(); // 双语译文元素 -> unit
  const watchers = new Map();           // 元素 -> 依附其可见性的 units
  const memo = new Map();               // 本页已译片段（去重重复文本）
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
  let target = '';
  let display = 'bilingual';
  let scope = 'lazy';
  let context = null;
  let contextDirty = false;
  let topicVersion = 0;
  let mainHeading = null;
  let pageSerial = 0;
  const inflight = new Set();
  let total = 0;
  let completed = 0;
  let failed = 0;
  let message = '';
  let lastError = '';
  let notice = '';
  let blockedFrames = 0;
  let warmup = null;
  let warmupTimer = 0;
  let warmupScroll = null;
  let lateShadowTimer = 0;
  let pumpTimer = 0;
  let scrollUntil = 0;
  let deferredAt = 0;
  let reportTimer = 0;
  let scanTimer = 0;
  let pruneTimer = 0;
  const pruneCandidates = new Set();
  const translatedAnchors = new WeakSet();
  let traditionalPage = false;
  const pendingRoots = new Set();
  const repaintQueue = new Set();
  const subtitleTarget = () => target === 'zh-TW' ? 'zh-TW' : 'zh-CN';
  const cjkTarget = () => /^(zh|ja|ko)/.test(target);
  const active = () => mode === 'translating' || mode === 'translated' || mode === 'error';
  const backgroundBusy = () => !stale && mode === 'translated' && inflight.size > 0;

  // ---------- 与后台通信 ----------
  function send(payload) {
    try {
      return chrome.runtime.sendMessage(payload);
    } catch {
      if (payload.type !== 'VERSO_CANCEL') shutdown(false); // 扩展已重新加载，旧脚本退场
      return Promise.reject(new Error('扩展已更新，请刷新页面'));
    }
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
    send({ type: 'VERSO_CANCEL', kind: 'page', requestId: batch.requestId }).catch(() => {});
    releaseBatch(batch, true);
  }

  function stopPageRequests(resume = false) {
    if (inflight.size) send({ type: 'VERSO_CANCEL', kind: 'page' }).catch(() => {});
    if (resume && inflight.size && active()) schedulePump();
    for (const batch of inflight) releaseBatch(batch, resume);
    clearFeedback();
    clearTimeout(prefetchTimer);
    scrollUntil = deferredAt = prefetchAfter = 0;
  }

  // 进度只随单元状态变化，不为每次工具栏查询遍历整页。
  function setUnitState(unit, next) {
    const old = unit.state;
    if (old === next) return;
    if (!old) total++;
    else if (!next) total--;
    if (old === DONE) completed--;
    if (old === FAILED) {
      failed--;
      // 删除动态内容时可能没有新请求来触发 finish，仍需更新页面和弹窗。
      if (mode === 'error') schedulePump();
    }
    if (next === DONE) completed++;
    if (next === FAILED) failed++;
    unit.state = next;
    if (next === INFLIGHT && unit.view) startFeedback(unit);
    else if (next !== DONE) stopFeedback(unit);
  }

  function state() {
    return {
      hasFrames: window === top && window.length > 0,
      mode: stale ? 'stale' : mode, total, completed, failed, target, display, scope, message, blockedFrames,
      error: !stale && mode === 'error' ? lastError : '', notice: stale ? '' : notice,
      reducedMotion: !!reducedMotion?.matches, backgroundBusy: backgroundBusy(),
      captions: youtubeSwitch ? subtitles.isVisible() : videoActive
    };
  }

  // 起止状态立即通知工具栏；中途进度最多每 200ms 上报一次。
  function report(text, immediate = false) {
    if (text !== undefined) message = text;
    if (immediate) clearTimeout(reportTimer);
    else if (reportTimer) return;
    reportTimer = setTimeout(() => {
      reportTimer = 0;
      send({ type: 'VERSO_PROGRESS', state: state() })?.catch(() => {});
      toast.update();
    }, !immediate && (mode === 'translating' || backgroundBusy()) ? 200 : 0);
  }

  // ---------- 扫描 ----------
  const field = (el) => el.localName === 'input' || el.localName === 'textarea';
  function ignored(el, allowField = false) {
    if (SKIP.has(el.localName) && !(allowField && field(el))) return true;
    if (el.hasAttribute('data-verso-ignore')) return true;
    if (el.matches('.ytp-caption-window-container, .vjs-text-track-display, .plyr__captions, .shaka-text-container')) return true; // 视频字幕由字幕模块单独处理
    // 不少站点为防 Google 翻译破坏页面而给 <html>/<body> 加 translate="no"，这里只尊重局部标记
    if (el !== document.documentElement && el !== document.body && (el.getAttribute('translate') === 'no' || el.classList?.contains('notranslate'))) return true;
    const editable = el.getAttribute('contenteditable');
    return editable !== null && editable !== 'false';
  }

  function parentOf(node) {
    return node.parentElement || node.parentNode?.host || null;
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

  // 已是目标语言的文字不发送，省请求
  function alreadyTarget(text) {
    // 只查第一个非目标语言字母，长段落无需把每个字都分配到数组。
    if (target === 'zh-CN' || target === 'zh-TW') return (target === 'zh-TW') === traditionalPage && !/(?!\p{Script=Han})\p{L}/u.test(text);
    if (target === 'ja') return /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) && !/(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])\p{L}/u.test(text);
    if (target === 'ko') return !/(?![\p{Script=Hangul}\p{Script=Han}])\p{L}/u.test(text);
    return false;
  }

  const touched = new Set();
  const leadingNumbers = new WeakMap(); // 块 -> 第一段文字之前出现的纯数字节点（如 “<span>3</span> hours ago” 里的 3）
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
      if (letters && alreadyTarget(text)) return;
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
        unit.unsorted = true; // 按文档顺序重排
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

  function attributeAllowed(el, name) {
    if (name === 'value') return el.localName === 'input' && /^(button|reset|submit)$/i.test(el.type) && !el.hasAttribute('name');
    if (name === 'alt') return /^(img|area|input)$/.test(el.localName);
    return true;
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

  function walk(start, owner, ownerKeep) {
    const stack = [start, owner, ownerKeep];
    while (stack.length) {
      let keep = stack.pop();
      let block = stack.pop();
      const node = stack.pop();
      if (node.nodeType === 3) {
        addText(node, block, keep);
        continue;
      }
      if (node.nodeType === 1) {
        if (node.localName === 'verso-tr' && !unitOfTranslation.has(node)) {
          node.remove();
          continue;
        }
        if (ignored(node, true)) continue;
        if (BLOCK.has(node.localName)) {
          block = node;
          keep = false;
        } else if (KEEP.has(node.localName)) {
          keep = true;
        }
        const tracked = attrUnits.get(node);
        for (const name of ATTRS) if (node.hasAttribute(name) || tracked?.has(name)) syncAttribute(node, name);
        if (field(node)) continue; // 只处理提示和无 name 的按钮，绝不遍历 textarea 的内容
      }
      const children = node.childNodes;
      for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index], block, keep);
      if (node.shadowRoot) {
        watch(node.shadowRoot);
        const shadow = node.shadowRoot.childNodes;
        for (let index = shadow.length - 1; index >= 0; index -= 1) stack.push(shadow[index], block, keep);
      }
    }
  }

  function scanAll() {
    const title = document.querySelector('head > title');
    if (title?.firstChild?.nodeType === 3) addText(title.firstChild, title, false);
    if (document.body) walk(document.body, document.body, false);
  }

  const clip = (text, size) => (text || '').replace(/\s+/g, ' ').trim().slice(0, size);

  // 只使用扫描时允许翻译的原文。直接读 textContent 会带入编辑器草稿和双语译文。
  function refreshContext() {
    contextDirty = false;
    mainHeading = document.querySelector('h1');
    const heading = textUnits.get(mainHeading);
    const title = document.querySelector('head > title')?.firstChild;
    const originalTitle = title && recordOf.get(title);
    const next = {
      traditional: traditionalPage,
      title: clip(originalTitle && originalTitle.shown === title.data ? originalTitle.source : document.title, 120),
      host: location.hostname.replace(/^www\./, ''),
      heading: clip(heading?.records.filter(r => r.node.isConnected).map(r => r.source).join(''), 120),
      description: clip(document.querySelector('meta[name="description"], meta[property="og:description"]')?.content, 300)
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

  // 新增或变化的内容：排序、重绘、入队
  function commitTouched(changedRegions) {
    // 站点可能只更新小标题而复用整组按钮。仅复核曾经使用过区域语境的控件。
    for (const { anchor } of touched) {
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
      if (unit.state === DONE && (unit.topicVersion !== topicVersion || unit.area !== controlArea(unit))) invalidate(unit);
      unit.invalidated = false;
      repaintQueue.add(unit);
      if (!translatable(unit)) {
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

  // ---------- 调度 ----------
  // A standalone address has no prose to translate. Keep it in mixed
  // paragraphs so that bilingual text preserves the original inline link.
  const address = /^(?:https?:\/\/[^\s<>]+|[\w.+-]+@[\w.-]+\.[a-z]{2,})$/i;
  const translatable = unit => unit.records.some(record =>
    !record.keep && LETTER.test(record.source) && !address.test(record.source.trim()));

  function enqueue(unit) {
    if (stale || unit.state === QUEUED || unit.state === INFLIGHT) return;
    if (unit.state === DONE && ready(unit)) return;
    if (!translatable(unit)) return;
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

  // 快速经过的段落先由观察器更新位置。滚动停下后用最新队列，整页翻译不等待。
  function scrolling({ target }) {
    if (scope !== 'lazy' || stale || !active()) return;
    // 首屏加载时，自动定位目录的滚动只影响目录本身。多个容器同时滚动时仍整页等待。
    if (warmup) warmupScroll = warmupScroll && warmupScroll !== target ? document : target;
    scrollUntil = performance.now() + 80;
    // Scrolling beyond a screen should not immediately spend another screen of tokens.
    prefetchAfter = scrollUntil + (pageDelay > 1200 ? 350 : 160);
    if (inflight.size) schedulePump();
  }

  // 两个观察器：near = 视口上下 800px 内（预取），view = 真正在屏幕上（最优先）
  function visibilityObserver(key, margin) {
    return new IntersectionObserver((entries) => {
      let moved = false, entered = false;
      for (const entry of entries) {
        const box = entry.boundingClientRect;
        if (!entry.isIntersecting && !box.width && !box.height) watchProxy(entry.target);
        for (const unit of watchers.get(entry.target) || []) {
          unit[key] = entry.isIntersecting;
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
        send({ type: 'VERSO_PROMOTE', requestId: batch.requestId }).catch(() => {});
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
  const intersection = visibilityObserver('near', '800px 0px');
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

  // unit -> 若干段落；多文本节点的块用 <a i=N> 标记保留行内结构
  function segmentsOf(unit) {
    dropDisconnected(unit);
    if (!translatable(unit)) return [];
    const segments = [];
    let current = [];
    let length = 0;
    for (const record of unit.records) {
      for (const piece of splitLong(cleanText(record))) {
        if (current.length && length + piece.length > SEGMENT_CHARS) {
          segments.push(current);
          current = [];
          length = 0;
        }
        current.push({ record, piece });
        length += piece.length + 12;
      }
    }
    if (current.length) segments.push(current);
    unit.area = controlArea(unit);
    return segments.map((group) => {
      const html = group.length === 1 ? escapeHTML(group[0].piece) : group.map((part, index) => `<a i=${index}${part.record.keep ? ' class="notranslate"' : ''}>${escapeHTML(part.piece)}</a>`).join('');
      return { parts: group, html, key: unit.area ? unit.area + '\0' + html : html, area: unit.area };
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
      else if (unit.kind === 'text' && /^(p|blockquote|h[234])$/.test(tag)) prose.push(unit);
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
    const batch = { items: [], unique: [], results: new Map() };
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
          const cached = memo.get(key);
          if (cached !== undefined) {
            memo.delete(key); // 命中即移到末尾（LRU）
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
        batch.prefetch = !focus && set !== now;
        items.push({ unit, segments, version: unit.version });
        if (items.length >= 200) return batch; // 限制单次处理的 DOM 工作量
      }
      // 不用低优先级内容填满当前批次，让首屏能独立返回和显示。
      if (items.length) break;
    }
    return batch;
  }

  function pump() {
    pumpTimer = 0;
    clearTimeout(prefetchTimer);
    if (stale || !active() || warmup) return;
    flushPageMutations();
    const time = performance.now();
    const wait = scrollUntil - time;
    const moving = warmupScroll;
    warmupScroll = null;
    let skipRoot;
    // 慢速连续阅读也会一直触发滚动，避免一直等不到停下。
    if (scope === 'lazy' && wait > 0 && (now.size || hot.size || inflight.size) && (!deferredAt || time - deferredAt < 280)) {
      deferredAt ||= time;
      pumpTimer = setTimeout(pump, Math.ceil(wait));
      if (!moving || moving === document || !now.size) return;
      skipRoot = moving;
    } else deferredAt = 0;
    if (scope === 'lazy' && scrollUntil && wait <= 0) {
      scrollUntil = 0;
      for (const batch of inflight) {
        // 只取消整批都已离开预取范围的任务，混有当前可读段落时继续等结果。
        if (batch.items.some(({ unit }) => units.has(unit) && unit.anchor.isConnected && (unit.view || unit.near))) continue;
        cancelBatch(batch);
      }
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
      if (!batch.items.length && focus) continue;
      if (!batch.items.length) break;
      openingBatch = false;
      batch.requestId = ++pageSerial;
      inflight.add(batch);
      // 滚动补译只更新工具栏，不再弹出进度提示。
      if (inflight.size === 1 && backgroundBusy()) report(undefined, true);
      translateBatch(batch).finally(() => {
        if (inflight.delete(batch)) schedulePump();
      });
      if (skipRoot) break; // 只提前发送首批，余下的短段落和滚动落点一起合批
    }
    if (!inflight.size && !now.size && !hot.size && (scope !== 'full' || !cold.size)) finish();
  }

  function finish() {
    const first = mode === 'translating';
    const recovered = mode === 'error' && !failed;
    if (!failed) lastError = '';
    const newError = failed && mode !== 'error';
    if (!total) {
      mode = 'translated';
      report('页面已是目标语言', true);
      if (first || recovered) toast.show('无需翻译', 'done', true);
      return;
    }
    mode = failed ? 'error' : 'translated';
    const pendingScroll = scope !== 'full' && cold.size;
    const text = failed ? `${failed} 段未完成：${lastError || '请重试'}`
      : notice || (blockedFrames ? `已完成，${blockedFrames} 个嵌入框架无法访问` : pendingScroll ? '已翻译可见内容，滚动时自动继续' : '整页翻译完成');
    report(text, true);
    if (first || newError || recovered) {
      toast.show(failed ? lastError : notice || (pendingScroll ? '当前内容已翻译' : '翻译完成'), failed ? 'error' : notice ? 'warn' : 'success', true);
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
    const key = batch.unique[index].key;
    if (batch.results.has(key)) return;
    batch.results.set(key, value);
    memoChars += key.length + value.length;
    if (memo.has(key)) memoChars -= key.length + memo.get(key).length;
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
      const [index, value] = pair;
      if (Number.isInteger(index) && batch.unique[index] && typeof value === 'string' && value.trim()) {
        remember(batch, index, value);
      }
    }
    applyReady(batch);
  }

  async function translateBatch(batch) {
    const { unique, results, requestId } = batch;
    try {
      if (unique.length) {
        if (results.size) applyReady(batch);
        const topic = unique.some(s => s.area) ? { ...context, labels: unique.map(s => s.area) } : context;
        const started = performance.now();
        const response = await send({ type: 'VERSO_TRANSLATE_TEXTS', requestId, target, context: topic,
          texts: unique.map(s => s.html), prefetch: batch.prefetch });
        if (!inflight.has(batch)) return;
        flushPageMutations();
        if (!inflight.has(batch)) return;
        if (response?.error) throw new Error(response.error);
        if (!Array.isArray(response?.translations) || response.translations.length !== unique.length) {
          throw new Error('翻译服务未返回完整译文，请重试');
        }
        const elapsed = performance.now() - started;
        if (!batch.prefetch && elapsed > 100 && response.translations.some(Boolean)) {
          pageDelay = pageDelay ? pageDelay * .65 + elapsed * .35 : elapsed;
        }
        if (response.notice && !notice) {
          notice = response.notice;
          if (mode === 'translated') toast.show(notice, 'warn', true);
        }
        response.translations.forEach((value, index) => {
          if (typeof value === 'string' && value.trim()) remember(batch, index, value);
          else lastError = '翻译服务未返回完整译文，请重试';
        });
      }
    } catch (error) {
      flushPageMutations();
      if (!inflight.has(batch)) return;
      lastError = error.message;
    }
    applyResults(batch.items, results);
  }

  function applyResults(batch, results) {
    const painted = [];
    for (const { unit, segments, version } of batch) {
      if (!units.has(unit)) continue; // 在途期间已被清理
      if (unit.version !== version || unit.area !== controlArea(unit)) {
        setUnitState(unit, 0);
        if (active()) enqueue(unit);
        continue;
      }
      // 以完整段落为单位显示，缺一段不拖累同批的译文和缓存命中项。
      if (segments.some(segment => !results.has(segment.key))) {
        setUnitState(unit, FAILED);
        continue;
      }
      apply(unit, segments, results);
      unit.topicVersion = topicVersion;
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
    // 单文本段落和提示语没有行内结构，不分配分段映射或另存一份语序。
    if (unit.records.length === 1 && segments.length === 1) {
      const record = unit.records[0];
      const value = decodeHTML(results.get(segments[0].key));
      record.translated = value.trim() ? fit(record.source, value) : record.source;
      unit.flow = null;
      return;
    }
    const pieces = new Map(unit.records.map((record) => [record, []]));
    const flow = [];
    for (const segment of segments) {
      const result = results.get(segment.key) ?? memo.get(segment.key) ?? '';
      if (segment.parts.length === 1) {
        const value = decodeHTML(result);
        pieces.get(segment.parts[0].record)?.push(value);
        flow.push({ record: segment.parts[0].record, text: value });
        continue;
      }
      const { inPlace, values, order } = mapParts(segment.parts, result);
      segment.parts.forEach((part, index) => pieces.get(part.record)?.push(inPlace[index] ?? part.piece));
      const sequence = order.length ? order : segment.parts.map((_, index) => index);
      for (const id of sequence) {
        const part = segment.parts[id];
        flow.push({ record: part.record, text: part.record.keep ? part.piece : values[id] ?? part.piece });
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
  }

  // ---------- 呈现：原文 / 仅译文 / 双语对照 ----------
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
    // 只按看得见的文字判断长短；“Fork 43.8k” 这类按钮计数只算 1 个词，原地替换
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
  function translationElement(unit) {
    const box = document.createElement('verso-tr');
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
    let lastChar = '';
    for (const { record, text: piece } of unit.flow || unit.records.map((item) => ({ record: item, text: item.translated }))) {
      if (!piece || record.hidden) continue;
      // 中日韩译文里拉丁字母/数字相邻时补空格，避免 “由edent6 小时前” 这样粘连
      const text = cjkTarget() && /[A-Za-z0-9]/.test(lastChar) && /^[A-Za-z0-9]/.test(piece) ? ` ${piece}` : piece;
      lastChar = piece.slice(-1);
      const parent = record.node.parentElement;
      const anchor = parent?.closest('a[href]');
      const ownLink = anchor && anchor !== unit.anchor && unit.anchor.contains(anchor) ? anchor : null;
      let host = box;
      if (ownLink) {
        if (ownLink !== link) {
          link = ownLink;
          linkCopy = document.createElement('a');
          linkCopy.href = ownLink.href;
          if (ownLink.target) linkCopy.target = ownLink.target;
          if (ownLink.rel) linkCopy.rel = ownLink.rel;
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

  // 译文与原文相同（专有名词、本就是目标语言）时不重复显示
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
    if (unit.kind !== 'text' || feedback.has(unit) || reducedMotion?.matches ||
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
      entry.motion = el.animate(['100%', '0%'].map(maskPosition => ({
        maskImage, maskSize: '250% 100%', maskPosition
      })), { id: 'verso-wait', duration: 2000, iterations: 2, fill: 'forwards', easing: 'linear' });
    }, 180);
  }

  function stopFeedback(unit, reveal = false) {
    const entry = feedback.get(unit);
    if (!entry) return;
    feedback.delete(unit);
    clearTimeout(entry.timer);
    if (!entry.motion) return;
    entry.motion.cancel();
    if (reveal && !reducedMotion?.matches && unit.anchor.isConnected && (unit.tr || !unchanged(unit))) {
      (unit.tr || unit.anchor).animate({ opacity: [entry.alpha, 1] },
        { id: 'verso-reveal', duration: 160, easing: 'cubic-bezier(.22,1,.36,1)' });
    }
  }

  function clearFeedback() {
    for (const unit of feedback.keys()) stopFeedback(unit);
  }
  reducedMotion?.addEventListener?.('change', clearFeedback);

  function paint(unit) {
    const show = active() && ready(unit);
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

  // 读写分离：先统一读布局，再统一写 DOM，最后一次性检查溢出
  function paintUnits(list) {
    if (!list.length) return;
    flushPageMutations();
    if (display === 'bilingual' && active()) {
      for (const unit of list) if (unit.dual === undefined && ready(unit) && unit.anchor.isConnected) unit.dual = decideDual(unit);
    }
    const anchor = readingAnchor();
    const placed = list.filter((unit) => units.has(unit) && paint(unit));
    // 固定高度或截断的卡片放不下双语：改为原地替换
    const cramped = placed.filter((unit) => [unit.anchor, unit.anchor.parentElement].some((el) => {
      if (!el) return false;
      const style = getComputedStyle(el);
      return (/hidden|clip/.test(style.overflowY) || style.webkitLineClamp !== 'none') && el.scrollHeight > el.clientHeight + 2;
    }));
    for (const unit of cramped) {
      unit.dual = false;
      paint(unit);
    }
    if (feedback.size) {
      for (const unit of list) if (unit.state === DONE) stopFeedback(unit, active() && ready(unit));
    }
    if (anchor?.el.isConnected) {
      const delta = anchor.offset() - anchor.top;
      if (Math.abs(delta) >= 1) anchor.scroller.scrollBy({ top: delta, behavior: 'instant' });
    }
    observer.takeRecords(); // 丢弃自己写入产生的变更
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
      paintUnits(pendingList);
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
    let childFailed = 0, childError = '', childBusy = false;
    function children(status) {
      const previous = childFailed, wasBusy = childBusy;
      childFailed = status.failed;
      childError = status.error;
      childBusy = status.busy;
      if (stale || !active() || mode === 'translating') return;
      if (childFailed && previous !== childFailed) show(lastError || childError, 'error', true);
      else if (previous && !childFailed && view?.page && view.kind === 'error') {
        if (failed) show(lastError, 'error', true);
        else if (childBusy) show('正在重试…', 'busy', true);
        else show('翻译完成', 'success', true);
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
      if (view) copy();
    }
    if (window === top) {
      chrome.storage.local.get(['themeColor', 'uiLanguage']).then(stored => {
        if (!themeColor) setThemeColor(stored.themeColor); // 后到的初始读取不能覆盖新的设置
        if (!languageLoaded) setLanguage(stored.uiLanguage);
      }).catch(() => {});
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
        font: inherit; white-space: nowrap; background: var(--hover); }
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
          show('切换语言失败，请重试', 'language', true);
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
      // An inactive window can lose control focus without firing focusout.
      window.addEventListener('focus', scheduleHide);
      flushPageMutations();
      document.documentElement.append(host);
      observer.takeRecords();
    }

    function paused() {
      return document.hidden || box.matches(':focus-within') || face.matches(':hover') || pickerOpen();
    }

    function scheduleHide() {
      clearTimeout(timer);
      if (!view || !['success', 'done'].includes(view.kind)) return;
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
      // The check is recognizable at a glance. Text confirmations need reading time.
      const delay = view.kind === 'success' ? 850 : Math.min(4000, 1800 + label.textContent.length * 35);
      timer = setTimeout(() => {
        if (!paused()) hide();
      }, delay);
    }

    function copy() {
      const { kind, page, text, count } = view;
      box.lang = ui.locale();
      close.title = ui.t(kind === 'busy' ? '收起提示（翻译会继续）' : '收起翻译状态栏');
      close.setAttribute('aria-label', close.title);
      select.setAttribute('aria-label', ui.t('翻译为'));
      let description = ui.t(text);
      if (kind === 'error' || kind === 'warn') {
        const problem = ui.problem(text);
        const reason = problem.message;
        description = kind === 'warn' ? reason : page
          ? ui.failureText(count, reason)
          : ui.t('字幕翻译失败。{reason}', { reason });
        // 字幕已按退避时间自动重试。提供服务设置入口，避免清空整段字幕缓存。
        view.action = !problem.action || problem.action === 'reload' ? problem.action
          : page && kind === 'error' && problem.action !== 'services' && problem.action !== 'access' ? 'retry' : 'services';
      }
      fix.hidden = !view.action;
      if (view.action) fix.textContent = ui.t({ retry: '重试', services: '检查翻译服务', reload: '刷新页面' }[view.action]);
      announce.textContent = label.title = description;
      label.textContent = kind === 'success' ? ui.t('已翻译') : description;
      if (kind === 'busy') update();
    }

    async function recover() {
      if (view?.action === 'retry') {
        if (stale) return;
        if (childFailed) await send({ type: 'VERSO_RETRY_FRAMES', target }).catch(() => {});
        else if (mode === 'error') retry();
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

    function show(text, kind, page = false) {
      if (window !== top) return;
      if (page && (kind === 'success' || kind === 'done')) {
        if (childFailed) { text = childError; kind = 'error'; }
        else if (childBusy) { text = '翻译中'; kind = 'busy'; }
      }
      if (kind === 'busy') {
        dismissed = false;
        queuedCaption = null;
      } else if (page && dismissed) return;
      // 字幕或服务切换提示不抢走整页翻译的进度。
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
      view = { text, kind, page, count: failed + childFailed };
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
      const badgeIcon = kind === 'busy' ? 'spin' : kind === 'success' || kind === 'done' ? 'tick' : 'alert';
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
      if (view?.page && (mode === 'translating' || childBusy)) dismissed = true;
      hide();
    }

    function clearCaption(reset = false) {
      if (reset || queuedCaption?.kind === 'error') queuedCaption = null;
      if (view && !view.page && (view.kind === 'error' || (reset && view.kind === 'warn'))) hide();
    }

    function hide() {
      view = queuedCaption = null;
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

    return { show, update, hide, destroy, setThemeColor, setLanguage, clearCaption, children };
  })();

  // 普通网页不加载 YouTube 字幕模块。字幕层的 DOM 更新不触发网页翻译。
  const subtitles = window === top && youtubePage
    ? VersoYouTubeCaptions({
      send, toast, subtitleTarget, escapeHTML, decodeHTML, reducedMotion,
      mountHost(player, host) {
        flushPageMutations();
        player.append(host);
        observer.takeRecords();
      }
    }) : null;

  // 其他站点的字幕只在用户主动开启后随本页译文一起恢复。
  let videoActive = false;
  let videoAllowed = false;
  let videoEngine = 'ai';
  let videoLanguage = '';
  let videoWarned = false;
  let videoGeneration = 0;
  const videoTracks = youtubePage ? null : VersoVideoTracks({
    async translate(texts, previousLines) {
      const generation = videoGeneration;
      const result = await send({
        type: 'VERSO_TRANSLATE_TEXTS', kind: 'subtitle', engine: videoEngine, target: videoLanguage,
        context: { host: location.hostname, previousLines }, texts: texts.map(escapeHTML)
      });
      if (result?.error) throw ui.captionError(result);
      if (result?.translations?.length !== texts.length) throw new Error('翻译服务连接中断');
      if (result.notice && generation === videoGeneration && !videoWarned && videoActive) {
        videoWarned = true;
        toast.show(result.notice, 'warn');
      }
      return result.translations.map((value) => decodeHTML(value || '').trim());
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
      if (videoActive) send({ type: 'VERSO_CANCEL', kind: 'subtitle' }).catch(() => {});
      videoGeneration += 1;
      videoTracks.hide();
      toast.clearCaption(true);
      videoWarned = false;
    }
    videoActive = active;
    if (active) videoTracks.start();
  }

  // ---------- 模式 ----------
  function countBlockedFrames() {
    if (window !== top) return 0;
    let count = 0;
    for (const frame of document.querySelectorAll('iframe')) {
      let blocked = false;
      try { blocked = !frame.contentDocument; } catch { blocked = true; }
      if (blocked && frame.offsetWidth * frame.offsetHeight > 60000) count += 1;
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
    if (stale || options.target !== target) {
      pageDelay = 0;
      stale = false;
      stopPageRequests();
      memo.clear();
      memoChars = 0;
      now.clear();
      hot.clear();
      cold.clear();
      for (const unit of units) {
        // 已译段落不再追踪位置。重新观察后等浏览器更新可见范围，避免先翻旧首屏。
        if (released.has(unit.anchor)) waitForViewport = true;
        setUnitState(unit, 0);
        unit.flow = null;
        for (const record of unit.records) record.translated = null;
      }
    }
    openingBatch = true;
    target = options.target;
    traditionalPage = /^zh-(tw|hk|mo|hant)/i.test(document.documentElement.lang);
    mode = 'translating';
    lastError = '';
    notice = '';
    blockedFrames = countBlockedFrames();
    clearTimeout(scanTimer);
    scanTimer = 0;
    pendingRoots.clear();
    scanAll();
    if (firstScan && document.body) {
      checkShadows([document.body]);
      lateShadowTimer = setTimeout(() => { if (document.body) checkShadows([document.body], 0); }, 5000);
    }
    sortTouched();
    refreshContext();
    touched.clear();
    for (const unit of units) enqueue(unit);
    if (waitForViewport && watchers.size) {
      warmup = new Set(['near', 'view']);
      warmupScroll = null;
      clearTimeout(warmupTimer);
      warmupTimer = setTimeout(recoverViewport, 180);
    }
    schedulePump();
    if (!firstScan) paintAll();
    report('正在翻译可见内容', true);
    toast.show('翻译中', 'busy', true);
    youtubeSwitch?.resume();
    setVideo(videoAllowed, options.subtitleEngine);
  }

  function retry() {
    mode = 'translating';
    lastError = '';
    for (const unit of units) if (unit.state === FAILED) enqueue(unit);
    schedulePump();
    report('正在重试未完成的段落', true);
    toast.show('正在重试…', 'busy', true);
  }

  function showOriginal() {
    if (!active()) return;
    mode = 'original';
    stopPageRequests();
    paintAll();
    youtubeSwitch?.pause();
    setVideo(false);
    report('已显示原文', true);
    toast.show('已显示原文', 'done');
  }

  function showTranslation() {
    if (!target) return;
    if (stale) return start({ target });
    mode = 'translating';
    paintAll();
    youtubeSwitch?.resume();
    setVideo(videoAllowed);
    for (const unit of units) if (unit.state === 0 || unit.state === FAILED) enqueue(unit);
    report('已显示译文', true);
    toast.show('已显示译文', 'busy', true);
    schedulePump();
  }

  // ---------- 监听页面变化（SPA、无限滚动、懒加载） ----------
  // 切入编辑状态立即退出翻译。列表移除的节点可能很快挂回，只登记受影响的单元。
  function releaseSubtree(root, detached = false) {
    const stack = [root];
    while (stack.length) {
      const node = stack.pop();
      if (detached) {
        pendingRoots.delete(node);
        shadowCandidates.delete(node);
      }
      if (node.nodeType === 3) {
        const record = recordOf.get(node);
        if (record && detached) pruneCandidates.add(record.unit);
        else if (record) { // 行内元素只退出所在段落的一部分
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

  function handleMutations(mutations) {
    if (mode === 'idle') return;
    let removed = false, headingChanged = false;
    let changedRegions;
    for (const mutation of mutations) {
      // 删除或停用标题后它可能不再进入 touched。只检查曾经关联过短按钮的区块。
      {
        const el = mutation.target.nodeType === 3 ? mutation.target.parentElement : mutation.target;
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
          if (data === record.shown) continue;
          if (mutation.target.parentElement?.isContentEditable ||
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
          pendingRoots.add(mutation.target);
        }
      } else if (mutation.type === 'attributes') {
        const el = mutation.target;
        const name = mutation.attributeName;
        if (name === 'content') {
          if (el.localName === 'meta' && (el.name === 'description' || el.getAttribute('property') === 'og:description')) contextDirty = true;
          continue;
        }
        if (TRANSLATION_FLAGS.includes(name)) {
          if (name === 'translate' && (el === document.documentElement || el === document.body)) continue;
          if (ignored(el, true)) releaseSubtree(el);
          else pendingRoots.add(el);
          continue;
        }
        if (name === 'type' || name === 'name') {
          if (el.localName !== 'input') continue;
          const button = attrUnits.get(el)?.get('value');
          if (button && !attributeAllowed(el, 'value')) syncAttribute(el, 'value');
          else if (!button && attributeAllowed(el, 'value')) pendingRoots.add(el);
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
        if (value === record.shown) continue;
        if (!value || !attributeAllowed(el, name) || !LETTER.test(value) || alreadyTarget(value)) {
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
        for (const node of mutation.addedNodes) if (node.nodeType === 1 || node.nodeType === 3) pendingRoots.add(node);
        if (mutation.removedNodes.length) {
          // 纯数字计数器可能长期没有相邻正文，不让旧数字挂在仍存活的块上。
          const early = leadingNumbers.get(blockOf(mutation.target));
          if (early) for (const node of early) if (!node.isConnected) early.delete(node);
        }
        for (const node of mutation.removedNodes) {
          const unit = node.localName === 'verso-tr' && unitOfTranslation.get(node);
          if (unit && unit.tr === node) repaintQueue.add(unit); // 页面重渲染删掉了译文，补回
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
    if (changedRegions || touched.size || contextDirty) commitTouched(changedRegions);
    if (repaintQueue.size) scheduleRepaint();
    if (pendingRoots.size && !scanTimer) {
      // A remounted row can use the page memo immediately. Run the normal
      // scan so a recycled row with different content is still rechecked.
      const remount = pendingRoots.size === 1 && translatedAnchors.delete(pendingRoots.values().next().value);
      scanTimer = setTimeout(scanPending, remount ? 0 : 250);
    }
    if (removed && pruneCandidates.size) {
      // 小批搬移保留复用窗口，大批卸载不让旧列表积压数秒。
      if (pruneCandidates.size >= 256) {
        clearTimeout(pruneTimer);
        pruneTimer = setTimeout(prune, 0);
      } else if (!pruneTimer) pruneTimer = setTimeout(prune, 3000);
    }
  }

  function flushPageMutations() {
    const records = observer.takeRecords();
    if (records.length) handleMutations(records);
  }

  // 同一时间窗口内新增的父树会覆盖其子节点，正文和延迟挂载的影子树都只遍历一次。
  function* outerRoots(candidates) {
    for (const root of candidates) {
      if (!root.isConnected) continue;
      let parent = parentOf(root);
      while (parent && !candidates.has(parent)) parent = parentOf(parent);
      if (!parent) yield root;
    }
  }

  function scanPending() {
    scanTimer = 0;
    const roots = [];
    for (const root of outerRoots(pendingRoots)) {
      scanRoot(root);
      if (root.nodeType === 1) roots.push(root);
    }
    pendingRoots.clear();
    checkShadows(roots);
    if (touched.size) commitTouched();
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
      if (!unit.anchor.isConnected && unit.state === DONE) translatedAnchors.add(unit.anchor);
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

  const OPTIONS = { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: [...ATTRS, ...TRANSLATION_FLAGS, 'type', 'name', 'content'] };
  const observer = new MutationObserver(handleMutations);
  const watched = new WeakSet();

  // 晚挂上的 Shadow DOM：元素先插入、稍后才 attachShadow（自定义元素升级晚于插入）时，变更观察器看不到影子树。
  // 新内容扫描后过一会儿，再在这些子树里找没见过的影子宿主补扫；开始翻译后也对整页补看两次
  const shadowCandidates = new Set();
  const queuedShadows = new WeakSet(); // 每个影子树只补扫一次（宿主在忽略区域里时扫描会跳过，不能反复排队）
  let shadowTimer = 0;
  function checkShadows(roots, delay = 1200) {
    for (const root of roots) if (root.nodeType === 1) shadowCandidates.add(root);
    if (!shadowTimer && shadowCandidates.size) shadowTimer = setTimeout(sweepShadows, delay);
  }
  function sweepShadows() {
    shadowTimer = 0;
    const stack = [...outerRoots(shadowCandidates)];
    shadowCandidates.clear();
    if (mode === 'idle') return;
    while (stack.length) {
      const root = stack.pop();
      if (!root.isConnected) continue;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      for (let el = walker.currentNode; el; el = walker.nextNode()) {
        const shadow = el.shadowRoot;
        if (!shadow) continue;
        if (watched.has(shadow)) stack.push(shadow); // 已知的影子树里也可能有晚挂上的
        else if (!queuedShadows.has(shadow)) {
          queuedShadows.add(shadow);
          pendingRoots.add(el);
        }
      }
    }
    if (pendingRoots.size && !scanTimer) scanTimer = setTimeout(scanPending, 0);
  }
  function watch(root) {
    if (watched.has(root)) return;
    watched.add(root);
    observer.observe(root, OPTIONS);
  }

  // restore=true：被新版本替换时把页面恢复原样
  function shutdown(restore = true) {
    stopPageRequests();
    removeEventListener('scroll', scrolling, true);
    removeEventListener('pagehide', pageHidden);
    reducedMotion?.removeEventListener?.('change', clearFeedback);
    if (restore) {
      try {
        mode = 'original';
        paintAll();
      } catch {}
    }
    clearTimeout(warmupTimer);
    clearTimeout(lateShadowTimer);
    clearTimeout(reportTimer);
    clearTimeout(scanTimer);
    clearTimeout(pruneTimer);
    clearTimeout(pumpTimer);
    clearTimeout(shadowTimer);
    if (paintAsTimer) clearTimeout(paintFrame);
    else if (paintFrame) cancelAnimationFrame(paintFrame);
    observer.disconnect();
    intersection.disconnect();
    viewport.disconnect();
    toast.destroy();
    subtitles?.destroy();
    videoTracks?.destroy();
    try { chrome.storage.onChanged.removeListener(onStorage); } catch {}
    try { youtubeSwitch?.destroy(); } catch {}
    mode = 'idle';
    try { chrome.runtime.onMessage.removeListener(onMessage); } catch {}
    if (globalThis.__verso?.shutdown === shutdown) delete globalThis.__verso;
  }

  // 显示方式 / 翻译范围变化：本页立即生效（工具栏弹窗、设置页改的都会走到这里）
  function settingsChanged(changes) {
    const before = display;
    applySettings(changes);
    if (before !== display) paintAll();
    if (active()) {
      for (const unit of units) enqueue(unit);
      schedulePump();
      report();
    }
  }
  function onStorage(changes, area) {
    if (area !== 'local') return;
    if (changes.themeColor && window === top) toast.setThemeColor(changes.themeColor.newValue);
    if (changes.uiLanguage && window === top) toast.setLanguage(changes.uiLanguage.newValue);
    const connectionChanged = ['aiModel', 'aiBase', 'aiKey'].some(key => key in changes);
    const aiChanged = connectionChanged || 'glossary' in changes;
    const preset = changes.useRecommendedGlossary;
    const presetChanged = preset && (preset.oldValue === false) !== (preset.newValue === false);
    const pageAIChanged = aiChanged || (presetChanged && target === 'zh-CN');
    // 保留现有视图，停止旧队列。只有下次主动翻译，才把网页发给新服务。
    if (!stale && mode !== 'idle' && pageAIChanged) {
      stale = true;
      stopPageRequests();
      toast.hide();
      report('翻译设置已更改', true);
    }
    if (mode === 'idle' && changes.target?.newValue) target = changes.target.newValue;
    const subtitleEngine = changes.subtitleEngine && 'ai';
    const subtitleAIChanged = aiChanged || (presetChanged && subtitleTarget() === 'zh-CN');
    if (subtitleEngine || subtitleAIChanged) subtitles?.setEngine(subtitleEngine, subtitleAIChanged, connectionChanged);
    if (connectionChanged) videoTracks?.connectionChanged();
    if (subtitleEngine || changes.target) setVideo(videoActive, subtitleEngine);
    if (mode === 'idle' && !changes.display && !changes.scope) return;
    const next = {};
    if (changes.display?.newValue) next.display = changes.display.newValue;
    if (changes.scope?.newValue) next.scope = changes.scope.newValue;
    if (next.display || next.scope) settingsChanged(next);
  }
  chrome.storage.onChanged.addListener(onStorage);

  // ---------- 指令 ----------
  function onMessage(request, _sender, reply) {
    switch (request?.type) {
      case 'VERSO_PARTIAL':
        partialResults(request);
        reply({ ok: true });
        break;
      case 'VERSO_SUBTITLES':
        if (mode === 'idle') target = request.target;
        if (youtubeSwitch) youtubeSwitch.set(request.enabled);
        else {
          videoAllowed = request.enabled === true;
          setVideo(videoAllowed, request.subtitleEngine);
          toast.show(videoAllowed ? '已开启中文字幕' : '已关闭中文字幕', 'done');
        }
        reply({ ok: true });
        break;
      case 'VERSO_CHILD_STATUS':
        if (window === top) toast.children(request);
        reply({ ok: true });
        break;
      case 'VERSO_TRANSLATE':
        if (!stale && mode === 'error' && request.target === target) retry();
        else if (!request.retryOnly) start(request);
        else report(undefined, true); // A different frame failed. Leave completed siblings untouched.
        reply({ ok: true });
        break;
      case 'VERSO_SET_MODE':
        if (request.mode === 'original') showOriginal();
        else showTranslation();
        reply({ ok: true });
        break;
      case 'VERSO_STATUS':
        reply(state());
        break;
      default:
        return false;
    }
    return false;
  }
  chrome.runtime.onMessage.addListener(onMessage);
  function pageHidden(event) {
    if (!event.persisted) {
      stopPageRequests();
      if (videoActive || subtitles?.isVisible()) send({ type: 'VERSO_CANCEL', kind: 'subtitle' }).catch(() => {});
    }
    if (mode !== 'idle' && window !== top) send({ type: 'VERSO_PROGRESS', state: { ...state(), mode: 'idle' } })?.catch(() => {});
  }
  addEventListener('pagehide', pageHidden);

  // ---------- YouTube 播放器里的 Verso 按钮：单独开关中文字幕，记住开关状态 ----------
  const youtubeSwitch = (() => {
    if (!/(^|\.)youtube\.com$/.test(location.hostname) || window !== top) return null;
    const preference = {};
    const enabled = () => ui.aiCaptionsEnabled(preference);
    let button = null;
    let icon = null;
    let placeTimer = 0;
    let destroyed = false;
    let toolbarBackground = true;
    let toolbarTone = 'auto';
    let lastSurface;
    const keys = ['subtitleOn', 'target', 'subtitleEngine', 'toolbarBackground', 'toolbarTone'];
    let pending = {}; // 首次读取期间的指令和设置变更优先于迟到的快照

    // Aside 会根据 YouTube 顶栏改变工具栏明暗。复用播放器检查，只在变化时通知当前标签。
    function syncToolbar(force = false) {
      const auto = !toolbarBackground && toolbarTone === 'auto';
      if (!auto && lastSurface === undefined) return;
      if (document.hidden && !force) return;
      const dark = auto && (document.documentElement?.hasAttribute('dark') ||
        (location.pathname === '/watch' && !!document.querySelector('ytd-watch-flexy[theater]:not([hidden])')));
      if (force || lastSurface !== dark) {
        // 设置切回彩色或指定颜色时，也必须重新绘制已有的标签页专属图标。
        lastSurface = dark;
        send({ type: 'VERSO_TOOLBAR_SURFACE', dark }).catch(() => {});
      }
    }

    const defaultTarget = () => {
      const ui = (chrome.i18n?.getUILanguage?.() || 'zh-CN').toLowerCase();
      return ui.startsWith('zh') ? (/tw|hk|mo|hant/.test(ui) ? 'zh-TW' : 'zh-CN') : ui.split('-')[0];
    };

    function render() {
      if (!button) return;
      const visible = subtitles.isVisible();
      button.setAttribute('aria-label', ui.t('Verso 中文字幕'));
      button.setAttribute('aria-pressed', String(visible));
      button.title = ui.t(visible ? 'Verso · 中文字幕已开启' : 'Verso · 中文字幕已关闭');
      icon.style.opacity = visible ? '1' : '.4';
      icon.style.transition = reducedMotion?.matches ? 'none' : 'opacity 120ms ease';
    }

    function build() {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'ytp-button';
      button.setAttribute('data-verso-ignore', '');
      button.setAttribute('translate', 'no');
      button.setAttribute('data-verso-captions', '');
      icon = VersoIcon.mark(26, VersoIcon.markPNG);
      icon.style.cssText = 'display:block;width:26px;height:26px;margin:0;padding:0;pointer-events:none;filter:brightness(0) invert(1)';
      const holder = document.createElement('div'); // 结构同原生按钮：button > div > svg
      holder.style.cssText = 'display:grid;place-items:center;height:100%';
      holder.append(icon);
      button.append(holder);
      button.addEventListener('focus', () => {
        if (button.matches(':focus-visible')) {
          holder.style.outline = '2px solid currentColor';
          holder.style.outlineOffset = '-3px';
        }
      });
      button.addEventListener('blur', () => { holder.style.outline = ''; });
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        set(!subtitles.isVisible());
      });
    }

    function place() {
      // 扩展重载会废弃旧脚本的运行环境，但页面上的定时器可能仍在运行。
      if (!chrome.runtime?.id) return shutdown(false);
      syncToolbar();
      const cc = subtitles.player()?.querySelector('.ytp-subtitles-button');
      if (!cc?.parentElement) return;
      if (!button) build();
      if (button.isConnected && button.nextElementSibling === cc) return;
      // 更早的版本可能反复把旧按钮放回 CC 前。让它保持隐藏，避免两个脚本争抢位置。
      const previous = [...cc.parentElement.children].filter(node => node !== button &&
        (node.getAttribute('data-verso-captions') != null || node.getAttribute('aria-label') === 'Verso 中文字幕'));
      for (const node of previous) node.style.display = 'none';
      const before = previous[0] || cc;
      if (button.nextElementSibling === before) return;
      cc.parentElement.insertBefore(button, before);
      render();
    }

    function set(value) {
      const on = value === true;
      preference.subtitleOn = on;
      preference.subtitleEngine = 'ai';
      chrome.storage.local.set({ ...preference }).catch(() => {});
      if (pending) {
        pending.subtitleOn = on;
        pending.subtitleEngine = 'ai';
        pending.paused = false;
      } else if (on) {
        if (!target) target = defaultTarget();
        subtitles.start({ subtitleEngine: 'ai' });
      } else {
        subtitles.hide();
      }
      render();
      toast.show(on ? '已开启中文字幕' : '已关闭中文字幕', 'done');
    }

    (async () => {
      let stored = { subtitleOn: false };
      try { stored = await chrome.storage.local.get(keys); } catch {}
      if (destroyed) return;
      const settings = { ...stored, ...pending };
      pending = null;
      toolbarBackground = settings.toolbarBackground !== false;
      toolbarTone = settings.toolbarTone || 'auto';
      preference.subtitleOn = settings.subtitleOn;
      preference.subtitleEngine = settings.subtitleEngine;
      if (!target) target = settings.target || defaultTarget();
      if (enabled() && !settings.paused) subtitles.start({ subtitleEngine: 'ai' });
      place();
      if (destroyed) return;
      placeTimer = setInterval(place, 1000); // YouTube 站内跳转、切换剧场模式时会重建控制栏
    })();

    function onSettings(changes, area) {
      if (area !== 'local') return;
      if (pending) {
        for (const key of keys) if (changes[key]) pending[key] = changes[key].newValue;
        return;
      }
      if (changes.toolbarBackground || changes.toolbarTone || changes.themeColor) {
        if (changes.toolbarBackground) toolbarBackground = changes.toolbarBackground.newValue !== false;
        if (changes.toolbarTone) toolbarTone = changes.toolbarTone.newValue || 'auto';
        syncToolbar(true);
      }
      if (changes.target?.newValue && mode === 'idle') target = changes.target.newValue;
      const wasEnabled = enabled();
      if (changes.subtitleOn) preference.subtitleOn = changes.subtitleOn.newValue;
      if (changes.subtitleEngine) preference.subtitleEngine = changes.subtitleEngine.newValue;
      if (wasEnabled !== enabled()) {
        if (enabled()) subtitles.start({ subtitleEngine: 'ai', paused: mode === 'original' });
        else subtitles.hide();
        render();
      }
    }
    chrome.storage.onChanged.addListener(onSettings);

    return {
      set,
      render,
      pause() {
        if (pending) pending.paused = true;
        subtitles.pause();
        render();
      },
      resume() {
        // Resuming page translation is not a change to the saved caption service.
        if (pending) {
          pending.paused = false;
          return;
        }
        if (enabled()) subtitles.start({ subtitleEngine: 'ai' });
        render();
      },
      destroy() {
        destroyed = true;
        clearInterval(placeTimer);
        button?.remove();
        chrome.storage.onChanged.removeListener(onSettings);
      }
    };
  })();

  globalThis.__verso = {
    alive(version) {
      try {
        return version === VERSION && Boolean(chrome.runtime?.id);
      } catch {
        return false;
      }
    },
    status: state, shutdown
  };
})();
