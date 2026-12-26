const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { version } = require('../extension/manifest.json');
const { setImmediate: settle } = require('node:timers/promises');

function load(context, path) {
  vm.runInContext(fs.readFileSync(require.resolve('../extension/' + path + '.js'), 'utf8'), context, { filename: path });
}
const privateData = {
  aiBase: 'https://tenant.private.invalid/account/path', aiKey: 'mock-key', aiModel: 'private-model',
  glossary: 'private-term', source: 'private-page', caption: 'private-caption', error: 'private-response'
};
const sensitive = /tenant|private|account\/path|mock-key|https?:\/\//;

function transport(get) {
  const store = {}, calls = [];
  const session = {
    getBytesInUse: async () => 0,
    get: get || (async () => structuredClone(store)),
    async set(data) { Object.assign(store, structuredClone(data)); }
  };
  const env = {
    chrome: { storage: { session } }, AbortSignal, setTimeout, clearTimeout, URL,
    fetch(...args) { calls.push(args); return env.reply(); }
  };
  env.self = env;
  vm.createContext(env);
  load(env, 'shared/languages');
  load(env, 'background/transport');
  const api = env.VersoTransport;
  const send = (kind = 'subtitle') => api.aiRequest([{ content: privateData.source }], privateData, kind);
  return { env, api, send, store, calls };
}

test('故障计数仅统计真实网络尝试，按固定类别归集，不保留原始响应、凭据或文本', async () => {
  for (const [status, code] of [[401, 'auth401'], [402, 'payment'], [403, 'auth403'], [400, 'model'],
    [422, 'model'], [404, 'endpoint'], [408, 'timeout'], [504, 'timeout'], [502, 'unavailable']]) {
    const { api, env, send, store, calls } = transport();
    env.reply = () => ({ ok: false, status, body: { cancel: async () => {} }, ...privateData });
    await assert.rejects(send(), error => error.status === status && !sensitive.test(error.message));
    const paused = [401, 402, 403].includes(status);
    if (paused) await assert.rejects(send(), error => error.status === status);
    const result = await api.health();
    assert.equal(calls.length, 1);
    assert.equal(result.service.status, paused ? status : 0);
    assert.equal(result.service.recent, code);
    assert.deepEqual({ ...result.service.failures }, { [code]: 1 });
    assert.doesNotMatch(JSON.stringify({ result, store }), sensitive);
  }
});

test('区分网络、超时、异常数据和模型错误，恢复后保留历史次数，换服务即清空', async () => {
  const { api, env, send, store } = transport();
  env.reply = () => { throw new Error(privateData.error); };
  await assert.rejects(send(), /网络/);
  env.reply = () => { throw Object.assign(Error(privateData.error), { name: 'TimeoutError' }); };
  await assert.rejects(send(), /超时/);
  env.reply = () => ({ ok: true, json: async () => { throw Error(privateData.error); } });
  await assert.rejects(send(), /格式/);
  env.reply = () => ({ ok: true, json: async () => ({ error: { code: 'unsupported_model', message: privateData.error } }) });
  await assert.rejects(send(), /模型/);
  assert.equal((await api.health()).service.recent, 'model');
  env.reply = () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) });
  await send();
  const recovered = await api.health();
  assert.equal(recovered.service.recent, '');
  assert.deepEqual({ ...recovered.service.failures }, { network: 1, timeout: 1, incomplete: 1, model: 1 });
  assert.doesNotMatch(JSON.stringify({ recovered, store }), sensitive);
  api.aiGate.reset();
  assert.deepEqual({ ...(await api.health()).service.failures }, {});
});

test('限流截止时间来自服务，重试被本地阻止不重复计数，旧连接迟到结果和其他模型测速不污染', async () => {
  const { api, env, send, calls } = transport();
  const now = Date.now();
  env.Date = { now: () => now };
  env.reply = () => ({ ok: false, status: 429, headers: { get: () => '37' } });
  await assert.rejects(send('page'), error => error.status === 429);
  await assert.rejects(send(), error => error.retryAfterMs === 37000);
  assert.equal(calls.length, 1);
  const { service } = await api.health();
  assert.deepEqual([service.until, service.captions, service.failures.limited], [now + 37000, now + 37000, 1]);
  api.aiGate.reset();
  const pending = Promise.withResolvers();
  env.reply = () => pending.promise;
  const old = send();
  await settle();
  api.aiGate.reset();
  pending.resolve({ ok: false, status: 403 });
  await assert.rejects(old, error => error.status === 403);
  env.reply = () => ({ ok: false, status: 401 });
  await assert.rejects(send('test'), error => error.status === 401);
  const latest = await api.health();
  assert.equal(latest.service.status, 0);
  assert.deepEqual({ ...latest.service.failures }, {});
});

