// One codec for webpage runs, inline links and caption text. No HTML is evaluated.
(() => {
  // The popup can load just this file in a document with no active translation.
  if (globalThis.VersoSegments?.estimate) return;
  const SEGMENT_CHARS = 4000;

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

  // 译文语序与原文不同（如 “Posted 3 hours ago” → “3 小时前发布”）：
  // 不含链接/代码时按译文顺序依次写回，读起来通顺；否则按标记对位，保证链接文字正确
  function mapParts(parts, html) {
    const parsed = VersoInline(html, parts.length);
    if (!parsed) return null;
    const { order } = parsed;
    const values = parsed.values.map(decodeHTML);
    const reordered = order.some((id, index) => index > 0 && id < order[index - 1]);
    let inPlace = values;
    if (reordered && !parts.some((part) => part.record.keep || part.record.node?.parentElement?.closest('a,button,label,b,strong,em,i,mark,s'))) {
      inPlace = order.map((id) => values[id]);
    }
    return { inPlace, values, order };
  }

  // One set of filters for the translator and the on-demand, read-only count.
  const BLOCK = new Set(['body', 'title', 'address', 'article', 'aside', 'blockquote', 'button', 'caption', 'dd', 'details', 'dialog', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'label', 'legend', 'li', 'main', 'menu', 'nav', 'ol', 'p', 'section', 'summary', 'table', 'td', 'th', 'tr', 'ul']);
  const SKIP = new Set(['script', 'style', 'noscript', 'template', 'pre', 'textarea', 'input', 'select', 'option', 'svg', 'math', 'canvas', 'video', 'audio', 'iframe', 'object', 'embed', 'head', 'verso-tr', 'verso-toast', 'verso-subtitles']);
  const KEEP = new Set(['code', 'kbd', 'samp', 'var', 'tt']); // 行内代码：随句发送作上下文，但不改写
  const ATTRS = ['placeholder', 'title', 'alt', 'value'];
  const LETTER = /\p{L}/u;

  const field = (el) => el.localName === 'input' || el.localName === 'textarea';
  function ignored(el, allowField = false) {
    if (el.hidden || el.isContentEditable || el.getAttribute('aria-hidden') === 'true') return true;
    if (SKIP.has(el.localName) && !(allowField && field(el))) return true;
    if (el.hasAttribute('data-verso-ignore') || globalThis.VersoPlayer?.owned.has(el)) return true;
    if (el.matches('.ytp-caption-window-container, .vjs-text-track-display, .plyr__captions, .shaka-text-container')) return true;
    // 不少站点为防 Google 翻译破坏页面而给 <html>/<body> 加 translate="no"，这里只尊重局部标记
    if (el !== document.documentElement && el !== document.body && (el.getAttribute('translate') === 'no' || el.classList?.contains('notranslate'))) return true;
    const editable = el.getAttribute('contenteditable');
    return editable !== null && editable !== 'false';
  }

  function parentOf(node) {
    return node.parentElement || node.parentNode?.host || null;
  }

  function alreadyTarget(text, target, traditionalPage) {
    if (target === 'zh-CN' && /[體譯網頁讀開關學語應該與這個]/.test(text)) return false;
    if (target === 'zh-TW' && /[体译网页读开关学语应该与这个]/.test(text)) return false;
    if (target === 'zh-CN' || target === 'zh-TW') return (target === 'zh-TW') === traditionalPage && !/(?!\p{Script=Han})\p{L}/u.test(text);
    if (target === 'ja') return /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) && !/(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])\p{L}/u.test(text);
    if (target === 'ko') return /\p{Script=Hangul}/u.test(text) && !/(?![\p{Script=Hangul}\p{Script=Han}])\p{L}/u.test(text);
    return false;
  }

  function attributeAllowed(el, name) {
    if (name === 'value') return el.localName === 'input' && /^(button|reset|submit)$/i.test(el.type) && !el.hasAttribute('name');
    if (name === 'alt') return /^(img|area|input)$/.test(el.localName);
    return true;
  }

  function allowedMetadata(el) {
    return el && !ignored(el) && !ignored(document.documentElement) &&
      !document.head?.matches('[hidden],[aria-hidden="true"],[data-verso-ignore],[translate="no"],.notranslate,[contenteditable]:not([contenteditable="false"])');
  }

  function visible(el) {
    if (!el.checkVisibility) return true;
    if (el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })) return true;
    // display:contents has no box of its own. Check its containing box instead.
    return getComputedStyle(el).display === 'contents' &&
      !!parentOf(el)?.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true });
  }

  // Standalone addresses and handles have no prose to translate. Keep them
  // in mixed paragraphs so bilingual text preserves the original inline link.
  const address = /^(?:https?:\/\/[^\s<>]+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|@\w+(?:\s+@\w+)*)$/i;
  const eligible = (text, keep) => !keep && LETTER.test(text) && !address.test(text.trim());

  const nearMargin = 800;
  const nearRootMargin = nearMargin + 'px 0px';
  // Normal translation walks synchronously. A preview yields between slices so
  // a large article cannot hold up scrolling or a subsequent Translate click.
  function scan(stack, visitor, limit = Infinity) {
    while (stack.length && limit-- > 0) {
      let keep = stack.pop();
      let block = stack.pop();
      const node = stack.pop();
      if (node.nodeType === 3) {
        visitor.addText(node, block, keep);
        continue;
      }
      if (node.nodeType === 1) {
        if (node.localName === 'verso-tr') {
          visitor.translation?.(node);
          continue;
        }
        if (ignored(node, true)) continue;
        if (BLOCK.has(node.localName)) {
          block = node;
          keep = false;
        } else if (KEEP.has(node.localName)) {
          keep = true;
        }
        const tracked = visitor.attrUnits?.get(node);
        for (const name of ATTRS) if (node.hasAttribute(name) || tracked?.has(name)) visitor.syncAttribute(node, name);
        if (field(node)) continue;
      }
      const children = node.childNodes;
      for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index], block, keep);
      if (node.nodeType === 1) visitor.trackHost?.(node);
      if (node.shadowRoot) {
        visitor.watch?.(node.shadowRoot);
        const shadow = node.shadowRoot.childNodes;
        for (let index = shadow.length - 1; index >= 0; index -= 1) stack.push(shadow[index], block, keep);
      }
    }
  }

  // Count original code points, without the markup introduced for translation.
  function sourceLength(text) {
    const core = text.trim();
    if (!/[\uD800-\uDBFF]/.test(core)) return core.length;
    let size = 0;
    for (let i = 0; i < core.length; size++) i += core.codePointAt(i) > 0xffff ? 2 : 1;
    return size;
  }

  // Coordinates in an iframe are local to its own window. The queue uses the
  // top-level viewport and clipping ancestors, even across origins. Observe only
  // nearby candidates during this explicit preview, never the whole page twice.
  function countEmbeddedNearby(candidates, result) {
    return new Promise(resolve => {
      const observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          const item = candidates.get(entry.target);
          if (!item) continue;
          candidates.delete(entry.target);
          if (entry.isIntersecting) {
            result.nearby += item.sections;
            result.nearbyChars += item.chars;
          }
        }
        if (!candidates.size) finish();
      }, { rootMargin: nearRootMargin });
      function finish() {
        observer.disconnect();
        clearTimeout(timer);
        // A background tab may not get its first observation. Keep the local
        // total but omit the nearby estimate until the viewport can be read.
        if (candidates.size) result.nearbyUnknown = true;
        resolve();
      }
      const timer = setTimeout(finish, 180);
      for (const el of candidates.keys()) observer.observe(el);
    });
  }

  let previewId = 0;
  async function estimate(target) {
    const id = ++previewId;
    const active = () => {
      if (globalThis.__verso?.needsRefresh) return true;
      const state = globalThis.__verso?.status?.();
      return state && (state.needsRefresh || state.mode !== 'idle');
    };
    if (active()) return { active: true };
    const traditional = /^zh-(tw|hk|mo|hant)/i.test(document.documentElement.lang);
    const skip = text => alreadyTarget(text, target, traditional);
    const result = { total: 0, sourceChars: 0, nearby: 0, nearbyChars: 0, partial: false, embeds: window.length };
    const blocks = new WeakMap();
    const candidates = window === top ? null : new Map();
    function nearby(el) {
      if (el.localName === 'title') return el;
      const rect = el.getBoundingClientRect();
      return rect.bottom > -nearMargin && rect.top < innerHeight + nearMargin &&
        rect.right > 0 && rect.left < innerWidth ? el : null;
    }
    function count(sections, chars, anchor) {
      result.total += sections;
      result.sourceChars += chars;
      if (!anchor) return;
      if (candidates && anchor.localName !== 'title') {
        const item = candidates.get(anchor) || { sections: 0, chars: 0 };
        item.sections += sections;
        item.chars += chars;
        if (item.sections) candidates.set(anchor, item);
        else candidates.delete(anchor);
      } else {
        result.nearby += sections;
        result.nearbyChars += chars;
      }
    }
    const visitor = {
      addText(node, block, keep) {
        if (!block || !node.isConnected) return;
        const text = node.data;
        if (!text.trim() || (!keep && LETTER.test(text) && skip(text))) return;
        let unit = blocks.get(block);
        if (!unit) {
          unit = { chars: 0 };
          blocks.set(block, unit);
        }
        if (unit.hidden) return;
        const el = parentOf(node);
        if (el.localName === 'title' ? !allowedMetadata(el)
          : (el.localName === 'details' && !el.open) || !visible(el)) {
          // The translator skips the whole unit if a single part is hidden.
          unit.hidden = true;
          if (unit.counted) count(-1, -unit.chars, unit.near);
          return;
        }
        const size = sourceLength(text);
        unit.chars += size;
        if (unit.counted) count(0, size, unit.near);
        else if (eligible(text, keep)) {
          unit.counted = true;
          unit.near = nearby(block);
          count(1, unit.chars, unit.near);
        }
      },
      syncAttribute(el, name) {
        if (!el.isConnected || !attributeAllowed(el, name)) return;
        const text = el.getAttribute(name);
        if (text && eligible(text, false) && !skip(text) && visible(el)) count(1, sourceLength(text), nearby(el));
      }
    };
    const title = document.querySelector('head > title');
    if (title?.firstChild?.nodeType === 3) visitor.addText(title.firstChild, title, false);
    if (document.body && !ignored(document.documentElement)) {
      const stack = [document.body, document.body, false];
      const end = performance.now() + 1500;
      while (stack.length) {
        scan(stack, visitor, 400);
        if (!stack.length) break;
        if (performance.now() >= end) { result.partial = true; break; }
        if (globalThis.scheduler?.yield) await scheduler.yield();
        else await new Promise(resolve => setTimeout(resolve, 0));
        if (id !== previewId || active()) return { active: true };
      }
    }
    if (candidates?.size) {
      await countEmbeddedNearby(candidates, result);
      if (id !== previewId || active()) return { active: true };
    }
    return result;
  }

  const page = { BLOCK, KEEP, ATTRS, LETTER, ignored, parentOf, attributeAllowed, allowedMetadata,
    visible, eligible, alreadyTarget, sourceLength, scan, nearMargin, nearRootMargin };
  globalThis.VersoSegments = { SEGMENT_CHARS, escapeHTML, splitLong, decodeHTML, mapParts, page, estimate };
})();
