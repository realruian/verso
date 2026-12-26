const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(require.resolve('../extension/background/captions.js'), 'utf8');

const site = 'https://video.example:8080', embed = 'https://player.example';
const id = 'verso', tabId = 42;
const popup = { url: 'chrome-extension://verso/popup/popup.html', id };
const options = { url: 'chrome-extension://verso/options/options.html#general', id, frameId: 0 };
const frame = (origin = site, frameId = 0) => ({
  url: origin + '/video', tab: { id: tabId }, id, frameId, documentId: 'doc' + frameId
});

function extension() {
  const events = {};
  const event = key => ({ addListener(fn) { events[key] = fn; } });
  const env = { tab: { url: site + '/a' }, sites: {}, grants: new Set(), registered: [], injected: [], sent: [], events };
  const register = async spec => {
    if (env.noRegistration) throw new Error();
    env.registered = structuredClone(spec);
  };
  const chrome = {
    runtime: { id, getURL: name => 'chrome-extension://verso/' + name, onMessage: event('message'),
      onInstalled: event('install'), onStartup: event('startup') },
    storage: { onChanged: event('storage'), local: {
      get: async () => ({ captionSites: structuredClone(env.sites), target: 'zh-TW', uiLanguage: 'en' }),
      set: async ({ captionSites }) => {
        if (env.noWrite) throw new Error();
        env.writing?.resolve();
        if (env.writeGate) await env.writeGate.promise;
        env.sites = structuredClone(captionSites);
      }
    } },
    permissions: { contains: async ({ origins }) => origins.every(o => env.grants.has(o)), onRemoved: event('revoked') },
    tabs: {
      get: async () => env.tab,
      sendMessage: async (tab, message, options) => {
        env.sent.push(structuredClone({ tab, message, options }));
        return { ok: !env.disconnected };
      }
    },
    scripting: {
      getRegisteredContentScripts: async () => env.registered, updateContentScripts: register,
      registerContentScripts: register, unregisterContentScripts: () => register([]),
      executeScript: async request => {
        env.injected.push(structuredClone(request));
        env.injecting?.resolve();
        if (env.injection) await env.injection.promise;
      }
    }
  };
  env.confirmed = vm.runInNewContext(source + '\nVersoCaptionSites.confirmed', { chrome, URL, Verso: { defaults: { target: 'zh-CN' } },
    broadcast: async data => { env.recheck = structuredClone(data); },
    VersoTransport: { resume() { env.resumes = (env.resumes || 0) + 1; } },
    revisionsReady: Promise.resolve(), revisions: { connection: 7, glossary: 0, preset: 0 },
    pageFiles: ['content/content.js'], badge() {}, integer: x => Number.isSafeInteger(x) && x >= 0,
    only: (obj, fields) => Object.keys(obj).every(k => fields.includes(k)) });
  const send = (message, sender = popup) => new Promise(resolve => {
    if (!events.message(message, sender, value => resolve(structuredClone(value)))) resolve();
  });
  env.remember = (overrides, sender) => send({
    type: 'VERSO_REMEMBER_CAPTIONS', tabId, enabled: true, remember: true, site, embeds: [], ...overrides
  }, sender);
  env.forget = (overrides, sender = options) => send({ type: 'VERSO_FORGET_CAPTION_SITE', site, ...overrides }, sender);
  env.toggle = (enabled, sender) => send({ type: 'VERSO_CAPTION_TOGGLE', enabled, site, ...(!sender && { tabId }) }, sender);
  env.check = sender => send({ type: 'VERSO_PLAYER_READY', checkOnly: true }, sender);
  env.access = sender => send({ type: 'VERSO_PLAYER_READY', checkAccess: true }, sender);
  env.ready = (sender, manual = false) => send({ type: 'VERSO_PLAYER_READY', manual }, sender);
  return env;
}

