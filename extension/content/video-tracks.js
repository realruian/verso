// 读取播放器提供的 TextTrack 和字幕容器，不下载视频或访问站点私有接口。
globalThis.VersoVideoTracks = function ({ translate, warn, recovered }) {
  const sessions = new Map();
  const failures = new Set();
  const videos = document.getElementsByTagName('video');
  const english = (track) => /^(?:en|eng)(?:[-_]|$)/i.test(track.language)
    || (!track.language && /\b(?:English|en|eng)\b|英文|英语/i.test(track.label));
  const unknown = (track) => !track.language || /^(?:und|mul)$/i.test(track.language);
  let timer = 0;
  let enabled = false;
  let cueStyle;
  const looksEnglish = text => /[a-z]{2}/i.test(text) && !/[\p{Script=Han}\p{Script=Kana}\p{Script=Hangul}]/u.test(text);
  const fromDOM = { mode: 'hidden' };

  function captionBox(video) {
    const player = video.closest?.('.plyr, .video-js, [data-shaka-player-container], .shaka-video-container');
    return player?.querySelector('.plyr__captions, .vjs-text-track-display, .shaka-text-container');
  }

  function coverBox(session, el) {
    if (session.coveredBox === el) return;
    if (session.coveredBox && session.coveredBox.style.opacity === '0') {
      session.coveredBox.style.opacity = session.oldOpacity;
    }
    session.coveredBox = el;
    if (el) {
      session.oldOpacity = el.style.opacity;
      el.style.opacity = '0';
    }
  }

  // X 打开 CC 后会另建一条只含当前一句的 clone。保留这条轨，由完整的英文轨负责预译。
  function cloneActive(video) {
    return [...video.textTracks].some(t => t.mode === 'showing' && t.label === 'clone' && unknown(t));
  }

  function coverClone(session, cover) {
    if (!!session.covered === cover) return;
    if (cover && !cueStyle) {
      cueStyle = new CSSStyleSheet();
      cueStyle.replaceSync('video[data-verso-cover-cc]::cue { color: transparent !important; background: transparent !important; text-shadow: none !important; }');
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, cueStyle];
    }
    session.video.toggleAttribute('data-verso-cover-cc', cover);
    session.covered = cover;
  }

  function select(video) {
    const tracks = [...video.textTracks].filter((track) => track.kind === 'subtitles' || track.kind === 'captions');
    // 保留已选的中文等其他语言，不在上面再叠一条。
    const visible = tracks.filter((track) => track.mode === 'showing');
    if (visible.some((track) => !english(track) && !unknown(track))) return null;
    if (visible.length === 1 && cloneActive(video)) {
      return tracks.find(t => t.mode === 'hidden' && english(t)) || null;
    }
    if (visible.length) return visible[0];
    return tracks.find((track) => track.mode === 'hidden' && english(track))
      || tracks.find(english) || tracks.find(unknown);
  }

  function source(session, cue) {
    const edit = session.edits.get(cue);
    if (edit && cue.text === edit.rendered) return edit.text;
    const raw = cue.text;
    if (typeof raw !== 'string' || !raw || raw.length > 4000) return '';
    const cached = session.plain.get(cue);
    if (cached?.raw === raw) return cached.text;
    const text = (cue.getCueAsHTML?.().textContent ?? raw).replace(/\s+/g, ' ').trim();
    session.plain.set(cue, { raw, text });
    return text;
  }

  // 原生显示中的轨只临时换掉当前 cue。播放器自行改写过的字幕不能被旧值覆盖。
  function restore(session, keep) {
    for (const [cue, edit] of session.edits) {
      if (keep?.includes(cue) && cue.text === edit.rendered) continue;
      if (cue.text === edit.rendered) cue.text = edit.raw;
      session.edits.delete(cue);
    }
  }

  function leaveFullscreen(session) {
    if (session.fullscreen && session.track.mode === 'showing') session.track.mode = 'hidden';
    session.fullscreen = false;
  }

  function clear(session) {
    coverBox(session, null);
    coverClone(session, false);
    leaveFullscreen(session);
    restore(session);
    session.host?.remove();
    session.host = null;
  }

  // 只有出错的播放器恢复或离场时才清除提示，其他视频的成功请求不算恢复。
  function clearFailure(session) {
    if (failures.delete(session) && !failures.size) recovered?.();
  }

  function release(session) {
    const { video, track } = session;
    sessions.delete(video);
    clearFailure(session);
    track.removeEventListener?.('cuechange', session.update);
    session.observer?.disconnect();
    video.removeEventListener('seeked', session.update);
    video.removeEventListener('emptied', session.release);
    clear(session);
    if (session.activated && track.mode === 'hidden' && !cloneActive(video)) track.mode = 'disabled';
  }

  // 普通窗口或播放器容器全屏时，将译文放在视频旁边，随容器滚动、裁切。
  function overlay(session, text) {
    const { video } = session;
    if (!text || !video.parentElement) {
      session.host?.remove();
      return;
    }
    if (!session.host) {
      session.host = document.createElement('verso-subtitles');
      session.host.setAttribute('data-verso-ignore', '');
      session.host.style.cssText = 'all:initial;display:block;position:absolute;transform:translate(-50%,-100%);pointer-events:none;z-index:2147483646;text-align:center';
      session.line = document.createElement('span');
      session.line.style.cssText = 'color:white;background:rgba(8,8,8,.75);font-family:system-ui,sans-serif;line-height:1.45;white-space:pre-line;text-wrap:balance;overflow-wrap:anywhere;padding:0 .25em;-webkit-box-decoration-break:clone;box-decoration-break:clone';
      session.host.attachShadow({ mode: 'closed' }).append(session.line);
    }
    const { host, line } = session;
    if (host.parentElement !== video.parentElement) video.parentElement.append(host);
    const box = video.getBoundingClientRect();
    const parent = host.offsetParent;
    const local = parent && (parent !== document.body || getComputedStyle(parent).position !== 'static');
    const origin = local && parent.getBoundingClientRect();
    const x = local ? origin.left + parent.clientLeft - parent.scrollLeft : -scrollX;
    const y = local ? origin.top + parent.clientTop - parent.scrollTop : -scrollY;
    host.style.left = `${box.left - x + box.width / 2}px`;
    const controls = video.paused || video.parentElement.matches?.(':hover');
    host.style.top = `${box.bottom - y - (controls ? Math.min(box.height * .24, 74) : Math.min(box.height * .10, 46))}px`;
    host.style.width = `${box.width * .91}px`;
    host.style.fontSize = `${Math.max(14, Math.min(box.width / 19, box.height / 22))}px`;
    if (line.textContent !== text) line.textContent = text;
  }

  async function request(session, texts) {
    texts.forEach((text) => session.pending.add(text));
    try {
      const results = await translate(texts);
      if (sessions.get(session.video) !== session) return;
      texts.forEach((text, index) => {
        const result = results?.[index]?.trim();
        if (result) session.cache.set(text, result);
      });
      while (session.cache.size > 300) session.cache.delete(session.cache.keys().next().value);
      if (texts.some((text) => !session.cache.has(text))) throw new Error('没有收到完整的译文');
      if (session.retry && session.retry <= Date.now()) {
        session.retry = 0;
        clearFailure(session);
      }
    } catch (error) {
      if (sessions.get(session.video) !== session) return;
      session.retry = Date.now() + 5000;
      if (!failures.size) warn?.(`字幕翻译失败：${error.message}`);
      failures.add(session);
    } finally {
      texts.forEach((text) => session.pending.delete(text));
    }
    session.update();
  }

  function prefetch(session, active) {
    if (Date.now() < session.retry || session.pending.size >= 24) return;
    const { video, track, cache, pending } = session;
    const cues = track.cues;
    // 直播会插入、删除 cue。每次按当前播放位置定位，拖动后无需从头遍历。
    let low = 0, high = cues.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (cues[mid].startTime <= video.currentTime) low = mid + 1;
      else high = mid;
    }
    const candidates = [...active];
    // Pausing must not send unseen dialogue. Limit sparse tracks by viewing time as well as cue count.
    if (!video.paused && !video.ended) {
      const until = video.currentTime + 15 * (video.playbackRate ?? 1);
      for (let i = low; i < Math.min(cues.length, low + 12) && cues[i].startTime <= until; i++) {
        candidates.push(cues[i]);
      }
    }
    const texts = new Set();
    for (const [index, cue] of candidates.entries()) {
      if (!texts.size && index >= active.length + 3) break;
      const text = source(session, cue);
      if (!text || cache.has(text) || pending.has(text)) continue;
      if (!english(track) && !looksEnglish(text)) continue;
      texts.add(text);
    }
    if (texts.size) request(session, [...texts]);
  }

  function update(session) {
    const { video, track } = session;
    if (sessions.get(video) !== session || document.hidden) return;
    if (video.currentSrc !== session.src || video.isConnected === false) return release(session);
    // 有的播放器自己绘制字幕。只看当前播放器的专用字幕容器，避免把标题、控件、评论当字幕。
    const box = document.fullscreenElement !== video && session.box;
    const line = box?.isConnected && box.checkVisibility({ checkVisibilityCSS: true }) &&
      box.innerText?.replace(/\s+/g, ' ').trim();
    if (line) {
      restore(session);
      coverClone(session, false);
      if (line.length > 1500 || !looksEnglish(line)) return clear(session);
      const text = session.cache.get(line);
      if (!text && !session.pending.has(line) && session.pending.size < 2 && Date.now() >= session.retry) {
        request(session, [line]);
      }
      if (track.cues?.length) prefetch(session, [...(track.activeCues || [])]);
      coverBox(session, text ? box : null);
      return overlay(session, text);
    }
    coverBox(session, null);
    if (!track.cues?.length) return clear(session);
    // 单独 video 全屏时兄弟元素不可见。暂用原生字幕渲染，退出时只恢复本模块开启的轨。
    if (document.fullscreenElement !== video) leaveFullscreen(session);
    else if (!session.fullscreen && track.mode === 'hidden' && !cloneActive(video)) {
      session.fullscreen = true;
      track.mode = 'showing';
    }
    const active = [...(track.activeCues || [])];
    prefetch(session, active);
    if (track.mode === 'showing') {
      coverClone(session, false);
      session.host?.remove();
      restore(session, active);
      for (const cue of active) {
        if (session.edits.has(cue)) continue;
        const text = source(session, cue);
        const result = session.cache.get(text);
        if (!result) continue;
        const rendered = result.replace(/&/g, '&amp;').replace(/</g, '&lt;');
        session.edits.set(cue, { raw: cue.text, rendered, text });
        cue.text = rendered;
      }
    } else {
      restore(session);
      const text = active.map((cue) => {
        const text = source(session, cue);
        return session.cache.get(text) || (session.retry ? text : '');
      }).filter(Boolean).join('\n');
      coverClone(session, !!text && cloneActive(video) && document.fullscreenElement !== video);
      overlay(session, text);
    }
  }

  function eligible(video) {
    if (video.ended || (video.paused && !sessions.has(video) && !video.played?.length)) return false;
    const box = video.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth
      && video.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  }

  function scan() {
    if (!enabled) return;
    if (document.hidden || !videos.length) {
      clearInterval(timer);
      timer = 0;
      if (!videos.length) for (const session of sessions.values()) release(session);
      return;
    }
    if (!timer) timer = setInterval(scan, 500);
    const seen = new Set();
    for (const video of videos) {
      if (!eligible(video)) continue;
      const box = captionBox(video);
      const selected = select(video);
      if (selected === null || (!selected && !box)) continue;
      const track = selected || fromDOM;
      seen.add(video);
      let session = sessions.get(video);
      if (!session || session.track !== track || session.src !== video.currentSrc) {
        if (session) release(session);
        session = {
          video, track, src: video.currentSrc, activated: track.mode === 'disabled',
          edits: new Map(), plain: new WeakMap(), cache: new Map(), pending: new Set(),
          retry: 0, update: () => update(session), release: () => release(session)
        };
        sessions.set(video, session);
        track.addEventListener?.('cuechange', session.update);
        video.addEventListener('seeked', session.update);
        video.addEventListener('emptied', session.release);
        if (session.activated) track.mode = 'hidden';
      }
      if (session.box !== box) {
        session.observer?.disconnect();
        session.box = box;
        if (box) {
          session.observer = new MutationObserver(session.update);
          session.observer.observe(box, { childList: true, characterData: true, subtree: true });
        }
      }
      session.update();
    }
    for (const session of sessions.values()) if (!seen.has(session.video)) release(session);
  }

  function start() {
    if (enabled) return;
    enabled = true;
    // 纯文字页和后台标签页无需轮询。新视频开始加载或播放时重新检测。
    document.addEventListener('loadedmetadata', scan, true);
    document.addEventListener('playing', scan, true);
    document.addEventListener('fullscreenchange', scan);
    document.addEventListener('visibilitychange', scan);
    scan();
  }

  function hide() {
    enabled = false;
    clearInterval(timer);
    timer = 0;
    document.removeEventListener('loadedmetadata', scan, true);
    document.removeEventListener('playing', scan, true);
    document.removeEventListener('fullscreenchange', scan);
    document.removeEventListener('visibilitychange', scan);
    for (const session of sessions.values()) release(session);
    if (cueStyle) {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(sheet => sheet !== cueStyle);
      cueStyle = null;
    }
  }

  return { start, hide, destroy: hide };
};
