(() => {
  // 扩展更新或重载后，旧脚本可能还留在页面里：版本不同或已失联就让旧实例退场
  const VERSION = chrome.runtime.getManifest().version;
  const previous = globalThis.__openTranslate;
  if (previous?.alive?.(VERSION)) return;
  try { previous?.shutdown?.(); } catch {}

  // 多次注入共享脚本时保留当前页的语言和词典。
  const ui = OpenTranslate;
  const reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  ui.addMessages({
    '翻译中': 'Translating',
    '正在重试…': 'Retrying…',
    '翻译完成': 'Translation complete',
    '可见内容已翻译': 'Visible text translated',
    '无需翻译': 'No translation needed',
    '已翻译': 'Translated',
    '已翻译 {done} / {total} 段': 'Translated {done} of {total} sections',
    '已显示原文': 'Showing original',
    '已显示译文': 'Showing translation',
    '翻译为': 'Translate to',
    '收起提示（翻译会继续）': 'Dismiss and keep translating',
    '收起翻译状态栏': 'Dismiss translation status',
    '切换语言失败，请重试': 'Could not change the language. Try again.',
    '重试': 'Retry',
    '刷新页面': 'Reload page',
    '检查翻译服务': 'Check services',
    '无法打开设置，请从 Verso 弹窗进入翻译服务。': 'Open Services from the Verso popup.',
    '{count} 段未完成。{reason}': '{count} segments could not be translated. {reason}',
    '字幕翻译失败。{reason}': 'Caption translation failed. {reason}',
    '已开启中文字幕': 'Chinese captions on',
    '已关闭中文字幕': 'Chinese captions off',
    'Verso 中文字幕': 'Verso Chinese captions',
    'Verso · 中文字幕已开启': 'Verso · Chinese captions on',
    'Verso · 中文字幕已关闭': 'Verso · Chinese captions off'
  });

  // ---------- 规则 ----------
  const BLOCK = new Set(['body', 'title', 'address', 'article', 'aside', 'blockquote', 'button', 'caption', 'dd', 'details', 'dialog', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'label', 'legend', 'li', 'main', 'menu', 'nav', 'ol', 'p', 'section', 'summary', 'table', 'td', 'th', 'tr', 'ul']);
  const SKIP = new Set(['script', 'style', 'noscript', 'template', 'pre', 'textarea', 'input', 'select', 'option', 'svg', 'math', 'canvas', 'video', 'audio', 'iframe', 'object', 'embed', 'head', 'ot-tr', 'ot-toast', 'ot-subtitles']);
  const KEEP = new Set(['code', 'kbd', 'samp', 'var', 'tt']); // 行内代码：随句发送作上下文，但不改写
  const NO_DUAL = new Set(['title', 'button', 'label', 'legend', 'summary', 'option', 'caption']);
  const UI_AREA = 'nav,[role="navigation"],[role="menu"],[role="menubar"],[role="tablist"],[role="toolbar"],[role="button"],button,select';
  const ATTRS = ['placeholder', 'title', 'alt', 'value'];
  const TRANSLATION_FLAGS = ['contenteditable', 'translate', 'data-opentranslate-ignore'];
  const LETTER = /\p{L}/u;
  const SEGMENT_CHARS = 4000;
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
  let pageEngine = 'google';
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
  let warmup = false;
  let warmupTimer = 0;
  let lateShadowTimer = 0;
  let pumpTimer = 0;
  let scrollUntil = 0;
  let deferredAt = 0;
  let reportTimer = 0;
  let scanTimer = 0;
  let pruneTimer = 0;
  const pruneCandidates = new Set();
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
      if (payload.type !== 'OT_CANCEL') shutdown(false); // 扩展已重新加载，旧脚本退场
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
    send({ type: 'OT_CANCEL', kind: 'page', requestId: batch.requestId }).catch(() => {});
    releaseBatch(batch, true);
  }

  function stopPageRequests(resume = false) {
    if (inflight.size) send({ type: 'OT_CANCEL', kind: 'page' }).catch(() => {});
    if (resume && inflight.size && active()) schedulePump();
    for (const batch of inflight) releaseBatch(batch, resume);
    scrollUntil = deferredAt = 0;
  }

  // 进度只随单元状态变化，不为每次工具栏查询遍历整页。
  function setUnitState(unit, next) {
    const old = unit.state;
    if (old === next) return;
    if (!old) total++;
    else if (!next) total--;
    if (old === DONE) completed--;
    if (old === FAILED) failed--;
    if (next === DONE) completed++;
    if (next === FAILED) failed++;
    unit.state = next;
  }

  function state() {
    return {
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
      send({ type: 'OT_PROGRESS', state: state() })?.catch(() => {});
      toast.update();
    }, !immediate && (mode === 'translating' || backgroundBusy()) ? 200 : 0);
  }

  // ---------- 扫描 ----------
  const field = (el) => el.localName === 'input' || el.localName === 'textarea';
  function ignored(el, allowField = false) {
    if (SKIP.has(el.localName) && !(allowField && field(el))) return true;
    if (el.hasAttribute('data-opentranslate-ignore')) return true;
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
        if (node.localName === 'ot-tr' && !unitOfTranslation.has(node)) {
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
    if (!previous || pageEngine !== 'ai') return;
    // 通知数量变化不代表切换文章。Google 不使用页面语境，继续沿用缓存。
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
  function commitTouched() {
    // 站点可能只更新小标题而复用整组按钮。仅复核曾经使用过区域语境的控件。
    if (pageEngine === 'ai') for (const { anchor } of touched) {
      const region = anchor.parentElement;
      if (!controlRegions.has(region) || region.firstElementChild !== anchor || !anchor.matches(headingSelector)) continue;
      for (const button of region.querySelectorAll(controlSelector)) {
        const control = textUnits.get(button);
        if (control?.state === DONE && control.area !== controlArea(control)) touched.add(control);
      }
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
  const translatable = (unit) => unit.records.some((record) => !record.keep && LETTER.test(record.source));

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
  function scrolling() {
    if (scope !== 'lazy' || stale || !active()) return;
    scrollUntil = performance.now() + 80;
    if (inflight.size) schedulePump();
  }

  // 两个观察器：near = 视口上下 800px 内（预取），view = 真正在屏幕上（最优先）
  function visibilityObserver(key, margin) {
    return new IntersectionObserver((entries) => {
      // 真正的视口就绪后，下一任务即发出首批，不必再等常规合并窗口。
      // near 的回调可能先到，不能让预取抢在首屏前面。
      if (warmup && key === 'view') {
        warmup = false;
        clearTimeout(warmupTimer);
        clearTimeout(pumpTimer);
        pumpTimer = setTimeout(pump, 0);
      }
      let moved = false;
      for (const entry of entries) {
        const box = entry.boundingClientRect;
        if (!entry.isIntersecting && !box.width && !box.height) watchProxy(entry.target);
        for (const unit of watchers.get(entry.target) || []) {
          unit[key] = entry.isIntersecting;
          if (unit.state === QUEUED) {
            place(unit);
            moved = true;
          }
        }
      }
      if (moved || mode === 'translating') schedulePump();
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

  function escapeHTML(text) {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
  }

  function splitLong(text) {
    if (text.length <= SEGMENT_CHARS) return [text];
    const pieces = [];
    let rest = text;
    while (rest.length > SEGMENT_CHARS) {
      const window = rest.slice(0, SEGMENT_CHARS);
      const cut = Math.max(window.lastIndexOf('. '), window.lastIndexOf('。'), window.lastIndexOf('! '), window.lastIndexOf('? '), window.lastIndexOf('\n'));
      let at = cut > SEGMENT_CHARS * 0.4 ? cut + 1 : SEGMENT_CHARS;
      if (/[\uD800-\uDBFF]/.test(rest[at - 1])) at -= 1;
      pieces.push(rest.slice(0, at));
      rest = rest.slice(at);
    }
    if (rest) pieces.push(rest);
    return pieces;
  }

  // 仅用已纳入翻译的区块标题在本地判断短按钮所属功能。不读取输入值、额外的
  // 隐藏文字或整个父节点，也不把标题原文拼进标签。未知场景沿用正常去重。
  const controlSelector = 'button,label,[role="button"],[role="menuitem"]';
  const headingSelector = 'h2,h3,h4,h5,h6,legend,summary';
  const controlRegions = new WeakSet();
  const controlAreas = [
    [/\b(?:downloads?|file transfers?)\b/i, 'downloads'],
    [/\b(?:video|media player|playback|audio player)\b/i, 'playback'],
    [/\b(?:jobs?|careers?|job applications?)\b/i, 'job application'],
    [/\b(?:magazine|periodicals?)\b/i, 'magazine'],
    [/\b(?:issue tracker|bug reports?)\b/i, 'issue tracker']
  ];
  function controlArea(unit) {
    if (pageEngine !== 'ai' || unit.kind !== 'text' || unit.records.length !== 1 ||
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
    return controlAreas.find(([pattern]) => pattern.test(title))?.[1] || '';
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

  function takeBatch() {
    const batch = { items: [], unique: [], results: new Map() };
    const { items, unique, results } = batch;
    const seen = new Set();
    let chars = 0;
    for (const set of scope === 'full' ? [now, hot, cold] : [now, hot]) {
      const [limit, maxItems] = set === now && pageEngine === 'ai'
        ? ui.visibleBatch : [set === now ? 1200 : set === hot ? 2500 : 16000, 200];
      for (const unit of set) {
        const segments = unit.anchor.isConnected ? segmentsOf(unit) : [];
        if (!segments.length) {
          set.delete(unit);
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
        set.delete(unit);
        setUnitState(unit, INFLIGHT);
        batch.prefetch = set !== now;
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
    if (stale || !active() || warmup) return;
    flushPageMutations();
    const time = performance.now();
    const wait = scrollUntil - time;
    // 慢速连续阅读也会一直触发滚动，避免一直等不到停下。
    if (scope === 'lazy' && wait > 0 && (now.size || hot.size || inflight.size) && (!deferredAt || time - deferredAt < 280)) {
      deferredAt ||= time;
      pumpTimer = setTimeout(pump, Math.ceil(wait));
      return;
    }
    deferredAt = 0;
    if (scope === 'lazy' && scrollUntil && wait <= 0) {
      scrollUntil = 0;
      for (const batch of inflight) {
        // 只取消整批都已离开预取范围的任务，混有当前可读段落时继续等结果。
        if (batch.items.some(({ unit }) => units.has(unit) && unit.anchor.isConnected && (unit.view || unit.near))) continue;
        cancelBatch(batch);
      }
    }
    while (inflight.size < MAX_INFLIGHT && (now.size || hot.size || (scope === 'full' && cold.size))) {
      if (scope === 'lazy' && !now.size && inflight.size >= 2) break;
      const batch = takeBatch();
      if (!batch.items.length) break;
      batch.requestId = ++pageSerial;
      inflight.add(batch);
      // 滚动补译只更新工具栏，不再弹出进度提示。
      if (inflight.size === 1 && backgroundBusy()) report(undefined, true);
      translateBatch(batch).finally(() => {
        if (inflight.delete(batch)) schedulePump();
      });
    }
    if (!inflight.size && !now.size && !hot.size && (scope !== 'full' || !cold.size)) finish();
  }

  function finish() {
    const first = mode === 'translating';
    const recovered = mode === 'error' && !failed;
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
      toast.show(failed ? lastError : notice || (pendingScroll ? '可见内容已翻译' : '翻译完成'), failed ? 'error' : notice ? 'warn' : 'success', true);
    }
  }

  async function translateBatch(batch) {
    const { unique, results, requestId } = batch;
    try {
      if (unique.length) {
        if (results.size) {
          const ready = batch.items.filter(item => item.segments.every(s => results.has(s.key)));
          if (ready.length) {
            batch.items = batch.items.filter(item => item.segments.some(s => !results.has(s.key)));
            applyResults(ready, results);
          }
        }
        const topic = unique.some(s => s.area) ? { ...context, labels: unique.map(s => s.area) } : context;
        const response = await send({ type: 'OT_TRANSLATE_TEXTS', requestId, target, context: topic,
          texts: unique.map(s => s.html), prefetch: batch.prefetch });
        if (!inflight.has(batch)) return;
        flushPageMutations();
        if (!inflight.has(batch)) return;
        if (response?.error) throw new Error(response.error);
        if (!Array.isArray(response?.translations) || response.translations.length !== unique.length) {
          throw new Error('翻译服务未返回完整译文，请重试');
        }
        if (response.notice && !notice) {
          notice = response.notice;
          if (mode === 'translated') toast.show(notice, 'warn', true);
        }
        unique.forEach(({ key }, index) => {
          const value = response.translations[index];
          if (typeof value !== 'string' || !value.trim()) {
            lastError = '翻译服务未返回完整译文，请重试';
            return;
          }
          results.set(key, value);
          memoChars += key.length + value.length;
          if (memo.has(key)) memoChars -= key.length + memo.get(key).length;
          memo.set(key, value);
        });
        while (memo.size > 8000 || memoChars > 2000000) {
          const key = memo.keys().next().value;
          memoChars -= key.length + memo.get(key).length;
          memo.delete(key);
        }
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

  // ---------- 解析译文 ----------
  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  function decodeHTML(html) {
    return html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/?[a-z][^>]*>/gi, '')
      .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (match, code) => {
        if (code[0] === '#') {
          const value = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
          return Number.isFinite(value) && value <= 0x10ffff ? String.fromCodePoint(value) : match;
        }
        const name = code.toLowerCase();
        return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : match;
      });
  }

  const TAG = /<a\s+i\s*=\s*["']?(\d+)["']?[^>]*>|<\/a\s*>/gi;
  function splitTagged(html, count) {
    const output = new Array(count).fill(null);
    const order = [];
    let current = -1;
    let previous = -1;
    let leading = '';
    let last = 0;
    const append = (text) => {
      if (!text) return;
      const id = current >= 0 ? current : previous;
      if (id >= 0) output[id] = (output[id] ?? '') + text;
      else leading += text;
    };
    TAG.lastIndex = 0;
    for (let match; (match = TAG.exec(html));) {
      append(html.slice(last, match.index));
      if (match[1] !== undefined) {
        const id = Number(match[1]);
        current = id < count ? id : -1;
        if (current >= 0 && !order.includes(current)) order.push(current);
        if (current >= 0 && leading) {
          output[current] = leading + (output[current] ?? '');
          leading = '';
        }
      } else {
        if (current >= 0) previous = current;
        current = -1;
      }
      last = TAG.lastIndex;
    }
    append(html.slice(last));
    if (leading && output.every((text) => text == null)) output.fill('').splice(0, 1, leading); // 标记全丢：整句放第一处
    return { values: output.map((text) => (text == null ? null : decodeHTML(text))), order };
  }

  // 译文语序与原文不同（如 “Posted 3 hours ago” → “3 小时前发布”）：
  // 不含链接/代码时按译文顺序依次写回，读起来通顺；否则按标记对位，保证链接文字正确
  function mapParts(parts, html) {
    const { values, order } = splitTagged(html, parts.length);
    const reordered = order.some((id, index) => index > 0 && id < order[index - 1]);
    let inPlace = values;
    if (reordered && order.length === parts.length && !parts.some((part) => part.record.keep || part.record.node?.parentElement?.closest('a,button,label,b,strong,em,i,mark,s'))) {
      inPlace = order.map((id) => values[id]);
    }
    return { inPlace, values, order };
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
    const box = document.createElement('ot-tr');
    box.setAttribute('data-opentranslate-ignore', '');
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
    if (document.hidden || window.scrollY < 1) return null;
    const el = document.elementFromPoint(innerWidth / 2, innerHeight / 4)?.closest('p,li,blockquote,h1,h2,h3,h4,h5,h6');
    if (!el || el.closest(UI_AREA)) return null;
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      if (node.scrollTop || /fixed|sticky/.test(getComputedStyle(node).position)) return null;
    }
    return { el, top: el.getBoundingClientRect().top };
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
    if (anchor?.el.isConnected) {
      const delta = anchor.el.getBoundingClientRect().top - anchor.top;
      if (Math.abs(delta) >= 1) window.scrollBy({ top: delta, behavior: 'instant' });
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
        --out: cubic-bezier(.23,1,.32,1);
        font: 500 13px/1.45 -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif;
        position: relative; color: var(--ink); color-scheme: light dark; direction: ltr;
        filter: drop-shadow(0 1px 2px #10131821) drop-shadow(0 3px 9px #10131812);
        visibility: hidden; opacity: 0; transform: translateY(-5px);
        transition: opacity 150ms ease, transform 200ms var(--out), visibility 0s 200ms;
      }
      .bar.on { visibility: visible; opacity: 1; transform: none; transition-delay: 0s; }
      @starting-style { .bar.on { opacity: 0; transform: translateY(-5px); } }
      /* Clip only the background so the label and the check keep their proportions. */
      .bar::before { content: ""; position: absolute; inset: 0; background: var(--panel);
        clip-path: inset(0 0 round 17px); transition: clip-path 220ms var(--out); }
      .compact::before { clip-path: inset(0 calc(50% - 17px) round 17px); }
      .face { display: flex; position: relative; align-items: center; min-height: 34px; box-sizing: border-box;
        gap: 6px; padding: 4px 5px 4px 12px; transition: opacity 125ms ease; }
      .on:not(.compact) .face { pointer-events: auto; }
      .compact .face { opacity: 0; }
      .check { position: absolute; inset: 0; margin: auto; color: var(--brand); opacity: 0;
        transform: scale(.85); transition: opacity 125ms ease, transform 180ms var(--out); }
      .check path { stroke-width: 2.6; }
      .compact .check { opacity: 1; transform: none; transition-delay: 125ms; }
      .announce { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
      .badge, button { display: grid; place-items: center; flex: none; color: var(--brand); }
      .badge path, .to path { stroke-width: 2; }
      .on.busy .badge { animation: spin .9s linear infinite; }
      .warn .badge, .error .badge { color: var(--danger); }
      .warn, .error { max-width: min(420px, 100vw - 16px); }
      :is(.warn, .error)::before { clip-path: inset(0 0 round 14px); }
      :is(.warn, .error) .face { padding: 6px 6px 6px 12px; gap: 8px; }
      :is(.warn, .error) .status { padding-block: 2px; font-weight: 400; }
      .status { min-width: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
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
          box-shadow: 0 6px 24px #1013181a, 0 1px 4px #1013180a;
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
        color: var(--muted); cursor: pointer; padding: 0; transition: background 120ms ease, color 120ms ease; }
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
        .bar { --ink: #f6f6f7; --muted: #babac0; --brand: var(--brand-dark); --hover: #ffffff0d; --panel: #2a2a2d; --danger: #ff9a98; }
      }
      @media (prefers-reduced-motion: reduce) {
        .bar, .bar.on, .bar .check { transform: none; transition: none; }
        .bar::before, .face, button, .compact .check { transition: none; }
        .on.busy .badge { animation: none; }
      }`;

    function build() {
      if (host?.isConnected) return;
      host = document.createElement('ot-toast');
      host.setAttribute('data-opentranslate-ignore', '');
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
        const result = await send({ type: 'OT_CHANGE_TARGET', target: code }).catch(() => null);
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
      timer = setTimeout(() => {
        if (!paused()) hide();
      }, view.kind === 'success' ? 850 : 1450);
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
          ? ui.t('{count} 段未完成。{reason}', { count, reason })
          : ui.t('字幕翻译失败。{reason}', { reason });
        // 字幕已按退避时间自动重试。提供服务设置入口，避免清空整段字幕缓存。
        view.action = problem.action === 'reload' ? 'reload'
          : page && kind === 'error' && problem.action !== 'services' && problem.action !== 'access' ? 'retry' : 'services';
      }
      fix.hidden = !view.action;
      if (view.action) fix.textContent = ui.t({ retry: '重试', services: '检查翻译服务', reload: '刷新页面' }[view.action]);
      announce.textContent = label.title = description;
      label.textContent = kind === 'success' ? ui.t('已翻译') : description;
      update();
    }

    async function recover() {
      if (view?.action === 'retry') {
        if (mode === 'error' && !stale) retry();
      } else if (view?.action === 'reload') {
        location.reload();
      } else if (view?.action === 'services') {
        const clicked = view;
        const result = await send({ type: 'OT_OPEN_SETTINGS' }).catch(() => null);
        if (clicked === view && !result?.ok) {
          announce.textContent = label.textContent = ui.t('无法打开设置，请从 Verso 弹窗进入翻译服务。');
        }
      }
    }

    function show(text, kind, page = false) {
      if (window !== top) return;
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
          if (mode === 'translating') present(text, kind, page);
        }, 150);
        return;
      }
      present(text, kind, page);
    }

    function present(text, kind, page) {
      build();
      view = { text, kind, page, count: failed };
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
      if (!box?.matches('.on.busy') || mode !== 'translating') return;
      const full = scope === 'full' && total;
      const value = full && completed ? Math.floor(100 * completed / total) + '%'
        : ui.t(view.text === '正在重试…' ? view.text : '翻译中');
      if (label.textContent !== value) label.textContent = value;
      if (full) label.title = ui.t('已翻译 {done} / {total} 段', { done: completed, total });
    }

    function dismiss() {
      if (view?.page && mode === 'translating') dismissed = true;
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
      host?.remove();
      host = box = null;
    }

    return { show, update, hide, destroy, setThemeColor, setLanguage, clearCaption };
  })();

  // ---------- 视频字幕：YouTube 中文字幕 ----------
  // 优先使用播放器请求过的整条字幕轨，按播放位置提前翻译。直播、轨道迟到或缺段时读取屏幕上的字幕。
  // 仅在能显示当前译文时隐藏原生字幕。
  const subtitles = (() => {
    const isYouTube = () => /(^|\.)youtube\.com$/.test(location.hostname);
    const MAX_CUES = 16;          // 限制密集对话的预译量
    const REFILL_MS = 6000;
    const LOOKAHEAD_MS = 32000;   // 常速每两秒一句，补满 16 句，减少连续播放时的请求次数
    const FONT = '"YouTube Noto", Roboto, Arial, Helvetica, Verdana, sans-serif';
    const CJK = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
    const TAG = /^[[(（【♪].*[\])）】♪]$/;           // [Music]、(Laughter) 这类声音标注，单独成句
    const END = /[.?!。？！…][”"')\]]*$/;             // 句末
    const SPEAKER = /^(?:>>|[-–—]\s|(?:[A-Z][\p{L}'’-]{1,20}|Speaker \d{1,2}|[\p{Script=Han}]{1,6})[:：](?:\s|$))/u;
    const endsSentence = text => END.test(text) && !/\b(?:Mr|Mrs|Ms|Dr|Prof|e\.g|i\.e)\.$/i.test(text);
    const width = text => text.length + (text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)?.length || 0);
    const clause = /[,;:，；、：]$/;
    const trackUrls = new Map();   // 视频 ID -> 播放器请求过的字幕轨地址
    const own = new Set();         // 自己下载字幕产生的请求，不当作播放器换轨
    let offsets = {};              // 控制栏显示 / 隐藏时，原生字幕离播放器底部的距离
    let enabled = false;
    let visible = false;
    let engine = 'google';
    let aiStale = false;
    let generation = 0;            // 换视频、换语言、换翻译服务后，旧请求的结果作废
    let serial = 0;
    let activeId = '';
    let activeKey = '';
    let language = '';
    let activatedButton = null;
    let watchedVideo = null;
    let track = null;
    let attempted = null;          // 每次播放器请求最多跟进一次，即使重试时地址相同也能恢复
    let loading = null;
    let warned = false;
    let captionError = false;
    let live = null;               // 退回模式：读屏幕上的字幕
    let resources = null;          // 监听页面资源请求（字幕轨地址）
    let look = null;               // 从原生字幕取到的样式
    let host, wrap, line, hideSheet, timer = 0;

    const CSS = `
      :host { all: initial; }
      .wrap { position: absolute; left: 0; right: 0; bottom: 2%; z-index: 40; display: flex; justify-content: center; pointer-events: none; }
      .wrap[hidden] { display: none; }
      .text { max-width: min(92%, 22em); text-align: center; text-wrap: balance; overflow-wrap: anywhere; line-height: 1.45; -webkit-font-smoothing: antialiased;
        font-family: var(--font); font-size: var(--size); font-weight: var(--weight, 400); color: var(--color, #fff); text-shadow: var(--shadow, none); }
      .text span { padding: 0 .25em; background: var(--bg, rgba(8, 8, 8, .75)); -webkit-box-decoration-break: clone; box-decoration-break: clone; }`;

    const player = () => (location.pathname.startsWith('/shorts/') &&
      document.querySelector('ytd-reel-video-renderer[is-active] .html5-video-player, ytm-reel-video-renderer[is-active] .html5-video-player')) ||
      document.querySelector('#movie_player') || document.querySelector('.html5-video-player');
    const videoId = () => (location.pathname === '/watch' && new URLSearchParams(location.search).get('v')) ||
      location.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]+)/)?.[1] || '';
    const trackKey = (url) => ['lang', 'kind', 'name', 'tlang'].map((key) => url.searchParams.get(key) || '').join('|');
    const videoContext = () => ({
      title: (document.querySelector('h1.ytd-watch-metadata')?.textContent || document.title.replace(/ - YouTube$/, '')).replace(/\s+/g, ' ').trim().slice(0, 120),
      host: 'youtube.com'
    });

    // 记下播放器请求的字幕轨地址；当前视频换了字幕轨（在播放器里改了语言）就重新载入
    function remember(entries) {
      for (const entry of entries) {
        if (!entry.name.includes('/api/timedtext') || own.delete(entry.name)) continue;
        try {
          const url = new URL(entry.name);
          if (url.origin !== location.origin || url.pathname !== '/api/timedtext') continue;
          const id = url.searchParams.get('v');
          if (!id || !url.searchParams.get('lang')) continue;
          trackUrls.delete(id);
          trackUrls.set(id, url);
          if (trackUrls.size > 24) trackUrls.delete(trackUrls.keys().next().value);
        } catch {}
      }
    }

    // 首次可用时打开一次。不要反复切换 CC，也不因按钮未就绪而永久跳过这个视频。
    function captionsOn(playerEl) {
      const button = playerEl.querySelector('.ytp-subtitles-button');
      if (!button || activatedButton === button || button.disabled ||
        button.getAttribute('aria-disabled') === 'true' || button.style.display === 'none') return;
      const pressed = button.getAttribute('aria-pressed');
      if (pressed !== 'true' && pressed !== 'false') return;
      activatedButton = button;
      if (pressed === 'false') button.click();
    }

    async function load(url) {
      attempted = url;
      const run = generation;
      const controller = new AbortController();
      loading = controller;
      const timeout = setTimeout(() => controller.abort(), 7000);
      try {
        const result = await download(url, controller.signal);
        if (run === generation && videoId() === activeId) {
          track = result;
          tick();
        }
      } catch {
        // 空响应、超时和直播都可以继续用读屏字幕
      } finally {
        clearTimeout(timeout);
        if (loading === controller) loading = null;
      }
    }

    async function download(url, signal) {
      const address = new URL(url.href);
      address.searchParams.set('fmt', 'json3');
      address.searchParams.delete('tlang'); // YouTube 自带的自动翻译：取原文，由我们来翻
      own.add(address.href);
      if (own.size > 24) own.delete(own.values().next().value);
      const response = await fetch(address.href, { credentials: 'same-origin', signal });
      const body = response.ok ? await response.text() : '';
      const data = body ? JSON.parse(body) : null;
      if (!Array.isArray(data?.events)) throw new Error('字幕为空');
      const cues = address.searchParams.get('kind') === 'asr' ? fromWords(data.events) : fromLines(data.events);
      if (!cues.length) throw new Error('字幕为空');
      return build(cues);
    }

    function build(cues) {
      return { cues, prefetchAfter: 0, jobs: new Map(), latency: 0 };
    }

    // 人工字幕：一条常是半句话，按句末标点合并成整句（不超过约两行中文、7 秒）
    function fromLines(events) {
      const lines = events.filter((event) => event.segs && Number.isFinite(event.tStartMs)).map((event) => ({
        start: event.tStartMs,
        end: event.tStartMs + (event.dDurationMs || 0),
        text: event.segs.map((seg) => seg.utf8 || '').join('').replace(/\s+/g, ' ').trim()
      })).filter((item) => item.text).sort((a, b) => a.start - b.start);
      const cues = [];
      for (const [index, item] of lines.entries()) {
        if (item.end <= item.start) {
          const next = lines[index + 1]?.start;
          item.end = next > item.start ? Math.min(next, item.start + 5000) : item.start + 2500;
        }
        const last = cues.at(-1);
        if (last && (last.start === item.start || (!endsSentence(last.text) && !TAG.test(last.text) && !TAG.test(item.text)
          && !SPEAKER.test(item.text) && item.start - last.end < 1500 && width(last.text) + width(item.text) <= 84
          && !(width(last.text) >= 40 && clause.test(last.text)) && item.end - last.start <= 7000))) {
          last.text += ` ${item.text}`;
          last.end = Math.max(last.end, item.end);
        } else {
          cues.push({ ...item });
        }
      }
      return cues;
    }

    // 自动字幕保留问答、换人和明显停顿的时间边界，避免把下一句提前显示。
    function fromWords(events) {
      const words = [];
      for (const event of events) {
        // aAppend 既可能是换行，也可能带有补充词，按实际文字过滤
        if (!event.segs || !Number.isFinite(event.tStartMs)) continue;
        event.segs.forEach((seg, index) => {
          const text = (seg.utf8 || '').replace(/\n/g, ' ');
          if (text.trim()) words.push({ at: event.tStartMs + (seg.tOffsetMs || 0), text: index === 0 ? ` ${text.trim()}` : text });
        });
      }
      words.sort((a, b) => a.at - b.at);
      const groups = [];
      let current = null;
      for (const word of words) {
        const gap = current ? word.at - current.last : 0;
        const size = current?.width || 0;
        const next = width(word.text);
        if (!current || (word.at > current.last && (TAG.test(word.text.trim()) || SPEAKER.test(word.text.trimStart()) ||
          TAG.test(current.text.trimEnd()) || endsSentence(current.text.trimEnd()) ||
          gap > 900 || size + next > 80 || word.at - current.start >= 6500 ||
          (size >= 40 && (gap > 280 || clause.test(current.text.trimEnd())))))) {
          if (current) groups.push(current);
          current = { start: word.at, last: word.at, text: word.text.trim(), width: next };
        } else {
          current.text += word.text;
          current.width += next;
          current.last = word.at;
        }
      }
      if (current) groups.push(current);
      return groups.map((group, index) => ({
        start: group.start,
        end: Math.min(groups[index + 1]?.start ?? Infinity, group.last + 2200),
        text: group.text.replace(/\s+/g, ' ').trim()
      }));
    }

    function findCue(cues, time) {
      let low = 0;
      let high = cues.length - 1;
      let found = -1;
      while (low <= high) {
        const middle = (low + high) >> 1;
        if (cues[middle].start <= time) { found = middle; low = middle + 1; } else high = middle - 1;
      }
      return found;
    }

    // 简体中文不用逗号和句号，改为一个空格；繁体中文只去掉句末的
    function polish(text) {
      let value = text.replace(/\s+/g, ' ').trim();
      if (language === 'zh-CN') value = value.replace(/[，。]+/gu, ' ').replace(/(^|\s)呃+(?=\s|$)/gu, ' '); // “呃”是口头语，不上字幕
      return value.replace(/[\s，。、]+$/u, '').replace(/ {2,}/g, ' ').trim();
    }

    function schedule(video, time, index) {
      const { cues, prefetchAfter, jobs, latency } = track;
      const now = Date.now();
      // 暂停或失败冷却时只翻当下这一句。播放时按实际可观看秒数补足缓冲。
      const rate = video.paused || video.ended || aiStale || now < prefetchAfter ? 0 : (video.playbackRate ?? 1);
      const needed = cue => cue.tr === undefined && !cue.pending && (cue.retryAt ?? 0) <= now;
      let first = index;
      while (first < cues.length && !needed(cues[first])) {
        if (!rate || first - index >= MAX_CUES / 2) return;
        first += 1;
      }
      // 慢连接提前补下一批，仍遵守 16 句上限和暂停限制，首批不随网络延迟变大。
      const lead = Math.max(REFILL_MS, Math.min(10000, latency * 2));
      if (!cues[first] || cues[first].start > time + lead * rate) return;
      // 首次播放或快进先发短批，给当前句保留一个额外并发位。续播仅批量补齐缺口。
      const urgent = cues[first].start <= time;
      if (jobs.size >= (urgent ? 3 : 2)) return;
      const until = time + (urgent ? REFILL_MS : LOOKAHEAD_MS) * rate;
      let end = first + 1;
      const limit = Math.min(index + MAX_CUES, cues.length);
      while (!cues[first].retried && end < limit && cues[end].start < until && needed(cues[end])) end++;
      translateChunk(track, cues.slice(first, end), cues[first - 1]);
    }

    function notify(error, notice) {
      if (!visible) return;
      if (error) {
        if (!captionError) toast.show(error, 'error');
        captionError = true;
      } else {
        if (captionError) toast.clearCaption();
        captionError = false;
        if (notice && !warned) {
          warned = true;
          toast.show(notice, 'warn');
        }
      }
    }

    function translateChunk(current, part, previous) {
      const run = generation;
      const requestId = ++serial;
      const started = Date.now();
      for (const cue of part) cue.pending = true;
      current.jobs.set(requestId, part);
      const context = videoContext();
      if (engine === 'ai' && (previous?.pending || previous?.tr) && part[0].start - previous.end < 1500) {
        context.previous = previous.text.slice(-120);
      }
      Promise.resolve(send({ type: 'OT_TRANSLATE_TEXTS', requestId, target: language, engine, kind: 'subtitle', context, texts: part.map((cue) => escapeHTML(cue.text)) }))
        .then((response) => {
          if (run !== generation || !current.jobs.has(requestId)) return;
          if (response?.error) throw new Error(response.error);
          if (response?.translations?.length !== part.length) throw new Error('翻译服务连接中断');
          const elapsed = Date.now() - started;
          current.latency = current.latency ? (current.latency * 2 + elapsed) / 3 : elapsed;
          part.forEach((cue, index) => {
            const text = polish(decodeHTML(response.translations[index] || ''));
            if (text || cue.retried) cue.tr = text;
            else {
              cue.retried = true;
              cue.retryAt = Date.now() + 1000;
            }
          });
          if (part.some(cue => cue.tr)) notify('', response.notice);
          else if (part.every(cue => cue.tr === '')) notify('翻译服务未返回完整译文，请重试');
        })
        .catch((error) => {
          if (run !== generation || !current.jobs.has(requestId)) return;
          current.prefetchAfter = Date.now() + 5000;
          for (const cue of part) {
            if (cue.retried) cue.tr = '';
            else cue.retryAt = current.prefetchAfter;
          }
          notify(error.message);
        })
        .finally(() => {
          if (!current.jobs.delete(requestId)) return;
          for (const cue of part) cue.pending = false;
          if (track === current && part.includes(current.wanted) && current.wanted.tr !== undefined) tick(false);
        });
    }

    // ----- 退回模式：读取播放器正在显示的字幕 -----
    function startLive(cache = new Map()) {
      live = { cache, pending: new Map(), last: '', changedAt: 0, nextRequest: 0, latest: null };
    }

    function readCaptions(playerEl) {
      const container = playerEl.querySelector('.ytp-caption-window-container');
      if (!container) return { text: '', rollup: false };
      const lines = [...container.querySelectorAll('.caption-visual-line')];
      const raw = lines.length ? lines.map((item) => item.textContent).join(' ') : container.textContent;
      return { text: raw.replace(/\s+/g, ' ').trim(), rollup: Boolean(container.querySelector('.ytp-caption-window-rollup')) };
    }

    async function translateLive(state, text, key) {
      const requestedAt = Date.now();
      const requestId = ++serial;
      state.pending.set(key, requestId);
      try {
        const context = videoContext();
        if (state.previous) context.previous = state.previous;
        const response = await send({ type: 'OT_TRANSLATE_TEXTS', requestId, target: language, engine, kind: 'subtitle', context, texts: [escapeHTML(text)] });
        if (live !== state) return;
        if (response?.error) throw new Error(response.error);
        const tr = polish(decodeHTML(response?.translations?.[0] || ''));
        if (!tr) {
          if (state.key !== key) return;
          state.empty = (state.empty || 0) + 1;
          state.retryAt = Date.now() + 1500;
          if (state.empty >= 2) notify('翻译服务未返回完整译文，请重试');
          return;
        }
        notify('', response.notice);
        state.cache.set(key, tr);
        if (!state.latest || requestedAt > state.latest.requestedAt) state.latest = { text, tr, requestedAt };
        while (state.cache.size > 400) state.cache.delete(state.cache.keys().next().value);
      } catch (error) {
        if (live !== state) return;
        state.nextRequest = Date.now() + 3000;
        notify(error.message);
      } finally {
        state.pending.delete(key);
      }
    }

    // 滚动字幕即使连续更新也定期取样，避免永远等不到停顿。只沿用仍在画面里的前半句。
    function liveText(playerEl, request = true, nativeChinese = false) {
      const { text, rollup } = readCaptions(playerEl);
      const now = Date.now();
      if (aiStale && !track && text && text !== live.last) {
        startLive();
        aiStale = false;
      }
      if (text !== live.last) {
        live.previous = engine === 'ai' && !rollup && live.last && now - live.seenAt < 1500 &&
          (live.cache.has(live.key) || live.pending.has(live.key)) ? live.last.slice(-120) : '';
        live.key = live.previous ? live.previous + '\0' + text : text;
        live.last = text;
        live.changedAt = now;
        live.empty = live.retryAt = 0;
      }
      live.seenAt = now;
      if (!text || (nativeChinese && /\p{Script=Han}/u.test(text)) || !/\p{L}/u.test(text.replace(/\p{Script=Han}/gu, ''))) return '';
      if (live.cache.has(live.key)) return live.cache.get(live.key);
      if (request && live.empty < 2 && now >= live.retryAt && now >= live.nextRequest && live.pending.size < 2 && !live.pending.has(live.key) &&
        (!rollup || now - live.changedAt >= 200 || now - live.nextRequest >= 250)) {
        live.nextRequest = now + (rollup ? 650 : 0);
        translateLive(live, text, live.key);
      }
      const recent = live.latest;
      if (!rollup || !recent || now - recent.requestedAt >= 3000) return '';
      // 滚动换行后，原来的第一行可能离开画面，末尾几个词仍在下一行开头。
      const tail = recent.text.split(' ').slice(-4).join(' ');
      return text.includes(recent.text) || (tail.length >= 12 && text.includes(tail)) ? recent.tr : '';
    }

    // ----- 显示 -----
    function hideNative(on) {
      try {
        if (!on && !hideSheet) return;
        if (!hideSheet) {
          hideSheet = new CSSStyleSheet();
          hideSheet.replaceSync(':is(#movie_player, .html5-video-player):has(> ot-subtitles) .ytp-caption-window-container { opacity: 0 !important; }');
        }
        if (on === document.adoptedStyleSheets.includes(hideSheet)) return;
        document.adoptedStyleSheets = on ? [...document.adoptedStyleSheets, hideSheet] : document.adoptedStyleSheets.filter((item) => item !== hideSheet);
      } catch {}
    }

    function mount(playerEl) {
      if (host?.isConnected && host.parentElement === playerEl) return true;
      host?.remove();
      host = document.createElement('ot-subtitles');
      host.setAttribute('data-opentranslate-ignore', '');
      const root = host.attachShadow({ mode: 'closed' });
      try {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(CSS);
        root.adoptedStyleSheets = [sheet];
      } catch {
        const style = document.createElement('style');
        style.textContent = CSS;
        root.append(style);
      }
      wrap = document.createElement('div');
      wrap.className = 'wrap';
      wrap.hidden = true;
      const text = document.createElement('div');
      text.className = 'text';
      line = document.createElement('span');
      text.append(line);
      wrap.append(text);
      root.append(wrap);
      flushPageMutations();
      playerEl.append(host);
      observer.takeRecords();
      return true;
    }

    // 字体、字号、颜色、底色、位置跟随原生字幕（含用户在 YouTube 里改过的字幕样式）
    function follow(playerEl) {
      const height = playerEl.clientHeight || 360;
      const segment = playerEl.querySelector('.ytp-caption-segment');
      if (segment) {
        const style = getComputedStyle(segment);
        look = {
          font: style.fontFamily.replace(/,\s*sans-serif\s*$/i, ''),
          ratio: parseFloat(style.fontSize) / height,
          color: style.color,
          bg: style.backgroundColor,
          weight: style.fontWeight,
          shadow: style.textShadow
        };
      }
      wrap.style.setProperty('--font', `${look?.font || FONT}, ${CJK}`);
      wrap.style.setProperty('--size', `${Math.max(14, Math.round((look?.ratio || 16 / 360) * height))}px`);
      if (look) {
        wrap.style.setProperty('--color', look.color);
        wrap.style.setProperty('--bg', look.bg);
        wrap.style.setProperty('--weight', look.weight);
        wrap.style.setProperty('--shadow', look.shadow);
      }
      const controls = !playerEl.classList.contains('ytp-autohide');
      const native = playerEl.querySelector('.caption-window');
      if (native) {
        const box = native.getBoundingClientRect();
        if (box.height) offsets[controls] = Math.max(0, Math.round(playerEl.getBoundingClientRect().bottom - box.bottom));
      }
      const bottom = Math.min(height * .8, offsets[controls] ?? Math.round(height * 0.02) + (controls ? 61 : 0));
      const before = parseFloat(wrap.style.bottom) || 0;
      if (bottom !== before) {
        wrap.style.transition = reducedMotion?.matches ? 'none'
          : bottom > before ? 'bottom .25s cubic-bezier(0, 0, .2, 1)' : 'bottom .1s cubic-bezier(.4, 0, 1, 1)';
        wrap.style.bottom = `${bottom}px`;
      }
    }

    function render(text) {
      hideNative(Boolean(text));
      if (!line) return;
      if (line.textContent !== text) line.textContent = text;
      if (wrap.hidden !== !text) wrap.hidden = !text;
    }

    function seeked() {
      for (const requestId of live.pending.values()) send({ type: 'OT_CANCEL', kind: 'subtitle', requestId }).catch(() => {});
      startLive(live.cache);
      tick(true, true);
    }

    function watchVideo(video) {
      if (watchedVideo === video) return;
      watchedVideo?.removeEventListener?.('seeked', seeked);
      watchedVideo = video;
      watchedVideo?.addEventListener?.('seeked', seeked);
    }

    function tick(prefetch = true, seek = false) {
      if (!visible) return;
      if (document.hidden) return render('');
      const id = videoId();
      const url = trackUrls.get(id);
      const key = url ? trackKey(url) : '';
      if (id !== activeId || (activeKey && key !== activeKey)) {
        if (id !== activeId) {
          activatedButton = null;
          look = null;
          offsets = {};
        }
        reset(true);
      } else if (language !== subtitleTarget()) reset();
      activeId = id;
      activeKey = key;

      // 站内跳转、Shorts 滑动不一定发 yt-navigate-finish。每轮校验当前地址和活动播放器。
      const playerEl = id ? player() : null;
      const video = playerEl?.querySelector('video');
      watchVideo(video);
      if (!video || video.seeking || playerEl.classList.contains('ad-showing')) return render('');
      mount(playerEl);
      captionsOn(playerEl);

      // 原生中文轨无需整轨翻译，若其中有完整外语字幕，仍可通过读屏补译。
      const nativeChinese = /^zh\b/i.test(url?.searchParams.get('tlang') || url?.searchParams.get('lang') || '');
      if (url && !nativeChinese && !track && !loading && attempted !== url &&
        !url.searchParams.has('seq') && !url.searchParams.has('sq')) load(url);
      let text = '';
      let source = 'live';
      if (track) {
        const time = video.currentTime * 1000;
        const index = findCue(track.cues, time);
        if (aiStale && track.wanted !== track.cues[index]) reset();
        const cue = track.cues[index];
        if (seek || Math.abs(time - track.lastTime) > 2500) {
          // 保留覆盖新位置的在途请求。其余任务立即让出名额，迟到的回包不能改写新任务。
          for (const [requestId, part] of track.jobs) {
            if (part.includes(cue) || (!video.paused && part[0].start > time && part[0].start - time <= REFILL_MS)) continue;
            track.jobs.delete(requestId);
            for (const item of part) item.pending = false;
            send({ type: 'OT_CANCEL', kind: 'subtitle', requestId }).catch(() => {});
          }
        }
        track.lastTime = time;
        // 播放中相邻字幕之间不足两帧轮询的空隙，延续上一句，暂停时严格按时间轴。
        const next = track.cues[index + 1];
        const current = cue && (time < cue.end || (!video.paused && cue.tr && next && next.start - cue.end <= 160));
        // 整轨迟到时，只让接管瞬间的这一句复用读屏 AI 结果，避免后续同文异义。
        if (current && !Object.hasOwn(track, 'wanted') && cue.text === live.last) cue.liveKey = live.key;
        track.wanted = cue;
        const key = current && (engine === 'ai' ? cue.liveKey : cue.text);
        if (key && cue.tr === undefined && live.cache.has(key)) cue.tr = live.cache.get(key);
        if (prefetch) schedule(video, time, current && !live.pending.has(key) ? index : index + 1);
        if (current) {
          source = 'track';
          if (cue.tr) text = cue.tr;
          else if (key || cue.tr !== undefined) text = liveText(playerEl, false);
        }
      }
      if (source === 'live') text = liveText(playerEl, !loading || !video.paused, nativeChinese);
      if (host.dataset.source !== source) host.dataset.source = source;
      if (text) follow(playerEl);
      render(text);
    }

    function reset(sourceChanged = false) {
      generation += 1;
      if (track?.jobs.size || live?.pending.size) send({ type: 'OT_CANCEL', kind: 'subtitle' }).catch(() => {});
      language = subtitleTarget();
      aiStale = false;
      if (warned || captionError) toast.clearCaption(true);
      captionError = false;
      warned = false;
      loading?.abort();
      loading = null;
      attempted = null;
      // 换服务或目标语言时可复用原始字幕。每次新建翻译任务，旧请求不会占用新视频的并发数。
      track = !sourceChanged && track ? build(track.cues.map(({ start, end, text }) => ({ start, end, text }))) : null;
      startLive();
      render('');
    }

    function show() {
      if (!enabled || visible) return;
      visible = true;
      if (!resources) {
        resources = new PerformanceObserver((list) => remember(list.getEntries()));
        try { resources.observe({ type: 'resource', buffered: true }); } catch {}
      }
      timer = setInterval(tick, 100);
      tick();
    }

    // 查看原文时只暂停渲染和预译。恢复时 tick 会先校验视频和轨道，再复用已有译文。
    function pause() {
      if (!visible) return;
      visible = false;
      watchVideo(null);
      clearInterval(timer);
      timer = 0;
      render('');
      host?.remove();
      host = wrap = line = null;
    }

    function hide() {
      if (!enabled) return;
      pause();
      reset(true);
      activatedButton = null;
      resources?.disconnect();
      resources = null;
      enabled = false;
    }

    return {
      player,
      isVisible: () => visible,
      start(options = {}) {
        if (!isYouTube() || window !== top) return;
        const nextEngine = options.subtitleEngine || engine;
        const changed = !enabled || aiStale || language !== subtitleTarget() || nextEngine !== engine;
        enabled = true;
        engine = nextEngine;
        if (changed) reset();
        if (!visible && !options.paused) show();
      },
      setEngine(value, aiChanged = false) {
        // 编辑术语或模型时不反复翻译暂停画面，等下一句或主动开启时生效。
        if (aiChanged && engine === 'ai' && enabled) aiStale = true;
        if (!value || value === engine) return;
        engine = value;
        if (enabled) reset();
      },
      pause,
      hide,
      destroy: hide
    };
  })();

  // 其他站点的字幕只在用户主动开启后随本页译文一起恢复。
  let videoActive = false;
  let videoAllowed = false;
  let videoEngine = 'google';
  let videoLanguage = '';
  let videoWarned = false;
  let videoGeneration = 0;
  const videoTracks = /(^|\.)youtube\.com$/.test(location.hostname) ? null : OTVideoTracks({
    async translate(texts) {
      const generation = videoGeneration;
      const result = await send({
        type: 'OT_TRANSLATE_TEXTS', kind: 'subtitle', engine: videoEngine, target: videoLanguage,
        context: { host: location.hostname }, texts: texts.map(escapeHTML)
      });
      if (result?.error || result?.translations?.length !== texts.length) throw new Error(result?.error || '翻译服务连接中断');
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
      if (videoActive) send({ type: 'OT_CANCEL', kind: 'subtitle' }).catch(() => {});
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
    if (stale || options.target !== target || (options.engine && options.engine !== pageEngine)) {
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
    pageEngine = options.engine || pageEngine;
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
      warmup = true;
      clearTimeout(warmupTimer);
      warmupTimer = setTimeout(() => { warmup = false; schedulePump(); }, 400);
    }
    schedulePump();
    if (!firstScan) paintAll();
    report('正在翻译可见内容', true);
    toast.show('翻译中', 'busy', true);
    youtubeSwitch?.resume(options);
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
    for (const mutation of mutations) {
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
          const unit = node.localName === 'ot-tr' && unitOfTranslation.get(node);
          if (unit && unit.tr === node) repaintQueue.add(unit); // 页面重渲染删掉了译文，补回
          else if (!node.isConnected) {
            removed = true;
            releaseSubtree(node, true);
          }
        }
      }
    }
    // 列表可能保留正文节点却整体替换标题。先读新标题，不等待下一轮延迟扫描。
    if (headingChanged || (removed && mainHeading && !mainHeading.isConnected)) {
      const heading = document.querySelector('h1');
      if (heading) scanRoot(heading);
      contextDirty = true;
    }
    if (touched.size || contextDirty) commitTouched();
    if (repaintQueue.size) scheduleRepaint();
    if (pendingRoots.size && !scanTimer) scanTimer = setTimeout(scanPending, 250);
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
    subtitles.destroy();
    videoTracks?.destroy();
    try { chrome.storage.onChanged.removeListener(onStorage); } catch {}
    try { youtubeSwitch?.destroy(); } catch {}
    mode = 'idle';
    try { chrome.runtime.onMessage.removeListener(onMessage); } catch {}
    if (globalThis.__openTranslate?.shutdown === shutdown) delete globalThis.__openTranslate;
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
    const aiChanged = ['aiModel', 'aiBase', 'aiKey', 'glossary', 'googleFallback'].some(key => key in changes);
    const preset = changes.useRecommendedGlossary;
    const presetChanged = preset && (preset.oldValue === false) !== (preset.newValue === false);
    const pageAIChanged = aiChanged || (presetChanged && target === 'zh-CN');
    const engine = changes.engine ? changes.engine.newValue || 'google' : pageEngine;
    // 保留现有视图，停止旧队列。只有下次主动翻译，才把网页发给新服务。
    if (!stale && mode !== 'idle' && (engine !== pageEngine || (engine === 'ai' && pageAIChanged))) {
      stale = true;
      stopPageRequests();
      toast.hide();
      report('翻译设置已更改', true);
    }
    pageEngine = engine;
    if (mode === 'idle' && changes.target?.newValue) target = changes.target.newValue;
    const subtitleEngine = changes.subtitleEngine && (changes.subtitleEngine.newValue || 'google');
    const subtitleAIChanged = aiChanged || (presetChanged && subtitleTarget() === 'zh-CN');
    if (subtitleEngine || subtitleAIChanged) subtitles.setEngine(subtitleEngine, subtitleAIChanged);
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
      case 'OT_SUBTITLES':
        if (mode === 'idle') target = request.target;
        if (youtubeSwitch) youtubeSwitch.set(request.enabled, request.subtitleEngine);
        else {
          videoAllowed = request.enabled === true;
          setVideo(videoAllowed, request.subtitleEngine);
          toast.show(videoAllowed ? '已开启中文字幕' : '已关闭中文字幕', 'done');
        }
        reply({ ok: true });
        break;
      case 'OT_TRANSLATE':
        if (!stale && mode === 'error' && request.target === target && (!request.engine || request.engine === pageEngine)) retry();
        else start(request);
        reply({ ok: true });
        break;
      case 'OT_SET_MODE':
        if (request.mode === 'original') showOriginal();
        else showTranslation();
        reply({ ok: true });
        break;
      case 'OT_STATUS':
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
      if (videoActive || subtitles.isVisible()) send({ type: 'OT_CANCEL', kind: 'subtitle' }).catch(() => {});
    }
    if (mode !== 'idle' && window !== top) send({ type: 'OT_PROGRESS', state: { ...state(), mode: 'idle' } })?.catch(() => {});
  }
  addEventListener('pagehide', pageHidden);

  // ---------- YouTube 播放器里的 Verso 按钮：单独开关中文字幕，记住开关状态 ----------
  const youtubeSwitch = (() => {
    if (!/(^|\.)youtube\.com$/.test(location.hostname) || window !== top) return null;
    let on = false;
    let engine = 'google';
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
        send({ type: 'OT_TOOLBAR_SURFACE', dark }).catch(() => {});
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
      icon.style.opacity = visible ? '1' : '.62';
      icon.style.transition = reducedMotion?.matches ? 'none' : 'opacity 150ms ease';
    }

    function build() {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'ytp-button';
      button.setAttribute('data-opentranslate-ignore', '');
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
        node.getAttribute('data-opentranslate-ignore') != null &&
        (node.getAttribute('data-verso-captions') != null || node.getAttribute('aria-label') === 'Verso 中文字幕'));
      for (const node of previous) node.style.display = 'none';
      const before = previous[0] || cc;
      if (button.nextElementSibling === before) return;
      cc.parentElement.insertBefore(button, before);
      render();
    }

    function set(value, subtitleEngine) {
      on = value === true;
      if (subtitleEngine) engine = subtitleEngine;
      chrome.storage.local.set({ subtitleOn: on }).catch(() => {});
      if (pending) {
        pending.subtitleOn = on;
        if (subtitleEngine) pending.subtitleEngine = subtitleEngine;
        pending.paused = false;
      } else if (on) {
        if (!target) target = defaultTarget();
        subtitles.start({ subtitleEngine: engine });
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
      on = settings.subtitleOn === true;
      engine = settings.subtitleEngine || engine;
      if (!target) target = settings.target || defaultTarget();
      if (on && !settings.paused) subtitles.start({ subtitleEngine: engine });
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
      if (changes.subtitleEngine) engine = changes.subtitleEngine.newValue || 'google';
      if (changes.target?.newValue && mode === 'idle') target = changes.target.newValue;
      if (changes.subtitleOn && on !== (changes.subtitleOn.newValue === true)) {
        on = changes.subtitleOn.newValue === true;
        if (on) subtitles.start({ subtitleEngine: engine, paused: mode === 'original' });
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
      resume({ subtitleEngine } = {}) {
        if (pending) {
          pending.paused = false;
          if (subtitleEngine) pending.subtitleEngine = subtitleEngine;
          return;
        }
        if (subtitleEngine) engine = subtitleEngine;
        if (on) subtitles.start({ subtitleEngine: engine });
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

  globalThis.__openTranslate = {
    alive(version) {
      try {
        return version === VERSION && Boolean(chrome.runtime?.id);
      } catch {
        return false;
      }
    },
    shutdown
  };
})();
