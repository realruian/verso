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
    assert.equal(count, 100, category);
  }
  for (const group of groups) assert.ok(group.title.trim() && [5, 10].includes(group.rows.length), group.title);
  return groups;
}

const mixedCases = new Map([
  ['请在 GitHub 上选择 New issue。', { input: 'New issue', response: '新建议题' }],
  ['在 VS Code 里打开这个文件。', null]
]);

function expectedBatch({ category, title, rows }) {
  const mixed = category === 'mixed' && title === 'Inline markup and mixed languages';
  return rows.flatMap(({ source, reference }) => {
    if (!mixed || !mixedCases.has(source)) return [{ input: source, response: reference }];
    const fixture = mixedCases.get(source);
    return fixture ? [fixture] : [];
  });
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

function volume(batches) {
  const sum = key => batches.reduce((n, b) => n + b[key], 0);
  return { requests: sum('requests'), instructionBytes: sum('instructionBytes'), sourceBytes: sum('sourceBytes') };
}

const usageKeys = ['tokens', 'inputTokens', 'outputTokens', 'cachedInputTokens'];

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
  const usage = Object.fromEntries(usageKeys.map(key => [key, batches.every(b => Number.isSafeInteger(b[key]))
    ? batches.reduce((n, b) => n + b[key], 0) : null]));
  return {
    samples: rows.length,
    failedBatches: batches.filter(b => b.error).length,
    missing: rows.filter(r => r.missing).length,
    echo: rows.filter(r => r.echo).length,
    bigramF1: +(rows.reduce((n, r) => n + r.f1, 0) / rows.length).toFixed(4),
    missedChecks: rows.reduce((n, r) => n + r.missed.length, 0),
    checks: rows.reduce((n, r) => n + r.terms.length, 0),
    consistent: repeated.filter(hits => hits.every(Boolean)).length,
    repeated: repeated.length,
    ...volume(batches), ...usage,
    p50ms: quantile(0.5), p95ms: quantile(0.95)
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
  for (const name of ['shared/languages.js', 'shared/glossary.js', 'shared/inline.js', 'background/validation.js', 'background/transport.js', 'background/terminology.js', 'background/providers.js']) {
    const file = path.join(__dirname, '../../extension', name);
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: name });
  }
  return context.VersoProviders;
}

