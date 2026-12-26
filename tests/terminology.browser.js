// Exercise the actual ZIP. A glossary edit is not consent to contact a model.
// After an explicit refresh, only the seven matching paragraphs need a request.
'use strict';
const assert = require('node:assert/strict');
const { isolated, until } = require('./offline-browser');
const url = 'https://aihubmix.com/terms';

async function check(context, { worker }) {
  const page = await context.newPage();
  const source = Array.from({ length: 100 }, (_, i) =>
    (i % 15 === 0 ? 'NovaBrush draws the landscape' : 'The light falls across the river') + ' in panel ' + i + '.');
  const match = source.filter(text => text.includes('NovaBrush'));
  const html = '<!doctype html><meta charset="utf-8"><style>p{height:40px;margin:0}</style>' +
    '<article>' + source.map(s => '<p>' + s + '</p>').join('') + '</article>';
  await context.route(url, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
  await worker.evaluate(async () => {
    self.trace = [];
    self.fetch = async (endpoint, init) => {
      if (endpoint !== 'https://example.invalid/chat/completions') throw Error('Unexpected endpoint');
      const { messages } = JSON.parse(init.body);
      const texts = JSON.parse(messages[1].content).map(row => typeof row === 'string' ? row : row.source);
      const prompt = messages[0].content;
      self.trace.push({ texts, prompt });
      if (self.hold) await self.hold;
      const term = prompt.includes('NovaBrush => 新画笔') ? '新画笔' : '旧画笔';
      const translated = texts.map(s => s === 'Alice Woods' ? '艾丽丝·伍兹' : '译' + s.replace('NovaBrush', term));
      return Response.json({ choices: [{ message: { content: JSON.stringify(translated) } }] });
    };
    await chrome.storage.local.set({ aiBase: 'https://example.invalid', aiKey: 'fixture',
      aiModel: 'test', target: 'zh-CN', uiLanguage: 'zh-CN', display: 'replace', scope: 'full',
      glossary: 'NovaBrush = 旧画笔' });
  });
  await page.goto(url);
  const tabId = await worker.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, url);
  const popup = await context.newPage();
  await page.bringToFront();
  await popup.goto(new URL('/popup/popup.html', worker.url()).href);
  await popup.waitForFunction(() => document.querySelector('#host')?.textContent === 'aihubmix.com');
  const send = (type, extra) => popup.evaluate(m => chrome.runtime.sendMessage(m), { type, tabId, ...extra });
  const start = async () => assert.ok((await send('VERSO_START', { target: 'zh-CN' })).ok);
  const done = (count = source.length) => until(async () => {
    const state = await send('VERSO_GET_STATE');
    if (state.mode === 'error') throw Error(state.errorCode);
    return state.mode === 'translated' && state.completed === count;
  }, count + ' translated paragraphs');
  const trace = () => worker.evaluate(() => self.trace.flatMap(b => b.texts));
  const edit = async glossary => {
    await worker.evaluate(async glossary => {
      self.trace = [];
      await chrome.storage.local.set({ glossary });
    }, glossary);
    await until(async () => (await send('VERSO_GET_STATE')).mode === 'stale', 'glossary revision');
    assert.deepEqual(await trace(), [], 'An edit alone must not incur a charge');
  };
  await start();
  await done();
  assert.deepEqual((await trace()).sort(), [...source].sort());
  await page.locator('p').nth(45).evaluate(p => p.scrollIntoView());
  const before = await page.evaluate(() => ({ y: scrollY, text: document.querySelector('article').innerText }));
  assert.ok(before.y > 0 && before.text.includes('旧画笔'));
  await edit('NovaBrush = 新画笔\nPrivateWord = PRIVATE_VALUE');
  await worker.evaluate(() => { self.hold = new Promise(resolve => { self.release = resolve; }); });
  await start();
  await until(async () => (await trace()).some(text => text.includes('NovaBrush')), 'affected paragraphs');
  const during = await page.evaluate(() => ({ y: scrollY, text: document.querySelector('article').innerText }));
  await worker.evaluate(() => self.release());
  await done();
  const sent = await trace();
  console.log('Glossary refresh: sent ' + sent.length + '/100 items, ' +
    sent.filter(t => !match.includes(t)).length + ' unrelated, position delta ' + (during.y - before.y) + 'px');
  assert.deepEqual(sent.sort(), [...match].sort());
  assert.deepEqual(during, before, 'The old translation stays visible while waiting');
  assert.equal(await page.evaluate(() => scrollY), before.y);
  const expected = source.map(s => '译' + s.replace('NovaBrush', '新画笔'));
  assert.deepEqual(await page.locator('p').allTextContents(), expected);
  assert.ok(await worker.evaluate(() => self.trace.every(b => !b.prompt.includes('PRIVATE_VALUE'))));
  await edit('PrivateWord = STILL_PRIVATE\nNovaBrush = 新画笔');
  await start();
  await done();
  assert.deepEqual(await trace(), [], 'No network for reordering and an unmatched change');
  await edit('NovaBrush = 旧画笔');
  await start();
  await done();
  assert.deepEqual(await trace(), [], 'Undo reuses the earlier verified results');
  assert.equal(await page.locator('article').innerText(), before.text);
  assert.ok((await send('VERSO_SET_MODE', { mode: 'original' })).ok);
  assert.deepEqual(await page.locator('p').allTextContents(), source);
  console.log('ZIP: manual confirmation, selective terminology refresh, undo, scroll and original passed');

  // Read a byline first, then let the site load the story. A later paragraph
  // should inherit the verified name without a separate request to learn it.
  const story = url + '/story';
  const sentence = 'Alice Woods returned.';
  await context.route(story, route => route.fulfill({ contentType: 'text/html', body: '<article><p>Alice Woods</p></article>' }));
  await page.goto(story);
  await start();
  await done(1);
  assert.equal(await page.locator('p').innerText(), '艾丽丝·伍兹');
  await page.evaluate(text => {
    const p = document.createElement('p');
    p.textContent = text;
    document.querySelector('article').append(p);
  }, sentence);
  await done(2);
  assert.deepEqual(await trace(), ['Alice Woods', sentence]);
  const lastPrompt = () => worker.evaluate(() => self.trace.at(-1).prompt);
  assert.match(await lastPrompt(), /\["Alice Woods","艾丽丝·伍兹"\]/);

  await edit('NovaBrush = 旧画笔\nAlice Woods = 爱丽丝');
  await start();
  await done(2);
  assert.equal(await page.locator('p').first().innerText(), '爱丽丝');
  assert.deepEqual(await trace(), [sentence], 'An exact personal name should be applied locally');
  assert.match(await lastPrompt(), /Alice Woods => 爱丽丝/);
  assert.doesNotMatch(await lastPrompt(), /艾丽丝·伍兹/);

  // Same host, topic and sentence, but a different document and no override.
  await edit('NovaBrush = 旧画笔');
  const other = url + '/other';
  await context.route(other, route => route.fulfill({ contentType: 'text/html', body: '<article><p>' + sentence + '</p></article>' }));
  await page.goto(other);
  await start();
  await done(1);
  assert.deepEqual(await trace(), [sentence]);
  assert.doesNotMatch(await lastPrompt(), /艾丽丝·伍兹|爱丽丝/);
  console.log('ZIP: byline memory, local personal override and navigation isolation passed');
}

isolated(check, process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
