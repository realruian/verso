const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { setImmediate: settle } = require('node:timers/promises');

// 仅模拟设置页需要的事件和弹窗生命周期，不访问网络。
class Control extends EventTarget {
  value = '';
  classList = { add() {}, remove() {}, toggle() {} };
  append() {}
  replaceChildren() {}
  setAttribute() {}
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
}

async function setup(request = async () => true, duringRead) {
  const controls = new Map();
  function $(selector) {
    if (!controls.has(selector)) controls.set(selector, new Control());
    return controls.get(selector);
  }
  const storage = {}, tests = [], writes = [], listeners = [];
  let iconUpdates = 0;
  function change(values, area = 'local') {
    const changes = {};
    for (const [key, value] of Object.entries(values)) {
      changes[key] = value === undefined ? {} : { newValue: value };
      if (area !== 'local') continue;
      if (value === undefined) delete storage[key];
      else storage[key] = value;
    }
    for (const listener of listeners) listener(changes, area);
  }
  const chrome = {
    commands: { getAll: async () => [] },
    permissions: { contains: async () => false, request },
    storage: {
      onChanged: { addListener: listener => listeners.push(listener) },
      local: {
        async get() {
          const snapshot = { ...storage };
          duringRead?.(change);
          duringRead = null;
          return snapshot;
        },
        async set(values) { writes.push(values); change(values); }
      }
    },
    runtime: { async sendMessage(message) { tests.push(message); return { ms: 100 }; } }
  };
  const context = {
    chrome, URL, updateServiceIcons() { iconUpdates++; }, Option: class {},
    document: Object.assign(new EventTarget(), { querySelector: $ }),
    setTimeout() {}, clearTimeout() {}
  };
  context.self = context;
  vm.createContext(context);
  for (const file of ['shared/languages.js', 'options/options.js']) {
    vm.runInContext(fs.readFileSync(require.resolve('../extension/' + file), 'utf8'), context, { filename: file });
  }
  await settle();
  async function fire(selector, event = 'click', value) {
    if (value !== undefined) $(selector).value = value;
    $(selector).dispatchEvent(new Event(event, { cancelable: true }));
    await settle();
  }
  return { $, fire, storage, tests, change, writes, icons: () => iconUpdates, settings: context.OpenTranslate.settings,
    local: chrome.storage.local };
}

test('Google 补译默认关闭，只保存用户选择，外部变更同步，保存失败恢复原状态', async () => {
  const { $, fire, settings, change, storage, writes, local } = await setup();
  const toggle = $('#google-fallback');
  assert.equal((await settings()).googleFallback, false);
  assert.equal(toggle.checked, false);
  assert.equal(writes.length, 0);
  toggle.checked = true;
  await fire('#google-fallback', 'change');
  assert.deepEqual(storage, { googleFallback: true });
  assert.equal(writes.length, 1);
  local.set = async () => { throw new Error('unavailable'); };
  toggle.checked = false;
  await fire('#google-fallback', 'change');
  assert.equal(toggle.checked, true);
  assert.equal(toggle.disabled, false);
  assert.match($('#saved').textContent, /保存失败/);
  change({ googleFallback: undefined });
  assert.equal(toggle.checked, false);
  assert.equal(writes.length, 1);
});

test('首次使用提示填写自己的密钥，空密钥不测试连接', async () => {
  const { $, fire, storage, settings, tests } = await setup();
  assert.equal((await settings()).aiKey, '');
  assert.match($('#connection-state').textContent, /API Key/);
  await fire('#manage');
  assert.equal($('#ai-key').value, '');
  await fire('#test');
  assert.match($('#test-result').textContent, /API Key/);
  assert.equal(tests.length, 0);
  assert.deepEqual(storage, {});
});

test('设置页同步弹窗和网页的阅读偏好，保留草稿，不回写或重复更新服务图标', async () => {
  const { $, fire, change, writes, icons } = await setup();
  await fire('#glossary', 'input', '未保存的术语');
  await fire('#ai-custom', 'input', 'draft-model');
  await fire('#manage');
  await fire('#ai-base', 'input', 'https://example.invalid/v1');
  await fire('#ai-key', 'input', 'draft-key');
  const initial = icons();
  change({ target: 'fr', display: 'replace', scope: 'full', engine: 'ai', subtitleEngine: 'google' });
  assert.equal($('#target').value, 'fr');
  assert.equal($('#display').value, 'replace');
  assert.equal($('#lazy').checked, false);
  assert.equal($('#engine').value, 'ai');
  assert.equal($('#subtitle-engine').value, 'google');
  assert.equal(icons(), initial + 1);
  change({ target: 'de', glossary: '别处保存的术语', aiModel: 'other', aiKey: 'other', aiBase: 'https://other.invalid' });
  assert.equal($('#target').value, 'de');
  assert.equal($('#glossary').value, '未保存的术语');
  assert.equal($('#ai-custom').value, 'draft-model');
  assert.equal($('#ai-base').value, 'https://example.invalid/v1');
  assert.equal($('#ai-key').value, 'draft-key');
  assert.equal(icons(), initial + 1);
  assert.equal(writes.length, 0);
  await fire('#cancel-connection');
  await fire('#engine', 'change', 'google');
  assert.equal(writes.length, 1);
  assert.equal(icons(), initial + 1);
});

