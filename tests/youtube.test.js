const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const moduleCode = ['video-tracks', 'youtube'].map(name =>
  fs.readFileSync(require.resolve('../extension/content/' + name + '.js'), 'utf8')).join('\n');
const Verso = vm.runInNewContext(fs.readFileSync(require.resolve('../extension/shared/languages.js'), 'utf8') +
  '\nVerso', { chrome: {} });
const flush = () => new Promise((resolve) => setImmediate(resolve));
const cue = (tStartMs, utf8, dDurationMs) => ({ tStartMs, segs: [{ utf8 }], dDurationMs });
const dialogue = (count, interval = 2000) => Array.from({ length: count }, (_, i) => cue(i * interval, 'Line ' + i + '.', interval * 0.9));
const response = (events) => ({ ok: true, text: async () => JSON.stringify({ events }) });

function setup(path = '/watch?v=one') {
  const location = new URL(path, 'https://www.youtube.com');
  let now = 10000, tick, remember, line;
  const calls = [], downloads = [], notices = [];
  const state = {
    lang: 'zh-CN', text: '', rollup: false, clicks: 0, disabled: true, pressed: 'false', recovered: 0, motion: { matches: false },
    video: { currentTime: 0, paused: false, playbackRate: 1 }, events: [cue(0, 'Hello world.')],
    fetch: async () => response(state.events),
    send: async ({ texts }) => ({ translations: texts.map(() => '你好。') }),
    track(query) { remember({ getEntries: () => [{ name: location.origin + '/api/timedtext?' + query }] }); },
    elapse(ms) { now += ms; },
    async advance(ms = 100) { now += ms; tick(); await flush(); },
    get visible() { return document.adoptedStyleSheets.length ? line.textContent : null; },
    location, calls, downloads, notices, cancelled: []
  };
  const cc = {
    style: {}, get disabled() { return state.disabled; },
    getAttribute: (name) => name === 'aria-pressed' ? state.pressed : null,
    click: () => state.clicks++
  };
  const captions = {
    get textContent() { return state.text; },
    querySelectorAll: () => [],
    querySelector: (s) => s === '.ytp-caption-window-rollup' && state.rollup
  };
  const player = {
    querySelector: (s) => ({ video: state.video, '.ytp-subtitles-button': cc, '.ytp-caption-window-container': captions })[s],
    classList: { contains: name => name === 'ytp-autohide' && state.autoHide },
    append(node) { node.parentElement = player; node.isConnected = true; }
  };
  const document = state.document = Object.assign(new EventTarget(), {
    title: 'Demo', adoptedStyleSheets: [],
    querySelector: (s) => s === '#movie_player' ? player : null,
    createElement(name) {
      const node = { dataset: {}, style: { setProperty() {} }, attachShadow: () => node, setAttribute() {}, append() {}, remove() {} };
      if (name === 'span') line = node;
      if (name === 'div') state.wrap ||= node;
      return node;
    }
  });
  const window = {};
  state.api = vm.runInNewContext(moduleCode + '\nVersoYouTubeCaptions(globalThis)', {
    Verso, location, window, top: window, document, URL, URLSearchParams, AbortController, reducedMotion: state.motion,
    setTimeout, clearTimeout,
    setInterval(fn, delay) {
      assert.ok(!state.interval, 'One caption polling timer at a time');
      tick = fn;
      state.interval = delay;
      return 1;
    },
    clearInterval() { state.interval = 0; },
    Date: { now: () => now },
    mountHost(player, host) { player.append(host); },
    toast: { show: msg => notices.push(msg), clearCaption: () => state.recovered++ },
    PerformanceObserver: class { constructor(fn) { remember = fn; } observe() {} disconnect() {} },
    MutationObserver: class {
      constructor(fn) { this.update = fn; }
      observe(el, options) {
        assert.equal(el, captions);
        assert.ok(options.subtree && options.characterData && options.childList);
        state.captionChanged = this.update;
      }
      disconnect() { if (state.captionChanged === this.update) state.captionChanged = null; }
    },
    CSSStyleSheet: class { replaceSync() {} },
    escapeHTML: (s) => s, decodeHTML: (s) => s,
    subtitleTarget: () => state.lang,
    fetch(url, init) { downloads.push(url); return state.fetch(url, init); },
    send(msg) {
      if (msg.type === 'VERSO_CANCEL') { state.cancelled.push(msg.requestId); return Promise.resolve(); }
      calls.push(msg);
      return state.send(msg);
    }
  });
  state.api.start();
  return state;
}

test('隐藏标签页停表并让出原文，回到前台立即跟上新句，关闭后事件不可重启计时器', async () => {
  const p = setup();
  p.send = async ({ texts }) => ({translations: ['译' + texts[0]]});
  p.text = 'First.';
  await p.advance();
  assert.equal(p.interval, 100);
  assert.equal(p.visible, '译First.');
  const visibility = hidden => {
    p.document.hidden = hidden;
    p.document.dispatchEvent(new Event('visibilitychange'));
  };
  visibility(true);
  assert.equal(p.interval, 0);
  assert.equal(p.visible, null);
  p.text = 'Another line.';
  p.document.dispatchEvent(new Event('playing'));
  await flush();
  assert.equal(p.calls.length, 1);
  visibility(false);
  await flush();
  assert.equal(p.interval, 100);
  assert.equal(p.visible, '译Another line.');
  assert.equal(p.calls.length, 2);
  p.api.pause();
  visibility(false);
  assert.equal(p.interval, 0);
  p.api.start();
  assert.equal(p.interval, 100);
  p.api.hide();
  visibility(false);
  p.document.dispatchEvent(new Event('yt-navigate-finish'));
  assert.equal(p.interval, 0);
  assert.equal(p.visible, null);
});

test('YouTube 首页降频，进入视频不等下一轮检查，无导航事件也能发现换页', async () => {
  const p = setup('/');
  assert.equal(p.interval, 1000);
  p.location.href = 'https://www.youtube.com/watch?v=one';
  p.text = 'Starting playback.';
  p.document.dispatchEvent(new Event('yt-navigate-finish'));
  await flush();
  assert.equal(p.interval, 100);
  assert.equal(p.visible, '你好');
  p.location.href = 'https://www.youtube.com/results?search_query=test';
  await p.advance();
  assert.equal(p.interval, 1000);
  assert.equal(p.visible, null);
  p.location.href = 'https://www.youtube.com/shorts/two';
  p.text = 'New short.';
  await p.advance(1000);
  assert.equal(p.interval, 100);
  assert.equal(p.calls.at(-1).texts[0], 'New short.');
  assert.equal(p.visible, '你好');
  p.api.hide();
});

