const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { setImmediate: settle } = require('node:timers/promises');

// 仅模拟设置页需要的事件和弹窗生命周期，不访问网络。
class Control extends EventTarget {
  value = '';
  dataset = {};
  children = [];
  classList = Object.assign(new Set(), {
    contains(name) { return this.has(name); },
    remove(name) { this.delete(name); },
    toggle(name, on) { if (on) this.add(name); else this.delete(name); }
  });
  append(...args) {
    this.children.push(...args);
    for (const child of args) if (child instanceof Control) child.parentElement = this;
  }
  focus() {}
  remove() {
    const { children } = this.parentElement;
    children.splice(children.indexOf(this), 1);
  }
  click() { this.dispatchEvent(new Event('click')); }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  setAttribute() {}
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
}

async function setup(request = async () => true, duringRead, session) {
  const controls = new Map();
  function $(selector) {
    if (!controls.has(selector)) controls.set(selector, new Control());
    return controls.get(selector);
  }
  const storage = {}, tests = [], writes = [], listeners = [], timers = new Map();
  async function elapse(delay) {
    for (const [fn, ms] of [...timers]) if (ms <= delay && timers.delete(fn)) await fn();
    await settle();
  }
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
      session,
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
  let reloads = 0, exported;
  const context = {
    chrome, Blob, URL: class extends URL {
      static createObjectURL(blob) { exported = blob; return 'blob:mock'; }
    },
    updateServiceIcons() { iconUpdates++; }, serviceIcon: id => id, VersoIcon: () => new Control(),
    Option: class {}, location: { reload() { reloads++; } },
    document: Object.assign(new EventTarget(), { querySelector: $, createElement: () => new Control() }),
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; }, clearTimeout(fn) { timers.delete(fn); }
  };
  context.self = context;
  vm.createContext(context);
  for (const file of ['shared/languages.js', 'shared/glossary.js', 'shared/appearance.js', 'options/options-i18n.js',
    'options/options.js', 'options/config.js', 'options/speed.js']) {
    vm.runInContext(fs.readFileSync(require.resolve('../extension/' + file), 'utf8'), context, { filename: file });
  }
  await settle();
  async function fire(selector, event = 'click', value) {
    if (value !== undefined) $(selector).value = value;
    $(selector).dispatchEvent(new Event(event, { cancelable: true }));
    await settle();
  }
  async function exportSettings() {
    await fire('#export-settings');
    return JSON.parse(await exported.text());
  }
  async function importSettings(data) {
    $('#config-file').files = [new Blob([JSON.stringify(data)])];
    await fire('#config-file', 'change');
  }
  return { $, fire, storage, tests, change, writes, icons: () => iconUpdates, settings: context.Verso.settings,
    local: chrome.storage.local, runtime: chrome.runtime, languages: context.Verso, elapse, document: context.document,
    exportSettings, importSettings, reloads: () => reloads };
}

test('推荐译法默认开启，词条按需展示，切换或同步设置时保留自定义草稿', async () => {
  const { $, fire, settings, change, writes, local, languages } = await setup();
  const toggle = $('#recommended');
  assert.equal((await settings()).useRecommendedGlossary, true);
  assert.equal(toggle.checked, true);
  assert.equal(writes.length, 0);
  assert.equal($('#term-list').children.length, 0);
  $('#recommended-terms').open = true;
  await fire('#recommended-terms', 'toggle');
  await fire('#recommended-terms', 'toggle');
  const groups = Object.values(languages.recommendedTerms);
  assert.equal($('#term-list').children.length, groups.length);
  assert.ok($('#term-count').textContent.includes(String(groups.flat().length)));
  await fire('#glossary', 'input', 'Release Notes = 版本说明');
  toggle.checked = false;
  await fire('#recommended', 'change');
  assert.deepEqual({ ...writes[0] }, { useRecommendedGlossary: false });
  local.set = async () => { throw new Error('quota'); };
  toggle.checked = true;
  await fire('#recommended', 'change');
  assert.equal(toggle.checked, false);
  assert.equal(toggle.disabled, false);
  change({ useRecommendedGlossary: undefined });
  assert.equal(toggle.checked, true);
  assert.equal($('#glossary').value, 'Release Notes = 版本说明');
  assert.equal(writes.length, 1);
});

