'use strict';
// node tests/review.browser.js — only generated reports and a disposable browser.
// No extension, translation provider, saved credentials or real evaluation results.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright-core');
const { html, template } = require('./evaluation/review');

const model = 'fixture-private-model';
const marker = 'fixture-translation-';
const pair = [template(), template()];
const blank = ['', '   \n'];
for (const [side, report] of pair.entries()) {
  report.model = model + side;
  for (const [i, row] of report.rows.entries()) {
    row.translation = i === 0 ? marker + 'same' : i === 1 || i === 2 + side ? blank[side] :
      marker + side + '-' + i + (i !== 4 ? '' : 'LongEnglishToken'.repeat(100) +
        '</script><img src="https://fixture.invalid/forbidden" onerror="window.leaked=true">');
  }
}
const judgments = pair[0].rows.map((_, i) => i === 0 ? 'equal' : i === 1 ? 'neither' :
  i === 2 ? 'candidate' : i === 3 ? 'baseline' : ['candidate', 'baseline', 'equal', 'neither'][i % 4]);
const expected = {
  format: 'verso-review-result-1',
  counts: Object.fromEntries(['baseline', 'candidate', 'equal', 'neither'].map(k => [k, judgments.filter(v => v === k).length])),
  identical: 1, missing: { baseline: 2, candidate: 2 },
  rows: pair[0].rows.map(({ id }, i) => ({ id, judgment: judgments[i], issues: i === 0 ? ['数字与单位'] : [] }))
};

async function fit(page, stage) {
  const overflow = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    return [...document.querySelectorAll('html,body,main,header,footer,button,section,article,.candidate,p,h1,h2,.file,select')].filter(el => {
      const r = el.getBoundingClientRect();
      return r.width && (r.left < -1 || r.right > width + 1 || el.scrollWidth > el.clientWidth + 1);
    }).map(el => el.id || el.tagName);
  });
  assert.deepEqual(overflow, [], 'Horizontal overflow at ' + stage + ' (' + overflow.join(', ') + ')');
}

async function download(page, selector) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator(selector).click()]);
  try {
    const data = [];
    for await (const chunk of await file.createReadStream()) data.push(chunk);
    assert.doesNotMatch(file.suggestedFilename(), /private|fixture/);
    return JSON.parse(Buffer.concat(data).toString('utf8'));
  } finally { await file.delete(); }
}

