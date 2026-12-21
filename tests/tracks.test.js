const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const script = fs.readFileSync(require.resolve('../extension/content/video-tracks.js'), 'utf8');
const flush = () => new Promise((resolve) => setImmediate(resolve));
const cue = (text, startTime = 0) => ({ text, startTime, endTime: startTime + 2 });

function track(cues, mode = 'showing', language = 'en') {
  return Object.assign(new EventTarget(), { kind: 'captions', language, cues, activeCues: cues.slice(0, 1), mode });
}

function video(...textTracks) {
  const parentElement = { append(node) { node.parentElement = this; this.node = node; } };
  return Object.assign(new EventTarget(), {
    parentElement, textTracks, currentTime: .5, currentSrc: 'clip', paused: false,
    checkVisibility: () => true,
    getBoundingClientRect: () => ({ width: 640, height: 360, top: 0, left: 0, right: 640, bottom: 360 })
  });
}

function setup(videos, options) {
  const calls = [], warnings = [];
  const document = Object.assign(new EventTarget(), {
    adoptedStyleSheets: [], getElementsByTagName: () => videos,
    createElement: () => ({
      style: {}, setAttribute() {},
      attachShadow() { return { append: (node) => { this.line = node; } }; },
      remove() { if (this.parentElement) delete this.parentElement.node; this.parentElement = null; }
    })
  });
  let scan, now = 10000;
  const context = {
    Date: { now: () => now },
    MutationObserver: class { observe() {} disconnect() {} },
    CSSStyleSheet: class { replaceSync() {} },
    document, innerWidth: 1000, innerHeight: 800, scrollX: 0, scrollY: 0,
    setInterval(fn) { scan = fn; return 1; }, clearInterval() { scan = null; }
  };
  vm.runInNewContext(script, context);
  const module = context.VersoVideoTracks({
    async translate(texts) { calls.push([...texts]); return texts.map((text) => '译' + text); },
    warn: (text) => warnings.push(text), ...options
  });
  module.start();
  return { module, document, calls, warnings, scan(ms = 0) { now += ms; scan(); }, polling: () => !!scan };
}

test('无视频、页面隐藏和移除视频后不轮询，播放和回到前台能恢复，销毁后不复活', () => {
  const videos = [];
  const { module, document, scan, polling } = setup(videos);
  assert.equal(polling(), false);
  videos.push(video());
  document.dispatchEvent(new Event('playing'));
  assert.equal(polling(), true);
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(polling(), false);
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(polling(), true);
  videos.pop();
  scan();
  assert.equal(polling(), false);
  module.destroy();
  videos.push(video());
  document.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(polling(), false);
});

test('显示中的字幕按时间预译、跳转，保留原 WebVTT 格式和播放器的新改动', async () => {
  const cues = Array.from({ length: 60 }, (_, i) => cue('line ' + i, i * 2));
  cues[0].text = '<i>One</i>';
  cues[0].getCueAsHTML = () => ({ textContent: 'One' });
  const trackEn = track(cues, 'showing', 'en-US');
  const player = video(trackEn);
  const { module, calls } = setup([player]);
  await flush();
  assert.equal(cues[0].text, '译One');
  assert.deepEqual(calls[0].slice(0, 3), ['One', 'line 1', 'line 2']);
  assert.ok(calls[0].length < cues.length);
  player.currentTime = 90.5;
  trackEn.activeCues = [cues[45]];
  player.dispatchEvent(new Event('seeked'));
  await flush();
  assert.equal(cues[0].text, '<i>One</i>');
  assert.equal(cues[45].text, '译line 45');
  cues[45].text = 'player update';
  module.hide();
  assert.equal(cues[45].text, 'player update');
});

test('动态多视频仅处理可见播放中的字幕，关闭或移除后恢复原模式', async () => {
  const videos = [];
  const { module, document, calls, scan } = setup(videos);
  const first = video(track([cue('A')], 'disabled'));
  const second = video(track([cue('B')], 'hidden'));
  const third = video(track([cue('C')]));
  third.paused = true;
  const fourth = video(track([cue('D')]));
  fourth.checkVisibility = () => false;
  videos.push(first, second, third, fourth);
  document.dispatchEvent(new Event('playing'));
  await flush();
  assert.deepEqual(calls, [['A'], ['B']]);
  assert.equal(first.textTracks[0].mode, 'hidden');
  assert.equal(first.parentElement.node.line.textContent, '译A');
  assert.equal(second.parentElement.node.line.textContent, '译B');
  videos.shift();
  scan();
  assert.equal(first.textTracks[0].mode, 'disabled');
  assert.equal(first.parentElement.node, undefined);
  module.destroy();
  assert.equal(second.textTracks[0].mode, 'hidden');
  assert.equal(second.parentElement.node, undefined);
});

