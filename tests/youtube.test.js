// node --test tests/youtube.test.js
// 只加载 content.js 中的 YouTube 闭包，用可控时钟和播放器验证可见结果与请求。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../extension/content/content.js'), 'utf8');
const moduleCode = source.match(/const subtitles = \(\(\) => \{[\s\S]*?\n  \}\)\(\);/)[0];
const flush = () => new Promise((resolve) => setImmediate(resolve));
const cue = (tStartMs, utf8, dDurationMs) => ({ tStartMs, segs: [{ utf8 }], dDurationMs });
const response = (events) => ({ ok: true, text: async () => JSON.stringify({ events }) });

function setup(path = '/watch?v=one') {
  const location = new URL(path, 'https://www.youtube.com');
  let now = 10000, tick, remember, line;
  const calls = [], downloads = [], notices = [];
  const state = {
    lang: 'zh-CN', text: '', rollup: false, clicks: 0, disabled: true, pressed: 'false',
    video: { currentTime: 0 }, events: [cue(0, 'Hello world.')],
    fetch: async () => response(state.events),
    send: async ({ texts }) => ({ translations: texts.map(() => '你好。') }),
    track(query) { remember({ getEntries: () => [{ name: location.origin + '/api/timedtext?' + query }] }); },
    async advance(ms = 100) { now += ms; tick(); await flush(); },
    get visible() { return document.adoptedStyleSheets.length ? line.textContent : null; },
    location, calls, downloads, notices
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
    classList: { contains: () => false }, append(node) { node.parentElement = player; node.isConnected = true; }
  };
  const document = {
    title: 'Demo', adoptedStyleSheets: [],
    querySelector: (s) => s === '#movie_player' ? player : null,
    createElement(name) {
      const node = { dataset: {}, style: { setProperty() {} }, attachShadow: () => node, setAttribute() {}, append() {}, remove() {} };
      if (name === 'span') line = node;
      return node;
    }
  };
  const window = {};
  state.api = vm.runInNewContext(moduleCode + '\nsubtitles', {
    location, window, top: window, document, URL, URLSearchParams, AbortController,
    setTimeout, clearTimeout, setInterval: (fn) => { tick = fn; }, clearInterval() {},
    Date: { now: () => now },
    observer: { takeRecords() {} }, flushPageMutations() {}, toast: { show: msg => notices.push(msg) },
    PerformanceObserver: class { constructor(fn) { remember = fn; } observe() {} disconnect() {} },
    CSSStyleSheet: class { replaceSync() {} },
    escapeHTML: (s) => s, decodeHTML: (s) => s,
    subtitleTarget: () => state.lang,
    fetch(url, init) { downloads.push(url); return state.fetch(url, init); },
    send(msg) { calls.push(msg); return state.send(msg); }
  });
  state.api.start();
  return state;
}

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
  p.send = async () => ({ translations: ['早上好。'] });
  await p.advance(3000);
  await p.advance();
  assert.equal(p.clicks, 1);
  assert.equal(p.visible, '早上好');
  p.text = '';
  await p.advance();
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
  await p.advance();
  assert.equal(p.visible, null);
  assert.equal(p.calls.at(-1).texts[0], p.text);
  await p.advance();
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

test('整轨就绪立即预译，单批失败只延迟该批重试和后台预取，不阻塞快进', async () => {
  const p = setup();
  p.events = Array.from({ length: 90 }, (_, i) => cue(i * 2000, 'Line ' + i + '.', 1500));
  let offline = true;
  p.send = async ({ texts }) => offline && texts[0] === 'Line 16.' ? { error: 'offline' }
    : { translations: texts.map(text => text.replace('Line ', '字幕')) };
  p.track('v=one&lang=en');
  await p.advance();
  assert.equal(p.calls.length, 2);
  assert.equal(p.visible, '字幕0.');
  p.video.currentTime = 32;
  await p.advance();
  assert.equal(p.visible, null);
  assert.equal(p.calls.length, 2);
  p.video.currentTime = 100;
  await p.advance();
  assert.equal(p.calls.length, 3);
  assert.equal(p.visible, '字幕50.');
  p.video.currentTime = 32;
  offline = false;
  await p.advance(3000);
  assert.equal(p.calls.length, 3);
  await p.advance(2000);
  assert.equal(p.visible, '字幕16.');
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
  p.events = Array.from({ length: 90 }, (_, i) => cue(i * 2000, `Line ${i}.`, 1500));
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
  assert.equal(p.calls[2].texts[0], 'Line 48.');
  assert.equal(p.calls[2].engine, 'google');
  p.send = async ({ texts }) => ({ translations: texts.map((s) => s.replace('Line ', '字幕')) });
  p.api.setEngine('ai');
  await p.advance();
  await p.advance();
  assert.equal(p.calls[3].engine, 'ai');
  assert.equal(p.visible, '字幕50.');
  assert.equal(p.downloads.length, 1);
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
