// 读取播放器提供的 TextTrack 和字幕容器，不下载视频或访问站点私有接口。
globalThis.VersoVideoTracks = function ({ translate, cancel, warn, recovered, changed }) {
  const sessions = new Map();
  const failures = new Set();
  const nativeVideos = document.getElementsByTagName('video');
  const videos = () => globalThis.__versoProbe?.videos() || nativeVideos;
  const states = new Map();
  const elementFor = (video, track) => [...(video.querySelectorAll?.('track') || [])].find(el => el.track === track);
  const evidence = new WeakMap();
  let blockedReason = '';
  function state(video, code) {
    if (states.get(video) === code || (!code && !states.has(video))) return;
    if (code) states.set(video, code);
    else states.delete(video);
    changed?.(enabled ? Verso.captionSummary([...states.values()]) || 'waiting' : 'off');
  }
  // Count playback time, not wall time. A paused video or a seek says nothing
  // about whether dialogue is available during the next few seconds.
  function waiting(video, track, read = false) {
    let info = evidence.get(video);
    if (!info || info.src !== video.currentSrc || info.stream !== video.srcObject || info.track !== track) {
      info = { src: video.currentSrc, stream: video.srcObject, track, at: video.currentTime, elapsed: 0 };
      evidence.set(video, info);
    }
    if (read) info.read = true;
    if (info.read || track?.cues?.length) return 'ready';
    const delta = video.currentTime - info.at;
    info.at = video.currentTime;
    if (!video.paused && !video.seeking && delta > 0 && delta <= 2 * (video.playbackRate || 1)) info.elapsed += delta;
    const element = track && elementFor(video, track);
    if (element?.readyState === 3 && element.getAttribute('src')) return 'unreadable';
    if (info.elapsed < 8) return video.paused ? 'waiting' : 'detecting';
    return track && track !== fromDOM ? 'unreadable' : 'empty';
  }
  const english = (track) => /^(?:en|eng)(?:[-_]|$)/i.test(track.language)
    || (!track.language && /\b(?:English|en|eng)\b|英文|英语/i.test(track.label));
  const unknown = (track) => !track.language || /^(?:und|mul)$/i.test(track.language);
  let timer = 0;
  let serial = 0;
  let enabled = false;
  let blockedUntil = 0;
  let cueStyle;
  const chinese = track => /^(zh|zho|chi|cmn|yue)(?:[-_]|$)/i.test(track.language) ||
    (unknown(track) && /中文|汉语|漢語|简体|繁體|\bchinese\b/i.test(track.label || ''));
  // Language tags take precedence for Japanese lines containing only kanji.
  const alreadyChinese = text => /\p{Script=Han}/u.test(text) &&
    !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text);
  const foreign = (text, track) => /\p{L}/u.test(text) &&
    (!alreadyChinese(text) || (!unknown(track) && !chinese(track) && !english(track)));
  const fromDOM = { mode: 'hidden' };

  function captionBox(video, track) {
    if (globalThis.VersoPlayer) return VersoPlayer.captionBox(video, sessions.get(video)?.coveredBox, !!track?.cues?.length);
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
    // Respect the selected language. Never replace an existing Chinese track.
    const visible = tracks.filter((track) => track.mode === 'showing');
    const native = visible.find(chinese);
    if (native) return native;
    if (visible.length === 1 && cloneActive(video)) {
      return tracks.find(t => t.mode === 'hidden' && english(t)) || tracks.find(t => t.mode === 'hidden' && !chinese(t)) || visible[0];
    }
    if (visible.length) return visible.find(t => t.cues?.length) || visible[0];
    const available = tracks.filter(t => !chinese(t));
    const live = available.filter(t => t.mode === 'hidden' && t.cues?.length);
    if (live.length) return live.find(english) || live[0];
    // Broken defaults should not prevent an alternative language from loading.
    const usable = available.filter(t => {
      const el = elementFor(video, t);
      return el?.readyState !== 3 || !el.getAttribute('src');
    });
    return usable.find(t => t.mode === 'hidden' && english(t)) || usable.find(t => t.mode === 'hidden')
      || usable.find(english) || usable[0] || available[0];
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
      if (keep?.includes(cue) && cue.text === edit.rendered && session.phrases.get(cue)?.key === edit.key) continue;
      if (cue.text === edit.rendered) cue.text = edit.raw;
      session.edits.delete(cue);
    }
  }

  function inPicture(video) {
    return (video.getRootNode?.().pictureInPictureElement || document.pictureInPictureElement) === video;
  }

  function restoreMode(session) {
    if (session.forcedShowing && session.track.mode === 'showing') session.track.mode = 'hidden';
    session.forcedShowing = false;
  }

  function clear(session) {
    coverBox(session, null);
    coverClone(session, false);
    restoreMode(session);
    restore(session);
    session.host?.remove();
    session.host = null;
  }

  // 只有出错的播放器恢复或离场时才清除提示，其他视频的成功请求不算恢复。
  function clearFailure(session) {
    if (failures.delete(session) && !failures.size) recovered?.();
  }

  function release(session, abort = enabled) {
    const { video, track } = session;
    if (sessions.get(video) !== session) return;
    sessions.delete(video);
    if (abort && session.pending.size) cancelExcept(session);
    clearFailure(session);
    track.removeEventListener?.('cuechange', session.update);
    video.textTracks.removeEventListener?.('removetrack', session.removed);
    session.observer?.disconnect();
    if (session.box) globalThis.VersoPlayer?.owned.delete(session.box);
    state(video, null);
    video.removeEventListener('seeking', session.update);
    video.removeEventListener('seeked', session.seek);
    video.removeEventListener('emptied', session.release);
    clear(session);
    if (session.activated && (track.mode === 'hidden' || (session.revealed && track.mode === 'showing')) &&
        !cloneActive(video)) track.mode = 'disabled';
  }

  // 普通窗口或播放器容器全屏时，将译文放在视频旁边，随容器滚动、裁切。
  function overlay(session, text) {
    const { video } = session;
    const container = video.parentElement || video.parentNode;
    if (!text || !container) {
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
    if ((host.parentNode || host.parentElement) !== container) container.append(host);
    const box = video.getBoundingClientRect();
    const parent = host.offsetParent;
    const local = parent && (parent !== document.body || getComputedStyle(parent).position !== 'static');
    const origin = local && parent.getBoundingClientRect();
    const x = local ? origin.left + parent.clientLeft - parent.scrollLeft : -scrollX;
    const y = local ? origin.top + parent.clientTop - parent.scrollTop : -scrollY;
    host.style.left = `${box.left - x + box.width / 2}px`;
    const controls = video.paused || container.matches?.(':hover');
    host.style.top = `${box.bottom - y - (controls ? Math.min(box.height * .24, 74) : Math.min(box.height * .10, 46))}px`;
    host.style.width = `${box.width * .91}px`;
    host.style.fontSize = `${Math.max(14, Math.min(box.width / 19, box.height / 22))}px`;
    if (line.textContent !== text) line.textContent = text;
  }

  function phrase(text, previous, earlier) {
    const hint = VersoVideoTracks.dialogueHint(text, previous, earlier);
    return { text, hint, key: hint ? hint + '\0' + text : text };
  }

  // Keep the original cue, never the temporarily rendered translation. Only
  // use a preceding line already selected for translation in this session.
  function adjacent(session, previous, cue) {
    const prior = previous && session.phrases.get(previous);
    return prior && previous.endTime <= cue.startTime && cue.startTime - previous.endTime < 1.5 &&
      source(session, previous) === prior.text ? prior.text : '';
  }

  function cuePhrase(session, cue, cues, position) {
    const text = source(session, cue);
    if (!text || !foreign(text, session.track)) return;
    const previous = position > 0 && cues[position] === cue && cues[position - 1];
    const prior = adjacent(session, previous, cue);
    const earlier = prior && position > 1 && adjacent(session, cues[position - 2], previous);
    const next = phrase(text, prior, earlier);
    // Keep the item's identity while a request is pending or a cue remains
    // active. Only recreated cues need the bounded timing/context fallback.
    let item = session.phrases.get(cue);
    if (item?.key !== next.key || item.start !== cue.startTime || item.end !== cue.endTime) {
      item = next;
      item.start = cue.startTime;
      item.end = cue.endTime;
      session.phrases.set(cue, item);
    }
    if (!item.rejected && session.rejected?.has(cueId(item))) item.rejected = true;
    return item;
  }

  const cueId = item => item.start + ':' + item.end + ':' + item.key;
  function reject(session, item) {
    item.rejected = true;
    if (item.start === undefined) return; // A DOM-only line lives until its text changes.
    const skipped = session.rejected ??= new Set();
    skipped.add(cueId(item));
    if (skipped.size > 64) skipped.delete(skipped.values().next().value);
  }

  function cached(session, cue) {
    const item = session.phrases.get(cue);
    if (item && item.text === source(session, cue)) return session.cache.get(item.key) ?? (item.rejected ? '' : undefined);
  }

  function sameSource({ video, src, stream, track, language, element, trackSrc }) {
    // Removing a <track> changes the list before its event is delivered.
    return video.isConnected !== false && video.currentSrc === src && video.srcObject === stream &&
      track.language === language && element?.getAttribute('src') === trackSrc &&
      (track === fromDOM || Array.prototype.includes.call(video.textTracks, track));
  }

  // Pending keys belong to a batch. Retire it locally first so a late failure
  // cannot stall a new position or clear a newer request for the same phrase.
  function cancelExcept(session, keep) {
    for (const job of new Set(session.pending.values())) {
      if (keep && job.items.some(item => keep.has(item.key))) continue;
      job.cancelled = true;
      for (const item of job.items) session.pending.delete(item.key);
      cancel?.(job.requestId);
    }
  }

  async function request(session, groups) {
    const items = groups.map(group => group[0]);
    const job = { requestId: ++serial, items };
    for (const item of items) session.pending.set(item.key, job);
    const stale = () => job.cancelled || session.stale || sessions.get(session.video) !== session || !sameSource(session);
    try {
      const results = await translate(items.map(i => i.text), items.map(i => i.hint), job);
      if (stale()) return;
      if (results?.length !== items.length) throw new Error('翻译服务连接中断');
      items.forEach((item, index) => {
        const result = results[index]?.trim();
        if (result) session.cache.set(item.key, result);
        // Only transport failures deserve a player-wide cooldown. Don't cache
        // a bad answer or submit it again on each scan of a paused player.
        else if (!results.failure || results.rejected?.includes(index) ||
            (results.failed && !results.failed.includes(index))) {
          for (const same of groups[index]) reject(session, same);
        }
      });
      while (session.cache.size > 300) session.cache.delete(session.cache.keys().next().value);
      if (results.failure) throw results.failure;
      if (session.retry && session.retry <= Date.now()) {
        session.retry = session.backoff = 0;
        session.failure = '';
        clearFailure(session);
      }
    } catch (error) {
      if (stale()) return;
      const delay = Verso.captionDelay(error);
      session.failure = Verso.captionFailure(error);
      if (delay) {
        blockedReason = session.failure;
        blockedUntil = Math.max(blockedUntil, Date.now() + delay);
      }
      // Keep the initial two recovery probes at five seconds, then back off.
      session.backoff = Math.min((session.backoff || 1250) * 2, 60000);
      session.retry = Math.max(blockedUntil, Date.now() + (delay || Math.max(5000, session.backoff)));
      if (!failures.size) warn?.('字幕翻译失败：' + error.message);
      failures.add(session);
    } finally {
      if (!job.cancelled) for (const item of items) session.pending.delete(item.key);
    }
    session.update();
  }

  // Live tracks can insert or remove cues. Look up the current position
  // without scanning the whole track or holding on to removed cues.
  function afterStart(cues, time) {
    let low = 0, high = cues.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (cues[mid].startTime <= time) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  function prefetch(session, active) {
    if (Date.now() < Math.max(session.retry, blockedUntil) || session.pending.size >= 24) return;
    const { video, track, cache, pending } = session;
    const cues = track.cues;
    const low = afterStart(cues, video.currentTime);
    const candidates = [...active];
    // Pausing must not send unseen dialogue. Limit sparse tracks by viewing time as well as cue count.
    if (!video.paused && !video.ended) {
      const until = video.currentTime + 15 * (video.playbackRate ?? 1);
      for (let i = low; i < Math.min(cues.length, low + 12) && cues[i].startTime <= until; i++) {
        candidates.push(cues[i]);
      }
    }
    const needed = new Map();
    for (const [index, cue] of candidates.entries()) {
      if (!needed.size && index >= active.length + 3) break;
      let position = low - active.length + index;
      // At a cue boundary activeCues and currentTime can be one tick apart.
      // Locate the actual cue before assigning a new cache key.
      if (cues[position] !== cue) {
        position = afterStart(cues, cue.startTime) - 1;
        while (position > 0 && cues[position] !== cue && cues[position - 1].startTime === cue.startTime) position--;
      }
      const item = cuePhrase(session, cue, cues, position);
      if (!item || item.rejected || cache.has(item.key) || pending.has(item.key)) continue;
      if (!needed.has(item.key)) needed.set(item.key, []);
      needed.get(item.key).push(item);
    }
    if (needed.size) request(session, [...needed.values()]);
  }

  // Preserve a batch covering the landing cue, plus nearby dialogue only
  // during playback. Other players in the same document own separate jobs.
  function landed(session, line, jumped) {
    if (session.lineItem?.text !== line) session.lineItem = null;
    session.domAfter = 0;
    if (!session.pending.size) return;
    const { track, video } = session;
    const keep = new Set();
    if (line) keep.add(jumped ? line : session.lineItem?.key || line);
    const remember = cue => {
      const item = session.phrases.get(cue);
      if (item && item.text === source(session, cue)) keep.add(item.key);
    };
    for (const cue of track.activeCues || []) remember(cue);
    if (!video.paused && track.cues?.length) {
      const next = afterStart(track.cues, video.currentTime);
      const until = video.currentTime + 6 * (video.playbackRate || 1);
      for (let i = next; i < Math.min(next + 3, track.cues.length) && track.cues[i].startTime <= until; i++) {
        remember(track.cues[i]);
      }
    }
    cancelExcept(session, keep);
  }

  function update(session) {
    try {
      if (session.stale) {
        if (session.video.paused && !session.video.seeking && session.position === session.video.currentTime) return;
        release(session);
        return scan();
      }
      updateTrack(session);
    } catch {
      try { clear(session); } catch { /* detached player */ }
      state(session.video, 'failed');
      if (!failures.size) warn?.('字幕显示失败，请重试');
      failures.add(session);
    }
  }

  function updateTrack(session) {
    const { video, track } = session;
    if (sessions.get(video) !== session || (document.hidden && !inPicture(video))) return;
    if (!sameSource(session)) return release(session);
    if (video.seeking) { clear(session); return state(video, 'detecting'); }
    const failure = session.failure || (Date.now() < blockedUntil && blockedReason);
    // A failed prefetch should not warn the viewer while a good cue is active.
    const report = code => {
      if (!failure) {
        if (code === 'failed') {
          if (!failures.size) warn?.('字幕翻译失败：翻译服务未返回完整译文，请重试');
          failures.add(session);
        } else clearFailure(session);
      }
      state(video, code);
    };
    const rendered = (text, rejected) => report(text ? 'active' : failure || (rejected ? 'failed' : 'translating'));
    const nativeSurface = inPicture(video) || (video.getRootNode?.().fullscreenElement || document.fullscreenElement) === video;
    // Never replace or hide a player's original before its translation is ready.
    const box = !nativeSurface && session.box;
    const line = box?.isConnected && (globalThis.VersoPlayer ? VersoPlayer.readable(video, box, session.coveredBox)
      : box.checkVisibility({ checkVisibilityCSS: true })) &&
      box.innerText?.replace(/\s+/g, ' ').trim();
    const elapsed = video.currentTime - session.lastTime;
    const jumped = Math.abs(elapsed) >= 2.5;
    if (session.seekUntil) {
      landed(session, line, jumped);
      // A player's caption layer can lag behind seeked. Wait for its mutation
      // or the next scan before reusing the same line and its original context.
      if (session.lineItem && Date.now() < session.seekUntil && ![...(track.activeCues || [])].some(cue =>
        cue.startTime <= video.currentTime && video.currentTime < cue.endTime && source(session, cue) === line)) {
        clear(session);
        return report('detecting');
      }
      session.seekUntil = 0;
    }
    if (line) {
      restore(session);
      coverClone(session, false);
      waiting(video, track, true);
      if (line.length > 1500 || !foreign(line, fromDOM)) {
        session.lineItem = null;
        clear(session);
        return report(alreadyChinese(line) ? 'native' : 'unsupported');
      }
      const active = [...(track.activeCues || [])];
      // A disabled native track can be in a different language from the
      // player's visible captions. Never pay to translate both versions.
      if (track.cues?.length && active.some(cue => source(session, cue) === line)) prefetch(session, active);
      const match = active.map(cue => session.phrases.get(cue)).find(item => item?.text === line);
      // Only an observed gap breaks a repeated caption. A delayed scan of
      // the same visible words, or a layer rebuilt while paused, does not.
      const age = Date.now() - session.lastSeen;
      const interrupted = session.blank && age >= 1500 && !(video.paused && elapsed === 0);
      session.blank = false;
      if (match) session.lineItem = match;
      else if (session.lineItem?.text !== line || ((jumped || interrupted) && (session.lineItem.hint || session.lineItem.rejected))) {
        // A throttled intermediate caption was never selected for translation.
        const last = session.lineItem;
        const prior = last && !jumped && elapsed >= 0 && age < 1500 &&
          (session.cache.has(last.key) || session.pending.has(last.key)) ? last : null;
        session.lineItem = phrase(line, prior?.text, prior?.hint);
      }
      session.lastSeen = Date.now();
      session.lastTime = video.currentTime;
      const item = session.lineItem;
      const text = session.cache.get(item.key);
      if (!text && !item.rejected && !session.pending.has(item.key) && session.pending.size < 2 &&
          Date.now() >= Math.max(session.retry, blockedUntil, session.domAfter || 0)) {
        // Rolling captions may update every word. Keep the original visible
        // between samples and send only the latest line on the next scan.
        session.domAfter = Date.now() + 350;
        request(session, [[item]]);
      }
      overlay(session, text);
      coverBox(session, text ? box : null);
      return rendered(text, item.rejected);
    }
    if (!nativeSurface) session.blank = true;
    coverBox(session, null);
    if (!track.cues?.length) {
      clear(session);
      return report(failure || waiting(video, track));
    }
    // 画中画和单独 video 全屏不显示相邻的字幕层，暂借原生轨并在退出时恢复。
    if (!nativeSurface) restoreMode(session);
    else if (!session.forcedShowing && track.mode === 'hidden' && !cloneActive(video)) {
      session.forcedShowing = true;
      track.mode = 'showing';
    }
    const active = [...(track.activeCues || [])];
    prefetch(session, active);
    const translated = active.some(cue => cached(session, cue));
    if (!translated) {
      if (!active.length) report(failure || 'ready');
      else if (active.some(cue => foreign(source(session, cue), track))) rendered(false, active.some(cue => cached(session, cue) === ''));
      else report(active.some(cue => alreadyChinese(source(session, cue)))
        ? track.mode === 'showing' ? 'native' : 'chineseTrack' : 'unsupported');
    }
    if (track.mode === 'showing') {
      coverClone(session, false);
      session.host?.remove();
      restore(session, active);
      for (const cue of active) {
        if (session.edits.has(cue)) continue;
        const text = source(session, cue);
        const result = cached(session, cue);
        if (!result) continue;
        const rendered = result.replace(/&/g, '&amp;').replace(/</g, '&lt;');
        session.edits.set(cue, { raw: cue.text, rendered, text, key: session.phrases.get(cue).key });
        cue.text = rendered;
        // A cue that arrived while paused can still be in the browser's first
        // layout pass. Invalidate its layout once without switching the track.
        if (video.paused && typeof cue.snapToLines === 'boolean') {
          const original = cue.snapToLines;
          cue.snapToLines = !original;
          cue.snapToLines = original;
        }
      }
      if (session.edits.size) rendered(true);
    } else {
      restore(session);
      const text = active.map((cue) => {
        const text = source(session, cue);
        const result = cached(session, cue);
        return result || (result === '' || session.retry || Date.now() < blockedUntil ? text : '');
      }).filter(Boolean).join('\n');
      overlay(session, text);
      coverClone(session, !!text && cloneActive(video) && !nativeSurface);
      if (text && translated) rendered(true);
    }
  }

  function eligible(video) {
    if (video.ended || (video.paused && !sessions.has(video) && !video.played?.length)) return false;
    if (inPicture(video)) return true;
    const box = video.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth
      && video.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  }

  function scan() {
    if (!enabled) return;
    const list = videos();
    if ((document.hidden && !document.pictureInPictureElement) || !list.length) {
      clearInterval(timer);
      timer = 0;
      if (!list.length) {
        for (const session of sessions.values()) release(session);
        for (const video of states.keys()) state(video, null);
      }
      return;
    }
    if (!timer) timer = setInterval(scan, 500);
    const seen = new Set();
    const present = new Set(list);
    for (const video of states.keys()) if (!present.has(video)) state(video, null);
    for (const video of list) {
      if (document.hidden && !inPicture(video)) {
        // Keep other players suspended, including their cached translations.
        seen.add(video);
        continue;
      }
      if (!eligible(video)) {
        state(video, null);
        continue;
      }
      const selected = select(video);
      const native = selected && chinese(selected);
      const box = native ? null : captionBox(video, selected);
      if (native || (!selected && !box)) {
        const prior = sessions.get(video);
        if (prior) release(prior);
        if (native) {
          // A track label alone is no proof that a native line is being displayed.
          const showing = [...(selected.activeCues || [])].some(cue => cue.text?.trim());
          state(video, showing ? 'native' : waiting(video, selected));
        } else {
          const hasChinese = [...video.textTracks].some(t => ['captions', 'subtitles'].includes(t.kind) && chinese(t));
          state(video, hasChinese ? 'chineseTrack' : waiting(video, null));
        }
        continue;
      }
      const track = selected?.mode === 'disabled' && box?.innerText?.trim() ? fromDOM : selected || fromDOM;
      seen.add(video);
      let session = sessions.get(video);
      if (!session || (session.stale && !video.paused) || session.track !== track || !sameSource(session)) {
        if (session) release(session);
        const element = elementFor(video, track);
        session = {
          video, track, src: video.currentSrc, stream: video.srcObject, activated: track.mode === 'disabled',
          language: track.language, element, trackSrc: element?.getAttribute('src'),
          edits: new Map(), plain: new WeakMap(), phrases: new WeakMap(), cache: new Map(), pending: new Map(),
          retry: 0, update: () => update(session), release: () => release(session),
          removed: event => {
            if (event.track !== track || sessions.get(video) !== session) return;
            release(session);
            scan();
          },
          seek: () => { session.seekUntil = Date.now() + 180; update(session); }
        };
        sessions.set(video, session);
        track.addEventListener?.('cuechange', session.update);
        video.textTracks.addEventListener?.('removetrack', session.removed);
        video.addEventListener('seeking', session.update);
        video.addEventListener('seeked', session.seek);
        video.addEventListener('emptied', session.release);
        if (session.activated) {
          // HLS players can expose a <track> placeholder with no src and only
          // populate it when selected. Request it once, without clicking site UI.
          session.revealed = !!element && !element.getAttribute('src') && !track.cues?.length && !box;
          track.mode = session.revealed ? 'showing' : 'hidden';
        }
      }
      if (session.box !== box) {
        session.observer?.disconnect();
        if (session.box) globalThis.VersoPlayer?.owned.delete(session.box);
        coverBox(session, null);
        session.box = box;
        if (box) {
          globalThis.VersoPlayer?.owned.add(box);
          session.observer = new MutationObserver(session.update);
          session.observer.observe(box, { childList: true, characterData: true, subtree: true });
        }
      }
      session.update();
    }
    for (const session of sessions.values()) if (!seen.has(session.video)) release(session);
  }

  function leavePicture(event) {
    const session = sessions.get(event.target);
    if (session) clear(session);
    scan();
  }

  function start() {
    if (enabled) return;
    enabled = true;
    document.addEventListener('loadedmetadata', scan, true);
    document.addEventListener('playing', scan, true);
    document.addEventListener('enterpictureinpicture', scan, true);
    document.addEventListener('leavepictureinpicture', leavePicture, true);
    document.addEventListener('fullscreenchange', scan);
    document.addEventListener('visibilitychange', scan);
    scan();
    if (!states.size) changed?.('waiting');
  }

  function hide() {
    enabled = false;
    states.clear();
    if (blockedUntil === Infinity) blockedUntil = 0;
    clearInterval(timer);
    timer = 0;
    document.removeEventListener('loadedmetadata', scan, true);
    document.removeEventListener('playing', scan, true);
    document.removeEventListener('enterpictureinpicture', scan, true);
    document.removeEventListener('leavepictureinpicture', leavePicture, true);
    document.removeEventListener('fullscreenchange', scan);
    document.removeEventListener('visibilitychange', scan);
    for (const session of sessions.values()) release(session);
    if (cueStyle) {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(sheet => sheet !== cueStyle);
      cueStyle = null;
    }
  }

  function connectionChanged(connection = true) {
    if (connection) { blockedUntil = 0; blockedReason = ''; }
    if (!enabled) return;
    for (const session of sessions.values()) {
      if (!connection && session.video.paused) {
        session.stale = true;
        session.position = session.video.currentTime;
      } else release(session, false); // Connection changes already cancelled the document's requests.
    }
    scan();
  }

  return { start, hide, connectionChanged, destroy: hide, scan, videos,
    status: video => states.get(video) || (enabled ? 'waiting' : 'off') };
};

// Shared with YouTube. A short follow-up may omit its subject ("Which one?").
// Add at most one more already-selected line, within the same 120-unit budget.
globalThis.VersoVideoTracks.dialogueHint = function (text, previous, earlier) {
  if (!previous || text.length > 120) return '';
  const sound = /^[[(（【♪].*[\])）】♪]$/;
  if (sound.test(previous) || sound.test(text)) return '';
  let hint = previous;
  if (earlier && text.length <= 64 && previous.length <= 40) {
    const line = previous.replace(/^(?:>>|[-–—]|[\p{L} \d'’-]{1,20}[:：])\s*/u, '');
    const question = /^[^\s?？]{1,12}[?？]$/u;
    const reference = /^(?:(?:this|that|which|what)(?: ones?)?|(?:how|what) about (?:it|you|that|this)(?: one)?|and (?:you|then|now)|why|really|how so|again|me too)[.?!…]*$/i;
    if (question.test(line) || reference.test(line)) {
      const first = earlier.slice(earlier.lastIndexOf('\n') + 1);
      if (first !== previous && !sound.test(first)) hint = first + '\n' + previous;
    }
  }
  return hint.slice(-120).replace(/^[\uDC00-\uDFFF]/, '');
};