test('撤回跨站授权后，打开过的手动播放器不能沿用旧许可，其他获准页面继续工作', async () => {
  const p = extension(), child = frame(embed, 7);
  p.grants.add('https://video.example/*').add(embed + '/*');
  assert.ok((await p.access(child)).ok);
  assert.ok((await p.ready(child, true)).ok);
  assert.ok((await p.toggle(true, child)).ok);
  const messages = p.sent.length, injections = p.injected.length, resumes = p.resumes;
  p.grants.delete(embed + '/*');
  // Before asynchronous site reconciliation and after it, the same rule applies.
  for (let i = 0; i < 2; i++) {
    assert.equal((await p.access(child)).ok, false);
    assert.equal((await p.ready(child, true)).ok, false);
    assert.deepEqual(await p.toggle(true, child), { ok: false, code: 'restricted' });
    assert.equal(p.sent.length, messages);
    assert.equal(p.injected.length, injections);
    assert.equal(p.resumes, resumes);
    await p.events.revoked();
  }
  assert.ok((await p.access(frame(site, 3))).ok);
  assert.ok((await p.toggle(false, child)).ok);
  p.grants.add(embed + '/*');
  assert.ok((await p.access(child)).ok);
  assert.ok((await p.ready(child, true)).ok);
  assert.equal(p.sent.at(-1).message.enabled, false);
});

test('开启还未写入时又要求关闭，其他窗口只读到最后确认的状态', async () => {
  const p = extension();
  p.grants.add('https://video.example/*');
  await p.remember({ enabled: false });
  p.writing = Promise.withResolvers();
  p.writeGate = Promise.withResolvers();
  const start = p.toggle(true);
  await p.writing.promise;
  const snapshot = p.confirmed();
  const stop = p.toggle(false);
  p.writeGate.resolve();
  assert.ok((await start).ok && (await stop).ok);
  assert.equal((await snapshot)[site].enabled, false);
});

test('记忆只接受弹窗对当前站点的明确选择，拒绝无权限、跨页、通配符、隐私窗口和 YouTube', async () => {
  const p = extension();
  assert.equal((await p.remember()).ok, false);
  p.grants.add('https://video.example/*');
  for (const request of [{ site: embed }, { embeds: [embed] }, { embeds: ['https://*.example'] },
    { embeds: ['https://video.example/a'] }, { enabled: 'true' }, { remember: 1 }, { debug: true }]) {
    assert.equal((await p.remember(request)).ok, false);
  }
  assert.equal((await p.remember({}, frame())).ok, false);
  assert.equal((await p.remember({}, { ...popup, id: 'other' })).ok, false);
  p.tab.incognito = true;
  assert.equal((await p.remember()).ok, false);
  p.tab = { url: 'https://www.youtube.com/watch?v=one' };
  p.grants.add('https://www.youtube.com/*');
  assert.equal((await p.remember({ site: 'https://www.youtube.com' })).ok, false);
  assert.deepEqual(p.sites, {});
  assert.deepEqual(p.registered, []);
});

test('精确匹配协议、主机、端口和嵌入关系，未获选择的页面不自动注入播放器', async () => {
  const p = extension();
  p.grants.add('https://video.example/*').add(embed + '/*');
  assert.equal((await p.ready(frame())).ok, false);
  assert.ok((await p.remember({ embeds: [embed, embed] })).ok);
  const [spec] = p.registered;
  assert.deepEqual(spec.matches, [embed + '/*', 'https://video.example/*']);
  assert.deepEqual(spec.js, ['content/video-probe.js']);
  assert.ok(spec.allFrames && spec.persistAcrossSessions);
  assert.equal(spec.runAt, 'document_idle');
  for (const other of ['https://video.example', 'http://video.example:8080', embed, 'https://news.example']) {
    p.tab.url = other;
    assert.equal((await p.ready(frame(other))).ok, false);
    assert.equal((await p.ready(frame(embed, 3))).ok, false);
  }
  p.tab = { url: site, incognito: true };
  assert.equal((await p.ready(frame())).ok, false);
  p.tab.incognito = false;
  assert.equal((await p.ready({ ...frame(), documentLifecycle: 'prerender' })).ok, false);
  assert.equal((await p.ready(frame('https://another.example', 1))).ok, false);
  assert.equal(p.injected.length, 0);
  assert.ok((await p.ready(frame(embed, 7))).ok);
  assert.deepEqual(p.injected[0].target, { tabId, documentIds: ['doc7'] });
  assert.deepEqual(p.sent[0].options, { documentId: 'doc7' });
  assert.equal(p.sent[0].message.enabled, true);
  assert.equal(p.sent[0].message.target, 'zh-TW');
  assert.equal(p.sent[0].message.uiLanguage, 'en');
  assert.equal(p.sent[0].message.revisions.connection, 7);
  assert.equal(p.resumes, undefined);
  await p.toggle(false);
  assert.equal(p.resumes, undefined);
  await p.toggle(true);
  assert.equal(p.resumes, 1);
});

