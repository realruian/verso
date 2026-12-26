'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const review = require('./evaluation/review');

const config = { aiBase: 'https://aihubmix.com/v1', aiKey: 'demo-private', aiModel: 'deepseek-v4.1-flash' };
const fixture = review.samples();
const notes = {
  model: 'deepseek-v4-1-flash-260910',
  usage: { total_tokens: 30, prompt_tokens: 21, completion_tokens: 9 }
};
function response(values, fields = {}) {
  return { ok: true, status: 200, json: async () => ({
    ...notes, ...fields, choices: [{ message: { content: JSON.stringify(values) } }]
  }) };
}

test('30 条固定语料可在无网络环境中完整回放，按类别均衡取样', async () => {
  assert.deepEqual(review.categories().map(([, entries]) => entries.length), [5, 5, 5, 5, 5, 5]);
  const parts = [];
  for (const batch of review.batches) parts.push(await review.groupTrial(batch));
  assert.ok(parts.length <= 6);
  assert.ok(parts.every(p => p.meta.requests === 1 && !p.meta.refusedExtraRequests && p.meta.tokens === null));
  const report = review.combine(parts, 'offline');
  assert.deepEqual(review.reportValues(report, fixture), fixture.map(item => item.reference));
  assert.ok(report.rows.every(row => !('reference' in row || 'focus' in row || 'terms' in row)));
  assert.ok(fixture.every(item => item.focus.length > 4));
});

test('逐项字幕上句及界面角色按实发位置绑定，题解与诊断均不外送', async () => {
  const parts = [];
  const seen = [];
  for (const name of review.batches) {
    const rows = fixture.filter(row => name === 'prose' ? ['news', 'tech'].includes(row.category) : row.category === name);
    const part = await review.groupTrial(name, config, async (url, init) => {
      assert.equal(seen.at(-1), 'reserved-' + name);
      seen.push(name);
      const { model, messages } = JSON.parse(init.body);
      assert.equal(url, config.aiBase + '/chat/completions');
      assert.equal(model, config.aiModel);
      assert.equal(init.redirect, 'error');
      assert.deepEqual(messages.map(m => m.role), ['system', 'user']);
      assert.deepEqual(JSON.parse(messages[1].content), rows.map(r => r.source));
      assert.doesNotMatch(init.body, /demo-private|"(?:reference|focus|checks)"|先看原文|我挺好的/);
      if (name === 'youtube') {
        assert.match(messages[0].content, /item 1 .*More coffee/);
        assert.match(messages[0].content, /item 2 .*How are you/);
      }
      if (name === 'ui') assert.match(messages[0].content, /UI 1: Media player.*UI 3: Job applications/);
      return response(rows.map(r => r.reference));
    }, { reserve: group => seen.push('reserved-' + group) });
    assert.equal(part.meta.reportedModel, notes.model);
    assert.deepEqual([part.meta.input, part.meta.output, part.meta.tokens], [21, 9, 30]);
    assert.equal(part.meta.missing, 0);
    parts.push(part);
  }
  assert.equal(seen.length, 2 * review.batches.length);
  assert.ok(!JSON.stringify(review.combine(parts, config.aiModel)).includes(config.aiKey));
});

test('停用意外目的地、无返回标识及不一致模型，收到损坏译文不自动增加实际调用', async () => {
  let sent = 0;
  for (const delta of [{ aiKey: '' }, { aiBase: config.aiBase + '/' }, { aiModel: 'auto' },
    { aiBase: 'http://example.org' }, { aiBase: config.aiBase + '?access=local' }]) {
    await assert.rejects(review.groupTrial('ui', { ...config, ...delta }, () => ++sent), /fixed model/);
  }
  assert.equal(sent, 0);
  for (const model of ['other-version', undefined, null]) {
    const part = await review.groupTrial('youtube', config, async () => {
      sent++;
      return response(['one'], { model });
    });
    assert.equal(part.meta.error, 'model-mismatch');
    assert.equal(part.meta.missing, 5);
  }
  const broken = await review.groupTrial('ui', config, async () => {
    sent++;
    return response(['wrong length']);
  });
  assert.equal(broken.meta.requests, 1);
  assert.ok(broken.meta.refusedExtraRequests > 0);
  assert.equal(sent, 4);
  await assert.rejects(review.groupTrial('ui', config, () => ++sent, {
    reserve() { throw Error('budget'); }
  }), /budget/);
  assert.equal(sent, 4);
});

test('盲评页只嵌入译文，拦截错配上下文与重复编号，脚本标记作纯文本显示', t => {
  const a = review.template();
  for (const r of a.rows) r.translation = '内容</script><img onerror=fail()>';
  const b = structuredClone(a);
  a.model = 'metadata-do-not-copy';
  a.rows[0].flags = ['private-flag'];
  const doc = review.html([a, b]);
  assert.doesNotMatch(doc, /metadata-do-not-copy|private-flag|内容<\/script>/);
  assert.match(doc, /\\u003c\/script>/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verso-blind-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(review.build(dir, [a, b]).embedded, true);
  assert.throws(() => review.build(dir), /new output/);
  assert.throws(() => review.html([b]));
  b.rows[0].after = 'changed';
  assert.throws(() => review.html([a, b]), /context/);
  b.rows[0] = b.rows[1];
  assert.throws(() => review.html([a, b]), /IDs/);
});

test('量值、标记、受保护代码分别提示风险，不把措辞差异直接算作语义错误', () => {
  const item = id => fixture.find(e => e.id === id);
  const code = item('mixed-42');
  assert.deepEqual(review.checks(code, code.reference), []);
  assert.ok(review.checks(code, code.reference.replace('npm', 'pnpm')).includes('code'));
  assert.ok(review.checks(code, code.reference.replace('i=2', 'i=0')).includes('markup'));
  assert.ok(review.checks(item('tech-86'), '在 511 个词元处截断').includes('literal'));
  assert.ok(review.checks(item('ui-40'), '存在未保存的更改。').includes('literal'));
  assert.deepEqual(review.checks(item('youtube-02'), '不必了，谢谢'), []);
  assert.ok(review.checks(item('youtube-04'), 'I am good.').includes('echo'));
});

test('仅完整且固定预算的显式命令可进入在线流程，环境变量不会触发自动运行', () => {
  for (const args of [[], ['--live'], ['--max-requests', '6'], ['--live', '--max-requests', '600'],
    ['--live', '--max-requests', '6', '--retry']]) {
    const run = spawnSync(process.execPath, [
      '--import', 'data:text/javascript,globalThis.fetch=()=>process.exit(90)',
      require.resolve('./evaluation/review'), ...args
    ], { encoding: 'utf8', env: {
      VERSO_API_KEY: config.aiKey, VERSO_MODEL: config.aiModel, VERSO_API_BASE: config.aiBase
    } });
    assert.equal(run.status, args.length ? 1 : 0);
    assert.ok(!(run.stdout + run.stderr).includes(config.aiKey));
  }
});
