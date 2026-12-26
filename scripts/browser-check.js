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
const archive = path.join(root, 'dist', 'Verso-' + manifest.version + '.zip');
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
      const texts = JSON.parse(JSON.parse(init.body).messages[1].content).map(row => typeof row === 'string' ? row : row.source);
      if (texts.includes('A temporarily unavailable paragraph.')) {
        globalThis.attempts = (globalThis.attempts || 0) + 1;
        if (globalThis.attempts <= 3) throw new DOMException('Timed out', 'TimeoutError');
      }
      const values = texts.map(text => '译文 ' + text);
      return Response.json({ choices: [{ message: { content: JSON.stringify(values) } }] });
    };
  });
  await page.goto(fixture);
  assert.equal(await page.evaluate(() => window.playback), 'playing', 'Native video playback failed');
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
  await page.waitForFunction(() => document.querySelector('iframe').contentDocument?.querySelector('p')?.textContent.startsWith('译文'));
  assert.equal(await page.frameLocator('iframe').locator('p').innerText(), '译文 Independent frame text.');
  assert.match(await page.locator('section:last-child').innerText(), /^Chapter 30/);
  const chapters = [1, 30, 15, 1];
  for (const n of chapters) {
    const section = page.locator('section').nth(n - 1);
    await section.scrollIntoViewIfNeeded();
    await page.waitForFunction(n => document.querySelectorAll('section')[n - 1].innerText.startsWith('译文'), n);
    assert.match(await section.innerText(), new RegExp('^译文 Chapter ' + n + ' '));
  }
  for (let i = 0; i < 2; i++) {
    await send('VERSO_SET_MODE', { mode: 'original' });
    assert.equal(await intro.innerText(), original);
    assert.doesNotMatch(await page.locator('main').innerText(), /译文/);
    await send('VERSO_SET_MODE', { mode: 'translated' });
    await page.waitForFunction(() => document.querySelector('#intro').innerText.startsWith('译文'));
    assert.equal(await intro.innerText(), '译文 ' + original);
    assert.equal(await page.locator('[translate=no]').innerText(), 'Keep this sentence unchanged.');
  }
  await page.evaluate(() => scrollTo(0, 0));
  const cues = () => page.evaluate(() => Array.from(document.querySelector('video').textTracks[0].cues, cue => cue.text));
  const originals = await cues();
  await send('VERSO_SUBTITLES', { enabled: true, subtitleEngine: 'ai', target: 'zh-CN' });
  const active = () => document.querySelector('video').textTracks[0].activeCues[0]?.text;
  await page.waitForFunction(() => document.querySelector('video').textTracks[0].activeCues[0]?.text.startsWith('译文'));
  const first = await page.evaluate(active);
  await page.waitForFunction(first => {
    const next = document.querySelector('video').textTracks[0].activeCues[0]?.text;
    return next?.startsWith('译文') && next !== first;
  }, first);
  await send('VERSO_SUBTITLES', { enabled: false });
  assert.deepEqual(await cues(), originals);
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
  assert.equal(error.errorCode, 'timeout');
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
  execFileSync('unzip', ['-q', archive, '-d', unpacked]);
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true, offline: true, viewport: { width: 1280, height: 800 },
    args: ['--disable-extensions-except=' + unpacked, '--load-extension=' + unpacked,
      '--disable-background-networking', '--disable-component-update', '--proxy-server=127.0.0.1:9',
      '--proxy-bypass-list=<-loopback>', '--host-resolver-rules=MAP * ~NOTFOUND']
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
      if (url.href === 'https://www.youtube.com/watch?v=fixture') {
        const html = fs.readFileSync(path.join(root, 'tests/players.html'), 'utf8').replace('location.search.slice(1)', "'youtube'");
        return route.fulfill({ contentType: 'text/html', body: html });
      }
      if (['player.aihubmix.com', 'blocked.example'].includes(url.hostname) && url.pathname === '/tests/players.html') {
        return route.fulfill({ path: path.join(root, 'tests/players.html') });
      }
      const [, dir, ...parts] = url.pathname.split('/');
      if (url.origin !== origin || !['tests', 'extension'].includes(dir)) return route.abort();
      const folder = dir === 'extension' ? unpacked : path.join(root, 'tests');
      const file = path.resolve(folder, ...parts);
      if (!file.startsWith(folder + path.sep)) return route.abort();
      return route.fulfill({ path: file });
    });
    await installation(context, page);
    await require('../tests/captions.browser.js')(context, page, origin, installed);
    if (process.argv.includes('--captions-only')) return;
    async function scenario(file, colorScheme, reducedMotion) {
      await page.emulateMedia({ colorScheme, reducedMotion });
      await page.goto(origin + '/tests/' + file);
      const suite = file.endsWith('?suite');
      await page.waitForFunction(suite => suite ? !!window.suiteReport : !!window.report, suite, { timeout: 150000 });
      const reports = await page.evaluate(suite => suite ? window.suiteReport.cases : [window.report], suite);
      assert.ok(reports.length);
      const failed = reports.filter(r => r.error || r.results.some(check => !check.ok));
      if (failed.length) console.error(failed.map(r => [r.name, r.stack, r.results.filter(check => !check.ok)]));
      for (const report of reports) {
        assert.ok(!report.error, (report.name || file) + ': ' + report.error + ' ' + (report.stack || ''));
        assert.ok(report.results.length);
        assert.deepEqual(report.results.filter(r => !r.ok), [], report.name || file);
      }
      console.log(file, colorScheme, reducedMotion, reports.reduce((n, r) => n + r.results.length, 0), 'checks passed');
    }
    for (const scheme of ['light', 'dark']) {
      for (const motion of ['no-preference', 'reduce']) await scenario('layout.html', scheme, motion);
    }
    await scenario('page.html?suite', 'light', 'no-preference');
    for (const name of ['contrast', 'feedback']) await scenario('page.html?' + name, 'dark', 'reduce');
  } finally {
    await context.close();
  }

  // Keep account, quota, navigation and permission fixtures isolated. Tests
  // use the just-built ZIP, never the developer's installed browser or API.
  const run = (name, ...args) => execFileSync(process.execPath, [
    path.join(root, 'tests', name + '.browser.js'), ...args
  ], { stdio: 'inherit', env: { ...process.env, VERSO_HEADED: '0' } });
  for (const test of ['usage', 'glossary', 'prose', 'terminology', 'translation', 'diagnostics', 'player-lifecycle']) run(test, archive);
  run('review');
  // CI also covers the same-version reload even without an older artifact.
  const from = process.argv.indexOf('--upgrade-from');
  if (from >= 0 && !process.argv[from + 1]) throw Error('Expected a local ZIP after --upgrade-from.');
  const previous = from >= 0 ? path.resolve(process.argv[from + 1]) : archive;
  run('recovery', previous, archive);
  run('upgrade', previous, archive);
}
check().finally(() => fs.rmSync(temp, { recursive: true, force: true })).catch(err => {
  console.error(err);
  process.exitCode = 1;
});