test('临时打开未关联的播放器不改变父网站的自动开关', async () => {
  const p = extension();
  p.grants.add('https://video.example/*').add(embed + '/*');
  await p.remember({ enabled: false });
  assert.ok((await p.ready(frame(embed, 4), true)).ok);
  assert.equal(p.sent.at(-1).message.enabled, false);
  assert.ok((await p.toggle(true, frame(embed, 4))).ok);
  assert.deepEqual(p.sent.at(-1).options, { documentId: 'doc4' });
  assert.equal(p.sites[site].enabled, false);
  assert.ok((await p.toggle(true, frame())).ok);
  assert.equal(p.sites[site].enabled, true);
  assert.deepEqual(p.sent.at(-1).message.linked, [site]);
  await Promise.all([p.toggle(false), p.toggle(true), p.toggle(false)]);
  assert.equal(p.sites[site].enabled, false);
  await p.ready(frame());
  assert.equal(p.sent.at(-1).message.enabled, false);
  assert.ok((await p.remember({ remember: false })).ok);
  assert.deepEqual(p.registered, []);
});

test('启动修复注册，撤回嵌入站点和顶层权限会依次删除偏好并停止自动注入', async () => {
  const p = extension();
  p.grants.add('https://video.example/*').add(embed + '/*');
  p.sites = { [site]: { enabled: true, embeds: [embed] }, 'https://invalid.example': { enabled: 'yes' } };
  await p.events.startup();
  assert.equal(p.registered[0].matches.length, 2);
  assert.deepEqual(await p.check(frame(embed, 1)), { ok: true, enabled: true });
  assert.deepEqual(p.injected, []);
  p.grants.delete(embed + '/*');
  await p.events.revoked();
  assert.deepEqual(p.sites, { [site]: { enabled: true, embeds: [] } });
  assert.deepEqual(p.registered[0].matches, ['https://video.example/*']);
  assert.equal((await p.ready(frame(embed, 1))).ok, false);
  assert.deepEqual(p.recheck, { captionAccess: true });
  assert.equal((await p.check(frame(embed, 1))).ok, false);
  assert.equal((await p.check(frame())).ok, true);
  p.grants.clear();
  await p.events.revoked();
  assert.deepEqual(p.sites, {});
  assert.deepEqual(p.registered, []);
});

test('注册或写入失败会回滚，关字幕优先于保存，播放器失联时不保存自动开启', async () => {
  const p = extension();
  p.grants.add('https://video.example/*');
  p.noRegistration = true;
  assert.equal((await p.remember()).ok, false);
  assert.deepEqual(p.sites, {});
  p.noRegistration = false;
  p.noWrite = true;
  assert.equal((await p.remember()).ok, false);
  assert.deepEqual(p.registered, []);
  p.noWrite = false;
  await p.remember();
  p.noWrite = true;
  assert.equal((await p.toggle(false)).code, 'unsaved');
  assert.equal(p.sent.at(-1).message.enabled, false);
  p.noWrite = false;
  await p.toggle(false);
  p.disconnected = true;
  assert.equal((await p.toggle(true)).code, 'disconnected');
  assert.equal(p.sites[site].enabled, false);
});