async function evaluate(settings, request, { profile = false, maxRequests = Infinity } = {}) {
  const live = !!settings;
  if (profile && live) throw new Error('Profiling is offline only.');
  if (maxRequests !== Infinity && (!Number.isSafeInteger(maxRequests) || maxRequests < 1)) throw new Error('Invalid request limit.');
  const config = live ? settings : { aiBase: 'https://example.invalid', aiKey: 'test', aiModel: 'fixture' };
  const base = new URL(config.aiBase);
  if (!config.aiKey?.trim() || !config.aiModel?.trim() || base.protocol !== 'https:' ||
      base.username || base.password || base.search || base.hash) {
    throw new Error('Expected an HTTPS base URL, a model ID and an API key.');
  }
  let group, usage, stop;
  let sent = 0;
  const engine = provider({ ...config, useRecommendedGlossary: true, glossary: '' }, async (url, init) => {
    if (sent >= maxRequests) stop ||= 'Request limit reached.';
    if (stop) return { ok: false, status: 400 };
    sent++;
    usage.requests++;
    const { messages } = JSON.parse(init.body);
    usage.instructionBytes += Buffer.byteLength(messages[0].content);
    usage.sourceBytes += Buffer.byteLength(messages[1].content);
    if (!live) {
      const texts = JSON.parse(messages[1].content);
      const expected = expectedBatch(group);
      assert.deepEqual(texts, expected.map(row => row.input), group.title);
      const values = expected.map(row => row.response);
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(values) } }] }) };
    }
    if (new URL(url).origin !== base.origin || init.redirect !== 'error') throw new Error('Unexpected destination');
    let response, body;
    try {
      response = await request(url, init);
      if ([401, 402, 403].includes(response.status)) stop = 'Provider refused access. Check the endpoint and credentials.';
      if (!response.ok) return response;
      body = await response.json();
      return { ok: true, json: async () => body };
    } finally {
      const counts = body?.usage;
      const reported = {
        tokens: counts?.total_tokens,
        inputTokens: counts?.prompt_tokens,
        outputTokens: counts?.completion_tokens,
        cachedInputTokens: counts?.prompt_tokens_details?.cached_tokens ?? counts?.prompt_cache_hit_tokens
      };
      for (const key of usageKeys) {
        if (!Number.isSafeInteger(reported[key]) || reported[key] < 0) usage[key] = null;
        else if (usage[key] !== null) usage[key] += reported[key];
      }
    }
  });
  const batches = [];
  for (group of corpus()) {
    usage = { requests: 0, instructionBytes: 0, sourceBytes: 0, tokens: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
    const { title, category, rows } = group;
    const kind = category === 'youtube' ? 'subtitle' : 'page';
    const start = performance.now();
    let values = [], error;
    try {
      const result = await engine.translate(rows.map(r => r.source), 'zh-CN', { title }, { kind, engine: 'ai' });
      values = result.translations;
      if (result.failure || values.some(value => !value?.trim())) error = 'Incomplete translation';
    } catch (e) {
      if (!live) throw e;
      error = e.message;
    }
    if (stop) throw new Error(stop);
    const ms = live ? Math.round(performance.now() - start) : null;
    const scored = rows.map((row, i) => score(row, values[i]));
    if (!live) for (const row of scored) assert.equal(row.translation, row.reference, row.id);
    batches.push({ category, title, ...usage, ms, error, rows: scored });
  }
  const breakdown = stats => Object.fromEntries(categories.map(c => [c, stats(batches.filter(b => b.category === c))]));
  if (profile) return { mode: 'profile', version, overall: volume(batches), byCategory: breakdown(volume) };
  if (!live) return { mode: 'offline', groups: batches.length, samples: batches.flatMap(b => b.rows).length };
  const byCategory = breakdown(summarize);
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
  if (args.length === 1 && args[0] === '--help') {
    return {
      offline: 'node tests/evaluation/run.js [--profile]',
      compare: 'node tests/evaluation/run.js --compare before.json after.json',
      live: 'node tests/evaluation/run.js --live --max-requests N [--strict]',
      environment: ['VERSO_API_BASE', 'VERSO_API_KEY', 'VERSO_MODEL'],
      warning: '--live sends the corpus to the configured service and may incur charges.'
    };
  }
  if (!args.length) return evaluate();
  if (args.length === 1 && args[0] === '--profile') return evaluate(null, null, { profile: true });
  if (args.length === 3 && args[0] === '--compare') return compare(...args.slice(1).map(file => JSON.parse(fs.readFileSync(file, 'utf8'))));
  if (args.at(-1) === '--strict') args = args.slice(0, -1);
  if (args[0] !== '--live' || args.length !== 3 || args[1] !== '--max-requests' || !/^\d+$/.test(args[2])) {
    throw new Error('Use no arguments, --profile, --live --max-requests N [--strict] or --compare before.json after.json');
  }
  const { VERSO_API_BASE: aiBase, VERSO_API_KEY: aiKey, VERSO_MODEL: aiModel } = process.env;
  if (!aiBase || !aiKey || !aiModel) throw new Error('Set VERSO_API_BASE, VERSO_API_KEY and VERSO_MODEL.');
  const maxRequests = Number(args[2]);
  if (!Number.isSafeInteger(maxRequests) || maxRequests < 1) throw new Error('Invalid request limit.');
  return evaluate({ aiBase, aiKey, aiModel }, fetch, { maxRequests });
}

module.exports = { corpus, expectedBatch, score, summarize, evaluate, compare, provider };
if (require.main === module) main(process.argv.slice(2)).then(report => {
  console.log(JSON.stringify(report, null, 2));
  if (process.argv.includes('--strict') && report.overall?.failedBatches) process.exitCode = 1;
}).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