test('回到前台时在途旧句不阻塞当前字幕，相同画面仍沿用原请求', async () => {
  for (const changed of [true, false]) {
    const p = setup();
    const pending = [];
    p.send = () => {
      const task = Promise.withResolvers();
      pending.push(task);
      return task.promise;
    };
    p.text = 'First.';
    await p.advance();
    p.text = 'Second.';
    await p.advance();
    p.document.hidden = true;
    p.document.dispatchEvent(new Event('visibilitychange'));
    if (changed) {
      p.video.currentTime = 30;
      p.text = 'Third.';
      p.send = async () => ({ translations: ['第三句'] });
    }
    p.document.hidden = false;
    p.document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    assert.equal(p.calls.length, changed ? 3 : 2);
    if (changed) assert.equal(p.calls.at(-1).context.previous, undefined);
    assert.equal(p.cancelled.length, changed ? 2 : 0);
    pending[0].resolve({ translations: ['第一句'] });
    pending[1].resolve(changed ? { error: 'stale', status: 403 } : { translations: ['第二句'] });
    await flush();
    assert.equal(p.visible, changed ? '第三句' : '第二句');
    assert.deepEqual(p.notices, []);
    p.api.hide();
  }
});

test('恢复显示时按实际对话上下文复用在途首句，只撤销无关请求并隔离迟到失败', async () => {
  for (const elapsed of [5000, 100]) {
    const p = setup();
    const tasks = [];
    p.send = () => {
      const task = Promise.withResolvers();
      tasks.push(task);
      return task.promise;
    };
    p.text = 'First line.';
    await p.advance();
    p.text = 'Second line.';
    await p.advance();
    p.document.hidden = true;
    p.document.dispatchEvent(new Event('visibilitychange'));
    p.elapse(elapsed);
    p.text = 'First line.';
    p.document.hidden = false;
    p.document.dispatchEvent(new Event('visibilitychange'));
    const reuse = elapsed === 5000;
    assert.equal(p.calls.length, reuse ? 2 : 3);
    assert.deepEqual(p.cancelled, reuse ? [2] : [1, 2]);
    if (!reuse) {
      assert.equal(p.calls[2].context.previous, 'Second line.');
      tasks[0].resolve({ translations: ['旧上下文'] });
    }
    tasks[1].resolve({ error: 'stale', status: 403 });
    await flush();
    assert.equal(p.visible, null);
    assert.deepEqual(p.notices, []);
    tasks[reuse ? 0 : 2].resolve({ translations: ['当前字幕'] });
    await flush();
    assert.equal(p.visible, '当前字幕');
    await p.advance();
    assert.equal(p.calls.length, reuse ? 2 : 3);
    p.api.hide();
  }
});

test('唤醒时清理旧句不会缩短字幕服务失败后的退避时间', async () => {
  const p = setup();
  const stale = Promise.withResolvers();
  p.send = async () => p.calls.length === 1 ? stale.promise : { error: 'offline' };
  p.text = 'First line.';
  await p.advance();
  p.text = 'Second line.';
  await p.advance();
  p.document.hidden = true;
  p.document.dispatchEvent(new Event('visibilitychange'));
  p.elapse(500);
  p.text = 'Current line.';
  p.send = async () => ({ translations: ['已恢复'] });
  p.document.hidden = false;
  p.document.dispatchEvent(new Event('visibilitychange'));
  assert.deepEqual(p.cancelled, [1]);
  stale.resolve({ error: 'stale', status: 403 });
  await p.advance(2499);
  assert.equal(p.calls.length, 2);
  await p.advance(1);
  assert.equal(p.calls.length, 3);
  assert.equal(p.visible, '已恢复');
  p.api.hide();
});

test('当前播放画面在画中画或全屏时不降频，其他媒体的展示不唤醒本播放器', async () => {
  const p = setup();
  const fire = name => p.document.dispatchEvent(new Event(name));
  p.document.hidden = true;
  p.document.pictureInPictureElement = p.video;
  p.disabled = false;
  p.text = 'Picture in picture.';
  p.track('v=one&lang=en');
  fire('visibilitychange');
  assert.equal(p.interval, 100);
  await p.advance();
  assert.equal(p.clicks, 0);
  assert.equal(p.downloads.length, 0);
  assert.equal(p.calls.length, 0);
  p.document.pictureInPictureElement = null;
  fire('leavepictureinpicture');
  assert.equal(p.interval, 0);
  p.document.fullscreenElement = { contains: candidate => candidate === p.video };
  fire('fullscreenchange');
  assert.equal(p.interval, 100);
  p.document.fullscreenElement = null;
  p.document.pictureInPictureElement = {};
  fire('enterpictureinpicture');
  assert.equal(p.interval, 0);
  p.api.hide();
});

test('字幕首次显示不滑入，控制栏显隐只做位移，减少动态效果时直接定位', async () => {
  const p = setup();
  p.track('v=one&lang=en');
  await p.advance();
  await p.advance();
  const { style } = p.wrap;
  assert.equal(style.transition, 'none');
  assert.equal(style.translate, '0 -68px');
  p.autoHide = true;
  await p.advance();
  assert.match(style.transition, /^translate 140ms/);
  assert.equal(style.translate, '0 -7px');
  p.motion.matches = true;
  p.autoHide = false;
  await p.advance();
  assert.equal(style.transition, 'none');
  assert.equal(style.translate, '0 -68px');
  assert.equal(p.calls.length, 1);
});

test('CC 晚于 6 秒出现仍能读屏，等待与失败时保持原字幕，失败后再试', async () => {
  const p = setup();
  await p.advance(8000);
  p.disabled = false;
  p.pressed = null;
  await p.advance();
  assert.equal(p.clicks, 0);
  p.pressed = 'false';
  p.text = 'Good morning.';
  p.send = async () => ({ error: 'offline' });
  await p.advance();
  await p.advance();
  assert.equal(p.visible, null);
  assert.equal(p.calls.length, 1);
  assert.deepEqual(p.notices, ['offline']);
  p.send = async () => ({ translations: ['早上好。'] });
  await p.advance(3000);
  await p.advance();
  assert.equal(p.clicks, 1);
  assert.equal(p.visible, '早上好');
  assert.equal(p.recovered, 1);
  p.text = '';
  await p.advance();
  assert.equal(p.visible, null);
});

test('实时字幕降级提示只出现一次，后续失败仍能展示具体原因', async () => {
  const p = setup();
  p.text = 'The first line.';
  p.send = async () => ({ translations: ['第一行'], notice: '已临时改用 Google 翻译' });
  await p.advance();
  p.text = 'The next line.';
  await p.advance();
  p.text = 'Now access is denied.';
  p.send = async () => ({ error: 'AI 服务拒绝访问（401）' });
  await p.advance();
  await p.advance();
  assert.deepEqual(p.notices, ['已临时改用 Google 翻译', 'AI 服务拒绝访问（401）']);
  assert.equal(p.visible, null);
});

test('实时字幕持续逐词更新时有界取样，过时译文不能覆盖新内容', async () => {
  const p = setup('/live/one');
  p.rollup = true;
  for (let i = 0; i < 20; i++) {
    p.text += ' next';
    await p.advance();
  }
  assert.ok(p.calls.length >= 2 && p.calls.length <= 4);
  assert.equal(p.visible, '你好');
  p.text = 'Other topic.';
  await p.advance();
  assert.equal(p.visible, null);
});

