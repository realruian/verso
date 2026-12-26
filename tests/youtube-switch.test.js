const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { setImmediate: settle } = require('node:timers/promises');

const source = fs.readFileSync(require.resolve('../extension/content/content.js'), 'utf8');
const switchCode = fs.readFileSync(require.resolve('../extension/content/youtube-switch.js'), 'utf8');
const icons = fs.readFileSync(require.resolve('../extension/shared/ui-icons.js'), 'utf8');
const languages = fs.readFileSync(require.resolve('../extension/shared/languages.js'), 'utf8');

// Node has no browser input device. Keep synthetic dispatch distinct from the
// trusted click that Chromium produces for mouse and keyboard activation.
class UserClick extends Event {
  constructor() { super('click'); }
  get isTrusted() { return true; }
}

class Element extends EventTarget {
  children = [];
  style = {};
  attrs = {};
  constructor(name) { super(); this.localName = name; }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  getAttribute(key) { return this.attrs[key]; }
  get isConnected() { return !!this.parentElement; }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  get nextElementSibling() {
    if (!this.parentElement) return null;
    const siblings = this.parentElement.children;
    return siblings[siblings.indexOf(this) + 1];
  }
  append(...nodes) { for (const node of nodes) this.insertBefore(node, null); }
  insertBefore(node, ref) {
    node.remove();
    node.parentElement = this;
    this.children.splice(ref ? this.children.indexOf(ref) : this.children.length, 0, node);
  }
  remove() {
    if (!this.parentElement) return;
    const siblings = this.parentElement.children;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentElement = null;
  }
}

function setup(settings = {}) {
  const window = {}, timers = new Set(), observers = new Set(), events = new Set(), listeners = new Set();
  let visible = false;
  const state = {
    actions: [], writes: [], surfaces: [], timers, listeners, observers, events,
    tick() { for (const fn of [...observers]) fn([{addedNodes: this.cc ? [{nodeType: 1, matches: () => true}] : []}]); },
    rebuild() {
      this.controls = new Element('div');
      this.cc = new Element('button');
      this.controls.append(this.cc);
    }
  };
  const player = { querySelector: (selector) => selector === '.ytp-subtitles-button' ? state.cc : null };
  const context = vm.createContext({
    Event, MutationObserver: class {
      constructor(fn) { this.fn = fn; }
      observe() { observers.add(this.fn); }
      disconnect() { observers.delete(this.fn); }
    },
    window, top: window, location: new URL('https://www.youtube.com/watch'), mode: 'idle', target: '',
    document: {
      addEventListener(name) { events.add(name); },
      removeEventListener(name) { events.delete(name); },
      createElement: name => new Element(name), createElementNS: (_, name) => new Element(name),
      documentElement: { hasAttribute: attr => attr === 'dark' && state.dark },
      querySelector: selector => selector.includes('[theater]') && state.theater
    },
    async send(message) {
      if (message.type === 'VERSO_GET_PREFERENCES') return settings;
      if (message.type === 'VERSO_SAVE_SUBTITLE') {
        state.writes.push(message.enabled);
        if (state.fail) throw new Error('storage');
        return { ok: true, active: message.enabled, persisted: true };
      }
      if (message.type === 'VERSO_TOOLBAR_SURFACE') state.surfaces.push(message.dark);
    },
    setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    chrome: { runtime: { id: 'verso' }, storage: {
      local: { get: async () => settings, set: async ({ subtitleOn }) => state.writes.push(subtitleOn) },
      onChanged: { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn) }
    } },
    toast: { show() {} },
    subtitles: {
      player: () => player,
      isVisible: () => visible,
      start({ subtitleEngine, paused }) {
        if (paused) return;
        visible = true;
        state.actions.push(subtitleEngine);
      },
      pause() { visible = false; state.actions.push('pause'); },
      hide() { visible = false; state.actions.push('hide'); }
    }
  });
  vm.runInContext(icons, context);
  vm.runInContext(languages + '\n' + switchCode, context);
  state.localize = value => { context.Verso.setLocale(value); state.api.render(); };
  const mark = context.VersoIcon.mark;
  context.VersoIcon.mark = (...args) => (state.logo = mark(...args));
  state.api = context.VersoYouTubeSwitch({ ...context, ui: context.Verso, shutdown: () => context.shutdown() });
  state.changed = state.api.onSettings;
  context.shutdown = () => state.api.destroy();
  state.invalidate = () => { delete context.chrome.runtime.id; };
  return state;
}