test('跳过元数据、已选中文轨和未标明语言的中文句子，识别未标注英文', async () => {
  const meta = track([cue('private metadata')]);
  meta.kind = 'metadata';
  const original = track([cue('Hello'), cue('这是中文 AI 字幕', 2)], 'showing', '');
  const chinese = video(track([cue('原文')], 'showing', 'zh-CN'), track([cue('English')], 'disabled'));
  const { module, calls } = setup([video(meta, original), chinese]);
  await flush();
  assert.deepEqual(calls, [['Hello']]);
  assert.equal(original.cues[0].text, '译Hello');
  assert.equal(chinese.textTracks[1].mode, 'disabled');
  module.hide();
  assert.equal(original.cues[0].text, 'Hello');
});

test('X 等站点迟到的 disabled 轨会启用 hidden，延迟加载后开始翻译并避免与 DOM 重叠', async () => {
  const player = video();
  let caption;
  player.closest = () => ({ querySelector: () => caption });
  const { module, scan } = setup([player]);
  player.currentTime = 3;
  const native = track([], 'disabled');
  player.textTracks.push(native);
  scan();
  assert.equal(native.mode, 'hidden');
  native.cues = native.activeCues = [cue('C', 2)];
  native.dispatchEvent(new Event('cuechange'));
  await flush();
  assert.equal(player.parentElement.node.line.textContent, '译C');
  caption = { innerText: '原生中文', style: {}, isConnected: true, checkVisibility: () => true };
  scan();
  assert.equal(player.parentElement.node, undefined);
  module.hide();
});

test('仅 video 全屏时临时启用原生显示，退出全屏及视频回收后恢复', async () => {
  const native = track([cue('A')], 'disabled');
  const player = video(native);
  const { document } = setup([player]);
  await flush();
  document.fullscreenElement = player;
  document.dispatchEvent(new Event('fullscreenchange'));
  assert.equal(native.mode, 'showing');
  assert.equal(native.cues[0].text, '译A');
  assert.equal(player.parentElement.node, undefined);
  document.fullscreenElement = null;
  document.dispatchEvent(new Event('fullscreenchange'));
  assert.equal(native.mode, 'hidden');
  assert.equal(native.cues[0].text, 'A');
  assert.equal(player.parentElement.node.line.textContent, '译A');
  player.dispatchEvent(new Event('emptied'));
  assert.equal(native.mode, 'disabled');
  assert.equal(player.parentElement.node, undefined);
});

test('服务失效时 hidden 轨保留当前原文，停用时恢复并清理', async () => {
  const native = track([cue('A')], 'disabled');
  const player = video(native);
  const { module, warnings } = setup([player], { translate: async () => [''] });
  await flush();
  assert.equal(warnings.length, 1);
  assert.equal(player.parentElement.node.line.textContent, 'A');
  module.destroy();
  assert.equal(native.mode, 'disabled');
  assert.equal(player.parentElement.node, undefined);
});

test('普通视频字幕在同一次故障期间只提示一次，恢复后再次失败会重新提示', async () => {
  const native = track([cue('First')]);
  const player = video(native);
  let offline = true, recoveries = 0;
  const { module, scan, warnings } = setup([player], {
    async translate(texts) {
      if (offline) throw new Error('offline');
      return texts.map(() => '已恢复');
    },
    recovered: () => recoveries++
  });
  await flush();
  scan(5001);
  await flush();
  assert.equal(warnings.length, 1);
  assert.equal(recoveries, 0);
  offline = false;
  scan(5001);
  await flush();
  assert.equal(recoveries, 1);
  assert.equal(native.cues[0].text, '已恢复');
  offline = true;
  native.cues.push(cue('Next', 2));
  native.activeCues = [native.cues[1]];
  player.currentTime = 2.5;
  scan();
  await flush();
  assert.equal(warnings.length, 2);
  assert.match(warnings[1], /offline/);
  module.hide();
});

test('同时播放多个视频时，另一视频翻译正常不会清除故障提示', async () => {
  const broken = video(track([cue('Broken')]));
  const healthy = video(track([cue('Healthy')]));
  let recoveries = 0;
  const { module, warnings } = setup([broken, healthy], {
    async translate(texts) { return texts.map(text => text === 'Broken' ? '' : '译文'); },
    recovered: () => recoveries++
  });
  await flush();
  assert.equal(warnings.length, 1);
  assert.equal(recoveries, 0);
  broken.dispatchEvent(new Event('emptied'));
  assert.equal(recoveries, 1);
  module.hide();
  assert.equal(recoveries, 1);
});

