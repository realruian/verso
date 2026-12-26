const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { setImmediate: settle } = require('node:timers/promises');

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
          duringRead?.(change, $);
          duringRead = null;
          return snapshot;
        },
        async set(values) { writes.push(values); change(values); }
      }
    },
    runtime: { async sendMessage(message) {
      if (message.type === 'VERSO_DIAGNOSTICS') return { protected: true };
      if (message.type === 'VERSO_CLEAR_CACHE') return { ok: true };
      tests.push(message); return { ms: 100 }; } }
  };
  let reloads = 0, exported;
  const context = {
    chrome, navigator: {}, crypto: globalThis.crypto, Blob, Event, URL: class extends URL {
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
    'options/glossary-merge.js', 'options/options.js', 'options/caption-sites.js', 'options/config.js', 'options/speed.js']) {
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
  return { $, fire, storage, tests, change, writes, navigator: context.navigator, icons: () => iconUpdates, settings: context.Verso.settings,
    local: chrome.storage.local, runtime: chrome.runtime, languages: context.Verso, elapse, document: context.document,
    exportSettings, lastExport: async () => JSON.parse(await exported.text()), importSettings, reloads: () => reloads };
}

test('字幕网站可从设置逐个忘记，保留端口和嵌入范围，失败后可重试，不导出网站清单', async () => {
  const { $, fire, change, runtime, writes, exportSettings } = await setup();
  const site = 'https://course.example:8443';
  const other = 'https://course.example';
  const second = { enabled: false, embeds: [] };
  const sites = { [site]: { enabled: true, embeds: ['https://player.example'] }, [other]: second };
  change({ captionSites: sites });
  const list = $('#caption-site-list'), summary = $('#caption-site-count');
  assert.equal(summary.textContent, '已开启 1 / 2');
  assert.equal(list.children.length, 0);
  $('#caption-sites').open = true;
  await fire('#caption-sites', 'toggle');
  const [first, last] = list.children;
  assert.equal(first.children[0].textContent, site);
  assert.match(first.children[2].textContent, /player.example/);
  assert.equal(last.children[1].textContent, '保持关闭');
  assert.doesNotMatch(JSON.stringify(await exportSettings()), /course.example|player.example|captionSites/);
  const requests = [];
  let resolve;
  runtime.sendMessage = message => {
    requests.push(message);
    return new Promise(done => { resolve = done; });
  };
  const button = first.children.at(-1);
  button.click();
  button.click();
  assert.equal(button.disabled, true);
  assert.deepEqual(structuredClone(requests), [{ type: 'VERSO_FORGET_CAPTION_SITE', site }]);
  resolve({ ok: false });
  await settle();
  assert.equal(button.disabled, false);
  assert.match($('#caption-site-result').textContent, /重试/);
  button.click();
  change({ captionSites: { [other]: second } });
  resolve({ ok: true });
  await settle();
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0].children[0].textContent, other);
  assert.equal(summary.textContent, '已开启 0 / 1');
  assert.equal(list.children[0].children.at(-1).disabled, false);
  assert.equal(writes.length, 0);
  change({ captionSites: undefined });
  assert.equal(summary.textContent, '未添加');
  assert.equal(list.children.length, 0);
});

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

test('查词兼容中英文、复数、连字符与分类，不改术语草稿或存储', async () => {
  const { $, fire, writes } = await setup();
  $('#recommended-terms').open = true;
  await fire('#recommended-terms', 'toggle');
  const list = $('#term-list');
  const search = async value => {
    await fire('#term-query', 'input', value);
    return list.children.flatMap(group => group.children[1].children
      .filter((node, i) => !(i % 2) && !node.hidden).map(node => node.textContent));
  };
  await fire('#glossary', 'input', 'Release = 发布');
  for (const value of ['  CoNtext   WIndows ', '上下文窗口']) {
    assert.deepEqual(await search(value), ['Context Window']);
    assert.equal($('#term-matches').textContent, '1 / 200');
  }
  assert.deepEqual(await search('image to video'), ['Image-to-Video']);
  assert.deepEqual(await search('Image‑to‑Video'), ['Image-to-Video']);
  assert.deepEqual(await search('Image‐to‐Video'), ['Image-to-Video']);
  assert.ok((await search('影像创作')).length > 1);
  assert.deepEqual(await search('不存在的译法'), []);
  assert.equal($('#term-matches').textContent, '未找到词条');
  assert.equal(list.hidden, true);
  assert.equal((await search('')).length, 200);
  assert.equal($('#term-matches').textContent, '');
  assert.equal(list.hidden, false);
  assert.equal($('#glossary').value, 'Release = 发布');
  assert.equal(writes.length, 0);
});