async function review(page, url) {
  const el = id => page.locator('#' + id);
  await page.goto(url);
  assert.equal(await el('picker').locator('option').count(), 30);
  assert.equal(await el('groups').locator('button').count(), 6);
  await fit(page, 'sample reader');
  await el('tryPair').press('Enter');
  await page.locator('body[data-mode="blind"]').waitFor();
  assert.equal(await el('reference').isVisible(), false);
  assert.equal(await el('translation').textContent(), '');
  await el('advance').click();
  assert.equal(await el('picker').inputValue(), '1');
  await el('back').click();
  const vote = code => page.locator('[data-vote="' + code + '"]');
  for (let i = 0; i < 30; i++) {
    assert.equal(await el('picker').inputValue(), String(i));
    assert.equal(await el('reveal').isDisabled(), true);
    const values = await page.evaluate(() => ['left', 'right'].map(id => document.getElementById(id).textContent));
    const translations = pair.map(p => p.rows[i].translation.trim() || '未返回译文');
    assert.deepEqual([...values].sort(), [...translations].sort());
    if (i < 5) {
      await fit(page, 'blind comparison ' + i);
      assert.doesNotMatch(await page.locator('body').innerText(), /基线版|候选版|fixture-private/);
      assert.equal(await page.locator('#candidates img, #candidates script').count(), 0);
      assert.equal(await page.evaluate(() => !!window.leaked), false);
      assert.equal(await vote('a').isDisabled(), i < 2 || values[0] === '未返回译文');
      assert.equal(await vote('b').isDisabled(), i < 2 || values[1] === '未返回译文');
      assert.equal(await vote('equal').isDisabled(), i > 0 && i < 4);
      assert.equal(await vote('neither').isEnabled(), true);
    }
    const judgment = judgments[i];
    const code = ['baseline', 'candidate'].includes(judgment)
      ? values[0] === translations[Number(judgment === 'candidate')] ? 'a' : 'b' : judgment;
    if (!i) {
      await vote('neither').click();
      await el('reasons').locator('input').first().check();
    }
    await vote(code).click();
    assert.equal(await el('progressLabel').innerText(), '已评 ' + (i + 1) + ' / 30');
    if (i < 29) await el('advance').click();
  }
  assert.equal(await el('reveal').isEnabled(), true);
  await el('reset').click();
  await el('cancel').click();
  await el('picker').selectOption('0');
  assert.equal(await vote('equal').getAttribute('aria-pressed'), 'true');
  assert.equal(await el('reasons').locator('input').first().isChecked(), true);
  await el('reveal').click();
  await page.locator('body[data-mode="result"]').waitFor();
  assert.equal(await el('ratings').isVisible(), false);
  assert.equal(await el('reference').isVisible(), true);
  await fit(page, 'results');
  const result = await download(page, '#save');
  assert.doesNotMatch(JSON.stringify(result), /fixture|translation|private|https?:\/\//i);
  assert.deepEqual(result, expected);
  assert.match(await el('summary').innerText(), /相同 1 条。基线缺失 2 条，候选版缺失 2 条/);
  const leftCount = await page.evaluate(() => {
    const picker = document.getElementById('picker');
    let baseline = 0;
    for (const { value } of picker.options) {
      picker.value = value;
      picker.dispatchEvent(new Event('change'));
      if (document.getElementById('leftTitle').textContent === '基线版 · A') baseline++;
    }
    return baseline;
  });
  assert.equal(leftCount, 15);
  await el('low').click();
  assert.equal(await el('picker').inputValue(), '0');
  await el('nextLow').click();
  assert.equal(await el('picker').inputValue(), '1');
  await el('reset').click();
  await el('discard').click();
  await page.locator('body[data-mode="read"]').waitFor();
  assert.equal(await el('left').textContent(), '');
  assert.equal(await el('stats').textContent(), '');
  assert.equal(await page.locator('#ratings [aria-pressed=true],#reasons :checked').count(), 0);
}

async function imports(page, url) {
  await page.goto(url);
  const el = id => page.locator('#' + id);
  await el('import').click();
  assert.deepEqual(await download(page, '#template'), template());
  const file = (id, data) => el(id).setInputFiles({
    name: model.repeat(8) + '.json', mimeType: 'application/json',
    buffer: Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data))
  });
  async function refused(pattern) {
    await el('start').click();
    await el('error').waitFor();
    assert.match(await el('error').innerText(), pattern);
    assert.equal(await page.locator('body').getAttribute('data-mode'), 'import');
    assert.equal(await el('start').isEnabled(), true);
  }
  await refused(/选择文件/);
  await file('baseline', Buffer.from('\ufeff' + JSON.stringify(pair[0])));
  await file('candidate', Buffer.from('{'));
  await refused(/JSON/);
  await fit(page, 'import error and long filenames');
  await file('candidate', { mode: 'live', batches: [{}] });
  await refused(/分组数据/);
  await file('candidate', Buffer.alloc(8 * 1024 * 1024 + 1));
  await refused(/8 MB/);
  for (const [edit, pattern] of [
    [rows => { rows[0].title += '!'; }, /上下文/],
    [rows => { rows[0].after += '!'; }, /上下文/],
    [rows => { rows[0].source += '!'; }, /原文/],
    [rows => { rows[0].translation = null; }, /translation/],
    [rows => { rows[0].id = rows[1].id; }, /重复/],
    [rows => rows.pop(), /缺少|30/],
    [rows => rows.push({ ...rows[0], id: 'EXTRA' }), /30|编号/]
  ]) {
    const invalid = structuredClone(pair[1]);
    edit(invalid.rows);
    await file('candidate', invalid);
    await refused(pattern);
  }
  const candidate = structuredClone(pair[1]);
  candidate.rows.reverse();
  await file('candidate', candidate);
  await el('start').click();
  await page.locator('body[data-mode="blind"]').waitFor();
  assert.equal(await el('baseline').inputValue(), '');
  assert.equal(await el('candidate').inputValue(), '');
  assert.equal(await el('left').textContent(), marker + 'same');
  assert.doesNotMatch(await page.locator('body').innerText(), /fixture-private/);
  await fit(page, 'imported comparison');

  // Full evaluation reports include unselected rows. The 30-row limit
  // applies to the fillable template only. Derive neighbours from fixtures.
  await el('reset').click();
  await el('discard').click();
  await el('import').click();
  const grouped = report => ({ mode: 'live', batches: report.rows.map(row => ({
    title: row.title,
    rows: [{ id: 'prev-' + row.id, source: row.before }, row, { id: 'next-' + row.id, source: row.after }]
  })) });
  await file('baseline', grouped(pair[0]));
  await file('candidate', grouped(pair[1]));
  await el('start').click();
  await page.locator('body[data-mode="blind"]').waitFor();
  await el('picker').selectOption('2');
  assert.equal(await page.locator('#candidates .missing').count(), 1);
  assert.equal(await el('progressLabel').innerText(), '已评 0 / 30');
}

async function check() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'verso-review-'));
  const allowed = new Set(), errors = [], unexpected = [];
  let browser;
  try {
    const build = (name, reports) => {
      const file = path.join(root, name + '.html');
      fs.writeFileSync(file, html(reports));
      const url = pathToFileURL(file).href;
      allowed.add(url);
      return url;
    };
    const embedded = build('pair', pair), blank = build('empty', []);
    browser = await chromium.launch({ channel: 'chromium', headless: true, args: [
      '--disable-background-networking', '--disable-component-update', '--proxy-server=127.0.0.1:9',
      '--proxy-bypass-list=<-loopback>', '--host-resolver-rules=MAP * ~NOTFOUND'
    ] });
    const context = await browser.newContext({ offline: true, acceptDownloads: true, serviceWorkers: 'block' });
    context.on('weberror', event => errors.push(event.error().name));
    context.on('request', request => {
      if (!allowed.has(request.url()) && !/^(data|blob):/.test(request.url())) unexpected.push(request.resourceType());
    });
    await context.route('**/*', route => allowed.has(route.request().url()) ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    for (const [width, colorScheme] of [[1280, 'light'], [320, 'dark']]) {
      await page.setViewportSize({ width, height: 820 });
      await page.emulateMedia({ colorScheme });
      await review(page, embedded);
      await imports(page, blank);
      console.log('Offline blind review:', width, colorScheme, '30 judgments, reveal, anonymous export and import validation passed.');
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpected, []);
  } finally {
    await browser?.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
