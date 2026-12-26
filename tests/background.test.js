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

function extension(browserLanguage = 'zh-CN', clock = Date, session) {
  const calls = [], settings = { subtitleEngine: 'ai', target: 'zh-CN' };
  const installed = event(), clicked = event(), command = event();
  const startup = event(), changed = event(), updated = event(), removed = event();
  const menus = [], menuUpdates = [], injected = [], statuses = new Map();
  const toolbar = new Map(), providers = {}, transport = {};
  const captionSites = { confirmed: async () => settings.captionSites || {}, canReadFrame: async () => true };
  let receive;
  const chrome = {
    i18n: { getUILanguage: () => browserLanguage },
    storage: {
      local: { setAccessLevel: async () => {}, get: async () => settings, set: async values => Object.assign(settings, values) },
      onChanged: changed, session
    },
    tabs: {
      get: async () => ({ url: 'https://x.com/' }), onUpdated: updated, onRemoved: removed,
      async create({ url }) { calls.push(url); },
      query: async () => [{ id: 99 }], // 模拟焦点已转到别的标签页。
      async sendMessage(id, message, options) {
        calls.push({ id, message, options });
        if (message.type === 'VERSO_STATUS') return statuses.get(id);
        return { ok: true, retried: message.retryOnly ? 1 : 0, operationId: message.operationId };
      }
    },
    contextMenus: {
      onClicked: clicked,
      create(item) { menus.push(item); return item.id; },
      update(id, { title }, done) { menuUpdates.push([id, title]); done?.(); }
    },
    commands: { onCommand: command },
    scripting: { async executeScript({ target, files }) {
      if (files) { injected.push(target.tabId); calls.push([...files]); }
      return [{ frameId: 0, documentId: 'main' }];
    } },
    runtime: {
      id: 'verso', getContexts: async () => [], sendMessage: async () => {},
      getManifest: () => manifest, getURL: path => 'chrome-extension://verso/' + path,
      onStartup: startup, onInstalled: installed, openOptionsPage() {},
      onMessage: { addListener(fn) { receive = fn; } }
    }
  };
  const context = {
    VersoCaptionSites: captionSites,
    chrome, URL, Date: clock, VersoTransport: transport, setTimeout, clearTimeout, AbortController, importScripts() {}, VersoProviders: providers,
    VersoToolbar: {
      busy(id, active, state) { toolbar.set(id, { active, ...state }); },
      forget(id) { toolbar.delete(id); }
    }
  };
  vm.createContext(context);
  for (const file of ['shared/languages.js', 'background/background.js']) vm.runInContext(fs.readFileSync(require.resolve('../extension/' + file), 'utf8'), context);
  const raw = receive;
  receive = (request, sender, reply) => {
    const url = request.type === 'VERSO_TEST_AI' ? chrome.runtime.getURL('options/options.html') :
      request.tabId !== undefined ? chrome.runtime.getURL('popup/popup.html') : 'https://example.org/';
    const fields = request.type === 'VERSO_TRANSLATE_TEXTS' ? { target: 'zh-CN' } : {};
    return raw({ ...fields, ...request }, { id: 'verso', url, documentId: sender.frameId ? 'child' : 'main', ...sender }, reply);
  };
  const send = (request, frameId = 0, id = 17) => new Promise(resolve => {
    if (!receive(request, { tab: { id }, frameId }, resolve)) resolve();
  });
  return { raw, chrome, receive, send, calls, settings, installed, clicked, command, menus, statuses, injected,
    startup, changed, updated, removed, menuUpdates, toolbar, providers, transport, captionSites, scripting: chrome.scripting, runtime: chrome.runtime, tabs: chrome.tabs };
}

test('弹窗发起翻译时只接受原主文档，跳转后不发翻译指令', async () => {
  const p = extension();
  const request = { type: 'VERSO_START', target: 'fr', tabId: 17, documentId: 'first' };
  let target;
  p.scripting.executeScript = async args => {
    target = args.target;
    return [{ frameId: 0, documentId: 'second' }];
  };
  const result = await p.send(request);
  assert.equal(result?.navigated, true);
  assert.deepEqual([...target.documentIds], ['first']);
  assert.ok(!p.calls.some(c => c.message?.type === 'VERSO_TRANSLATE'));
  assert.equal((await p.send({ ...request, documentId: 'second' })).ok, true);
  assert.equal(p.calls.find(c => c.message?.type === 'VERSO_TRANSLATE').options.documentId, 'second');
  for (const documentId of ['', 1, {}, 'bad id', 'a'.repeat(129)]) {
    assert.equal((await p.send({ ...request, documentId })).error, '无效的扩展请求');
  }
});

test('跨站字幕在交给翻译服务前复核权限，撤销期间的迟到请求不会离开扩展', async () => {
  const { send, captionSites, providers } = extension();
  const calls = [];
  providers.translate = async texts => { calls.push(...texts); return { translations: ['译文'] }; };
  captionSites.canReadFrame = async sender => sender.frameId === 7;
  const start = frame => send({ type: 'VERSO_TRANSLATE_TEXTS', kind: 'subtitle',
    requestId: 1, texts: ['test ' + frame] }, frame);
  assert.ok((await start(8)).error);
  assert.deepEqual(calls, []);
  await start(7);
  await start(0);
  assert.deepEqual(calls, ['test 7', 'test 0']);
  captionSites.canReadFrame = async () => { throw Error('access unavailable'); };
  assert.ok((await start(7)).error);
  assert.equal(calls.length, 2);
});

test('普通网页不注入 YouTube 专用模块，单开字幕不触发网页翻译', async () => {
  const { send, calls } = extension();
  assert.equal((await send({ type: 'VERSO_SET_SUBTITLES', tabId: 17, enabled: true })).ok, true);
  assert.deepEqual(calls[0], ['shared/languages.js', 'shared/ui-icons.js', 'shared/appearance.js', 'shared/inline.js', 'content/segments.js', 'content/video-tracks.js', 'content/content.js']);
  assert.equal(calls[1].message.type, 'VERSO_SUBTITLES');
  assert.equal(calls[1].message.enabled, true);
  assert.equal(calls[1].message.subtitleEngine, 'ai');
  assert.equal(calls.length, 2);
  assert.equal(manifest.content_scripts[0].run_at, 'document_start');
});

test('状态栏换语言只重译发起的标签页，并拒绝子框架和无效语言', async () => {
  const { send, calls, settings } = extension();
  assert.ok((await send({ type: 'VERSO_CHANGE_TARGET', target: 'ja' }, 42)).error);
  assert.ok((await send({ type: 'VERSO_CHANGE_TARGET', target: 'xx' })).error);
  assert.equal(calls.length, 0);
  assert.equal((await send({ type: 'VERSO_CHANGE_TARGET', target: 'ja' })).ok, true);
  assert.equal(calls.at(-1).id, 17);
  assert.equal(settings.target, 'ja');
  assert.equal(calls.at(-1).message.type, 'VERSO_TRANSLATE');
  assert.equal(calls.at(-1).message.target, 'ja');
  assert.equal(calls.at(-1).message.display, 'bilingual');
  assert.equal(calls.at(-1).message.scope, 'lazy');
});

const toggle = 'toggle-translation';

test('原文调整语言只写偏好和本页待选目标，确认前不注入、不发翻译命令', async () => {
  const { send, raw, calls, settings, tabs, chrome, injected } = extension();
  const message = { type: 'VERSO_SET_TARGET', tabId: 17, target: 'fr', operationId: 52 };
  for (const extra of [{ target: 'xx' }, { operationId: -1 }, { documentId: 'body' }, { tabId: -1 }]) {
    assert.equal((await send({ ...message, ...extra })).ok, false);
  }
  const fromPage = await new Promise(reply => raw(message, {
    id: chrome.runtime.id, url: 'https://example.org/', frameId: 0, tab: { id: 17 }, documentId: 'main'
  }, reply));
  assert.equal(fromPage.ok, false);
  assert.equal(settings.target, 'zh-CN');
  const deliver = tabs.sendMessage;
  tabs.sendMessage = async (...args) => {
    await deliver(...args);
    return { ok: true, desiredTarget: 'fr' };
  };
  assert.equal((await send(message)).desiredTarget, 'fr');
  assert.equal(settings.target, 'fr');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].id, 17);
  assert.equal(calls[0].options.frameId, 0);
  assert.equal(calls[0].message.operationId, 52);
  assert.equal(calls[0].message.target, 'fr');
  assert.notEqual(calls[0].message.type, 'VERSO_TRANSLATE');
  assert.deepEqual(injected, []);
  tabs.sendMessage = async () => { throw Error('The document was closed.'); };
  const saved = await send({ ...message, target: 'ja' });
  assert.equal(saved.ok, true);
  assert.equal(saved.desiredTarget, '');
  assert.equal(settings.target, 'ja');
});