test('初次读取时收到的新值优先，忽略其他存储区，删除偏好后恢复默认值', async () => {
  const { $, change, writes } = await setup(undefined, notify => notify({ target: 'ja', scope: 'full' }));
  assert.equal($('#target').value, 'ja');
  assert.equal($('#lazy').checked, false);
  assert.equal($('#display').value, 'bilingual');
  change({ target: 'de', scope: 'lazy' }, 'sync');
  assert.equal($('#target').value, 'ja');
  assert.equal($('#lazy').checked, false);
  change({ target: undefined, scope: undefined });
  assert.equal($('#target').value, 'zh-CN');
  assert.equal($('#lazy').checked, true);
  assert.equal(writes.length, 0);
});

test('密钥只在管理窗口打开时填入，取消和 Esc 都清空输入且不保存', async () => {
  const { $, fire, storage, tests } = await setup();
  storage.aiKey = 'fake-saved';
  assert.equal($('#ai-key').value, '');
  for (const [selector, event] of [['#cancel-connection', 'click'], ['#connection', 'cancel']]) {
    await fire('#manage');
    assert.equal($('#ai-key').value, 'fake-saved');
    await fire('#reveal');
    assert.equal($('#ai-key').type, 'text');
    await fire('#ai-key', 'input', 'draft');
    await fire(selector, event);
    assert.equal($('#connection').open, false);
    assert.equal($('#ai-key').value, '');
    assert.equal($('#ai-key').type, 'password');
    assert.equal($('#ai-base').value, '');
  }
  assert.deepEqual(storage, { aiKey: 'fake-saved' });
  assert.equal(tests.length, 0);
});

test('同源路径变化保留用户密钥，更换服务清空旧密钥，允许留空保存', async () => {
  const { $, fire, storage, tests } = await setup();
  storage.aiKey = 'fake-saved';
  await fire('#manage');
  await fire('#ai-base', 'input', 'https://aihubmix.com/v2');
  assert.equal($('#ai-key').value, 'fake-saved');
  await fire('#ai-base', 'input', 'https://example.invalid/v1');
  assert.equal($('#ai-key').value, '');
  await fire('#test');
  assert.equal(tests.length, 0);
  await fire('#save-connection');
  assert.deepEqual(storage, { aiBase: 'https://example.invalid/v1', aiKey: '' });
  await fire('#manage');
  assert.equal($('#ai-key').value, '');
});

test('测试连接只使用草稿，保存后才写入新服务和密钥，也不重复测试', async () => {
  const { $, fire, storage, tests } = await setup();
  await fire('#manage');
  await fire('#ai-base', 'input', 'https://example.invalid/v1');
  await fire('#ai-key', 'input', 'fake-new');
  await fire('#test');
  assert.equal(tests[0].type, 'OT_TEST_AI');
  assert.equal(tests[0].config.aiBase, 'https://example.invalid/v1');
  assert.equal(tests[0].config.aiKey, 'fake-new');
  assert.deepEqual(storage, {});
  assert.equal($('#connection').open, true);
  await fire('#save-connection');
  assert.deepEqual(storage, { aiBase: 'https://example.invalid/v1', aiKey: 'fake-new' });
  assert.equal(tests.length, 1);
  assert.equal($('#connection').open, false);
  assert.equal($('#ai-key').value, '');
});

test('拒绝访问新服务后无法测试或保存', async () => {
  const { $, fire, storage, tests } = await setup(async () => false);
  await fire('#manage');
  await fire('#ai-base', 'input', 'https://example.invalid/v1');
  await fire('#ai-key', 'input', 'fake-new');
  await fire('#test');
  await fire('#save-connection');
  assert.equal(tests.length, 0);
  assert.deepEqual(storage, {});
  assert.equal($('#connection').open, true);
  assert.match($('#test-result').textContent, /权限/);
});

test('等待授权时关闭管理窗口，迟到的授权结果不会保存草稿', async () => {
  let grant;
  const { fire, storage } = await setup(() => new Promise(resolve => { grant = resolve; }));
  await fire('#manage');
  await fire('#ai-base', 'input', 'https://example.invalid/v1');
  await fire('#ai-key', 'input', 'fake-new');
  await fire('#save-connection');
  await fire('#connection', 'cancel');
  grant(true);
  await settle();
  assert.deepEqual(storage, {});
});

test('远程明文、带账号或查询参数的地址不能测试或保存，本机可用 HTTP', async () => {
  const { $, fire, storage, tests } = await setup();
  await fire('#manage');
  await fire('#ai-key', 'input', 'test');
  for (const url of ['', 'http://example.invalid/v1', 'https://user:pass@example.invalid', 'https://example.invalid/?x=1', 'https://example.invalid/#']) {
    await fire('#ai-base', 'input', url);
    await fire('#test');
    await fire('#save-connection');
    assert.match($('#test-result').textContent, /HTTPS/);
  }
  assert.deepEqual(storage, {});
  assert.equal(tests.length, 0);
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    await fire('#ai-base', 'input', `http://${host}:8000/v1`);
    await fire('#test');
    assert.equal(tests.at(-1)?.config.aiBase, `http://${host}:8000/v1`);
  }
});

test('更换端口会清空原服务密钥，重新粘贴旧密钥也不会提交', async () => {
  const { $, fire, storage, tests, writes } = await setup();
  storage.aiKey = 'fake-saved';
  await fire('#manage');
  await fire('#ai-base', 'input', 'https://aihubmix.com:8443/v1');
  assert.equal($('#ai-key').value, '');
  for (const id of ['#test', '#save-connection']) {
    await fire('#ai-key', 'input', storage.aiKey);
    await fire(id);
    assert.equal($('#ai-key').value, '');
  }
  assert.equal(tests.length, 0);
  assert.equal(writes.length, 0);
});
