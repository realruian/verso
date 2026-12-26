'use strict';
// node tests/player-lifecycle.browser.js [ZIP]
// No remote media or translation requests. Use real HTMLMediaElement clocks,
// seekable video, native TextTracks, the extension popup, worker and toolbar.
const assert = require('node:assert/strict');
const { setTimeout: pause } = require('node:timers/promises');
const { isolated, until } = require('./offline-browser');

const site = 'https://aihubmix.com';
const bar = '[data-verso-captions="bar"]';
const html = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Player test</title>' +
  '<style>section{position:relative;width:640px;height:360px}nav{position:absolute;bottom:0;right:0;display:flex}' +
  'button{height:40px;width:44px}</style><section data-player><video playsinline muted width="640" height="360"></video>' +
  '<nav><button aria-label="Subtitles">CC</button><button title="Settings">…</button></nav></section></html>';

// The lossy WebP chunk is a VP8 keyframe. Repeat it twice per second in
// WebM clusters, with explicit duration so Chromium can seek immediately.
// Unlike a canvas capture stream this supports rate changes and backward seeks.
function clip(width) {
  const canvas = Object.assign(document.createElement('canvas'), { width, height: 36 });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#253650';
  ctx.fillRect(0, 0, width, 36);
  const webp = atob(canvas.toDataURL('image/webp', .5).split(',')[1]);
  const offset = webp.indexOf('VP8 ') + 8;
  if (offset < 8) throw Error('WebP keyframe unavailable');
  const length = webp.charCodeAt(offset - 4) + 256 * webp.charCodeAt(offset - 3);
  const frame = Uint8Array.from(webp.slice(offset, offset + length), ch => ch.charCodeAt(0));
  const bytes = n => [n >>> 8 & 255, n & 255];
  const tag = (id, ...content) => {
    const body = new Blob(content.map(part => Array.isArray(part) ? new Uint8Array(part) : part));
    const code = id.match(/../g).map(byte => parseInt(byte, 16));
    return new Blob([Uint8Array.of(...code, 0x20 | (body.size >>> 16), ...bytes(body.size)), body]);
  };
  const header = tag('1a45dfa3', tag('4282', 'webm'), tag('4287', [2]), tag('4285', [2]));
  const duration = new DataView(new ArrayBuffer(8));
  duration.setFloat64(0, 120000);
  const info = tag('1549a966', tag('2ad7b1', [15, 66, 64]), tag('4489', duration),
    tag('4d80', 'fixture'), tag('5741', 'fixture'));
  const track = tag('1654ae6b', tag('ae', tag('d7', [1]), tag('73c5', [1]), tag('83', [1]),
    tag('86', 'V_VP8'), tag('e0', tag('b0', [width]), tag('ba', [36]))));
  const clusters = Array.from({ length: 12 }, (_, i) => tag('1f43b675',
    tag('e7', [i * 10000 >>> 16, ...bytes(i * 10000)]),
    ...Array.from({ length: 20 }, (_, j) => tag('a3', [129, ...bytes(j * 500), 128], frame))));
  return URL.createObjectURL(new Blob([header, tag('18538067', info, track, ...clusters)], { type: 'video/webm' }));
}

function fixture() {
  const video = window.video = document.querySelector('video');
  video.muted = true;
  const raw = n => 'Recorded sample ' + n + ' is ready.';
  const clock = n => new Date(n * 1000).toISOString().slice(11, 23);
  const originals = new Map();
  window.restored = () => [...originals].every(([cue, text]) => cue.text === text) &&
    !document.querySelector('verso-subtitles,[data-verso-cover-cc]');
  window.track = async (group, mode = 'showing') => {
    video.querySelector('track')?.remove();
    const element = document.createElement('track');
    element.kind = 'subtitles';
    element.srclang = 'en';
    const cues = Array.from({ length: 30 }, (_, i) =>
      clock(i * 4) + ' --> ' + clock(i * 4 + 3) + '\n' + raw(group + i) + '\n');
    element.src = 'data:text/vtt;charset=utf-8,' + encodeURIComponent('WEBVTT\n\n' + cues.join('\n'));
    const loaded = new Promise((resolve, reject) => { element.onload = resolve; element.onerror = reject; });
    video.append(element);
    element.track.mode = mode;
    await loaded;
    [...element.track.cues].forEach((cue, i) => originals.set(cue, raw(group + i)));
  };
  window.seek = async position => {
    video.pause();
    const done = new Promise(resolve => video.addEventListener('seeked', resolve, { once: true }));
    video.currentTime = position;
    await done;
  };
  window.source = async ({ url, group }) => {
    const old = video.src;
    video.querySelector('track')?.remove();
    video.src = url;
    video.load();
    await Promise.all([window.track(group), video.play()]);
    await new Promise(resolve => video.requestVideoFrameCallback(resolve));
    video.pause();
    if (old) URL.revokeObjectURL(old);
  };
}