test('全新安装不启动字幕，主动开启后沿用偏好，清除偏好后恢复关闭', async () => {
  const p = setup();
  p.rebuild();
  p.api.resume();
  await settle();
  p.api.resume();
  const [button] = p.controls.children;
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(p.actions, []);
  assert.deepEqual(p.writes, []);
  button.dispatchEvent(new UserClick());
  await settle();
  assert.deepEqual(p.actions, ['ai']);
  assert.deepEqual(p.writes, [true]);
  p.api.destroy();

  const next = setup({ subtitleOn: p.writes[0], subtitleEngine: 'ai' });
  next.rebuild();
  await settle();
  assert.deepEqual(next.actions, ['ai']);
  next.changed({ subtitleOn: { oldValue: true } }, 'local');
  next.api.resume();
  assert.deepEqual(next.actions, ['ai', 'hide']);
  assert.equal(next.controls.children[0].getAttribute('aria-pressed'), 'false');
  next.api.destroy();
});

test('切换界面语言更新已有 YouTube 按钮，不改变字幕开关和当前播放状态', async () => {
  const p = setup({ subtitleOn: true, subtitleEngine: 'ai' });
  p.rebuild();
  await settle();
  const [button] = p.controls.children;
  p.localize('en');
  assert.equal(button.getAttribute('aria-label'), 'Verso Chinese captions');
  assert.equal(button.title, 'Verso · Looking for captions…');
  p.localize('zh-CN');
  assert.equal(button.title, 'Verso · 正在检测字幕…');
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(p.actions, ['ai']);
  assert.deepEqual(p.writes, []);
  p.api.destroy();
});

test('自动触发的点击和已卸载的按钮不能改变持久字幕偏好', async () => {
  for (const enabled of [false, true]) {
    const p = setup({ subtitleOn: enabled, subtitleEngine: 'ai' });
    p.rebuild();
    await settle();
    const [button] = p.controls.children;
    button.dispatchEvent(new Event('click'));
    await settle();
    assert.deepEqual(p.writes, []);
    assert.equal(button.getAttribute('aria-pressed'), String(enabled));
    p.api.destroy();
    button.dispatchEvent(new UserClick());
    await settle();
    assert.deepEqual(p.writes, []);
    assert.deepEqual(p.actions, enabled ? ['ai'] : []);
  }
});

test('扩展重载后隐藏旧版残留的播放器按钮，失联的脚本不再抢占 CC 位置', async () => {
  const p = setup({ subtitleOn: false });
  p.rebuild();
  const old = new Element('button');
  old.className = 'ytp-button';
  old.setAttribute('aria-label', 'Verso 中文字幕');
  p.controls.insertBefore(old, p.cc);
  await settle();
  p.tick();
  const visible = p.controls.children.filter(el => el.style.display !== 'none');
  assert.equal(visible.length, 2);
  assert.equal(visible[1], p.cc);
  assert.ok(visible[0].contains(p.logo));
  p.invalidate();
  p.tick();
  assert.equal(p.observers.size + p.events.size + p.timers.size, 0);
  assert.equal(p.listeners.size, 0);
  assert.equal(visible[0].isConnected, false);
});

test('工具栏只在剧场模式、页面明暗或设置发生变化时同步，关闭字幕也能使用', async () => {
  const p = setup({ subtitleOn: false, toolbarBackground: false });
  await settle();
  p.tick();
  p.theater = true;
  p.tick();
  p.tick();
  p.theater = false;
  p.tick();
  p.dark = true;
  p.tick();
  assert.deepEqual(p.surfaces, [false, true, false, true]);
  p.changed({ toolbarBackground: { newValue: true } }, 'local');
  p.dark = false;
  p.tick();
  p.theater = true;
  p.tick();
  assert.deepEqual(p.surfaces, [false, true, false, true, false]);
  assert.deepEqual(p.actions, []);
  p.api.destroy();
});

test('Verso 标志按钮紧邻原生 CC，点击同步视觉状态、aria、字幕服务和持久设置', async () => {
  const p = setup({ subtitleOn: false, subtitleEngine: 'ai' });
  p.rebuild();
  await settle();
  const [button] = p.controls.children;
  assert.equal(button.nextElementSibling, p.cc);
  assert.equal(button.localName, 'button');
  assert.match(button.getAttribute('aria-label'), /Verso/);
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  assert.ok(p.logo && button.contains(p.logo), '按钮应包含 VersoIcon.mark 生成的品牌图标');
  assert.equal(p.logo.localName, 'svg');
  assert.equal(p.logo.children[0].localName, 'image');
  assert.match(p.logo.children[0].getAttribute('href'), /^data:image\/png;base64,iVBOR/);
  assert.equal(p.logo.getAttribute('aria-hidden'), 'true');
  assert.equal(Number(p.logo.style.opacity), 0.4);
  button.dispatchEvent(new UserClick());
  await settle();
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  assert.equal(Number(p.logo.style.opacity), 1);
  button.dispatchEvent(new UserClick());
  await settle();
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  assert.equal(Number(p.logo.style.opacity), 0.4);
  assert.deepEqual(p.actions, ['ai', 'hide']);
  assert.deepEqual(p.writes, [true, false]);
  p.api.destroy();
});