test('后台重启后等待会话恢复，只读已知类别与有效数字，页面失联与服务故障独立记录', async () => {
  const pending = Promise.withResolvers();
  const { api, store, calls } = transport(() => pending.promise);
  let finished = false;
  const read = api.health().then(value => { finished = true; return value; });
  await settle();
  assert.equal(finished, false);
  pending.resolve({
    versoPause: { ...privateData, recent: 'private-response', status: 402,
      failures: { payment: 3, model: 'private-model', network: -1, 'private-page': 99 } },
    versoIssues: { disk: 2, page: 1, 'private-term': 3 }
  });
  const info = await read;
  assert.equal(info.service.status, 402);
  assert.equal(info.service.recent, '');
  assert.deepEqual({ ...info.service.failures }, { payment: 3 });
  api.diagnose('page');
  api.diagnose('private-term');
  assert.equal((await api.health()).page, 2);
  assert.equal(store.versoIssues.page, 2);
  assert.equal(calls.length, 0);
  assert.doesNotMatch(JSON.stringify({ info, store }), sensitive);
});

class Control extends EventTarget {
  dataset = {};
  classList = { toggle() {} };
  hidden = false;
  value = '';
  attrs = {};
  setAttribute(key, value) { this.attrs[key] = value; }
  removeAttribute(key) { delete this.attrs[key]; }
  click() { this.dispatchEvent(new Event('click')); }
  focus() { this.focused = true; }
  select() { this.selected = true; }
}

async function panel(data = { protected: true }, locale = 'zh-CN', connection = privateData) {
  const nodes = new Map(), timers = new Map(), copied = [], commands = [];
  const $ = key => {
    if (!nodes.has(key)) nodes.set(key, new Control());
    return nodes.get(key);
  };
  $('#diagnostics-report').hidden = true;
  const env = {
    $, URL, document: new EventTarget(), optionsReady: Promise.resolve(true),
    chrome: {
      runtime: { getManifest: () => ({ version }) },
      storage: {
        local: { get: async () => ({ ...connection }) },
        onChanged: { addListener(fn) { env.changed = fn; } }
      }
    },
    now: Date.now(), Date: class extends Date { static now() { return env.now; } },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    navigator: { clipboard: { async writeText(value) { copied.push(value); } } },
    async command(message) { commands.push(message.type); return env.data; },
    data, configured: true, endpoint: new URL(connection.aiBase).origin,
    committed: { aiModel: connection.aiModel }, incompatible: () => false
  };
  env.self = env;
  vm.createContext(env);
  load(env, 'shared/languages');
  load(env, 'options/options-i18n');
  env.Verso.setLocale(locale);
  env.tr = env.Verso.t;
  load(env, 'options/diagnostics');
  await settle();
  const toggle = async open => {
    $('#diagnostics').open = open;
    $('#diagnostics').dispatchEvent(new Event('toggle'));
    await settle();
  };
  await toggle(true);
  async function update(data) {
    env.data = data;
    env.changed({ versoPause: {} }, 'session');
    await settle();
  }
  return { $, env, copied, commands, toggle, timers, update };
}

test('预览、显隐本机信息和复制只读本机，用户核对后只复制白名单快照，中英文均不泄密', async () => {
  for (const lang of ['zh-CN', 'en']) {
    const { $, env, toggle, commands, copied, update } = await panel({
      protected: true, ...privateData, page: 2, icon: privateData.error,
      service: { status: 401, failures: { auth401: 3, timeout: privateData.aiKey }, ...privateData }
    }, lang);
    assert.match($('#health').textContent, /401/);
    assert.doesNotMatch($('#diagnostics-host').textContent + $('#diagnostics-model').textContent, sensitive);
    $('#diagnostics-reveal').click();
    await settle();
    assert.equal($('#diagnostics-host').textContent, 'tenant.private.invalid');
    assert.equal($('#diagnostics-model').textContent, 'private-model');
    $('#diagnostics-copy').click();
    $('#diagnostics-preview').click();
    const value = $('#diagnostics-text').value;
    assert.ok(value.includes(`Verso ${version}`));
    assert.match(value, /401.*× 3/);
    assert.match(value, /× 2/);
    assert.doesNotMatch(value, sensitive);
    if (lang === 'en') assert.doesNotMatch(value, /\p{Script=Han}/u);
    assert.equal(copied.length, 0);
    await update({ protected: true, page: 9 });
    $('#diagnostics-text').value = privateData.source;
    $('#diagnostics-copy').click();
    assert.equal(copied.length, 0);
    assert.equal($('#diagnostics-text').value, value);
    $('#diagnostics-copy').click();
    await settle();
    assert.deepEqual(copied, [value]);
    assert.ok(commands.every(type => type === 'VERSO_DIAGNOSTICS'));
    await toggle(false);
    assert.doesNotMatch($('#diagnostics-host').textContent + $('#diagnostics-model').textContent, sensitive);
    assert.equal($('#diagnostics-text').value, '');
    assert.equal($('#diagnostics-report').hidden, true);
    assert.equal(env.committed.aiModel, privateData.aiModel);
  }
});