async function check(context, { worker }) {
  const errors = [];
  context.on('weberror', event => errors.push(event.error().name));
  await context.route(site + '/fixture/*', route => route.fulfill({ contentType: 'text/html', body: html }));
  await worker.evaluate(async () => {
    const local = self.fetch.bind(self);
    self.calls = [];
    self.aborts = 0;
    self.fetch = async (url, init) => {
      if (String(url).startsWith(chrome.runtime.getURL(''))) return local(url, init);
      if (url !== 'https://example.invalid/chat/completions') throw Error('Unexpected endpoint');
      const items = JSON.parse(JSON.parse(init.body).messages[1].content);
      const ids = items.map(t => Number(t.match(/\d+/)?.[0]));
      self.calls.push(ids);
      // Deliberately return a response even after cancellation.
      if (self.gate) {
        init.signal.addEventListener('abort', () => self.aborts++, { once: true });
        await self.gate.promise;
      }
      return Response.json({ choices: [{ message: { content: JSON.stringify(ids.map(id => '测试译文 ' + id + '。')) } }],
        usage: { total_tokens: 1 } });
    };
    await chrome.storage.local.set({ uiLanguage: 'zh-CN', aiBase: 'https://example.invalid',
      aiModel: 'fixture', aiKey: 'fixture', target: 'zh-CN' });
  });
  const sent = () => worker.evaluate(() => self.calls.flat());
  const hold = () => worker.evaluate(() => { self.gate = Promise.withResolvers(); });
  const release = () => worker.evaluate(() => { self.gate.resolve(); self.gate = null; });
  const aborts = () => worker.evaluate(() => self.aborts);
  const delivered = id => until(async () => (await sent()).includes(id), 'fixture request ' + id);
  const source = async (page, group, width) => {
    const url = await page.evaluate(clip, width);
    await page.evaluate(input => window.source(input), { url, group });
    assert.deepEqual(await page.evaluate(() => [video.videoWidth, video.duration, video.seekable.length]), [width, 120, 1]);
  };
  const open = async (group, sibling) => {
    const ready = sibling ? context.waitForEvent('page') : context.newPage();
    if (sibling) await worker.evaluate(async url => {
      const [other] = await chrome.tabs.query({ url });
      await chrome.tabs.create({ windowId: other.windowId, url: 'about:blank', active: true });
    }, sibling.url());
    const page = await ready;
    await page.bringToFront();
    await page.goto(site + '/fixture/' + group);
    await page.evaluate(fixture);
    await source(page, group, 64);
    return page;
  };
  const seek = (page, position) => page.evaluate(value => window.seek(value), position);
  const pressed = (page, value) => page.locator(bar + '[aria-pressed="' + value + '"]').waitFor();
  const translated = (page, id) => page.waitForFunction(id =>
    video.textTracks[0]?.activeCues?.[0]?.text === '测试译文 ' + id + '。', id, { polling: 75 });
  const native = page => page.waitForFunction(() => restored(), undefined, { polling: 75 });
  const toggle = async (page, enabled) => {
    await page.bringToFront();
    await pressed(page, !enabled);
    await page.locator(bar).click();
    await pressed(page, enabled);
    await until(() => worker.evaluate(async ({ site, enabled }) =>
      (await chrome.storage.local.get('captionSites')).captionSites?.[site]?.enabled === enabled,
    { site, enabled }), 'persisted player switch');
  };
  const first = await open(100);
  const popup = await context.newPage();
  await first.bringToFront();
  await popup.goto(new URL('/popup/popup.html', worker.url()).href);
  await pressed(first, false);
  await popup.bringToFront();
  await popup.locator('#remember-captions').click();
  await until(() => worker.evaluate(async site =>
    (await chrome.storage.local.get('captionSites')).captionSites?.[site]?.enabled === false, site), 'remembered site');
  await popup.close();
  assert.equal((await sent()).length, 0);
  await toggle(first, true);
  await translated(first, 100);
  assert.deepEqual(await sent(), [100]);
  await first.evaluate(async () => { video.playbackRate = 2.5; await video.play(); });
  await delivered(109);
  await first.evaluate(() => video.pause());
  assert.ok(Math.max(...await sent()) < 111, 'Rate-adjusted prefetch exceeded 15 seconds of viewing time');
  await seek(first, 96.25);
  await translated(first, 124);
  assert.deepEqual((await sent()).filter(n => n >= 111), [124]);
  const normal = (await sent()).length;
  await seek(first, 99.5);
  await native(first);
  await pause(550);
  assert.equal((await sent()).length, normal, 'Paused in a gap');
  console.log('Player: native playback, 2.5x, seek and pause, silent gaps passed');

  await hold();
  await seek(first, 68.25);
  await delivered(117);
  await seek(first, 112.25);
  await delivered(128);
  await until(async () => await aborts() > 0, 'retired seek');
  await release();
  await translated(first, 128);
  const detached = await first.evaluate(async () => {
    const removed = new Promise(resolve => video.textTracks.addEventListener('removetrack', resolve, { once: true }));
    video.querySelector('track').remove();
    await removed;
    return restored();
  });
  assert.equal(detached, true, 'Detached cues must be restored at removetrack');
  await first.locator(bar + ':not([data-state="active"])').waitFor();
  const prior = await aborts();
  await hold();
  await first.evaluate(() => window.track(200));
  await delivered(228);
  await source(first, 300, 96);
  await delivered(300);
  await until(async () => await aborts() > prior, 'retired source');
  await release();
  await translated(first, 300);
  assert.equal(await first.evaluate(() => video.textTracks.length), 1);
  console.log('Player: late seeks, track removal, new source, resolution and track passed');

  // Headless Chromium on some platforms leaves both tabs visible. In that
  // case mirror only visibility in the isolated content world, keeping the
  // native player, tab switching, messaging and extension code unchanged.
  const second = await open(400, first);
  await second.bringToFront();
  const windows = await worker.evaluate(async urls => (await chrome.tabs.query({ url: urls })).map(t => t.windowId),
    [first.url(), second.url()]);
  assert.equal(windows.length, 2);
  assert.equal(windows[0], windows[1], 'Two tabs must share a browser window');
  await pressed(second, true);
  await translated(second, 400);
  const syntheticVisibility = !await first.evaluate(() => document.hidden);
  const background = async hidden => {
    await (hidden ? second : first).bringToFront();
    if (syntheticVisibility) await worker.evaluate(async ({ url, hidden }) => {
      const [tab] = await chrome.tabs.query({ url });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, args: [hidden], func: hidden => {
        if (hidden) Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        else delete document.hidden;
        document.dispatchEvent(new Event('visibilitychange'));
      } });
    }, { url: first.url(), hidden });
  };
  await background(true);
  const before = (await sent()).length;
  await seek(first, 84.1);
  await pause(600);
  assert.equal((await sent()).length, before, 'Background seek unexpectedly translated');
  await background(false);
  await translated(first, 321);
  console.log('Player: inactive tab and resume passed, visibility fallback =', syntheticVisibility);

  await first.evaluate(() => window.track(500, 'hidden'));
  await first.locator('verso-subtitles').waitFor();
  if (await first.evaluate(() => document.pictureInPictureEnabled && !!video.requestPictureInPicture)) {
    await first.evaluate(async () => { await video.requestPictureInPicture(); });
    await background(true);
    await seek(first, 88.1);
    await delivered(522);
    await translated(first, 522);
    assert.equal(await first.evaluate(() => video.textTracks[0].mode), 'showing');
    await first.evaluate(() => document.exitPictureInPicture());
    await background(false);
    await first.locator('verso-subtitles').waitFor();
    assert.equal(await first.evaluate(() => video.textTracks[0].mode), 'hidden');
    console.log('Player: native picture-in-picture entry, background seek and mode restoration passed');
  } else console.log('Player: picture-in-picture unavailable');

  await toggle(second, false);
  await pressed(first, false);
  await Promise.all([native(first), native(second)]);
  await hold();
  await seek(second, 108.1);
  await seek(first, 80.1);
  await toggle(first, true);
  await pressed(second, true);
  await delivered(520);
  await toggle(second, false);
  await pressed(first, false);
  const atStop = (await sent()).length;
  await release();
  await Promise.all([native(first), native(second)]);
  await seek(first, 36.25);
  await second.evaluate(async () => { video.playbackRate = 1.5; await video.play(); });
  await pause(750);
  await second.evaluate(() => video.pause());
  assert.equal((await sent()).length, atStop, 'No traffic after disabling');
  await Promise.all([native(first), native(second)]);
  assert.deepEqual(errors, []);
  console.log('Player: cross-tab switches, late replies, disabled traffic and native restoration passed');
}

isolated(check, process.argv[2], { headless: process.env.VERSO_HEADED !== '1' })
  .catch(error => { console.error(error); process.exitCode = 1; });