test('CC 迟到或控制栏重建时只挂载一个开关，跟随外部设置，销毁后停止挂载', async () => {
  const p = setup({ subtitleOn: true, subtitleEngine: 'ai' });
  await settle();
  p.rebuild();
  p.tick();
  assert.equal(p.controls.children[0].getAttribute('aria-pressed'), 'true');
  assert.equal(Number(p.logo.style.opacity), 1);
  p.changed({ subtitleOn: { newValue: false } }, 'local');
  p.rebuild();
  p.tick();
  p.tick();
  assert.equal(p.controls.children.length, 2);
  const [button] = p.controls.children;
  assert.equal(button.nextElementSibling, p.cc);
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  assert.equal(Number(p.logo.style.opacity), 0.4);
  assert.deepEqual(p.actions, ['ai', 'hide']);
  assert.deepEqual(p.writes, []);
  p.api.destroy();
  p.tick();
  assert.deepEqual(p.controls.children, [p.cc]);
  assert.equal(p.observers.size + p.events.size + p.timers.size, 0);
  assert.equal(p.listeners.size, 0);
});

test('在读取首选项完成前销毁，迟到的设置不能重新开启字幕或挂载按钮', async () => {
  let resolve;
  const p = setup(new Promise(done => { resolve = done; }));
  p.rebuild();
  p.api.destroy();
  resolve({ subtitleOn: true });
  await settle();
  assert.deepEqual(p.actions, []);
  assert.deepEqual(p.controls.children, [p.cc]);
  assert.equal(p.observers.size + p.events.size + p.timers.size, 0);
  assert.equal(p.listeners.size, 0);
});

test('显示原文同步按钮但保留字幕偏好，单击即可重新开启', async () => {
  const p = setup({ subtitleOn: true, subtitleEngine: 'ai' });
  p.rebuild();
  await settle();
  const [button] = p.controls.children;
  p.api.pause();
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  assert.match(button.title, /已关闭/);
  p.api.resume();
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  p.api.pause();
  assert.deepEqual(p.writes, []);
  button.dispatchEvent(new UserClick());
  await settle();
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(p.actions, ['ai', 'pause', 'ai', 'pause', 'ai']);
  assert.deepEqual(p.writes, [true]);
  p.api.destroy();
});

test('首选项读取期间关闭字幕，旧快照和网页翻译均不会重新打开', async () => {
  let resolve;
  const p = setup(new Promise(done => { resolve = done; }));
  p.rebuild();
  p.api.set(false);
  p.api.resume();
  resolve({ subtitleOn: true });
  await settle();
  assert.deepEqual(p.actions, []);
  assert.deepEqual(p.writes, [false]);
  assert.equal(p.controls.children[0].getAttribute('aria-pressed'), 'false');
  p.api.destroy();
});

test('首选项读取期间从另一页启用字幕并切换引擎，只使用新设置启动一次', async () => {
  let resolve;
  const p = setup(new Promise(done => { resolve = done; }));
  p.rebuild();
  p.changed({
    subtitleOn: { newValue: true }, subtitleEngine: { newValue: 'ai' },
    toolbarBackground: { newValue: false }
  }, 'local');
  resolve({ subtitleOn: false, subtitleEngine: 'ai', toolbarBackground: true });
  await settle();
  assert.deepEqual(p.actions, ['ai']);
  assert.deepEqual(p.writes, []);
  assert.deepEqual(p.surfaces, [false]);
  assert.equal(p.controls.children[0].getAttribute('aria-pressed'), 'true');
  p.api.destroy();
});

