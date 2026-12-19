const test = require('node:test');
const assert = require('node:assert/strict');
const { corpus, score, summarize, evaluate, compare } = require('./evaluation/run');

test('6 类各 50 条，离线回放通过真实提示词和结果解析，不输出模型得分', async () => {
  const groups = corpus();
  const rows = groups.flatMap(g => g.rows);
  assert.equal(new Set(rows.map(r => r.id)).size, 300);
  assert.equal(new Set(rows.map(r => r.source)).size, 299); // Two senses of “I am good.”
  for (const row of rows) assert.equal(score(row, row.reference).f1, 1, row.id);
  assert.deepEqual(await evaluate(), { mode: 'offline', groups: 32, samples: 300 });
});

test('评测分别统计空译、原样返回、词条缺失和未报告的用量', () => {
  const row = { source: 'A new cache', reference: '新缓存', terms: ['缓存'] };
  const data = summarize([
    { requests: 1, tokens: 42, ms: 40, rows: [score(row, '新缓存'), score(row, '')] },
    { requests: 1, tokens: null, ms: 201, rows: [score(row, 'A new cache')] }
  ]);
  assert.deepEqual(data, {
    samples: 3, missing: 1, echo: 1, bigramF1: 0.3333, missedChecks: 2, checks: 3,
    consistent: 0, repeated: 1, requests: 2, p50ms: 40, p95ms: 201, tokens: null
  });
  assert.equal(score({ ...row, reference: row.source }, row.source).echo, false);
  assert.equal(score({ ...row, reference: '哈哈哈' }, '哈哈').f1, 2 / 3);
});

test('模拟两次模型评测，记录用量，报告不含密钥，样本不一致时拒绝对比', async () => {
  const config = { aiKey: 'test-value', aiBase: 'https://example.invalid/v1', aiModel: 'demo' };
  const calls = [];
  const mock = text => async (url, init) => {
    calls.push([url, init.redirect]);
    const inputs = JSON.parse(JSON.parse(init.body).messages[1].content);
    // 模拟服务仍需原样保留数字、变量、链接与换行。
    const message = { content: JSON.stringify(inputs.map(source => source.startsWith('<a i=') ? source.replace('>', '>' + text) : text + source)) };
    return { ok: true, json: async () => ({ choices: [{ message }], usage: { total_tokens: 12 } }) };
  };
  const a = await evaluate(config, mock('译文'));
  const b = await evaluate(config, mock('译文二'));
  assert.ok(calls.every(([url, redirect]) => url === config.aiBase + '/chat/completions' && redirect === 'error'));
  assert.equal(a.overall.tokens, 12 * a.overall.requests);
  assert.equal(a.overall.samples, 300);
  assert.equal(a.overall.missing, 0);
  assert.ok(!JSON.stringify(a).includes(config.aiKey));
  assert.equal(compare(a, a).review.length, 0);
  assert.equal(compare(a, b).review.length, 299); // one Chinese sentence is preserved locally
  b.batches[0].rows[0].source = 'changed';
  assert.throws(() => compare(a, b), /different samples/);
});

test('评测拒绝非 HTTPS 地址，认证失败后立即停止', async () => {
  const config = { aiBase: 'http://example.invalid', aiModel: 'demo', aiKey: 'test' };
  let calls = 0;
  const denied = async () => { calls++; return { ok: false, status: 401 }; };
  await assert.rejects(evaluate(config, denied), /HTTPS/);
  await assert.rejects(evaluate({ ...config, aiBase: 'https://example.invalid' }, denied), /refused/);
  assert.equal(calls, 1);
});