test('仅明确选过新语言的页面用快捷键启动新翻译，不重试旧目标或绕过限流', async () => {
  const { send, statuses, calls, command } = extension();
  const tab = { id: 17 };
  for (const mode of ['original', 'error', 'stale']) {
    const state = { mode, total: 2, failed: 1, target: 'zh-CN', desiredTarget: 'fr', operationId: 2 };
    assert.equal((await send({ type: 'VERSO_PROGRESS', state: { ...state, desiredTarget: 'bad' } })).ok, false);
    await send({ type: 'VERSO_PROGRESS', state });
    statuses.set(tab.id, state);
    assert.equal((await send({ type: 'VERSO_GET_STATE', tabId: tab.id })).desiredTarget, 'fr');
    await command.fire(toggle, tab);
    assert.equal(calls.at(-1).message.type, 'VERSO_TRANSLATE');
    assert.equal(calls.at(-1).message.target, 'fr');
    assert.equal(calls.at(-1).message.retryOnly, false);
  }
  statuses.set(tab.id, { mode: 'error', errorCode: 'limited', total: 1, failed: 1,
    retryAt: Date.now() + 50000, target: 'zh-CN', desiredTarget: 'fr' });
  await command.fire(toggle, tab);
  assert.equal(calls.filter(c => c.message?.type === 'VERSO_TRANSLATE').length, 3);
  statuses.set(18, { mode: 'original', target: 'zh-CN' });
  await command.fire(toggle, { id: 18 });
  assert.equal(calls.at(-1).message.type, 'VERSO_SET_MODE');
  assert.equal(calls.at(-1).message.mode, 'translated');
});

test('额度不足统一透传 payment，字幕和网页都不回显服务商原文', async () => {
  const { send, providers } = extension();
  providers.translate = async () => { throw Object.assign(new Error('private provider response'), { status: 402, serviceCode: 'payment' }); };
  for (const kind of ['page', 'subtitle']) {
    const result = await send({ type: 'VERSO_TRANSLATE_TEXTS', kind, texts: ['Example.'] });
    assert.equal(result.status, 402);
    assert.equal(kind === 'page' ? result.errorCode : result.error, 'payment');
    assert.doesNotMatch(JSON.stringify(result), /private/);
  }
});

test('翻译配置失效后用快捷键或右键重译当前页，只传服务名称和本页目标语言', async () => {
  const { calls, statuses, command, clicked, settings } = extension();
  Object.assign(settings, { engine: 'ai', aiKey: 'private', glossary: 'local' });
  const tab = { id: 42 };
  statuses.set(tab.id, { mode: 'stale', target: 'fr' });
  await command.fire(toggle, tab);
  await clicked.fire({ menuItemId: toggle }, tab);
  const starts = calls.filter(call => call.message?.type === 'VERSO_TRANSLATE');
  assert.equal(starts.length, 2);
  for (const { id, message } of starts) {
    assert.equal(id, tab.id);
    assert.equal(message.engine, 'ai');
    assert.equal(message.target, 'fr');
    assert.equal('aiKey' in message || 'glossary' in message, false);
  }
});

test('页内重新翻译仅接受主文档和本页目标，保留其他页面保存的语言', async () => {
  const { send, calls, settings } = extension();
  const request = { type: 'VERSO_RESTART_PAGE', target: 'ja' };
  assert.equal((await send(request, 2)).ok, false);
  assert.equal((await send({ ...request, target: 'any' })).ok, false);
  assert.equal((await send({ ...request, extra: true })).ok, false);
  assert.equal(calls.length, 0);
  assert.equal((await send(request)).ok, true);
  assert.equal(settings.target, 'zh-CN');
  assert.equal(calls.at(-1).message.target, 'ja');
  assert.equal(calls.at(-1).message.retryOnly, false);
});

test('快捷键遇到已移除的失败项或限流时显示弹窗，不自动发送整页任务', async () => {
  const { chrome, tabs, statuses, command, calls } = extension();
  const opened = [];
  chrome.action = { openPopup: async ({ windowId }) => opened.push(windowId) };
  const send = tabs.sendMessage;
  tabs.sendMessage = async (...args) => {
    const response = await send(...args);
    return args[1].type === 'VERSO_TRANSLATE' ? { ...response, retried: 0 } : response;
  };
  const tab = { id: 17, windowId: 33 };
  statuses.set(17, { mode: 'error', target: 'ja', failed: 1, total: 4, errorCode: 'timeout' });
  await command.fire(toggle, tab);
  statuses.set(17, { mode: 'error', target: 'ja', failed: 1, errorCode: 'limited', retryAt: Date.now() + 5000 });
  await command.fire(toggle, tab);
  assert.deepEqual(opened, [33, 33]);
  assert.deepEqual(calls.filter(c => c.message?.type === 'VERSO_TRANSLATE').map(c => c.message.retryOnly), [true]);
});

