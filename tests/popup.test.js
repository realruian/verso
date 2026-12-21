const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { setImmediate: settle } = require('node:timers/promises');
const manifest = require('../extension/manifest.json');

class Control extends EventTarget {
  classList = { toggle() {} };
  value = '';
  option = {};
  querySelector() { return this.option; }
  append() {}
  setAttribute() {}
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('默认使用官方 DeepSeek，旧密钥和旧版服务设置不会误发', async () => {
  const stored = {};
  const chrome = { storage: { local: { get: async keys => Object.fromEntries(
    keys.filter(key => key in stored).map(key => [key, stored[key]])
  ) } } };
  const api = vm.runInNewContext(fs.readFileSync(require.resolve('../extension/shared/languages.js'), 'utf8') + '\nVerso', { chrome, URL });
  const defaults = await api.settings();
  assert.equal(defaults.engine, 'ai');
  assert.equal(defaults.aiBase, 'https://api.deepseek.com');
  assert.equal(defaults.aiModel, 'deepseek-flash');
  assert.equal(defaults.aiKey, '');
  Object.assign(stored, { aiKey: 'test', subtitleEngine: 'google', googleFallback: true });
  const updated = await api.settings();
  assert.equal(updated.subtitleEngine, 'ai');
  assert.equal(updated.googleFallback, undefined);
  assert.equal(updated.aiBase, 'https://aihubmix.com/v1');
});

test('服务地址仅允许 HTTPS 或本机 HTTP，不接受凭证、查询或片段', () => {
  const serviceURL = vm.runInNewContext(fs.readFileSync(require.resolve('../extension/shared/languages.js'), 'utf8') + '\nVerso.serviceURL', { chrome: {}, URL });
  for (const address of ['https://example.org/v1', 'http://localhost:8080/', 'http://127.0.0.1/v1', 'http://[::1]/']) {
    assert.equal(serviceURL(' ' + address + ' ').href, address);
  }
  for (const address of [null, 1, ' ', 'invalid', 'file:///v1', 'http://example.org', 'http://localhost.example.org',
    'https://user:pass@example.org', 'https://example.org?v=1', 'https://example.org#v1', 'https://example.org?', 'https://example.org#']) {
    assert.equal(serviceURL(address), null);
  }
});

// 独立调度后台状态、视频探测和字幕偏好，不依赖真实网络或计时器。
async function popup({
  url = 'https://example.org/', status = () => ({ mode: 'idle' }), script = [], subtitles = {}, language = 'auto',
  aiKey = 'mock', shortcut = '⌥W'
} = {}) {
  const controls = new Map();
  const $ = key => {
    if (!controls.has(key)) controls.set(key, new Control());
    return controls.get(key);
  };
  $('#subtitle-row').hidden = true;
  let receive;
  const p = {
    $, visible: false, icons: 0, scripts: [], commands: [], storage: { uiLanguage: language, aiKey }, timers: new Set(),
    expire() {
      for (const fn of [...p.timers]) {
        p.timers.delete(fn);
        fn();
      }
    },
    progress(state, id = 7, frameId = 0) {
      receive({ type: 'VERSO_TAB_PROGRESS', state, tabId: id }, frameId ? { tab: { id }, frameId } : {});
    }
  };
  const chrome = {
    tabs: { query: async () => [{ id: 7, url }], reload: async id => { p.reloaded = id; },
      create: async data => { p.opened = data.url; } },
    extension: { isAllowedFileSchemeAccess: fn => fn(false) },
    commands: { getAll: async () => [{ name: 'toggle-translation', shortcut }] },
    scripting: { async executeScript(request) { p.scripts.push(request); return script; } },
    storage: { local: {
      get: async key => Array.isArray(key) && key.includes('subtitleOn') ? subtitles : p.storage,
      set: async values => Object.assign(p.storage, values)
    } },
    runtime: {
      id: 'verso',
      getManifest: () => manifest,
      onMessage: { addListener(fn) { receive = fn; } },
      async sendMessage(message) {
        if (message.type === 'VERSO_GET_STATE') return status();
        p.commands.push(message);
        return p.reply || { ok: true };
      }
    }
  };
  const context = vm.createContext({
    chrome, URL, setTimeout(fn) { p.timers.add(fn); return fn; }, clearTimeout(fn) { p.timers.delete(fn); },
    window: { close() { p.closed = true; } }, Option: class {}, requestAnimationFrame: fn => fn(),
    updateServiceIcons() { p.icons++; },
    document: { querySelector: $, documentElement: { classList: { remove() { p.visible = true; } } } }
  });
  for (const file of ['shared/languages.js', 'popup/popup.js']) {
    if (file === 'popup/popup.js') context.Verso.localize = () => {};
    vm.runInContext(fs.readFileSync(require.resolve('../extension/' + file), 'utf8'), context, { filename: file });
  }
  await settle();
  return p;
}

test('检测慢框架不阻塞翻译按钮，探测完成只显示字幕行', async () => {
  const probe = deferred();
  const p = await popup({ script: probe.promise });
  assert.equal(p.scripts[0].target.allFrames, true);
  assert.equal(p.visible, true);
  assert.equal(p.$('#primary').disabled, false);
  assert.equal(p.$('#subtitle-row').hidden, true);
  p.progress({ mode: 'translated', target: 'fr', message: '整页翻译完成' });
  probe.resolve([{ result: false }, { result: true }]);
  await settle();
  assert.equal(p.$('#subtitle-row').hidden, false);
  assert.equal(p.$('#status').textContent, '翻译完成');
  assert.equal(p.$('#target').value, 'fr');
});

test('初始化和切换原文时，旧查询不能覆盖当前标签合并后的新进度', async () => {
  const first = deferred(), second = deferred();
  const pending = [first.promise, second.promise];
  const p = await popup({ status: () => pending.shift() });
  p.progress({ mode: 'translated', target: 'fr', captions: true });
  p.progress({ mode: 'error' }, 8);
  p.progress({ mode: 'error' }, 7, 1);
  first.resolve({ mode: 'idle' });
  await settle();
  assert.equal(p.$('#action').textContent, '显示原文');
  assert.equal(p.$('#captions').checked, true);
  p.$('#primary').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(p.commands[0].mode, 'original');
  p.progress({ mode: 'original', target: 'fr', captions: false });
  second.resolve({ mode: 'translated', target: 'ja', captions: true });
  await settle();
  assert.equal(p.$('#action').textContent, '显示译文');
  assert.equal(p.$('#target').value, 'fr');
  assert.equal(p.$('#captions').checked, false);
  assert.equal(p.$('#primary').disabled, false);
});

test('翻译进度不重复装饰下拉选项，显示当前模型', async () => {
  const p = await popup();
  for (let completed = 1; completed <= 20; completed++) {
    p.progress({ mode: 'translating', scope: 'full', total: 40, completed });
  }
  assert.equal(p.$('#status').textContent, '翻译中 · 20 / 40 段');
  assert.equal(p.$('#host').textContent, '翻译中… 50%');
  assert.equal(p.icons, 1);
  assert.equal(p.$('#model-name').textContent, 'DeepSeek Flash');
});

test('没有密钥时直接引导配置，已有译文可切换，受限页仍只说明原因', async () => {
  const p = await popup({ aiKey: '   ' });
  assert.equal(p.$('#action').textContent, '配置翻译服务');
  assert.equal(p.$('#model-name').textContent, '未配置密钥');
  assert.equal(p.$('#key').hidden, true);
  p.$('#primary').dispatchEvent(new Event('click'));
  await settle();
  assert.deepEqual(p.commands.map(m => m.type), ['VERSO_OPEN_SETTINGS']);
  assert.ok(p.closed);
  const active = await popup({ aiKey: '', status: () => ({ mode: 'translated' }) });
  assert.equal(active.$('#action').textContent, '显示原文');
  active.progress({ mode: 'original' });
  assert.equal(active.$('#action').textContent, '显示译文');
  active.$('#primary').dispatchEvent(new Event('click'));
  await settle();
  assert.deepEqual(active.commands.map(m => m.type), ['VERSO_SET_MODE']);
  const blocked = await popup({ url: 'chrome://settings', aiKey: '' });
  assert.equal(blocked.$('#primary').hidden, true);
  assert.match(blocked.$('#status').textContent, /内部页面/);
});

test('打开服务时连续点击只发出一次请求，打开失败后可以继续操作', async () => {
  const p = await popup({ aiKey: '' });
  const incoming = deferred();
  p.reply = incoming.promise;
  p.$('#primary').dispatchEvent(new Event('click'));
  assert.equal(p.$('#engine').disabled, true);
  p.$('#engine').dispatchEvent(new Event('click'));
  p.$('#primary').dispatchEvent(new Event('click'));
  assert.equal(p.commands.length, 1);
  incoming.resolve({ error: 'unavailable' });
  await settle();
  assert.equal(p.$('#engine').disabled, false);
  assert.equal(p.$('#primary').disabled, false);
  assert.match(p.$('#status').textContent, /无法打开/);
});

test('鉴权失败优先检查服务，保留同语言局部重试，修复后主按钮与快捷键恢复', async () => {
  for (const code of ['401', '403']) {
    const p = await popup();
    p.progress({ mode: 'error', failed: 2, target: 'ja', error: code });
    assert.equal(p.$('#action').textContent, '检查翻译服务');
    assert.equal(p.$('#key').hidden, true);
    assert.equal(p.$('#resolve').textContent, '重试失败的 2 段');
    p.$('#resolve').dispatchEvent(new Event('click'));
    await settle();
    assert.deepEqual(p.commands.map(m => [m.type, m.target, m.retryOnly]), [['VERSO_START', 'ja', true]]);
    p.progress({ mode: 'translated' });
    assert.equal(p.$('#action').textContent, '显示原文');
    assert.equal(p.$('#key').hidden, false);
  }
});

test('配置过期时主按钮明确重译本页', async () => {
  const p = await popup({ status: () => ({ mode: 'stale', target: 'fr' }) });
  assert.equal(p.$('#action').textContent, '重新翻译');
  p.$('#primary').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(p.commands[0].type, 'VERSO_START');
  assert.equal(p.commands[0].target, 'fr');
});

test('YouTube 老标签页异步恢复脚本，不阻塞弹窗，已有字幕状态则不重复注入', async () => {
  const url = 'https://www.youtube.com/watch?v=example';
  const injection = deferred();
  const p = await popup({ url, script: injection.promise });
  assert.equal(p.visible, true);
  assert.equal(p.$('#subtitle-row').hidden, false);
  assert.equal(p.$('#captions').checked, false);
  assert.deepEqual(p.scripts.map(s => s.files), [manifest.content_scripts[0].js]);
  injection.resolve([]);
  const optedIn = await popup({ url, subtitles: { subtitleOn: true, subtitleEngine: 'ai' } });
  assert.equal(optedIn.$('#captions').checked, true);
  optedIn.$('#captions').checked = false;
  optedIn.$('#captions').dispatchEvent(new Event('change'));
  await settle();
  assert.equal(optedIn.commands.at(-1).type, 'VERSO_SET_SUBTITLES');
  assert.equal(optedIn.commands.at(-1).enabled, false);
  const live = await popup({ url, status: () => ({ mode: 'idle', captions: false }) });
  assert.equal(live.$('#captions').checked, false);
  assert.equal(live.scripts.length, 0);
});

test('YouTube 读取本地字幕设置时收到的更新，优先于旧偏好', async () => {
  const stored = deferred();
  const p = await popup({ url: 'https://m.youtube.com/', subtitles: stored.promise });
  p.progress({ mode: 'translated', captions: false });
  stored.resolve({ subtitleOn: true });
  await settle();
  assert.equal(p.visible, true);
  assert.equal(p.$('#captions').checked, false);
  assert.equal(p.scripts.length, 0);
});

test('受限页面只展示原因，文件页面允许跳转到当前扩展的访问设置', async () => {
  for (const [url, pattern] of [['chrome://settings/', /浏览器内部/], ['https://chromewebstore.google.com/detail/a', /商店/],
    ['https://example.org/doc.PDF?q=1', /PDF/], ['file:///tmp/page.html', /文件网址/]]) {
    const p = await popup({ url });
    for (const id of ['#primary', '#page-options', '#languages', '#subtitle-row']) assert.equal(p.$(id).hidden, true);
    assert.match(p.$('#status').textContent, pattern);
    assert.equal(p.scripts.length, url.includes('.PDF') ? 1 : 0);
    if (url.startsWith('file:')) {
      p.$('#resolve').dispatchEvent(new Event('click'));
      await settle();
      assert.equal(p.opened, 'chrome://extensions/?id=verso');
    }
  }
});

test('分辨视频、纯媒体和普通网页，预览列表不自动展示字幕控制', async () => {
  for (const [url, result, page, video] of [
    ['https://www.youtube.com/', '', true, false], ['https://m.youtube.com/shorts/clip', '', true, true],
    ['https://x.com/', '', true, false], ['https://x.com/a', 'video', true, true],
    ['https://example.org/file', 'video-only', false, true], ['https://example.org/photo', 'media', false, false],
    ['https://example.org/path?link=file.pdf', '', true, false], ['https://example.org/embedded', 'pdf', false, false],
    ['https://example.org/blob/main/paper.pdf', '', true, false]
  ]) {
    const p = await popup({ url, script: [{ frameId: 0, result }] });
    assert.equal(p.$('#primary').hidden, !page, url);
    assert.equal(p.$('#subtitle-row').hidden, !video, url);
  }
});

test('成功提示自动消失，不在滚动和再次打开时重播，重试或服务降级提示不受旧定时器影响', async () => {
  const state = { mode: 'translated', message: '整页翻译完成' };
  const p = await popup({ status: () => state });
  assert.equal(p.$('#feedback').hidden, true);
  p.progress({ mode: 'translating' });
  p.progress(state);
  assert.equal(p.$('#status').textContent, '翻译完成');
  p.expire();
  assert.equal(p.$('#host').textContent, 'example.org');
  p.progress({ ...state, backgroundBusy: true });
  assert.equal(p.$('#feedback').hidden, true);
  p.progress({ mode: 'translating' });
  p.progress(state);
  p.progress({ mode: 'error', error: 'AI 翻译请求过于频繁' });
  p.expire();
  assert.match(p.$('#status').textContent, /频繁/);
  p.progress({ ...state, notice: '请先填写 API Key' });
  p.expire();
  assert.match(p.$('#status').textContent, /密钥/);
  assert.equal(p.$('#resolve').textContent, '检查翻译服务');
});

test('英文模式下失败可打开服务或刷新对应页面，不展示未知响应内容', async () => {
  const p = await popup({ language: 'en' });
  assert.equal(p.$('#action').textContent, 'Translate page');
  p.progress({ mode: 'error', failed: 1, error: '429' });
  assert.match(p.$('#status').textContent, /1 section\. Rate limit/);
  assert.equal(p.$('#action').textContent, 'Retry 1 section');
  p.progress({ mode: 'error', failed: 2, error: '401 secret' });
  assert.match(p.$('#status').textContent, /2 sections\..*401/);
  assert.doesNotMatch(p.$('#status').textContent, /secret/);
  assert.equal(p.$('#action').textContent, 'Check services');
  assert.equal(p.$('#resolve').textContent, 'Retry 2 sections');
  p.$('#primary').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(p.commands[0].type, 'VERSO_OPEN_SETTINGS');
  p.progress({ mode: 'error', error: 'Extension context invalidated' });
  p.$('#resolve').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(p.reloaded, 7);
});

test('无需翻译和嵌入内容受限使用不同提示，部分完成时不误报成功', async () => {
  const p = await popup();
  p.progress({ mode: 'translated', message: '页面已是目标语言' });
  assert.equal(p.$('#host').textContent, '无需翻译');
  p.progress({ mode: 'translated', blockedFrames: 2 });
  p.expire();
  assert.equal(p.$('#status').textContent, '有 2 处嵌入内容无法翻译。');
  assert.equal(p.$('#feedback').hidden, false);
  assert.equal(p.$('#host').textContent, 'example.org');
});

test('启动确认丢失后恢复按钮，迟到的成功消息不关闭弹窗，可以再次启动', async () => {
  const p = await popup();
  const stalled = deferred();
  p.reply = stalled.promise;
  const button = p.$('#primary');
  button.dispatchEvent(new Event('click'));
  assert.equal(button.disabled, true);
  p.expire();
  await settle();
  assert.equal(button.disabled, false);
  assert.match(p.$('#status').textContent, /超时/);
  stalled.resolve({ ok: true });
  await settle();
  assert.ok(!p.closed);
  p.reply = null;
  button.dispatchEvent(new Event('click'));
  await settle();
  assert.equal(p.closed, true);
});

test('子框架失败的合并状态提供同语言重试，不误把换语言当成补译', async () => {
  const p = await popup();
  p.progress({ mode: 'error', target: 'ja', failed: 1, error: '超时', total: 5, completed: 4 });
  assert.equal(p.$('#action').textContent, '重试失败的 1 段');
  assert.match(p.$('#status').textContent, /1 段.*超时/);
  p.$('#primary').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(p.commands[0].retryOnly, true);
  assert.equal(p.commands[0].target, 'ja');
  p.$('#target').value = 'fr';
  p.$('#target').dispatchEvent(new Event('change'));
  await settle();
  assert.equal(p.commands[1].target, 'fr');
  assert.ok(!p.commands[1].retryOnly);
});