test('空轨之后有新轨即恢复。ASR 保留带文字的追加事件，缺段退回读屏', async () => {
  const p = setup('/shorts/one');
  p.events = [];
  p.track('v=one&lang=en&kind=asr');
  await p.advance();
  await p.advance();
  assert.equal(p.downloads.length, 1);
  p.events = [cue(0, 'How'), { ...cue(250, 'are you'), aAppend: 1 }, { ...cue(500, '\n'), aAppend: 1 }];
  p.track('v=one&lang=en&kind=asr');
  await p.advance();
  await p.advance();
  await p.advance();
  assert.equal(p.calls[0].texts[0], 'How are you');
  assert.equal(p.visible, '你好');
  p.video.currentTime = 10;
  p.text = 'Another line.';
  let finish;
  p.send = () => new Promise(resolve => { finish = resolve; });
  await p.advance();
  assert.equal(p.visible, null);
  assert.equal(p.calls.at(-1).texts[0], p.text);
  finish({ translations: ['你好'] });
  await flush();
  assert.equal(p.visible, '你好');
  p.api.hide();
  assert.equal(p.visible, null);
});

test('短问答、停顿和说话人切换各自按时间出现，不把回答提前到提问时', async () => {
  const p = setup();
  p.events = [cue(0, 'Ready?'), cue(500, 'No.'), cue(950, 'Please wait'),
    cue(2100, 'just a bit'), cue(2700, '>> Okay')];
  const lines = ['准备好了吗？', '还没', '等等', '再等一下', '好'];
  p.send = async ({ texts }) => ({ translations: lines.slice(0, texts.length) });
  p.track('v=one&lang=en&kind=asr');
  await p.advance();
  await p.advance();
  assert.deepEqual([...p.calls[0].texts], p.events.map(event => event.segs[0].utf8));
  for (const [i, event] of p.events.entries()) {
    p.video.currentTime = event.tStartMs / 1000;
    await p.advance();
    assert.equal(p.visible, lines[i]);
  }
});

test('自动字幕和人工字幕都保留称谓与人名，换人后单独显示', async () => {
  for (const kind of ['asr', 'manual']) {
    const p = setup();
    p.events = [cue(0, 'Dr.'), cue(120, 'Smith is here'), cue(1200, '>> Thanks.')];
    p.track('v=one&lang=en&kind=' + kind);
    await p.advance();
    assert.deepEqual([...p.calls[0].texts], ['Dr. Smith is here', '>> Thanks.']);
  }
});

test('暂停和快进时只译当前位置，空隙不发请求，回看及恢复播放复用已译句', async () => {
  for (const engine of ['google', 'ai']) {
    const p = setup();
    p.api.setEngine(engine);
    p.events = dialogue(240);
    p.video.paused = true;
    p.text = 'Line 0.';
    p.send = async ({ texts }) => ({ translations: texts.map(text => text.replace('Line ', '字幕')) });
    p.track('v=one&lang=en');
    for (const second of [0, 120, 240, 0]) {
      p.video.currentTime = second;
      p.text = 'Line ' + second / 2 + '.';
      await p.advance();
      assert.equal(p.visible, '字幕' + second / 2 + '.');
      await p.advance(3000);
    }
    p.text = '';
    p.video.currentTime = 1.9;
    await p.advance();
    assert.equal(p.visible, null);
    assert.deepEqual(p.calls.map(c => [...c.texts]), [['Line 0.'], ['Line 60.'], ['Line 120.']]);
    p.video.currentTime = 0;
    p.video.paused = false;
    await p.advance();
    assert.equal(p.calls[3].texts[0], 'Line 1.');
    assert.equal(p.visible, '字幕0.');
  }
});

test('按倍速和播放时间分批补译，不逐句追加，不越过长时间空白或密集对话的上限', async () => {
  for (const [interval, rate, expected] of [[2000, 1, 16], [2000, 2, 16], [2000, 0.5, 2], [150, 1, 16]]) {
    const p = setup();
    p.video.playbackRate = rate;
    p.events = dialogue(240, interval);
    p.track('v=one&lang=en');
    for (let i = 0; i < 10; i++) await p.advance();
    const initial = p.calls.flatMap(c => [...c.texts]);
    assert.equal(initial.length, expected);
    assert.ok(p.calls.length <= 2);
    for (let i = 0; i < 60; i++) {
      p.video.currentTime = i * interval / 1000;
      await p.advance(interval / rate);
      assert.equal(p.visible, '你好');
    }
    const texts = p.calls.flatMap(c => [...c.texts]);
    assert.deepEqual(texts, p.events.slice(0, texts.length).map(e => e.segs[0].utf8));
    assert.ok(p.calls.length < 30);
  }
  const p = setup();
  p.events = [cue(0, 'First.', 1500), cue(60000, 'After music.', 1500)];
  p.track('v=one&lang=en');
  await p.advance();
  p.video.currentTime = 10;
  await p.advance();
  assert.deepEqual(p.calls.map(c => [...c.texts]), [['First.']]);
  p.video.currentTime = 55;
  await p.advance();
  assert.equal(p.calls[1].texts[0], 'After music.');
});

test('正常连续播放两分钟，覆盖当前字幕，不增加请求批次或重复翻译', async () => {
  const p = setup();
  p.events = dialogue(240);
  p.track('v=one&lang=en');
  for (let i = 0; i < 1200; i++) {
    p.video.currentTime = i / 10;
    await p.advance();
  }
  const texts = p.calls.flatMap(c => [...c.texts]);
  assert.ok(p.calls.length <= 6);
  assert.ok(texts.length >= 60 && texts.length <= 76);
  assert.deepEqual(texts, p.events.slice(0, texts.length).map(e => e.segs[0].utf8));
});

test('整轨就绪立即预译，单批失败只延迟该批重试和后台预取，不阻塞快进', async () => {
  const p = setup();
  p.events = dialogue(90);
  let offline = true;
  p.send = async ({ texts }) => offline && texts[0] === 'Line 3.' ? { error: 'offline' }
    : { translations: texts.map(text => text.replace('Line ', '字幕')) };
  p.track('v=one&lang=en');
  await p.advance();
  assert.equal(p.calls.length, 1);
  assert.equal(p.visible, '字幕0.');
  await p.advance();
  assert.equal(p.calls.length, 2);
  p.video.currentTime = 6;
  await p.advance();
  assert.equal(p.visible, null);
  assert.equal(p.calls.length, 2);
  p.video.currentTime = 100;
  await p.advance();
  assert.equal(p.calls.length, 3);
  assert.equal(p.visible, '字幕50.');
  p.video.currentTime = 6;
  offline = false;
  await p.advance(3000);
  assert.equal(p.calls.length, 3);
  await p.advance(2000);
  assert.equal(p.visible, '字幕3.');
});

