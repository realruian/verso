// Offline by default. Only --live may send the corpus to the configured provider.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { version } = require('../../extension/manifest.json');

const categories = ['tech', 'news', 'social', 'youtube', 'ui', 'mixed'];
function corpus() {
  const groups = [];
  for (const category of categories) {
    let group, count = 0;
    const contents = fs.readFileSync(path.join(__dirname, category + '.tsv'), 'utf8');
    for (const line of contents.trim().split(/\r?\n/)) {
      if (line.startsWith('# ')) {
        group = { category, title: line.slice(2), rows: [] };
        groups.push(group);
        continue;
      }
      const [source, reference, required, extra] = line.split('\t');
      const terms = required ? required.split(';') : [];
      const id = category + '-' + String(++count).padStart(2, '0');
      assert.ok(group && source && reference && extra === undefined && terms.every(t => t && reference.includes(t)), id);
      group.rows.push({ id, source, reference, terms });
    }
    assert.equal(count, 50, category);
  }
  for (const group of groups) assert.ok(group.rows.length > 0 && group.rows.length <= 10, group.title);
  return groups;
}

// Multiset character bigram overlap. Keep duplicates, ignore markup and punctuation.
const clean = text => text.normalize('NFKC').toLowerCase().replace(/<[^>]+>|[\s\p{P}]/gu, '');
function bigrams(text) {
  const chars = Array.from(clean(text));
  return chars.length < 2 ? chars : chars.slice(1).map((c, i) => chars[i] + c);
}
function similarity(a, b) {
  const left = bigrams(a), right = bigrams(b);
  const counts = new Map();
  for (const pair of left) counts.set(pair, (counts.get(pair) || 0) + 1);
  let matches = 0;
  for (const pair of right) {
    if (counts.get(pair)) {
      matches++;
      counts.set(pair, counts.get(pair) - 1);
    }
  }
  return 2 * matches / (left.length + right.length || 1);
}

function score(row, translation = '') {
  const missing = !translation.trim();
  const echo = !missing && clean(row.source) !== clean(row.reference) && clean(translation) === clean(row.source);
  const missed = row.terms.filter(t => !translation.includes(t));
  return { ...row, translation, missing, echo, missed, f1: similarity(row.reference, translation) };
}

function summarize(batches) {
  const rows = batches.flatMap(b => b.rows);
  const elapsed = batches.map(b => b.ms).sort((a, b) => a - b);
  const quantile = q => elapsed[Math.ceil(elapsed.length * q) - 1];
  const terms = new Map();
  for (const row of rows) {
    for (const term of row.terms) {
      if (!terms.has(term)) terms.set(term, []);
      terms.get(term).push(!row.missed.includes(term));
    }
  }
  const repeated = [...terms.values()].filter(list => list.length > 1);
  const tokens = batches.every(b => Number.isFinite(b.tokens)) ? batches.reduce((n, b) => n + b.tokens, 0) : null;
  return {
    samples: rows.length,
    missing: rows.filter(r => r.missing).length,
    echo: rows.filter(r => r.echo).length,
    bigramF1: +(rows.reduce((n, r) => n + r.f1, 0) / rows.length).toFixed(4),
    missedChecks: rows.reduce((n, r) => n + r.missed.length, 0),
    checks: rows.reduce((n, r) => n + r.terms.length, 0),
    consistent: repeated.filter(hits => hits.every(Boolean)).length,
    repeated: repeated.length,
    requests: batches.reduce((n, b) => n + b.requests, 0),
    p50ms: quantile(0.5), p95ms: quantile(0.95), tokens
  };
}

function provider(config, fetch) {
  const context = {
    URL, URLSearchParams, AbortSignal, AbortController, setTimeout, clearTimeout, fetch,
    chrome: { storage: {
      local: { get: async () => config },
      // Cold runs. Do not use browser settings or previously translated samples.
      session: { get: async () => ({}), set: async () => {} },
      onChanged: { addListener() {} }
    } }
  };
  context.self = context;
  vm.createContext(context);
  for (const name of ['shared/languages.js', 'shared/glossary.js', 'background/providers.js']) {
    const file = path.join(__dirname, '../../extension', name);
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: name });
  }
  return context.OpenTranslateProviders;
}

