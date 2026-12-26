const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const script = fs.readFileSync(require.resolve('../extension/content/video-tracks.js'), 'utf8');
const Verso = vm.runInNewContext(fs.readFileSync(require.resolve('../extension/shared/languages.js'), 'utf8') +
  '\nVerso', { chrome: {} });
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
    Verso, Date: { now: () => now },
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

test('画中画切到后台只继续外放的播放器，拖动后更新原生字幕，退出即恢复轨道并停发', async () => {
  const main = track([cue('A'), cue('B', 40), cue('C', 80)], 'hidden');
  const other = track([cue('D'), cue('E', 40)], 'showing');
  const first = video(main), second = video(other);
  const { module, document, calls, polling, scan } = setup([first, second]);
  await flush();
  assert.deepEqual(calls, [['A'], ['D']]);
  first.checkVisibility = () => false;
  document.pictureInPictureElement = first;
  document.dispatchEvent(new Event('enterpictureinpicture'));
  assert.equal(main.mode, 'showing');
  assert.equal(main.cues[0].text, '译A');
  assert.equal(first.parentElement.node, undefined);
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(polling(), true);
  for (const player of [first, second]) {
    player.currentTime = 40.5;
    player.paused = true;
    const tr = player.textTracks[0];
    tr.activeCues = [tr.cues[1]];
    player.dispatchEvent(new Event('seeked'));
  }
  scan(500);
  await flush();
  assert.deepEqual(calls, [['A'], ['D'], ['B']]);
  assert.equal(main.cues[1].text, '译B');
  assert.equal(other.cues[1].text, 'E');
  document.pictureInPictureElement = null;
  const leave = new Event('leavepictureinpicture');
  Object.defineProperty(leave, 'target', { value: first });
  document.dispatchEvent(leave);
  assert.equal(main.mode, 'hidden');
  assert.equal(main.cues[1].text, 'B');
  assert.equal(polling(), false);
  first.currentTime = 80.5;
  main.activeCues = [main.cues[2]];
  first.dispatchEvent(new Event('seeked'));
  assert.equal(calls.length, 3);
  module.hide();
  document.pictureInPictureElement = first;
  document.dispatchEvent(new Event('enterpictureinpicture'));
  assert.equal(polling(), false);
  assert.equal(calls.length, 3);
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

test('校验未通过只保留当前原文，暂停不重发，恢复播放立即预译后续台词', async () => {
  for (const mode of ['showing', 'hidden']) {
    const cues = [cue('Delay: 25 ms.'), cue('Buffer: 4 GB.', 2), cue('Stop now.', 4)];
    const native = track(cues, mode), player = video(native);
    player.paused = true;
    player.played = { length: 1 };
    const calls = [];
    let recovered = 0;
    const p = setup([player], {
      async translate(texts) {
        calls.push([...texts]);
        if (texts[0] === cues[0].text) return Object.assign([''], { rejected: [0] });
        return ['缓冲区 4 GB。', '停下来。'];
      },
      recovered: () => recovered++
    });
    const visible = () => mode === 'showing' ? native.activeCues[0].text : player.parentElement.node?.line.textContent;
    await flush();
    for (let i = 0; i < 24; i++) { p.scan(5000); await flush(); }
    assert.equal(visible(), 'Delay: 25 ms.');
    assert.equal(p.module.status(player), 'failed');
    assert.equal(p.warnings.length, 1);
    assert.deepEqual(calls, [['Delay: 25 ms.']]);
    player.paused = false;
    p.scan();
    await flush();
    assert.deepEqual(calls[1], ['Buffer: 4 GB.', 'Stop now.']);
    assert.equal(visible(), 'Delay: 25 ms.');
    assert.equal(recovered, 0, 'A future success must not mark the current cue as translated');
    native.activeCues = [cues[1]];
    player.currentTime = 2.1;
    native.dispatchEvent(new Event('cuechange'));
    assert.equal(visible(), '缓冲区 4 GB。');
    assert.equal(p.module.status(player), 'active');
    assert.equal(recovered, 1);
    assert.equal(calls.length, 2);
    p.module.hide();
  }
});

test('同批拒绝、服务故障和正常译文分开处理，恢复时只重发服务故障项', async () => {
  const cues = [cue('Delay: 25 ms.'), cue('Read it.', 2), cue('Ready.', 4)];
  const native = track(cues), player = video(native), calls = [];
  const p = setup([player], { async translate(texts) {
    calls.push([...texts]);
    if (calls.length === 1) return Object.assign(['', '', '就绪。'], {
      failure: Object.assign(new Error('offline'), {status: 503}), failed: [1], rejected: [0]
    });
    return texts.map(() => '读一下。');
  } });
  await flush();
  player.currentTime = 2;
  native.activeCues = [cues[1]];
  p.scan(4900);
  await flush();
  assert.equal(calls.length, 1);
  p.scan(100);
  await flush();
  assert.equal(cues[1].text, '读一下。');
  for (const i of [2, 0]) {
    player.currentTime = i * 2;
    player.paused = true;
    native.activeCues = [cues[i]];
    player.dispatchEvent(new Event('seeked'));
    await flush();
    assert.equal(cues[i].text, i ? '就绪。' : 'Delay: 25 ms.');
  }
  assert.deepEqual(calls, [['Delay: 25 ms.', 'Read it.', 'Ready.'], ['Read it.']]);
  p.module.hide();
});

test('预译的空项不打扰当前字幕，相同台词换时间或主动重新开启后可以重译', async () => {
  const cues = [cue('Hello.'), cue('[Music]', 2), cue('[Music]', 4), cue('[Music]', 60)];
  const native = track(cues), player = video(native), calls = [];
  const p = setup([player], { async translate(texts) {
    calls.push([...texts]);
    return texts.map(text => text === 'Hello.' ? '你好。' : calls.length === 1 ? '' : '音乐');
  } });
  await flush();
  assert.deepEqual(p.warnings, []);
  assert.equal(p.module.status(player), 'active');
  assert.deepEqual(calls, [['Hello.', '[Music]']]);
  player.paused = true;
  player.played = {length: 1};
  for (const index of [1, 2]) {
    native.activeCues = [cues[index]];
    player.currentTime = index * 2;
    p.scan(6000);
    await flush();
    assert.equal(cues[index].text, '[Music]');
  }
  assert.equal(calls.length, 1);
  player.currentTime = 60;
  native.activeCues = [cues[3]];
  player.dispatchEvent(new Event('seeked'));
  await flush();
  assert.equal(cues[3].text, '音乐');
  assert.equal(calls.length, 2);
  p.module.hide();
  native.activeCues = [cues[1]];
  player.currentTime = 2;
  p.module.start();
  await flush();
  assert.equal(cues[1].text, '音乐');
  assert.equal(calls.length, 3);
  p.module.hide();
});

test('播放器重建同一时间的原生字幕时不重复发送，修改时间或原文后可以重译', async () => {
  const native = track([cue('Delay: 25 ms.')]), player = video(native), calls = [];
  player.paused = true;
  player.played = { length: 1 };
  const p = setup([player], { async translate(texts) {
    calls.push([...texts]);
    return [calls.length > 2 ? '恢复正常' : ''];
  } });
  await flush();
  native.cues = native.activeCues = [cue('Delay: 25 ms.')];
  native.dispatchEvent(new Event('cuechange'));
  await flush();
  assert.equal(calls.length, 1);
  native.cues[0].endTime = 4;
  native.dispatchEvent(new Event('cuechange'));
  await flush();
  assert.equal(calls.length, 2);
  native.cues[0].text = 'Normal now.';
  native.dispatchEvent(new Event('cuechange'));
  await flush();
  assert.equal(native.cues[0].text, '恢复正常');
  assert.equal(calls.length, 3);
  p.module.hide();
});

test('同时出现的拒绝项多于最近记录上限时，仍不循环请求停在原位的字幕', async () => {
  const cues = Array.from({length: 70}, (_, i) => cue('Cue ' + i + '.'));
  const native = track(cues), player = video(native);
  native.activeCues = cues;
  player.paused = true;
  player.played = { length: 1 };
  let calls = 0;
  const p = setup([player], { async translate(texts) {
    if (++calls > 1) throw new Error('Unexpected duplicate request');
    return texts.map(() => '');
  } });
  p.scan();
  await flush();
  p.scan(30000);
  await flush();
  assert.equal(calls, 1);
  assert.equal(p.module.status(player), 'failed');
  p.module.hide();
});

test('只读字幕层遇到空结果保留可见原文，换行立即恢复', async () => {
  const player = video(), calls = [];
  const box = {innerText: 'Delay: 25 ms.', style: {opacity: '1'}, isConnected: true, checkVisibility: () => true};
  player.closest = () => ({ querySelector: () => box });
  const p = setup([player], { async translate([line]) {
    calls.push(line);
    return [calls.length === 1 ? '' : '缓冲区 4 GB。'];
  } });
  await flush();
  player.paused = true;
  p.scan(6000);
  await flush();
  assert.equal(box.style.opacity, '1');
  assert.equal(p.module.status(player), 'failed');
  box.innerText = 'Buffer: 4 GB.';
  p.scan();
  await flush();
  assert.deepEqual(calls, ['Delay: 25 ms.', 'Buffer: 4 GB.']);
  assert.equal(player.parentElement.node.line.textContent, '缓冲区 4 GB。');
  assert.equal(p.module.status(player), 'active');
  p.module.hide();
  assert.equal(box.style.opacity, '1');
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
    escapeHTML: value => value, decodeHTML: value => value, send: request => send(request), notify: request => send(request),
    toast: { show: text => messages.push(text), clearCaption: reset => { if (reset) messages.push('清除'); } }
  });
  setVideo(true, 'ai');
  messages.length = 0;
  const sent = [], cancelled = Promise.withResolvers();
  send = request => {
    sent.push(request);
    return request.type === 'VERSO_CANCEL' ? Promise.resolve({ ok: true }) : cancelled.promise;
  };
  const job = { requestId: 17 };
  const retired = io.translate(['Leaving this clip'], [''], job);
  job.cancelled = true;
  io.cancel(job.requestId);
  assert.deepEqual(sent.map(({type, kind, requestId}) => [type, kind, requestId]),
    [['VERSO_TRANSLATE_TEXTS', 'subtitle', 17], ['VERSO_CANCEL', 'subtitle', 17]]);
  cancelled.resolve({ translations: ['旧位置'], notice: '过期提示' });
  await retired;
  assert.deepEqual(messages, []);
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
  scan(500);
  assert.equal(player.parentElement.node, undefined);
  assert.equal(caption.style.opacity, '.9');
  await flush();
  assert.equal(player.parentElement.node.line.textContent, '译Next line');
  module.hide();
  assert.equal(caption.style.opacity, '.9');
});