test('切视频后丢弃旧下载，缺失时长仍能显示，换繁中保留原轨并重新翻译', async () => {
  const p = setup();
  let resolve;
  p.fetch = () => new Promise((done) => { resolve = done; });
  p.track('v=one&lang=en');
  await p.advance();
  p.location.href = 'https://www.youtube.com/watch?v=two';
  p.fetch = async () => response([cue(0, 'Second.')]);
  p.track('v=two&lang=en');
  await p.advance();
  resolve(response([cue(0, 'First.')]));
  await flush();
  await p.advance();
  await p.advance();
  assert.equal(p.calls[0].texts[0], 'Second.');
  assert.equal(p.visible, '你好');
  p.lang = 'zh-TW';
  await p.advance();
  assert.equal(p.calls.at(-1).target, 'zh-TW');
  assert.equal(p.downloads.length, 2);
  p.track('v=two&lang=zh-Hans');
  p.text = '原生中文字幕 AI';
  await p.advance();
  assert.equal(p.visible, null);
  assert.equal(p.calls.length, 2);
});

test('待译与空结果保留原文，切轨后旧翻译不得覆盖新翻译', async () => {
  const p = setup('/embed/one');
  let resolve;
  p.send = () => new Promise((done) => { resolve = done; });
  p.track('v=one&lang=en&name=a');
  await p.advance();
  await p.advance();
  assert.equal(p.visible, null);
  p.send = async () => ({ translations: [''] });
  p.track('v=one&lang=en&name=b');
  await p.advance();
  await p.advance();
  resolve({ translations: ['旧翻译'] });
  await flush();
  await p.advance();
  assert.equal(p.visible, null);
  assert.equal(p.calls.length, 2);
});

test('快进后从当前批次开始预译，切换翻译服务不被旧请求阻塞', async () => {
  const p = setup();
  p.events = dialogue(90);
  p.send = () => new Promise(() => {});
  p.track('v=one&lang=en');
  await p.advance();
  await p.advance();
  assert.equal(p.calls.length, 2);
  p.video.seeking = true;
  p.video.currentTime = 100;
  await p.advance();
  assert.equal(p.calls.length, 2);
  p.video.seeking = false;
  await p.advance();
  assert.equal(p.calls[2].texts[0], 'Line 50.');
  assert.equal(p.calls[2].engine, 'ai');
  p.send = async ({ texts }) => ({ translations: texts.map((s) => s.replace('Line ', '字幕')) });
  p.api.setEngine('ai', true);
  p.api.start({ subtitleEngine: 'ai' });
  await p.advance();
  await p.advance();
  assert.equal(p.calls[3].engine, 'ai');
  assert.equal(p.visible, '字幕50.');
  assert.equal(p.downloads.length, 1);
});

test('拖动中不发请求，暂停后即使先前的两批仍在翻译也可优先翻译落点，迟到结果不覆盖', async () => {
  const p = setup();
  p.events = dialogue(90);
  const pending = [];
  p.send = ({ texts }) => new Promise(done => pending.push(() => done({ translations: texts.map(s => s.replace('Line ', '字幕')) })));
  p.track('v=one&lang=en');
  await p.advance();
  await p.advance();
  assert.equal(p.calls.length, 2);
  p.video.paused = p.video.seeking = true;
  for (const second of [16, 50, 70, 100]) {
    p.video.currentTime = second;
    await p.advance();
    assert.equal(p.visible, null);
  }
  p.video.seeking = false;
  await p.advance();
  assert.equal(p.calls.length, 3);
  assert.deepEqual([...p.calls[2].texts], ['Line 50.']);
  pending[2]();
  await flush();
  assert.equal(p.visible, '字幕50.');
  pending[1]();
  pending[0]();
  await p.advance();
  assert.equal(p.visible, '字幕50.');
  assert.equal(p.calls.length, 3);
});

test('编辑术语不重复翻译暂停画面，AI 下一句或主动重译更新译文，Google 不受影响', async () => {
  for (const engine of ['ai', 'google']) {
    const p = setup();
    p.api.setEngine(engine);
    p.events = dialogue(12);
    p.track('v=one&lang=en');
    await p.advance();
    p.video.paused = true;
    p.send = async ({ texts }) => ({ translations: texts.map(() => '新译法') });
    for (let i = 0; i < 4; i++) {
      p.api.setEngine(undefined, true);
      await p.advance(800);
    }
    assert.equal(p.calls.length, 1);
    assert.equal(p.visible, '你好');
    p.video.currentTime = 2;
    await p.advance();
    assert.equal(p.visible, engine === 'ai' ? '新译法' : '你好');
    p.api.setEngine(undefined, true);
    p.send = async () => ({ translations: ['修改完成'] });
    p.api.start();
    await p.advance();
    assert.equal(p.visible, engine === 'ai' ? '修改完成' : '你好');
    assert.equal(p.calls.length, engine === 'ai' ? 3 : 1);
    assert.equal(p.downloads.length, 1);
  }
});

test('已有原生 CC 不反复切换，迟到的第一条轨不重复触发相同读屏请求', async () => {
  const p = setup();
  p.disabled = false;
  p.pressed = 'true';
  p.text = 'Good morning.';
  p.events = [];
  await p.advance();
  p.track('v=one&lang=en');
  await p.advance();
  await p.advance();
  assert.equal(p.clicks, 0);
  assert.equal(p.calls.length, 1);
  assert.equal(p.visible, '你好');
});

test('暂停时整轨迟到，复用仍在途的当前句读屏译文', async () => {
  const p = setup();
  p.video.paused = true;
  p.events = dialogue(20);
  p.text = 'Line 0.';
  let resolve;
  p.send = () => new Promise(done => { resolve = done; });
  await p.advance();
  p.track('v=one&lang=en');
  await p.advance();
  assert.equal(p.calls.length, 1);
  resolve({ translations: ['当前字幕'] });
  await flush();
  await p.advance();
  assert.equal(p.visible, '当前字幕');
  assert.equal(p.calls.length, 1);
});

test('查看原文时仅保留在途结果，反复切换不重复下载和翻译同一字幕轨', async () => {
  const p = setup();
  let resolve;
  p.send = () => new Promise(done => { resolve = done; });
  p.track('v=one&lang=en');
  await p.advance();
  await p.advance();
  p.api.pause();
  resolve({ translations: ['你好。'], notice: '服务已切换' });
  await p.advance();
  assert.equal(p.visible, null);
  assert.deepEqual(p.notices, []);
  for (let i = 0; i < 5; i++) {
    p.api.start();
    assert.equal(p.visible, '你好');
    p.api.pause();
    assert.equal(p.visible, null);
  }
  assert.equal(p.downloads.length, 1);
  assert.equal(p.calls.length, 1);
});

test('查看原文期间换轨或明确关闭字幕，迟到的旧翻译均不可复用', async () => {
  const p = setup();
  for (const action of [() => p.track('v=one&lang=fr'), () => p.api.hide()]) {
    let resolve;
    p.send = () => new Promise(done => { resolve = done; });
    p.track('v=one&lang=en');
    await p.advance();
    await p.advance();
    p.api.pause();
    action();
    let resolveNew;
    p.send = () => new Promise(done => { resolveNew = done; });
    p.api.start();
    resolve({ translations: ['旧字幕'] });
    await flush();
    assert.equal(p.visible, null);
    resolveNew({ translations: ['新字幕'] });
    await flush();
    assert.equal(p.visible, '新字幕');
  }
  assert.equal(p.downloads.length, 4);
  assert.equal(p.calls.length, 4);
});