test('首次安装直接打开翻译服务，更新时保留当前页面', async () => {
  const { installed, calls } = extension();
  await installed.fire({ reason: 'update' });
  assert.deepEqual(calls, []);
  await installed.fire({ reason: 'install' });
  assert.deepEqual(calls, ['chrome-extension://verso/options/options.html#services']);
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

test('右键菜单随插件界面语言切换，自动模式跟随浏览器，不受目标语言或会话存储影响', async () => {
  const { settings, installed, startup, changed, menus, menuUpdates } = extension('en-US');
  const zh = '用 Verso 翻译此页', en = 'Translate this page with Verso';
  settings.uiLanguage = 'auto';
  await installed.fire({ reason: 'install' });
  assert.equal(menus[0].title, en);
  await changed.fire({ target: { newValue: 'zh-CN' } }, 'local');
  await changed.fire({ uiLanguage: { newValue: 'zh-CN' } }, 'session');
  assert.equal(menuUpdates.length, 0);
  for (const newValue of ['zh-CN', 'en', 'auto']) await changed.fire({ uiLanguage: { newValue } }, 'local');
  settings.uiLanguage = 'zh-CN';
  await startup.fire();
  assert.deepEqual(menuUpdates, [[toggle, zh], [toggle, en], [toggle, en], [toggle, zh]]);
  assert.equal(menus.length, 1);
});

test('右键菜单与快捷键都只操作发起的标签页，翻译后可在原文和译文之间切换', async () => {
  for (const entry of ['menu', 'command']) {
    const { clicked, command, statuses, calls, injected } = extension();
    const tab = { id: 42 };
    const trigger = () => entry === 'menu'
      ? clicked.fire({ menuItemId: toggle, frameId: 7 }, tab)
      : command.fire(toggle, tab);
    await trigger();
    statuses.set(tab.id, { mode: 'translated' });
    await trigger();
    statuses.set(tab.id, { mode: 'original' });
    await trigger();
    assert.deepEqual(injected, [42], entry);
    const messages = calls.filter(call => call.message);
    assert.ok(messages.every(({ message, options }) => message.type === 'VERSO_STATUS' || options?.documentId === 'main'),
      '即使右键命中子框架也应向整页发送翻译和切换指令');
    assert.deepEqual(messages.map(({ id, message, options }) => [
      id, message.type, message.type === 'VERSO_STATUS' ? options?.frameId : message.mode || message.target
    ]), [
      [42, 'VERSO_STATUS', 0], [42, 'VERSO_TRANSLATE', 'zh-CN'],
      [42, 'VERSO_STATUS', 0], [42, 'VERSO_SET_MODE', 'original'],
      [42, 'VERSO_STATUS', 0], [42, 'VERSO_SET_MODE', 'translated']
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
  const { send, toolbar } = extension();
  send({ type: 'VERSO_PROGRESS', state: { mode: 'translated', total: 2, completed: 2 } });
  send({ type: 'VERSO_PROGRESS', state: { mode: 'translating', total: 3 } }, 7);
  const query = () => send({ type: 'VERSO_GET_STATE', tabId: 17 });
  assert.equal((await query()).total, 5);
  assert.equal(toolbar.get(17).active, true);
  send({ type: 'VERSO_PROGRESS', state: { mode: 'idle', total: 3 } }, 7);
  const main = await query();
  assert.equal(main.total, 2);
  assert.equal(main.mode, 'translated');
  assert.equal(toolbar.get(17).active, false);
});

test('工具栏合并同一页各框架的实际进度，不同标签分别恢复，导航和关闭时清理', async () => {
  const { send, toolbar, updated, removed } = extension();
  const report = (id, frame, state) => send({ type: 'VERSO_PROGRESS', state }, frame, id);
  await report(17, 0, { mode: 'translating', total: 4, completed: 1, reducedMotion: true });
  await report(17, 8, { mode: 'translating', total: 3, completed: 2 });
  await report(42, 0, { mode: 'translating', total: 8, completed: 3 });
  const { active, total, completed, reducedMotion } = toolbar.get(17);
  assert.deepEqual([active, total, completed, reducedMotion], [true, 7, 3, true]);
  await report(17, 0, { mode: 'translated', total: 4, completed: 4 });
  assert.equal(toolbar.get(17).active, true);
  await report(17, 8, { mode: 'error', total: 3, completed: 2, failed: 1 });
  assert.equal(toolbar.get(17).active, false);
  assert.equal(toolbar.get(17).failed, 1);
  assert.equal(toolbar.get(42).active, true);
  await report(42, 0, { mode: 'original' });
  assert.equal(toolbar.get(42).active, false);
  await report(42, 0, { mode: 'translated', backgroundBusy: true });
  assert.equal(toolbar.get(42).active, true);
  await report(42, 0, { mode: 'translated', backgroundBusy: false });
  assert.equal(toolbar.get(42).active, false);
  await report(42, 0, { mode: 'translating' });
  await updated.fire(42, { status: 'complete' });
  assert.equal(toolbar.get(42).active, true);
  await updated.fire(42, { status: 'loading' });
  assert.equal(toolbar.has(42), false);
  assert.equal((await send({ type: 'VERSO_GET_STATE', tabId: 42 })).mode, 'idle');
  await removed.fire(17);
  assert.equal(toolbar.size, 0);
});

test('翻译失败入口只打开扩展自身的翻译服务设置，创建失败也有回执', async () => {
  const { send, calls, tabs, raw, runtime } = extension();
  const request = { type: 'VERSO_OPEN_SETTINGS' };
  assert.equal((await send({ ...request, url: 'https://example.org/' })).ok, false);
  assert.equal((await send(request)).ok, true);
  assert.deepEqual(calls, ['chrome-extension://verso/options/options.html#services']);
  assert.equal((await send({ ...request, diagnostics: 'https://example.org' })).ok, false);
  assert.equal((await send({ ...request, diagnostics: true })).ok, false);
  const fromPopup = await new Promise(resolve => raw({ ...request, diagnostics: true },
    { id: runtime.id, url: runtime.getURL('popup/popup.html') }, resolve));
  assert.equal(fromPopup.ok, true);
  assert.equal(calls.at(-1), 'chrome-extension://verso/options/options.html#diagnostics');
  tabs.create = async () => { throw new Error('unavailable'); };
  assert.equal((await send(request)).ok, false);
});

test('测速调用所选 AI 模型，失败返回原因', async () => {
  const { send, providers, settings } = extension();
  settings.aiModel = 'current';
  const config = { aiBase: 'https://example.org/v1', aiKey: 'sample', aiModel: 'custom' };
  const tests = [];
  providers.testAI = async (...args) => { tests.push(['ai', ...args]); return { ms: 253 }; };
  assert.equal((await send({ type: 'VERSO_TEST_AI', config })).ms, 253);
  assert.deepEqual(tests, [['ai', config]]);
  assert.equal(settings.aiModel, 'current');
  providers.testAI = async () => { throw new Error('网络超时'); };
  for (const type of ['VERSO_TEST_AI']) assert.equal((await send({ type, config })).error, '网络超时');
});

test('浏览器未提供 openPopup 时，失败提示仍可从工具栏读取', async () => {
  const { clicked, send, settings, toolbar } = extension();
  await send({ type: 'VERSO_PROGRESS', state: { mode: 'translating', total: 3 } });
  Object.defineProperty(settings, 'target', { get() { throw new Error('unavailable'); } });
  await clicked.fire({ menuItemId: toggle }, { id: 17 });
  assert.equal((await send({ type: 'VERSO_GET_STATE', tabId: 17 })).errorCode, 'unavailable');
  assert.equal(toolbar.get(17).active, false);
});

test('翻译失败复用已经打开的设置，不导航到其他扩展或普通网页', async () => {
  const { send, calls, tabs, runtime } = extension();
  runtime.getContexts = async () => [
    { documentUrl: 'chrome-extension://other/options/options.html', tabId: 20 },
    { documentUrl: runtime.getURL('options/options.html#general'), tabId: 24 }
  ];
  tabs.update = async (id, values) => { calls.push([id, values.active, values.url]); };
  assert.equal((await send({ type: 'VERSO_OPEN_SETTINGS' })).ok, true);
  assert.deepEqual(calls, [[24, true, 'chrome-extension://verso/options/options.html#services']]);
});

test('滚动撤销只影响指定的网页批次，预取优先级传递给后台服务', async () => {
  const {send, providers} = extension();
  const jobs = [];
  providers.translate = async (_, __, ___, options) => {
    jobs.push(options);
    await new Promise(resolve => options.signal.addEventListener('abort', resolve, {once:true}));
    return {translations:[]};
  };
  const page = {type:'VERSO_TRANSLATE_TEXTS', requestId:1, texts:['sample']};
  const pending = [send({...page, prefetch:true}), send({...page, requestId:2}), send({...page, kind:'subtitle'})];
  await settle();
  await send({type:'VERSO_CANCEL', kind:'page', requestId:1});
  assert.deepEqual(jobs.map(j => j.prefetch), [true,false,false]);
  assert.deepEqual(jobs.map(j => j.signal.aborted), [true,false,false]);
  await send({type:'VERSO_CANCEL', kind:'page'});
  await send({type:'VERSO_CANCEL', kind:'subtitle'});
  await Promise.all(pending);
});

test('撤销请求只影响来源标签页、框架和对应任务，关闭标签页统一终止', async () => {
  const {send, providers, removed} = extension();
  const signals = [];
  providers.translate = async (_, __, ___, {signal}) => {
    signals.push(signal);
    await new Promise(resolve => signal.addEventListener('abort', resolve, {once:true}));
    return {translations:[]};
  };
  const page = {type:'VERSO_TRANSLATE_TEXTS', texts:['a']};
  const subtitle = {...page, kind:'subtitle', requestId:1};
  const jobs = [send(page), send(subtitle), send({...subtitle,requestId:2}), send(page,1), send(page,0,18)];
  await settle();
  const cancelled = () => signals.map(s => s.aborted);
  await send({type:'VERSO_CANCEL', kind:'page'});
  assert.deepEqual(cancelled(), [true,false,false,false,false]);
  await send({type:'VERSO_CANCEL', kind:'subtitle', requestId:2});
  assert.deepEqual(cancelled(), [true,false,true,false,false]);
  await removed.fire(17);
  assert.deepEqual(cancelled(), [true,true,true,true,false]);
  await removed.fire(18);
  await Promise.all(jobs);
});

test('在已打开的 YouTube 页面按清单顺序加载专用字幕模块', async () => {
  const { send, calls, tabs } = extension();
  tabs.get = async () => ({url:'https://www.youtube.com/watch?v=test'});
  await send({ type: 'VERSO_SET_SUBTITLES', tabId: 17, enabled: true });
  const scripts = manifest.content_scripts[0].js;
  assert.deepEqual(calls[0], scripts);
  assert.equal(scripts.at(-2), 'content/youtube.js');
});

test('逐文档启动，慢框架独立确认，重复报到、导航、取消、切换和文档替换都不能重放指令', async () => {
  for (const action of ['ready', 'navigate', 'cancel', 'stop', 'target', 'replace', 'service']) {
    const { scripting, calls, send, receive, updated, changed } = extension();
    let resolve, token;
    scripting.executeScript = async ({ target, args, injectImmediately }) => {
      assert.ok(injectImmediately);
      if (target.allFrames) { token = args[0]; return []; }
      if (!target.documentIds) return [{ frameId: 0, documentId: 'main' }];
      assert.equal(target.documentIds[0], 'child');
      return new Promise(done => { resolve = done; });
    };
    await send({ type: 'VERSO_START', tabId: 17 });
    const commands = () => calls.filter(c => c.message?.type === 'VERSO_TRANSLATE');
    assert.deepEqual(commands().map(c => c.options.documentId), ['main']);
    const ready = { type: 'VERSO_FRAME_READY', operationId: token };
    const sender = { tab:{id:17}, frameId: 7, documentId: 'child' };
    receive(ready, sender);
    receive(ready, sender);
    if (action === 'navigate') await updated.fire(17, {status:'loading'});
    if (action === 'cancel') await send({ type: 'VERSO_SET_MODE', tabId:17, mode:'original' });
    if (action === 'stop') receive({ type:'VERSO_CANCEL', kind:'page', operationId:token },
      { tab:{id:17}, frameId:0, documentId:'main' });
    if (action === 'target') await send({ type: 'VERSO_CHANGE_TARGET', target:'ja' });
    if (action === 'service') await changed.fire({ aiKey: {} }, 'local');
    resolve([{ frameId:7, documentId: action === 'replace' ? 'different' : 'child' }]);
    await settle();
    receive(ready, { ...sender, documentId:'replacement' });
    await settle();
    assert.deepEqual(commands().filter(c => c.message.operationId === ready.operationId).map(c => c.options.documentId),
      action === 'ready' ? ['main','child'] : ['main'], action);
  }
});

test('主框架可响应时合并子框架失败，弹窗、工具栏和快捷键使用同一状态', async () => {
  const { send, toolbar, statuses, command, calls, runtime } = extension();
  const updates = [];
  runtime.sendMessage = async message => updates.push(message);
  const main = { mode: 'translated', target: 'ja', total: 2, completed: 2, failed: 0, captions: true, hasFrames: true };
  statuses.set(17, main);
  const query = () => send({ type: 'VERSO_GET_STATE', tabId: 17 });
  await send({ type: 'VERSO_PROGRESS', state: { ...main, completed: 1, mode: 'translating' } });
  const child = { mode: 'error', total: 3, completed: 2, failed: 1, error: '超时', message: '1 段未完成' };
  await send({ type: 'VERSO_PROGRESS', state: child }, 7);
  const counts = s => [s.mode, s.total, s.completed, s.failed, s.errorCode, s.captions];
  assert.deepEqual(counts(await query()), ['error', 5, 4, 1, 'timeout', true]);
  await send({ type: 'VERSO_PROGRESS', state: main });
  assert.deepEqual(counts(toolbar.get(17)), counts(await query()));
  assert.equal(updates.at(-1).tabId, 17);
  assert.deepEqual(counts(updates.at(-1).state), counts(await query()));
  await command.fire(toggle, { id: 17 });
  const start = calls.at(-1).message;
  assert.equal(start.type, 'VERSO_TRANSLATE');
  assert.equal(start.retryOnly, true);
  assert.equal(start.target, 'ja');
  await send({ type: 'VERSO_PROGRESS', state: { ...main, operationId: start.operationId } });
  await send({ type: 'VERSO_PROGRESS', state: { ...child, mode: 'idle', operationId: start.operationId } }, 7);
  assert.deepEqual(counts(updates.at(-1).state), counts(await query()));
  assert.equal((await query()).total, 2);
});

test('后台休眠后从现有隔离脚本恢复子框架，原文模式优先于旧错误', async () => {
  const { send, statuses, scripting } = extension();
  const main = { mode: 'translated', total: 2, completed: 2, hasFrames: true, target: 'fr' };
  statuses.set(17, main);
  scripting.executeScript = async ({ target }) => {
    assert.deepEqual([target.tabId, target.allFrames], [17, true]);
    return [{ frameId: 0, result: main }, { frameId: 2, result: { mode: 'error', total: 1, failed: 1, error: '401' } },
      { frameId: 3, result: null }];
  };
  const query = () => send({ type: 'VERSO_GET_STATE', tabId: 17 });
  const recovered = await query();
  assert.deepEqual([recovered.mode, recovered.total, recovered.errorCode], ['error', 3, 'auth401']);
  statuses.set(17, { ...main, mode: 'original' });
  assert.equal((await query()).mode, 'original');
  statuses.set(17, { ...main, mode: 'stale' });
  assert.equal((await query()).mode, 'stale');
});

test('后台恢复时只有嵌入页保留过期译文，仍可从主页面切换原文', async () => {
  const { send, statuses, scripting } = extension();
  const main = { mode: 'stale', operationId: 85, completed: 0, hasFrames: true, canRestore: false };
  statuses.set(17, main);
  scripting.executeScript = async () => [
    { frameId: 0, result: main },
    { frameId: 6, result: { ...main, canRestore: true, completed: 5 } }
  ];
  const page = await send({ type: 'VERSO_GET_STATE', tabId: 17 });
  assert.deepEqual([page.mode, page.canRestore], ['stale', true]);
  statuses.set(17, { ...main, mode: 'translated', completion: 'visible', deferred: 2 });
  const childOnly = await send({ type: 'VERSO_GET_STATE', tabId: 17 });
  assert.deepEqual([childOnly.mode, childOnly.canRestore, childOnly.deferred], ['stale', true, 0]);
});

test('磁盘缓存域名只取自正常标签页顶层 HTTPS 发送者，忽略消息伪造的域名', async () => {
  const { receive, providers } = extension();
  providers.translate = async (_, __, ___, options) => options;
  const url = 'https://docs.example.com/sample?private=1';
  const check = async (sender, kind = 'page') => new Promise(resolve => receive({
    type:'VERSO_TRANSLATE_TEXTS',texts:['Hello'],kind
  }, { tab: { id:17, incognito:false }, frameId:0, url, ...sender }, resolve));
  assert.equal((await check({})).cacheSite, 'docs.example.com');
  for (const sender of [{frameId:2}, {url:'http://docs.example.com'}, {url:'file:///sample.html'},
    {url:'https://docs.example.com:8443/'}, {tab:{id:17,incognito:true}}, {tab:{id:17}}]) {
    assert.equal((await check(sender)).cacheSite, '');
  }
  assert.equal((await check({}, 'subtitle')).cacheSite, '');
});

test('字幕错误仅向播放器传递受控错误、状态码和重试等待，网页保留退避信息', async () => {
  const { send, providers } = extension();
  providers.translate = async () => {
    throw Object.assign(new Error('请求过于频繁'), {status:429,retryAfterMs:30000,body:'private response'});
  };
  const query = {type:'VERSO_TRANSLATE_TEXTS', texts:['Good morning.']};
  const error = 'limited';
  assert.deepEqual({...await send({...query, kind:'subtitle'})},{error,status:429,retryAfterMs:30000});
  assert.deepEqual({...await send(query)},{errorCode:'limited',status:429,retryAfterMs:30000});
});

test('部分结果仅回到原文档，缺少文档标识时不广播，取消后不再回传', async () => {
  const { providers, calls, receive } = extension();
  const sender = { tab: { id: 8 }, documentId: 'frame-a', frameId: 3 };
  const message = { type: 'VERSO_TRANSLATE_TEXTS', requestId: 9, texts: ['Title', 'Body'] };
  let report, finish;
  providers.translate = (_, __, ___, options) => {
    report = options.onPartial;
    return new Promise(resolve => { finish = resolve; });
  };
  const run = (args, from) => new Promise(resolve => receive(args, from, resolve));
  const work = run(message, sender);
  await settle();
  report([[0, '标题']]);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{
    id: 8, message: { type: 'VERSO_PARTIAL', requestId: 9, items: [[0, '标题']] },
    options: { documentId: 'frame-a' }
  }]);
  receive({ type: 'VERSO_CANCEL', kind: 'page', requestId: 9 }, sender);
  report([[1, '迟到']]);
  finish({});
  await work;
  report([[0, '已结束']]);
  assert.equal(calls.length, 1);
  assert.equal((await run(message, { ...sender, documentId: undefined })).ok, false);
  for (const [args, from] of [
    [{ ...message, kind: 'subtitle' }, sender], [{ ...message, requestId: undefined }, sender]]) {
    const pending = run(args, from);
    await settle();
    assert.equal(report, null);
    finish({});
    await pending;
  }
});

test('预取提级按标签、文档和批次隔离，重复通知不会撤销或重发', async () => {
  const { providers, receive } = extension();
  const sender = { tab: { id: 7 }, documentId: 'doc', frameId: 0 };
  const job = { type: 'VERSO_TRANSLATE_TEXTS', requestId: 6, texts: ['Heading'], prefetch: true };
  const promote = { type: 'VERSO_PROMOTE', requestId: 6 };
  let starts = 0, raised = 0, state, finish;
  providers.translate = (_, __, ___, options) => {
    starts++;
    state = options;
    state.priority.promote = () => raised++;
    return new Promise(resolve => { finish = resolve; });
  };
  const work = new Promise(resolve => receive(job, sender, resolve));
  await settle();
  receive(promote, { ...sender, documentId: 'new' });
  receive(promote, { ...sender, tab: { id: 9 } });
  receive({ ...promote, requestId: 10 }, sender);
  receive({ type: 'VERSO_PROMOTE' }, sender);
  assert.equal(state.priority.visible, false);
  receive(promote, sender);
  receive(promote, sender);
  assert.equal(raised, 1);
  assert.equal(state.priority.visible, true);
  assert.equal(state.signal.aborted, false);
  assert.equal(starts, 1);
  finish({});
  await work;
});

test('新操作只合并对应文档的进度，错误和完成范围不依赖文案', async () => {
  const { calls, toolbar, send, receive } = extension();
  await send({ type: 'VERSO_START', tabId: 17 });
  const { operationId } = calls.find(c => c.message?.type === 'VERSO_TRANSLATE').message;
  const report = (frameId, documentId, state) => receive({
    type: 'VERSO_PROGRESS', state: { operationId, mode:'translated', total:1, completed:1, ...state }
  }, { tab:{id:17}, frameId, documentId });
  report(0, 'main', { completion:'full' });
  report(5, 'child', { completion:'visible', message:'local copy changed' });
  assert.equal(toolbar.get(17).completion, 'visible');
  report(0, 'older', { mode:'error', failed:1 });
  report(5, 'child', { operationId:operationId-1, mode:'error', failed:1 });
  assert.equal(toolbar.get(17).mode, 'translated');
  report(5, 'child', { mode:'error', failed:1, errorCode:'timeout', error:'sensitive response' });
  const status = toolbar.get(17);
  assert.equal(status.errorCode, 'timeout');
  assert.doesNotMatch(JSON.stringify([status, calls]), /sensitive response/);
});

test('来源、消息字段、文档、计数或批次非法时，拒绝且不调用提供方', async () => {
  const { raw, providers, calls } = extension();
  let dispatched = 0;
  providers.translate = () => dispatched++;
  const page = { id: 'verso', url: 'https://example.org/', tab: { id: 7 }, frameId: 0, documentId: 'here' };
  const translate = { type: 'VERSO_TRANSLATE_TEXTS', target: 'zh-CN', texts: ['hello'] };
  const reject = async (msg, sender = page) => {
    const response = await new Promise(resolve => raw(msg, sender, resolve));
    assert.equal(response.ok, false);
  };
  for (const fields of [{ id: 'elsewhere' }, { frameId: -1 }, { documentId: '' }, { documentLifecycle: 'prerender' }]) {
    await reject(translate, { ...page, ...fields });
  }
  for (const fields of [{ target: 'missing' }, { texts: [null] }, { texts: ['a'.repeat(32769)] }, { texts: [] },
    { requestId: -1 }, { revision: -1 }, { revision: '1' }, { revision: 1.5 },
    { kind: 'subtitle', prefetch: true }, { context: { labels: [1] } }, { tabId: 7 },
    { context: { neighbors: ['x'.repeat(161)] } }, { context: { neighbors: [null] } },
    { context: { neighbors: ['', ''] } }, { context: { neighbors: [] } },
    { kind: 'subtitle', context: { neighbors: ['Before: wrong channel'] } },
    { memory: {} }, { context: { memory: {} } }]) {
    await reject({ ...translate, ...fields });
  }
  for (const type of ['VERSO_START', 'VERSO_CLEAR_CACHE', 'VERSO_TEST_AI', 'VERSO_SAVE_SUBTITLE', 'VERSO_POPUP_SETTINGS']) {
    await reject({ type });
  }
  await reject({ type: 'VERSO_PROGRESS', state: { mode: 'error', total: -1 } });
  await reject({ type: 'VERSO_PROGRESS', state: null });
  assert.equal(dispatched + calls.length, 0);
});

test('打开弹窗和启动网页或字幕不用读取大词表和缓存清单，网页指令也无需读取密钥', async () => {
  const { settings, chrome, raw, send, calls, runtime } = extension();
  const reads = [];
  Object.assign(settings, { aiBase: 'https://example.org', aiModel: 'custom', aiKey: 'mock',
    target: 'fr', display: 'replace', scope: 'full', glossary: 'x'.repeat(131072), cacheSites: 'docs.example.org' });
  chrome.storage.local.get = async keys => {
    reads.push([...keys]);
    return Object.fromEntries(keys.filter(k => k in settings).map(k => [k, settings[k]]));
  };
  const popup = () => new Promise(resolve => raw({ type: 'VERSO_POPUP_SETTINGS' },
    { id: runtime.id, url: runtime.getURL('popup/popup.html') }, resolve));
  assert.deepEqual({ ...await popup() }, { configured: true, aiModel: 'custom', target: 'fr',
    display: 'replace', scope: 'full', uiLanguage: 'auto' });
  settings.aiBase = 'file:///invalid';
  assert.equal((await popup()).configured, false);
  const start = reads.length;
  await send({ type: 'VERSO_START', tabId: 17, target: 'fr' });
  await send({ type: 'VERSO_SET_SUBTITLES', tabId: 17, enabled: true });
  assert.ok(reads.length > start);
  assert.ok(reads.every(keys => !keys.includes('glossary') && !keys.includes('cacheSites')));
  assert.ok(reads.slice(start).every(keys => !keys.includes('aiKey') && !keys.includes('aiBase')));
  const page = calls.find(c => c.message?.type === 'VERSO_TRANSLATE').message;
  assert.deepEqual([page.target, page.display, page.scope, page.engine], ['fr', 'replace', 'full', 'ai']);
  const video = calls.find(c => c.message?.type === 'VERSO_SUBTITLES').message;
  assert.deepEqual([video.target, video.subtitleEngine], ['fr', 'ai']);
});

test('页面与弹窗只取所需偏好，连接变更广播不含凭据、地址或术语', async () => {
  const { raw, send, changed, calls, settings, runtime } = extension();
  Object.assign(settings, { aiKey: 'private-value', aiBase: 'https://private.invalid', glossary: 'private-term' });
  const page = await send({ type: 'VERSO_GET_PREFERENCES' });
  const popup = await new Promise(resolve => raw({ type: 'VERSO_POPUP_SETTINGS' },
    { id: runtime.id, url: runtime.getURL('popup/popup.html') }, resolve));
  assert.equal(popup.configured, true);
  assert.equal(page.target, 'zh-CN');
  await changed.fire({ aiKey: { newValue: settings.aiKey }, glossary: { newValue: settings.glossary } }, 'local');
  assert.ok(calls.some(item => item.message?.changes?.connectionChanged));
  assert.doesNotMatch(JSON.stringify({ page, popup, calls }), /private/);
});

test('偏好通知未到时拦截旧页和旧字幕，手动新任务可以立即开始', async () => {
  for (const key of ['aiKey', 'aiModel', 'aiBase']) {
    const { calls, send, changed, tabs, providers } = extension();
    const gate = Promise.withResolvers();
    tabs.query = () => gate.promise;
    const sent = [];
    providers.translate = async texts => { sent.push(...texts); return { translations: ['译文'] }; };
    const start = async () => {
      await send({ type: 'VERSO_START', tabId: 17, target: 'ja' });
      return calls.findLast(c => c.message?.type === 'VERSO_TRANSLATE').message;
    };
    const old = await start();
    const batch = { type: 'VERSO_TRANSLATE_TEXTS', operationId: old.operationId, target: 'ja',
      texts: ['old'], revision: old.revisions.connection };
    await changed.fire({ [key]: { newValue: 'private-connection' } }, 'local');
    for (const message of [batch, { ...batch, kind: 'subtitle' }, { ...batch, revision: undefined }]) {
      const result = await send(message, 7);
      assert.equal(result.stale, true);
      assert.doesNotMatch(JSON.stringify(result), /private|old/);
    }
    const next = await start();
    assert.ok(next.revisions.connection > old.revisions.connection);
    assert.equal((await send(batch)).stale, true);
    assert.deepEqual(sent, []);
    const fresh = { ...batch, texts: ['new'], operationId: next.operationId, revision: next.revisions.connection };
    await send(fresh);
    await send({ ...fresh, kind: 'subtitle', texts: ['new cue'] });
    assert.deepEqual(sent, ['new', 'new cue']);
    gate.resolve([{ id: 17 }]);
    await settle();
    assert.equal(calls.at(-1).message.changes.revisions.connection, next.revisions.connection);
  }
});

test('后台回收和网页后退后沿用设置版次，普通续读无需重新授权', async () => {
  let saved = { versoRevisions: { connection: 0, glossary: 0, preset: 0 } }, reads = 0;
  const session = {
    get: async () => { reads++; return structuredClone(saved); },
    set: async values => { saved = structuredClone(values); }
  };
  const initial = extension('en', Date, session);
  await initial.send({ type: 'VERSO_START', tabId: 17 });
  await initial.updated.fire(17, { status: 'loading' });
  await initial.changed.fire({ aiBase: { newValue: 'https://private.invalid' } }, 'local');
  await initial.changed.fire({ glossary: { newValue: 'sensitive' } }, 'local');
  assert.deepEqual(saved, { versoRevisions: { connection: 1, glossary: 2, preset: 0 } });
  const { send, providers, calls } = extension('en', Date, session);
  const batch = { type: 'VERSO_TRANSLATE_TEXTS', texts: ['back'] };
  let sent = 0;
  providers.translate = async () => { sent++; return { translations: ['返回'] }; };
  for (const revision of [0, 1]) assert.equal((await send({ ...batch, revision })).stale, true);
  assert.equal(sent, 0);
  for (const mode of ['original', 'translated']) {
    await send({ type: 'VERSO_SET_MODE', tabId: 17, mode });
    assert.equal(calls.at(-1).message.revisions.glossary, 2);
  }
  for (let index = 0; index < 3; index++) await send({ ...batch, revision: 2 });
  assert.equal(sent, 3);
  assert.equal(reads, 2, 'each worker reads the counters only once');
});

test('会话配额写满后删除过期版次，回收再恢复仍拒绝旧服务队列', async () => {
  const saved = { versoRevisions: { connection: 2, glossary: 0, preset: 0 } };
  const session = {
    get: async () => structuredClone(saved),
    set: async () => { throw Error('quota'); },
    remove: async key => { delete saved[key]; }
  };
  const first = extension('en', Date, session);
  await first.send({ type: 'VERSO_START', tabId: 17 });
  await first.updated.fire(17, { status: 'loading' });
  await first.changed.fire({ aiModel: { newValue: 'replacement' } }, 'local');
  assert.deepEqual(saved, {});
  const { send, calls, providers } = extension('en', Date, session);
  const sent = [];
  providers.translate = async texts => { sent.push(...texts); return { translations: ['ok'] }; };
  const batch = { type: 'VERSO_TRANSLATE_TEXTS', texts: ['old'] };
  for (const revision of [0, 2, 3]) assert.equal((await send({ ...batch, revision })).stale, true);
  await send({ type: 'VERSO_START', tabId: 17 });
  const revision = calls.at(-1).message.revisions.connection;
  await send({ ...batch, revision, texts: ['new'] });
  assert.deepEqual(sent, ['new']);
});

test('无法读取版次时先暂停旧请求，显式翻译和新视频仍能使用当前连接', async () => {
  const session = { get: async () => { throw Error('unavailable'); }, set: async () => {} };
  const { send, providers, calls } = extension('en', Date, session);
  const sent = [];
  providers.translate = async texts => { sent.push(...texts); return { translations: ['译文'] }; };
  const query = { type: 'VERSO_TRANSLATE_TEXTS', texts: ['old'] };
  assert.equal((await send(query)).stale, true);
  const prefs = await send({ type: 'VERSO_GET_PREFERENCES' });
  await send({ type: 'VERSO_START', tabId: 17 });
  const { revisions } = calls.at(-1).message;
  assert.equal(prefs.revisions.connection, revisions.connection);
  await send({ ...query, revision: revisions.connection, texts: ['fresh'] });
  await send({ type: 'VERSO_SET_SUBTITLES', tabId: 17, enabled: true });
  const revision = calls.at(-1).message.revisions.connection;
  await send({ ...query, revision, kind: 'subtitle', texts: ['cue'] });
  assert.deepEqual(sent, ['fresh', 'cue']);
});

test('撤销旧词表的候发网页请求，推荐译法只使简中页面失效', async () => {
  const { send, changed, providers } = extension();
  const jobs = [];
  providers.translate = async (_, target, __, { signal }) => {
    jobs.push({ signal, target });
    await new Promise(done => signal.addEventListener('abort', done, { once: true }));
    return { translations: [] };
  };
  const batch = { type: 'VERSO_TRANSLATE_TEXTS', texts: ['example'] };
  const runs = ['zh-CN', 'zh-TW', 'ja'].map(target => send({ ...batch, target }));
  await settle();
  await changed.fire({ target: { newValue: 'de' }, display: { newValue: 'replace' } }, 'local');
  assert.deepEqual(jobs.map(j => j.signal.aborted), [false, false, false]);
  await changed.fire({ useRecommendedGlossary: { oldValue: true, newValue: false } }, 'local');
  assert.deepEqual(jobs.map(j => j.signal.aborted), [true, false, false]);
  assert.equal((await send(batch)).stale, true);
  await changed.fire({ glossary: { newValue: '' } }, 'local');
  await Promise.all(runs);
  assert.deepEqual(jobs.map(j => j.signal.aborted), [true, true, true]);
  assert.equal((await send({ ...batch, target: 'ja' })).stale, true);
});

test('取消后迟到的开启通知不能重新激活另一窗口，阅读设置仍可同步', async () => {
  const { changed, tabs, calls } = extension();
  const site = 'https://video.example';
  tabs.query = async () => [{ id: 2, url: site + '/two' }];
  await changed.fire({ captionSites: { newValue: { [site]: { enabled: true, embeds: [] } } },
    scope: { newValue: 'lazy' } }, 'local');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].message.changes.captionSites, undefined);
  assert.equal(calls[0].message.changes.scope.newValue, 'lazy');
});

test('窗口枚举未结束时合并连续设置，关停字幕不被旧消息重开，其他站点仍单独同步', async () => {
  const { changed, calls, tabs, settings } = extension();
  const a = 'https://video.example', b = 'https://news.example:8443';
  const windows = [{ id: 1, url: a + '/1' }, { id: 2, url: a + '/2' }, { id: 3, url: b + '/a' },
    { id: 4, incognito: true, url: a + '/private' }, { id: 5, url: 'https://other.example' }];
  const off = { enabled: false, embeds: [] }, on = { enabled: true, embeds: [] };
  settings.captionSites = { [a]: off, [b]: on };
  const later = [];
  tabs.query = () => new Promise(resolve => later.push(() => resolve(windows)));
  const notify = (oldValue, newValue, extra = {}) => changed.fire({ captionSites: { oldValue, newValue }, ...extra }, 'local');
  await notify({ [a]: off }, { [a]: on }, { scope: { newValue: 'full' } });
  await notify({ [a]: on }, { [a]: on, [b]: on });
  await notify({ [a]: on, [b]: on }, { [a]: off, [b]: on }, { scope: { newValue: 'lazy' } });
  for (const release of later.reverse()) { release(); await settle(); }
  const sent = calls.filter(x => x.message?.type === 'VERSO_PREFERENCES_CHANGED');
  for (const [id, site] of [[1, a], [2, a], [3, b]]) {
    const notices = sent.filter(c => c.id === id).map(c => c.message.changes.captionSites).filter(Boolean);
    assert.deepEqual(notices.map(c => c.newValue[site]?.enabled), [site === b]);
    assert.deepEqual(Object.keys(notices[0].newValue), [site]);
    assert.deepEqual(Object.keys(notices[0].oldValue), [site]);
  }
  assert.ok(sent.filter(c => c.id > 3).every(c => !c.message.changes.captionSites));
  assert.ok(sent.every(c => c.message.changes.scope?.newValue === 'lazy'));
  assert.equal(later.length, 1);
  assert.equal(sent.length, windows.length);
  calls.length = 0;
  tabs.query = async () => windows;
  await notify({ [a]: off, [b]: on }, { [a]: off });
  assert.deepEqual(calls.map(c => c.id), [3]);
  assert.equal(calls[0].message.changes.captionSites.newValue[b], undefined);
});

test('关闭未保存时临时停用，后续保存按最后意愿生效', async () => {
  const { raw, settings, chrome, send } = extension();
  const save = enabled => new Promise(resolve => raw({ type: 'VERSO_SAVE_SUBTITLE', enabled },
    { id: 'verso', frameId: 0, tab: { id: 3 }, url: 'https://www.youtube.com/watch', documentId: 'doc' }, resolve));
  settings.subtitleOn = true;
  const set = chrome.storage.local.set;
  chrome.storage.local.set = async () => { throw new Error('unavailable'); };
  const failure = await save(false);
  assert.equal(failure.persisted, false);
  assert.equal(failure.active, false);
  assert.equal(settings.subtitleOn, true);
  assert.equal((await send({ type: 'VERSO_GET_PREFERENCES' })).subtitleOn, false);
  chrome.storage.local.set = set;
  const [old, last] = await Promise.all([save(true), save(false)]);
  assert.equal(old.ok, false);
  assert.equal(last.persisted, true);
  assert.equal(settings.subtitleOn, false);
  assert.equal((await save(true)).active, true);
});

test('导航停止旧文档的请求，拒绝原因不会回显到页面', async () => {
  const { send, providers, updated } = extension();
  const query = { type: 'VERSO_TRANSLATE_TEXTS', texts: ['hello'] };
  providers.translate = (...args) => new Promise((_, reject) =>
    args[3].signal.addEventListener('abort', () => reject({ message: 'private payload' })));
  const pending = send(query);
  await settle();
  await updated.fire(17, { status: 'loading' });
  assert.doesNotMatch(JSON.stringify(await pending), /private/);
  providers.translate = async () => { throw null; };
  assert.ok((await send(query)).errorCode);
});

test('预取先于前台请求限流，导航后重新计算文档预算', async () => {
  const { send, providers, updated } = extension();
  let count = 0;
  providers.translate = async () => { count++; return { translations: ['完成'] }; };
  const query = { type: 'VERSO_TRANSLATE_TEXTS', texts: ['More'], prefetch: true };
  for (let i = 0; i < 180; i++) await send(query);
  assert.equal((await send(query)).status, 429);
  assert.ok((await send({ ...query, prefetch: false })).translations);
  await updated.fire(17, { status: 'loading' });
  assert.ok((await send(query)).translations);
  assert.equal(count, 182);
});

test('文档限额返回实际剩余时间，拒绝的后台预取不挤占前台余量', async () => {
  let now = 1000;
  const { send, providers } = extension('zh-CN', { now: () => now });
  let count = 0;
  providers.translate = async () => { count++; return { translations: ['完成'] }; };
  const query = { type: 'VERSO_TRANSLATE_TEXTS', texts: ['Hello'], prefetch: true };
  for (let i = 0; i < 180; i++) await send(query);
  now += 57000;
  for (let i = 0; i < 125; i++) assert.equal((await send(query)).retryAfterMs, 3000);
  for (let i = 0; i < 120; i++) assert.ok((await send({ ...query, prefetch: false })).translations);
  assert.equal((await send({ ...query, prefetch: false })).retryAfterMs, 3000);
  assert.equal(count, 300);
  now += 3000;
  assert.ok((await send(query)).translations);
});

test('并发已满与分钟限额分开处理，单个请求结束即可释放位置', async () => {
  const { send, providers } = extension();
  let release;
  const held = new Promise(resolve => { release = resolve; });
  providers.translate = () => held;
  const query = { type: 'VERSO_TRANSLATE_TEXTS', texts: ['Hello'], prefetch: true };
  const pending = Array.from({ length: 8 }, () => send(query));
  await settle();
  try {
    const result = await send(query);
    assert.deepEqual([result.status, result.retryAfterMs], [429, 1000]);
  } finally {
    release({ translations: ['完成'] });
    await Promise.all(pending);
  }
  assert.ok((await send(query)).translations);
});

test('随滚动翻译按同一轮合并可访问文档的屏外段数，离开或过时的框架不计', async () => {
  const { send, statuses } = extension();
  const state = { mode: 'translated', scope: 'lazy', completion: 'visible', total: 8, completed: 3,
    deferred: 5, operationId: 7, hasFrames: true };
  statuses.set(17, state);
  const query = () => send({ type: 'VERSO_GET_STATE', tabId: 17 });
  const progress = (id, fields) => send({ type: 'VERSO_PROGRESS', state: { ...state, ...fields } }, id);
  await progress(0, {});
  await progress(2, { deferred: 2 });
  await progress(3, { operationId: 12 });
  assert.equal((await query()).deferred, 7);
  assert.equal((await progress(2, { deferred: -1 })).ok, false);
  assert.equal((await progress(2, { deferred: '7' })).ok, false);
  await progress(2, { mode: 'idle' });
  assert.equal((await query()).deferred, 5);
});

test('多个嵌入页统一报告最长限流等待，服务配置问题优先于一般失败', async () => {
  const { send, statuses, calls, command } = extension();
  const main = { mode: 'error', target: 'ja', total: 2, failed: 1, completed: 1, errorCode: 'timeout', hasFrames: true };
  statuses.set(17, main);
  const query = () => send({ type: 'VERSO_GET_STATE', tabId: 17 });
  await send({ type: 'VERSO_PROGRESS', state: main });
  const until = Date.now() + 23000;
  const report = (frame, errorCode, retryAt = 0) => send({ type: 'VERSO_PROGRESS',
    state: { mode: 'error', total: 1, failed: 1, errorCode, retryAt } }, frame);
  await report(2, 'limited', until);
  await report(3, 'limited', until - 15000);
  const state = await query();
  const last = () => calls.findLast(item => item.message?.type === 'VERSO_CHILD_STATUS').message;
  assert.deepEqual([state.errorCode, state.retryAt, state.failed], ['limited', until, 3]);
  assert.deepEqual([last().errorCode, last().retryAt, last().failed], ['limited', until, 2]);
  await report(4, 'auth401');
  assert.equal((await query()).errorCode, 'auth401');
  assert.deepEqual([last().errorCode, last().retryAt, last().failed], ['auth401', 0, 3]);
  await send({ type: 'VERSO_PROGRESS', state: { mode: 'idle' } }, 4);
  await command.fire(toggle, { id: 17 });
  assert.equal(calls.findLast(item => item.message?.type === 'VERSO_SET_MODE')?.message.mode, 'original');
  assert.ok(!calls.some(item => item.message?.type === 'VERSO_TRANSLATE'));
});

test('播放器就绪只接受布尔手动标记，自动探测不会激活未记住的站点', async () => {
  const { chrome, calls, injected } = extension();
  let receive;
  chrome.runtime.onMessage = { addListener(fn) { receive = fn; } };
  chrome.permissions = { onRemoved: event(), contains: async () => true };
  const context = { chrome, URL, pageFiles: [], badge() {}, setTimeout, clearTimeout,
    revisions: { connection: 1, glossary: 0, preset: 0 }, revisionsReady: Promise.resolve(),
    integer: n => Number.isSafeInteger(n) && n >= 0, only: (m, keys) => Object.keys(m).every(k => keys.includes(k)),
    Verso: { defaults: { target: 'zh-CN' } } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../extension/background/captions.js'), 'utf8'), context);
  const send = manual => new Promise(resolve => receive({ type: 'VERSO_PLAYER_READY', manual },
    { id: 'verso', tab: { id: 17 }, url: 'https://x.com/', frameId: 0, documentId: 'main' }, resolve));
  assert.equal((await send('true')).ok, false);
  assert.equal((await send(false)).ok, false);
  assert.equal(injected.length, 0);
  assert.equal((await send(true)).ok, true);
  assert.deepEqual(injected, [17]);
  assert.equal(calls.at(-1).message.enabled, false);
  assert.equal(calls.at(-1).options.documentId, 'main');
});

test('当前操作的段数、原文字符与排队数按嵌入页汇总，不转发正文或接受非法计数', async () => {
  const { send, statuses, runtime } = extension();
  const news = [];
  runtime.sendMessage = async m => news.push(m);
  const main = { mode: 'translating', total: 40, completed: 23, queued: 12, failed: 0, sourceChars: 9100,
    hasFrames: true, operationId: 75, scope: 'full' };
  statuses.set(17, main);
  const report = (state, frameId = 0) => send({ type: 'VERSO_PROGRESS', state }, frameId);
  const read = () => send({ type: 'VERSO_GET_STATE', tabId: 17 });
  await report(main);
  await report({ ...main, operationId: 74, sourceChars: 99999 }, 7);
  const child = { ...main, total: 5, completed: 2, queued: 1, failed: 1, sourceChars: 100 };
  await report(child, 6);
  const counts = s => [s.total, s.sourceChars, s.completed, s.queued, s.failed, s.includedFrames];
  assert.deepEqual(counts(await read()), [45, 9200, 25, 13, 1, 1]);
  assert.deepEqual(counts(news.at(-1).state), counts(await read()));
  for (const invalid of [{ sourceChars: 'private' }, { sourceChars: 1.2 }, { sourceChars: -1 }, { sourceChars: Infinity },
    { queued: -1 }, { queued: 0.1 }, { includedFrames: 80 }, { source: 'private' }]) {
    assert.equal((await report({ ...child, ...invalid }, 6)).ok, false);
  }
  assert.doesNotMatch(JSON.stringify(news), /private/);
  const legacy = { mode: 'translated', total: 2, completed: 2, operationId: 75 };
  await report(legacy, 9);
  assert.equal((await read()).sourceChars, undefined, '旧框架缺少字符数时不把局部统计当成整页');
  await report({ mode: 'idle', operationId: 75 }, 9);
  await report({ mode: 'idle', operationId: 75 }, 6);
  assert.equal((await read()).sourceChars, 9100);
});

test('诊断等会话恢复后再返回，只登记已确认文档的失联，普通未注入页面和受限页面不计入', async () => {
  const { transport, send, raw, tabs, runtime } = extension();
  const issues = [];
  transport.diagnose = key => issues.push(key);
  const read = () => send({ type: 'VERSO_GET_STATE', tabId: 17 });
  await read();
  tabs.get = async () => ({ url: 'chrome://settings/' });
  await send({ type: 'VERSO_START', tabId: 17 });
  assert.deepEqual(issues, []);
  tabs.get = async () => ({ url: 'https://example.org/' });
  tabs.sendMessage = async () => { throw Error('Receiving end does not exist.'); };
  await send({ type: 'VERSO_START', tabId: 17 });
  assert.deepEqual(issues, ['page']);
  await send({ type: 'VERSO_PROGRESS', state: { mode: 'translated', operationId: 61, total: 1, completed: 1 } });
  assert.equal((await read()).incomplete, true);
  assert.equal((await read()).incomplete, true);
  assert.deepEqual(issues, ['page', 'page']);
  const wait = Promise.withResolvers();
  transport.health = () => wait.promise;
  const result = new Promise(resolve => raw({ type: 'VERSO_DIAGNOSTICS' },
    { id: runtime.id, url: runtime.getURL('options/options.html') }, resolve));
  await settle();
  wait.resolve({ page: 2, service: { failures: 1 } });
  assert.deepEqual({ ...await result }, { protected: true, page: 2, service: { failures: 1 } });
});

test('跨域计数只扣除同轮已确认的直接子框架，未知旧快照、同源和嵌套框架均不推断为覆盖', async () => {
  const { send, calls, statuses } = extension();
  const main = { mode: 'translated', operationId: 95, hasFrames: true, blockedFrames: 2,
    total: 1, sourceChars: 12, completed: 1, queued: 0 };
  const child = { mode: 'translated', operationId: 95, total: 1, sourceChars: 14, completed: 1, queued: 0 };
  statuses.set(17, main);
  const read = () => send({ type: 'VERSO_GET_STATE', tabId: 17 });
  const progress = (id, state) => send({ type: 'VERSO_PROGRESS', state }, id);
  const latest = () => calls.findLast(call => call.message?.type === 'VERSO_CHILD_STATUS').message;
  await progress(0, main);
  await progress(1, child);
  await progress(2, { ...child, directCrossOrigin: false });
  await progress(3, { ...child, operationId: 94, directCrossOrigin: true });
  assert.equal((await read()).blockedFrames, 2);
  assert.equal(latest().coveredFrames, 0);
  assert.equal((await progress(4, { ...child, directCrossOrigin: 'untrusted' })).ok, false);
  await progress(4, { ...child, directCrossOrigin: true });
  assert.equal((await read()).blockedFrames, 1);
  assert.equal(latest().coveredFrames, 1);
  await progress(5, { ...child, directCrossOrigin: true });
  assert.equal((await read()).blockedFrames, 0);
  await progress(4, { ...child, mode: 'idle', directCrossOrigin: true });
  assert.equal((await read()).blockedFrames, 1);
  assert.equal(latest().coveredFrames, 1);
  await progress(5, { ...child, mode: 'idle', directCrossOrigin: true });
  const restored = await read();
  assert.equal(restored.blockedFrames, 2);
  assert.equal(restored.includedFrames, 2);
  assert.equal(restored.sourceChars, 40);
});

test('后台恢复后嵌套跨域页仅抵扣自身父级，未授权、旧代次、同源、导航和兄弟分支不误报全部翻译', async () => {
  const { send, statuses, scripting, calls } = extension();
  const done = { mode: 'translated', completion: 'full', operationId: 96, total: 1, completed: 1, queued: 0, sourceChars: 10 };
  const main = { ...done, hasFrames: true, blockedFrames: 2 };
  const child = { ...done, framePath: [0], directCrossOrigin: true, blockedFrames: 1 };
  const grandchild = { ...done, framePath: [0, 0], directCrossOrigin: true };
  statuses.set(17, main);
  scripting.executeScript = async () => [
    { frameId: 0, result: main }, { frameId: 1, result: child },
    { frameId: 2, result: { ...grandchild, framePath: [1, 0] } }
  ];
  const progress = (id, state) => send({ type: 'VERSO_PROGRESS', state }, id);
  const latest = () => calls.findLast(call => call.message?.type === 'VERSO_CHILD_STATUS').message;
  const read = async () => {
    const s = await send({ type: 'VERSO_GET_STATE', tabId: 17 });
    return [s.blockedFrames, s.completion];
  };
  assert.deepEqual(await read(), [2, 'partial']);
  for (const framePath of ['private', [], [0.5], [-1], [1024], ['private'], Array(33).fill(0)]) {
    assert.equal((await progress(3, { ...grandchild, framePath })).ok, false);
  }
  await progress(3, { ...grandchild, operationId: 95 });
  await progress(4, { ...grandchild, directCrossOrigin: false });
  assert.deepEqual(await read(), [2, 'partial']);
  assert.deepEqual([latest().coveredFrames, latest().nestedBlocked], [1, 1]);
  await progress(5, { ...grandchild, blockedFrames: 1 });
  assert.deepEqual(await read(), [2, 'partial']);
  await progress(6, { ...grandchild, framePath: [0, 0, 0] });
  assert.deepEqual(await read(), [1, 'partial']);
  assert.deepEqual([latest().coveredFrames, latest().nestedBlocked], [1, 0]);
  await progress(7, { ...child, framePath: [1] });
  assert.deepEqual(await read(), [0, 'full']);
  await progress(6, { ...done, mode: 'idle' });
  assert.deepEqual(await read(), [1, 'partial']);
  assert.equal(latest().nestedBlocked, 1);
});

test('3.0 正文术语记忆限于经过确认的文档，切换原文与改词时保留，导航和连接变化时重建', async () => {
  const { receive, send, calls, changed, providers, updated } = extension();
  const actual = [];
  providers.translate = async (_, __, ___, { memory }) => {
    actual.push(memory);
    return { translations: ['译'] };
  };
  const command = async (type, extra) => {
    assert.ok((await send({ type, tabId: 17, ...extra })).ok);
    return calls.findLast(c => c.message?.type === (type === 'VERSO_START' ? 'VERSO_TRANSLATE' : type)).message;
  };
  const start = () => command('VERSO_START', { target: 'zh-CN' });
  const translate = async ({ operationId, revisions }, sender = {}) => {
    const message = { type: 'VERSO_TRANSLATE_TEXTS', operationId, texts: ['Hello'],
      context: { neighbors: ['Before: A line.'] }, revision: Math.max(revisions.connection, revisions.glossary) };
    const result = await new Promise(reply => receive(message, {
      frameId: 0, tab: { id: 17, incognito: false }, ...sender
    }, reply));
    assert.deepEqual([...result.translations], ['译']);
    return actual.at(-1);
  };
  const first = await start();
  const a = await translate(first);
  assert.ok(a);
  assert.equal(await translate(first, { tab: { id: 17, incognito: true } }), undefined);
  assert.equal(await translate(first, { tab: { id: 17 } }), undefined);
  assert.equal(await translate(first, { frameId: 3 }), undefined);
  await command('VERSO_SET_MODE', { mode: 'original' });
  const resume = await command('VERSO_SET_MODE', { mode: 'translated' });
  assert.equal(await translate(resume), a);
  await changed.fire({ glossary: { newValue: 'Different = 其他' } }, 'local');
  assert.equal(await translate(await start()), a);
  await changed.fire({ aiKey: { newValue: 'fixture' } }, 'local');
  const b = await translate(await start());
  assert.ok(b && b !== a);
  await updated.fire(17, { status: 'loading' });
  const c = await translate(await start());
  assert.ok(c && c !== b);
});
