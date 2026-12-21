// Run against the actual ZIP in an isolated Chromium profile. No API key or remote requests.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const manifest = require('../extension/manifest.json');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'verso-browser-'));
const unpacked = path.join(temp, 'extension');
const origin = 'https://aihubmix.com'; // An existing manifest host permission, fulfilled locally.
const fixture = origin + '/tests/live.html';

async function installation(context, page) {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const base = 'chrome-extension://' + new URL(worker.url()).host;
  assert.equal(await worker.evaluate(() => chrome.runtime.getManifest().version), manifest.version);
  // Only stub the transport. Keep Chrome messages, injection, queueing, parsing and rendering.
  await worker.evaluate(async () => {
    await chrome.storage.local.set({ uiLanguage: 'zh-CN', engine: 'ai', subtitleEngine: 'ai', aiBase: 'https://api.deepseek.com', aiKey: 'test', display: 'replace', scope: 'lazy', target: 'zh-CN' });
    globalThis.fetch = async (url, init) => {
      if (url !== 'https://api.deepseek.com/chat/completions') throw new Error('Unexpected endpoint');
      const texts = JSON.parse(JSON.parse(init.body).messages[1].content);
      if (texts.includes('A temporarily unavailable paragraph.')) {
        globalThis.attempts = (globalThis.attempts || 0) + 1;
        if (globalThis.attempts <= 3) throw new DOMException('Timed out', 'TimeoutError');
      }
      const values = texts.map(text => '译文 ' + text);
      return Response.json({ choices: [{ message: { content: JSON.stringify(values) } }] });
    };
  });
  await page.goto(fixture);
  const popup = await context.newPage();
  await page.bringToFront();
  await popup.goto(base + '/' + manifest.action.default_popup);
  await popup.waitForFunction(() => document.querySelector('#host').textContent === 'aihubmix.com');
  const id = await worker.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, fixture);
  const send = (type, extra = {}) => worker.evaluate(async ({ id, type, extra }) => {
    if (type === 'VERSO_STATUS') return chrome.tabs.sendMessage(id, { type }, { frameId: 0 });
    return chrome.tabs.sendMessage(id, { type, ...extra });
  }, { id, type, extra });
  const intro = page.locator('#intro');
  const original = await intro.innerText();
  await popup.locator('#primary').evaluate(button => button.click());
  await page.waitForFunction(() => document.querySelector('#intro').innerText.startsWith('译文'));
  assert.equal(await page.locator('[translate=no]').innerText(), 'Keep this sentence unchanged.');
  const last = page.locator('section:last-child');
  assert.match(await last.innerText(), /^Chapter 30/);
  await last.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('section:last-child').innerText.startsWith('译文'));
  await send('VERSO_SET_MODE', { mode: 'original' });
  assert.equal(await intro.innerText(), original);
  assert.match(await last.innerText(), /^Chapter 30/);
  await send('VERSO_SET_MODE', { mode: 'translated' });
  await page.evaluate(() => scrollTo(0, 0));
  await send('VERSO_SUBTITLES', { enabled: true, subtitleEngine: 'ai', target: 'zh-CN' });
  await page.waitForFunction(() => document.querySelector('video').textTracks[0].activeCues[0]?.text.startsWith('译文'));
  await send('VERSO_SUBTITLES', { enabled: false });
  assert.match(await page.evaluate(() => document.querySelector('video').textTracks[0].activeCues[0].text), /^(Welcome|The next)/);
  assert.equal((await send('VERSO_STATUS')).failed, 0);
  await page.evaluate(() => {
    const paragraph = document.createElement('p');
    paragraph.id = 'delayed';
    paragraph.textContent = 'A temporarily unavailable paragraph.';
    document.querySelector('#intro').after(paragraph);
  });
  const waitForState = async mode => {
    for (let i = 0; i < 100; i++) {
      const state = await send('VERSO_STATUS');
      if (state.mode === mode) return state;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Did not reach ' + mode);
  };
  const error = await waitForState('error');
  assert.equal(error.failed, 1);
  assert.match(error.message, /超时/);
  assert.equal(await page.locator('#delayed').innerText(), 'A temporarily unavailable paragraph.');
  const retry = await context.newPage();
  await page.bringToFront();
  await retry.goto(base + '/' + manifest.action.default_popup);
  await retry.waitForFunction(() => document.querySelector('#action').textContent === '重试失败的 1 段');
  await retry.locator('#primary').evaluate(button => button.click());
  await page.waitForFunction(() => document.querySelector('#delayed').innerText.startsWith('译文'));
  assert.equal((await waitForState('translated')).failed, 0);
  assert.equal(await worker.evaluate(() => globalThis.attempts), 4);
  console.log('ZIP: popup, injection, scroll, original, captions, timeout and retry passed');
}

async function check() {
  execFileSync('unzip', ['-q', path.join(root, 'dist', 'Verso-' + manifest.version + '.zip'), '-d', unpacked]);
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true, viewport: { width: 1280, height: 800 },
    args: ['--disable-extensions-except=' + unpacked, '--load-extension=' + unpacked]
  });
  try {
    context.setDefaultTimeout(12000);
    // Chrome may reuse the initial blank tab for the first-run options page.
    // Wait for that navigation before opening a dedicated fixture tab.
    const installed = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const optionsURL = new URL('/' + manifest.options_page + '#services', installed.url()).href;
    const deadline = Date.now() + 12000;
    while (!context.pages().some(tab => tab.url() === optionsURL)) {
      if (Date.now() >= deadline) throw new Error('First-run options page did not open');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const options = context.pages().find(tab => tab.url() === optionsURL);
    await options.locator('#services:not([hidden]) #manage.arc-btn--primary').waitFor();
    assert.equal(await options.locator('#speed-content').isVisible(), false);
    await options.locator('#manage').click();
    await options.waitForFunction(() => document.activeElement.id === 'ai-key');
    await options.keyboard.press('Escape');
    await options.waitForFunction(() => document.activeElement.id === 'manage');
    console.log('ZIP: first-run services, key focus and Escape passed');
    const page = await context.newPage();
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.protocol === 'chrome-extension:') return route.continue();
      const file = path.resolve(root, '.' + url.pathname);
      if (url.origin !== origin || !['tests', 'extension'].some(dir => file.startsWith(path.join(root, dir) + path.sep))) return route.abort();
      return route.fulfill({ path: file });
    });
    await installation(context, page);
    for (const file of ['layout.html', 'page.html?suite']) {
      await page.goto(origin + '/tests/' + file);
      const layout = file === 'layout.html';
      await page.waitForFunction(layout => layout ? !!window.report : !!window.suiteReport, layout, { timeout: 150000 });
      const reports = await page.evaluate(layout => layout ? [window.report] : window.suiteReport.cases, layout);
      assert.ok(reports.length);
      for (const report of reports) {
        assert.ok(!report.error, report.name + ': ' + report.error);
        assert.ok(report.results.length);
        assert.deepEqual(report.results.filter(r => !r.ok), [], report.name);
      }
      console.log(file, reports.reduce((n, r) => n + r.results.length, 0), 'checks passed');
    }
  } finally {
    await context.close();
  }
}
check().finally(() => fs.rmSync(temp, { recursive: true, force: true })).catch(err => {
  console.error(err);
  process.exitCode = 1;
});