test('人工和自动字幕把带姓名的问答分开，保留缩写和句内停顿', async () => {
  for (const kind of ['manual', 'asr']) {
    const p = setup();
    p.events = [cue(0, 'Alice: I mean'), cue(280, 'e.g.'), cue(520, 'this one'), cue(900, 'Bob: okay'), cue(1500, 'Speaker 2: thanks')];
    p.track('v=one&lang=en&kind=' + kind);
    await p.advance();
    assert.deepEqual([...p.calls[0].texts], ['Alice: I mean e.g. this one', 'Bob: okay', 'Speaker 2: thanks']);
  }
});

test('字幕分批只给 AI 带上相邻且已请求的上一句，跳看不带入未观看的内容', async () => {
  for (const engine of ['ai', 'google']) {
    const p = setup();
    p.api.setEngine(engine);
    p.video.paused = true;
    p.events = [cue(0, 'More coffee?'), cue(1000, 'I am good.'), cue(2000, 'How are you?'), cue(3000, 'I am good.')];
    p.track('v=one&lang=en');
    await p.advance();
    p.video.currentTime = 1;
    await p.advance();
    assert.equal(p.calls[1].context.previous, engine === 'ai' ? 'More coffee?' : undefined);
    p.video.currentTime = 3;
    await p.advance();
    assert.equal(p.calls[2].context.previous, undefined);
  }
});

test('YouTube 同批问答和暂停逐句使用同一上文，跨停顿或重叠则不延用', async () => {
  for (const paused of [false, true]) {
    const p = setup();
    p.video.paused = paused;
    p.events = [
      cue(0, 'Pick a camera.', 800), cue(900, 'Which one?', 800), cue(1800, 'The left one.', 800),
      cue(4400, 'Another question?', 1200), cue(5300, 'Yes.', 600)
    ];
    p.track('v=one&lang=en');
    await p.advance();
    if (paused) for (const cue of p.events.slice(1)) {
      p.video.currentTime = cue.tStartMs / 1000;
      await p.advance();
    }
    assert.equal(p.calls.length, paused ? 5 : 1);
    const hints = p.calls.flatMap(({ context }) => context.previousLines || [context.previous || '']);
    assert.deepEqual(hints, ['', 'Pick a camera.', 'Pick a camera.\nWhich one?', '', '']);
    p.api.hide();
  }
});

test('读屏字幕仅在简短追问时补足两句，切换语言和滚动字幕后丢弃旧上下文', async () => {
  const p = setup();
  for (const text of ['Is the render done?', 'Which one?', 'That one.', 'The second clip.']) {
    p.text = text;
    await p.advance(500);
  }
  assert.equal(p.calls[2].context.previous, 'Is the render done?\nWhich one?');
  assert.equal(p.calls[3].context.previous, 'Which one?\nThat one.');
  p.rollup = true;
  p.text = 'A live fragment.';
  await p.advance(1200);
  p.rollup = false;
  p.text = 'What?';
  await p.advance(1200);
  assert.equal(p.calls.at(-1).context.previous, undefined);
  p.lang = 'zh-TW';
  p.text = 'Choose it.';
  await p.advance(500);
  assert.equal(p.calls.at(-1).context.previous, undefined);
  p.api.hide();
});

test('读屏字幕用相邻对话区分重复回答，滚动字幕不额外发送前缀', async () => {
  const p = setup();
  p.api.setEngine('ai');
  for (const text of ['More coffee?', 'I am good.', 'How are you?', 'I am good.']) {
    p.text = text;
    await p.advance(1000);
  }
  assert.deepEqual(p.calls.filter(m => m.texts[0] === 'I am good.').map(m => m.context.previous), ['More coffee?', 'How are you?']);
  p.rollup = true;
  p.text = 'I am good. Keep going.';
  await p.advance(1000);
  assert.equal(p.calls.at(-1).context.previous, undefined);
});

test('后台播放跨场景后同一句读屏字幕丢弃旧问答语境，迟到的旧请求不会覆盖', async () => {
  const p = setup();
  p.text = 'More coffee?';
  await p.advance();
  const pending = Promise.withResolvers();
  p.send = async ({ context }) => context.previous ? pending.promise : { translations: ['我很好'] };
  p.text = 'I am good.';
  await p.advance();
  p.document.hidden = true;
  p.document.dispatchEvent(new Event('visibilitychange'));
  p.video.currentTime = 45;
  p.document.hidden = false;
  p.document.dispatchEvent(new Event('visibilitychange'));
  await flush();
  assert.equal(p.visible, '我很好');
  assert.deepEqual(p.cancelled, [2]);
  pending.resolve({ translations: ['不用了'] });
  await flush();
  assert.equal(p.visible, '我很好');
  assert.equal(p.calls.length, 3);
  p.api.hide();
});

test('YouTube 读屏闪空和原位暂停保留语境，持续同句不重发，长空白后再判短答', async () => {
  const p = setup();
  const show = async (text, delay) => { p.text = text; await p.advance(delay); };
  p.send = async ({ context }) => ({ translations: [context.previous ? '不用了' : '我很好'] });
  await show('More coffee?', 100);
  await show('', 100);
  await show('I am good.', 500);
  assert.equal(p.visible, '不用了');
  await show('I am good.', 3000);
  await show('', 100);
  await show('I am good.', 100);
  p.video.paused = true;
  await show('', 100);
  assert.equal(p.visible, null);
  await show('I am good.', 3000);
  assert.equal(p.visible, '不用了');
  assert.equal(p.calls.length, 2);
  p.video.paused = false;
  await show('', 100);
  p.video.currentTime += 2;
  await show('I am good.', 1900);
  assert.equal(p.visible, '我很好');
  assert.deepEqual(p.calls.map(call => call.context.previous), [undefined, 'More coffee?', undefined]);
  p.api.hide();
});

test('seeked 后立即请求落点，暂停字幕时释放视频事件', async () => {
  const p = setup();
  const events = new Map();
  p.video = { ...p.video, paused: true,
    addEventListener: (name, fn) => events.set(name, fn),
    removeEventListener(name, fn) { if (events.get(name) === fn) events.delete(name); } };
  p.events = dialogue(35);
  p.track('v=one&lang=en');
  await p.advance();
  p.video.currentTime = 30;
  events.get('seeked')();
  assert.deepEqual([...p.calls.at(-1).texts], ['Line 15.']);
  await flush();
  p.api.pause();
  assert.equal(events.size, 0);
});

