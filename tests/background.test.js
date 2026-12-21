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

function extension(browserLanguage = 'zh-CN') {
  const calls = [], settings = { subtitleEngine: 'ai', target: 'zh-CN' };
  const installed = event(), clicked = event(), command = event();
  const startup = event(), changed = event(), updated = event(), removed = event();
  const menus = [], menuUpdates = [], injected = [], statuses = new Map();
  const toolbar = new Map(), providers = {};
  let receive;
  const chrome = {
    i18n: { getUILanguage: () => browserLanguage },
    storage: {
      local: { get: async () => settings, set: async values => Object.assign(settings, values) },
      onChanged: changed
    },
    tabs: {
      get: async () => ({ url: 'https://x.com/' }), onUpdated: updated, onRemoved: removed,
      async create({ url }) { calls.push(url); },
      query: async () => [{ id: 99 }], // 模拟焦点已转到别的标签页。
      async sendMessage(id, message, options) {
        calls.push({ id, message, options });
        if (message.type === 'VERSO_STATUS') return statuses.get(id);
      }
    },
    contextMenus: {
      onClicked: clicked,
      create(item) { menus.push(item); return item.id; },
      update(id, { title }, done) { menuUpdates.push([id, title]); done?.(); }
    },
    commands: { onCommand: command },
    scripting: { async executeScript({ target, files }) { injected.push(target.tabId); calls.push([...files]); } },
    runtime: {
      getContexts: async () => [], sendMessage: async () => {},
      getManifest: () => manifest, getURL: path => 'chrome-extension://verso/' + path,
      onStartup: startup, onInstalled: installed, openOptionsPage() {},
      onMessage: { addListener(fn) { receive = fn; } }
    }
  };
  const context = {
    chrome, URL, setTimeout, clearTimeout, AbortController, importScripts() {}, VersoProviders: providers,
    VersoToolbar: {
      busy(id, active, state) { toolbar.set(id, { active, ...state }); },
      forget(id) { toolbar.delete(id); }
    }
  };
  vm.createContext(context);
  for (const file of ['shared/languages.js', 'background/background.js']) vm.runInContext(fs.readFileSync(require.resolve('../extension/' + file), 'utf8'), context);
  const send = (request, frameId = 0, id = 17) => new Promise(resolve => {
    if (!receive(request, { tab: { id }, frameId }, resolve)) resolve();
  });
  return { receive, send, calls, settings, installed, clicked, command, menus, statuses, injected,
    startup, changed, updated, removed, menuUpdates, toolbar, providers, scripting: chrome.scripting, runtime: chrome.runtime, tabs: chrome.tabs };
}