test('设置页可按精确来源忘记网站，不需要打开原站，不影响同主机另一端口或共享嵌入源', async () => {
  const p = extension();
  const other = 'https://video.example:9090';
  p.grants.add('https://video.example/*').add(embed + '/*').add('https://solo.example/*');
  await p.remember({ embeds: [embed, 'https://solo.example'] });
  p.tab.url = other;
  await p.remember({ site: other, embeds: [embed], enabled: false });
  p.tab = null;
  assert.deepEqual(await p.forget(), { ok: true });
  assert.deepEqual(p.sites, { [other]: { enabled: false, embeds: [embed] } });
  assert.deepEqual(p.registered[0].matches, [embed + '/*', 'https://video.example/*']);
  assert.deepEqual(await p.forget({ site: other }, { id, url: options.url.split('#')[0] }), { ok: true });
  assert.deepEqual(p.registered, []);
  assert.deepEqual(p.sites, {});
  p.noWrite = p.noRegistration = true;
  assert.deepEqual(await p.forget(), { ok: true });
  assert.equal(p.grants.size, 3);
});

test('只接收扩展顶层设置页的单站移除指令，拒绝其他来源、额外字段及非规范来源', async () => {
  const p = extension();
  p.grants.add('https://video.example/*');
  await p.remember();
  for (const sender of [popup, frame(), { ...options, id: 'other' }, { ...options, frameId: 1 },
    { ...options, documentLifecycle: 'prerender' }, { ...options, url: options.url.replace('#general', '?debug') },
    { ...options, url: 'chrome-extension://else/options/options.html' }]) {
    assert.deepEqual(await p.forget({}, sender), { ok: false });
  }
  for (const extra of [{ tabId }, { enabled: false }, { embeds: [] }, { remember: false }]) {
    assert.deepEqual(await p.forget(extra), { ok: false });
  }
  for (const value of ['', null, [site], 'https://*.example', site + '/', site + '?q', 'file:///tmp/page',
    'https://user@video.example:8080', 'https://www.youtube.com', 'https://' + 'a'.repeat(2048)]) {
    assert.deepEqual(await p.forget({ site: value }), { ok: false });
  }
  assert.deepEqual(p.sites, { [site]: { enabled: true, embeds: [] } });
  assert.equal(p.registered.length, 1);
});

test('移除与弹窗保存串行处理；撤销注册或存储写入失败均保留原设置和脚本', async () => {
  const p = extension();
  p.grants.add('https://video.example/*');
  assert.deepEqual(await Promise.all([p.remember(), p.forget()]), [{ ok: true }, { ok: true }]);
  assert.deepEqual(p.sites, {});
  await p.remember();
  const original = structuredClone({ sites: p.sites, registered: p.registered });
  for (const key of ['noRegistration', 'noWrite']) {
    p[key] = true;
    assert.deepEqual(await p.forget(), { ok: false });
    assert.deepEqual({ sites: p.sites, registered: p.registered }, original);
    p[key] = false;
  }
  assert.deepEqual(await p.forget(), { ok: true });
  assert.deepEqual(await p.check(frame()), { ok: false, enabled: false });
  assert.deepEqual(await p.ready(frame()), { ok: false });
  assert.deepEqual(p.injected, []);
});

test('注入过程中忘记网站，迟到的自动播放不得重新开启，手动访问只能以关闭状态接入', async () => {
  for (const manual of [false, true]) {
    const p = extension();
    p.grants.add('https://video.example/*').add(embed + '/*');
    await p.remember({ embeds: [embed] });
    p.injecting = Promise.withResolvers();
    p.injection = Promise.withResolvers();
    const request = p.ready(frame(embed, 3), manual);
    await p.injecting.promise;
    const result = await p.forget();
    p.injection.resolve();
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(await request, { ok: manual });
    assert.equal(p.injected.length, 1);
    assert.equal(p.sent.length, Number(manual));
    if (manual) {
      assert.equal(p.sent[0].message.enabled, false);
      assert.equal(p.sent[0].message.remembered, false);
    }
  }
});