test('快进后读屏晚更新 40 毫秒，旧句不重发，也不带进新场景', async () => {
  for (const delay of [0, 40]) {
    const p = setup('/live/one'), events = new Map();
    p.video = { ...p.video, addEventListener: (name, fn) => events.set(name, fn),
      removeEventListener: name => events.delete(name) };
    p.send = async ({texts:[text], context}) => ({translations: [
      text === 'I am good.' ? (context.previous ? '不用了' : '我很好') : '译' + text
    ]});
    p.text = 'More coffee?';
    await p.advance();
    p.text = 'I am good.';
    p.video.currentTime = 1.5;
    await p.advance(500);
    assert.equal(p.visible, '不用了');
    p.video.seeking = true;
    events.get('seeking')();
    p.video.currentTime = 98;
    p.video.paused = true;
    p.video.seeking = false;
    if (!delay) p.text = 'The kite is gone.';
    events.get('seeked')();
    await flush();
    if (delay) {
      assert.equal(p.visible, null);
      assert.equal(p.calls.length, 2);
      p.elapse(delay);
      p.text = 'The kite is gone.';
      p.captionChanged();
      await p.advance();
    }
    assert.equal(p.visible, '译The kite is gone.');
    assert.equal(p.calls.length, 3);
    assert.equal(p.calls.at(-1).context.previous, undefined);
    p.api.hide();
  }
});

test('连续快进落点是真正重复的回答，短暂等待后按新位置翻译，旧回包不覆盖', async () => {
  const p = setup('/live/one'), events = new Map(), old = Promise.withResolvers();
  p.video = { ...p.video, paused: true, addEventListener: (name, fn) => events.set(name, fn),
    removeEventListener: name => events.delete(name) };
  p.text = 'More coffee?';
  await p.advance();
  p.send = async ({context}) => context.previous ? old.promise : {translations:['我很好']};
  p.text = 'I am good.';
  p.video.currentTime = 1;
  await p.advance();
  for (const time of [42, 80]) {
    p.video.currentTime = time;
    events.get('seeked')();
    await p.advance(100);
    assert.equal(p.visible, null);
    assert.equal(p.calls.length, 2);
  }
  await p.advance(100);
  assert.equal(p.visible, '我很好');
  assert.deepEqual(p.cancelled, [2]);
  old.resolve({translations:['不用了']});
  await flush();
  assert.equal(p.visible, '我很好');
  assert.equal(p.calls.length, 3);
  p.api.hide();
});

test('整轨迟到后同一句短答再次出现，不沿用上一次读屏对话的译文', async () => {
  const p = setup();
  p.api.setEngine('ai');
  p.video.paused = true;
  p.events = [cue(0, 'I am good.'), cue(1000, 'How are you?'), cue(2000, 'I am good.')];
  p.text = 'I am good.';
  p.send = async ({ texts, context }) => ({ translations: texts.map(t => t === 'How are you?' ? '你好吗' : context.previous ? '我很好' : '不用了') });
  await p.advance();
  p.track('v=one&lang=en');
  await p.advance();
  assert.equal(p.visible, '不用了');
  assert.equal(p.calls.length, 1);
  p.video.currentTime = 1;
  // 播放器读屏可能落后于轨道一个时间片。
  await p.advance();
  assert.equal(p.visible, '你好吗');
  p.video.currentTime = 2;
  p.text = 'I am good.';
  await p.advance();
  assert.equal(p.visible, '我很好');
});

test('连续快进到第三个位置无需等待旧批次，旧请求晚到或失败不改变落点', async () => {
  const p = setup();
  p.events = dialogue(150);
  const waiting = [];
  p.send = ({texts}) => new Promise(resolve => waiting.push(() => resolve({ translations: texts.map(t => '译' + t) })));
  p.track('v=one&lang=en');
  await p.advance();
  await p.advance();
  p.video.paused = true;
  for (const time of [60, 120, 180]) {
    p.video.currentTime = time;
    await p.advance();
    assert.deepEqual([...p.calls.at(-1).texts], ['Line ' + time / 2 + '.']);
  }
  waiting.pop()();
  await flush();
  for (const done of waiting) done();
  await p.advance();
  assert.equal(p.visible, '译Line 90.');
  assert.equal(p.calls.length, 5);
  assert.equal(p.cancelled.length, 4);
});

test('批次中单句空白，暂停在该句时延迟单独补一次，不反复请求', async () => {
  for (const success of [true, false]) {
    const p = setup();
    p.events = dialogue(20);
    p.send = async ({texts}) => ({translations: texts.map(t => t !== 'Line 1.' || (success && p.calls.length > 1) ? '译' + t : '')});
    p.track('v=one&lang=en');
    await p.advance();
    p.video.paused = true;
    p.video.currentTime = 2;
    await p.advance();
    assert.equal(p.visible, null);
    assert.equal(p.calls.length, 1);
    await p.advance(1500);
    assert.deepEqual([...p.calls[1].texts], ['Line 1.']);
    assert.equal(p.visible, success ? '译Line 1.' : null);
    for (let i = 0; i < 8; i++) await p.advance(5000);
    assert.equal(p.calls.length, 2);
  }
});

test('YouTube 字幕校验已明确拒绝的单句，整轨和读屏均不自动补发，下一句可恢复', async () => {
  for (const live of [false, true]) {
    const p = setup();
    p.video.paused = true;
    if (live) p.text = 'Delay: 25 ms.';
    else {
      p.events = [cue(0, 'Delay: 25 ms.', 2000), cue(2000, 'Buffer: 4 GB.', 2000)];
      p.track('v=one&lang=en');
    }
    p.send = async ({texts:[text]}) => text === 'Delay: 25 ms.'
      ? { translations:[''], rejected:[0] } : { translations:['缓冲区 4 GB。'] };
    await p.advance();
    for (let i = 0; i < 12; i++) await p.advance(5000);
    assert.equal(p.calls.length, 1);
    assert.equal(p.visible, null);
    assert.equal(p.api.status(), 'failed');
    assert.equal(p.notices.length, 1);
    p.video.currentTime = 2.1;
    if (live) p.text = 'Buffer: 4 GB.';
    await p.advance();
    assert.equal(p.visible, '缓冲区 4 GB');
    assert.equal(p.api.status(), 'active');
    assert.equal(p.calls.length, 2);
    p.api.hide();
  }
});

test('YouTube 预取的拒绝项只在播放到该句时提示，下一条已译字幕清除提示', async () => {
  const p = setup();
  p.events = dialogue(3);
  p.send = async () => ({ translations:['第一句', '', '第三句'], rejected:[1] });
  p.track('v=one&lang=en');
  await p.advance();
  assert.equal(p.visible, '第一句');
  assert.deepEqual(p.notices, []);
  p.video.paused = true;
  p.video.currentTime = 2;
  await p.advance();
  await p.advance(30000);
  assert.equal(p.visible, null);
  assert.equal(p.api.status(), 'failed');
  assert.equal(p.notices.length, 1);
  p.video.currentTime = 4;
  await p.advance();
  assert.equal(p.visible, '第三句');
  assert.equal(p.recovered, 1);
  assert.equal(p.calls.length, 1);
  p.api.hide();
});

