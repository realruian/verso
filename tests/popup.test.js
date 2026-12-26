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

async function popup({
  url = 'https://example.org/', status = () => ({ mode: 'idle' }), script = [], subtitles = {}, language = 'auto',
  aiKey = 'mock', shortcut = '⌥W', incognito = false, commands, preferences
} = {}) {
  const controls = new Map();
  const $ = key => {
    if (!controls.has(key)) controls.set(key, new Control());
    return controls.get(key);
  };
  $('#subtitle-row').hidden = true;
  let receive;
  const p = {
    $, visible: false, icons: 0, scripts: [], commands: [], targets: [], storage: { uiLanguage: language, aiKey }, timers: new Map(),
    now: Date.now(),
    expire(ms = Infinity) {
      for (const [fn, delay] of [...p.timers]) {
        if (delay > ms) continue;
        p.timers.delete(fn);
        fn();
      }
    },
    access: [], granted: false,
    captions(code, enabled = true, frameId = 0, id = 7) {
      receive({ type: 'VERSO_CAPTION_STATUS', code, enabled }, { tab: { id }, frameId });
    },
    progress(state, id = 7, frameId = 0) {
      receive({ type: 'VERSO_TAB_PROGRESS', state, tabId: id }, frameId ? { tab: { id }, frameId } : {});
    }
  };
  const chrome = {
    permissions: { async request({ origins }) { p.access.push([...origins]); return p.granted; } },
    tabs: { query: async () => [{ id: 7, url, incognito }], reload: async id => { p.reloaded = id; },
      onUpdated: { addListener(fn) { p.updated = fn; } },
      create: async data => { p.opened = data.url; } },
    extension: { isAllowedFileSchemeAccess: fn => fn(false) },
    commands: { getAll: async () => commands || [{ name: 'toggle-translation', shortcut }] },
    scripting: { async executeScript(request) {
      p.scripts.push(request);
      return p.inspect ? p.inspect(request) : script;
    } },
    storage: { onChanged: { addListener(fn) { p.changed = fn; } }, local: {
      get: async key => Array.isArray(key) && key.includes('subtitleOn') ? subtitles : p.storage,
      set: async values => Object.assign(p.storage, values)
    } },
    runtime: {
      id: 'verso',
      getManifest: () => manifest,
      onMessage: { addListener(fn) { receive = fn; } },
      async sendMessage(message) {
        if (message.type === 'VERSO_POPUP_SETTINGS' && typeof preferences === 'function') return preferences();
        if (message.type === 'VERSO_POPUP_SETTINGS') return preferences || { configured: !!aiKey.trim(), aiModel: 'deepseek-flash',
          target: 'zh-CN', scope: 'lazy', display: 'bilingual', uiLanguage: language };
        if (message.type === 'VERSO_GET_STATE') {
          const result = await status();
          if (result?.captions == null && p.commands.some(command => command.type === 'VERSO_ENSURE_YOUTUBE')) {
            return { ...result, captions: (await subtitles).subtitleOn === true && subtitles.subtitleEngine === 'ai' };
          }
          return result;
        }
        if (message.type === 'VERSO_SET_TARGET') {
          p.targets.push({ ...message });
          if (p.saveTarget) return p.saveTarget(message);
          await p.local.set({ target: message.target });
          return { ok: true, desiredTarget: message.target };
        }
        p.commands.push(message);
        if (message.type === 'VERSO_ENSURE_YOUTUBE') await script;
        return p.reply || { ok: true };
      }
    }
  };
  p.local = chrome.storage.local;
  const context = vm.createContext({
    chrome, URL, Date: class extends Date { static now() { return p.now; } },
    setTimeout(fn, ms) { p.timers.set(fn, ms); return fn; }, clearTimeout(fn) { p.timers.delete(fn); },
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

test('快捷键、设置和页面状态并行读取，慢快捷键不挡主操作，先到的新进度不回退', async () => {
  const keys = deferred(), settings = deferred(), status = deferred();
  let queried = 0;
  const p = await popup({ commands: keys.promise, preferences: settings.promise, status() { queried++; return status.promise; } });
  assert.equal(queried, 1);
  p.progress({ mode: 'translated', target: 'fr', operationId: 12 });
  status.resolve({ mode: 'idle' });
  settings.resolve({ configured: true, aiModel: 'deepseek-flash', target: 'zh-CN', scope: 'lazy', display: 'bilingual' });
  await settle();
  assert.equal(p.visible, true);
  assert.equal(p.$('#action').textContent, '显示原文');
  assert.equal(p.$('#target').value, 'fr');
  assert.equal(p.$('#primary').disabled, false);
  assert.equal(p.$('#key').hidden, true);
  keys.resolve([{ name: 'toggle-translation', shortcut: 'Alt+W' }]);
  await settle();
  assert.equal(p.$('#key').hidden, false);
  assert.equal(p.$('#key').textContent, 'Alt+W');
  assert.equal(p.$('#action').textContent, '显示原文');
});

test('随滚动翻译只列出当前已发现的屏外队列，切换范围、原文或过期时清除', async () => {
  const status = { mode: 'translated', completion: 'visible', scope: 'lazy', deferred: 1234,
    total: 1245, completed: 10, backgroundBusy: true };
  for (const language of ['zh-CN', 'en']) {
    const p = await popup({ language, status: () => status });
    const label = p.$('#scope-count'), row = p.$('#scope-row');
    assert.equal(label.hidden, false);
    assert.equal(label.textContent, language === 'en' ? '1,234 left' : '1,234 段待译');
    assert.match(row.title, /翻译整页，可能增加用量|whole page.*increase usage/);
    assert.equal(p.$('#scope-hint').textContent, row.title);
    for (const fields of [{ mode: 'original' }, { mode: 'stale' }, { mode: 'error' }, { scope: 'full' },
      { completion: 'full' }, { deferred: -1 }, { deferred: 0 }, { deferred: undefined }]) {
      p.progress({ ...status, ...fields });
      assert.equal(label.hidden, true);
      assert.equal(label.textContent, '');
      assert.doesNotMatch(row.title, /1,234/);
    }
    p.progress({ ...status, deferred: 1 });
    assert.equal(label.textContent, language === 'en' ? '1 left' : '1 段待译');
    p.changed({ scope: { newValue: 'full' } }, 'local');
    assert.equal(label.hidden, true);
    assert.equal(p.$('#lazy').checked, false);
    assert.deepEqual(p.commands, []);
  }
});

test('其他窗口更换模型和阅读偏好时同步弹窗，核对期间不按旧模型启动翻译或字幕', async () => {
  const initial = { configured: true, aiModel: 'deepseek-flash', target: 'zh-CN', scope: 'lazy', display: 'bilingual' };
  const first = deferred(), second = deferred();
  const reads = [initial, first.promise, second.promise];
  const p = await popup({ preferences: () => reads.shift(), script: [{ frameId: 0, result: 'video' }] });
  const action = p.$('#primary');
  p.changed({ aiModel: { newValue: 'deepseek-v4-pro' } }, 'session');
  assert.equal(reads.length, 2);
  p.changed({ aiModel: { newValue: 'deepseek-v4-pro' }, target: { newValue: 'ja' },
    scope: { newValue: 'full' }, display: { newValue: 'replace' } }, 'local');
  assert.equal(p.$('#target').value, 'ja');
  assert.equal(p.$('#lazy').checked, false);
  assert.equal(p.$('#display').value, 'replace');
  assert.equal(action.disabled, true);
  assert.equal(p.$('#captions').disabled, true);
  action.dispatchEvent(new Event('click'));
  assert.equal(p.commands.length, 0);
  p.changed({ aiBase: {}, aiKey: {} }, 'local');
  second.resolve({ ...initial, aiModel: 'deepseek-v4-pro' });
  await settle();
  first.resolve({ ...initial, configured: false });
  await settle();
  assert.equal(p.$('#model-name').textContent, 'DeepSeek V4 Pro');
  assert.equal(action.disabled, false);
  assert.equal(p.$('#captions').disabled, false);
  assert.equal(p.$('#lazy').checked, false);
  action.dispatchEvent(new Event('click'));
  await settle();
  assert.deepEqual(p.commands.map(x => [x.type, x.target]), [['VERSO_START', 'ja']]);
});

test('换连接时保留原文入口和页面实际目标，只按后台确认的配置状态显示可用服务', async () => {
  const first = { configured: true, aiModel: 'deepseek-flash', target: 'zh-CN', scope: 'lazy', display: 'bilingual' };
  const reads = [first, { error: 'failed' }, { ...first, configured: false }];
  const p = await popup({ preferences: () => reads.shift(), status: () => ({ mode: 'translated', target: 'fr', selectedParagraph: true }) });
  p.changed({ aiKey: {}, target: { newValue: 'ja' } }, 'local');
  assert.equal(p.$('#target').value, 'fr');
  assert.equal(p.$('#primary').disabled, false);
  assert.equal(p.$('#refresh-selection').disabled, true);
  await settle();
  assert.match(p.$('#status').textContent, /未能读取/);
  assert.equal(p.$('#resolve').hidden, false);
  p.$('#resolve').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(p.$('#model-name').textContent, '未配置密钥');
  assert.equal(p.$('#primary').disabled, false);
  assert.equal(p.$('#refresh-selection').disabled, true);
  p.progress({ mode: 'idle' });
  assert.equal(p.$('#target').value, 'ja');
  assert.equal(p.$('#action').textContent, '配置翻译服务');
  assert.equal(p.commands.length, 0);
});

test('打开时先到的修改优先于过期快照，外部更新不覆盖未保存的输入', async () => {
  const first = deferred();
  const initial = { configured: true, aiModel: 'deepseek-flash', target: 'zh-CN', scope: 'lazy', display: 'bilingual' };
  const reads = [first.promise, { ...initial, aiModel: 'deepseek-v4-pro', target: 'fr', scope: 'full' }];
  const p = await popup({ preferences: () => reads.shift() });
  p.changed({ aiModel: {}, target: { newValue: 'fr' }, scope: { newValue: 'full' } }, 'local');
  first.resolve(initial);
  await settle();
  assert.equal(p.$('#target').value, 'fr');
  assert.equal(p.$('#model-name').textContent, 'DeepSeek V4 Pro');
  assert.equal(p.$('#lazy').checked, false);
  const gate = deferred();
  p.local.set = async () => { await gate.promise; throw new Error(); };
  const target = p.$('#target');
  target.value = 'ko';
  target.dispatchEvent(new Event('change'));
  p.changed({ target: { newValue: 'ja' } }, 'local');
  assert.equal(target.value, 'ko');
  gate.resolve();
  await settle();
  assert.equal(target.value, 'ja');
  p.changed({ target: {}, display: {}, scope: {} }, 'local');
  assert.equal(target.value, 'zh-CN');
  assert.equal(p.$('#display').value, 'bilingual');
  assert.equal(p.$('#lazy').checked, true);
});

test('首次读取服务失败可以原地重试，等待时不能重复提交或按默认设置发起翻译', async () => {
  const retry = deferred();
  const snapshots = [{ error: 'failed' }, retry.promise];
  const p = await popup({ preferences: () => snapshots.shift(), status: () => ({ mode: 'original', target: 'fr' }) });
  assert.equal(p.visible, true);
  assert.match(p.$('#status').textContent, /未能读取翻译服务/);
  assert.equal(p.$('#primary').hidden, true);
  assert.equal(p.$('#resolve').textContent, '重新读取');
  p.$('#resolve').dispatchEvent(new Event('click'));
  assert.equal(p.$('#resolve').disabled, true);
  p.$('#resolve').dispatchEvent(new Event('click'));
  p.$('#primary').dispatchEvent(new Event('click'));
  retry.resolve({ configured: true, aiModel: 'deepseek-v4-pro', target: 'zh-CN', scope: 'lazy', display: 'bilingual', uiLanguage: 'en' });
  await settle();
  assert.equal(p.$('#resolve').hidden, true);
  assert.equal(p.$('#primary').hidden, false);
  assert.equal(p.$('#primary').disabled, false);
  assert.equal(p.$('#action').textContent, 'Show translation');
  assert.equal(p.$('#target').value, 'fr');
  assert.equal(p.$('#model-name').textContent, 'DeepSeek V4 Pro');
  assert.equal(p.commands.length, 0);
});

test('状态读取较慢时有进度且不误发，收到当前状态后立即可操作', async () => {
  const pending = deferred();
  const p = await popup({ language: 'en', status: () => pending.promise });
  p.expire(200);
  await settle();
  assert.equal(p.visible, true);
  assert.match(p.$('#action').textContent, /Checking page/);
  assert.equal(p.$('#primary').disabled, true);
  p.$('#primary').dispatchEvent(new Event('click'));
  assert.equal(p.commands.length, 0);
  p.progress({ mode: 'translated', target: 'fr', operationId: 9 });
  assert.equal(p.$('#primary').disabled, false);
  assert.equal(p.$('#action').textContent, 'Show original');
  pending.resolve({ mode: 'idle' });
  await settle();
  assert.equal(p.$('#action').textContent, 'Show original');
});

test('限流时倒计时不自动发送，到期可单独补译，状态变化撤销定时器', async () => {
  const p = await popup();
  p.progress({ mode: 'error', errorCode: 'limited', retryAt: p.now + 2300, failed: 2, completed: 3, target: 'ja' });
  assert.match(p.$('#action').textContent, /3 秒/);
  assert.equal(p.$('#primary').disabled, true);
  assert.equal(p.$('#restore-original').hidden, false);
  p.$('#primary').dispatchEvent(new Event('click'));
  assert.equal(p.commands.length, 0);
  p.now += 1600;
  p.expire(1000);
  assert.match(p.$('#action').textContent, /1 秒/);
  p.now += 850;
  p.expire(1000);
  assert.equal(p.$('#primary').disabled, false);
  assert.equal(p.$('#action').textContent, '重试失败的 2 段');
  assert.doesNotMatch(p.$('#status').textContent, /稍后|秒后/);
  assert.equal(p.commands.length, 0);
  p.$('#primary').dispatchEvent(new Event('click'));
  await settle();
  assert.deepEqual(p.commands.map(m => [m.type, m.target, m.retryOnly]), [['VERSO_START', 'ja', true]]);
  p.progress({ mode: 'error', errorCode: 'limited', retryAt: p.now + 9000, failed: 1 });
  p.progress({ mode: 'original' });
  assert.equal(p.timers.size, 0);
  assert.equal(p.$('#action').textContent, '显示译文');
});

test('部分失败、密钥缺失和设置变更时可以只还原原文，不发送翻译请求', async () => {
  for (const mode of ['error', 'stale']) {
    const p = await popup({ language: 'en', aiKey: '', status: () => ({ mode: 'original' }) });
    p.progress({ mode, errorCode: 'auth401', failed: 1, completed: 3, canRestore: true });
    const restore = p.$('#restore-original');
    assert.equal(restore.hidden, false);
    restore.dispatchEvent(new Event('click'));
    await settle();
    assert.deepEqual(p.commands.map(m => [m.type, m.mode]), [['VERSO_SET_MODE', 'original']]);
    assert.equal(restore.hidden, true);
    p.progress({ mode, completed: 0, canRestore: false });
    assert.equal(restore.hidden, true);
  }
});

test('限流还伴随嵌入页失联时，保留刷新和显示原文入口，限流时间仍然有效', async () => {
  const p = await popup({ script: [{ frameId: 0, documentId: 'top' }], status: () => ({ mode: 'error', failed: 2, completed: 3, target: 'ja',
    incomplete: true, errorCode: 'limited', retryAt: Date.now() + 45000 }) });
  assert.equal(p.$('#primary').disabled, true);
  assert.match(p.$('#action').textContent, /秒后重试/);
  assert.equal(p.$('#resolve').textContent, '我已保存，刷新网页');
  assert.equal(p.$('#restore-original').hidden, false);
  p.$('#primary').dispatchEvent(new Event('click'));
  assert.equal(p.commands.length, 0);
  p.now += 46000;
  p.expire(1000);
  assert.equal(p.$('#primary').disabled, false);
});

test('失败段落已经离开时，下一次明确点击改为重新翻译，不再反复局部重试', async () => {
  const p = await popup({ status: () => ({ mode: 'error', failed: 2, completed: 3, target: 'ja', errorCode: 'timeout' }) });
  p.reply = { ok: false, error: '未找到可重试的段落' };
  p.$('#primary').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(p.commands.length, 1);
  assert.equal(p.$('#action').textContent, '重新翻译');
  assert.equal(p.$('#restore-original').hidden, false);
  assert.equal(p.$('#resolve').hidden, true);
  p.reply = { ok: true };
  p.$('#primary').dispatchEvent(new Event('click'));
  await settle();
  assert.deepEqual(p.commands.map(m => [m.target, m.retryOnly]), [['ja', true], ['ja', false]]);
  assert.ok(p.closed);
});

test('纯视频页无密钥时直达服务设置，未发送开启或记忆请求，已启用时仍可关闭', async () => {
  const script = [{ frameId: 0, result: { kind: 'video-only', origin: 'https://example.org' } }];
  const p = await popup({ script, aiKey: '' });
  assert.ok(p.$('#primary').hidden && p.$('#captions').disabled);
  assert.equal(p.$('#caption-service').hidden, false);
  assert.equal(p.$('#caption-service').textContent, '配置翻译服务');
  p.$('#captions').checked = true;
  p.$('#captions').dispatchEvent(new Event('change'));
  assert.equal(p.$('#captions').checked, false);
  p.$('#caption-service').dispatchEvent(new Event('click'));
  await settle();
  assert.deepEqual(p.commands.map(m => m.type), ['VERSO_OPEN_SETTINGS']);
  const youtube = await popup({ url: 'https://www.youtube.com/watch?v=clip', aiKey: '',
    status: () => ({ mode: 'idle', captions: true }) });
  assert.equal(youtube.$('#captions').disabled, false);
  youtube.$('#captions').checked = false;
  youtube.$('#captions').dispatchEvent(new Event('change'));
  await settle();
  assert.deepEqual(youtube.commands.map(m => [m.type, m.enabled]), [['VERSO_SET_SUBTITLES', false]]);
  assert.equal(youtube.$('#captions').disabled, true);
  assert.equal(youtube.$('#caption-service').hidden, true);
  const failed = await popup({ script, language: 'en' });
  failed.captions('services');
  assert.equal(failed.$('#caption-service').textContent, 'Check services');
  assert.equal(failed.$('#caption-service').hidden, false);
  failed.captions('active');
  assert.equal(failed.$('#caption-service').hidden, true);
});

test('检测慢框架不阻塞翻译按钮，探测完成只显示字幕行', async () => {
  const probe = deferred();
  const p = await popup({ script: probe.promise });
  assert.equal(p.scripts[0].target.allFrames, true);
  assert.equal(p.visible, true);
  assert.equal(p.$('#primary').disabled, false);
  assert.equal(p.$('#subtitle-row').hidden, true);
  p.progress({ mode: 'translated', target: 'fr', message: '整页翻译完成' });
  probe.resolve([{ result: '' }, { result: 'video' }]);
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

test('慢写入期间的进度与倒计时不重置选择，过期错误不遮盖后一次成功', async () => {
  const p = await popup();
  const select = (id, value) => {
    const control = p.$(id);
    if (id === '#lazy') control.checked = value;
    else control.value = value;
    control.dispatchEvent(new Event('change'));
  };
  const gate = deferred(), old = deferred();
  p.local.set = async values => {
    if (values.target === 'ja') {
      await old.promise;
      throw new Error();
    }
    await gate.promise;
    Object.assign(p.storage, values);
  };
  select('#display', 'replace');
  select('#lazy', false);
  select('#target', 'ja');
  select('#target', 'fr');
  p.progress({ mode: 'error', errorCode: 'limited', failed: 2, target: 'zh-CN', retryAt: p.now + 5000 });
  p.now += 1000;
  p.expire(1000);
  assert.equal(p.$('#target').value, 'fr');
  assert.equal(p.$('#display').value, 'replace');
  assert.equal(p.$('#lazy').checked, false);
  p.progress({ mode: 'idle' });
  p.$('#primary').dispatchEvent(new Event('click'));
  assert.equal(p.commands.length, 0);
  gate.resolve();
  await settle();
  old.resolve();
  await settle();
  assert.equal(p.$('#target').value, 'fr');
  assert.equal(p.$('#primary').disabled, false);
  assert.equal(p.$('#feedback').hidden, true);
  assert.equal(p.storage.scope, 'full');
  p.local.set = async () => { throw new Error(); };
  select('#target', 'ko');
  await settle();
  assert.equal(p.$('#target').value, 'fr');
  assert.equal(p.$('#primary').disabled, false);
  assert.match(p.$('#status').textContent, /保存失败/);
});

test('保存语言期间跳转，即使地址相同也不把翻译发到另一页', async () => {
  for (const event of [{ status: 'loading' }, { url: 'https://example.org/other' }]) {
    const gate = deferred();
    const p = await popup({ status: () => ({ mode: 'translated', target: 'zh-CN', operationId: 1 }),
      script: [{ frameId: 0, documentId: 'first', result: 'video' }] });
    p.local.set = async value => { await gate.promise; Object.assign(p.storage, value); };
    p.$('#target').value = 'fr';
    p.$('#target').dispatchEvent(new Event('change'));
    p.updated(7, event);
    gate.resolve();
    await settle();
    p.$('#primary').dispatchEvent(new Event('click'));
    await settle();
    assert.equal(p.storage.target, 'fr');
    assert.deepEqual(p.commands, []);
    for (const id of ['#primary', '#target', '#captions']) assert.equal(p.$(id).disabled, true, id);
    assert.match(p.$('#status').textContent, /页面已变化/);
    assert.equal(p.$('#resolve').hidden, true);
  }
});

test('弹窗把翻译请求绑定到探测到的主文档，其他标签的导航无影响', async () => {
  const p = await popup({ script: [{ frameId: 2, documentId: 'embed' }, { frameId: 0, documentId: 'first' }] });
  p.updated(8, { status: 'loading' });
  p.$('#primary').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(p.commands[0].documentId, 'first');
});

test('目标语言保存中选择显示原文或按快捷键，保存完成后不自动启动翻译', async () => {
  for (const viaPopup of [true, false]) {
    let status = { mode: 'error', failed: 1, completed: 2, errorCode: 'untranslated', target: 'zh-CN', canRestore: true };
    const p = await popup({ status: () => status });
    const gate = deferred();
    p.local.set = async value => { await gate.promise; Object.assign(p.storage, value); };
    p.$('#target').value = 'ja';
    p.$('#target').dispatchEvent(new Event('change'));
    status = { mode: 'original', target: 'zh-CN' };
    if (viaPopup) p.$('#restore-original').dispatchEvent(new Event('click'));
    else p.progress(status);
    await settle();
    gate.resolve();
    await settle();
    assert.equal(p.storage.target, 'ja');
    assert.deepEqual(p.commands.map(m => [m.type, m.mode]), viaPopup ? [['VERSO_SET_MODE', 'original']] : []);
    assert.equal(p.$('#action').textContent, '显示译文');
  }
});

test('看原文、设置过期或限流时换语言只保存选择，确认后按新目标翻译整页', async () => {
  for (const mode of ['original', 'stale', 'error']) {
    const status = { mode, operationId: 52, target: 'ja' };
    if (mode === 'error') Object.assign(status, { failed: 2, errorCode: 'limited', retryAt: Date.now() + 60000 });
    const p = await popup({ status: () => status });
    p.$('#target').value = 'fr';
    p.$('#target').dispatchEvent(new Event('change'));
    await settle();
    assert.equal(p.storage.target, 'fr');
    assert.equal(p.$('#target').value, 'fr');
    assert.deepEqual(p.targets, [{ type: 'VERSO_SET_TARGET', tabId: 7, operationId: 52, target: 'fr' }]);
    assert.equal(p.commands.length, 0);
    if (mode === 'error') {
      assert.equal(p.$('#primary').disabled, true);
      p.$('#primary').dispatchEvent(new Event('click'));
      assert.equal(p.commands.length, 0);
      p.now += 61000;
      p.expire(1000);
    }
    assert.equal(p.$('#action').textContent, mode === 'stale' ? '重新翻译' : '翻译此页');
    p.$('#primary').dispatchEvent(new Event('click'));
    await settle();
    assert.deepEqual(p.commands.map(m => [m.type, m.target, m.retryOnly]), [['VERSO_START', 'fr', false]]);
  }
});

test('重新打开后沿用本页待翻译语言，切回已有译文仅切换显示', async () => {
  const p = await popup({ status: () => ({ mode: 'original', target: 'ja', desiredTarget: 'fr' }) });
  assert.equal(p.$('#target').value, 'fr');
  assert.equal(p.$('#action').textContent, '翻译此页');
  p.$('#target').value = 'ja';
  p.$('#target').dispatchEvent(new Event('change'));
  await settle();
  assert.equal(p.commands.length, 0);
  assert.equal(p.$('#action').textContent, '显示译文');
  p.$('#primary').dispatchEvent(new Event('click'));
  await settle();
  assert.deepEqual(p.commands.map(m => [m.type, m.mode]), [['VERSO_SET_MODE', 'translated']]);
});

test('切语言等待保存时按快捷键改变显示，迟到的确认或旧进度都不触发新翻译', async () => {
  for (const [before, after] of [['original', 'translated'], ['translated', 'original'], ['translated', 'error']]) {
    const p = await popup({ status: () => ({ mode: before, operationId: 1, target: 'ja' }) });
    const gate = deferred();
    p.local.set = () => gate.promise;
    p.$('#target').value = 'fr';
    p.$('#target').dispatchEvent(new Event('change'));
    p.progress({ mode: after, operationId: 2, target: 'ja' });
    gate.resolve();
    await settle();
    assert.equal(p.commands.length, 0);
    assert.equal(p.$('#target').value, 'ja');
  }
});

test('待翻译语言保存失败保留上次选择，较早的成功响应不覆盖最后一次修改', async () => {
  const p = await popup({ status: () => ({ mode: 'original', target: 'ja' }) });
  const old = deferred();
  const choose = target => {
    p.$('#target').value = target;
    p.$('#target').dispatchEvent(new Event('change'));
  };
  p.saveTarget = m => m.target === 'fr' ? old.promise : { ok: true, desiredTarget: m.target };
  choose('fr');
  choose('en');
  await settle();
  old.resolve({ ok: true, desiredTarget: 'fr' });
  await settle();
  assert.equal(p.$('#target').value, 'en');
  p.saveTarget = () => ({ ok: false });
  choose('de');
  await settle();
  assert.match(p.$('#status').textContent, /保存失败/);
  assert.equal(p.$('#target').value, 'en');
  assert.equal(p.commands.length, 0);
});

test('语言保存中不向旧语言发起选区重译，完成后仅执行一次新语言请求', async () => {
  const gate = deferred();
  const p = await popup({ status: () => ({ mode: 'translated', selectedParagraph: true, target: 'fr' }) });
  p.local.set = () => gate.promise;
  p.$('#target').value = 'ja';
  p.$('#target').dispatchEvent(new Event('change'));
  p.$('#refresh-selection').dispatchEvent(new Event('click'));
  assert.equal(p.commands.length, 0);
  gate.resolve();
  await settle();
  assert.deepEqual(p.commands.map(m => [m.type, m.target]), [['VERSO_START', 'ja']]);
});

test('连续切换随滚动翻译，后一次拒绝时显示最后成功存入的范围', async () => {
  const p = await popup();
  const first = deferred(), second = deferred();
  p.local.set = async values => {
    if (values.scope === 'full') {
      await first.promise;
      Object.assign(p.storage, values);
    } else {
      await second.promise;
      throw new Error('write failed');
    }
  };
  for (const checked of [false, true]) {
    p.$('#lazy').checked = checked;
    p.$('#lazy').dispatchEvent(new Event('change'));
  }
  first.resolve();
  await settle();
  assert.equal(p.$('#lazy').checked, true);
  assert.equal(p.$('#primary').disabled, true);
  second.resolve();
  await settle();
  assert.equal(p.storage.scope, 'full');
  assert.equal(p.$('#lazy').checked, false);
  assert.equal(p.$('#primary').disabled, false);
  assert.match(p.$('#status').textContent, /保存失败/);
  assert.equal(p.commands.length, 0);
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
  assert.equal(p.scripts.length, 0);
  assert.equal(p.commands.at(-1).type, 'VERSO_ENSURE_YOUTUBE');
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
  assert.equal(live.scripts.length + live.commands.length, 0);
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
  const p = await popup({ language: 'en', script: [{ frameId: 0, documentId: 'main' }] });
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
  assert.match(p.$('#status').textContent, /Save your work/);
  assert.match(p.$('#resolve').textContent, /saved/);
  p.inspect = ({ target }) => {
    assert.deepEqual([...target.documentIds], ['main']);
    return [{ result: true }];
  };
  const count = p.scripts.length;
  p.$('#resolve').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(p.scripts.length, count + 1);
  assert.equal(p.reloaded, undefined);
});

test('失联时不刷新已跳转或无法确认的主文档，同一 URL 的新页面也不能被刷新', async () => {
  for (const event of [{ status: 'loading' }, { url: 'https://example.org/other' }, null]) {
    const p = await popup({ script: [{ frameId: 1, documentId: 'embed' }, { frameId: 0, documentId: 'first' }] });
    p.progress({ mode: 'error', errorCode: 'reload' });
    assert.equal(p.$('#resolve').hidden, false);
    const count = p.scripts.length;
    p.inspect = ({ target }) => {
      assert.deepEqual([...target.documentIds], ['first']);
      throw new Error('document replaced');
    };
    if (event) p.updated(7, event);
    p.$('#resolve').dispatchEvent(new Event('click'));
    await settle();
    assert.equal(p.reloaded, undefined);
    assert.equal(p.scripts.length, count + (event?.url ? 0 : 1));
    if (event?.status) assert.doesNotMatch(String(p.scripts.at(-1).func), /reload/);
    assert.equal(p.$('#resolve').hidden, true);
    assert.match(p.$('#status').textContent, /页面已变化/);
  }
  const other = await popup({ script: [{ frameId: 1, documentId: 'embed' }] });
  other.progress({ mode: 'error', errorCode: 'reload' });
  assert.equal(other.$('#resolve').hidden, true);
  assert.match(other.$('#status').textContent, /保存/);
});

test('仅嵌入文档变化时保留操作，同地址换主文档时拦截', async () => {
  const p = await popup({ script: [{ frameId: 0, documentId: 'first' }] });
  p.inspect = () => [{ frameId: 0, documentId: 'first', result: true }];
  for (const status of ['loading', 'complete', 'loading']) {
    await p.updated(7, { status });
    assert.equal(p.$('#primary').disabled, false);
    assert.doesNotMatch(p.$('#status').textContent, /页面已变化/);
  }
  p.inspect = () => { throw Error('document replaced'); };
  await p.updated(7, { status: 'complete' });
  assert.equal(p.$('#primary').disabled, true);
  assert.match(p.$('#status').textContent, /页面已变化/);
});

test('YouTube 仅在失联时取一次当前主文档，导航后丢弃迟到的探测结果', async () => {
  for (const changed of [true, false]) {
    const gate = deferred();
    const p = await popup({ url: 'https://www.youtube.com/watch?v=fixture', status: () => ({ mode: 'idle', captions: false }) });
    assert.equal(p.scripts.length, 0);
    p.inspect = () => gate.promise;
    p.progress({ mode: 'error', errorCode: 'reload' });
    p.progress({ mode: 'error', errorCode: 'reload' });
    assert.equal(p.scripts.length, 1);
    assert.equal(p.$('#resolve').hidden, true);
    if (changed) p.updated(7, { status: 'loading' });
    gate.resolve([{ frameId: 0, documentId: 'old', result: true }]);
    await settle();
    assert.equal(p.$('#resolve').hidden, changed);
    assert.equal(p.reloaded, undefined);
  }
});

test('额度不足时字幕和网页保留诊断入口，均显示额度提示', async () => {
  const p = await popup({ script: [{ frameId: 0, result: 'video' }] });
  p.captions('payment');
  assert.match(p.$('#caption-hint').textContent, /额度/);
  assert.equal(p.$('#caption-service').hidden, false);
  p.progress({ mode: 'error', errorCode: 'payment', failed: 2, target: 'ja' });
  assert.match(p.$('#status').textContent, /额度/);
  assert.equal(p.$('#caption-service').hidden, true);
  assert.equal(p.$('#action').textContent, '检查翻译服务');
  assert.equal(p.$('#resolve').textContent, '重试失败的 2 段');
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
  p.expire(7999);
  await settle();
  assert.equal(button.disabled, true);
  p.expire(8000);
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
  assert.equal(p.commands.length, 1);
  p.$('#primary').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(p.commands[1].target, 'fr');
  assert.ok(!p.commands[1].retryOnly);
});

test('完成范围和错误码同时支持中英文，旧操作迟到不覆盖新状态', async () => {
  for (const language of ['en','zh-CN']) {
    const p = await popup({language});
    p.progress({ operationId: 101, mode:'translated', completion:'visible', message:'other words' });
    assert.equal(p.$('#host').textContent, language === 'en' ? 'Visible text translated' : '当前内容已翻译');
    p.progress({ operationId: 102, mode:'error', errorCode:'timeout', error:'401 private message' });
    p.progress({ operationId: 101, mode:'translated', completion:'none' });
    assert.match(p.$('#status').textContent, language === 'en' ? /timed out/ : /超时/);
    assert.doesNotMatch(p.$('#status').textContent, /401|private/);
  }
});

test('仅对可复核选区提供单段重译，不转发选择的文字', async () => {
  const p = await popup({ status: () => ({ mode: 'translated', operationId: 22, selectedParagraph: true }) });
  const button = p.$('#refresh-selection');
  assert.equal(button.hidden, false);
  button.dispatchEvent(new Event('click'));
  await settle();
  const request = p.commands.find(m => m.type === 'VERSO_REFRESH_SELECTION');
  assert.deepEqual({ ...request }, { type: 'VERSO_REFRESH_SELECTION', tabId: 7, operationId: 22 });
  assert.equal(p.closed, true);
  p.progress({ mode: 'translated' });
  assert.equal(button.hidden, true);
});

test('普通播放器默认只在本页使用，拒绝记忆不关闭正在翻译的字幕，同意后仅申请当前主机', async () => {
  const origin = 'https://media.example:8443';
  const script = [{ frameId: 0, result: { kind: 'video', origin, status: { enabled: true, code: 'detecting' } } }];
  const p = await popup({ script, url: origin + '/watch/1' });
  const remember = p.$('#remember-captions');
  assert.deepEqual(p.access, []);
  assert.equal(p.$('#captions').checked, true);
  assert.equal(p.$('#remember-row').hidden, false);
  assert.equal(remember.checked, false);
  assert.match(p.$('#caption-hint').textContent, /正在检测/);
  p.captions('active', true, 0, 8);
  assert.doesNotMatch(p.$('#caption-hint').textContent, /已生效/);
  p.captions('unreadable');
  assert.match(p.$('#caption-hint').textContent, /读不到/);
  remember.checked = true;
  remember.dispatchEvent(new Event('change'));
  await settle();
  assert.deepEqual(p.access, [['https://media.example/*']]);
  assert.equal(remember.checked, false);
  assert.equal(p.$('#captions').checked, true);
  assert.equal(p.commands.length, 0);
  assert.match(p.$('#caption-hint').textContent, /未授权/);
  p.granted = true;
  remember.checked = true;
  remember.dispatchEvent(new Event('change'));
  await settle();
  assert.equal(remember.checked, true);
  assert.deepEqual(structuredClone(p.commands[0]), {
    type: 'VERSO_REMEMBER_CAPTIONS', tabId: 7, site: origin, enabled: true, remember: true, embeds: []
  });
  p.captions('active');
  assert.match(p.$('#caption-hint').textContent, /已生效/);
  const privatePopup = await popup({ script, url: origin + '/watch/1', incognito: true });
  assert.equal(privatePopup.$('#remember-row').hidden, true);
});

test('跨窗口更改字幕记忆立即同步，较早的视频探测和保存回执不能恢复已忘记的记录', async () => {
  const site = 'https://example.org';
  const script = deferred();
  const p = await popup({ script: script.promise });
  const remember = p.$('#remember-captions'), hint = p.$('#remember-hint');
  const saved = { [site]: { enabled: true, embeds: ['https://player.example:8443', 'bad data'] } };
  const update = newValue => p.changed({ captionSites: { newValue } }, 'local');
  update(saved);
  script.resolve([{ frameId: 0, result: { origin: site, kind: 'video', status: { enabled: true, code: 'active' } } }]);
  await settle();
  assert.equal(remember.checked, true);
  assert.match(hint.textContent, /player.example:8443/);
  assert.doesNotMatch(hint.textContent, /bad data/);
  update({});
  assert.equal(remember.checked, false);
  assert.doesNotMatch(hint.textContent, /player.example/);
  assert.equal(p.access.length + p.commands.length, 0);
  const ack = deferred();
  p.granted = true;
  p.reply = ack.promise;
  remember.checked = true;
  remember.dispatchEvent(new Event('change'));
  await settle();
  update(saved);
  update({});
  ack.resolve({ ok: true });
  await settle();
  assert.equal(remember.checked, false);
  assert.equal(p.commands.length, 1);
});

test('跨站嵌入未授权时只提供对应来源的授权按钮，授权后明确展示记忆范围', async () => {
  const embed = 'https://sub.video.example';
  const script = [{ frameId: 0, result: { origin: 'https://example.org', kind: '', embeds: [embed] } }];
  const p = await popup({ script, language: 'en' });
  assert.equal(p.$('#subtitle-row').hidden, false);
  assert.equal(p.$('#captions').disabled, true);
  assert.match(p.$('#caption-hint').textContent, /Cannot access/);
  assert.match(p.$('#access-player').textContent, /sub\.video\.example/);
  p.$('#access-player').dispatchEvent(new Event('click'));
  await settle();
  assert.deepEqual(p.access, [[embed + '/*']]);
  assert.equal(p.commands.length, 0);
  p.granted = true;
  script.push({ frameId: 2, result: { origin: embed, kind: 'video', connected: true, status: { enabled: false, code: 'off' } } });
  p.$('#access-player').dispatchEvent(new Event('click'));
  await settle();
  assert.ok(p.$('#access-player').hidden);
  assert.equal(p.$('#captions').disabled, false);
  assert.match(p.$('#remember-hint').textContent, /sub\.video\.example/);
  assert.equal(p.commands.length, 0);
});

test('识别到视频但页面脚本连接失败时，不能显示已生效', async () => {
  const p = await popup({ script: [{ frameId: 0, result: { kind: 'video', connected: false } }] });
  assert.match(p.$('#caption-hint').textContent, /未能连接到播放器/);
  p.captions('waiting');
  assert.match(p.$('#caption-hint').textContent, /等待视频播放/);
  p.captions('failed');
  assert.match(p.$('#caption-hint').textContent, /翻译失败/);
});

function toggleUsage(p, open = true) {
  const details = p.$('#usage');
  details.open = open;
  details.dispatchEvent(new Event('toggle'));
}
const mainCount = (total, sourceChars, nearby = total) => [{
  frameId: 0, documentId: 'main', result: { total, sourceChars, nearby, nearbyChars: sourceChars, embeds: 0 }
}];

test('只在展开用量详情后统计，只用分段助手，汇总已授权的文档，不启动翻译或索取权限', async () => {
  const p = await popup();
  assert.equal(p.scripts.length, 1);
  assert.match(p.scripts[0].files.join(), /video-probe/);
  const docs = [{ frameId: 0, documentId: 'main' }, { frameId: 3, documentId: 'child' }];
  p.inspect = request => request.files ? docs : [
    { ...docs[0], result: { total: 1200, sourceChars: 13500, nearby: 3, nearbyChars: 90, embeds: 2 } },
    { ...docs[1], result: { total: 2, sourceChars: 31, nearby: 1, nearbyChars: 11, embeds: 0 } }
  ];
  toggleUsage(p);
  assert.equal(p.$('#primary').disabled, false);
  assert.match(p.$('#usage-summary').textContent, /本机统计/);
  await settle();
  assert.deepEqual([...p.scripts[1].files], ['content/segments.js']);
  assert.equal(p.scripts[1].target.allFrames, true);
  assert.deepEqual([...p.scripts[2].target.documentIds], ['main', 'child']);
  assert.deepEqual([...p.scripts[2].args], ['zh-CN']);
  assert.equal(p.$('#usage-summary').textContent, '已发现 1,202 段 · 原文 13,531 个字符');
  assert.match(p.$('#usage-scope').textContent, /附近约 4 段.*101 个字符.*含 1 个.*部分内容未计入/);
  assert.match(p.$('#usage-note').textContent, /本机.*加载.*缓存.*重试/);
  assert.deepEqual([p.commands, p.access], [[], []]);
  p.$('#lazy').checked = false;
  p.$('#lazy').dispatchEvent(new Event('change'));
  await settle();
  assert.match(p.$('#usage-scope').textContent, /整页模式/);
  assert.equal(p.scripts.length, 3, 'scope changes reuse the same count');
  p.inspect = () => mainCount(1, 6);
  p.$('#usage-refresh').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(p.$('#usage-summary').textContent, '已发现 1 段 · 原文 6 个字符');
  assert.equal(p.$('#primary').disabled, false);
  assert.deepEqual([p.commands, p.access], [[], []]);
});

test('嵌入页暂时无法获取视口时显示完整总量，省略可能误导的附近计数', async () => {
  const p = await popup();
  const docs = [{ frameId: 0, documentId: 'main' }, { frameId: 3, documentId: 'child' }];
  p.inspect = request => request.files ? docs : [
    { ...docs[0], result: { total: 1, sourceChars: 10, nearby: 1, nearbyChars: 10, embeds: 1 } },
    { ...docs[1], result: { total: 1, sourceChars: 20, nearby: 0, nearbyChars: 0, embeds: 0, nearbyUnknown: true } }
  ];
  toggleUsage(p);
  await settle();
  assert.equal(p.$('#usage-summary').textContent, '已发现 2 段 · 原文 30 个字符');
  assert.match(p.$('#usage-scope').textContent, /随滚动翻译附近段落.*含 1 个/);
  assert.doesNotMatch(p.$('#usage-scope').textContent, /附近约|部分内容未计入/);
  assert.deepEqual([p.commands, p.access], [[], []]);
});

test('在途统计不拦截翻译，活动页只读进度，切换原文、失联和迟到的统计不会覆盖新结果', async () => {
  const p = await popup({ language: 'en' });
  const wait = deferred();
  p.inspect = request => request.files ? mainCount(0, 0) : wait.promise;
  toggleUsage(p);
  await settle();
  assert.equal(p.$('#primary').disabled, false);
  assert.equal(p.$('#usage-summary').textContent, 'Counting on this device…');
  p.$('#primary').dispatchEvent(new Event('click'));
  assert.equal(p.commands[0].type, 'VERSO_START');
  const progress = { mode: 'translating', operationId: 43, target: 'zh-CN', scope: 'lazy',
    total: 15, completed: 6, queued: 5, failed: 1, sourceChars: 1234, includedFrames: 2 };
  p.progress(progress);
  wait.resolve(mainCount(100, 900));
  await settle();
  assert.equal(p.$('#usage-summary').textContent, '15 sections found · 1,234 source characters');
  assert.equal(p.$('#usage-progress').textContent, '6 done · 5 queued · 3 in progress · 1 failed');
  assert.match(p.$('#usage-scope').textContent, /scroll.*2 accessible embedded pages/);
  assert.equal(p.$('#usage-refresh').hidden, true);
  p.progress({ ...progress, total: 16, completed: 9, sourceChars: 1300 });
  assert.equal(p.$('#usage-progress').textContent, '9 done · 5 queued · 1 in progress · 1 failed');
  p.progress({ ...progress, mode: 'original' });
  assert.doesNotMatch(p.$('#usage-progress').textContent, /queued|in progress/);
  assert.match(p.$('#usage-scope').textContent, /last translation/);
  toggleUsage(p, false);
  toggleUsage(p);
  p.progress({ ...progress, needsRefresh: true });
  assert.equal(p.$('#usage').hidden, true);
  assert.equal(p.scripts.length, 3);
});

test('预览切换目标语言、关闭、导航和超时都会丢弃旧结果，错误不泄露页面信息', async () => {
  const p = await popup();
  const reads = [];
  p.inspect = request => {
    if (request.files) return mainCount(0, 0);
    const wait = deferred();
    reads.push(wait);
    return wait.promise;
  };
  toggleUsage(p);
  await settle();
  p.$('#target').value = 'ja';
  p.$('#target').dispatchEvent(new Event('change'));
  await settle();
  assert.equal(reads.length, 2);
  assert.deepEqual([...p.scripts.at(-1).args], ['ja']);
  reads[1].resolve(mainCount(7, 81));
  reads[0].resolve(mainCount(99, 999));
  await settle();
  assert.match(p.$('#usage-summary').textContent, /7 段.*81/);
  p.$('#usage-refresh').dispatchEvent(new Event('click'));
  await settle();
  toggleUsage(p, false);
  const closed = p.$('#usage-summary').textContent;
  reads[2].resolve(mainCount(8, 82));
  await settle();
  assert.equal(p.$('#usage-summary').textContent, closed);
  for (const event of ['timeout', 'failed', 'navigate']) {
    const inspect = p.inspect;
    if (event === 'failed') p.inspect = () => { throw Error('https://private.invalid'); };
    toggleUsage(p);
    await settle();
    if (event === 'navigate') p.updated(7, { status: 'loading' });
    if (event === 'timeout') p.expire(3000);
    await settle();
    if (event !== 'failed') reads.at(-1).resolve(mainCount(8, 82));
    await settle();
    assert.equal(p.$('#usage-summary').textContent, '暂时无法统计，请重试。');
    assert.equal(p.$('#usage-refresh').hidden, event === 'navigate');
    assert.equal(p.$('#primary').disabled, event === 'navigate');
    toggleUsage(p, false);
    p.inspect = inspect;
  }
  assert.deepEqual([p.commands, p.access], [[], []]);
});

test('计数使用原文分段与权限规则，不读取输入值，不产生译文，长页可让出主线程', async () => {
  const text = data => ({ nodeType: 3, data, isConnected: true });
  const el = (localName, attrs = {}, ...children) => {
    const node = {
      localName, nodeType: 1, childNodes: children, firstChild: children[0], isConnected: true,
      hidden: !!attrs.hidden, type: attrs.type, matches: () => false, hasAttribute: name => name in attrs,
      getAttribute(name) {
        if (name === 'value' && (attrs.name || attrs.type === 'password')) throw Error('private input');
        return attrs[name] ?? null;
      },
      checkVisibility: () => !attrs.invisible,
      getBoundingClientRect: () => ({ top: attrs.far ? 5000 : 10, bottom: 8000, left: 0, right: 50 })
    };
    for (const child of children) child.parentElement = node;
    return node;
  };
  const title = el('title', {}, text('Article'));
  const shadow = el('div');
  shadow.shadowRoot = { childNodes: [el('p', {}, text('Shadow'))] };
  const body = el('body', {},
    el('p', { title: 'Heading' }, text('3'), text(' Welcome '), el('b', {}, text('friend')), el('code', {}, text('x')), text('😀')),
    el('input', { type: 'password', placeholder: 'Search', value: 'private' }),
    el('input', { type: 'submit', name: 'submit', value: 'private' }),
    el('textarea', {}, text('private')),
    el('div', { contenteditable: 'true' }, text('private')),
    el('p', { hidden: true }, text('private')),
    el('p', { 'aria-hidden': 'true' }, text('private')),
    el('p', {}, text('Skipped'), el('span', { invisible: true }, text('private'))),
    el('verso-tr', {}, text('Translated')),
    el('details', {}, text('collapsed')),
    el('pre', {}, text('private')),
    el('div', {}, text('中文')),
    el('div', {}, text('https://example.org/')),
    el('footer', { far: true }, text('Far')), shadow,
    ...Array.from({ length: 410 }, () => el('span'))
  );
  let yields = 0;
  const ctx = vm.createContext({
    document: { body, documentElement: el('html'), querySelector: () => title },
    innerHeight: 640, innerWidth: 320, window: { length: 2 }, performance, getComputedStyle: () => ({ display: 'none' }),
    scheduler: { async yield() { yields++; } }
  });
  ctx.top = ctx.window;
  vm.runInContext(fs.readFileSync(require.resolve('../extension/content/segments.js'), 'utf8'), ctx);
  const estimate = ctx.VersoSegments.estimate;
  const count = await estimate('zh-CN');
  assert.ok(yields > 0);
  assert.deepEqual({ ...count }, { total: 6, sourceChars: 7 + 7 + 16 + 6 + 3 + 6, nearby: 5, nearbyChars: 42, partial: false, embeds: 2 });
  assert.equal((await estimate('ja')).sourceChars, count.sourceChars + 2);
  ctx.top = {};
  let disconnected = 0;
  ctx.IntersectionObserver = class {
    observe() {}
    disconnect() { disconnected++; }
  };
  ctx.setTimeout = fn => queueMicrotask(fn);
  ctx.clearTimeout = () => {};
  const embedded = await estimate('zh-CN');
  assert.equal(embedded.nearbyUnknown, true);
  assert.equal(embedded.total, count.total);
  assert.equal(disconnected, 1);
  ctx.scheduler.yield = async () => { ctx.__verso = { status: () => ({ mode: 'translating' }) }; };
  assert.deepEqual({ ...await estimate('zh-CN') }, { active: true });
  ctx.__verso = { needsRefresh: true };
  assert.deepEqual({ ...await estimate('zh-CN') }, { active: true });
});

test('旧网页先提示保留输入，确认前不翻译，换成同网址的另一文档后拒绝刷新', async () => {
  let doc = 'first';
  const p = await popup({ status: () => ({ mode: 'idle', needsRefresh: true, refreshDocument: doc }) });
  assert.match(p.$('#status').textContent, /保存.*刷新/);
  assert.equal(p.$('#resolve').textContent, '我已保存，刷新网页');
  assert.equal(p.$('#primary').disabled, true);
  assert.equal(p.$('#usage').hidden, true);
  assert.equal(p.commands.length, 0);
  doc = 'second';
  const count = p.scripts.length;
  p.$('#resolve').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(p.scripts.length, count);
  assert.equal(p.reloaded, undefined);
  assert.match(p.$('#status').textContent, /页面已变化/);
  assert.equal(p.$('#resolve').hidden, true);
});

test('旧页只可刷新确认过的主文档，无法确认文档时只显示保存提示', async () => {
  const p = await popup({ status: () => ({ mode: 'idle', needsRefresh: true, refreshDocument: 'doc' }) });
  let called = 0;
  p.inspect = request => {
    assert.deepEqual([...request.target.documentIds], ['doc']);
    assert.equal(request.target.tabId, 7);
    assert.equal(request.args[0], 'https://example.org/');
    called++;
    return [{ result: true }];
  };
  p.$('#resolve').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(called, 1);
  assert.equal(p.closed, true);
  assert.equal(p.reloaded, undefined);
  const other = await popup({ language: 'en', status: () => ({ mode: 'idle', needsRefresh: true }) });
  assert.match(other.$('#status').textContent, /Save your work/);
  assert.equal(other.$('#resolve').hidden, true);
});

test('已配置连接的故障入口直接打开诊断，首次配置和选择模型仍进入服务页', async () => {
  for (const [key, error, target, diagnostic] of [['', '', '#primary', false], ['test', 'auth401', '#primary', true], ['test', '', '#engine', false]]) {
    const p = await popup({ aiKey: key, status: () => ({ mode: error ? 'error' : 'idle', errorCode: error, failed: +!!error }) });
    p.$(target).dispatchEvent(new Event('click'));
    await settle();
    assert.equal(p.commands[0].type, 'VERSO_OPEN_SETTINGS');
    assert.equal(!!p.commands[0].diagnostics, diagnostic);
  }
});
