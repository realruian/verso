const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { setImmediate: settle } = require('node:timers/promises');
const manifest = require('../extension/manifest.json');

function event() {
  const listeners = [];
  return {
    addListener(fn) { listeners.push(fn); },
    async fire(...args) {
      for (const fn of listeners) await fn(...args);
      await settle(); // 部分 Chrome 事件监听器会在未返回 Promise 的情况下异步发消息。
    }
  };
}

function extension() {
  const calls = [], settings = { subtitleEngine: 'google', target: 'zh-CN' };
  const installed = event(), clicked = event(), command = event();
  const menus = [], injected = [], statuses = new Map();
  let receive;
  const stub = { addListener() {} };
  const chrome = {
    storage: { local: { get: async () => settings, set: async values => Object.assign(settings, values) } },
    tabs: {
      get: async () => ({ url: 'https://x.com/' }), onUpdated: stub, onRemoved: stub,
      query: async () => [{ id: 99 }], // 模拟焦点已转到别的标签页。
      async sendMessage(id, message, options) {
        calls.push({ id, message, options });
        if (message.type === 'OT_STATUS') return statuses.get(id);
      }
    },
    contextMenus: {
      onClicked: clicked,
      create(item) { menus.push(item); return item.id; }
    },
    commands: { onCommand: command },
    scripting: { async executeScript({ target, files }) { injected.push(target.tabId); calls.push([...files]); } },
    runtime: { getManifest: () => manifest, onInstalled: installed, openOptionsPage() {}, onMessage: { addListener(fn) { receive = fn; } } }
  };
  const context = { chrome, importScripts() {} };
  vm.createContext(context);
  for (const file of ['shared/languages.js', 'background/background.js']) vm.runInContext(fs.readFileSync(require.resolve('../extension/' + file), 'utf8'), context);
  const send = (request, frameId = 0) => new Promise(resolve => receive(request, { tab: { id: 17 }, frameId }, resolve));
  return { send, calls, settings, installed, clicked, command, menus, statuses, injected };
}

test('按需注入与 YouTube 预加载的文件一致，单开字幕不触发网页翻译', async () => {
  const { send, calls } = extension();
  assert.equal((await send({ type: 'OT_SET_SUBTITLES', tabId: 17, enabled: true })).ok, true);
  assert.deepEqual(calls[0], ['shared/languages.js', 'shared/ui-icons.js', 'shared/appearance.js', 'content/video-tracks.js', 'content/content.js']);
  assert.equal(calls[1].message.type, 'OT_SUBTITLES');
  assert.equal(calls[1].message.enabled, true);
  assert.equal(calls[1].message.subtitleEngine, 'google');
  assert.equal(calls.length, 2);
  assert.equal(manifest.content_scripts[0].run_at, 'document_start');
});

test('状态栏换语言只重译发起的标签页，并拒绝子框架和无效语言', async () => {
  const { send, calls, settings } = extension();
  assert.ok((await send({ type: 'OT_CHANGE_TARGET', target: 'ja' }, 42)).error);
  assert.ok((await send({ type: 'OT_CHANGE_TARGET', target: 'xx' })).error);
  assert.equal(calls.length, 0);
  assert.equal((await send({ type: 'OT_CHANGE_TARGET', target: 'ja' })).ok, true);
  assert.equal(calls[0].id, 17);
  assert.equal(settings.target, 'ja');
  assert.equal(calls[0].message.type, 'OT_TRANSLATE');
  assert.equal(calls[0].message.target, 'ja');
  assert.equal(calls[0].message.display, 'bilingual');
  assert.equal(calls[0].message.scope, 'lazy');
});

const toggle = 'toggle-translation';

test('翻译配置失效后用快捷键或右键重译当前页，只传服务名称和本页目标语言', async () => {
  const { calls, statuses, command, clicked, settings } = extension();
  Object.assign(settings, { engine: 'ai', aiKey: 'private', glossary: 'local' });
  const tab = { id: 42 };
  statuses.set(tab.id, { mode: 'stale', target: 'fr' });
  await command.fire(toggle, tab);
  await clicked.fire({ menuItemId: toggle }, tab);
  const starts = calls.filter(call => call.message?.type === 'OT_TRANSLATE');
  assert.equal(starts.length, 2);
  for (const { id, message } of starts) {
    assert.equal(id, tab.id);
    assert.equal(message.engine, 'ai');
    assert.equal(message.target, 'fr');
    assert.equal('aiKey' in message || 'glossary' in message, false);
  }
});