test('YouTube 整轨接手读屏中已经被拒绝的同一句，暂停不重复发起请求', async () => {
  const p = setup();
  const result = Promise.withResolvers();
  p.video.paused = true;
  p.text = 'Delay: 25 ms.';
  p.events = [cue(0, p.text, 2000)];
  p.send = () => result.promise;
  await p.advance();
  p.track('v=one&lang=en');
  await p.advance();
  result.resolve({ translations:[''], rejected:[0] });
  await flush();
  await p.advance(2000);
  assert.equal(p.calls.length, 1);
  assert.equal(p.visible, null);
  assert.equal(p.notices.length, 1);
  p.api.hide();
});

test('同批校验拒绝的字幕不跟网络失败重试，已译句保留', async () => {
  const p = setup();
  p.events = dialogue(3);
  p.send = async () => p.calls.length === 1
    ? {translations:['', '', '第三句'], rejected:[0], failure:{error:'offline', status:503, failed:[1]}}
    : {translations:['第二句']};
  p.track('v=one&lang=en');
  await p.advance();
  assert.deepEqual([...p.calls[0].texts], ['Line 0.', 'Line 1.', 'Line 2.']);
  p.video.paused = true;
  p.video.currentTime = 2;
  await p.advance(4999);
  assert.equal(p.calls.length, 1);
  await p.advance(1);
  assert.deepEqual([...p.calls[1].texts], ['Line 1.']);
  assert.equal(p.visible, '第二句');
  p.video.currentTime = 4;
  await p.advance();
  assert.equal(p.visible, '第三句');
  p.video.currentTime = 0;
  await p.advance(60000);
  assert.equal(p.visible, null);
  assert.equal(p.api.status(), 'failed');
  assert.equal(p.calls.length, 2);
  p.api.hide();
});

test('慢连接在剩余八秒时补齐下一批，快连接保持六秒阈值，两者都限制预取量', async () => {
  for (const slow of [false, true]) {
    const p = setup();
    p.events = dialogue(90);
    const waiting = [];
    p.send = ({texts}) => new Promise(resolve => waiting.push(() => resolve({translations: texts.map(() => '译文')})));
    p.track('v=one&lang=en');
    await p.advance();
    await p.advance();
    await p.advance(slow ? 4200 : 200);
    for (const done of waiting.splice(0)) done();
    await flush();
    assert.equal(p.calls.flatMap(c => c.texts).length, 16);
    p.video.currentTime = 24;
    await p.advance();
    assert.equal(p.calls.length, slow ? 3 : 2);
    p.video.currentTime = 26;
    await p.advance();
    assert.equal(p.calls.length, 3);
    assert.ok(p.calls[2].texts.length <= 16);
  }
});

test('人工和自动字幕优先在较长的日韩分句边界断开，不改变出现时间', async () => {
  for (const kind of ['manual', 'asr']) {
    const p = setup();
    const first = '新しい翻訳モデルについて詳しく説明します、';
    const second = 'それでは始めましょう。';
    p.events = [cue(0, first, 1300), cue(1320, second, 1600)];
    if (kind === 'asr') p.events = [{tStartMs:0,segs:[{utf8:first},{utf8:second,tOffsetMs:1320}]}];
    p.send = async () => ({translations:['我们详细介绍新模型','开始吧']});
    p.track('v=one&lang=en&kind=' + kind);
    await p.advance();
    assert.deepEqual([...p.calls[0].texts], [first, second]);
    assert.equal(p.visible, '我们详细介绍新模型');
    p.video.currentTime = 1.32;
    await p.advance();
    assert.equal(p.visible, '开始吧');
  }
});

test('播放时消除短空隙闪烁，暂停及长停顿恢复原生时间边界', async () => {
  const p = setup();
  p.events = [cue(0, 'Here.', 900), cue(1000, 'Now.', 800), cue(3000, 'Later.', 500)];
  p.send = async () => ({translations:['这里','现在','稍后']});
  p.track('v=one&lang=en');
  await p.advance();
  p.video.currentTime = 0.95;
  await p.advance();
  assert.equal(p.visible, '这里');
  p.video.paused = true;
  await p.advance();
  assert.equal(p.visible, null);
  p.video.paused = false;
  p.video.currentTime = 1.2;
  await p.advance();
  assert.equal(p.visible, '现在');
  p.video.currentTime = 2;
  await p.advance();
  assert.equal(p.visible, null);
});

test('读屏快进取消过时请求，暂停时同一空白字幕最多重试一次', async () => {
  const p = setup();
  let seek;
  p.video = {...p.video, paused:true, addEventListener(name, fn) { if (name === 'seeked') seek = fn; }};
  p.send = () => new Promise(() => {});
  p.text = 'First.';
  await p.advance();
  p.text = 'Second.';
  await p.advance();
  p.text = 'Third.';
  p.send = async () => ({ translations:[''] });
  seek();
  await flush();
  assert.equal(p.cancelled.length, 2);
  assert.equal(p.calls.at(-1).texts[0], 'Third.');
  for (let i = 0; i < 6; i++) await p.advance(3000);
  assert.equal(p.calls.length, 4);
  assert.equal(p.visible, null);
  p.text = 'Next.';
  p.send = async () => ({ translations:['下一句'] });
  await p.advance();
  await p.advance();
  assert.equal(p.visible, '下一句');
});

test('读屏译文到达时立即显示，期间换句不显示旧译文也不额外发请求', async () => {
  for (const changed of [true, false]) {
    const p = setup('/live/one');
    let finish;
    p.send = () => new Promise(resolve => { finish = resolve; });
    p.text = 'First line.';
    await p.advance();
    assert.equal(p.visible, null);
    if (changed) p.text = 'Something new.';
    finish({ translations: ['第一句'] });
    await flush();
    assert.equal(p.visible, changed ? null : '第一句');
    assert.equal(p.calls.length, 1);
    if (changed) {
      await p.advance();
      assert.equal(p.calls[1].texts[0], p.text);
    }
  }
});

test('英文全名和不带空格的中文说话人单独成句，跨条日文及英文分词保留', async () => {
  for (const kind of ['manual', 'asr']) {
    const p = setup();
    p.events = ['Look', 'here', 'Mary Jane: Please', '小明：わかり', 'ました', '、ありがとう', '太郎：はい']
      .map((text, i) => cue(i * 300, text, 300));
    p.track('v=one&lang=ja&kind=' + kind);
    await p.advance();
    assert.deepEqual([...p.calls[0].texts], ['Look here', 'Mary Jane: Please', '小明：わかりました、ありがとう', '太郎：はい']);
  }
});

test('倍速播放跨过字幕边界后立即暂停，当场显示落点且不追加预取', async () => {
  const p = setup();
  const events = new Map();
  p.video = { ...p.video, playbackRate: 2,
    addEventListener: (name, fn) => events.set(name, fn),
    removeEventListener(name, fn) { if (events.get(name) === fn) events.delete(name); } };
  p.events = [cue(0, 'First sentence.', 2100), cue(2100, 'Second sentence.', 2400)];
  p.send = async ({ texts }) => ({ translations: texts.map(t => t.startsWith('First') ? '第一句' : '第二句') });
  p.track('v=one&lang=en');
  await p.advance();
  p.video.currentTime = 2.04;
  await p.advance();
  assert.equal(p.visible, '第一句');
  const before = p.calls.length;
  p.video.currentTime = 2.16;
  p.video.paused = true;
  events.get('pause')?.();
  assert.equal(p.visible, '第二句');
  assert.equal(p.calls.length, before);
  p.api.hide();
  assert.equal(events.size, 0);
});