async function evaluate(settings, request) {
  const live = !!settings;
  const config = live ? settings : { aiBase: 'https://example.invalid', aiKey: 'test', aiModel: 'fixture' };
  const base = new URL(config.aiBase);
  if (!config.aiKey?.trim() || !config.aiModel?.trim() || base.protocol !== 'https:' ||
      base.username || base.password || base.search || base.hash) {
    throw new Error('Expected an HTTPS base URL, a model ID and an API key.');
  }
  let group, requests, tokens, denied;
  const engine = provider({ ...config, googleFallback: false, useRecommendedGlossary: true, glossary: '' }, async (url, init) => {
    requests++;
    if (!live) {
      const texts = JSON.parse(JSON.parse(init.body).messages[1].content);
      const rows = group.rows.slice();
      const values = texts.map(text => {
        const i = rows.findIndex(r => r.source === text);
        assert.ok(i >= 0);
        return rows.splice(i, 1)[0].reference;
      });
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(values) } }] }) };
    }
    if (new URL(url).origin !== base.origin || init.redirect !== 'error') throw new Error('Unexpected destination');
    let response, body;
    try {
      response = await request(url, init);
      if (response.status === 401 || response.status === 403) denied = true;
      if (!response.ok) return response;
      body = await response.json();
      return { ok: true, json: async () => body };
    } finally {
      if (!Number.isSafeInteger(body?.usage?.total_tokens)) tokens = null;
      else if (tokens !== null) tokens += body.usage.total_tokens;
    }
  });
  const batches = [];
  for (group of corpus()) {
    requests = 0;
    tokens = live ? 0 : null;
    const { title, category, rows } = group;
    const kind = category === 'youtube' ? 'subtitle' : 'page';
    const start = performance.now();
    let values = [], error;
    try {
      const result = await engine.translate(rows.map(r => r.source), 'zh-CN', { title }, { kind, engine: 'ai' });
      values = result.translations;
    } catch (e) {
      if (!live) throw e;
      if (denied) throw new Error('Provider refused access. Check the endpoint and credentials.');
      error = e.message;
    }
    const ms = live ? Math.round(performance.now() - start) : null;
    const scored = rows.map((row, i) => score(row, values[i]));
    if (!live) for (const row of scored) assert.equal(row.translation, row.reference, row.id);
    batches.push({ category, title, requests, ms, tokens, error, rows: scored });
  }
  if (!live) return { mode: 'offline', groups: batches.length, samples: batches.flatMap(b => b.rows).length };
  const byCategory = Object.fromEntries(categories.map(c => [c, summarize(batches.filter(b => b.category === c))]));
  return { mode: 'live', version, model: config.aiModel, timestamp: new Date().toISOString(), overall: summarize(batches), byCategory, batches };
}

function compare(before, after) {
  const schema = report => {
    assert.equal(report.mode, 'live');
    return report.batches.map(({ category, title, rows }) => ({
      category, title, rows: rows.map(({ id, source, reference, terms }) => ({ id, source, reference, terms }))
    }));
  };
  assert.deepEqual(schema(before), schema(after), 'Reports use different samples or grouping.');
  const rows = report => report.batches.flatMap(b => b.rows);
  const old = rows(before);
  const review = rows(after).flatMap((row, i) => {
    if (row.translation === old[i].translation) return [];
    return [{ id: row.id, source: row.source, reference: row.reference, before: old[i].translation, after: row.translation }];
  });
  return { before: before.overall, after: after.overall, review };
}

async function main(args) {
  if (!args.length) return evaluate();
  if (args.length === 3 && args[0] === '--compare') return compare(...args.slice(1).map(file => JSON.parse(fs.readFileSync(file, 'utf8'))));
  if (args.length !== 1 || args[0] !== '--live') throw new Error('Use no arguments, --live or --compare before.json after.json');
  const { VERSO_API_BASE: aiBase, VERSO_API_KEY: aiKey, VERSO_MODEL: aiModel } = process.env;
  if (!aiBase || !aiKey || !aiModel) throw new Error('Set VERSO_API_BASE, VERSO_API_KEY and VERSO_MODEL.');
  return evaluate({ aiBase, aiKey, aiModel }, fetch);
}

module.exports = { corpus, score, summarize, evaluate, compare };
if (require.main === module) main(process.argv.slice(2)).then(report => {
  console.log(JSON.stringify(report, null, 2));
}).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