test('首次安装和升级时注册单个 Verso 翻译菜单，覆盖页面、框架、选区、链接和媒体', async () => {
  assert.ok(manifest.permissions.includes('contextMenus'));
  for (const reason of ['install', 'update']) {
    const { installed, menus } = extension();
    assert.equal(menus.length, 0);
    await installed.fire({ reason });
    assert.equal(menus.length, 1);
    const [menu] = menus;
    assert.equal(menu.id, toggle);
    assert.equal(menu.title, '用 Verso 翻译此页');
    for (const kind of ['page', 'frame', 'selection', 'link', 'image', 'video']) {
      assert.ok(menu.contexts.includes('all') || menu.contexts.includes(kind), `缺少菜单场景 ${kind}`);
    }
  }
});

test('右键菜单与快捷键都只操作发起的标签页，翻译后可在原文和译文之间切换', async () => {
  for (const entry of ['menu', 'command']) {
    const { clicked, command, statuses, calls, injected } = extension();
    const tab = { id: 42 };
    const trigger = () => entry === 'menu'
      ? clicked.fire({ menuItemId: toggle, frameId: 7 }, tab)
      : command.fire(toggle, tab);
    await trigger(); // 首次使用还没有内容脚本回复。
    statuses.set(tab.id, { mode: 'translated' });
    await trigger();
    statuses.set(tab.id, { mode: 'original' });
    await trigger();
    assert.deepEqual(injected, [42], entry);
    const messages = calls.filter(call => call.message);
    assert.ok(messages.every(({ message, options }) => message.type === 'OT_STATUS' || options?.frameId == null),
      '即使右键命中子框架也应向整页发送翻译和切换指令');
    assert.deepEqual(messages.map(({ id, message, options }) => [
      id, message.type, message.type === 'OT_STATUS' ? options?.frameId : message.mode || message.target
    ]), [
      [42, 'OT_STATUS', 0], [42, 'OT_TRANSLATE', 'zh-CN'],
      [42, 'OT_STATUS', 0], [42, 'OT_SET_MODE', 'original'],
      [42, 'OT_STATUS', 0], [42, 'OT_SET_MODE', 'translated']
    ], entry);
  }
});

test('其它菜单或缺少有效标签页的右键事件不会误翻译当前活动页', async () => {
  const { clicked, calls, injected } = extension();
  await clicked.fire({ menuItemId: 'another-menu' }, { id: 42 });
  for (const tab of [undefined, {}, { id: -1 }, { id: '42' }]) await clicked.fire({ menuItemId: toggle }, tab);
  assert.deepEqual(calls, []);
  assert.deepEqual(injected, []);
});

test('子框架退出后清理旧进度，不把已移除的段落计入弹窗', async () => {
  const { send } = extension();
  send({ type: 'OT_PROGRESS', state: { mode: 'translated', total: 2, completed: 2 } });
  send({ type: 'OT_PROGRESS', state: { mode: 'translating', total: 3 } }, 7);
  const query = () => send({ type: 'OT_GET_STATE', tabId: 17 });
  assert.equal((await query()).total, 5);
  send({ type: 'OT_PROGRESS', state: { mode: 'idle', total: 3 } }, 7);
  const main = await query();
  assert.equal(main.total, 2);
  assert.equal(main.mode, 'translated');
});

test('浏览器未提供 openPopup 时，失败提示仍可从工具栏读取', async () => {
  const { clicked, send, settings } = extension();
  Object.defineProperty(settings, 'target', { get() { throw new Error('unavailable'); } });
  await clicked.fire({ menuItemId: toggle }, { id: 17 });
  assert.equal((await send({ type: 'OT_GET_STATE', tabId: 17 })).message, 'unavailable');
});
