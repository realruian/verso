// Run with node tests/usage.browser.js and a local playwright-core + Chromium.
// The profile and extension copy are disposable. All fixtures and responses
// stay in this process. No API key, permissions dialog or network is needed.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: pause } = require('node:timers/promises');
const manifest = require('../extension/manifest.json');
const origin = 'https://aihubmix.com'; // Already covered by the extension's manifest.
const sub = 'https://reader.aihubmix.com/usage-child';
const nested = 'https://nested.aihubmix.com/usage-nested';
const replacement = 'https://reader.aihubmix.com/usage-replacement';
const blocked = 'https://blocked.invalid/usage-child';
const first = ['Start here', 'Read this chapter 😀', 'Search', 'In a frame'];
const last = 'The end of this article';
const added = 'A newly loaded paragraph';
const article = '<!doctype html><html lang="en"><meta charset="utf-8"><body>' +
  '<h1>' + first[0] + '</h1><p id="lead">' + first[1] + '</p><input id="entry" placeholder="' + first[2] + '">' +
  '<p hidden>Hidden text</p><p contenteditable="true">Private draft</p><p translate="no">No translation</p>' +
  '<p id="closed" style="display:none">Hidden panel</p><p>简体中文</p>' +
  '<iframe src="' + sub + '"></iframe><iframe src="' + blocked + '"></iframe>' +
  '<div style="height:4400px"></div><p id="tail">' + last + '</p></body></html>';
const fixture = new Map([
  [origin + '/usage', article],
  [sub, '<!doctype html><p>' + first[3] + '</p><iframe src="' + nested + '"></iframe>'],
  [nested, '<!doctype html><p>简体中文</p>'],
  [replacement, '<!doctype html><p>A different document</p>'],
  [blocked, '<!doctype html><p>Do not count me</p>'],
  [origin + '/next', '<!doctype html><p>Next</p>']
]);
const size = lines => lines.reduce((sum, line) => sum + [...line].length, 0);
const embedded = [
  { id: 'nested', outer: 'Front page', inner: 'Intro in the article', skipped: true },
  { id: 'distant', outer: 'Outer page', inner: 'Far embedded content', skipped: false }
];
for (const { id, outer, inner, skipped } of embedded) {
  const child = 'https://reader.aihubmix.com/usage-' + id;
  fixture.set(origin + '/usage-' + id, '<!doctype html><p>' + outer + '</p>' +
    (skipped ? '' : '<div style="height:6500px"></div>') +
    '<iframe width="650" height="500" src="' + child + '"></iframe>');
  fixture.set(child, '<!doctype html><p>' + inner + '</p>' +
    (skipped ? '<iframe src="' + blocked + '"></iframe>' : ''));
}

async function until(check, label) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await pause(40);
  }
  throw Error('Timed out waiting for ' + label);
}