test('普通视频站翻译网页不启动字幕，仅在本页主动开启后随译文恢复', async () => {
  const requests = [];
  let receive;
  vm.runInNewContext(languages + '\n' + fs.readFileSync(require.resolve('../extension/content/segments.js'), 'utf8') + '\n' + source, {
    window: {}, top: {}, location: new URL('https://video.example/'),
    document: {
      addEventListener(name) { events.add(name); },
      removeEventListener(name) { events.delete(name); }, title: 'Video', documentElement: {}, querySelector() {} },
    MutationObserver: class { observe() {} takeRecords() { return []; } },
    IntersectionObserver: class {}, addEventListener() {}, setTimeout() {}, clearTimeout() {},
    VersoAppearance: { normalize: () => ({}) },
    VersoVideoTracks: ({ translate }) => ({ start: () => translate(['Hello']), hide() {} }),
    chrome: {
      runtime: {
        getManifest: () => ({ version: 'test' }),
        onMessage: { addListener(fn) { receive = fn; } },
        async sendMessage(message) { requests.push(message); return { translations: ['你好'] }; }
      },
      storage: { onChanged: { addListener() {} } }
    }
  });
  const send = (type, fields) => receive({ type, target: 'zh-CN', ...fields }, {}, () => {});
  send('VERSO_TRANSLATE');
  send('VERSO_SET_MODE', { mode: 'original' });
  send('VERSO_SET_MODE', { mode: 'translated' });
  assert.equal(requests.length, 0);
  send('VERSO_SUBTITLES', { enabled: true });
  send('VERSO_SET_MODE', { mode: 'original' });
  send('VERSO_SET_MODE', { mode: 'translated' });
  send('VERSO_SUBTITLES', { enabled: false });
  send('VERSO_TRANSLATE', { subtitleEngine: 'ai' });
  assert.deepEqual(requests.map(request => request.type), ['VERSO_TRANSLATE_TEXTS', 'VERSO_CANCEL', 'VERSO_TRANSLATE_TEXTS', 'VERSO_CANCEL']);
  assert.ok(requests.every(request => request.kind === 'subtitle'));
  assert.deepEqual(requests.filter(request => request.type === 'VERSO_TRANSLATE_TEXTS').map(request => request.engine), ['ai', 'ai']);
  send('VERSO_SUBTITLES', { enabled: true, subtitleEngine: 'ai' });
  assert.equal(requests.at(-1).engine, 'ai');
});

test('旧的免费字幕不会自动启动付费请求', async () => {
  for (const subtitleEngine of ['google', undefined]) {
    const p = setup({ subtitleOn: true, subtitleEngine });
    p.rebuild();
    await settle();
    assert.deepEqual(p.actions, []);
    p.api.destroy();
  }
});

test('读取旧偏好期间翻译网页不会替用户同意开启付费字幕', async () => {
  for (const subtitleEngine of ['google', undefined]) {
    const { promise, resolve } = Promise.withResolvers();
    const p = setup(promise);
    p.rebuild();
    p.api.resume({ subtitleEngine: 'ai' });
    resolve({ subtitleOn: true, subtitleEngine });
    await settle();
    assert.deepEqual(p.actions, []);
    assert.deepEqual(p.writes, []);
    assert.equal(p.controls.children[0].getAttribute('aria-pressed'), 'false');
    p.api.destroy();
  }
});

test('跨标签只改动一个字幕字段时，按完整的开关和服务偏好决定是否运行', async () => {
  const p = setup({ subtitleOn: false, subtitleEngine: 'google' });
  p.rebuild();
  await settle();
  const update = changes => { p.changed(changes, 'local'); };
  update({ subtitleOn: { newValue: true } });
  assert.deepEqual(p.actions, []);
  update({ subtitleEngine: { newValue: 'ai' } });
  assert.deepEqual(p.actions, ['ai']);
  update({ subtitleEngine: { oldValue: 'ai' } });
  assert.deepEqual(p.actions, ['ai', 'hide']);
  await p.api.set(true);
  update({ subtitleEngine: { newValue: 'ai' } });
  assert.deepEqual(p.actions, ['ai', 'hide', 'ai']);
  assert.deepEqual(p.writes, [true]);
  p.api.destroy();
});

test('字幕开启等写入确认，关闭写失败仍立即停发，之后可重试', async () => {
  const p = setup();
  p.rebuild();
  await settle();
  const opening = p.api.set(true);
  assert.deepEqual(p.actions, []);
  assert.equal((await opening).active, true);
  p.fail = true;
  const closing = p.api.set(false);
  assert.deepEqual(p.actions, ['ai', 'hide']);
  assert.equal((await closing).persisted, false);
  assert.equal((await p.api.set(true)).active, false);
  assert.deepEqual(p.actions, ['ai', 'hide']);
  p.fail = false;
  await Promise.all([p.api.set(true), p.api.set(false)]);
  assert.deepEqual(p.actions, ['ai', 'hide']);
  p.api.destroy();
});

test('已有开关紧邻 CC 时接管后来插入的残留按钮，保留无关同名控件', async () => {
  const p = setup();
  p.rebuild();
  await settle();
  const [current] = p.controls.children;
  const other = new Element('button'), old = new Element('button');
  other.setAttribute('aria-label', 'Verso 中文字幕');
  old.setAttribute('data-verso-captions', '');
  p.controls.insertBefore(other, current);
  for (const before of [current, p.cc]) {
    p.controls.insertBefore(old, before);
    p.tick();
    assert.equal(old.style.display, 'none');
    assert.equal(old.disabled, true);
    assert.equal(other.style.display, undefined);
    assert.deepEqual(p.controls.children.filter(n => !n.disabled), [other, current, p.cc]);
  }
  current.dispatchEvent(new Event('verso-retire'));
  assert.equal(p.observers.size + p.events.size + p.listeners.size, 0);
});
