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

test('默认翻译服务为 Google，AI 与补译只沿用用户保存的选项', async () => {
  const stored = {};
  const chrome = { storage: { local: { get: async keys => Object.fromEntries(
    keys.filter(key => key in stored).map(key => [key, stored[key]])
  ) } } };
  const api = vm.runInNewContext(fs.readFileSync(require.resolve('../extension/shared/languages.js'), 'utf8') + '\nOpenTranslate', { chrome, URL });
  const defaults = await api.settings();
  assert.equal(defaults.engine, 'google');
  assert.equal(defaults.subtitleEngine, 'google');
  assert.equal(defaults.googleFallback, false);
  assert.equal(defaults.aiKey, '');
  Object.assign(stored, { subtitleEngine: 'ai', googleFallback: true });
  const updated = await api.settings();
  assert.equal(updated.subtitleEngine, 'ai');
  assert.equal(updated.googleFallback, true);
});

test('服务地址仅允许 HTTPS 或本机 HTTP，不接受凭证、查询或片段', () => {
  const serviceURL = vm.runInNewContext(fs.readFileSync(require.resolve('../extension/shared/languages.js'), 'utf8') + '\nOpenTranslate.serviceURL', { chrome: {}, URL });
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
  url = 'https://example.org/', status = () => ({ mode: 'idle' }), script = [], subtitles = {}
} = {}) {
  const controls = new Map();
  const $ = key => {
    if (!controls.has(key)) controls.set(key, new Control());
    return controls.get(key);
  };
  $('#subtitle-row').hidden = true;
  let receive;
  const p = {
    $, visible: false, icons: 0, scripts: [], commands: [], storage: {},
    progress(state, id = 7, frameId = 0) {
      receive({ type: 'OT_PROGRESS', state }, { tab: { id }, frameId });
    }
  };
  const chrome = {
    tabs: { query: async () => [{ id: 7, url }] },
    commands: { getAll: async () => [] },
    scripting: { async executeScript(request) { p.scripts.push(request); return script; } },
    storage: { local: {
      get: async key => key === 'subtitleOn' ? subtitles : p.storage,
      set: async values => Object.assign(p.storage, values)
    } },
    runtime: {
      getManifest: () => manifest,
      onMessage: { addListener(fn) { receive = fn; } },
      async sendMessage(message) {
        if (message.type === 'OT_GET_STATE') return status();
        p.commands.push(message);
        return { ok: true };
      }
    }
  };
  const context = vm.createContext({
    chrome, URL, window: { close() { p.closed = true; } }, Option: class {}, requestAnimationFrame: fn => fn(),
    updateServiceIcons() { p.icons++; },
    document: { querySelector: $, documentElement: { classList: { remove() { p.visible = true; } } } }
  });
  for (const file of ['shared/languages.js', 'popup/popup.js']) {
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

test('初始化和切换原文时，旧查询不能覆盖当前标签主框架的新进度', async () => {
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

test('翻译进度不重复装饰下拉选项，切换服务才更新图标和名称', async () => {
  const p = await popup();
  for (let completed = 1; completed <= 20; completed++) {
    p.progress({ mode: 'translating', scope: 'full', total: 40, completed });
  }
  assert.equal(p.$('#status').textContent, '翻译中 · 20 / 40 段');
  assert.equal(p.icons, 1);
  const engine = p.$('#engine');
  engine.value = 'ai';
  engine.dispatchEvent(new Event('change'));
  await settle();
  assert.equal(p.storage.engine, 'ai');
  assert.equal(engine.title, engine.option.textContent);
  assert.equal(p.icons, 2);
});

test('切换网页服务不自动重译，主按钮明确重译本页而非切换回旧译文', async () => {
  const p = await popup({ status: () => ({ mode: 'translated', target: 'fr' }) });
  const engine = p.$('#engine');
  engine.value = 'ai';
  engine.dispatchEvent(new Event('change'));
  await settle();
  assert.equal(p.commands.length, 0);
  assert.equal(p.$('#action').textContent, '重新翻译');
  assert.equal(p.$('#status').textContent, '翻译设置已更改');
  p.$('#primary').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(p.commands.length, 1);
  assert.equal(p.commands[0].type, 'OT_START');
  assert.equal(p.commands[0].target, 'fr');
  assert.equal(p.closed, true);
});

test('YouTube 老标签页异步恢复脚本，不阻塞弹窗，已有字幕状态则不重复注入', async () => {
  const url = 'https://www.youtube.com/watch?v=example';
  const injection = deferred();
  const p = await popup({ url, script: injection.promise });
  assert.equal(p.visible, true);
  assert.equal(p.$('#subtitle-row').hidden, false);
  assert.equal(p.$('#captions').checked, false);
  assert.equal(p.$('#subtitle-choice').hidden, true);
  assert.deepEqual(p.scripts.map(s => s.files), [manifest.content_scripts[0].js]);
  injection.resolve([]);
  const optedIn = await popup({ url, subtitles: { subtitleOn: true } });
  assert.equal(optedIn.$('#captions').checked, true);
  assert.equal(optedIn.$('#subtitle-choice').hidden, false);
  assert.equal(optedIn.$('#subtitle').value, 'google');
  optedIn.$('#subtitle').value = 'ai';
  optedIn.$('#subtitle').dispatchEvent(new Event('change'));
  await settle();
  assert.equal(optedIn.storage.subtitleEngine, 'ai');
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