test('实际模型采用服务别名，草稿不影响诊断，剪贴板被拒绝时可直接手动复制', async () => {
  const { $, env, copied } = await panel({ protected: true }, 'en',
    { ...privateData, aiBase: 'https://aihubmix.com/v1', aiModel: 'deepseek-flash' });
  assert.equal($('#diagnostics-host').textContent, 'aihubmix.com');
  assert.equal($('#diagnostics-model').textContent, 'deepseek-v4.1-flash');
  assert.equal($('#diagnostics-reveal').hidden, true);
  env.navigator.clipboard.writeText = async () => { throw Error(privateData.aiKey); };
  $('#diagnostics-preview').click();
  $('#diagnostics-copy').click();
  await settle();
  assert.equal(copied.length, 0);
  assert.equal($('#diagnostics-text').selected, true);
  assert.match($('#diagnostics-feedback').textContent, /manually/);
  assert.doesNotMatch($('#diagnostics-text').value + $('#diagnostics-feedback').textContent, /aihubmix|deepseek|mock-key/i);
});

test('延迟返回的诊断不覆盖较新结果，截止时停止倒计时，明确区分网页和字幕', async () => {
  const { $, env, update, timers, commands } = await panel();
  const pending = Promise.withResolvers();
  await update(pending.promise);
  await update({ protected: true, service: { recent: 'limited', until: env.now + 120000, captions: env.now + 15000 } });
  pending.resolve({ protected: true, service: { status: 401 } });
  await settle();
  assert.match($('#diagnostics-wait').textContent, /网页.*2 分钟后重试\n字幕.*15 秒后重试/);
  assert.equal(timers.size, 1);
  env.now += 15000;
  [...timers.keys()][0]();
  assert.doesNotMatch($('#diagnostics-wait').textContent, /字幕/);
  env.now += 105000;
  [...timers.keys()][0]();
  assert.equal($('#diagnostics-wait').hidden, true);
  assert.equal(timers.size, 0);
  assert.match($('#health').textContent, /可以重试/);
  assert.ok(commands.every(type => type === 'VERSO_DIAGNOSTICS'));
});

test('手动测试有独立的结果和截止提示，成功不清除网页历史失败次数', async () => {
  const { $, env, update } = await panel();
  await update({ protected: true, service: { probe: 'payment', recent: 'payment' } });
  assert.match($('#diagnostics-probe').textContent, /上次连接测试.*额度/);
  assert.match($('#diagnostics-advice').textContent, /余额/);
  assert.equal($('#diagnostics-failures').hidden, true);
  await update({ protected: true, service: { probe: 'limited', recent: 'limited', testUntil: env.now + 30000 } });
  assert.match($('#diagnostics-wait').textContent, /连接测试.*30 秒后重试/);
  await update({ protected: true, service: { probe: 'ok', failures: { network: 2 } } });
  assert.match($('#diagnostics-probe').textContent, /测试通过/);
  assert.match($('#diagnostics-failures').textContent, /网络连接失败 × 2/);
  assert.match($('#health').textContent, /历史失败/);
});

test('私有域名和模型中的凭据即使主动显示也不暴露，迟到的显示请求在关闭后失效', async () => {
  const { $, env, toggle } = await panel({ protected: true }, 'en',
    { ...privateData, aiBase: 'https://mock-key.invalid/v1', aiModel: 'path/mock-key' });
  $('#diagnostics-reveal').click();
  await settle();
  const profile = () => $('#diagnostics-host').textContent + $('#diagnostics-model').textContent;
  assert.doesNotMatch(profile(), sensitive);
  $('#diagnostics-reveal').click();
  const pending = Promise.withResolvers();
  env.chrome.storage.local.get = () => pending.promise;
  $('#diagnostics-reveal').click();
  await toggle(false);
  pending.resolve({ aiBase: env.endpoint, aiModel: env.committed.aiModel, aiKey: 'another-key' });
  await settle();
  assert.doesNotMatch(profile(), sensitive);
});

test('只提供有依据的排查建议，未配置、页面失联或后台读取失败时不自动测试', async () => {
  const { $, env, update, commands } = await panel({ protected: false });
  const advice = () => $('#diagnostics-advice').textContent;
  assert.match(advice(), /无法保护/);
  await update({ protected: true, page: 7 });
  assert.match(advice(), /刷新网页/);
  assert.match($('#diagnostics-issues').textContent, /网页连接中断 × 7/);
  await update({ protected: true, service: { recent: 'model' } });
  $('#diagnostics-action').click();
  assert.equal($('#model-options').focused, true);
  for (const [recent, text] of [['payment', /余额/], ['timeout', /超时/], ['network', /网络或代理/], ['auth403', /模型权限/]]) {
    await update({ protected: true, service: { recent } });
    assert.match(advice(), text);
  }
  env.configured = false;
  await update({ protected: true });
  assert.match(advice(), /密钥/);
  await update({ error: privateData.error });
  assert.match(advice(), /未能读取本机/);
  assert.ok(commands.every(type => type === 'VERSO_DIAGNOSTICS'));
});