test('切换字幕服务清除旧降级提示，忽略迟到的旧请求，切回后能重新提示', async () => {
  const source = fs.readFileSync(require.resolve('../extension/content/content.js'), 'utf8');
  const binding = source.slice(source.indexOf('let videoActive ='), source.indexOf('function countBlockedFrames()'));
  const messages = [];
  let io, send;
  const setVideo = vm.runInNewContext(binding + '\nsetVideo', {
    youtubePage: false, location: { hostname: 'video.example' }, subtitleTarget: () => 'zh-CN',
    VersoVideoTracks(hooks) { io = hooks; return { hide() {}, start() {} }; },
    escapeHTML: value => value, decodeHTML: value => value, send: request => send(request),
    toast: { show: text => messages.push(text), clearCaption: reset => { if (reset) messages.push('清除'); } }
  });
  setVideo(true, 'ai');
  messages.length = 0;
  send = async () => ({ translations: ['译文'], notice: '临时改用 Google' });
  await io.translate(['First']);
  await io.translate(['Next']);
  assert.deepEqual(messages, ['临时改用 Google']);
  const { promise, resolve } = Promise.withResolvers();
  send = () => promise;
  const pending = io.translate(['Late']);
  setVideo(true, 'google');
  assert.deepEqual(messages, ['临时改用 Google', '清除']);
  setVideo(true, 'ai');
  resolve({ translations: ['旧译文'], notice: '旧提示' });
  await pending;
  send = async () => ({ translations: ['译文'], notice: '再次临时改用 Google' });
  await io.translate(['Last']);
  assert.deepEqual(messages, ['临时改用 Google', '清除', '清除', '再次临时改用 Google']);
});

test('切换视频拒绝过期结果，失败保留原文并限制重试', async () => {
  const original = track([cue('Original')]);
  const player = video(original);
  const { promise, resolve } = Promise.withResolvers();
  let attempts = 0;
  const { module, scan, warnings } = setup([player], {
    async translate() { if (++attempts === 1) return promise; throw new Error('offline'); }
  });
  player.currentSrc = 'another clip';
  scan();
  resolve(['stale']);
  await flush();
  scan();
  assert.equal(original.cues[0].text, 'Original');
  assert.equal(attempts, 2);
  assert.equal(warnings.length, 1);
  module.hide();
});

test('X 开启 CC 后保留 clone 轨并从完整英文轨预译。关闭翻译恢复原生显示', async () => {
  const clone = Object.assign(track([cue('Hello')], 'showing', ''), { label: 'clone' });
  const english = track([cue('Hello'), cue('Tomorrow', 2)], 'hidden');
  const player = video(english, clone);
  player.toggleAttribute = (_, value) => { player.covered = value; };
  const { module, calls, document } = setup([player]);
  assert.equal(!!player.covered, false);
  await flush();
  assert.deepEqual(calls, [['Hello', 'Tomorrow']]);
  assert.equal(clone.cues[0].text, 'Hello');
  assert.equal(player.covered, true);
  assert.equal(player.parentElement.node.line.textContent, '译Hello');
  module.hide();
  assert.equal(player.covered, false);
  assert.equal(document.adoptedStyleSheets.length, 0);
  assert.equal(english.mode, 'hidden');
});

test('只有字幕容器时保留未译原文，新句出现后清掉旧译文，关闭恢复透明度', async () => {
  const player = video();
  const caption = { innerText: 'Hi there', style: { opacity: '.9' }, isConnected: true, checkVisibility: () => true };
  player.closest = () => ({ querySelector: () => caption });
  const { module, scan } = setup([player]);
  assert.equal(caption.style.opacity, '.9');
  await flush();
  assert.equal(caption.style.opacity, '0');
  assert.equal(player.parentElement.node.line.textContent, '译Hi there');
  caption.innerText = 'Next line';
  scan();
  assert.equal(player.parentElement.node, undefined);
  assert.equal(caption.style.opacity, '.9');
  await flush();
  assert.equal(player.parentElement.node.line.textContent, '译Next line');
  module.hide();
  assert.equal(caption.style.opacity, '.9');
});

test('原生字幕暂停和跳转只翻当前句，停在空白处不发送后续字幕，恢复播放后再预取', async () => {
  const cues = Array.from({ length: 30 }, (_, i) => cue('Line ' + i, i * 3));
  const captions = track(cues);
  const player = video(captions);
  player.played = { length: 1 };
  player.paused = true;
  const { calls, module, scan } = setup([player]);
  await flush();
  assert.deepEqual(calls, [['Line 0']]);
  player.currentTime = 17.5;
  captions.activeCues = [];
  player.dispatchEvent(new Event('seeked'));
  await flush();
  assert.equal(calls.length, 1);
  player.currentTime = 30;
  captions.activeCues = [cues[10]];
  player.dispatchEvent(new Event('seeked'));
  await flush();
  assert.deepEqual(calls[1], ['Line 10']);
  assert.equal(cues[10].text, '译Line 10');
  player.paused = false;
  scan();
  await flush();
  assert.equal(calls.length, 3);
  assert.equal(calls[2][0], 'Line 11');
  assert.ok(calls[2].length > 1);
  module.hide();
  assert.equal(cues[10].text, 'Line 10');
});

test('原生轨按可观看时间预取，倍速扩展窗口但不提前发送几分钟后的台词', async () => {
  for (const rate of [1, 2]) {
    const captions = track([cue('Now'), cue('Soon', 5), cue('Later', 20), cue('Ending', 240)]);
    const player = video(captions);
    player.playbackRate = rate;
    const { calls, module } = setup([player]);
    await flush();
    assert.deepEqual(calls, [rate === 1 ? ['Now', 'Soon'] : ['Now', 'Soon', 'Later']]);
    module.hide();
  }
});
