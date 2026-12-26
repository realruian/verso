const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { setImmediate: settle } = require('node:timers/promises');
const source = fs.readFileSync(require.resolve('../extension/content/video-player.js'), 'utf8');

class UserClick extends Event {
  constructor() { super('click'); }
  get isTrusted() { return true; }
}

function player() {
  const bar = {
    matches: selector => selector.includes('toolbar'),
    getBoundingClientRect: () => ({ height: 40 }),
    querySelector: () => null, querySelectorAll: () => [],
    insertBefore(button, slot) {
      this.button = button;
      button.isConnected = true;
      button.nextElementSibling = slot;
    }
  };
  const cc = {
    localName: 'button', textContent: 'CC', parentElement: bar,
    matches: () => true, closest: () => null, getAttribute: () => '',
    getBoundingClientRect: () => ({ width: 40, height: 40, top: 300, left: 520, right: 560 })
  };
  const container = Object.assign(new EventTarget(), {
    querySelectorAll: selector => selector === 'video' ? [video] : [cc],
    matches: () => true
  });
  const video = {
    isConnected: true, parentNode: container,
    getBoundingClientRect: () => ({ width: 640, height: 360, top: 0, bottom: 360, left: 0, right: 640 })
  };
  return { bar, video };
}

function setup(enabled = false) {
  const players = [player(), player()], sent = [], warnings = [];
  let frame;
  class Observer { observe() {} disconnect() {} }
  const document = Object.assign(new EventTarget(), {
    createElement() {
      return Object.assign(new EventTarget(), {
        style: {}, dataset: {}, setAttribute() {}, append() {}, remove() { this.isConnected = false; }
      });
    }
  });
  const context = {
    document, MutationObserver: Observer, ResizeObserver: Observer,
    getComputedStyle: () => ({ color: 'white' }), requestAnimationFrame(fn) { frame = fn; return 1; },
    Verso: { t: label => label, captionLabel: code => code }, VersoIcon: { mark: () => ({ style: {} }) }
  };
  vm.runInNewContext(source, context);
  const api = context.VersoPlayer.bind({
    list: () => players.map(p => p.video), alive: () => true, state: () => ({ enabled }),
    async toggle(value, current = () => true) {
      if (!value) enabled = false;
      const wait = Promise.withResolvers();
      sent.push({ ...wait, value });
      const result = await wait.promise;
      if (current() && result) warnings.push(result);
    }
  });
  frame();
  const buttons = players.map(p => p.bar.button);
  return { api, buttons, warnings, sent, click(i = 0) { buttons[i].dispatchEvent(new UserClick()); } };
}

test('网页脚本点击不能开启字幕，两个播放器连续点开再关时，迟到的开启回执失效', async () => {
  const p = setup();
  p.buttons[0].dispatchEvent(new Event('click'));
  assert.equal(p.sent.length, 0);
  p.click();
  p.click(1);
  assert.deepEqual(p.sent.map(x => x.value), [true, false]);
  assert.equal(p.api.wantsOff(), true);
  p.sent[1].resolve();
  await settle();
  p.sent[0].resolve('disconnected');
  await settle();
  assert.equal(p.api.wantsOff(), false);
  assert.deepEqual(p.warnings, []);
  p.api.destroy();
});

test('关字幕立即生效，回执前反复点击只保留最后意愿，单次失败仍提示并可重试', async () => {
  const p = setup(true);
  p.click();
  p.click();
  p.click();
  p.click();
  assert.deepEqual(p.sent.map(x => x.value), [false]);
  p.sent[0].resolve('unsaved');
  await settle();
  assert.deepEqual(p.sent.map(x => x.value), [false, true]);
  p.sent[1].resolve('restricted');
  await settle();
  assert.deepEqual(p.warnings, ['restricted']);
  p.click();
  assert.equal(p.sent[2].value, true);
  p.sent[2].resolve();
  await settle();
  p.api.destroy();
});

test('关闭回执前移除播放器，不再发送排队的开启，也不接受废弃按钮', async () => {
  const p = setup(true);
  p.click();
  p.click();
  p.api.destroy();
  p.click();
  p.sent[0].resolve('disconnected');
  await settle();
  assert.deepEqual(p.sent.map(x => x.value), [false]);
  assert.deepEqual(p.warnings, []);
});
