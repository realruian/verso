const test = require('node:test');
const assert = require('node:assert/strict');
const { corpus, score, summarize, evaluate, compare } = require('./evaluation/run');

test('6 类各 100 条，离线回放通过真实提示词和结果解析，不输出模型得分', async () => {
  const groups = corpus();
  const rows = groups.flatMap(g => g.rows);
  assert.equal(new Set(rows.map(r => r.id)).size, 600);
  assert.equal(new Set(rows.map(r => r.source)).size, 593); // Deliberate repetitions across contexts.
  for (const row of rows) assert.equal(score(row, row.reference).f1, 1, row.id);
  assert.deepEqual(await evaluate(), { mode: 'offline', groups: 62, samples: 600 });
});

test('评测分别统计空译、原样返回、词条缺失和未报告的用量', () => {
  const row = { source: 'A new cache', reference: '新缓存', terms: ['缓存'] };
  const data = summarize([
    { requests: 1, instructionBytes: 15, sourceBytes: 20, tokens: 42, ms: 40, rows: [score(row, '新缓存'), score(row, '')] },
    { requests: 1, instructionBytes: 14, sourceBytes: 10, tokens: null, ms: 201, rows: [score(row, 'A new cache')] }
  ]);
  assert.deepEqual(data, {
    samples: 3, missing: 1, echo: 1, bigramF1: 0.3333, missedChecks: 2, checks: 3,
    consistent: 0, repeated: 1, requests: 2, p50ms: 40, p95ms: 201, tokens: null,
    instructionBytes: 29, sourceBytes: 30, inputTokens: null, outputTokens: null, cachedInputTokens: null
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
    const message = { content: JSON.stringify(inputs.map(source => {
      if (/^[a-z ]+$/i.test(source)) return text;
      return source.startsWith('<a i=') ? source.replace('>', '>' + text) : text + source;
    })) };
    return { ok: true, json: async () => ({ choices: [{ message }], usage: {
      total_tokens: 12, prompt_tokens: 8, completion_tokens: 4,
      ...(calls.length % 2 ? {prompt_cache_hit_tokens: 3} : {prompt_tokens_details: {cached_tokens: 3}})
    } }) };
  };
  const a = await evaluate(config, mock('译文'), { maxRequests: 62 });
  const b = await evaluate(config, mock('译文二'));
  assert.ok(calls.every(([url, redirect]) => url === config.aiBase + '/chat/completions' && redirect === 'error'));
  assert.equal(a.overall.tokens, 12 * a.overall.requests);
  assert.equal(a.overall.inputTokens, 8 * a.overall.requests);
  assert.equal(a.overall.outputTokens, 4 * a.overall.requests);
  assert.equal(a.overall.cachedInputTokens, 3 * a.overall.requests);
  assert.equal(a.overall.samples, 600);
  assert.equal(a.overall.missing, 0);
  assert.ok(!JSON.stringify(a).includes(config.aiKey));
  assert.equal(compare(a, a).review.length, 0);
  assert.equal(compare(a, b).review.length, 599); // one Chinese sentence is preserved locally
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

test('离线统计实际请求中的 UTF-8 字节，不把字符数当成模型 Token 数或质量评估', async () => {
  const profile = await evaluate(null, null, {profile:true});
  assert.equal(profile.mode, 'profile');
  assert.equal(profile.overall.requests, 62);
  const expected = corpus().reduce((size, group) => {
    // mixed-47 只发操作标签，mixed-48 仅含中文与保留的品牌名。
    const texts = group.rows.filter(row => row.id !== 'mixed-48')
      .map(row => row.id === 'mixed-47' ? 'New issue' : row.source);
    return size + Buffer.byteLength(JSON.stringify(texts));
  }, 0);
  assert.equal(profile.overall.sourceBytes, expected);
  assert.ok(profile.overall.instructionBytes > 0 && profile.overall.instructionBytes < 55000);
  assert.ok(!('inputTokens' in profile.overall) && !('bigramF1' in profile.overall));
  assert.equal(Object.values(profile.byCategory).reduce((sum,b) => sum + b.instructionBytes, 0), profile.overall.instructionBytes);
});

test('单次响应缺少缓存用量时，只将对应分组和汇总的该字段标为未知', async () => {
  const config = { aiBase: 'https://example.invalid', aiModel: 'demo', aiKey: 'test' };
  let count = 0;
  const report = await evaluate(config, async (url, init) => {
    const inputs = JSON.parse(JSON.parse(init.body).messages[1].content);
    const message = { content: JSON.stringify(inputs.map(s => '译文' + s)) };
    const usage = { total_tokens: 12, prompt_tokens: 8, completion_tokens: 4 };
    if (count++) usage.prompt_cache_hit_tokens = 0;
    return { ok: true, json: async () => ({ choices: [{ message }], usage }) };
  });
  assert.equal(report.overall.cachedInputTokens, null);
  assert.equal(report.byCategory.tech.cachedInputTokens, null);
  assert.equal(report.byCategory.news.cachedInputTokens, 0);
  assert.equal(report.overall.inputTokens, 8 * count);
  assert.equal(report.overall.tokens, 12 * count);
});

test('实测请求上限包含拆分重试，请求超限或参数非法不会继续调用模型', async () => {
  const config = { aiBase: 'https://example.invalid', aiModel: 'demo', aiKey: 'test' };
  let count = 0;
  const bad = async () => {
    count++;
    return {ok:true, json: async () => ({choices:[{message:{content:'[]'}}]})};
  };
  for (const maxRequests of [0, -1, 1.5, NaN]) await assert.rejects(evaluate(config, bad, {maxRequests}), /Invalid request/);
  await assert.rejects(evaluate(config, bad, {profile:true}), /offline/);
  assert.equal(count, 0);
  await assert.rejects(evaluate(config, bad, {maxRequests:2}), /limit reached/);
  assert.equal(count, 2);
});
