globalThis.VersoYouTubeCaptions = function ({
  send, toast, subtitleTarget, escapeHTML, decodeHTML, reducedMotion, mountHost, changed
}) {
  const isYouTube = () => /(^|\.)youtube\.com$/.test(location.hostname);
  const MAX_CUES = 16;
  const REFILL_MS = 6000;
  const LOOKAHEAD_MS = 32000;
  const FONT = '"YouTube Noto", Roboto, Arial, Helvetica, Verdana, sans-serif';
  const CJK = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
  const TAG = /^[[(（【♪].*[\])）】♪]$/;           // [Music]、(Laughter) 这类声音标注，单独成句
  const END = /[.?!。？！…][”"')\]]*$/;
  const SPEAKER = /^(?:>>|[-–—]\s|(?:[A-Z][\p{L}'’-]{1,20}(?: [A-Z][\p{L}'’-]{1,20}){0,2}|Speaker \d{1,2})[:：](?:\s|$)|[\p{Script=Han}]{1,6}[:：])/u;
  const endsSentence = text => END.test(text) && !/\b(?:Mr|Mrs|Ms|Dr|Prof|e\.g|i\.e)\.$/i.test(text);
  const width = text => text.length + (text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)?.length || 0);
  const clause = /[,;:，；、：]$/;
  // 只移除跨字幕片段额外插入的空格，保留原字幕内部的分词和英文间距。
  const compactEnd = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u;
  const compactStart = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}、。，！？]/u;
  const joinLine = (left, right) => left + (compactEnd.test(left) && compactStart.test(right) ? '' : ' ') + right;
  const trackUrls = new Map();
  const own = new Set();         // 自己下载字幕产生的请求，不当作播放器换轨
  let offsets = {};              // 控制栏显示 / 隐藏时，原生字幕离播放器底部的距离
  let enabled = false;
  let visible = false;
  let engine = 'ai';
  let aiStale = false;
  let generation = 0;            // 换视频、换语言、换翻译服务后，旧请求的结果作废
  let serial = 0;
  let activeId = '';
  let activeKey = '';
  let language = '';
  let activatedButton = null;
  let watchedVideo = null;
  let pausedBox = null;
  let captionObserver;
  let track = null;
  let attempted = null;          // 每次播放器请求最多跟进一次，即使重试时地址相同也能恢复
  let loading = null;
  let warned = false;
  let blockedUntil = 0; // Shared by track and live text, not cleared by a seek.
  let captionError = false, rejectedShown = false;
  let status = 'off', failure = 'failed', elapsed = 0, position, sawText = false;
  function report(code) {
    if (status === code) return;
    status = code;
    changed?.(code);
  }
  function progress(video, text, nativeChinese, hasLine, rejected) {
    const delta = video.currentTime - position;
    if (!video.paused && !video.seeking && delta > 0 && delta <= (video.playbackRate || 1)) elapsed += delta;
    position = video.currentTime;
    if (text || track || live.last) sawText = true;
    // A prefetched line can fail validation while the current cue is fine.
    // Show the warning only for that line, and yield to service failures.
    const warn = rejected && !captionError && Date.now() >= blockedUntil;
    if (warn !== rejectedShown) {
      if (warn) toast.show('翻译服务未返回完整译文，请重试', 'error');
      else if (!captionError) toast.clearCaption();
      rejectedShown = warn;
    }
    if (text) return report('active');
    if (captionError || Date.now() < blockedUntil) return report(failure);
    if (rejected) return report('failed');
    if (live.last && /\p{Script=Han}/u.test(live.last) &&
        (nativeChinese || !/\p{L}/u.test(live.last.replace(/\p{Script=Han}/gu, '')))) return report('native');
    if (live.last && !/\p{L}/u.test(live.last) && !track) return report('ready');
    if (hasLine || live.pending.size) return report('translating');
    if (sawText) return report('ready');
    if (video.paused) return report('waiting');
    if (elapsed >= 8 && !loading) return report(attempted || nativeChinese ? 'unreadable' : 'empty');
    report('detecting');
  }
  let live = null;
  let resources = null;
  let look = null;
  let host, wrap, line, lastBottom, hideSheet, timer = 0, interval = 0;
  const wakeEvents = ['visibilitychange', 'yt-navigate-finish', 'playing', 'enterpictureinpicture', 'leavepictureinpicture', 'fullscreenchange'];
  let suspended = false;

  const CSS = `
    :host { all: initial; }
    .wrap { position: absolute; left: 0; right: 0; bottom: 0; z-index: 40; display: flex; justify-content: center; pointer-events: none; }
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

  async function captionBody(response) {
    const limit = 8 * 1024 * 1024;
    if (!response.body?.getReader) {
      const body = await response.text();
      if (body.length > limit) throw new Error('字幕过长');
      return body;
    }
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let size = 0, body = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return body + decoder.decode();
        if ((size += value.byteLength) > limit) {
          reader.cancel().catch(() => {});
          throw new Error('字幕过长');
        }
        body += decoder.decode(value, { stream: true });
      }
    } finally { reader.releaseLock(); }
  }

  async function download(url, signal) {
    const address = new URL(url.href);
    address.searchParams.set('fmt', 'json3');
    address.searchParams.delete('tlang'); // YouTube 自带的自动翻译：取原文，由我们来翻
    own.add(address.href);
    if (own.size > 24) own.delete(own.values().next().value);
    const response = await fetch(address.href, { credentials: 'same-origin', signal });
    const body = response.ok ? await captionBody(response) : '';
    const data = body ? JSON.parse(body) : null;
    if (!Array.isArray(data?.events) || data.events.length > 100000) throw new Error('字幕为空');
    const time = value => Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
    for (const event of data.events) {
      if (!event?.segs) continue;
      if (!Array.isArray(event.segs) || !time(event.tStartMs) || !time(event.dDurationMs ?? 0) ||
          event.segs.some(seg => typeof seg?.utf8 !== 'string' || !time(seg.tOffsetMs ?? 0))) {
        throw new Error('字幕格式错误');
      }
    }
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
        last.text = joinLine(last.text, item.text);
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
        if (text.trim()) words.push({ at: event.tStartMs + (seg.tOffsetMs || 0), text: index === 0 ? text.trim() : text, first: index === 0 });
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
        current.text = word.first ? joinLine(current.text, word.text) : current.text + word.text;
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

  function polish(text) {
    let value = text.replace(/\s+/g, ' ').trim();
    if (language === 'zh-CN') value = value.replace(/[，。]+/gu, ' ').replace(/(^|\s)呃+(?=\s|$)/gu, ' ');
    return value.replace(/[\s，。、]+$/u, '').replace(/ {2,}/g, ' ').trim();
  }

  function schedule(video, time, index) {
    if (aiStale || Date.now() < blockedUntil) return;
    const { cues, prefetchAfter, jobs, latency } = track;
    const now = Date.now();
    // 暂停或失败冷却时只翻当下这一句。播放时按实际可观看秒数补足缓冲。
    const rate = video.paused || video.ended || now < prefetchAfter ? 0 : (video.playbackRate ?? 1);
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
    translateChunk(track, cues.slice(first, end), first);
  }

  function defer(error) {
    failure = Verso.captionFailure(error);
    const delay = Verso.captionDelay(error);
    if (delay) blockedUntil = Math.max(blockedUntil, Date.now() + delay);
    notify(error.message);
    return delay;
  }

  function notify(error, notice) {
    if (!visible || (!error && Date.now() < blockedUntil)) return;
    if (error) {
      if (Date.now() >= blockedUntil) failure = 'failed';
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

  function translateChunk(current, part, first) {
    const run = generation;
    const requestId = ++serial;
    const started = Date.now();
    for (const cue of part) cue.pending = true;
    current.jobs.set(requestId, part);
    const context = videoContext();
    if (engine === 'ai') {
      // Retain actual timeline boundaries inside a batch, including a blank
      // hint after a pause. Do not pull in a line skipped during a seek.
      const adjacent = (previous, cue) => (previous?.pending || previous?.tr) &&
        previous.end <= cue.start && cue.start - previous.end < 1500 ? previous.text : '';
      const hints = part.map((cue, index) => {
        const i = first + index;
        const prior = adjacent(current.cues[i - 1], cue);
        const earlier = prior && adjacent(current.cues[i - 2], current.cues[i - 1]);
        return VersoVideoTracks.dialogueHint(cue.text, prior, earlier);
      });
      if (part.length > 1) context.previousLines = hints;
      else if (hints[0]) context.previous = hints[0];
    }
    Promise.resolve(send({ type: 'VERSO_TRANSLATE_TEXTS', requestId, target: language, engine, kind: 'subtitle', context, texts: part.map((cue) => escapeHTML(cue.text)) }))
      .then((response) => {
        if (run !== generation || !current.jobs.has(requestId)) return;
        if (response?.error) throw Verso.captionError(response);
        if (response?.translations?.length !== part.length) throw new Error('翻译服务连接中断');
        const elapsed = Date.now() - started;
        current.latency = current.latency ? (current.latency * 2 + elapsed) / 3 : elapsed;
        part.forEach((cue, index) => {
          const text = polish(decodeHTML(response.translations[index] || ''));
          // A rejected value is final for this cue. Only a truly missing
          // answer gets a single repair; network failures use backoff below.
          if (text || response.rejected?.includes(index)) cue.tr = text;
          else if (response.failure && (!response.failure.failed || response.failure.failed.includes(index))) return;
          else if (cue.retried) cue.tr = '';
          else {
            cue.retried = true;
            cue.retryAt = Date.now() + 1000;
          }
        });
        if (response.failure) throw Verso.captionError(response.failure);
        notify('', response.notice);
      })
      .catch((error) => {
        if (run !== generation || !current.jobs.has(requestId)) return;
        if (aiStale) return;
        const now = Date.now();
        const delay = defer(error);
        current.prefetchAfter = now + (delay || 5000);
        for (const cue of part) {
          if (cue.tr !== undefined) continue;
          if (cue.retried && !delay) cue.tr = '';
          else {
            cue.backoff = delay || Math.min((cue.backoff || 2500) * 2, 60000);
            cue.retryAt = now + cue.backoff;
          }
        }
      })
      .finally(() => {
        if (!current.jobs.delete(requestId)) return;
        for (const cue of part) cue.pending = false;
        if (track === current && part.includes(current.wanted) && current.wanted.tr !== undefined) tick(false);
      });
  }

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
      const response = await send({ type: 'VERSO_TRANSLATE_TEXTS', requestId, target: language, engine, kind: 'subtitle', context, texts: [escapeHTML(text)] });
      if (live !== state || state.pending.get(key) !== requestId) return;
      if (response?.error) throw Verso.captionError(response);
      if (response?.failure) throw Verso.captionError(response.failure);
      const tr = polish(decodeHTML(response?.translations?.[0] || ''));
      if (!tr) {
        if (state.key !== key) return;
        state.empty = response?.rejected?.includes(0) ? 2 : (state.empty || 0) + 1;
        state.retryAt = Date.now() + 1500;
        if (state.empty >= 2) {
          notify('');
          tick(false);
        }
        return;
      }
      notify('', response.notice);
      state.backoff = 0;
      state.cache.set(key, tr);
      if (!state.latest || requestedAt > state.latest.requestedAt) state.latest = { text, tr, requestedAt };
      while (state.cache.size > 400) state.cache.delete(state.cache.keys().next().value);
      if (state.key === key) tick(false);
    } catch (error) {
      if (live !== state || aiStale || state.pending.get(key) !== requestId) return;
      state.backoff = defer(error) || Math.min((state.backoff || 1500) * 2, 60000);
      state.nextRequest = Date.now() + state.backoff;
    } finally {
      if (state.pending.get(key) === requestId) state.pending.delete(key);
    }
  }

  function observeLive(text, rollup, now) {
    // A caption layer may be emptied between frames. Hide it immediately,
    // but keep the preceding turn until the dialogue actually breaks.
    if (!text && !rollup && !live.rollup) {
      live.beforeGap ||= live.last;
      live.last = '';
      return;
    }
    if (live.beforeGap) {
      if (now - live.seenAt < 1500 || (watchedVideo.paused && watchedVideo.currentTime === live.lastTime)) {
        live.last = live.beforeGap;
      }
      live.beforeGap = '';
    }
    if (aiStale && !track && text && text !== live.last) {
      startLive();
      aiStale = false;
    }
    const elapsed = watchedVideo.currentTime - live.lastTime;
    if (text !== live.last || (live.previous && Math.abs(elapsed) >= 2.5)) {
      live.previous = engine === 'ai' && !rollup && !live.rollup && live.last &&
        elapsed >= 0 && elapsed < 2.5 && now - live.seenAt < 1500 &&
        (live.cache.has(live.key) || live.pending.has(live.key))
        ? VersoVideoTracks.dialogueHint(text, live.last, live.previous) : '';
      live.key = live.previous ? live.previous + '\0' + text : text;
      live.last = text;
      live.changedAt = now;
      live.empty = live.retryAt = 0;
    }
    live.rollup = rollup;
    live.seenAt = now;
    live.lastTime = watchedVideo.currentTime;
  }

  // 滚动字幕即使连续更新也定期取样，避免永远等不到停顿。只沿用仍在画面里的前半句。
  function liveText(playerEl, request = true, nativeChinese = false) {
    const { text, rollup } = readCaptions(playerEl);
    const now = Date.now();
    // The old DOM line may outlive seeked. A changed line is usable at once,
    // and an actual repeat is reconsidered after at most two normal polls.
    if (live.seekText) {
      if (now < live.seekUntil && (!text || text === live.seekText)) return '';
      live.seekText = '';
    }
    observeLive(text, rollup, now);
    if (!text || (nativeChinese && /\p{Script=Han}/u.test(text)) || !/\p{L}/u.test(text.replace(/\p{Script=Han}/gu, ''))) return '';
    if (live.cache.has(live.key)) return live.cache.get(live.key);
    if (live.empty >= 2) return '';
    if (request && !aiStale && now >= blockedUntil && now >= live.retryAt && now >= live.nextRequest && live.pending.size < 2 && !live.pending.has(live.key) &&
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

  function hideNative(on) {
    try {
      if (!on && !hideSheet) return;
      if (!hideSheet) {
        hideSheet = new CSSStyleSheet();
        hideSheet.replaceSync(':is(#movie_player, .html5-video-player):has(> verso-subtitles) .ytp-caption-window-container { opacity: 0 !important; }');
      }
      if (on === document.adoptedStyleSheets.includes(hideSheet)) return;
      document.adoptedStyleSheets = on ? [...document.adoptedStyleSheets, hideSheet] : document.adoptedStyleSheets.filter((item) => item !== hideSheet);
    } catch {}
  }

  function mount(playerEl) {
    if (host?.isConnected && host.parentElement === playerEl) return true;
    host?.remove();
    host = document.createElement('verso-subtitles');
    host.setAttribute('data-verso-ignore', '');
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
    lastBottom = undefined;
    wrap.className = 'wrap';
    wrap.hidden = true;
    const text = document.createElement('div');
    text.className = 'text';
    line = document.createElement('span');
    text.append(line);
    wrap.append(text);
    root.append(wrap);
    mountHost(playerEl, host);
    return true;
  }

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
    const controls = !playerEl.classList.contains('ytp-autohide');
    const native = playerEl.querySelector('.caption-window');
    if (native) {
      const box = native.getBoundingClientRect();
      if (box.height) offsets[controls] = Math.max(0, Math.round(playerEl.getBoundingClientRect().bottom - box.bottom));
    }
    wrap.style.setProperty('--font', `${look?.font || FONT}, ${CJK}`);
    wrap.style.setProperty('--size', `${Math.max(14, Math.round((look?.ratio || 16 / 360) * height))}px`);
    if (look) {
      wrap.style.setProperty('--color', look.color);
      wrap.style.setProperty('--bg', look.bg);
      wrap.style.setProperty('--weight', look.weight);
      wrap.style.setProperty('--shadow', look.shadow);
    }
    const bottom = Math.min(height * .8, offsets[controls] ?? Math.round(height * 0.02) + (controls ? 61 : 0));
    if (bottom !== lastBottom) {
      wrap.style.transition = reducedMotion?.matches || lastBottom === undefined ? 'none'
        : bottom > lastBottom ? 'translate 200ms cubic-bezier(.22,1,.36,1)' : 'translate 140ms ease-out';
      wrap.style.translate = `0 ${-bottom}px`;
      lastBottom = bottom;
    }
  }

  function render(text) {
    if (!line) return hideNative(false);
    if (line.textContent !== text) line.textContent = text;
    if (wrap.hidden !== !text) wrap.hidden = !text;
    hideNative(Boolean(text));
  }

  function cancelLive(state, keep) {
    for (const [key, requestId] of state.pending) {
      if (key === keep) continue;
      state.pending.delete(key);
      send({ type: 'VERSO_CANCEL', kind: 'subtitle', requestId }).catch(() => {});
    }
  }

  function seeked() {
    cancelLive(live);
    const { backoff, nextRequest } = live;
    const previous = live.last || live.beforeGap || live.seekText;
    startLive(live.cache);
    if (previous) Object.assign(live, { seekText: previous, seekUntil: Date.now() + 180 });
    if (backoff) Object.assign(live, { backoff, nextRequest });
    tick(true, true);
  }

  // At 2× a single polling interval can span 200 ms of dialogue. Reconcile the
  // displayed cue at the exact pause position without discarding pending captions.
  function paused() {
    if (watchedVideo?.paused) tick();
  }

  function seeking() {
    if (watchedVideo?.seeking) tick(false);
  }

  // 读屏模式下，播放器可能先发 pause 再改字幕。仅在暂停时观察字幕容器，
  // 换行就显示已有译文或让出原文。由正常轮询提交请求，避免为过渡文字计费。
  function watchPausedBox(box) {
    if (pausedBox === box) return;
    captionObserver?.disconnect();
    pausedBox = box;
    if (!box) return;
    captionObserver ??= new MutationObserver(() => {
      if (watchedVideo?.paused) tick(false);
    });
    captionObserver.observe(box, { childList: true, characterData: true, subtree: true });
  }

  function watchVideo(video) {
    if (watchedVideo === video) return;
    watchPausedBox(null);
    watchedVideo?.removeEventListener?.('seeking', seeking);
    watchedVideo?.removeEventListener?.('seeked', seeked);
    watchedVideo?.removeEventListener?.('pause', paused);
    watchedVideo = video;
    watchedVideo?.addEventListener?.('seeking', seeking);
    watchedVideo?.addEventListener?.('seeked', seeked);
    watchedVideo?.addEventListener?.('pause', paused);
  }

  function tick(prefetch = true, seek = false) {
    try { update(prefetch, seek); }
    catch {
      hideNative(false);
      host?.remove();
      host = wrap = line = null;
      if (visible) report('failed');
    }
  }

  function poll(ms) {
    if (interval === ms) return;
    if (timer) clearInterval(timer);
    interval = ms;
    timer = ms ? setInterval(tick, ms) : 0;
  }

  function wake(event) {
    if (event.type === 'playing' && !videoId()) return;
    tick();
  }

  function presentation() {
    const surface = document.pictureInPictureElement || document.fullscreenElement;
    if (!surface) return false;
    const video = player()?.querySelector('video');
    if (surface === video) return 'native';
    return video && surface.contains?.(video) && 'player';
  }

  function update(prefetch, seek) {
    if (!visible) return;
    const external = document.hidden && presentation();
    if (document.hidden && !external) {
      suspended = true;
      poll(0);
      watchPausedBox(null);
      position = undefined;
      return render('');
    }
    const id = videoId();
    // Navigation and playback events wake the player immediately. Keep a slow
    // route check on non-video pages for SPA transitions that emit neither.
    poll(id ? 100 : 1000);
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
    if (!video || video.seeking || playerEl.classList.contains('ad-showing')) {
      position = undefined;
      report('waiting');
      return render('');
    }
    // A standalone video surface cannot display sibling DOM captions. Keep
    // its timeline in sync without enabling CC, fetching or paying for text.
    const nativeOnly = external === 'native';
    if (nativeOnly) {
      suspended = true;
      prefetch = false;
    } else if (suspended) {
      suspended = false;
      if (live.pending.size) {
        const { text, rollup } = readCaptions(playerEl);
        // The same words can be a different reply after a timeline jump.
        const previous = live, oldKey = live.key;
        observeLive(text, rollup, Date.now());
        if (previous !== live || oldKey !== live.key) {
          cancelLive(previous, previous === live ? live.key : undefined);
          live.latest = null;
          if (!live.backoff) live.nextRequest = 0;
        }
      }
    }
    if (!nativeOnly) {
      mount(playerEl);
      captionsOn(playerEl);
    }

    // 原生中文轨无需整轨翻译，若其中有完整外语字幕，仍可通过读屏补译。
    const nativeChinese = /^zh\b/i.test(url?.searchParams.get('tlang') || url?.searchParams.get('lang') || '');
    if (!nativeOnly && url && !nativeChinese && !track && !loading && attempted !== url &&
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
          send({ type: 'VERSO_CANCEL', kind: 'subtitle', requestId }).catch(() => {});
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
      if (key && cue.tr === undefined) {
        if (live.cache.has(key)) cue.tr = live.cache.get(key);
        else if (key === live.key && live.empty >= 2) cue.tr = '';
      }
      if (prefetch) schedule(video, time, current && !live.pending.has(key) ? index : index + 1);
      if (current) {
        source = 'track';
        if (cue.tr) text = cue.tr;
        else if (key && cue.tr === undefined) text = liveText(playerEl, false);
      }
    }
    if (nativeOnly) {
      watchPausedBox(null);
      return render('');
    }
    watchPausedBox(source === 'live' && video.paused ? playerEl.querySelector('.ytp-caption-window-container') : null);
    if (source === 'live') text = liveText(playerEl, prefetch && (!loading || !video.paused), nativeChinese);
    if (host.dataset.source !== source) host.dataset.source = source;
    if (text) follow(playerEl);
    render(text);
    progress(video, text, nativeChinese, source === 'track' || !!live.last,
      source === 'track' ? track.wanted.tr === '' : !!live.last && live.empty >= 2);
  }

  function reset(sourceChanged = false) {
    generation += 1;
    if (sourceChanged) {
      elapsed = 0;
      position = undefined;
      sawText = false;
    }
    if (track?.jobs.size || live?.pending.size) send({ type: 'VERSO_CANCEL', kind: 'subtitle' }).catch(() => {});
    language = subtitleTarget();
    aiStale = false;
    if (warned || captionError || rejectedShown) toast.clearCaption(true);
    captionError = rejectedShown = false;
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
      try {
        resources = new PerformanceObserver((list) => remember(list.getEntries()));
        resources.observe({ type: 'resource', buffered: true });
      } catch { resources = null; } // Live captions do not rely on resource timing.
    }
    for (const name of wakeEvents) document.addEventListener(name, wake, true);
    tick();
  }

  // 查看原文时只暂停渲染和预译。恢复时 tick 会先校验视频和轨道，再复用已有译文。
  function pause() {
    if (!visible) return;
    visible = false;
    suspended = false;
    report('off');
    watchVideo(null);
    poll(0);
    for (const name of wakeEvents) document.removeEventListener(name, wake, true);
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
    if (blockedUntil === Infinity) blockedUntil = 0; // Explicit off/on retries authentication.
  }

  return {
    player,
    isVisible: () => visible,
    status: () => status,
    start(options = {}) {
      if (!isYouTube() || window !== top) return;
      const nextEngine = options.subtitleEngine || engine;
      const changed = !enabled || aiStale || language !== subtitleTarget() || nextEngine !== engine;
      enabled = true;
      engine = nextEngine;
      if (changed) reset();
      if (!visible && !options.paused) show();
    },
    setEngine(value, aiChanged = false, connectionChanged = aiChanged) {
      // A changed connection can recover a failed paused cue. Never let an old
      // in-flight failure disable the new service.
      const blocked = Date.now() < blockedUntil;
      if (connectionChanged) blockedUntil = 0;
      if (aiChanged && engine === 'ai' && enabled) {
        if (connectionChanged && (blocked || captionError || rejectedShown || track?.jobs.size || live?.pending.size)) reset();
        else aiStale = true;
      }
      if (!value || value === engine) return;
      engine = value;
      blockedUntil = 0;
      if (enabled) reset();
    },
    pause,
    hide,
    destroy: hide
  };
};
