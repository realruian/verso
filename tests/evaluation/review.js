'use strict';
// Small, fixed risk sample. The CLI is offline unless the full live invocation is explicit.
// Never read a browser profile. The two versions use exactly the same source and context.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { corpus, provider, score } = require('./run');
const selection = require('./review-samples.json');

function samples() {
  const data = new Map();
  for (const { category, title, rows } of corpus()) {
    rows.forEach((item, i) => data.set(item.id, {
      ...item, title, category, before: rows[i - 1]?.source || '', after: rows[i + 1]?.source || ''
    }));
  }
  assert.equal(new Set(selection.map(r => r.id)).size, 30);
  const items = selection.map(({ id, focus }) => {
    assert.ok(data.has(id) && focus?.trim());
    return { ...data.get(id), focus };
  });
  assert.equal(items.length, 30);
  const groups = [...Map.groupBy(items, s => s.category).values()];
  assert.ok(groups.length === 6 && groups.every(group => group.length === 5));
  return items;
}

function template(items = samples()) {
  return { format: 'verso-review-1', rows: items.map(
    ({ id, title, source, before, after }) => ({ id, source, title, before, after, translation: null })) };
}

// Reference wording is a signal for the reviewer, never a hard pass or fail.
// Literal checks protect markup, controls and quantities. They do not judge meaning.
function checks(sample, value) {
  const stats = score(sample, value);
  const risks = [];
  if (stats.missing) risks.push('missing');
  if (stats.echo) risks.push('echo');
  if (stats.missed.length) risks.push('term');
  const literal = /https?:\/\/[\w./-]+|@[A-Za-z0-9_]+|\{[^{}]+\}|(?:Shift|Ctrl|Alt|Cmd)\+\w+|[$€£¥]?\d+(?:[.,]\d+)?/gu;
  const pieces = s => (s.match(literal) || []).map(x => x.replace(/\.$/, '')).sort();
  if (pieces(sample.source).join('\n') !== pieces(value).join('\n')) risks.push('literal');
  const markup = /<a i=\d+[^>]*>|<\/a>|<br>/g;
  if ((sample.source.match(markup) || []).sort().join('') !==
      (value.match(markup) || []).sort().join('')) risks.push('markup');
  for (const [protectedText] of sample.source.matchAll(/<a i=\d+ class="notranslate">.*?<\/a>/g)) {
    if (!value.includes(protectedText)) risks.push('code');
  }
  return [...new Set(risks)];
}
function reportValues(report, list) {
  if (report?.format !== 'verso-review-1' || !Array.isArray(report.rows)) throw Error('Expected a 30-row review file.');
  const byId = new Map(report.rows.map(r => [r.id, r]));
  if (report.rows.length !== list.length || byId.size !== list.length) throw Error('Invalid sample IDs.');
  return list.map(sample => {
    const r = byId.get(sample.id);
    if (!r || ['source','title','before','after'].some(k => r[k] !== sample[k]) ||
        typeof r.translation !== 'string') throw Error('Missing translation or changed source context at ' + sample.id);
    return r.translation;
  });
}

function html(files = []) {
  if (![0, 2].includes(files.length)) throw Error('Select two translations or none.');
  const list = samples();
  const pair = files.length ? files.map(data => reportValues(data, list)) : null;
  const encoded = obj => JSON.stringify(obj).replace(/</g, '\\u003c');
  const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
  const svg = name => 'data:image/svg+xml;base64,' + Buffer.from(read('../../extension/icons/' + name + '.svg')).toString('base64');
  const values = { pair: encoded(pair), samples: encoded(list), script: read('review-ui.js'), mark: svg('mark'), word: svg('wordmark') };
  return read('review.template.html').replace(/%%([a-z]+)%%/g, (_, key) => {
    if (!Object.hasOwn(values, key)) throw Error('Unknown template field');
    return values[key];
  });
}

function build(directory, files = []) {
  const doc = html(files);
  fs.mkdirSync(directory, { recursive: true });
  const page = path.join(directory, '译文盲评.html');
  const form = path.join(directory, '盲评样本.json');
  if ([page, form].some(f => fs.existsSync(f))) throw Error('Choose a new output directory.');
  fs.writeFileSync(page, doc, { flag: 'wx' });
  fs.writeFileSync(form, JSON.stringify(template(), null, 2) + '\n', { flag: 'wx' });
  return { files: [page, form], embedded: files.length === 2 };
}

const categories = () => [...Map.groupBy(samples(), r => r.category).entries()];
// Technical and news snippets are both context-independent prose. They may be
// packed together to leave a spare request under the same six-call ceiling.
const batches = ['prose', 'social', 'youtube', 'ui', 'mixed'];
function parameters(category, entries) {
  if (category === 'youtube') {
    return [{ previousLines: entries.map(s => s.before) }, { kind: 'subtitle' }];
  }
  return [category === 'ui' ? { labels: entries.map(s => s.title) } : {}, { kind: 'page' }];
}

