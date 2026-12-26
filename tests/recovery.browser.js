'use strict';
// Same-path updates, a live document and a suspended worker are different cases.
// Use only locally built ZIPs: node tests/recovery.browser.js BASE.zip NEXT.zip
const assert = require('node:assert/strict');
const { isolated, reload, until } = require('./offline-browser');

const url = 'https://aihubmix.com/reading';
const article = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Research and testing</title>' +
  '<body><main><p id="line">The mountain trail is open for visitors.</p>' +
  '<p>Here is the <a href="/next">reading guide</a> before you leave.</p>' +
  '<button id="btn" title="Start reading">Open the side panel</button>' +
  '<textarea id="draft" placeholder="Write a note"></textarea>' +
  '<div contenteditable="true">Pin to my reading list</div></main><iframe src="/frame"></iframe></body></html>';
const frame = '<!doctype html><p>Read your notes offline before leaving.</p>';

async function attach(worker) {
  return worker.evaluate(() => {
    self.calls = [];
    self.fetch = async (url, params) => {
      if (url !== 'https://api.deepseek.com/chat/completions') throw Error('Unexpected endpoint');
      const items = JSON.parse(JSON.parse(params.body).messages[1].content).map(row => typeof row === 'string' ? row : row.source);
      self.calls.push(...items);
      return Response.json({ choices: [{ message: { content: JSON.stringify(items.map(s => '译文 ' + s)) } }] });
    };
    return chrome.runtime.id;
  });
}

// Ask Chrome to stop the real MV3 worker without reloading the extension, clearing
// storage.session or detaching the page's content scripts.
async function stopWorker(context, popup, worker) {
  const client = await context.newCDPSession(popup);
  try {
    let version;
    client.on('ServiceWorker.workerVersionUpdated', event => {
      for (const item of event.versions) {
        if (item.scriptURL === worker.url() && item.status === 'activated') version = item;
      }
    });
    await client.send('ServiceWorker.enable');
    await until(() => version?.runningStatus === 'running', 'running extension worker');
    await client.send('ServiceWorker.stopWorker', { versionId: version.versionId });
    await until(() => version?.runningStatus === 'stopped', 'service worker stopped');
  } finally { await client.detach(); }
}