test('暂停跳转后字幕层稍晚换句，不重发旧句或把它当成落点的上文', async () => {
  for (const inFlight of [false, true]) {
    const player = video(), hold = Promise.withResolvers(), calls = [], cancelled = [];
    const box = { innerText: 'Good morning.', style: { opacity: '.8' }, isConnected: true, checkVisibility: () => true };
    player.closest = () => ({ querySelector: () => box });
    const { module, scan, warnings } = setup([player], {
      translate([line], [previous]) {
        calls.push([line, previous]);
        if (inFlight && line === 'Hello!') return hold.promise;
        return ['译' + line];
      },
      cancel: id => cancelled.push(id)
    });
    await flush();
    box.innerText = 'Hello!';
    scan(600);
    await flush();
    player.paused = true;
    player.seeking = true;
    player.dispatchEvent(new Event('seeking'));
    scan(500);
    player.currentTime = 111;
    player.seeking = false;
    player.dispatchEvent(new Event('seeked'));
    await flush();
    assert.deepEqual(calls, [['Good morning.', ''], ['Hello!', 'Good morning.']]);
    assert.equal(box.style.opacity, '.8');
    assert.equal(player.parentElement.node, undefined);
    box.innerText = 'A different topic.';
    scan(40);
    if (inFlight) hold.reject(Object.assign(new Error('late failure'), { status: 403 }));
    await flush();
    assert.deepEqual(cancelled, inFlight ? [2] : []);
    assert.deepEqual(warnings, []);
    assert.deepEqual(calls.slice(2), [['A different topic.', '']]);
    assert.equal(player.parentElement.node.line.textContent, '译A different topic.');
    module.hide();
    assert.equal(box.style.opacity, '.8');
  }
});

