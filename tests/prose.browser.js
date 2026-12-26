// Run with node tests/prose.browser.js [ZIP]. The isolated extension's real
// content script and worker exchange requests, with no network connection.
'use strict';
const assert = require('node:assert/strict');
const { isolated, until } = require('./offline-browser');
const origin = 'https://aihubmix.com/prose';

async function check(context, { worker }) {
  const page = await context.newPage();
  const fixture = `<!doctype html><meta charset="utf-8">
    <style>p,h2{margin:0;font:15px/20px sans-serif}</style>
    <main>
      <section><h2>Film composition</h2><p id="moved">Shot</p></section>
      <section><h2>Basketball drills</h2><p>Shot</p></section>
      <section><h2>Film composition</h2><p>Shot</p></section>
      <section><h2>Tuning the violin</h2><p>Pitch</p></section>
      <section><h2>Baseball practice</h2><p>Pitch</p></section>
      <section><h2>Text-to-image generation</h2><p>Change the seed.</p></section>
      <section><h2>Growing vegetables</h2><p>Change the seed.</p></section>
      <section id="other"><h2>Vaccination</h2></section>
      <article><p>They repaired the camera.</p><p>It still works.</p></article>
      <article><p>More coffee?</p><p>I'm good.</p></article>
      <article><p id="late">An artist arrived.</p></article>
      <article><p>A lamp fell over.</p></article><article><p>It was blue.</p></article>
      <article><p hidden>Hidden draft.</p><p>It was hidden.</p></article>
      <article><p contenteditable>Editor draft.</p><p>It was edited.</p></article>
      <article><p translate="no">Excluded draft.</p><p>It was skipped.</p></article>
      <article><p style="display:none">Hidden panel.</p><p>It was closed.</p></article>
      <article><p style="position:absolute;top:6500px">Distant draft.</p><p>It was distant.</p></article>
      <article><p>Verify <code>scriptName</code> locally.</p><p>It is local.</p></article>
      <form><p>Account details.</p><p>It was saved.</p><input value="Form draft."></form>
      <article><p>${'A long sentence '.repeat(243)}The light meter stands next to the camera. It points toward the lens and helps the photographer decide whether to use a larger aperture.</p></article>
    </main>`;
  await page.route(origin, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture }));
  await worker.evaluate(async () => {
    const translate = VersoProviders.translate;
    self.proseLog = { rows: [], sent: [] };
    VersoProviders.translate = (texts, target, context, options) => {
      self.proseLog.rows.push(...texts.map((text, i) => [text, context.neighbors?.[i] || '']));
      return translate(texts, target, context, options);
    };
    self.fetch = async (url, init) => {
      if (url !== 'https://example.invalid/chat/completions') throw Error('Unexpected fixture endpoint');
      const items = JSON.parse(JSON.parse(init.body).messages[1].content);
      const texts = items.map(item => typeof item === 'string' ? item : item.source);
      self.proseLog.sent.push(...texts);
      const output = texts.map(text => text.startsWith('<a i=0>') ?
        text.replace('<a i=0>', '<a i=0>译') : '译' + text);
      return Response.json({ choices: [{ message: { content: JSON.stringify(output) } }] });
    };
    await chrome.storage.local.set({ uiLanguage: 'zh-CN', aiBase: 'https://example.invalid',
      aiKey: 'fixture', aiModel: 'fixture', display: 'replace', scope: 'lazy', target: 'zh-CN' });
  });
  await page.goto(origin);
  const popup = await context.newPage();
  await page.bringToFront();
  await popup.goto(new URL('/popup/popup.html', worker.url()).href);
  await popup.waitForFunction(() => document.querySelector('#host').textContent === 'aihubmix.com');
  await popup.locator('#primary').evaluate(el => el.click());
  const id = await worker.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, origin);
  const message = (type, mode) => worker.evaluate(({ id, type, mode }) =>
    chrome.tabs.sendMessage(id, { type, mode }, { frameId: 0 }), { id, type, mode });
  const done = () => until(async () => {
    const state = await message('VERSO_STATUS');
    if (state.mode === 'error') throw Error('Page error: ' + state.errorCode);
    return state.mode === 'translated' && !state.backgroundBusy;
  }, 'page translation');
  const log = () => worker.evaluate(() => self.proseLog);
  await done();
  const { rows, sent } = await log();
  const hints = text => rows.filter(([t]) => t === text).map(([, h]) => h).sort();
  assert.deepEqual(hints('Shot'), ['Section: Basketball drills', 'Section: Film composition']);
  assert.deepEqual(hints('Pitch'), ['Section: Baseball practice', 'Section: Tuning the violin']);
  assert.deepEqual(hints('Change the seed.'), ['Section: Growing vegetables', 'Section: Text-to-image generation']);
  assert.equal(sent.filter(t => t === 'Shot').length, 2, 'Distinct sections must reach the model separately');
  assert.deepEqual(hints('It still works.'), ['Before: They repaired the camera.']);
  assert.deepEqual(hints("I'm good."), ['Before: More coffee?']);
  for (const word of ['blue', 'hidden', 'edited', 'skipped', 'closed', 'distant', 'saved']) {
    assert.deepEqual(hints('It was ' + word + '.'), ['']);
  }
  assert.deepEqual(hints('It is local.'), ['']);
  assert.doesNotMatch(JSON.stringify(rows), /draft\.|Hidden panel\./);
  assert.ok(rows.every(([, h]) => h.length <= 160 && h.isWellFormed()));
  assert.ok(rows.some(([t, h]) => t.startsWith('A long sentence') && h.startsWith('After: It points toward')));
  assert.ok(rows.some(([t, h]) => t.trim().startsWith('It points toward') && h.endsWith('next to the camera.')));

  // A later mutation sees original prose, never the text rendered by Verso.
  await page.evaluate(() => {
    document.querySelector('#late').insertAdjacentHTML('afterend', '<p>She came early.</p>');
    document.querySelector('#other').append(document.querySelector('#moved'));
  });
  await until(async () => {
    const { rows } = await log();
    return rows.some(([t, h]) => t === 'Shot' && h === 'Section: Vaccination') &&
      rows.some(([t, h]) => t === 'She came early.' && h === 'Before: An artist arrived.');
  }, 'newly attached and recycled paragraphs');
  await done();
  await page.evaluate(() => { document.querySelector('#other h2').firstChild.data = 'Espresso drinks'; });
  await until(async () => (await log()).rows.some(([t, h]) =>
    t === 'Shot' && h === 'Section: Espresso drinks'), 'new heading with the existing paragraph');
  await done();

  // A dense stream of independent sentences and repeated labels should not
  // create per-row context keys or charge for the same label repeatedly.
  await page.evaluate(() => {
    const rows = document.createElement('article');
    rows.id = 'rows';
    rows.style.cssText = 'display:grid;grid-template-columns:repeat(6,1fr)';
    for (let i = 0; i < 40; i++) {
      for (const line of ['Entry ' + i + '.', 'Check complete.', 'Read more.']) {
        const item = document.createElement('p');
        item.textContent = line;
        rows.append(item);
      }
    }
    document.querySelector('main').prepend(rows);
  });
  await page.waitForFunction(() => document.querySelector('#rows p:last-child').textContent.startsWith('译'));
  await done();
  const feed = await log();
  const list = feed.rows.filter(([t]) => /^(?:Entry |Check complete\.|Read more\.)/.test(t));
  assert.ok(list.length >= 42 && list.every(([, hint]) => !hint));
  assert.equal(feed.sent.filter(t => t === 'Read more.').length, 1);
  assert.equal(feed.sent.filter(t => t === 'Check complete.').length, 1);

  const count = (await log()).sent.length;
  await message('VERSO_SET_MODE', 'original');
  await page.waitForFunction(() => document.querySelector('#moved').textContent === 'Shot');
  assert.equal(await page.locator('#late').innerText(), 'An artist arrived.');
  await message('VERSO_SET_MODE', 'translated');
  await done();
  assert.equal((await log()).sent.length, count, 'Switching views must not retransmit prose');
  // The same short clause can describe different objects. Exercise these in
  // bilingual mode after the preceding paragraph has already been rendered.
  const pairs = [
    ['It went flat.', 'A screw punctured the front tire on a gravel track.', 'I left the bottle of sparkling water open all night.'],
    ['Turn it down.', 'A recruiter offered me a role that pays much less than my current job.', 'The music from the speakers is keeping our baby awake.'],
    ['The crane was back.', 'The wetland is home to several migratory birds.', 'The building site needed a machine to lift steel beams.'],
    ['We need a new shot.', 'The storyboard artists reviewed a sequence of over-the-shoulder shots.', 'The veterinarian said the puppy’s rabies vaccination has expired.'],
    ['The bank is closed.', 'Flooding forced rangers to block access to the riverbank trail.', 'I tried to deposit money on a public holiday.'],
    ['The string broke.', 'While tuning my guitar I heard a sudden snap.', 'A kite flew loose in the afternoon breeze.'],
    ['That was close.', 'The bus almost hit us at the crosswalk.', 'She guessed 49, just one below the right answer.'],
    ['The mouse was gone.', 'I found crumbs and tiny footprints next to the cage.', 'My laptop had a keyboard and a wireless mouse on the desk.']
  ];
  await worker.evaluate(() => chrome.storage.local.set({ display: 'bilingual' }));
  await until(async () => (await message('VERSO_STATUS')).display === 'bilingual', 'bilingual preference');
  await page.evaluate(pairs => {
    const list = document.createElement('div');
    list.id = 'stories';
    for (const [line, ...sources] of pairs) for (const source of sources) {
      const article = document.createElement('article');
      article.dataset.line = line;
      const p = document.createElement('p');
      p.textContent = source;
      article.append(p);
      list.append(article);
    }
    document.querySelector('main').prepend(list);
  }, pairs);
  await page.waitForFunction(n => document.querySelectorAll('#stories p verso-tr').length === n, pairs.length * 2);
  await page.evaluate(() => {
    for (const article of document.querySelectorAll('#stories article')) {
      const p = document.createElement('p');
      p.textContent = article.dataset.line;
      article.append(p);
    }
  });
  await page.waitForFunction(n => document.querySelectorAll('#stories p:nth-child(2) verso-tr').length === n, pairs.length * 2);
  await done();
  const continued = await log();
  for (const [line, ...sources] of pairs) {
    assert.deepEqual(continued.rows.filter(([t]) => t === line).map(([, h]) => h).sort(),
      sources.map(s => 'Before: ' + s).sort(), line);
    assert.equal(continued.sent.filter(t => t === line).length, 2);
  }
  console.log('ZIP: paragraph context, section deduplication, privacy, split passages and recycled text passed');

  // A shorter original can put an unread paragraph inside the prefetch
  // margin. An expensive site redraw can delay the next intersection event.
  const tail = 'Only translate this after scrolling.';
  const restore = origin + '/resume';
  await worker.evaluate(() => chrome.storage.local.set({ display: 'replace' }));
  await page.route(restore, route => route.fulfill({ contentType: 'text/html', body:
    '<!doctype html><style>div{height:2300px}html.short:not([data-verso-page-active]) div{height:935px}</style>' +
    '<article><p>Opening paragraph.</p><div></div><p id="tail">' + tail + '</p></article>' }));
  await page.goto(restore);
  const control = await context.newPage();
  await page.bringToFront();
  await control.goto(new URL('/popup/popup.html', worker.url()).href);
  const dispatch = (type, extra = {}) => control.evaluate(data => chrome.runtime.sendMessage(data),
    { type, tabId: id, ...extra });
  await dispatch('VERSO_START', { target: 'zh-CN' });
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
  await done();
  await frames();
  await page.evaluate(() => document.documentElement.classList.add('short'));
  await dispatch('VERSO_SET_MODE', { mode: 'original' });
  await frames();
  assert.ok(await page.locator('#tail').evaluate(p => p.getBoundingClientRect().top < innerHeight + 800));
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (!document.documentElement.hasAttribute('data-verso-page-active')) return;
      observer.disconnect();
      // Simulate a slow synchronous layout handler that misses two frames.
      const end = performance.now() + 48;
      do document.querySelector('#tail').getBoundingClientRect(); while (performance.now() < end);
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-verso-page-active'] });
  });
  await dispatch('VERSO_SET_MODE', { mode: 'translated' });
  await done();
  await frames();
  assert.ok(await page.locator('#tail').evaluate(p => p.getBoundingClientRect().top > innerHeight + 800));
  assert.ok(!(await log()).sent.includes(tail), 'Never prefetch paragraphs visible only in the original');
  await page.locator('#tail').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('#tail').textContent.startsWith('译'));
  assert.equal((await log()).sent.filter(t => t === tail).length, 1);
  console.log('ZIP: delayed layout after restore skips distant paragraphs until scroll');

  // Only a one-paragraph layout box is transparent. An ARIA item, a group
  // with more text, or a separate article must remain a semantic boundary.
  const wrapped = origin + '/wrapped';
  const wetland = 'The wetland is home to several migratory birds.';
  const site = 'The building site needed a machine to lift steel beams.';
  const line = 'The crane was here.';
  const box = text => '<div class="line">\n<p>' + text + '</p>\n</div>';
  const article = (left, right) => '<article>' + left + box(right) + '</article>';
  const blocked = [
    '<div role="article"><p>My package was delayed.</p></div>',
    '<div><p role="status">A balance alert.</p></div>',
    '<div><p aria-live="polite">A live notification.</p></div>',
    '<div itemprop="author"><p>A different author.</p></div>',
    '<p role="status">A second balance alert.</p>',
    '<div><p>Old text.</p></div>Intervening text.',
    '<div><p>Two separate paragraphs.</p><p>Another post.</p></div>',
    '<div>More news.<p>The meeting was long.</p></div>',
    '<div><div><p>Nested blocks.</p></div></div>',
    '<div><p><a href="#">Linked content.</a></p></div>',
    '<div hidden><p>Private hidden draft.</p></div>',
    '<div contenteditable><p>Private editable draft.</p></div>',
    '<div><p translate="no">Private skipped draft.</p></div>',
    '<div><p>Shared a secret.</p><button>Click here</button></div>'
  ];
  const body = '<!doctype html><style>p{margin:0;font:15px/20px sans-serif}</style><main>' +
    article(box(wetland), line) + article(box(site), line) +
    '<article>' + box('A bird left the nest.') + '</article><article>' + box('It flew east.') + '</article>' +
    '<div role="feed">' + box('The bird came home.') + box('It flew west.') + '</div>' +
    '<form>' + box('An order arrived.') + box('It was saved.') + '</form>' +
    blocked.map((left, i) => article(left, 'It went ' + String.fromCharCode(97 + i) + '.')).join('') + '</main>';
  await page.route(wrapped, route => route.fulfill({ body, contentType: 'text/html; charset=utf-8' }));
  await worker.evaluate(async () => {
    self.proseLog = { rows: [], sent: [] };
    await chrome.storage.local.set({ display: 'bilingual', scope: 'full' });
  });
  await page.goto(wrapped);
  assert.ok((await dispatch('VERSO_START', { target: 'zh-CN' })).ok);
  await done();
  const wrappedLog = await log();
  assert.deepEqual(wrappedLog.rows.filter(([t]) => t === line).map(([, h]) => h).sort(),
    [wetland, site].map(text => 'Before: ' + text).sort());
  assert.equal(wrappedLog.sent.filter(t => t === line).length, 2);
  assert.ok(wrappedLog.rows.filter(([t]) => t.startsWith('It ')).length >= blocked.length + 3);
  assert.ok(wrappedLog.rows.every(([t, h]) => !t.startsWith('It ') || !h));
  assert.doesNotMatch(JSON.stringify(wrappedLog), /Private (hidden|editable|skipped) draft/);
  await page.evaluate(() => {
    document.querySelector('article p').firstChild.data = 'We spotted birds in a quiet marsh.';
  });
  await until(async () => (await log()).rows.some(([t, h]) =>
    t === line && h === 'Before: We spotted birds in a quiet marsh.'), 'updating a wrapped neighbor');
  await done();
  await page.locator('article p').first().evaluate(p => p.remove());
  await until(async () => (await log()).rows.some(([t, h]) => t === line && !h),
    'removing a paragraph also removes its context');
  await done();
  const beforeRestore = (await log()).sent.length;
  await dispatch('VERSO_SET_MODE', { mode: 'original' });
  await dispatch('VERSO_SET_MODE', { mode: 'translated' });
  await done();
  assert.equal((await log()).sent.length, beforeRestore);
  console.log('ZIP: single-paragraph wrappers, updated neighbors and excluded boundaries passed');
}

isolated(check, process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
