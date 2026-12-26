// Standalone offline integration test. Only the transport and clipboard are fakes.
// Run with the project's Playwright Chromium installed: node tests/diagnostics.browser.js
const assert = require('node:assert/strict');
const { isolated } = require('./offline-browser');

const connection = {
  aiBase: 'https://private-tenant.aihubmix.com/private-path',
  aiModel: 'private-model', aiKey: 'private-key', glossary: 'private-term = private-custom'
};
const privateFields = /private-|aihubmix|https?:\/\/|Bearer|chat\/completions/i;

async function check(context) {
  context.setDefaultTimeout(8000);
  const errors = [], blocked = [];
  context.on('weberror', event => errors.push(event.error().message));
  await context.route('**/*', route => {
    if (route.request().url().startsWith('chrome-extension://')) return route.continue();
    blocked.push(route.request().resourceType());
    return route.abort();
  });
  await context.addInitScript(() => {
    window.copies = [];
    Object.defineProperty(navigator, 'clipboard', { value: { async writeText(text) {
      if (window.denyCopy) throw Error('private-clipboard-error');
      window.copies.push(text);
    } } });
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const url = new URL('/options/options.html#services', worker.url()).href;
  await worker.evaluate(async config => {
    const local = self.fetch.bind(self);
    self.calls = 0;
    self.fetch = async (url, init) => {
      if (String(url).startsWith(chrome.runtime.getURL(''))) return local(url, init);
      ++self.calls;
      if (url !== config.aiBase + '/chat/completions' || init.method !== 'POST') {
        self.unexpected = true;
        throw Error('Unexpected test request');
      }
      if (self.status === 'network') throw Error('private-network-error');
      if (self.status === 200) return Response.json({
        choices: [{ message: { content: '["测试"]' } }], usage: { total_tokens: 5 }
      });
      return Response.json({ error: { message: 'private-response' } }, {
        status: self.status, headers: self.status === 429 ? { 'Retry-After': '3' } : {}
      });
    };
    await chrome.storage.local.set({ ...config, uiLanguage: 'zh-CN' });
  }, connection);
  const calls = () => worker.evaluate(() => self.calls);
  const status = value => worker.evaluate(value => { self.status = value; }, value);
  const page = await context.newPage();
  await page.goto(url);
  await page.bringToFront();
  const el = id => page.locator('#' + id);
  const read = id => el(id).innerText();
  const contains = (id, text) => page.waitForFunction(([id, text]) =>
    document.getElementById(id)?.textContent.includes(text), [id, text]);
  await contains('health', '暂无失败记录');
  await page.locator('#diagnostics summary').press('Enter');
  await el('diagnostics-advice').waitFor();
  assert.match(await read('diagnostics-note'), /可能收费/);
  assert.doesNotMatch(await read('diagnostics'), privateFields);
  assert.equal(await calls(), 0);
  assert.equal(await page.evaluate(() => Array.isArray(window.copies)), true, 'Mock clipboard required');

  async function test(result, keyDraft) {
    const before = await calls();
    await status(result);
    await el('diagnostics-action').press('Enter');
    await el('connection').waitFor();
    if (keyDraft) await el('ai-key').fill(keyDraft);
    assert.equal(await calls(), before, 'Opening or editing must not test a connection');
    await el('test').press('Enter');
    await page.locator(result === 200 ? '#test-result.ok' : '#test-result.error').waitFor();
    assert.equal(await calls(), before + 1);
    assert.doesNotMatch(await read('test-result'), privateFields);
    await page.keyboard.press('Escape');
    await el('connection').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.activeElement.id), 'diagnostics-action');
  }
  for (const [code, title, hint] of [[401, '401', '密钥'], [402, '额度', '余额'],
    [404, '接口地址', '模型 ID'], ['network', '网络连接失败', '代理']]) {
    await test(code);
    await contains('diagnostics-probe', title);
    assert.ok((await read('health')).includes(title));
    assert.ok((await read('diagnostics-advice')).includes(hint));
    assert.equal(await el('diagnostics-failures').isVisible(), false);
  }
  await test(401, 'private-draft-key');
  assert.match(await read('health'), /网络连接失败/);
  assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get('aiKey')).aiKey), connection.aiKey);
  await test(200);
  await contains('diagnostics-probe', '测试通过');
  await test(429);
  await contains('diagnostics-wait', '秒后重试');
  assert.match(await read('diagnostics-wait'), /连接测试.*\d{2}:\d{2}:\d{2}/);
  await contains('health', '可以重试');
  assert.equal(await el('diagnostics-wait').isVisible(), false);

  // One real failed translation exchange and one locally blocked retry.
  const before = await calls();
  await status(401);
  await worker.evaluate(async () => {
    const config = await Verso.settings('connection');
    for (const text of ['private-caption', 'private-original']) {
      try { await VersoTransport.aiRequest([{ content: text }], config, 'subtitle'); }
      catch (error) { if (error.status !== 401) throw error; }
    }
    VersoTransport.diagnose('page');
  });
  await contains('diagnostics-failures', '401');
  await contains('diagnostics-issues', '网页连接中断');
  assert.equal(await calls(), before + 1);
  assert.match(await read('diagnostics-failures'), /× 1/);
  await el('diagnostics-reveal').press('Enter');
  await contains('diagnostics-model', connection.aiModel);
  assert.equal(await read('diagnostics-host'), new URL(connection.aiBase).host);
  assert.doesNotMatch(await read('diagnostics'), /private-path|private-key|private-response/);
  await el('diagnostics-preview').press('Enter');
  const report = await el('diagnostics-text').inputValue();
  assert.match(report, /401.*× 1/);
  assert.doesNotMatch(report, privateFields);
  assert.deepEqual(await page.evaluate(() => window.copies), []);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'diagnostics-copy');
  await page.keyboard.press('Enter');
  await contains('diagnostics-feedback', '已复制报告');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'diagnostics-copy');
  assert.deepEqual(await page.evaluate(() => window.copies), [report]);
  await page.evaluate(() => { window.denyCopy = true; });
  await el('diagnostics-copy').press('Enter');
  await contains('diagnostics-feedback', '手动复制');
  assert.equal(await el('diagnostics-text').evaluate(node =>
    node === document.activeElement && node.selectionStart === 0 && node.selectionEnd === node.value.length), true);
  assert.doesNotMatch(JSON.stringify(await worker.evaluate(async () =>
    chrome.storage.session.get(['versoPause', 'versoIssues']))), privateFields);
  assert.equal(await calls(), before + 1);

  // Testing a repaired connection must not silently restart blocked translations.
  await test(200);
  await contains('diagnostics-advice', '测试通过');
  assert.match(await read('health'), /可以重试/);
  assert.match(await read('diagnostics-failures'), /401.*× 1/);
  assert.equal(await calls(), before + 2);
  await worker.evaluate(() => chrome.storage.local.set({ aiModel: 'private-new-model' }));
  await el('diagnostics-report').waitFor({ state: 'hidden' });
  await contains('health', '曾有网页失联');
  assert.doesNotMatch(await read('diagnostics'), privateFields);
  assert.equal(await el('diagnostics-failures').isVisible(), false);
  await page.close();
  await worker.evaluate(() => chrome.storage.local.set({ uiLanguage: 'en' }));
  const narrow = await context.newPage();
  await narrow.setViewportSize({ width: 320, height: 680 });
  await narrow.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await narrow.goto(url);
  await narrow.locator('#diagnostics summary').press('Space');
  await narrow.locator('#diagnostics-preview').click();
  const panel = narrow.locator('#diagnostics');
  assert.doesNotMatch(await panel.innerText(), /\p{Script=Han}/u);
  assert.match(await panel.innerText(), /may incur charges/);
  const overflow = await panel.evaluate(node => [...node.querySelectorAll('*')].filter(item =>
    item.getBoundingClientRect().right > node.getBoundingClientRect().right + 1).map(item => item.id || item.tagName));
  assert.deepEqual(overflow, []);
  assert.doesNotMatch(await narrow.locator('#diagnostics-text').inputValue(), privateFields);
  assert.equal(await calls(), before + 2);
  // The error action should go straight to local advice in the existing
  // settings tab. Reopening it must not rerun a test or lose a draft.
  for (const other of context.pages()) if (other !== narrow) await other.close();
  await narrow.locator('#diagnostics summary').press('Space');
  await narrow.evaluate(() => { window.keptDocument = true; });
  await status(401);
  const article = await context.newPage();
  const articleURL = 'https://aihubmix.com/local-diagnostics';
  await article.route(articleURL, r => r.fulfill({
    contentType: 'text/html', body: '<!doctype html><p>Private diagnostic test sentence.</p>'
  }));
  await article.goto(articleURL);
  const openPopup = async () => {
    const popup = await context.newPage();
    await article.bringToFront();
    await popup.goto(new URL('/popup/popup.html', worker.url()).href);
    await popup.locator('#primary:enabled').waitFor();
    return popup;
  };
  const start = await openPopup();
  await start.locator('#primary').evaluate(b => b.click());
  await article.waitForSelector('verso-toast', { state: 'attached' });
  await narrow.waitForFunction(() => document.getElementById('health').textContent.includes('401'));
  const failed = await calls();
  assert.equal(failed, before + 3);
  for (let i = 0; i < 2; i++) {
    const popup = await openPopup();
    await popup.waitForFunction(() => document.getElementById('action').textContent === 'Check services');
    await popup.locator('#primary').evaluate(b => b.click());
    await narrow.locator('#diagnostics[open] summary:focus').waitFor();
    assert.ok(await narrow.evaluate(() => window.keptDocument));
    assert.equal(narrow.url(), url);
    assert.equal(await calls(), failed);
    await narrow.locator('#diagnostics summary').press('Space');
  }
  assert.equal(await worker.evaluate(() => !!self.unexpected), false);
  assert.deepEqual(blocked, []);
  assert.deepEqual(errors, []);
  console.log('Offline diagnostics passed: HTTP errors, rate limits, network, drafts, privacy, keyboard and dark narrow UI.');
}

module.exports = check;
if (require.main === module) isolated(check, process.argv[2]).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