test('拖动后字幕层仍显示同一句，复用带上文的在途请求，关闭后迟到的译文不再显示', async () => {
  for (const close of [false, true]) {
    const player = video(), hold = Promise.withResolvers(), calls = [], cancelled = [];
    const box = { innerText: 'More coffee?', style: { opacity: '1' }, isConnected: true, checkVisibility: () => true };
    player.closest = () => ({ querySelector: () => box });
    const { module, scan } = setup([player], {
      translate([line], [previous]) {
        calls.push([line, previous]);
        return line === 'I am good.' ? hold.promise : ['还要咖啡吗？'];
      },
      cancel: id => cancelled.push(id)
    });
    await flush();
    box.innerText = 'I am good.';
    scan(500);
    player.paused = true;
    player.currentTime = 1.5;
    player.dispatchEvent(new Event('seeked'));
    if (close) module.hide();
    else scan(500);
    hold.resolve(['不用了']);
    await flush();
    assert.deepEqual(cancelled, []);
    assert.deepEqual(calls, [['More coffee?', ''], ['I am good.', 'More coffee?']]);
    assert.equal(player.parentElement.node?.line.textContent, close ? undefined : '不用了');
    assert.equal(box.style.opacity, close ? '1' : '0');
    module.hide();
  }
});

test('远距离跳转后同一句只在当前位置重判，不能套用上一幕回答', async () => {
  const player = video();
  const box = { innerText: 'More coffee?', style: {}, isConnected: true, checkVisibility: () => true };
  player.closest = () => ({ querySelector: () => box });
  const calls = [];
  const p = setup([player], { async translate([line], [hint]) {
    calls.push([line, hint]);
    return [hint ? '不用了' : '我很好'];
  }});
  await flush();
  box.innerText = 'I am good.';
  p.scan(500);
  await flush();
  assert.equal(player.parentElement.node.line.textContent, '不用了');
  player.currentTime = 42;
  player.dispatchEvent(new Event('seeked'));
  assert.equal(player.parentElement.node, undefined);
  p.scan(500);
  await flush();
  assert.equal(player.parentElement.node.line.textContent, '我很好');
  assert.deepEqual(calls.at(-1), ['I am good.', '']);
  p.module.hide();
});