test('术语表定位首个重复或无效行，忽略空行与注释，超限草稿不覆盖已保存内容', async () => {
  const { $, fire, writes, change, storage, elapse } = await setup();
  const value = '# 术语\n\nAgent = 智能体\nagent = 助手\n缺少等号';
  const field = $('#glossary'), jump = $('#glossary-jump');
  field.setSelectionRange = (start, end) => { field.selection = field.value.slice(start, end); };
  change({ glossary: value });
  assert.equal(jump.hidden, false);
  assert.match(jump.textContent, /第 4 行/);
  await fire('#glossary-jump');
  assert.equal(field.selection, 'agent = 助手');
  await fire('#glossary', 'input', value.replace('agent = 助手', 'Helper = 助手'));
  assert.equal(jump.hidden, true);
  await elapse(600);
  assert.match(jump.textContent, /第 5 行/);
  assert.match($('#glossary-status').textContent, /修正后/);
  assert.equal(storage.glossary, value);
  assert.equal(writes.length, 0);
  await fire('#glossary', 'input', 'X'.repeat(513) + ' = Y');
  await elapse(600);
  assert.equal(jump.hidden, true);
  assert.match($('#glossary-status').textContent, /尚未保存/);
  assert.equal(writes.length, 0);
  await fire('#glossary', 'input', storage.glossary);
  assert.equal(jump.hidden, false);
  await fire('#glossary', 'input', '# 术语\n\nAgent = 智能体');
  await elapse(600);
  assert.equal(storage.glossary, '# 术语\n\nAgent = 智能体');
  assert.equal($('#saved').textContent, '已保存');
  change({ glossary: 'a = b' });
  assert.equal(jump.hidden, true);
  assert.equal($('#glossary-status').hidden, true);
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

test('术语保存被拒绝时保留草稿和重试入口，成功后清理失败状态', async () => {
  const { $, fire, writes, local, storage, elapse } = await setup();
  const set = local.set;
  local.set = async () => { throw new Error('storage full'); };
  const draft = 'A = 甲\nB = 乙';
  await fire('#glossary', 'input', draft);
  await elapse(600);
  await elapse(10000);
  assert.equal($('#glossary').value, draft);
  assert.match($('#glossary-status').textContent, /保存失败/);
  assert.equal($('#glossary-jump').hidden, true);
  assert.equal($('#retry-glossary').hidden, false);
  assert.equal(writes.length, 0);
  local.set = set;
  await fire('#retry-glossary');
  assert.equal(storage.glossary, draft);
  assert.equal($('#glossary-jump').hidden, true);
  assert.equal($('#copy-glossary').hidden, true);
  assert.equal($('#retry-glossary').hidden, true);
  assert.equal(writes.length, 1);
});

function chooseTerm($, index, side) {
  const group = $('#glossary-conflicts').children[index];
  const radios = group.children.flatMap(label => label.children || []).filter(input => input.type === 'radio');
  assert.deepEqual(radios.map(input => input.value), ['local', 'remote']);
  for (const radio of radios) radio.checked = radio.value === side;
  radios.find(input => input.checked).dispatchEvent(new Event('change'));
}

test('编辑时另一页先保存相同词条，失焦和导出不覆盖新版本，选择后确认保存', async () => {
  const { $, fire, writes, storage, change, elapse } = await setup();
  await fire('#glossary', 'input', 'Apple = 苹果');
  change({ glossary: 'Apple = 保留' });
  assert.match($('#glossary-status').textContent, /另一页/);
  assert.equal($('#glossary-review').hidden, false);
  assert.equal($('#apply-glossary').disabled, true);
  assert.equal($('#retry-glossary').hidden, true);
  await elapse(600);
  await fire('#glossary', 'input', 'Apple = 苹果公司');
  await fire('#glossary', 'change');
  await fire('#export-settings');
  await elapse(600);
  assert.equal($('#glossary').value, 'Apple = 苹果公司');
  assert.equal(storage.glossary, 'Apple = 保留');
  assert.equal(writes.length, 0);
  await fire('#apply-glossary');
  assert.equal(writes.length, 0);
  chooseTerm($, 0, 'local');
  assert.equal($('#glossary-preview').textContent, 'Apple = 苹果公司');
  assert.equal($('#apply-glossary').disabled, false);
  await fire('#apply-glossary');
  assert.equal(storage.glossary, 'Apple = 苹果公司');
  assert.equal(writes.length, 1);
  assert.equal($('#glossary-status').hidden, true);
  assert.equal($('#glossary-review').hidden, true);
});

test('术语保存回执落后于另一页的新修改时不误报已保存', async () => {
  const { $, fire, local, change, storage, elapse } = await setup();
  let finish;
  const set = local.set;
  local.set = async values => { await set(values); await new Promise(resolve => { finish = resolve; }); };
  await fire('#glossary', 'input', 'A = 甲');
  await fire('#glossary', 'change');
  change({ glossary: 'A = 乙' });
  finish();
  await settle();
  assert.equal($('#glossary').value, 'A = 甲');
  assert.match($('#glossary-status').textContent, /另一页/);
  assert.equal($('#retry-glossary').hidden, true);
  assert.equal($('#glossary-review').hidden, false);
  assert.equal(storage.glossary, 'A = 乙');
  await fire('#glossary', 'input', 'A = 乙');
  await elapse(600);
  assert.equal($('#glossary-status').hidden, true);
  assert.equal($('#retry-glossary').hidden, true);
});

test('两个设置窗口同时写入时串行读取最新术语，独立修改一起生效，同词修改停在预览', async () => {
  for (const sameTerm of [false, true]) {
    const tabs = await Promise.all([setup(), setup()]);
    let glossary = 'A=一\nB=二', tail = Promise.resolve();
    const first = Promise.withResolvers(), events = [];
    const locks = {
      request(name, work) {
        assert.equal(name, 'verso-glossary');
        const result = tail.then(work);
        tail = result.catch(() => {});
        return result;
      }
    };
    for (const [i, tab] of tabs.entries()) {
      tab.change({ glossary });
      tab.navigator.locks = locks;
      tab.local.get = async key => {
        assert.equal(key, 'glossary');
        events.push('read' + i);
        return { glossary };
      };
      tab.local.set = async values => {
        if (i === 0) await first.promise;
        events.push('write' + i);
        glossary = values.glossary;
        for (const view of tabs) view.change(values);
      };
    }
    await tabs[0].fire('#glossary', 'input', 'A=甲\nB=二');
    const draft = sameTerm ? 'A=丙\nB=二' : 'A=一\nB=乙';
    await tabs[1].fire('#glossary', 'input', draft);
    await Promise.all(tabs.map(tab => tab.fire('#glossary', 'change')));
    assert.deepEqual(events, ['read0']);
    first.resolve();
    await tail;
    await settle();
    assert.equal(glossary, sameTerm ? 'A=甲\nB=二' : 'A=甲\nB=乙');
    const $ = tabs[1].$;
    assert.equal($('#glossary').value, sameTerm ? draft : glossary);
    assert.equal($('#glossary-review').hidden, !sameTerm);
    assert.deepEqual(events, ['read0', 'write0', 'read1', ...(sameTerm ? [] : ['write1'])]);
    if (!sameTerm) assert.equal(tabs[0].$('#glossary').value, glossary);
  }
});

test('逐条预览保留独立修改，新版本只重置被改动的选择，保存前补查未通知的新内容', async () => {
  const { $, fire, change, storage, writes, elapse } = await setup();
  const draft = 'A=甲\nB=乙\nLocal=保留';
  change({ glossary: 'A=一\nB=二\nC=三' });
  await fire('#glossary', 'input', draft);
  change({ glossary: 'A=壹\nB=贰\nC=叁\nNew=KEEP' });
  assert.equal($('#glossary-conflicts').children.length, 3);
  chooseTerm($, 0, 'local');
  chooseTerm($, 1, 'remote');
  assert.equal($('#apply-glossary').disabled, true);
  assert.equal($('#glossary-result').hidden, true);
  chooseTerm($, 2, 'local');
  assert.equal($('#glossary-preview').textContent, 'A=甲\nB=贰\nLocal=保留\nNew=KEEP');
  change({ glossary: 'A=壹\nB=另一版\nC=叁\nNew=KEEP' });
  assert.match($('#glossary-status').textContent, /重新核对/);
  assert.equal($('#apply-glossary').disabled, true);
  assert.equal($('#glossary-preview').textContent, '');
  assert.match($('#glossary-progress').textContent, /2 \/ 3/);
  chooseTerm($, 1, 'remote');
  storage.glossary += '\nLate=刚刚写入';
  await fire('#apply-glossary');
  await elapse(10000);
  await fire('#export-settings');
  const result = 'A=甲\nB=另一版\nLocal=保留\nNew=KEEP\nLate=刚刚写入';
  assert.equal(writes.length, 0);
  assert.equal($('#glossary-preview').textContent, result);
  assert.equal($('#glossary').value, draft);
  await fire('#apply-glossary');
  assert.equal(storage.glossary, result);
  assert.equal($('#glossary').value, result);
  assert.equal($('#glossary-review').hidden, true);
  assert.equal(writes.length, 1);
});

test('选择删除冲突后预览空表，失败保留选择，重试按已确认的结果提交', async () => {
  const { $, fire, change, storage, local, writes } = await setup();
  change({ glossary: 'A=旧' });
  await fire('#glossary', 'input', '');
  change({ glossary: 'A=新' });
  chooseTerm($, 0, 'local');
  assert.equal($('#apply-glossary').disabled, false);
  assert.match($('#glossary-progress').textContent, /将为空/);
  const set = local.set;
  local.set = async () => { throw new Error('storage full'); };
  await fire('#apply-glossary');
  assert.equal(storage.glossary, 'A=新');
  assert.equal($('#glossary').value, '');
  assert.equal($('#glossary-review').hidden, false);
  assert.equal($('#retry-glossary').hidden, false);
  const gate = Promise.withResolvers();
  local.set = async values => { await gate.promise; await set(values); };
  await fire('#retry-glossary');
  assert.equal($('#glossary-conflicts').children[0].disabled, true);
  assert.equal($('#apply-glossary').disabled, true);
  await fire('#apply-glossary');
  await fire('#retry-glossary');
  gate.resolve();
  await settle();
  assert.equal(storage.glossary, '');
  assert.equal($('#retry-glossary').hidden, true);
  assert.equal($('#glossary-review').hidden, true);
  assert.equal(writes.length, 1);
});

test('读存值期间收到滞后通知会重新读取。另一页在上方插入新行后光标留在当前词条', async () => {
  const { $, fire, change, local, writes, storage, document } = await setup();
  change({ glossary: 'A=原值' });
  let reads = 0;
  local.get = async () => {
    const snapshot = { ...storage };
    if (++reads === 1) {
      change({ glossary: 'A-1=早期版本\nA=原值' });
      storage.glossary = 'A-1=最新版本\nA=原值';
    }
    return snapshot;
  };
  await fire('#glossary', 'input', 'A=新值');
  const field = document.activeElement = $('#glossary');
  field.selectionStart = 1;
  field.selectionEnd = 3;
  field.selectionDirection = 'backward';
  field.setSelectionRange = (start, end, direction) => { field.selection = [field.value.slice(start, end), direction]; };
  await fire('#glossary', 'change');
  assert.deepEqual(field.selection, ['=新', 'backward']);
  assert.equal(reads, 2);
  assert.equal(field.value, 'A-1=最新版本\nA=新值');
  assert.equal(storage.glossary, field.value);
  assert.equal(writes.length, 1);
});

test('写入前读取失败不盲写。恢复后先核对冲突，选择另一页时不做冗余写入', async () => {
  const { $, fire, local, storage, writes } = await setup();
  const get = local.get;
  local.get = async () => { throw new Error('read failed'); };
  await fire('#glossary', 'input', 'A=本页');
  await fire('#glossary', 'change');
  assert.equal($('#retry-glossary').hidden, false);
  assert.equal($('#glossary').value, 'A=本页');
  local.get = get;
  storage.glossary = 'A=另一页';
  await fire('#retry-glossary');
  assert.equal($('#glossary-review').hidden, false);
  chooseTerm($, 0, 'remote');
  assert.equal($('#glossary-preview').textContent, storage.glossary);
  await fire('#apply-glossary');
  assert.equal($('#glossary').value, storage.glossary);
  assert.equal($('#glossary-review').hidden, true);
  assert.equal(writes.length, 0);
});

test('输入法选词期间另一页更新，不写拼音，不展示过期预览，确认后自动合并', async () => {
  const { $, fire, change, writes, storage, elapse } = await setup();
  change({ glossary: 'A=旧' });
  await fire('#glossary', 'compositionstart');
  await fire('#glossary', 'input', 'A=xin');
  change({ glossary: 'A=旧\nB=新词' });
  await elapse(600);
  await fire('#export-settings');
  assert.equal($('#glossary').value, 'A=xin');
  assert.equal($('#glossary-review').hidden, true);
  assert.equal(writes.length, 0);
  await fire('#glossary', 'compositionend', 'A=新');
  await elapse(600);
  assert.equal(storage.glossary, 'A=新\nB=新词');
  assert.equal(writes.length, 1);
  assert.equal($('#saved').textContent, '已合并并保存');
});

test('合并写入期间继续输入，下一次保存沿用已合并的另一页新增行', async () => {
  const { $, fire, change, local, storage, writes, elapse } = await setup();
  change({ glossary: 'X=旧' });
  await fire('#glossary', 'input', 'X=新');
  change({ glossary: 'X=旧\nY=保留' });
  const set = local.set;
  const gate = Promise.withResolvers();
  local.set = async values => { await gate.promise; await set(values); };
  await fire('#glossary', 'change');
  await fire('#glossary', 'input', 'X=新译法');
  gate.resolve();
  await settle();
  assert.equal($('#glossary').value, 'X=新译法');
  await elapse(600);
  assert.deepEqual(writes.map(item => item.glossary), ['X=新\nY=保留', 'X=新译法\nY=保留']);
  assert.equal(storage.glossary, $('#glossary').value);
});

test('草稿复制只写本机剪贴板，拒绝时选中原文，格式错误不覆盖另一页的术语', async () => {
  const { $, fire, change, writes, storage, elapse, navigator, tests } = await setup();
  const field = $('#glossary'), draft = '# 备注\nA=甲\na=乙';
  let copied, selected;
  field.select = () => { selected = field.value; };
  change({ glossary: 'A=旧' });
  await fire('#glossary', 'input', draft);
  change({ glossary: 'A=远程' });
  await elapse(600);
  assert.equal($('#copy-glossary').hidden, false);
  assert.equal($('#glossary-jump').hidden, false);
  assert.equal($('#retry-glossary').hidden, true);
  assert.equal($('#glossary-review').hidden, true);
  await fire('#copy-glossary');
  assert.equal(selected, draft);
  navigator.clipboard = { async writeText(value) { copied = value; } };
  await fire('#copy-glossary');
  assert.equal(copied, draft);
  assert.equal($('#saved').textContent, '草稿已复制');
  assert.equal(field.value, draft);
  assert.equal(storage.glossary, 'A=远程');
  assert.equal(writes.length, 0);
  assert.equal(tests.length, 0);
});

test('旧版存值无法安全合并时可手动还原。单份合法但合并后超限也不写入', async () => {
  const { $, fire, change, writes, storage, elapse } = await setup();
  await fire('#glossary', 'input', 'A=本页');
  change({ glossary: '# 另一页\n无法识别' });
  await elapse(600);
  assert.equal($('#glossary').value, 'A=本页');
  assert.equal($('#restore-glossary').hidden, false);
  assert.equal($('#copy-glossary').hidden, false);
  await fire('#restore-glossary');
  assert.equal($('#glossary').value, storage.glossary);
  assert.equal($('#glossary-jump').hidden, false);
  change({ glossary: '' });
  const long = '#'.repeat(70000);
  await fire('#glossary', 'input', long + 'A');
  change({ glossary: long + 'B' });
  await elapse(600);
  assert.equal($('#glossary').value, long + 'A');
  assert.match($('#glossary-status').textContent, /合并后超出/);
  assert.equal(writes.length, 0);
});

test('本机移除密钥不要求重新授权旧站点，保存失败可再次移除', async () => {
  let requests = 0;
  const { $, fire, change, local, storage } = await setup(async () => { requests++; return false; });
  change({ aiBase: 'https://provider.invalid/v1', aiKey: 'mock', aiModel: 'saved-id' });
  await fire('#manage');
  await fire('#connection-model', 'input', '');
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
  assert.equal(storage.aiModel, 'saved-id');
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
  assert.equal($('#ai-key').type, 'password');
  assert.equal($('#test').disabled, true);
  assert.equal($('#save-connection').disabled, true);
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
  assert.ok(storage.aiEpoch);
  assert.deepEqual(storage, { aiEpoch: storage.aiEpoch, aiBase: 'https://example.invalid/v1', aiKey: '' });
  await fire('#manage');
  assert.equal($('#ai-key').value, '');
});

test('切换协议、主机或端口会清空并隐藏草稿密钥，同源路径变更保留输入', async () => {
  const { $, fire, storage, tests, writes } = await setup();
  storage.aiBase = 'https://localhost';
  storage.aiKey = 'saved-local';
  await fire('#manage');
  await fire('#ai-key', 'input', 'draft-local');
  await fire('#ai-base', 'input', 'https://LOCALHOST:443/v2');
  assert.equal($('#ai-key').value, 'draft-local');
  await fire('#test');
  assert.equal(tests[0].config.aiKey, 'draft-local');
  for (const next of ['http://localhost/v2', 'http://localhost:8000', 'http://127.0.0.1:8000', storage.aiBase]) {
    await fire('#reveal');
    assert.equal($('#ai-key').type, 'text');
    await fire('#ai-base', 'input', '');
    await fire('#ai-base', 'input', next);
    assert.equal($('#ai-key').value, '');
    assert.equal($('#ai-key').type, 'password');
    await fire('#connection-model', 'input', 'draft-model');
    assert.match($('#test-result').textContent, /已清空.*API Key/);
    assert.equal($('#test').disabled, true);
    await fire('#test');
    assert.equal(tests.length, 1);
    await fire('#ai-key', 'input', 'draft-for-' + next);
    assert.equal($('#test-result').textContent, '');
  }
  await fire('#cancel-connection');
  assert.equal(writes.length, 0);
  await fire('#manage');
  assert.equal($('#ai-key').value, 'saved-local');
  assert.equal($('#test').disabled, false);
});

test('先填密钥再逐字输入地址，只绑定到确认或测试过的完整地址', async () => {
  for (const commit of ['change', 'test']) {
    const { $, fire, tests } = await setup();
    await fire('#manage');
    await fire('#ai-base', 'input', '');
    await fire('#ai-key', 'input', 'first-key');
    for (const value of ['https://', 'https://p', 'https://provider.invalid/v1']) {
      await fire('#ai-base', 'input', value);
    }
    if (commit === 'change') await fire('#ai-base', 'change');
    else await fire('#test');
    await fire('#ai-base', 'input', 'https://provider.invalid/v2');
    assert.equal($('#ai-key').value, 'first-key');
    await fire('#ai-base', 'input', 'https://other.invalid');
    assert.equal($('#ai-key').value, '');
    await fire('#test');
    assert.equal(tests.length, commit === 'change' ? 0 : 1);
  }
});

test('地址被静默替换时，测试和保存都会在请求权限前拦截原地址的草稿', async () => {
  let grants = 0;
  const { $, fire, tests, writes } = await setup(async () => { grants++; return true; });
  await fire('#manage');
  for (const action of ['#test', '#save-connection']) {
    await fire('#ai-base', 'input', 'https://one.invalid');
    await fire('#ai-key', 'input', 'draft-one');
    await fire('#reveal');
    $('#ai-base').value = 'https://two.invalid';
    await fire(action);
    assert.equal($('#ai-key').value, '');
    assert.equal($('#ai-key').type, 'password');
    assert.match($('#test-result').textContent, /已清空/);
    $('#ai-key').value = 'draft-one';
    await fire('#save-connection');
    assert.equal($('#ai-key').value, '');
  }
  assert.equal(grants + tests.length + writes.length, 0);
});

test('等待授权时切换服务，晚到的授权不能测试或保存旧草稿', async () => {
  for (const action of ['#test', '#save-connection']) {
    let grant;
    const { $, fire, tests, writes } = await setup(() => new Promise(resolve => { grant = resolve; }));
    await fire('#manage');
    await fire('#ai-base', 'input', 'https://one.invalid');
    await fire('#ai-key', 'input', 'draft-one');
    await fire('#reveal');
    await fire(action);
    if (action === '#test') await fire('#official');
    else await fire('#ai-base', 'input', 'https://two.invalid');
    grant(true);
    await settle();
    assert.equal($('#ai-key').value, '');
    assert.equal($('#ai-key').type, 'password');
    assert.match($('#test-result').textContent, /已清空/);
    assert.equal(tests.length + writes.length, 0);
  }
});

test('自定义地址可在连接窗口直接填模型，先用草稿测试，再与连接一起保存', async () => {
  const { $, fire, tests, writes, storage } = await setup();
  await fire('#manage');
  assert.equal($('#connection-model-row').hidden, true);
  await fire('#ai-base', 'input', 'https://provider.invalid/v1');
  assert.equal($('#connection-model-row').hidden, false);
  assert.equal($('#connection-model').value, 'deepseek-flash');
  await fire('#ai-key', 'input', 'mock');
  await fire('#connection-model', 'input', '  lab/fast:v2  ');
  await fire('#test');
  assert.deepEqual({ ...tests[0].config }, { aiBase: 'https://provider.invalid/v1', aiKey: 'mock', aiModel: 'lab/fast:v2' });
  assert.equal(writes.length, 0);
  assert.match($('#test-result').textContent, /100 ms/);
  await fire('#save-connection');
  assert.equal(tests.length, 1);
  assert.equal(writes.length, 1);
  assert.deepEqual({ ...writes[0] }, { ...tests[0].config, aiEpoch: storage.aiEpoch });
  assert.equal($('#connection-model').value, '');
  assert.equal($('#model-options').value, '__custom__');
  assert.equal($('#ai-custom').value, 'lab/fast:v2');
  await fire('#manage');
  assert.equal($('#connection-model').value, 'lab/fast:v2');
  await fire('#connection-model', 'input', 'draft');
  await fire('#cancel-connection');
  assert.equal(storage.aiModel, 'lab/fast:v2');
  assert.equal(writes.length, 1);
});

test('自定义模型无效时不授权、不测试、不保存，切回官方地址不提交隐藏草稿', async () => {
  let grants = 0;
  const { $, fire, tests, writes, languages } = await setup(async () => { grants++; return true; });
  languages.setLocale('en');
  await fire('#manage');
  await fire('#ai-base', 'input', 'https://provider.invalid');
  await fire('#ai-key', 'input', 'mock');
  for (const id of ['', '   ', '__custom__', 'x'.repeat(513), 'bad\tinput']) {
    await fire('#connection-model', 'input', id);
    await fire('#test');
    await fire('#save-connection');
    assert.equal($('#test-result').textContent, 'Enter a valid model ID.');
  }
  assert.equal(grants + tests.length + writes.length, 0);
  await fire('#connection-model', 'input', 'custom-draft');
  await fire('#official');
  assert.equal($('#connection-model-row').hidden, true);
  assert.equal($('#ai-key').value, '');
  assert.match($('#test-result').textContent, /Key field cleared/);
  await fire('#test');
  assert.equal(tests.length, 0);
  await fire('#ai-key', 'input', 'official-key');
  await fire('#test');
  assert.equal(tests[0].config.aiModel, 'deepseek-flash');
  assert.equal(tests[0].config.aiKey, 'official-key');
  await fire('#save-connection');
  assert.ok(!('aiModel' in writes[0]));
});

test('编辑连接内模型取消待授权的旧测试，另一页改模型时保护已输入的草稿', async () => {
  let grant;
  const { $, fire, tests, writes, change } = await setup(() => new Promise(resolve => { grant = resolve; }));
  change({ aiBase: 'https://provider.invalid/v1', aiKey: 'mock', aiModel: 'model-a' });
  await fire('#manage');
  change({ aiModel: 'model-b' });
  assert.equal($('#connection-model').value, 'model-b');
  await fire('#test');
  await fire('#connection-model', 'input', 'draft-c');
  grant(true);
  await settle();
  assert.equal(tests.length, 0);
  assert.equal($('#test-result').textContent, '');
  change({ aiModel: 'model-d' });
  assert.equal($('#connection-model').value, 'draft-c');
  assert.match($('#test-result').textContent, /重新打开/);
  assert.equal($('#test').disabled, true);
  assert.equal($('#save-connection').disabled, true);
  await fire('#save-connection');
  assert.equal(writes.length, 0);
  await fire('#cancel-connection');
  await fire('#manage');
  assert.equal($('#connection-model').value, 'model-d');
});

test('模型草稿变化后不显示上次测试的迟到结果，保存预设 ID 后列表和连接状态同步', async () => {
  const { $, fire, change, storage, runtime } = await setup();
  change({ aiBase: 'https://aihubmix.com/v1', aiKey: 'mock', aiModel: 'deepseek-flash' });
  await fire('#manage');
  assert.match($('#destination').textContent, /deepseek-v4\.1-flash/);
  let complete;
  runtime.sendMessage = () => new Promise(resolve => { complete = resolve; });
  await fire('#test');
  await fire('#connection-model', 'input', 'deepseek-v4-pro');
  complete({ ms: 450 });
  await settle();
  assert.equal($('#test-result').textContent, '');
  assert.doesNotMatch($('#destination').textContent, /flash/);
  await fire('#save-connection');
  assert.equal(storage.aiModel, 'deepseek-v4-pro');
  assert.equal($('#model-options').value, 'deepseek-v4-pro');
  assert.equal($('#custom-row').hidden, true);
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
  assert.ok(storage.aiEpoch);
  assert.deepEqual(storage, { aiEpoch: storage.aiEpoch, aiBase: 'https://example.invalid/v1', aiKey: 'fake-new' });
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
    assert.equal($('#ai-key').value, '');
    await fire('#ai-key', 'input', 'local-test');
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
    captionSites: { 'https://media.example': { enabled: true, embeds: [] } },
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
  assert.deepEqual(Object.keys(storage.captionSites), []);
  assert.equal(storage.glossary, '');
  assert.equal(storage.useRecommendedGlossary, true);
  assert.equal(storage.aiKey, 'fake');
  assert.equal(storage.aiBase, 'https://example.invalid');
  assert.equal(storage.other, 'local');
  assert.equal(reloads(), 1);
});

test('无效模型在字段旁保留说明，修正后按原习惯保存，切换官方地址时可重新校验', async () => {
  const { $, fire, elapse, change, languages, storage, writes } = await setup();
  const field = $('#ai-custom'), status = $('#model-status');
  field.setAttribute = (name, value) => { field[name] = value; };
  await fire('#model-options', 'change', '__custom__');
  await fire('#ai-custom', 'input', 'x'.repeat(513));
  await fire('#ai-custom', 'change');
  await elapse(6000);
  assert.equal($('#model-feedback').hidden, false);
  assert.match(status.textContent, /有效的模型 ID/);
  assert.match(status.textContent, /未保存/);
  assert.equal(field['aria-invalid'], 'true');
  assert.equal($('#retry-model').hidden, true);
  languages.setLocale('en');
  await fire('#ai-custom', 'input', 'gpt-custom');
  await fire('#ai-custom', 'change');
  assert.match(status.textContent, /^This model is incompatible with the official endpoint\./);
  assert.equal(writes.length, 0);
  change({ aiBase: 'https://example.invalid' });
  assert.doesNotMatch(status.textContent, /incompatible/);
  assert.equal($('#retry-model').hidden, false);
  assert.equal(writes.length, 0);
  await fire('#retry-model');
  assert.equal(storage.aiModel, 'gpt-custom');
  assert.equal($('#model-feedback').hidden, true);
  change({ aiBase: undefined });
  assert.match(status.textContent, /incompatible/);
  assert.equal($('#restore-model').hidden, true);
  await fire('#ai-custom', 'input', '  other/model  ');
  assert.equal(writes.length, 1);
  await fire('#ai-custom', 'change');
  assert.equal(field['aria-invalid'], 'false');
  assert.equal(storage.aiModel, 'other/model');
  assert.equal($('#model-feedback').hidden, true);
});

test('模型保存失败可重试，连接测试和保存不使用待重试的草稿', async () => {
  const { $, fire, elapse, local, tests, storage, change, languages } = await setup();
  const write = local.set;
  change({ aiKey: 'test', aiBase: 'https://aihubmix.com/v1', aiModel: 'deepseek-v4-pro' });
  local.set = async () => { throw new Error('quota'); };
  languages.setLocale('en');
  await fire('#model-options', 'change', 'gpt-5.6-luna');
  await elapse(6000);
  assert.match($('#model-status').textContent, /save/i);
  assert.equal($('#model-options').value, 'gpt-5.6-luna');
  assert.equal($('#retry-model').hidden, false);
  assert.equal($('#restore-model').hidden, false);
  local.set = write;
  await fire('#manage');
  await fire('#official');
  assert.match($('#destination').textContent, /deepseek-v4-pro/);
  await fire('#ai-key', 'input', 'new');
  await fire('#test');
  assert.equal(tests[0].config.aiModel, 'deepseek-v4-pro');
  await fire('#save-connection');
  assert.equal(storage.aiModel, 'deepseek-v4-pro');
  assert.match($('#model-status').textContent, /incompatible/);
  change({ aiBase: 'https://aihubmix.com/v1' });
  await fire('#retry-model');
  assert.equal(storage.aiModel, 'gpt-5.6-luna');
  assert.equal($('#model-feedback').hidden, true);
});

test('模型写入尚未返回时，后一次选择优先，其他标签改回原模型也不会被迟到的成功回执覆盖', async () => {
  const { $, fire, local, change, writes, storage } = await setup();
  const write = local.set;
  let finish;
  local.set = async values => {
    await write(values);
    await new Promise(resolve => { finish = resolve; });
  };
  await fire('#model-options', 'change', 'deepseek-v4-pro');
  change({ aiModel: 'deepseek-flash' });
  finish();
  await settle();
  assert.equal($('#restore-model').hidden, false);
  await fire('#restore-model');
  assert.equal($('#model-options').value, 'deepseek-flash');
  assert.equal(writes.length, 1);
  await fire('#model-options', 'change', 'deepseek-v4-pro');
  await fire('#model-options', 'change', 'deepseek-flash');
  local.set = write;
  finish();
  await settle();
  assert.equal(storage.aiModel, 'deepseek-flash');
  assert.equal($('#model-feedback').hidden, true);
  assert.equal(writes.length, 3);
});

test('模型写入先回执后通知时，最终选项与存值一致，清除草稿并允许切换语言', async () => {
  const { $, fire, local, change, reloads } = await setup();
  const steps = [];
  local.set = values => new Promise(resolve => steps.push({ values, resolve }));
  await fire('#model-options', 'change', 'deepseek-v4-pro');
  await fire('#model-options', 'change', 'deepseek-flash');
  steps[0].resolve();
  await settle();
  change(steps[0].values);
  steps[1].resolve();
  await settle();
  change(steps[1].values);
  assert.equal($('#model-feedback').hidden, true);
  assert.equal($('#model-options').value, 'deepseek-flash');
  change({ uiLanguage: 'en' });
  assert.equal(reloads(), 1);
});

test('模型的最后一条通知尚未到达时，管理连接使用同次读取的已保存模型，迟到的同值通知不清除测试结果', async () => {
  const { $, fire, local, storage, change, tests } = await setup();
  change({ aiBase: 'https://api.deepseek.com', aiKey: 'fake', aiModel: 'deepseek-flash' });
  const writes = [];
  local.set = values => new Promise(resolve => writes.push(() => {
    Object.assign(storage, values);
    resolve();
  }));
  await fire('#model-options', 'change', 'deepseek-v4-pro');
  await fire('#model-options', 'change', 'deepseek-flash');
  writes[0]();
  await settle();
  change({ aiModel: 'deepseek-v4-pro' });
  writes[1]();
  await settle();
  await fire('#manage');
  assert.match($('#destination').textContent, /deepseek-flash/);
  assert.equal($('#model-feedback').hidden, true);
  await fire('#test');
  assert.equal(tests[0].config.aiModel, 'deepseek-flash');
  change({ aiModel: 'deepseek-flash' });
  assert.match($('#test-result').textContent, /100 ms/);
});

test('管理连接读取配置期间另一页切换模型，预览和测试均以较新的通知为准', async () => {
  const { $, fire, local, change, tests } = await setup();
  change({ aiBase: 'https://api.deepseek.com', aiKey: 'fake', aiModel: 'deepseek-flash' });
  const read = local.get;
  local.get = async () => {
    const snapshot = await read();
    change({ aiModel: 'deepseek-v4-pro' });
    return snapshot;
  };
  await fire('#manage');
  assert.match($('#destination').textContent, /deepseek-v4-pro/);
  await fire('#test');
  assert.equal(tests[0].config.aiModel, 'deepseek-v4-pro');
});

test('连续选择模型时，管理连接和配置导出等候最后一次写入，不使用中间值', async () => {
  const { $, fire, local, change, lastExport, tests } = await setup();
  change({ aiKey: 'fake', aiBase: 'https://api.deepseek.com', aiModel: 'deepseek-flash' });
  const set = local.set;
  let finish;
  local.set = async values => {
    await set(values);
    if (values.aiModel === 'deepseek-v4-pro') await new Promise(resolve => { finish = resolve; });
  };
  await fire('#model-options', 'change', 'deepseek-v4-pro');
  await fire('#model-options', 'change', 'deepseek-flash');
  await fire('#manage');
  assert.equal($('#manage').disabled, true);
  assert.ok(!$('#connection').open);
  const exported = fire('#export-settings');
  await settle();
  finish();
  await exported;
  await settle();
  assert.ok($('#connection').open);
  assert.match($('#destination').textContent, /deepseek-flash/);
  await fire('#test');
  assert.equal(tests[0].config.aiModel, 'deepseek-flash');
  assert.equal((await lastExport()).preferences.aiModel, 'deepseek-flash');
});

test('撤销自定义模型输入时即使没有 change 事件也能继续同步', async () => {
  const { $, fire, change, writes, reloads } = await setup();
  change({ aiModel: 'custom-model' });
  await fire('#ai-custom', 'input', 'custom-modelx');
  await fire('#ai-custom', 'input', 'custom-model');
  change({ aiModel: 'other-model', uiLanguage: 'en' });
  assert.equal($('#ai-custom').value, 'other-model');
  assert.equal($('#model-feedback').hidden, true);
  assert.equal(writes.length, 0);
  assert.equal(reloads(), 1);
});

test('初始化和跨标签更新保留模型草稿，还原取最新存值、同步测速行并释放待切换语言', async () => {
  const { $, fire, change, writes, reloads } = await setup(undefined, (notify, control) => {
    control('#model-options').value = '__custom__';
    control('#ai-custom').value = 'gpt-draft';
    control('#ai-custom').dispatchEvent(new Event('input'));
    notify({ aiModel: 'old/model' });
  });
  assert.equal($('#ai-custom').value, 'gpt-draft');
  await fire('#ai-custom', 'change');
  assert.match($('#model-status').textContent, /^所选模型与官方地址不兼容。/);
  change({ aiModel: 'latest/model', uiLanguage: 'en' });
  assert.equal(reloads(), 0);
  assert.equal($('#ai-custom').value, 'gpt-draft');
  assert.equal($('#restore-model').hidden, false);
  await fire('#restore-model');
  assert.equal($('#ai-custom').value, 'latest/model');
  assert.equal($('#speed-list').children.at(-1).children[0].children[1], 'latest/model');
  assert.equal($('#model-feedback').hidden, true);
  assert.equal(writes.length, 0);
  assert.equal(reloads(), 1);
});

test('切换至官方地址沿用已保存模型的兼容性判定，保留未保存的自定义输入', async () => {
  const { $, fire, change, storage, writes } = await setup();
  change({ aiBase: 'https://aihubmix.com/v1', aiModel: 'gpt-5.6-luna' });
  await fire('#model-options', 'change', '__custom__');
  await fire('#ai-custom', 'input', '__custom__');
  await fire('#ai-custom', 'change');
  await fire('#manage');
  await fire('#official');
  assert.match($('#destination').textContent, /将改用默认模型/);
  await fire('#ai-key', 'input', 'new');
  await fire('#save-connection');
  assert.equal(storage.aiModel, 'deepseek-flash');
  assert.equal($('#ai-custom').value, '__custom__');
  await fire('#restore-model');
  assert.equal($('#model-options').value, 'deepseek-flash');
  assert.equal($('#custom-row').hidden, true);
  assert.equal(writes.length, 1);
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

test('域名换序、重复、大小写与撤销不清缓存，真实修改仍先停用再清除', async () => {
  const value = 'docs.example.org\nnews.example.org';
  const { $, fire, runtime, writes, change, reloads } = await setup(undefined, change => change({ cacheSites: value }));
  const requests = [];
  runtime.sendMessage = async message => {
    requests.push(message.type);
    change({ cachePending: false });
    return { ok: true };
  };
  await fire('#cache-sites', 'input', 'NEWS.EXAMPLE.ORG \n docs.example.org\nnews.example.org');
  await fire('#save-sites');
  assert.equal($('#cache-sites').value, value);
  assert.equal($('#save-sites').disabled, true);
  assert.match($('#cache-result').textContent, /已保留缓存/);
  assert.equal(writes.length, 0);
  assert.deepEqual(requests, []);
  await fire('#cache-sites', 'input', 'new.example.org');
  change({ cacheSites: 'other.example.org' });
  assert.equal($('#cache-sites').value, 'new.example.org');
  await fire('#save-sites');
  assert.deepEqual(requests, ['VERSO_CLEAR_CACHE']);
  assert.deepEqual(structuredClone(writes), [{ cacheSites: 'new.example.org', cachePending: true }]);
  await fire('#cache-sites', 'input', '');
  change({ uiLanguage: 'en' });
  assert.equal(reloads(), 0);
  await fire('#cache-sites', 'input', 'new.example.org');
  assert.equal(reloads(), 1);
  assert.equal($('#save-sites').disabled, true);
});

test('仅格式变化的域名不会把未完成的清理误报为成功，仍能手动重试', async () => {
  const { $, fire, change, writes, runtime } = await setup();
  change({ cacheSites: 'docs.example.org', cachePending: true });
  await fire('#cache-sites', 'input', 'Docs.example.org ');
  await fire('#save-sites');
  assert.equal(writes.length, 0);
  assert.match($('#cache-result').textContent, /未确认清除/);
  let calls = 0;
  runtime.sendMessage = async () => {
    calls++;
    change({ cachePending: false });
    return { ok: true };
  };
  await fire('#clear-cache');
  assert.equal(calls, 1);
  assert.equal($('#cache-result').textContent, '已清除磁盘缓存');
});

test('清理期间另一页修改缓存域名，保留当前草稿并提示冲突，用户再次保存才覆盖', async () => {
  const { $, fire, storage, change, runtime, writes } = await setup();
  const clear = Promise.withResolvers();
  runtime.sendMessage = () => clear.promise;
  await fire('#cache-sites', 'input', 'First.Example.org ');
  await fire('#save-sites');
  change({ cacheSites: 'other.example.org', cachePending: true });
  clear.resolve({ ok: true });
  await settle();
  assert.equal(storage.cacheSites, 'other.example.org');
  assert.equal($('#cache-sites').value, 'First.Example.org ');
  assert.equal($('#save-sites').disabled, false);
  assert.equal($('#cache-sites').disabled, false);
  assert.equal($('#cache-state').textContent, '未保存');
  assert.match($('#cache-result').textContent, /另一页/);
  assert.match($('#cache-result').textContent, /未确认清除/);
  change({ cachePending: false });
  assert.match($('#cache-result').textContent, /另一页/);
  assert.doesNotMatch($('#cache-result').textContent, /未确认清除|已保存/);
  assert.equal(writes.length, 1);
  await fire('#save-sites');
  assert.equal(storage.cacheSites, 'first.example.org');
  assert.equal($('#cache-result').textContent, '已保存');
  assert.equal($('#save-sites').disabled, true);
});

test('其他窗口清理缓存时同步停用提示，已有草稿可撤回到最新域名', async () => {
  const { $, fire, change, writes, languages } = await setup();
  change({ cacheSites: 'docs.example.org', cachePending: true });
  assert.match($('#cache-result').textContent, /未确认清除/);
  change({ cachePending: false });
  assert.equal($('#cache-result').textContent, '');
  languages.setLocale('en');
  await fire('#cache-sites', 'input', 'draft.example.org');
  change({ cacheSites: 'other.example.org' });
  assert.match($('#cache-result').textContent, /another tab/i);
  assert.equal($('#cache-sites').value, 'draft.example.org');
  await fire('#cache-sites', 'input', 'other.example.org');
  assert.equal($('#cache-result').textContent, '');
  assert.equal($('#save-sites').disabled, true);
  assert.equal(writes.length, 0);
});

test('设置初次读取期间收到缓存列表和停用状态时，仍能完整初始化并使用最新值', async () => {
  const { $, writes } = await setup(undefined, change => change({
    cacheSites: 'other.example.org', cachePending: true
  }));
  assert.ok($('#speed-list').children.length > 0);
  assert.equal($('#cache-sites').value, 'other.example.org');
  assert.match($('#cache-result').textContent, /未确认清除/);
  assert.equal(writes.length, 0);
});

test('确认导入或恢复默认必须等候在途术语写入，排队的草稿不能覆盖确认结果', async () => {
  for (const reset of [false, true]) {
    for (const fail of [false, true]) {
      const { $, fire, local, storage, change, exportSettings, importSettings, reloads, elapse } = await setup();
      change({ aiBase: 'https://example.invalid', aiKey: 'mock', cacheSites: 'example.org' });
      const data = await exportSettings();
      data.preferences.glossary = 'New = 新';
      const gate = Promise.withResolvers(), set = local.set;
      local.set = async values => {
        if (values.glossary === 'Old = 旧') await gate.promise;
        await set(values);
      };
      for (const value of ['Old = 旧', 'Queued = 排队']) {
        await fire('#glossary', 'input', value);
        await fire('#glossary', 'change');
      }
      if (reset) await fire('#reset-settings');
      else await importSettings(data);
      await fire('#apply-config');
      assert.equal(reloads(), 0);
      assert.equal($('#apply-config').disabled, true);
      assert.equal($('#cancel-config').disabled, true);
      const escape = new Event('cancel', { cancelable: true });
      $('#confirm-config').dispatchEvent(escape);
      assert.equal(escape.defaultPrevented, true);
      await fire('#apply-config');
      await fire('#glossary', 'compositionend', 'Late = 旧的候选词');
      if (fail) gate.reject(new Error('quota'));
      else gate.resolve();
      await settle();
      await elapse(1000);
      assert.equal(reloads(), 1);
      assert.equal(storage.glossary, reset ? '' : data.preferences.glossary);
      assert.equal(storage.cacheSites, reset ? '' : 'example.org');
      assert.equal(storage.aiKey, 'mock');
      assert.equal(storage.aiBase, 'https://example.invalid');
    }
  }
});
