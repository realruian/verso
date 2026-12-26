'use strict';
// Exercise the real extension messaging contract in a disposable profile.
const assert = require('node:assert/strict');
const { isolated, until } = require('./offline-browser');

async function check(context, { worker }) {
  const page = await context.newPage();
  const url = 'https://aihubmix.com/translation-check';
  const popupUrl = new URL('/popup/popup.html', worker.url()).href;
  await context.route(url, r => r.fulfill({ contentType: 'text/html',
    body: '<article><p>The library opens every morning.</p></article>' }));
  await worker.evaluate(async () => {
    self.attempts = [];
    self.fetch = async (endpoint, init) => {
      if (endpoint !== 'https://aihubmix.com/v1/chat/completions') throw Error('Unexpected endpoint');
      const { model, messages } = JSON.parse(init.body);
      const texts = JSON.parse(messages[1].content);
      self.attempts.push({ model, texts });
      if (self.outOfQuota) return Response.json({ error: { code: 'insufficient_quota', message: 'private detail' } });
      const output = texts.map(s => '译文 ' + (s.source || s));
      return Response.json({ choices: [{ message: { content: JSON.stringify(output) } }] });
    };
    await chrome.storage.local.set({ aiBase: 'https://aihubmix.com/v1', aiKey: 'fixture', aiModel: 'fixture-a',
      uiLanguage: 'zh-CN', target: 'zh-CN', display: 'replace' });
  });
  const attempts = () => worker.evaluate(() => self.attempts);
  await page.goto(url);
  const id = await worker.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, url);
  const status = () => worker.evaluate(tabId => chrome.tabs.sendMessage(tabId,
    { type: 'VERSO_STATUS' }, { frameId: 0 }), id);
  const control = await context.newPage();
  await page.bringToFront();
  await control.goto(popupUrl);
  const send = (type, extra) => control.evaluate(m => chrome.runtime.sendMessage(m), { type, tabId: id, ...extra });
  const open = async () => {
    const popup = await context.newPage();
    await page.bringToFront();
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => document.querySelector('#host')?.textContent === 'aihubmix.com' &&
      !document.querySelector('#primary').disabled);
    return popup;
  };
  assert.ok((await send('VERSO_START', { target: 'zh-CN' })).ok);
  await until(async () => (await status()).mode === 'translated', 'translated');
  assert.ok((await send('VERSO_SET_MODE', { mode: 'original' })).ok);
  const original = await open();
  assert.equal(await original.locator('#action').textContent(), '显示译文');
  await original.locator('#target').selectOption('fr');
  await until(async () => (await status()).desiredTarget === 'fr', 'language selection reaches document');
  await original.close();
  const reopened = await open();
  assert.equal(await reopened.locator('#target').inputValue(), 'fr');
  assert.equal(await reopened.locator('#action').textContent(), '翻译此页');
  assert.equal((await status()).mode, 'original');
  assert.equal((await attempts()).length, 1);
  assert.equal(await page.locator('p').textContent(), 'The library opens every morning.');
  await reopened.locator('#primary').evaluate(el => el.click());
  await until(async () => {
    const state = await status();
    return state.mode === 'translated' && state.target === 'fr' && !state.desiredTarget;
  }, 'explicit start in new language');
  assert.equal((await attempts()).length, 2);
  console.log('ZIP: original stays visible across language selection and popup reopen until an explicit start');

  const service = await context.newPage();
  await service.goto(new URL('/options/options.html#services', worker.url()).href);
  await service.locator('#manage').click();
  await service.locator('#connection-model').fill('fixture-b');
  await service.locator('#test').click();
  await until(async () => (await attempts()).length === 3, 'test connection');
  assert.equal((await attempts()).at(-1).model, 'fixture-b');
  const model = () => worker.evaluate(async () => (await chrome.storage.local.get('aiModel')).aiModel);
  assert.equal(await model(), 'fixture-a', 'Testing a draft must not overwrite the saved model');
  await service.locator('#save-connection').click();
  await until(async () => await model() === 'fixture-b', 'save draft');
  await until(async () => (await status()).mode === 'stale', 'new model invalidates the previous result');
  assert.equal((await attempts()).length, 3);
  await worker.evaluate(() => { self.outOfQuota = true; });
  assert.ok((await send('VERSO_START', { target: 'fr' })).ok);
  await until(async () => (await status()).errorCode === 'payment', 'quota in page');
  const failed = await open();
  assert.match(await failed.locator('body').innerText(), /可用额度不足/);
  assert.doesNotMatch(await failed.locator('body').innerText(), /private detail|模型 ID 和服务地址/);
  await service.reload();
  await service.waitForFunction(() => document.querySelector('#health').textContent.includes('检查账户额度'));
  assert.equal((await attempts()).length, 4);
  assert.equal((await attempts()).at(-1).model, 'fixture-b');
  await worker.evaluate(() => { self.outOfQuota = false; });
  assert.ok((await send('VERSO_START', { target: 'fr', retryOnly: true })).ok);
  await until(async () => (await status()).mode === 'translated', 'manual retry after quota recovery');
  assert.equal((await attempts()).length, 5);
  console.log('ZIP: draft model test, save, quota in both views and manual recovery passed');

  await service.setViewportSize({ width: 320, height: 540 });
  await service.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await service.locator('#manage').click();
  await service.locator('#ai-base').fill('https://aihubmix.com/other');
  assert.equal(await service.locator('#ai-key').inputValue(), 'fixture');
  await service.locator('#reveal').click();
  await service.locator('#ai-base').fill('https://other.invalid/v1/' + 'long'.repeat(20));
  assert.equal(await service.locator('#ai-key').inputValue(), '');
  assert.equal(await service.locator('#ai-key').getAttribute('type'), 'password');
  assert.ok(await service.locator('#connection').evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth + 1),
    'The full service destination should wrap inside a narrow dialog');
  await service.locator('#save-connection').scrollIntoViewIfNeeded();
  assert.ok(await service.locator('#save-connection').evaluate(button => {
    const rect = button.getBoundingClientRect();
    return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
  }));
  await service.keyboard.press('Escape');
  assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get('aiKey')).aiKey), 'fixture');

  const changing = await open();
  await changing.evaluate(() => {
    const save = chrome.storage.local.set.bind(chrome.storage.local);
    chrome.storage.local.set = async value => {
      await new Promise(resolve => { self.finishSave = resolve; });
      return save(value);
    };
  });
  await changing.locator('#target').selectOption('ja');
  await changing.waitForFunction(() => !!self.finishSave);
  await page.reload();
  await changing.waitForFunction(() => document.querySelector('#status').textContent.includes('页面已变化'));
  await changing.evaluate(() => self.finishSave());
  await until(() => worker.evaluate(async () => (await chrome.storage.local.get('target')).target === 'ja'), 'preference saved');
  assert.equal(await changing.locator('#primary').isDisabled(), true);
  assert.equal(await changing.locator('#target').isDisabled(), true);
  assert.equal(await page.locator('p').textContent(), 'The library opens every morning.');
  assert.equal((await attempts()).length, 5);
  console.log('ZIP: changing service origin clears the draft key, navigation while saving makes no new requests');
}

isolated(check, process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