test('字幕层同句持续可见、短暂闪空和原位暂停时不重发，播放中长空白后重新判断', async () => {
  const player = video(), calls = [];
  const box = { innerText: 'More coffee?', style: {}, isConnected: true, checkVisibility: () => true };
  player.closest = () => ({ querySelector: () => box });
  const p = setup([player], { async translate([text], [previous]) {
    calls.push([text, previous]);
    return [previous ? '不用了' : '我很好'];
  }});
  const show = async (text, delay) => { box.innerText = text; p.scan(delay); await flush(); };
  await flush();
  await show('I am good.', 500);
  await show('I am good.', 2100);
  await show('', 100);
  await show('I am good.', 200);
  player.paused = true;
  await show('', 100);
  assert.equal(player.parentElement.node, undefined);
  await show('I am good.', 3000);
  assert.equal(player.parentElement.node.line.textContent, '不用了');
  assert.equal(calls.length, 2);
  player.paused = false;
  await show('', 100);
  player.currentTime += 2;
  await show('I am good.', 1900);
  assert.equal(player.parentElement.node.line.textContent, '我很好');
  assert.deepEqual(calls, [['More coffee?', ''], ['I am good.', 'More coffee?'], ['I am good.', '']]);
  p.module.hide();
});

test('字幕层与原生轨并存，原生轨确认同句时无需等待，暂停跳到新句直接复用预译', async () => {
  const cues = [cue('First'), cue('Second', 3)];
  const native = track(cues, 'hidden'), player = video(native);
  const box = { innerText: 'First', style: { opacity: '1' }, isConnected: true, checkVisibility: () => true };
  player.closest = () => ({ querySelector: () => box });
  const { module, scan, calls } = setup([player]);
  await flush();
  player.paused = true;
  player.currentTime = 1.4;
  player.dispatchEvent(new Event('seeked'));
  assert.equal(player.parentElement.node.line.textContent, '译First');
  player.currentTime = 3.1;
  player.dispatchEvent(new Event('seeked'));
  assert.equal(player.parentElement.node, undefined);
  native.activeCues = [cues[1]];
  native.dispatchEvent(new Event('cuechange'));
  assert.equal(player.parentElement.node, undefined);
  box.innerText = 'Second';
  scan(30);
  assert.equal(player.parentElement.node.line.textContent, '译Second');
  assert.deepEqual(calls, [['First', 'Second']]);
  module.hide();
  assert.equal(native.mode, 'hidden');
  assert.equal(box.style.opacity, '1');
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

test('连续快进后暂停，旧批次不占落点名额，同页另一个播放器仍可完成', async () => {
  const cues = Array.from({ length: 180 }, (_, i) => cue('Line ' + i, i));
  const tr = track(cues), player = video(tr);
  const other = track([cue('Another video')]);
  const pending = [], cancelled = [];
  const { module, warnings, scan } = setup([player, video(other)], {
    translate(texts, previous, job) {
      const task = Promise.withResolvers();
      pending.push({ ...task, texts: [...texts], job });
      return task.promise;
    },
    cancel: id => cancelled.push(id)
  });
  assert.equal(pending.length, 2);
  for (const i of [50, 100]) {
    player.currentTime = i + .1;
    player.paused = i === 100;
    tr.activeCues = [cues[i]];
    player.dispatchEvent(new Event('seeked'));
  }
  assert.equal(pending.length, 4);
  assert.deepEqual(pending[3].texts, ['Line 100']);
  assert.deepEqual(cancelled, [pending[0].job.requestId, pending[2].job.requestId]);
  assert.equal(new Set(pending.map(task => task.job.requestId)).size, 4);
  assert.ok(pending[0].job.cancelled && pending[2].job.cancelled);
  pending[0].reject(Object.assign(new Error('Old failure'), { status: 403 }));
  pending[2].resolve(['Old result']);
  pending[1].resolve(['另一部影片']);
  pending[3].resolve(['落点']);
  await flush();
  assert.equal(cues[100].text, '落点');
  assert.equal(other.cues[0].text, '另一部影片');
  assert.equal(module.status(player), 'active');
  assert.deepEqual(warnings, []);
  scan(1000);
  assert.equal(pending.length, 4);
  module.hide();
  assert.equal(cues[100].text, 'Line 100');
  assert.equal(other.cues[0].text, 'Another video');
});

test('拖动到已在途的同一批字幕不重发，拖动中立即撤下旧译层', async () => {
  const cues = [cue('One'), cue('Two', 2), cue('Three', 4)];
  const tr = track(cues, 'hidden'), player = video(tr);
  const hold = Promise.withResolvers(), calls = [], cancelled = [];
  const { module } = setup([player], {
    translate(texts) { calls.push([...texts]); return hold.promise; },
    cancel: id => cancelled.push(id)
  });
  player.paused = true;
  player.currentTime = 2.1;
  tr.activeCues = [cues[1]];
  player.dispatchEvent(new Event('seeked'));
  hold.resolve(['一', '二', '三']);
  await flush();
  assert.deepEqual(calls, [['One', 'Two', 'Three']]);
  assert.deepEqual(cancelled, []);
  assert.equal(player.parentElement.node.line.textContent, '二');
  player.seeking = true;
  player.dispatchEvent(new Event('seeking'));
  assert.equal(player.parentElement.node, undefined);
  player.seeking = false;
  player.currentTime = 4.1;
  tr.activeCues = [cues[2]];
  player.dispatchEvent(new Event('seeked'));
  assert.equal(player.parentElement.node.line.textContent, '三');
  assert.equal(calls.length, 1);
  module.hide();
});

test('快速跳回同一字幕，过期回包不能清掉新请求，换源或移除时取消对应任务', async () => {
  const cues = [cue('Back here'), cue('Far away', 70)];
  const tr = track(cues), player = video(tr);
  const videos = [player], pending = [], cancelled = [];
  const { module, scan, warnings } = setup(videos, {
    translate(texts, previous, job) {
      const task = Promise.withResolvers();
      pending.push({ ...task, job });
      return task.promise;
    },
    cancel: id => cancelled.push(id)
  });
  for (const index of [1, 0]) {
    player.currentTime = cues[index].startTime + .1;
    tr.activeCues = [cues[index]];
    player.dispatchEvent(new Event('seeked'));
  }
  assert.equal(pending.length, 3);
  pending[0].resolve(['已过期']);
  await flush();
  scan(500);
  assert.equal(cues[0].text, 'Back here');
  assert.equal(pending.length, 3);
  player.currentSrc = 'new-clip';
  scan(500);
  assert.equal(pending.length, 4);
  videos.pop();
  scan(500);
  assert.deepEqual(cancelled, pending.map(task => task.job.requestId));
  pending[1].reject(new Error('too late'));
  pending[2].resolve(['不应写入']);
  pending[3].resolve(['已离场']);
  await flush();
  assert.deepEqual(warnings, []);
  assert.equal(cues[0].text, 'Back here');
  module.hide();
});

test('移除轨道时立即取消对应请求，旧错误在移除事件之前或之后返回都不影响新轨', async () => {
  for (const early of [true, false]) {
    const previous = track([cue('Previous')]);
    const next = track([cue('Next')]);
    const player = video(previous);
    const list = new EventTarget();
    player.textTracks.addEventListener = list.addEventListener.bind(list);
    player.textTracks.removeEventListener = list.removeEventListener.bind(list);
    const pending = Promise.withResolvers();
    const cancelled = [];
    let calls = 0;
    const { module, warnings } = setup([player], {
      translate: () => ++calls === 1 ? pending.promise : ['新轨'],
      cancel: id => cancelled.push(id)
    });
    player.textTracks[0] = next;
    const fail = () => pending.reject(Object.assign(Error('Retired'), { status: 401 }));
    if (early) { fail(); await flush(); }
    list.dispatchEvent(Object.assign(new Event('removetrack'), { track: previous }));
    if (!early) fail();
    await flush();
    assert.deepEqual(warnings, []);
    assert.deepEqual(cancelled, early ? [] : [1]);
    assert.equal(calls, 2);
    assert.equal(next.cues[0].text, '新轨');
    module.hide();
    assert.equal(next.cues[0].text, 'Next');
  }
});

test('切至后台期间拖动不发请求，回到前台立即为落点腾出位置', async () => {
  const cues = Array.from({length: 120}, (_, i) => cue('Line ' + i, i));
  const tr = track(cues), player = video(tr);
  const calls = [], cancelled = [];
  const { module, document } = setup([player], {
    translate(texts) {
      calls.push([...texts]);
      return calls.length === 1 ? new Promise(() => {}) : ['新落点'];
    },
    cancel: id => cancelled.push(id)
  });
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  player.currentTime = 90.2;
  player.paused = true;
  tr.activeCues = [cues[90]];
  player.dispatchEvent(new Event('seeked'));
  assert.equal(calls.length, 1);
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  await flush();
  assert.deepEqual(calls[1], ['Line 90']);
  assert.equal(cancelled.length, 1);
  assert.equal(cues[90].text, '新落点');
  module.hide();
});

test('相同英文按上句分开翻译和缓存，回跳命中且关闭后恢复原始台词', async () => {
  const lines = ['More coffee?', 'I am good.', 'How are you?', 'I am good.', 'More coffee?', 'I am good.'];
  const cues = lines.map((line, i) => cue(line, i * 2));
  const native = track(cues);
  const player = video(native);
  const batches = [];
  const p = setup([player], {
    async translate(texts, previous) {
      batches.push([...texts]);
      return texts.map((_, i) => previous[i] === 'How are you?' ? '我很好' : '不用了');
    }
  });
  await flush();
  assert.equal(batches.flat().filter(t => t === 'I am good.').length, 2);
  for (const index of [1, 3, 5, 3, 1]) {
    player.currentTime = 2 * index + .1;
    native.activeCues = [cues[index]];
    player.dispatchEvent(new Event('seeked'));
    await flush();
    assert.equal(cues[index].text, index === 3 ? '我很好' : '不用了');
  }
  assert.equal(batches.length, 1);
  p.module.hide();
  assert.deepEqual(cues.map(c => c.text), lines);
});

test('原生字幕只使用已送译的相邻上文，跨跳转和停顿不带入未看的台词', async () => {
  const cues = [cue('First question?'), cue('Answer.', 2), cue('Omitted.', 4), cue('Other answer.', 6), cue('New scene.', 20)];
  const native = track(cues);
  const player = video(native);
  player.paused = true;
  player.played = {length:1};
  const hints = [];
  const p = setup([player], {async translate(texts, prev) {
    hints.push(...prev);
    return texts.map(() => '译文');
  }});
  await flush();
  for (const i of [1, 3, 4]) {
    player.currentTime = cues[i].startTime + .1;
    native.activeCues = [cues[i]];
    player.dispatchEvent(new Event('seeked'));
    await flush();
  }
  assert.deepEqual(hints, ['', 'First question?', '', '']);
  p.module.hide();
});

test('原生轨重复追问根据前两句区分语境，同批去重，拖动回看不重复请求', async () => {
  const lines = ['Choose a lens.', 'Which one?', 'The wide one.', 'Choose a shot.', 'Which one?', 'The wide one.'];
  const cues = lines.map((line, index) => cue(line, 2 * index));
  const native = track(cues), player = video(native);
  const batches = [];
  const p = setup([player], { async translate(texts, hints) {
    batches.push([...hints]);
    return hints.map(hint => hint.includes('lens') ? '广角的' : '全景的');
  }});
  await flush();
  assert.deepEqual(batches[0], ['', 'Choose a lens.', 'Choose a lens.\nWhich one?',
    'The wide one.', 'Choose a shot.', 'Choose a shot.\nWhich one?']);
  for (const i of [5, 2, 5]) {
    native.activeCues = [cues[i]];
    player.currentTime = 2 * i + .5;
    player.dispatchEvent(new Event('seeked'));
    await flush();
    assert.equal(cues[i].text, i === 2 ? '广角的' : '全景的');
  }
  assert.equal(batches.length, 1);
  p.module.hide();
  assert.deepEqual(cues.map(c => c.text), lines);
});

test('原生轨只带连续的已选原文，截短保留合法字符，跳过声音说明和改写过的上文', async () => {
  const prefix = 'First shot. ' + '🎥'.repeat(80);
  const lines = [prefix, 'Which one?', 'The close-up.', '[Music]', 'Why?', 'My choice.', 'What?', 'You heard me.'];
  const cues = lines.map((text, i) => cue(text, 2 * i));
  const native = track(cues), player = video(native);
  player.paused = true;
  player.played = { length: 1 };
  const hints = [];
  const p = setup([player], { async translate(texts, prior) {
    hints.push(...prior);
    return texts.map(() => '译文');
  }});
  await flush();
  for (let i = 1; i < cues.length; ++i) {
    if (i === 7) cues[5].text = 'New private line.';
    native.activeCues = [cues[i]];
    player.currentTime = 2 * i + .1;
    native.dispatchEvent(new Event('cuechange'));
    await flush();
  }
  assert.equal(hints[2], '🎥'.repeat(54) + '\nWhich one?');
  assert.deepEqual(hints.slice(3), ['', '', 'Why?', 'My choice.', 'What?']);
  assert.ok(hints.every(s => s.length <= 120 && s.isWellFormed()));
  p.module.hide();
});

test('播放器文字层不会把节流期间未送出的草稿当成上下文，开始新对话时复用两句', async () => {
  const player = video();
  const box = { innerText: 'First line.', style: {}, isConnected: true, checkVisibility: () => true };
  player.closest = () => ({ querySelector: () => box });
  const calls = [];
  const p = setup([player], { async translate([line], [previous]) {
    calls.push([line, previous]);
    return ['译文'];
  }});
  await flush();
  box.innerText = 'Not yet sampled.';
  p.scan(40);
  for (const line of ['Choose the preview.', 'Which one?', 'The middle one.']) {
    box.innerText = line;
    p.scan(500);
    await flush();
  }
  assert.deepEqual(calls, [['First line.', ''], ['Choose the preview.', ''],
    ['Which one?', 'Choose the preview.'], ['The middle one.', 'Choose the preview.\nWhich one?']]);
  player.currentTime = 80;
  box.innerText = 'A different scene.';
  p.scan(500);
  await flush();
  assert.deepEqual(calls.at(-1), ['A different scene.', '']);
  p.module.hide();
});

test('原生轨已显示的短答在相邻原文变化后更新，关闭翻译恢复当前站点的原文', async () => {
  const cues = [cue('Choose a lens.'), cue('Which one?', 2), cue('The wide one.', 4)];
  const native = track(cues), player = video(native);
  const p = setup([player], {
    async translate(texts, hints) { return hints.map(hint => hint.includes('lens') ? '广角的' : '宽的那个'); }
  });
  await flush();
  native.activeCues = [cues[2]];
  player.currentTime = 4.5;
  p.scan(500);
  assert.equal(cues[2].text, '广角的');
  cues[0].text = 'Corrected line.';
  p.scan(500);
  await flush();
  assert.equal(cues[2].text, '宽的那个');
  p.module.hide();
  assert.deepEqual(cues.map(c => c.text), ['Corrected line.', 'Which one?', 'The wide one.']);
});

test('同一条原生轨改来源或语言，迟到的上文与故障不影响新字幕', async () => {
  for (const changeLanguage of [true, false]) {
    const cues = [cue('Old title.'), cue('Which one?', 2)];
    const native = track(cues), player = video(native), old = Promise.withResolvers();
    const hints = [];
    let src = 'one.vtt';
    player.querySelectorAll = () => [{ track: native, getAttribute: () => src }];
    const p = setup([player], { async translate(texts, prior) {
      hints.push([...prior]);
      return hints.length === 1 ? old.promise : ['新台词'];
    }});
    native.activeCues = [cues[1]];
    player.currentTime = 2.5;
    if (changeLanguage) native.language = 'fr';
    else src = 'two.vtt';
    old.reject(Object.assign(new Error('Old request'), { status: 403 }));
    await flush();
    p.scan(500);
    await flush();
    assert.deepEqual(p.warnings, []);
    assert.deepEqual(hints, [['', 'Old title.'], ['']]);
    assert.equal(cues[1].text, '新台词');
    p.module.hide();
  }
});

test('原生字幕鉴权失败停发，连接更改和用户重新打开字幕都能恢复', async () => {
  for (const toggle of [true, false]) {
    const native = track([cue('Test line.')]);
    const player = video(native);
    let count = 0;
    const p = setup([player], {async translate() {
      if (++count === 1) throw Object.assign(new Error('Forbidden'), {status:403});
      return ['已恢复'];
    }});
    await flush();
    for (let i = 0; i < 12; i++) { p.scan(5000); await flush(); }
    assert.equal(count, 1);
    assert.equal(native.cues[0].text, 'Test line.');
    if (toggle) { p.module.hide(); p.module.start(); }
    else p.module.connectionChanged();
    await flush();
    assert.equal(native.cues[0].text, '已恢复');
    assert.equal(count, 2);
    p.module.hide();
  }
});

test('限流等待期间原生字幕不重试，同页新播放器也遵守等待时间', async () => {
  const videos = [video(track([cue('A')]))];
  let count = 0;
  const p = setup(videos, {async translate(texts) {
    if (++count === 1) throw Object.assign(new Error('Wait'), {status:429,retryAfterMs:30000});
    return texts.map(() => '恢复');
  }});
  await flush();
  videos.push(video(track([cue('B')])));
  p.scan(29999);
  await flush();
  assert.equal(count, 1);
  p.scan(1);
  await flush();
  assert.equal(count, 3);
  p.module.hide();
});

test('时钟与 activeCues 在换句时短暂错位，沿用原有上下文，不重复请求', async () => {
  for (const pending of [true, false]) {
    const lines = ['More coffee?', 'I am good.', 'How are you?', 'I am good.'];
    const cues = lines.map((text, i) => cue(text, i * 2));
    const native = track(cues);
    const player = video(native);
    const hold = Promise.withResolvers(), batches = [];
    const p = setup([player], { async translate(texts, prev) {
      batches.push([...texts]);
      if (pending) await hold.promise;
      return texts.map((_, i) => prev[i] === 'How are you?' ? '我很好' : '不用了');
    } });
    await flush();
    for (const [t, i] of [[2.01, 1], [4.01, 1], [4.02, 2], [5.99, 3], [6.04, 3]]) {
      player.currentTime = t;
      native.activeCues = [cues[i]];
      p.scan(100);
      await flush();
    }
    hold.resolve();
    await flush();
    assert.deepEqual(batches, [lines]);
    assert.equal(cues[3].text, '我很好');
    p.module.hide();
    assert.deepEqual(cues.map(c => c.text), lines);
  }
});

test('可读轨与已显示译文分开报告，暂停、跳转和片头无对白不冒充翻译成功', async () => {
  const player = video();
  const changes = [];
  const pending = Promise.withResolvers();
  const engine = setup([player], { changed: code => changes.push(code), translate: () => pending.promise });
  const state = () => engine.module.status(player);
  assert.equal(state(), 'detecting');
  player.played = { length: 1 };
  player.paused = true;
  engine.scan(60000);
  assert.equal(state(), 'waiting');
  player.paused = false;
  player.currentTime = 90;
  engine.scan();
  assert.equal(state(), 'detecting');
  for (let i = 0; i < 16; i++) { player.currentTime += .5; engine.scan(500); }
  assert.equal(state(), 'empty');
  const tr = track([], 'showing', 'es');
  player.textTracks.push(tr);
  engine.scan();
  tr.cues = [cue('Muy buenos días.', 100)];
  engine.scan();
  assert.equal(state(), 'ready');
  tr.activeCues = tr.cues;
  tr.dispatchEvent(new Event('cuechange'));
  assert.equal(state(), 'translating');
  assert.ok(!changes.includes('active'));
  assert.equal(tr.cues[0].text, 'Muy buenos días.');
  pending.resolve(['早上好']);
  await flush();
  assert.equal(state(), 'active');
  assert.equal(tr.cues[0].text, '早上好');
  engine.module.hide();
  assert.equal(state(), 'off');
  assert.equal(tr.cues[0].text, 'Muy buenos días.');
});

test('可读的已选外语优先，隐藏中文和正在显示的中文分别提示，不发送中文', async () => {
  const player = video(track([cue('Unselected')], 'hidden'), track([cue('閉店')], 'showing', 'ja'));
  const hidden = video(track([cue('中文')], 'disabled', 'zh-Hant'));
  const visible = video(track([cue('已有中文')], 'showing', 'zh'), track([cue('Hello')], 'disabled'));
  const { calls, module } = setup([player, hidden, visible]);
  await flush();
  assert.deepEqual(calls, [['閉店']]);
  assert.equal(module.status(player), 'active');
  assert.equal(module.status(hidden), 'chineseTrack');
  assert.equal(module.status(visible), 'native');
  visible.textTracks[0].activeCues = [];
  module.scan();
  assert.equal(module.status(visible), 'ready');
  visible.textTracks[0].cues = [];
  module.scan();
  assert.equal(module.status(visible), 'detecting');
  assert.equal(hidden.textTracks[0].mode, 'disabled');
  module.hide();
});

test('损坏的轨报告不可读，活跃的其他语言可接管。无 src 的占位轨会恢复开关', async () => {
  const broken = track([], 'disabled');
  const placeholder = track([], 'disabled', 'ko');
  const one = video(broken), two = video(placeholder);
  const element = (track, src) => ({ track, readyState: 3, getAttribute: () => src });
  one.querySelectorAll = () => [element(broken, 'failed.vtt')];
  two.querySelectorAll = () => [element(placeholder, null)];
  const { calls, module, scan } = setup([one, two]);
  assert.equal(module.status(one), 'unreadable');
  assert.equal(placeholder.mode, 'showing');
  assert.equal(module.status(two), 'detecting');
  one.textTracks.push(track([cue('Bonjour')], 'hidden', 'fr'));
  placeholder.cues = placeholder.activeCues = [cue('안녕하세요')];
  scan(500);
  await flush();
  assert.deepEqual(calls, [['Bonjour'], ['안녕하세요']]);
  assert.equal(module.status(one), 'active');
  assert.equal(module.status(two), 'active');
  module.hide();
  assert.equal(broken.mode, 'disabled');
  assert.equal(placeholder.mode, 'disabled');
  assert.equal(placeholder.cues[0].text, '안녕하세요');
});

test('只翻译实际显示的字幕，逐词变化限速，旧译文及时让位给新的原文', async () => {
  const tr = track([cue('Different language')], 'disabled');
  const player = video(tr);
  const box = { isConnected: true, innerText: 'Merci', style: { opacity: '.75' }, checkVisibility: () => true };
  player.closest = () => ({ querySelector: () => box });
  const { scan, calls, module } = setup([player]);
  await flush();
  assert.equal(tr.mode, 'disabled');
  for (const word of [' pour', ' cette', ' belle']) {
    box.innerText += word;
    scan(80);
    await flush();
    assert.equal(box.style.opacity, '.75');
    assert.equal(module.status(player), 'translating');
  }
  box.innerText += ' journée.';
  scan(200);
  await flush();
  assert.deepEqual(calls, [['Merci'], ['Merci pour cette belle journée.']]);
  assert.equal(box.style.opacity, '0');
  module.hide();
  assert.equal(box.style.opacity, '.75');
});

test('同一 video 更换 MediaStream 后迟到的回复不写入新节目', async () => {
  const player = video(track([cue('First programme')]));
  player.srcObject = {};
  const old = Promise.withResolvers();
  let count = 0;
  const { scan, module } = setup([player], { translate: async () => ++count === 1 ? old.promise : ['新节目'] });
  player.srcObject = {};
  const next = player.textTracks[0].cues[0];
  next.text = 'Second programme';
  scan(500);
  await flush();
  old.resolve(['旧节目']);
  await flush();
  assert.equal(next.text, '新节目');
  module.hide();
  assert.equal(next.text, 'Second programme');
});

test('切换节目后、下一轮扫描前收到旧节目错误，不能停发新节目的字幕', async () => {
  for (const mediaStream of [true, false]) {
    const player = video(track([cue('Previous source')]));
    const previous = Promise.withResolvers();
    let count = 0;
    const { scan, module, warnings } = setup([player], {
      translate: async () => ++count === 1 ? previous.promise : ['新节目']
    });
    if (mediaStream) player.srcObject = {};
    else player.currentSrc = 'new-clip';
    const active = player.textTracks[0].cues[0];
    active.text = 'New source';
    previous.reject(Object.assign(new Error('Old request'), { status: 403 }));
    await flush();
    scan(500);
    await flush();
    assert.deepEqual(warnings, []);
    assert.equal(active.text, '新节目');
    assert.equal(module.status(player), 'active');
    module.hide();
    assert.equal(active.text, 'New source');
  }
});

test('拒绝服务、限流和普通失败各有状态，原文回退不计为中文生效', async () => {
  for (const [status, code] of [[401, 'services'], [402, 'payment'], [429, 'limited'], [503, 'failed']]) {
    const player = video(track([cue('Keep this visible')], 'hidden'));
    let error = true;
    const { module } = setup([player], {
      async translate() {
        if (error) throw Object.assign(new Error('failure'), { status });
        return ['保留原文'];
      }
    });
    await flush();
    assert.equal(module.status(player), code);
    assert.equal(player.parentElement.node.line.textContent, 'Keep this visible');
    error = false;
    module.connectionChanged();
    await flush();
    assert.equal(module.status(player), 'active');
    module.hide();
  }
});
