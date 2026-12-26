// Player-local detection. The control bar and the caption source are independent:
// a native <video controls> can have perfectly readable tracks but no editable bar.
globalThis.VersoPlayer ||= (() => {
  const named = '.plyr__captions,.vjs-text-track-display,.shaka-text-container,.ytp-caption-window-container';
  const interactive = 'button,a,input,textarea,select,option,[role="button"],[role="switch"],[data-control],[data-tooltip],[role="slider"],[role="menu"],[role="listbox"],[contenteditable]:not([contenteditable="false"]),[data-verso-ignore]';
  const owned = new WeakSet();
  const samples = new WeakMap();
  const tokens = node => [node.localName, node.id, node.getAttribute('class'), node.getAttribute('part'),
    node.getAttribute('data-testid'), node.getAttribute('aria-label'), node.getAttribute('title'),
    node.getAttribute('data-plyr'), node.getAttribute('data-control'), node.getAttribute('data-title'),
    node.getAttribute('data-tooltip')].filter(Boolean).join(' ').slice(0, 450)
    .replace(/subTitle/g, 'subtitle').replace(/([a-z])([A-Z])/g, '$1 $2');
  const caption = /(?:^|[\s_-])(?:closed[\s_-]?)?(?:captions?|subtitles?|sub[\s_-]?titles?|text[\s_-]?tracks?|timed[\s_-]?text|cue[\s_-]?text)(?=$|[\s_-])|字幕/i;
  const irrelevant = /(?:^|[\s_-])(?:chat|comments?|ctrl|danm[au]\w*|ticker|marquee|transcript|tooltip|preview|ad[s]?|menu|controls?|buttons?|title|settings|chapters?|description|labels?|time|duration)(?=$|[\s_-])|弹幕|评论/i;
  const buttons = 'button,[role="button"],[role="switch"],[data-plyr],media-captions-button,media-settings-menu-button,media-fullscreen-button';
  // Icon-only bars often expose their action through a tooltip or data attribute.
  const controls = buttons + ',[data-control],[data-title],[data-tooltip],[tabindex="0"],div[title],div[aria-label],[class*="-ctrl-"],[class*="-control-"]';
  const layerHints = '[data-captions],[data-subtitles],media-captions,media-text-display,[aria-live],' +
    ['class', 'id', 'title', 'part', 'aria-label', 'data-testid'].flatMap(attr =>
      ['capt', 'sub', 'track', 'timed', 'cue', '字幕'].map(word => '[' + attr + '*="' + word + '" i]')).join(',');
  const shell = '.video-js,.plyr,.shaka-video-container,[data-shaka-player-container],media-controller,[data-player]';

  // Each scope must belong to one video. Never search a whole article for CC.
  function scopes(video) {
    const result = [];
    const rect = video.getBoundingClientRect();
    for (let node = video.parentNode; node && result.length < 7; node = node.parentNode || node.host) {
      if (node === document || node === document.body || node === document.documentElement) break;
      if (!node.querySelectorAll) break;
      if (node.nodeType === 1) {
        const r = node.getBoundingClientRect();
        if (!node.matches(shell) && rect.width && rect.height &&
            (r.height > rect.height * 1.5 + 60 || r.width > rect.width * 1.6 + 80)) break;
      }
      const videos = node.querySelectorAll('video');
      if (videos.length > 1 || (videos.length && videos[0] !== video)) break;
      result.push(node);
      if (node.matches?.(shell)) break;
    }
    return result;
  }

  function suitable(el, scope) {
    if (el.isContentEditable || el.closest(interactive) || el.querySelector(interactive + ',video,img,canvas,iframe,svg')) return false;
    for (let node = el; node && node !== scope; node = node.parentElement) {
      if (irrelevant.test(tokens(node)) || node.hidden) return false;
    }
    return true;
  }

  function overVideo(node, rect, strict) {
    const r = node.getBoundingClientRect();
    if (!r.width || !r.height || !rect.width || !rect.height) return false;
    const x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2;
    if (x < rect.left || x > rect.right || y < rect.top) return false;
    // Some accessible players reserve a narrow strip between the picture and
    // controls. Require two subtitle markers before looking outside the picture.
    if (y > rect.bottom) return !strict && r.top <= rect.bottom + 36 && r.height <= 88 &&
      ((node.parentElement && caption.test(tokens(node.parentElement))) || /\bbelow\b/i.test(tokens(node)));
    if (!strict) return true;
    return Math.abs(x - rect.left - rect.width / 2) < rect.width * .23 &&
      y > rect.top + rect.height * .52 && y < rect.bottom - 10 && r.height < rect.height * .32;
  }

  // For an unlabelled layer require corroborating evidence: a centred, positioned
  // line inside the picture that changes as playback advances. Never sample controls.
  function changing(node, video, text) {
    const before = samples.get(node);
    const now = video.currentTime;
    if (before?.video === video && before.src === video.currentSrc && before.accepted) return true;
    if (before?.video === video && before.src === video.currentSrc && before.text === text && now >= before.time) return false;
    const accepted = before?.video === video && before.src === video.currentSrc &&
      now - before.time >= .3 && now - before.time < 14 && !video.seeking && !video.paused;
    samples.set(node, { video, src: video.currentSrc, time: now, text, accepted });
    return accepted;
  }

  function captionBox(video, covered, hasTrack) {
    const roots = scopes(video);
    const root = roots.at(-1);
    if (!root) return null;
    const rect = video.getBoundingClientRect();
    const areas = roots.filter(area => area === root || area.host);
    let candidate = null;
    for (const area of areas) {
      for (const node of area.querySelectorAll(named)) {
        if (suitable(node, area) && (node === covered ||
            node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))) return node;
      }
      // A usable native track needs no positional sampling. Fast-path players
      // without another caption layer, especially feeds with several videos.
      if (hasTrack && !area.querySelector(layerHints)) continue;
      const walker = document.createTreeWalker(area, NodeFilter.SHOW_ELEMENT);
      let budget = 240;
      for (let node; budget-- && (node = walker.nextNode());) {
        if (!node.matches('div,span,p,section,[aria-live],[part],media-captions,media-text-display')) continue;
        const semantic = caption.test(tokens(node)) || node.hasAttribute('data-captions') || node.hasAttribute('data-subtitles');
        if (!semantic && (hasTrack || node.childElementCount > 3 || !node.firstChild)) continue;
        if (!suitable(node, area) || !overVideo(node, rect, !semantic)) continue;
        if (node !== covered && !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
        const text = node.textContent.trim();
        if (!text || text.length > 1500 || !/\p{L}/u.test(text)) continue;
        if (semantic) return node;
        const style = getComputedStyle(node);
        if (!['absolute', 'fixed'].includes(style.position) || parseFloat(style.fontSize) < 12 ||
            style.animationName !== 'none' || !/[\p{L}]{2}/u.test(text)) continue;
        if (changing(node, video, text)) candidate = node;
      }
    }
    return candidate;
  }

  // A site may recycle a caption node for controls or editable text between
  // scans. Recheck it on mutation, before handling any of its text.
  function readable(video, node, covered) {
    return node.isConnected && node.checkVisibility({ checkOpacity: node !== covered, checkVisibilityCSS: true }) &&
      suitable(node, node.getRootNode()) && (node.matches(named) ||
        overVideo(node, video.getBoundingClientRect(), !caption.test(tokens(node)) &&
          !node.hasAttribute('data-captions') && !node.hasAttribute('data-subtitles')));
  }

  function anchor(video, roots) {
    const rect = video.getBoundingClientRect();
    if (rect.width < 220 || rect.height < 100) return;
    let best, score = 0;
    for (const root of roots) {
      const candidates = root.querySelectorAll(controls);
      if (candidates.length > 80) break;
      for (const node of candidates) {
        if (node.closest('[data-verso-ignore], [role="menu"], [role="listbox"], [hidden]')) continue;
        if (!node.matches(buttons) && (node.querySelector(buttons) ||
            (!node.hasAttribute('data-control') && getComputedStyle(node).cursor !== 'pointer'))) continue;
        const label = tokens(node) + ' ' + (node.textContent.length <= 20 ? node.textContent.trim() : '');
        const strength = caption.test(label) || /(?:^|[\s_-])cc(?:$|[\s_-])|字幕|sous-titres|untertitel|subtítulos|자막/i.test(label)
          ? 3 : /settings|preferences|设置|設定|ajustes|paramètres|einstellungen|설정/i.test(label)
          ? 2 : /full[\s_-]?screen|全屏|全螢幕|全画面|전체화면/i.test(label) ? 1 : 0;
        if (strength <= score) continue;
        const box = node.getBoundingClientRect();
        if (!box.width || !box.height || box.width > 120 || box.height > 84 ||
            box.top < rect.top + rect.height * .5 || box.top > rect.bottom + Math.min(140, 52 + rect.height * .19) ||
            box.right < rect.left || box.left > rect.right) continue;
        let slot = node;
        for (let n = 0; slot?.parentElement && n < 3; n++, slot = slot.parentElement) {
          const bar = slot.parentElement;
          if (bar === root && !bar.matches?.('[role="toolbar"],media-control-bar') && bar.contains(video)) break;
          if (bar.matches('button,a,[role="button"],[role="menu"],[role="dialog"]')) break;
          const bounds = bar.getBoundingClientRect();
          if (bounds.height > 110 || bar.querySelector('video')) break;
          const peers = [...bar.querySelectorAll(controls)].some(el =>
            !slot.contains(el) && !el.closest('[data-verso-ignore],[hidden],[role="menu"]'));
          if (!peers && !bar.matches('[role="toolbar"],media-control-bar')) continue;
          if (getComputedStyle(slot).position === 'absolute') continue;
          best = { slot, bar, node, size: Math.round(Math.min(48, Math.max(24, Math.min(box.height, box.width)))) };
          score = strength;
          break;
        }
      }
      if (score === 3) break;
    }
    return best;
  }

  function bind({ list, toggle, state, alive }) {
    const entries = new Map();
    let frame = 0;
    let intent, pending;
    // The switch controls the entire document. Stop immediately, even if an
    // enable has not returned. While stopping, keep only the last choice.
    async function change(enabled) {
      const job = pending = { enabled };
      const current = () => pending === job && intent === enabled && alive();
      try {
        await toggle(enabled, current);
      } finally {
        if (pending === job) {
          pending = null;
          if (intent !== enabled && entries.size && alive()) change(intent);
          else intent = undefined;
        }
      }
    }
    const request = () => {
      if (!frame && !document.hidden) frame = requestAnimationFrame(reconcile);
    };
    function paint(entry) {
      const { enabled, code } = state(entry.video);
      const { button, mark } = entry;
      const label = Verso.t('Verso 中文字幕');
      const title = 'Verso · ' + Verso.captionLabel(enabled ? code || 'detecting' : 'off');
      if (button.title !== title) button.title = title;
      button.setAttribute('aria-label', label);
      button.setAttribute('aria-pressed', String(enabled));
      if (button.dataset.state !== code) button.dataset.state = code;
      mark.style.opacity = enabled ? '1' : '.52';
    }
    function create(video) {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('data-verso-ignore', '');
      button.setAttribute('translate', 'no');
      button.setAttribute('data-verso-captions', 'bar');
      button.style.cssText = 'position:static;display:inline-flex;align-items:center;justify-content:center;flex:none;align-self:center;box-sizing:border-box;padding:0;border:0;margin:0;background:transparent;cursor:pointer;vertical-align:middle;line-height:1';
      const mark = VersoIcon.mark(24, VersoIcon.markPNG);
      mark.style.cssText = 'display:block;width:63%;height:63%;margin:0;padding:0;pointer-events:none;filter:brightness(0) invert(1)';
      button.append(mark);
      button.addEventListener('click', event => {
        event.stopPropagation();
        if (!event.isTrusted || !alive() || !button.isConnected || entries.get(video)?.button !== button) return;
        intent = !(intent ?? state(video).enabled);
        if (!pending || pending.enabled) change(intent);
      });
      for (const name of ['pointerdown', 'mousedown', 'keydown', 'keyup', 'dblclick']) {
        button.addEventListener(name, event => event.stopPropagation());
      }
      button.addEventListener('focus', () => {
        if (button.matches(':focus-visible')) button.style.outline = '2px solid currentColor';
      });
      button.addEventListener('blur', () => { button.style.outline = ''; });
      const observer = new MutationObserver(records => {
        if (records.some(r => [...r.addedNodes, ...r.removedNodes].some(node =>
          node.nodeType === 1 && node.localName !== 'verso-subtitles' &&
          (node === button || node.matches(controls) || node.querySelector(controls))))) request();
      });
      const resize = new ResizeObserver(request);
      resize.observe(video);
      video.parentNode.addEventListener('pointerenter', request);
      return { video, button, mark, observer, resize, container: video.parentNode };
    }
    function dispose(entry) {
      entry.observer.disconnect();
      entry.resize.disconnect();
      entry.container.removeEventListener('pointerenter', request);
      entry.button.remove();
    }
    function reconcile() {
      frame = 0;
      if (!alive()) return destroy();
      const videos = new Set(list());
      for (const [video, entry] of entries) {
        if (!videos.has(video)) { dispose(entry); entries.delete(video); }
      }
      for (const video of videos) {
        if (!video.isConnected || !video.parentNode || (video.loop && !video.controls && !video.textTracks.length)) continue;
        const entry = entries.get(video) || create(video);
        entries.set(video, entry);
        const { observer, button, mark } = entry;
        observer.disconnect();
        const roots = scopes(video);
        const spot = anchor(video, roots);
        if (spot) {
          const { bar, slot, size, node } = spot;
          const color = getComputedStyle(node).color;
          const [r, g, b] = color.match(/\d+/g) || [255, 255, 255];
          mark.style.filter = r * .21 + g * .72 + b * .07 < 90 ? 'brightness(0)' : 'brightness(0) invert(1)';
          button.style.color = color;
          button.style.width = button.style.height = size + 'px';
          button.style.order = getComputedStyle(slot).order;
          for (const old of bar.querySelectorAll(':scope > [data-verso-captions="bar"]')) if (old !== button) old.remove();
          if (button.nextElementSibling !== slot) bar.insertBefore(button, slot);
          if (bar.clientWidth && bar.scrollWidth > bar.clientWidth + 4) button.remove();
          paint(entry);
        } else button.remove();
        for (const root of roots) if (root.host || root === roots.at(-1)) {
          observer.observe(root, { childList: true, subtree: true });
        }
      }
    }
    function destroy() {
      pending = null;
      intent = undefined;
      if (frame) cancelAnimationFrame(frame);
      for (const name of events) document.removeEventListener(name, request, true);
      for (const entry of entries.values()) dispose(entry);
      entries.clear();
    }
    const events = ['fullscreenchange', 'visibilitychange', 'playing', 'loadedmetadata'];
    for (const name of events) document.addEventListener(name, request, true);
    request();
    return { request, render: () => entries.forEach(paint), wantsOff: () => pending?.enabled === false, destroy };
  }

  return { bind, captionBox, readable, owned };
})();