test('写入失败时选择框和滚动开关恢复到其他标签页最近保存的值', async () => {
  const { $, fire, change, local } = await setup();
  change({ scope: 'full', target: 'de', engine: 'ai' });
  local.set = async () => { throw new Error('unavailable'); };
  await fire('#target', 'change', 'en');
  $('#lazy').checked = true;
  await fire('#lazy', 'change');
  assert.equal($('#target').value, 'de');
  assert.equal($('#lazy').checked, false);
});

test('首次使用提示填写自己的密钥，空密钥不测试连接', async () => {
  const { $, fire, storage, settings, tests } = await setup();
  assert.equal((await settings()).aiKey, '');
  assert.equal($('#manage').textContent, '配置连接');
  assert.equal($('#speed-content').hidden, true);
  assert.equal($('#session-usage').hidden, true);
  assert.match($('#connection-state').textContent, /API Key/);
  await fire('#manage');
  assert.equal($('#ai-key').value, '');
  await fire('#test');
  await fire('#save-connection');
  assert.match($('#test-result').textContent, /API Key/);
  assert.equal(tests.length, 0);
  assert.deepEqual(storage, {});
});

test('中文候选词停顿、失焦、切换标签或请求导出时不写入拼音，确认后仅保存一次', async () => {
  const { $, fire, writes, document, elapse, storage } = await setup();
  await fire('#glossary', 'input', 'Release = ');
  await fire('#glossary', 'compositionstart');
  await fire('#glossary', 'input', 'Release = fa');
  await fire('#glossary', 'change');
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  await elapse(1000);
  await fire('#export-settings');
  assert.equal(writes.length, 0);
  assert.match($('#config-result').textContent, /导出失败/);
  document.hidden = false;
  await fire('#glossary', 'compositionend', 'Release = 发布');
  await fire('#glossary', 'input', 'Release = 发布');
  await elapse(599);
  assert.equal(writes.length, 0);
  await elapse(600);
  await fire('#glossary', 'change');
  assert.equal(writes.length, 1);
  assert.equal(storage.glossary, 'Release = 发布');
  await fire('#glossary', 'compositionstart');
  await fire('#glossary', 'input', 'Release = 发布ni');
  await fire('#glossary', 'compositionend', 'Release = 发布');
  await elapse(700);
  assert.equal(writes.length, 1);
});

test('只收到带 isComposing 标志的输入时也要等到最终文字才写入', async () => {
  const { $, fire, writes, elapse } = await setup();
  const field = $('#glossary');
  field.value = 'key = mi';
  field.dispatchEvent(Object.assign(new Event('input'), { isComposing: true }));
  await elapse(1000);
  await fire('#export-settings');
  assert.equal(writes.length, 0);
  await fire('#glossary', 'input', 'key = 密钥');
  await fire('#glossary', 'change');
  await elapse(1000);
  assert.deepEqual(writes.map(w => w.glossary), ['key = 密钥']);
});

test('术语保存尚未返回时撤销输入，失焦和导出不会漏存或重复写入', async () => {
  const { fire, change, local, storage, writes, exportSettings, elapse } = await setup();
  change({ glossary: 'A = 旧' });
  const set = local.set;
  let release;
  local.set = values => new Promise(done => { release = () => set(values).then(done); });
  await fire('#glossary', 'input', 'A = 新');
  await fire('#glossary', 'change');
  await fire('#glossary', 'input', 'A = 旧');
  await fire('#glossary', 'change');
  const exported = exportSettings();
  local.set = set;
  await release();
  assert.equal((await exported).preferences.glossary, 'A = 旧');
  await elapse(600);
  assert.equal(storage.glossary, 'A = 旧');
  assert.deepEqual(writes.map(w => w.glossary), ['A = 新', 'A = 旧']);
});

