'use strict';
// node tests/upgrade.browser.js OLD.zip NEW.zip (the same ZIP twice also works).
// The unpacked path and disposable profile survive reloads and two full restarts.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { isolated, reload, until } = require('./offline-browser');

const site = 'https://aihubmix.com';
const player = site + '/tests/players.html?bar';
const youtube = 'https://www.youtube.com/watch?v=fixture';
const bar = '[data-verso-captions="bar"]', yt = '[data-verso-captions="owned"]';
const settings = { uiLanguage: 'zh-CN', engine: 'ai', aiBase: 'https://api.deepseek.com', aiKey: 'fixture',
  display: 'replace', scope: 'lazy', target: 'zh-CN', subtitleEngine: 'ai' };
let stage = 'archive selection';

async function upgrade(oldZip, newZip) {
  // Keep unzip's diagnostic paths out of CI logs, even for a nonexistent input.
  for (const file of new Set([oldZip, newZip])) execFileSync('unzip', ['-tqq', path.resolve(file)], { stdio: 'ignore' });
  const html = fs.readFileSync(path.join(__dirname, 'players.html'), 'utf8');
  await isolated(async (context, { boot, install, worker }) => {
    const id = new URL(worker.url()).host;
    let page;
    const calls = () => worker.evaluate(() => self.modelCalls);
    const stored = enabled => worker.evaluate(async expected => {
      const actual = await chrome.storage.local.get(Object.keys(expected));
      return Object.keys(expected).every(key => expected[key] === actual[key]);
    }, { ...settings, subtitleOn: enabled });
    const sitePref = () => worker.evaluate(async site =>
      (await chrome.storage.local.get('captionSites')).captionSites?.[site], site);
    const matches = () => worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts(
      { ids: ['verso-caption-sites'] })).flatMap(item => item.matches));
    async function attach() {
      assert.equal(new URL(worker.url()).host, id);
      await worker.evaluate(() => {
        const local = self.fetch.bind(self);
        self.modelCalls = 0;
        self.fetch = async (url, init) => {
          if (String(url).startsWith(chrome.runtime.getURL(''))) return local(url, init);
          self.modelCalls++;
          if (url !== 'https://api.deepseek.com/chat/completions') throw Error('Unexpected endpoint');
          const lines = JSON.parse(JSON.parse(init.body).messages[1].content);
          return Response.json({ choices: [{ message: { content: JSON.stringify(lines.map(() => '本地验证')) } }] });
        };
      });
    }
    async function setup() {
      await attach();
      await context.route(player, route => route.fulfill({ contentType: 'text/html', body: html }));
      await context.route(youtube, route => route.fulfill({ contentType: 'text/html',
        body: html.replace('location.search.slice(1)', "'youtube'") }));
      page = await context.newPage();
    }
    async function restart() {
      await page.goto('about:blank');
      ({ context, worker } = await boot());
      await setup();
      assert.ok(await stored(false));
      await until(async () => (await matches()).length === 1, 'site registration');
      assert.deepEqual(await matches(), [site + '/*']);
    }
    async function refresh() {
      worker = await reload(context, worker);
      await attach();
      assert.ok(await worker.evaluate(() => chrome.runtime.getManifest().content_scripts.some(
        item => item.js?.includes('content/youtube-switch.js'))));
    }
    async function remember(enabled) {
      const popup = await context.newPage();
      await page.bringToFront();
      await popup.goto('chrome-extension://' + id + '/popup/popup.html');
      await popup.locator('#subtitle-row').waitFor();
      if (enabled) {
        await page.locator(bar + '[aria-pressed="false"] + [aria-label="Subtitles"]').waitFor();
        await page.locator(bar).click();
        await page.locator(bar + '[data-state="active"]').waitFor();
      }
      await popup.waitForFunction(enabled =>
        document.querySelector('#captions').checked === enabled &&
        document.querySelector('#remember-captions').checked !== enabled &&
        !document.querySelector('#remember-captions').disabled, enabled);
      await popup.locator('#remember-captions').click();
      await until(async () => enabled ? (await sitePref())?.enabled === true :
        !(await sitePref()) && !(await matches()).length, 'remembered preference');
      await popup.close();
    }
    const playing = () => page.waitForFunction(() => document.querySelector('video').currentTime > 1);
    const liveLayer = () => page.locator('verso-subtitles[data-source="live"]').waitFor({ state: 'attached' });

    stage = 'initial player';
    await setup();
    await worker.evaluate(values => chrome.storage.local.set(values), settings);
    await page.goto(youtube);
    // Older releases created this control inside content.js without an owner marker.
    await page.locator('[data-verso-captions][aria-pressed="false"]').click();
    await page.locator('[data-verso-captions][aria-pressed="true"]').waitFor();
    await until(() => stored(true), 'saved switch');
    await liveLayer();
    await until(async () => await calls() > 0, 'mock translation');

    stage = 'in-place upgrade';
    install(newZip);
    await refresh();
    assert.ok(await stored(true));
    assert.equal(await sitePref(), undefined);
    assert.deepEqual(await matches(), []);
    await page.reload();
    await page.locator(yt + '[aria-pressed="true"][title*="已生效"]').waitFor();
    await liveLayer();
    assert.equal(await page.locator('[data-verso-captions]:visible').count(), 1);
    assert.equal(await page.locator(bar).count(), 0);
    await page.locator(yt).click();
    await until(() => stored(false), 'disabled switch');
    console.log('Upgrade: identity, settings and one active player control survived the in-place reload.');

    stage = 'independent site opt-in';
    await page.goto(player);
    await playing();
    assert.equal(await page.locator(bar).count(), 0);
    const original = await page.evaluate(() => document.querySelector('video').textTracks[0].cues[0].text);
    await remember(true);
    assert.ok(await stored(false));
    assert.deepEqual(await matches(), [site + '/*']);

    stage = 'first restart';
    await restart();
    await page.goto(player);
    await page.locator(bar + '[data-state="active"]').waitFor();
    assert.equal(await page.locator(bar).count(), 1);
    await page.waitForFunction(() => document.querySelector('video').textTracks[0].activeCues[0]?.text === '本地验证');
    assert.ok(await calls() > 0);
    await page.locator(bar).click();
    await until(async () => (await sitePref())?.enabled === false, 'site disabled');
    await page.waitForFunction(value => document.querySelector('video').textTracks[0].cues[0].text === value, original);
    console.log('Upgrade: first restart restored site opt-in. Disabling restored the native cue.');

    stage = 'second restart';
    await restart();
    assert.deepEqual(await sitePref(), { enabled: false, embeds: [] });
    await page.goto(player);
    await page.locator(bar + '[aria-pressed="false"]').waitFor();
    await playing();
    assert.ok(await page.evaluate(value => document.querySelector('video').textTracks[0].cues[0].text === value, original));
    await page.goto(youtube);
    await page.locator(yt + '[aria-pressed="false"]').waitFor();
    await playing();
    assert.equal(await calls(), 0);

    stage = 'forgotten site after reload';
    await page.goto(player);
    await remember(false);
    assert.equal(await calls(), 0);
    await page.goto('about:blank');
    await refresh();
    await page.goto(player);
    await playing();
    assert.equal(await page.locator(bar).count(), 0);
    assert.ok(await stored(false));
    assert.equal(await sitePref(), undefined);
    assert.deepEqual(await matches(), []);
    assert.equal(await calls(), 0);
    console.log('Upgrade: second restart kept both switches off. Forgetting survived reload, with zero requests.');
  }, oldZip);
}

if (process.argv.length !== 4) {
  console.error('Usage: node tests/upgrade.browser.js OLD.zip NEW.zip');
  process.exitCode = 1;
} else upgrade(...process.argv.slice(2)).catch(error => {
  // Avoid logging an assertion payload, a source path or player text.
  console.error('Offline upgrade failed during ' + stage + (error.name === 'TimeoutError' ? ' (timeout).' : '.'));
  process.exitCode = 1;
});