test('读屏模式在暂停后才换行，立即让出原文，有缓存直接切换且不重复发送', async () => {
  const p = setup();
  const events = new Map();
  p.video = { ...p.video, playbackRate: 2,
    addEventListener: (name, fn) => events.set(name, fn),
    removeEventListener(name, fn) { if (events.get(name) === fn) events.delete(name); } };
  p.send = async ({ texts }) => ({ translations: [texts[0] === 'First.' ? '上一句' : '键盘操作'] });
  p.text = 'First.';
  await p.advance();
  assert.equal(p.visible, '上一句');
  p.video.paused = true;
  events.get('pause')();
  p.text = 'Keyboard.';
  p.captionChanged?.();
  assert.equal(p.visible, null);
  assert.equal(p.calls.length, 1);
  await p.advance();
  assert.equal(p.visible, '键盘操作');
  assert.equal(p.calls.length, 2);
  p.video.paused = false;
  await p.advance();
  assert.ok(!p.captionChanged);
  p.text = 'First.';
  events.get('seeked')();
  await flush();
  assert.equal(p.visible, '上一句');
  p.video.paused = true;
  events.get('pause')();
  p.text = 'Keyboard.';
  p.captionChanged?.();
  assert.equal(p.visible, '键盘操作');
  assert.equal(p.calls.length, 2);
  p.api.hide();
  assert.ok(!p.captionChanged);
  assert.equal(events.size, 0);
});

test('鉴权失败后暂停、跳转都不再请求，改好连接后可翻译落点', async () => {
  for (const live of [true, false]) {
    const p = setup();
    p.video.paused = true;
    if (live) p.text = 'First line.';
    else { p.events = dialogue(12); p.track('v=one&lang=en'); }
    p.send = async () => ({ error: '拒绝访问', status: 401 });
    await p.advance();
    await p.advance();
    for (let i = 0; i < 60; i++) await p.advance(1000);
    p.video.currentTime = 4;
    if (live) p.text = 'Different line.';
    await p.advance();
    assert.equal(p.calls.length, 1);
    assert.equal(p.visible, null);
    assert.equal(p.notices.length, 1);
    p.send = async () => ({ translations: ['已恢复'] });
    p.api.setEngine(undefined, true);
    await p.advance();
    assert.equal(p.calls.length, 2);
    assert.equal(p.visible, '已恢复');
  }
});

test('YouTube 余额不足时停止请求，跳转不绕开，修复连接后继续', async () => {
  for (const live of [true, false]) {
    const p = setup();
    p.video.paused = true;
    if (live) p.text = 'First.';
    else { p.events = dialogue(12); p.track('v=one&lang=en'); }
    p.send = async () => ({ error: 'payment', status: 402 });
    await p.advance();
    p.video.currentTime = 10;
    if (live) p.text = 'Next.';
    await p.advance(60000);
    assert.equal(p.api.status(), 'payment');
    assert.equal(p.calls.length, 1);
    p.send = async () => ({ translations: ['已恢复'] });
    p.api.setEngine(undefined, true);
    await p.advance();
    assert.equal(p.visible, '已恢复');
    p.api.hide();
  }
});

test('限流等待覆盖字幕切换和跳转，按服务给出的时间恢复，普通故障退避', async () => {
  for (const live of [true, false]) {
    const p = setup();
    p.video.paused = true;
    if (live) p.text = 'First line.';
    else { p.events = dialogue(8); p.track('v=one&lang=en'); }
    p.send = async () => ({ error: '过于频繁', status: 429, retryAfterMs: 30000 });
    await p.advance();
    assert.equal(p.calls.length, 1);
    p.video.currentTime = 6;
    if (live) p.text = 'Another line.';
    await p.advance(29999);
    assert.equal(p.calls.length, 1);
    p.send = async () => ({ translations: ['重试成功'] });
    await p.advance(1);
    assert.equal(p.calls.length, 2);
    assert.equal(p.visible, '重试成功');
  }
  for (const live of [true, false]) {
    const p = setup();
    p.video.paused = true;
    if (live) p.text = 'First line.';
    else p.track('v=one&lang=en');
    p.send = async () => ({ error: 'offline' });
    await p.advance();
    for (let i = 0; i < 59; i++) await p.advance(1000);
    assert.equal(p.calls.length, live ? 5 : 4);
    assert.equal(p.notices.length, 1);
  }
});

test('旧连接的迟到 403 不阻止新连接，重新开启可手动重试鉴权', async () => {
  const p = setup();
  p.video.paused = true;
  p.text = 'Morning.';
  const late = Promise.withResolvers();
  p.send = () => late.promise;
  await p.advance();
  p.api.setEngine(undefined, true);
  late.resolve({error:'Forbidden', status:403});
  await flush();
  assert.equal(p.notices.length, 0);
  p.send = async () => ({error:'Forbidden',status:403});
  await p.advance();
  await p.advance(30000);
  assert.equal(p.calls.length, 2);
  p.api.hide();
  p.send = async () => ({translations:['早安']});
  p.api.start();
  await p.advance();
  assert.equal(p.visible, '早安');
});

test('暂停时编辑术语并遇到旧请求失败，不能每次轮询都重发', async () => {
  for (const live of [true, false]) {
    const p = setup();
    p.video.paused = true;
    if (live) p.text = 'First.';
    else { p.events = dialogue(6); p.track('v=one&lang=en'); }
    const old = Promise.withResolvers();
    p.send = () => old.promise;
    await p.advance();
    p.api.setEngine(undefined, true, false);
    old.resolve({error:'offline'});
    await flush();
    for (let i = 0; i < 30; i++) await p.advance(250);
    assert.equal(p.calls.length, 1);
    p.send = async () => ({translations:['新译法']});
    if (live) p.text = 'Next.';
    else p.video.currentTime = 2;
    await p.advance();
    assert.equal(p.visible, '新译法');
    p.api.hide();
  }
});

test('YouTube 按实际播放时间报告检测、未读到字幕、原生中文与已显示译文', async () => {
  const p = setup();
  assert.equal(p.api.status(), 'detecting');
  p.video.paused = true;
  await p.advance(90000);
  assert.equal(p.api.status(), 'waiting');
  p.video.currentTime = 800;
  p.video.paused = false;
  await p.advance();
  assert.equal(p.api.status(), 'detecting');
  for (let i = 0; i < 16; i++) { p.video.currentTime += .5; await p.advance(500); }
  assert.equal(p.api.status(), 'empty');
  p.text = '已有中文';
  await p.advance();
  assert.equal(p.api.status(), 'native');
  assert.equal(p.calls.length, 0);
  p.text = 'Late dialogue.';
  await p.advance();
  await p.advance();
  assert.equal(p.visible, '你好');
  assert.equal(p.api.status(), 'active');
  p.api.hide();
  assert.equal(p.api.status(), 'off');
});