test('本机移除密钥不要求重新授权旧站点，保存失败可再次移除', async () => {
  let requests = 0;
  const { $, fire, change, local, storage } = await setup(async () => { requests++; return false; });
  change({ aiBase: 'https://provider.invalid/v1', aiKey: 'mock' });
  await fire('#manage');
  await fire('#ai-key', 'input', '');
  const set = local.set;
  local.set = async () => { throw new Error('quota'); };
  await fire('#save-connection');
  assert.equal(storage.aiKey, 'mock');
  assert.equal($('#test').disabled, true);
  assert.equal($('#save-connection').disabled, false);
  assert.equal($('#remove-warning').hidden, false);
  local.set = set;
  await fire('#save-connection');
  assert.equal(storage.aiKey, '');
  assert.equal(requests, 0);
});

test('清空已有密钥前显示风险和移除动作，重新输入或取消不触碰已保存连接', async () => {
  const { $, fire, change, writes, storage } = await setup();
  change({ aiKey: 'mock', aiBase: 'https://aihubmix.com/v1' });
  assert.equal($('#manage').textContent, '管理连接');
  assert.equal($('#provider-name').textContent, 'AIHubMix');
  assert.equal($('#speed-content').hidden, false);
  await fire('#manage');
  await fire('#ai-key', 'input', '   ');
  assert.equal($('#remove-warning').hidden, false);
  assert.match($('#remove-warning').textContent, /重新填写/);
  assert.equal($('#save-connection').textContent, '移除本机密钥');
  assert.equal($('#test').disabled, true);
  await fire('#ai-key', 'input', 'replacement');
  assert.equal($('#remove-warning').hidden, true);
  assert.equal($('#save-connection').textContent, '保存');
  assert.equal($('#test').disabled, false);
  await fire('#ai-key', 'input', '');
  await fire('#connection', 'cancel');
  assert.equal(storage.aiKey, 'mock');
  assert.equal(writes.length, 0);
  await fire('#manage');
  $('#ai-key').value = ''; // Simulate autofill without an input event.
  await fire('#save-connection');
  assert.equal(writes.length, 0);
  assert.equal($('#save-connection').textContent, '移除本机密钥');
  await fire('#save-connection');
  assert.equal(writes.length, 1);
  assert.equal(storage.aiKey, '');
  assert.equal($('#saved').textContent, '已移除本机密钥');
  assert.equal($('#manage').textContent, '配置连接');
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
  assert.equal(icons(), initial);
  change({ target: 'de', glossary: '别处保存的术语', aiModel: 'other', aiKey: 'other', aiBase: 'https://other.invalid' });
  assert.equal($('#target').value, 'de');
  assert.equal($('#glossary').value, '未保存的术语');
  assert.equal($('#ai-custom').value, 'draft-model');
  assert.equal($('#ai-base').value, 'https://example.invalid/v1');
  assert.equal($('#ai-key').value, 'draft-key');
  assert.equal(icons(), initial);
  assert.equal(writes.length, 0);
  await fire('#cancel-connection');
  await fire('#display', 'change', 'bilingual');
  assert.equal(writes.length, 1);
  assert.equal(icons(), initial);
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
  assert.equal($('#save-connection').textContent, '保存并移除密钥');
  assert.match($('#remove-warning').textContent, /旧密钥/);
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
  assert.equal(tests[0].type, 'VERSO_TEST_AI');
  assert.equal(tests[0].config.aiBase, 'https://example.invalid/v1');
  assert.equal(tests[0].config.aiKey, 'fake-new');
  assert.equal($('#test-result').textContent, '连接成功 · 100 ms');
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

test('配置只导出偏好，确认导入前明确字幕范围，保留本机连接', async () => {
  const { $, storage, exportSettings, importSettings, fire, writes, reloads } = await setup();
  Object.assign(storage, { aiKey: 'fake-key', aiBase: 'https://example.invalid/api', other: 'private',
    uiLanguage: 'en', googleFallback: true, subtitleEngine: 'ai', subtitleOn: true, scope: 'full', aiModel: 'acme/abc:v3',
    themeColor: '#123456', toolbarBackground: false, glossary: 'a = b', useRecommendedGlossary: false });
  const data = await exportSettings();
  assert.doesNotMatch(JSON.stringify(data), /fake-key|example.invalid|private|aiKey|aiBase/);
  assert.equal(data.preferences.glossary, 'a = b');
  assert.equal(data.preferences.useRecommendedGlossary, false);
  assert.doesNotMatch(JSON.stringify(data), /Release Notes|Visual Studio Code/);
  assert.equal(data.preferences.aiModel, 'acme/abc:v3');
  Object.assign(storage, { aiKey: 'new-key', glossary: '', uiLanguage: 'zh-CN' });
  await importSettings(data);
  assert.equal($('#confirm-config').open, true);
  assert.match($('#confirm-description').textContent, /YouTube/);
  await fire('#cancel-config');
  await fire('#apply-config');
  assert.equal(writes.length, 0);
  await importSettings(data);
  await fire('#apply-config');
  assert.equal(writes.length, 1);
  assert.deepEqual({ ...writes[0] }, { ...data.preferences, engine: 'ai', subtitleEngine: 'ai' });
  assert.equal(storage.aiKey, 'new-key');
  assert.equal(storage.glossary, 'a = b');
  assert.equal(storage.uiLanguage, 'en');
  assert.equal(reloads(), 1);
});

test('旧版导出的配置可直接导入并默认开启推荐译法', async () => {
  const { importSettings, exportSettings, fire, storage } = await setup();
  const data = await exportSettings();
  delete data.preferences.useRecommendedGlossary;
  data.preferences.glossary = 'GitHub = 保留';
  await importSettings(data);
  await fire('#apply-config');
  assert.equal(storage.useRecommendedGlossary, true);
  assert.equal(storage.glossary, 'GitHub = 保留');
});

test('拒绝未知字段、注入地址或密钥、无效枚举、版本和过大配置，始终不写入', async () => {
  const { $, exportSettings, importSettings, fire, writes } = await setup();
  const config = await exportSettings();
  const { preferences } = config;
  const invalid = [null, [], {}, { ...config, version: 2 }, { ...config, extra: true },
    ...[{ aiKey: 'test' }, { aiBase: 'https://example.invalid' }, { uiLanguage: 'fr' },
      { scope: true }, { glossary: null }, { subtitleOn: 1 }, { googleFallback: 'false' },
      { useRecommendedGlossary: 1 }, { useRecommendedGlossary: null },
      { themeColor: 'orange' }, { aiModel: '  ' }, { target: 'test' }, { engine: 'custom' },
      { toolbarTone: 'blue' }, { ['__proto__']: { value: true } }, { display: undefined }]
      .map(changes => ({ ...config, preferences: { ...preferences, ...changes } }))];
  for (const data of invalid) {
    await importSettings(data);
    assert.equal($('#config-result').hidden, false);
    assert.ok(!$('#confirm-config').open);
  }
  $('#config-file').files = [{ size: 11 * 1024 * 1024 }];
  await fire('#config-file', 'change');
  assert.match($('#config-result').textContent, /10 MB/);
  assert.equal(writes.length, 0);
});

test('恢复默认先确认，失败可以重试，重置偏好和术语，保留本机连接和其他数据', async () => {
  const { $, storage, local, fire, writes, reloads } = await setup();
  Object.assign(storage, { aiBase: 'https://example.invalid', aiKey: 'fake', engine: 'ai',
    other: 'local', glossary: 'x = y', useRecommendedGlossary: false, toolbarTone: 'light', themeColor: '#222222', subtitleOn: true });
  await fire('#reset-settings');
  assert.equal(writes.length, 0);
  const set = local.set;
  local.set = async () => { throw new Error('quota'); };
  await fire('#apply-config');
  assert.equal($('#confirm-error').hidden, false);
  assert.equal($('#confirm-config').open, true);
  assert.equal(reloads(), 0);
  local.set = set;
  await fire('#apply-config');
  assert.equal(storage.engine, 'ai');
  assert.equal(storage.toolbarTone, 'auto');
  assert.equal(storage.themeColor, '#0285FF');
  assert.equal(storage.subtitleOn, false);
  assert.equal(storage.glossary, '');
  assert.equal(storage.useRecommendedGlossary, true);
  assert.equal(storage.aiKey, 'fake');
  assert.equal(storage.aiBase, 'https://example.invalid');
  assert.equal(storage.other, 'local');
  assert.equal(reloads(), 1);
});

test('手动测速支持所有预设和自定义模型，不切换模型或发送术语', async () => {
  const { $, storage, tests, writes, languages, fire } = await setup();
  const rows = $('#speed-list').children;
  assert.equal(rows.length, languages.models.length);
  assert.equal(tests.length, 0);
  Object.assign(storage, { aiKey: 'test-key', glossary: 'test = 测试' });
  for (const row of rows) {
    row.children[2].click();
    await settle();
    assert.equal(row.children[1].textContent, '100 ms');
  }
  assert.deepEqual(tests.map(item => item.config.aiModel), Array.from(languages.models, m => m.id));
  assert.ok(tests.every(item => item.type === 'VERSO_TEST_AI' && !('glossary' in item.config)));
  await fire('#model-options', 'change', '__custom__');
  await fire('#ai-custom', 'input', 'another/model');
  rows.at(-1).children[2].click();
  await settle();
  assert.equal(tests.at(-1).config.aiModel, 'another/model');
  assert.equal(writes.length, 0);
});

test('连接变化后清空 AI 测速结果，不显示旧服务的迟到响应和凭据', async () => {
  const { $, storage, tests, runtime, change } = await setup();
  const [, result, button] = $('#speed-list').children[1].children;
  button.click();
  await settle();
  assert.equal(tests.length, 0);
  const detail = $('#speed-errors').children[1];
  assert.equal(result.textContent, '失败');
  assert.match(detail.textContent, /API Key/);
  storage.aiKey = 'fake-key';
  runtime.sendMessage = async () => ({ error: '401 fake-key' });
  button.click();
  await settle();
  assert.match(detail.textContent, /401/);
  assert.doesNotMatch(detail.textContent + result.title, /fake-key/);
  let release;
  runtime.sendMessage = () => new Promise(resolve => { release = resolve; });
  button.click();
  await settle();
  assert.equal(button.disabled, true);
  change({ aiKey: 'replacement' });
  release({ ms: 20 });
  await settle();
  assert.equal(result.textContent, '');
  assert.equal(detail.hidden, true);
  assert.equal(detail.textContent, '');
  assert.equal(button.disabled, false);
});

test('界面语言单独保存，英文版的设置页面和动态文案有英译', async () => {
  const { $, fire, languages, storage, reloads } = await setup();
  await fire('#ui-language', 'change', 'en');
  assert.deepEqual(storage, { uiLanguage: 'en' });
  assert.equal(reloads(), 1);
  languages.setLocale('en');
  await fire('#manage');
  await fire('#test');
  assert.match($('#test-result').textContent, /Enter an API key/);
  const html = fs.readFileSync(require.resolve('../extension/options/options.html'), 'utf8');
  const labels = [...html.matchAll(/>([^<>]*)<|(?:aria-label|placeholder|title)="([^"]+)"/g)];
  for (const match of labels) {
    const text = (match[1] || match[2] || '').trim().replaceAll('&#10;', '\n');
    if (/[\u3400-\u9fff]/.test(text) && text !== '简体中文') assert.notEqual(languages.t(text), text);
  }
});

test('跨标签同步语言、术语、模型、测速行与服务摘要，不回写或重复刷新', async () => {
  const { $, change, writes, reloads, languages } = await setup();
  const rows = $('#speed-list').children;
  change({ uiLanguage: 'en', glossary: 'a = b', aiModel: 'foo/custom', aiBase: 'https://one.invalid/v1', aiKey: 'mock' });
  assert.equal($('#ui-language').value, 'en');
  assert.equal($('#glossary').value, 'a = b');
  assert.equal($('#model-options').value, '__custom__');
  assert.equal($('#ai-custom').value, 'foo/custom');
  assert.equal(rows.at(-1).children[0].children[1], 'foo/custom');
  assert.equal($('#provider-name').textContent, 'one.invalid');
  assert.equal($('#connection-state').textContent, '已配置');
  assert.equal($('#ai-key').value, '');
  change({ uiLanguage: 'en', aiBase: 'https://two.invalid/v1' });
  assert.equal(reloads(), 1);
  assert.equal($('#provider-name').textContent, 'two.invalid');
  assert.equal($('#connection-state').textContent, '已配置');
  change({ glossary: undefined, aiModel: undefined, aiBase: undefined, aiKey: undefined });
  assert.equal($('#glossary').value, '');
  assert.equal($('#model-options').value, languages.models[0].id);
  assert.equal(rows.length, languages.models.length);
  assert.equal($('#provider-name').textContent, 'DeepSeek');
  assert.match($('#connection-state').textContent, /API Key/);
  assert.equal(writes.length, 0);
});

test('其他页面修改服务后清空旧密钥、废止待授权请求，重开时只用新连接', async () => {
  let grant;
  const { $, fire, change, writes, tests, reloads } = await setup(() => new Promise(resolve => { grant = resolve; }));
  change({ aiBase: 'https://one.invalid/v1', aiKey: 'old' });
  await fire('#manage');
  await fire('#reveal');
  await fire('#test');
  change({ aiBase: 'https://two.invalid/v1', aiKey: 'new', uiLanguage: 'en' });
  assert.equal(reloads(), 0);
  assert.equal($('#ai-key').type, 'password');
  assert.equal($('#ai-key').value, '');
  assert.equal($('#provider-name').textContent, 'two.invalid');
  assert.equal($('#save-connection').disabled, true);
  assert.match($('#test-result').textContent, /重新打开/);
  grant(true);
  await settle();
  await fire('#save-connection');
  assert.equal(tests.length, 0);
  assert.equal(writes.length, 0);
  await fire('#cancel-connection');
  assert.equal(reloads(), 1);
  await fire('#manage');
  assert.equal($('#ai-base').value, 'https://two.invalid/v1');
  assert.equal($('#ai-key').value, 'new');
  assert.equal($('#save-connection').disabled, false);
});

test('初始化时的跨标签变更覆盖旧快照，未编辑的语言变更只刷新一次', async () => {
  const { $, change, reloads } = await setup(undefined, notify => notify({
    glossary: 'x = y', aiModel: 'other/model', aiBase: 'https://example.invalid/v1', aiKey: 'fake'
  }));
  assert.equal($('#glossary').value, 'x = y');
  assert.equal($('#ai-custom').value, 'other/model');
  assert.equal($('#provider-name').textContent, 'example.invalid');
  assert.equal($('#connection-state').textContent, '已配置');
  change({ uiLanguage: 'auto' });
  assert.equal(reloads(), 0);
  change({ uiLanguage: 'en' });
  change({ uiLanguage: 'en' });
  assert.equal(reloads(), 1);
});

test('官方地址快捷入口不携带第三方密钥，保存后可用 Flash 测速', async () => {
  const { $, change, fire, storage, tests } = await setup();
  change({ aiBase: 'https://aihubmix.com/v1', aiKey: 'old', aiModel: 'gpt-5.6-luna' });
  await fire('#manage');
  await fire('#official');
  assert.equal($('#ai-key').value, '');
  assert.equal($('#ai-base').value, 'https://api.deepseek.com');
  await fire('#ai-key', 'input', 'new');
  await fire('#test');
  assert.equal(tests[0].config.aiModel, 'deepseek-flash');
  await fire('#save-connection');
  assert.equal(storage.aiBase, 'https://api.deepseek.com');
  assert.equal(storage.aiModel, 'deepseek-flash');
  assert.equal(storage.aiKey, 'new');
});

test('导入旧版 Google 字幕配置后需主动重新开启，保留已有本地服务', async () => {
  const { storage, exportSettings, importSettings, fire } = await setup();
  storage.aiBase = 'https://example.invalid';
  const data = await exportSettings();
  Object.assign(data.preferences, { engine: 'google', subtitleEngine: 'google', subtitleOn: true, googleFallback: true });
  await importSettings(data);
  await fire('#apply-config');
  assert.equal(storage.subtitleOn, false);
  assert.equal(storage.aiBase, 'https://example.invalid');
  assert.equal(storage.googleFallback, undefined);
});

test('会话分项使用固定名称，更新时忽略旧快照，导出不含用量', async () => {
  const { promise, resolve } = Promise.withResolvers();
  const { $, change, exportSettings } = await setup(undefined, undefined, { get: () => promise });
  const item = { requests: 2, tokens: 3456, input: 3000, output: 456 };
  const usage = { ...item, byService: { pro: item, 'untrusted-label': item }, byPurpose: { repair: item } };
  change({ versoUsage: usage }, 'session');
  resolve({ versoUsage: { tokens: 12 } });
  await settle();
  assert.equal($('#usage-total').textContent, '3,456 Tokens');
  assert.equal($('#usage-detail').textContent, '2 次请求 · 输入 3,000 · 输出 456');
  assert.equal($('#usage-groups').hidden, false);
  assert.equal($('#usage-details').hidden, false);
  assert.equal($('#deepseek-usage').hidden, false);
  assert.equal($('#aihubmix-usage').hidden, true);
  assert.equal($('#purpose-list').children[0].children[0].children[0], '网页校验补译');
  const list = $('#usage-list');
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0].children[0].children[0], 'DeepSeek V4 Pro');
  assert.equal(list.children[0].children[1].textContent, '3,456 Tokens');
  assert.doesNotMatch(JSON.stringify(await exportSettings()), /versoUsage|byService|3456/);
  change({ versoUsage: { ...item, byService: { aihubmix: item } } }, 'session');
  assert.equal($('#deepseek-usage').hidden, true);
  assert.equal($('#aihubmix-usage').hidden, false);
  change({ versoUsage: { ...item, byService: { other: item } } }, 'session');
  assert.equal($('#deepseek-usage').hidden, true);
  assert.equal($('#aihubmix-usage').hidden, true);
  change({ versoUsage: undefined }, 'session');
  assert.equal($('#usage-details').hidden, true);
  assert.equal($('#usage-total').textContent, '0 Tokens');
  assert.equal($('#usage-groups').hidden, true);
  assert.equal($('#purpose-groups').hidden, true);
  assert.equal(list.children.length, 0);
});