test('普通网页不注入 YouTube 专用模块，单开字幕不触发网页翻译', async () => {
  const { send, calls } = extension();
  assert.equal((await send({ type: 'VERSO_SET_SUBTITLES', tabId: 17, enabled: true })).ok, true);
  assert.deepEqual(calls[0], ['shared/languages.js', 'shared/ui-icons.js', 'shared/appearance.js', 'content/segments.js', 'content/video-tracks.js', 'content/content.js']);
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
  assert.equal(calls[0].id, 17);
  assert.equal(settings.target, 'ja');
  assert.equal(calls[0].message.type, 'VERSO_TRANSLATE');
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
  const starts = calls.filter(call => call.message?.type === 'VERSO_TRANSLATE');
  assert.equal(starts.length, 2);
  for (const { id, message } of starts) {
    assert.equal(id, tab.id);
    assert.equal(message.engine, 'ai');
    assert.equal(message.target, 'fr');
    assert.equal('aiKey' in message || 'glossary' in message, false);
  }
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
    await trigger(); // 首次使用还没有内容脚本回复。
    statuses.set(tab.id, { mode: 'translated' });
    await trigger();
    statuses.set(tab.id, { mode: 'original' });
    await trigger();
    assert.deepEqual(injected, [42], entry);
    const messages = calls.filter(call => call.message);
    assert.ok(messages.every(({ message, options }) => message.type === 'VERSO_STATUS' || options?.frameId == null),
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
  const { send, calls, tabs } = extension();
  const request = { type: 'VERSO_OPEN_SETTINGS', url: 'https://example.org/' };
  assert.equal((await send(request)).ok, true);
  assert.deepEqual(calls, ['chrome-extension://verso/options/options.html#services']);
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
  assert.equal((await send({ type: 'VERSO_GET_STATE', tabId: 17 })).message, 'unavailable');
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

test('嵌入页面一直未就绪时从主页面启动，迟到的注入不重复翻译', { timeout: 2500 }, async () => {
  const { scripting, calls, send } = extension();
  let finish;
  const targets = [];
  scripting.executeScript = async ({ target, injectImmediately }) => {
    targets.push([target.tabId, !!target.allFrames, injectImmediately]);
    if (target.allFrames) await new Promise(resolve => { finish = resolve; });
  };
  assert.equal((await send({ type: 'VERSO_START', tabId: 17 })).ok, true);
  assert.deepEqual(targets, [[17, true, true], [17, false, true]]);
  finish();
  await settle();
  assert.equal(calls.filter(call => call.message?.type === 'VERSO_TRANSLATE').length, 1);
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
  const counts = s => [s.mode, s.total, s.completed, s.failed, s.error, s.captions];
  assert.deepEqual(counts(await query()), ['error', 5, 4, 1, '超时', true]);
  await send({ type: 'VERSO_PROGRESS', state: main });
  assert.deepEqual(counts(toolbar.get(17)), counts(await query()));
  assert.equal(updates.at(-1).tabId, 17);
  assert.deepEqual(counts(updates.at(-1).state), counts(await query()));
  await command.fire(toggle, { id: 17 });
  const start = calls.at(-1).message;
  assert.equal(start.type, 'VERSO_TRANSLATE');
  assert.equal(start.retryOnly, true);
  assert.equal(start.target, 'ja');
  await send({ type: 'VERSO_PROGRESS', state: { ...child, mode: 'idle' } }, 7);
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
  assert.deepEqual([recovered.mode, recovered.total, recovered.error], ['error', 3, '401']);
  statuses.set(17, { ...main, mode: 'original' });
  assert.equal((await query()).mode, 'original');
  statuses.set(17, { ...main, mode: 'stale' });
  assert.equal((await query()).mode, 'stale');
});

test('磁盘缓存域名只取自正常标签页顶层 HTTPS 发送者，忽略消息伪造的域名', async () => {
  const { receive, providers } = extension();
  providers.translate = async (_, __, ___, options) => options;
  const url = 'https://docs.example.com/sample?private=1';
  const check = async (sender, kind = 'page') => new Promise(resolve => receive({
    type:'VERSO_TRANSLATE_TEXTS',texts:['Hello'],kind,cacheSite:'forged.example'
  }, { tab: { id:17, incognito:false }, frameId:0, url, ...sender }, resolve));
  assert.equal((await check({})).cacheSite, 'docs.example.com');
  for (const sender of [{frameId:2}, {url:'http://docs.example.com'}, {url:'file:///sample.html'},
    {url:'https://docs.example.com:8443/'}, {tab:{id:17,incognito:true}}, {tab:{id:17}}]) {
    assert.equal((await check(sender)).cacheSite, '');
  }
  assert.equal((await check({}, 'subtitle')).cacheSite, '');
});

test('字幕错误仅向播放器传递受控错误、状态码和重试等待，网页保持原格式', async () => {
  const { send, providers } = extension();
  providers.translate = async () => {
    throw Object.assign(new Error('请求过于频繁'), {status:429,retryAfterMs:30000,body:'private response'});
  };
  const query = {type:'VERSO_TRANSLATE_TEXTS', texts:['Good morning.']};
  const error = '请求过于频繁';
  assert.deepEqual({...await send({...query, kind:'subtitle'})},{error,status:429,retryAfterMs:30000});
  assert.deepEqual({...await send(query)},{error});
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
  for (const [args, from] of [[message, { tab: sender.tab, frameId: 3 }],
    [{ ...message, kind: 'subtitle' }, sender], [{ ...message, requestId: undefined }, sender]]) {
    const pending = run(args, from);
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