// One paid request per group. No retries or fallback to a second endpoint/model.
// The optional reserve hook lets a caller debit a shared run ledger *before* I/O.
async function groupTrial(category, settings, request, { factory = provider, reserve = () => {} } = {}) {
  const entries = category === 'prose' ? samples().filter(s => ['tech','news'].includes(s.category)) : new Map(categories()).get(category);
  if (!entries) throw Error('Unknown sample group.');
  const live = !!settings;
  const cfg = settings || { aiBase: 'https://example.invalid', aiModel: 'offline', aiKey: 'fixture' };
  if (live && (!(cfg.aiKey || '').trim() || ![
    ['https://api.deepseek.com','deepseek-flash'],
    ['https://aihubmix.com/v1','deepseek-v4.1-flash']
  ].some(([base, id]) => base === cfg.aiBase && id === cfg.aiModel))) throw Error('Use the exact evaluation endpoint and fixed model.');
  const meta = { group: category, requests: 0, refusedExtraRequests: 0, status: 0, tokens: null, input: null, output: null };
  const input = entries.map(e => e.source);
  let stopped = false;
  const engine = factory({ aiBase: cfg.aiBase, aiModel: cfg.aiModel, aiKey: cfg.aiKey,
    useRecommendedGlossary: true, glossary: '' }, async (url, init) => {
    if (meta.requests || stopped) {
      meta.refusedExtraRequests++;
      return { ok: false, status: 400 };
    }
    const body = JSON.parse(init.body);
    const [system, source] = body.messages;
    if (url !== cfg.aiBase + '/chat/completions' || init.redirect !== 'error' || init.method !== 'POST' ||
        body.model !== cfg.aiModel || JSON.stringify(input) !== source.content || body.messages.length !== 2 ||
        source.role !== 'user' || system.role !== 'system' || system.content.length > 4096 ||
        Object.keys(body).some(k => !['model', 'temperature', 'messages','thinking','reasoning_effort'].includes(k))) {
      stopped = true;
      throw Error('Unexpected request');
    }
    meta.instructionBytes = Buffer.byteLength(system.content);
    meta.sourceBytes = Buffer.byteLength(source.content);
    if (live) {
      stopped = true;
      await reserve(category);
    }
    meta.requests++;
    if (!live) return { ok: true, json: async () => ({
      choices: [{ message: { content: JSON.stringify(entries.map(e => e.reference)) } }]
    }) };
    let res;
    try { res = await request(url, init); } catch { meta.error = 'network'; throw Error('Connection failed'); }
    meta.status = res.status;
    if (!res.ok) return res;
    let reply;
    try { reply = await res.json(); } catch { meta.error = 'invalid'; throw Error('Invalid JSON'); }
    const usage = reply.usage;
    for (const [name, key] of [['tokens','total_tokens'], ['input','prompt_tokens'], ['output','completion_tokens']]) {
      if (Number.isSafeInteger(usage?.[key]) && usage[key] >= 0) meta[name] = usage[key];
    }
    const dated = cfg.aiBase === 'https://aihubmix.com/v1' && cfg.aiModel === 'deepseek-v4.1-flash'
      && reply.model === 'deepseek-v4-1-flash-260910';
    if (reply.model !== cfg.aiModel && !dated) {
      meta.error = 'model-mismatch';
      return { ok: false, status: 400 };
    }
    meta.reportedModel = reply.model;
    return { ok: true, json: async () => reply };
  });
  const start = performance.now();
  let translated = [];
  try {
    const result = await engine.translate(input, 'zh-CN', ...parameters(category, entries));
    translated = result.translations;
    if (result.failure) meta.error ||= 'partial';
  } catch { meta.error ||= 'unavailable'; }
  if (!meta.requests) throw Error('Request validation or request budget stopped this group.');
  if (!live) {
    assert.deepEqual([...translated], entries.map(e => e.reference), category);
    assert.equal(meta.refusedExtraRequests, 0);
  }
  meta.ms = live ? Math.round(performance.now() - start) : null;
  const values = entries.map((_, i) => typeof translated[i] === 'string' ? translated[i] : '');
  if (live && values.some(v => v.includes(cfg.aiKey))) throw Error('Unexpected sensitive output.');
  const rows = template(entries).rows.map((r, i) => ({ ...r, translation: values[i], flags: checks(entries[i], values[i]) }));
  meta.missing = rows.filter(r => !r.translation.trim()).length;
  return { meta, rows };
}

function combine(parts, model) {
  const result = { format: 'verso-review-1', model, groups: parts.map(p => p.meta), rows: parts.flatMap(p => p.rows) };
  reportValues(result, samples());
  return result;
}

async function main(args) {
  if (!args.length) {
    const data = [];
    for (const category of batches) data.push((await groupTrial(category)).meta);
    return { mode: 'offline', samples: samples().length, groups: categories().length, batches: data.length,
      instructionBytes: data.reduce((s, r) => s + r.instructionBytes, 0),
      sourceBytes: data.reduce((s, r) => s + r.sourceBytes, 0) };
  }
  if (args[0] === '--build' && [2, 4].includes(args.length)) {
    return build(args[1], args.slice(2).map(f => JSON.parse(fs.readFileSync(f, 'utf8'))));
  }
  if (args.length !== 3 || args[0] !== '--live' || args[1] !== '--max-requests' || args[2] !== '6') {
    throw Error('Use no arguments, --build OUTPUT [BEFORE AFTER], or --live --max-requests 6. Live runs may incur charges.');
  }
  const { VERSO_API_BASE: aiBase, VERSO_API_KEY: aiKey, VERSO_MODEL: aiModel } = process.env;
  const parts = [];
  for (const category of batches) {
    const part = await groupTrial(category, { aiBase, aiModel, aiKey }, fetch);
    parts.push(part);
    if (part.meta.status !== 200 || !part.meta.reportedModel) throw Error('Service was unavailable or changed model. Run stopped.');
  }
  return combine(parts, aiModel);
}
module.exports = { samples, template, html, groupTrial, categories, batches, combine, checks, build, reportValues };
if (require.main === module) main(process.argv.slice(2)).then(result => console.log(JSON.stringify(result, null, 2))).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