test('升级后导出与当前实际字幕状态一致，旧免费字幕偏好不会随导入开启 AI', async () => {
  for (const subtitleEngine of ['google', undefined, 'ai']) {
    const { $, storage, exportSettings, importSettings, fire } = await setup();
    Object.assign(storage, { subtitleOn: true, subtitleEngine });
    const data = await exportSettings();
    assert.equal(data.preferences.subtitleOn, subtitleEngine === 'ai');
    assert.ok(!('subtitleEngine' in data.preferences));
    await importSettings(data);
    assert.equal($('#confirm-description').textContent.includes('YouTube'), subtitleEngine === 'ai');
    await fire('#apply-config');
    assert.equal(storage.subtitleOn, subtitleEngine === 'ai');
  }
});

test('跨会话缓存只允许逐行域名，配置文件不能静默开启，恢复默认关闭', async () => {
  const { $, fire, storage, exportSettings, importSettings, runtime } = await setup();
  assert.equal($('#cache-sites').value, '');
  assert.equal($('#cache-state').textContent, '已关闭');
  const save = async text => {
    await fire('#cache-sites', 'input', text);
    assert.equal($('#cache-state').textContent, '未保存');
    await fire('#save-sites');
  };
  for (const invalid of ['https://test.example', '*.test.example', '127.0.0.1', 'test.example/abc', 'name@test.example']) {
    await save(invalid);
    assert.equal(storage.cacheSites, undefined);
  }
  await save(' Docs.Example.com\nwww.example.com\n\ndocs.example.com ');
  assert.equal(storage.cacheSites, 'docs.example.com\nwww.example.com');
  assert.equal($('#cache-state').textContent, '2 个域名');
  assert.equal($('#cache-result').textContent, '已保存');
  const data = await exportSettings();
  assert.doesNotMatch(JSON.stringify(data), /cacheSites|example\.com/);
  data.preferences.cacheSites = 'bad.example';
  await importSettings(data);
  assert.ok(!$('#confirm-config').open);
  runtime.sendMessage = async msg => ({ ok: msg.type === 'VERSO_CLEAR_CACHE' });
  await fire('#clear-cache');
  assert.equal($('#cache-result').textContent, '已清除磁盘缓存');
  await fire('#reset-settings');
  await fire('#apply-config');
  assert.equal(storage.cacheSites, '');
});