async function usage(context, page, worker) {
  const popupURL = new URL('/' + manifest.action.default_popup, worker.url()).href;
  const screenshots = process.argv.includes('--screenshots') && fs.mkdtempSync(path.join(os.tmpdir(), 'verso-usage-images-'));
  if (screenshots) console.log('Popup previews in', screenshots);
  const errors = [];
  await worker.evaluate(async () => {
    const gate = Promise.withResolvers();
    self.usageTest = { sent: [], release: gate.resolve };
    self.fetch = async (url, init) => {
      if (url !== 'https://example.invalid/chat/completions') throw Error('Unexpected fixture endpoint');
      const texts = JSON.parse(JSON.parse(init.body).messages[1].content).map(row => typeof row === 'string' ? row : row.source);
      self.usageTest.sent.push(...texts);
      await gate.promise;
      return Response.json({ choices: [{ message: { content: JSON.stringify(texts.map(t => '译文 ' + t)) } }] });
    };
    await chrome.storage.local.set({
      uiLanguage: 'zh-CN', aiBase: 'https://example.invalid', aiKey: 'fixture', aiModel: 'fixture',
      display: 'replace', scope: 'lazy', target: 'zh-CN'
    });
  });
  const sent = () => worker.evaluate(() => self.usageTest.sent);
  const permissions = () => worker.evaluate(() => chrome.permissions.getAll());
  const before = await permissions();
  await page.route('**/*', route => {
    const body = fixture.get(route.request().url());
    // A cross-origin child can use the browser's fallback encoding instead
    // of inheriting the top document's meta charset.
    return body ? route.fulfill({ contentType: 'text/html; charset=utf-8', body }) : route.abort();
  });
  await page.goto(origin + '/usage');
  const childText = page.frameLocator('iframe').first().frameLocator('iframe').locator('p');
  assert.deepEqual(await childText.evaluate(p => [p.ownerDocument.characterSet, p.textContent]),
    ['UTF-8', '简体中文'], 'The nested frame must contain Chinese text already in the target language');
  await page.locator('#entry').fill('Private form input');
  const initial = await page.evaluate(() => {
    window.changes = 0;
    new MutationObserver(() => changes++).observe(document.body, {
      subtree: true, attributes: true, characterData: true, childList: true
    });
    return document.body.innerHTML;
  });
  const tabId = await worker.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, page.url());
  const isolated = () => worker.evaluate(async tabId => (await chrome.scripting.executeScript({
    target: { tabId }, func: () => ({ segments: !!globalThis.VersoSegments, active: !!globalThis.__verso })
  }))[0].result, tabId);
  let popup;
  async function open(width = 344, colorScheme = 'light') {
    if (popup && !popup.isClosed()) await popup.close();
    popup = await context.newPage();
    popup.on('pageerror', error => errors.push(error.message));
    await popup.setViewportSize({ width, height: 600 });
    await popup.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.bringToFront();
    await popup.goto(popupURL);
    await popup.locator('#usage summary').waitFor();
    assert.equal(await popup.locator('#usage').evaluate(d => d.open), false);
    await popup.bringToFront();
  }
  const keyboard = async key => {
    await popup.locator('#usage summary').focus();
    // Native details.open changes before its toggle event. Wait for the
    // popup listener to start the new count, not text left from the last one.
    await popup.evaluate(() => {
      window.usageToggled = false;
      document.querySelector('#usage').addEventListener('toggle', () => { window.usageToggled = true; }, { once: true });
    });
    await popup.keyboard.press(key);
    await popup.waitForFunction(() => window.usageToggled);
  };
  const read = id => popup.locator('#usage-' + id).innerText();
  async function summary(expected) {
    await popup.waitForFunction(() => /已发现|section[s]? found|无法统计|Couldn’t count/.test(document.querySelector('#usage-summary').textContent));
    assert.equal(await read('summary'), expected);
  }
  async function layout(name) {
    const metrics = await popup.evaluate(() => ({
      width: innerWidth, height: document.body.offsetHeight,
      over: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - innerWidth,
      dark: document.documentElement.dataset.theme === 'dark'
    }));
    assert.ok(metrics.over <= 1 && metrics.height <= 600, name + ' ' + JSON.stringify(metrics));
    if (screenshots) await popup.locator('body').screenshot({ path: path.join(screenshots, name + '.png'), animations: 'disabled' });
    return metrics;
  }
  try {
    await open();
    const collapsed = await layout('idle');
    assert.deepEqual(await isolated(), { segments: false, active: false });
    await keyboard('Enter');
    const all = [...first, last];
    await summary('已发现 5 段 · 原文 ' + size(all) + ' 个字符');
    assert.ok((await read('scope')).includes('附近约 4 段，原文 ' + size(first) + ' 个字符'));
    assert.match(await read('scope'), /含 2 个可访问的嵌入页.*部分内容未计入/);
    assert.equal(await popup.locator('#primary').isEnabled(), true);
    assert.ok((await layout('preview')).height > collapsed.height);
    await keyboard('Space');
    await popup.locator('#usage-summary').waitFor({ state: 'hidden' });
    await keyboard('Enter');
    await summary('已发现 5 段 · 原文 ' + size(all) + ' 个字符');
    assert.deepEqual(await isolated(), { segments: true, active: false });
    assert.equal(await page.evaluate(() => window.changes), 0);
    assert.equal(await page.evaluate(() => document.body.innerHTML), initial);
    assert.equal(await page.locator('#entry').inputValue(), 'Private form input');
    assert.deepEqual(await sent(), []);
    await page.evaluate(added => {
      document.querySelector('#closed').remove();
      const p = document.createElement('p');
      p.textContent = added;
      document.querySelector('#lead').after(p);
    }, added);
    all.push(added);
    await popup.locator('#usage-refresh').focus();
    await popup.keyboard.press('Enter');
    await popup.waitForFunction(() => document.querySelector('#usage-summary').textContent.includes('6 段'));
    await summary('已发现 6 段 · 原文 ' + size(all) + ' 个字符');
    assert.equal(await popup.evaluate(() => document.activeElement.id), 'usage-refresh');
    await popup.locator('#usage-refresh').evaluate(button => { for (let i = 0; i < 5; i++) button.click(); });
    await popup.waitForFunction(() => document.querySelector('#usage-refresh').getAttribute('aria-disabled') === 'false');
    await popup.locator('#lazy').evaluate(input => input.click());
    await popup.waitForFunction(() => document.querySelector('#usage-scope').textContent.includes('整页'));
    await popup.locator('#lazy').evaluate(input => input.click());
    await popup.waitForFunction(() => document.querySelector('#usage-scope').textContent.includes('附近约 5 段'));
    assert.deepEqual(await sent(), []);
    assert.deepEqual(await permissions(), before);
    console.log('Idle, keyboard, local count, authorized frames, hidden content and refresh passed');

    await page.bringToFront();
    await popup.locator('#primary').evaluate(button => button.click());
    await until(async () => (await sent()).length === 5, 'foreground and child frame requests');
    await open();
    await keyboard('Enter');
    await summary('已发现 6 段 · 原文 ' + size(all) + ' 个字符');
    await popup.waitForFunction(() => document.querySelector('#usage-progress').textContent.includes('翻译中 5'),
      undefined, { timeout: 2500 });
    assert.match(await read('progress'), /已完成 0.*排队中 1.*翻译中 5/);
    await layout('in-progress');
    await worker.evaluate(() => self.usageTest.release());
    await page.bringToFront();
    await page.waitForFunction(() => document.querySelector('#lead').innerText.startsWith('译文 '));
    await popup.waitForFunction(() => document.querySelector('#usage-progress').textContent.includes('已完成 5'));
    await popup.waitForFunction(() => document.querySelector('#usage-scope').textContent.includes('含 2 个'));
    assert.match(await popup.locator('#status').textContent(), /有 1 处嵌入内容无法翻译/);
    assert.equal(await page.frameLocator('iframe').first().locator('p').innerText(), '译文 ' + first[3]);
    assert.equal(await page.locator('#tail').innerText(), last);
    assert.doesNotMatch(JSON.stringify(await sent()), /Hidden|Private|Do not count|简体中文|No translation/);
    await page.locator('#tail').scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector('#tail').innerText.startsWith('译文 '));
    await popup.waitForFunction(() => document.querySelector('#usage-progress').textContent.includes('已完成 6'));
    assert.match(await read('progress'), /排队中 0/);
    assert.deepEqual((await sent()).sort(), all.slice().sort());
    for (const text of [last, '译文 ' + last]) {
      await popup.locator('#primary').evaluate(button => button.click());
      await page.waitForFunction(text => document.querySelector('#tail').innerText === text, text);
      await popup.waitForFunction(() => !document.querySelector('#primary').disabled);
      await summary('已发现 6 段 · 原文 ' + size(all) + ' 个字符');
    }
    assert.equal((await sent()).length, all.length);
    console.log('Live queue, scrolling, original character count and repeated view changes passed');

    await worker.evaluate(() => chrome.storage.local.set({ uiLanguage: 'en' }));
    await open(280, 'dark');
    await keyboard('Enter');
    await summary('6 sections found · ' + size(all) + ' source characters');
    assert.equal((await layout('narrow-dark')).dark, true);
    assert.equal(await popup.locator('#status').textContent(), 'Embedded content skipped: 1.');
    await page.evaluate(url => { document.querySelector('iframe').src = url; }, replacement);
    await page.frameLocator('iframe').first().getByText('A different document').waitFor();
    await popup.waitForFunction(() => document.querySelector('#usage-summary').textContent.includes('5 sections'));
    assert.doesNotMatch(await read('scope'), /Includes/);
    assert.equal(await popup.locator('#status').textContent(), 'Embedded content skipped: 2.');
    assert.equal((await sent()).length, all.length);
    await page.goto(origin + '/next');
    await open(280, 'dark');
    await keyboard('Enter');
    await summary('1 section found · 4 source characters');
    await layout('narrow-preview');
    const characters = await page.evaluate(() => {
      const article = document.createDocumentFragment();
      let chars = 4;
      for (let i = 0; i < 2400; i++) {
        const p = document.createElement('p');
        p.textContent = 'A long article with paragraph number ' + i;
        article.append(p);
        chars += p.textContent.length;
      }
      document.body.append(article);
      return chars;
    });
    await popup.locator('#usage-refresh').click();
    await popup.waitForFunction(() => document.querySelector('#usage-summary').textContent.includes('2,401'));
    await summary('2,401 sections found · ' + characters.toLocaleString('en') + ' source characters');
    await layout('narrow-article');
    assert.deepEqual(await isolated(), { segments: true, active: false });
    assert.equal(await popup.locator('#primary').isEnabled(), true);
    await popup.locator('#usage-refresh').evaluate(button => button.click());
    await page.goto(origin + '/usage');
    await popup.waitForFunction(() => document.querySelector('#usage-summary').textContent.includes('Couldn’t count'));
    await open(344, 'light');
    await keyboard('Enter');
    await summary('5 sections found · ' + size([...first, last]) + ' source characters');
    assert.equal((await sent()).length, all.length);
    assert.deepEqual(await permissions(), before);
    console.log('Narrow dark layout, language, navigation and permission isolation passed');

    await popup.close();
    await worker.evaluate(() => chrome.storage.local.set({ uiLanguage: 'zh-CN' }));
    const status = () => popup.evaluate(tabId => chrome.runtime.sendMessage({ type: 'VERSO_GET_STATE', tabId }), tabId);
    for (const { id, outer, inner, skipped } of embedded) {
      await page.goto(origin + '/usage-' + id);
      const start = (await sent()).length;
      await open();
      await keyboard('Enter');
      await summary('已发现 2 段 · 原文 30 个字符');
      const preview = await read('scope');
      assert.match(preview, skipped ? /附近约 2 段，原文 30 个字符/ : /附近约 1 段，原文 10 个字符/);
      assert.match(preview, /含 1 个可访问的嵌入页/);
      assert.equal(preview.includes('部分内容未计入'), skipped);
      assert.equal((await sent()).length, start);
      await page.bringToFront();
      await Promise.all([popup.waitForEvent('close'), popup.locator('#primary').click()]);
      await until(async () => (await sent()).length >= start + (skipped ? 2 : 1), 'first embedded viewport');
      await open();
      await keyboard('Enter');
      await until(async () => {
        const s = await status();
        return s?.mode === 'translated' && s.total === 2 && s.completed === (skipped ? 2 : 1);
      }, 'embedded progress');
      const s = await status();
      assert.deepEqual([s.includedFrames, s.sourceChars, s.queued, s.deferred, s.blockedFrames, s.completion],
        skipped ? [1, 30, 0, 0, 1, 'partial'] : [1, 30, 1, 1, 0, 'visible']);
      await summary('已发现 2 段 · 原文 30 个字符');
      assert.equal((await read('scope')).includes('部分内容未计入'), skipped);
      if (skipped) {
        assert.match(await popup.locator('#status').textContent(), /有 1 处嵌入内容无法翻译/);
      } else {
        assert.deepEqual((await sent()).slice(start), [outer]);
        await page.bringToFront();
        await page.locator('iframe').scrollIntoViewIfNeeded();
        await until(async () => (await status()).completed === 2, 'embedded page scrolled into view');
        assert.equal((await status()).completion, 'full');
      }
      assert.deepEqual((await sent()).slice(start).sort(), [outer, inner].sort());
    }
    assert.deepEqual(await permissions(), before);
    assert.deepEqual(errors, []);
    console.log('Nested inaccessible documents and distant frames match the live translation queue');
  } finally {
    if (popup && !popup.isClosed()) await popup.close();
  }
}

async function check(context, { worker }) {
  await usage(context, await context.newPage(), worker);
}

module.exports = check;
if (require.main === module) {
  const { isolated } = require('./offline-browser');
  const archive = process.argv.slice(2).find(arg => arg !== '--screenshots');
  isolated(check, archive).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