async function recovery(display, base, candidate, childOnly = false) {
  await isolated(async (ctx, { worker, install }) => {
    const errors = [];
    ctx.on('weberror', event => errors.push(event.error().message));
    const id = await attach(worker);
    await worker.evaluate(display => chrome.storage.local.set({
      uiLanguage: 'zh-CN', engine: 'ai', subtitleEngine: 'ai', aiBase: 'https://api.deepseek.com',
      aiKey: 'fixture', target: 'zh-CN', scope: 'full', display
    }), display);
    const page = await ctx.newPage();
    let loads = 0;
    await ctx.route(url, route => {
      loads++;
      const shell = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
        '<main><p id="line">已有中文</p><a href="/next">下一页</a><textarea id="draft"></textarea></main>' +
        '<iframe src="/frame"></iframe>';
      return route.fulfill({ contentType: 'text/html', body: childOnly ? shell : article });
    });
    await ctx.route('https://aihubmix.com/frame', route => route.fulfill({ contentType: 'text/html', body: frame }));
    await page.goto(url);
    await page.locator('#draft').fill('USER_DRAFT');
    const tabId = await worker.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, url);
    let popup;
    async function inspect() {
      if (popup && !popup.isClosed()) await popup.close();
      popup = await ctx.newPage();
      await page.bringToFront();
      await popup.goto('chrome-extension://' + id + '/popup/popup.html');
      await popup.waitForFunction(() => document.querySelector('#host')?.textContent === 'aihubmix.com' &&
        (!document.querySelector('#primary').disabled || !document.getElementById('feedback').hidden));
    }
    const send = (type, options) => popup.evaluate(m => chrome.runtime.sendMessage(m), { type, tabId, ...options });
    const status = () => send('VERSO_GET_STATE');
    const calls = () => worker.evaluate(() => self.calls);
    const click = name => popup.locator('#' + name).evaluate(b => b.click());
    const state = () => page.evaluate(() => ({
      title: document.title, paragraph: document.querySelector('#line').innerText,
      text: document.querySelector('main').innerText,
      draft: document.querySelector('#draft').value, link: document.querySelector('a').getAttribute('href'),
      frames: document.querySelector('iframe').contentDocument.body.innerText,
      translations: document.querySelectorAll('verso-tr').length
    }));
    async function translated() {
      await page.waitForFunction(childOnly => (childOnly || document.querySelector('#line').innerText.includes('译文')) &&
        document.querySelector('iframe').contentDocument.body.innerText.includes('译文'), childOnly);
      await inspect();
      await until(async () => {
        const s = await status();
        return s.mode === 'translated' && s.completed === s.total && s.total > 0;
      }, 'translated page and subframe');
      assert.ok((await calls()).length);
      assert.ok(!(await calls()).some(s => /译文|USER_DRAFT|my reading list/.test(s)));
    }

    await inspect();
    await click('primary');
    await translated();
    const first = await state();
    assert.equal(first.draft, 'USER_DRAFT');
    assert.equal(first.link, '/next');
    assert.equal(first.translations > 0, !childOnly && display === 'bilingual');
    await popup.close();
    install(candidate);
    worker = await reload(ctx, worker);
    assert.equal(await attach(worker), id);
    await inspect();
    await popup.locator('#resolve').waitFor();
    assert.match(await popup.locator('#status').innerText(), /保存.*刷新/);
    assert.equal(await popup.locator('#primary').isEnabled(), false);
    assert.equal(await popup.locator('#usage').isVisible(), false);
    const stale = await status();
    assert.ok(stale.needsRefresh && stale.refreshDocument);
    // A stale popup/shortcut can bypass the button. The receiver still refuses it.
    const attempt = await send('VERSO_START', { target: 'zh-CN' });
    assert.ok(!attempt.ok && attempt.needsRefresh);
    assert.equal(attempt.refreshDocument, stale.refreshDocument);
    assert.deepEqual(await state(), first);
    assert.deepEqual(await calls(), []);
    assert.equal(loads, 1);
    await Promise.all([page.waitForEvent('load'), click('resolve')]);
    assert.equal(loads, 2);
    assert.deepEqual(await calls(), []);
    const clean = await state();
    assert.equal(clean.translations, 0);
    assert.doesNotMatch(clean.text, /译文/);
    await inspect();
    assert.ok(await popup.locator('#primary').isEnabled());
    await click('primary');
    await translated();
    const active = await status();
    assert.equal(active.includedFrames, 1);
    assert.equal((await state()).translations, first.translations);
    await stopWorker(ctx, popup, worker);
    const after = await status();
    // Chromium can reuse the same DevTools target for a restarted worker.
    // Its JS global must still be fresh when woken by the popup.
    await until(() => ctx.serviceWorkers().some(w => new URL(w.url()).host === id), 'worker reactivated');
    worker = ctx.serviceWorkers().find(w => new URL(w.url()).host === id);
    assert.equal(await worker.evaluate(() => typeof self.calls), 'undefined');
    assert.equal(await attach(worker), id);
    assert.equal(after.mode, 'translated');
    for (const key of ['total', 'completed', 'sourceChars', 'includedFrames']) assert.equal(after[key], active[key], key);
    assert.ok((await send('VERSO_SET_MODE', { mode: 'original' })).ok);
    await until(async () => !(await state()).frames.includes('译文'), 'child frame original');
    assert.deepEqual(await state(), clean);
    assert.ok((await send('VERSO_SET_MODE', { mode: 'translated' })).ok);
    await until(async () => (await state()).frames.includes('译文'), 'child translated with no network');
    assert.ok((await send('VERSO_SET_MODE', { mode: 'original' })).ok);
    await until(async () => !(await state()).frames.includes('译文'), 'restored again');
    assert.deepEqual(await state(), clean);
    assert.deepEqual(await calls(), []);
    await popup.close();
    worker = await reload(ctx, worker);
    assert.equal(await attach(worker), id);
    await inspect();
    assert.ok(!(await status()).needsRefresh);
    assert.ok(await popup.locator('#primary').isEnabled());
    assert.deepEqual(await calls(), []);
    assert.equal(loads, 2);
    assert.deepEqual(errors, []);
    console.log('Recovery passed:', display, childOnly ? 'child only' : 'main + child',
      'draft, explicit reload, worker restart, frame totals, clean restore.');
  }, base);
}

async function check(base, candidate) {
  for (const display of ['replace', 'bilingual']) {
    await recovery(display, base, candidate);
    // Legacy builds cannot mark a translated child. Exercise our own marker
    // with a clean parent, then reload the same archive in place.
    await recovery(display, candidate, candidate, true);
  }
}
module.exports = check;
if (require.main === module) check(...process.argv.slice(2)).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
