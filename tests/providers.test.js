const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { setImmediate: settle } = require('node:timers/promises');

function setup(reply) {
  const session = {}, ai = [];
  const config = { aiBase: 'https://example.invalid', aiKey: 'test', aiModel: 'test', glossary: 'The New York Times = 保留' };
  let changed;
  const context = {
    URL, URLSearchParams, AbortSignal, AbortController, setTimeout, clearTimeout,
    chrome: { storage: {
      local: { async get() { return { ...config }; } },
      onChanged: { addListener(fn) { changed = fn; } },
      session: { get: async () => ({ ...session }), set: async data => Object.assign(session, data) }
    } },
    async fetch(url, init) {
      if (url.startsWith('https://example.invalid/')) {
        const { messages } = JSON.parse(init.body);
        const payload = JSON.parse(messages[1].content);
        const texts = payload.map(row => typeof row === 'string' ? row : row.source);
        ai.push(texts);
        const content = JSON.stringify(await reply(texts, messages[0].content, payload));
        return { ok: true, json: async () => ({ choices: [{ message: { content } }] }) };
      }
      throw new Error('Unexpected provider');
    }
  };
  context.self = context;
  vm.createContext(context);
  for (const file of ['shared/languages.js', 'shared/glossary.js', 'shared/inline.js', 'background/validation.js', 'background/transport.js', 'background/terminology.js', 'background/providers.js']) {
    vm.runInContext(fs.readFileSync(require.resolve('../extension/' + file), 'utf8'), context, { filename: file });
  }
  return {
    ai, context, session,
    update(values) { Object.assign(config, values); changed(values, 'local'); },
    sessionChange(changes) { changed(changes, 'session'); },
    async run(texts, kind = 'subtitle', page = {}, engine = 'ai') {
      const result = await context.VersoProviders.translate(texts, 'zh-CN', page, { engine, kind });
      return [...result.translations];
    }
  };
}

test('首次读取设置先于变更通知时，不将原网页发给其他模型或密钥', async () => {
  const { context, ai } = setup(texts => texts.map(() => '译文'));
  for (const expectedService of [{ aiModel: 'previous' }, { aiModel: 'test', aiEpoch: 'previous' }]) {
    const result = await context.VersoProviders.translate(['private'], 'zh-CN', {}, { expectedService });
    assert.equal(result.stale, true);
  }
  assert.equal(ai.length, 0);
  await context.VersoProviders.translate(['current'], 'zh-CN', {}, { expectedService: { aiModel: 'test' } });
  assert.equal(ai.length, 1);
});

test('推荐译法默认仅附上本批次命中的完整词组，忽略大小写，保留较长的品牌名', async () => {
  const prompts = [];
  const { run, context } = setup((texts, prompt) => {
    prompts.push(prompt);
    return texts.map(() => '译文');
  });
  const entries = Object.values(context.Verso.recommendedTerms).flat();
  assert.equal(new Set(entries.map(([source]) => source.toLowerCase())).size, entries.length);
  await run(['Check the <a i=0>release notes</a> for GitHub Actions and Image-to-Video.'], 'page');
  assert.match(prompts[0], /Release Notes => 更新说明/);
  assert.match(prompts[0], /GitHub Actions => KEEP/);
  assert.match(prompts[0], /Image-to-Video => 图生视频/);
  assert.equal(prompts[0].match(/ => /g).length, 3);
  await run(['Apple Cursor Agent Token Model Claude Shorts Open an issue on GitHubber.', 'Large Language', 'Model'], 'page');
  assert.doesNotMatch(prompts[1], /Glossary/);
  await run(['The context window on GitHub is new.']);
  assert.match(prompts[2], /Context Window => 上下文窗口/);
  assert.match(prompts[2], /GitHub => KEEP/);
});

test('六类 200 条推荐词及所有收录的写法逐条匹配，变体不单独计数', async () => {
  let matches;
  const { run, context } = setup((texts, prompt) => {
    matches = JSON.parse(prompt.split('\n').find(line => line.includes(' => ')));
    return ['译文'];
  });
  const groups = Object.values(context.Verso.recommendedTerms);
  assert.deepEqual(groups.map(group => group.length), [50, 40, 25, 30, 25, 30]);
  const seen = new Set();
  for (const [name, result, ...aliases] of groups.flat()) {
    for (const form of [name, ...aliases]) {
      const normalized = form.toLowerCase().replaceAll('-', ' ');
      assert.ok(!seen.has(normalized), form);
      seen.add(normalized);
      matches = null;
      await run(['See ' + form + '.'], 'page');
      assert.deepEqual(matches, [name + ' => ' + (result || 'KEEP')], form);
    }
  }
});

test('AI 请求去重常见复数、空格、拼写与连字符变体，网页与字幕均保持原始输入', async () => {
  const prompts = [];
  const { run, ai } = setup((texts, prompt) => {
    prompts.push(prompt);
    return texts.map(() => '译文');
  });
  const input = ['AI agents, AI Agent, Large Language Models, keyframes and KEY FRAMES.',
    'text to video, Image‑to‑Video, open-source, frame\u00a0 rates, frame-rate.',
    'Request bodies, component libraries, accent colours.'];
  for (const kind of ['page', 'subtitle']) await run(input, kind);
  assert.deepEqual(ai, [input, input]);
  for (const prompt of prompts) {
    assert.match(prompt, /meaning matches.*plural/);
    const lines = JSON.parse(prompt.split('\n').find(line => line.includes(' => ')));
    assert.deepEqual(lines, ['AI Agent => AI 智能体', 'Large Language Model => 大语言模型',
      'Keyframe => 关键帧', 'Text-to-Video => 文生视频', 'Image-to-Video => 图生视频',
      'Open Source => 开源', 'Frame Rate => 帧率', 'Request Body => 请求体',
      'Component Library => 组件库', 'Accent Color => 强调色']);
  }
});

test('术语不跨片段、不匹配标识符和无关词，不把品牌和不可数词机械加 s', async () => {
  const { run } = setup((texts, prompt) => {
    assert.doesNotMatch(prompt, /Glossary/);
    return texts.map(() => '译文');
  });
  await run(['AI', 'Agents', 'Text to', 'Video', 'Frame\nRate', 'MyKeyframes, KEYFRAME_ID, _GitHub, OpenAI2.',
    'AI agencies, ChatGPTs, Open Sources, Training Datas, Deep Learnings, API Keyboard, UI, Apple, Cursor, Token.'], 'page');
});

test('个人译法优先覆盖已知变体，可分别指定单复数，关闭推荐仍可用', async () => {
  const prompts = [];
  const { run, update } = setup((texts, prompt) => {
    prompts.push(prompt);
    return ['译文'];
  });
  update({ glossary: 'AI Agent = 智能体\nKeyframe = 保留\nCommand Line = 命令列' });
  const input = ['AI Agents, AI-agent, key frames and a command-line interface.'];
  await run(input, 'page');
  update({ useRecommendedGlossary: false });
  await run(input, 'page');
  assert.equal(prompts.length, 1, '推荐项均被个人译法覆盖，关闭推荐无需重发');
  await run(input, 'page', { title: 'Different document' });
  assert.equal(prompts.length, 2, '在新页面冷启动，单独检验关闭推荐时的个人词条');
  for (const prompt of prompts) {
    assert.match(prompt, /AI Agent => 智能体/);
    assert.match(prompt, /Keyframe => KEEP/);
    assert.match(prompt, /Command Line => 命令列/);
    assert.equal(prompt.match(/ => /g).length, 3);
  }
  update({ useRecommendedGlossary: true, glossary: 'AI Agent = 单个智能体\nAI Agents = 多个智能体' });
  await run(['AI-Agent'], 'page');
  await run(['AI‑Agents'], 'page');
  assert.match(prompts[2], /AI Agent => 单个智能体/);
  assert.match(prompts[3], /AI Agents => 多个智能体/);
});

test('自定义译法、保留和短词优先，跨批次复用匹配规则时不会漏词', async () => {
  const prompts = [];
  const { run, update } = setup((texts, prompt) => {
    prompts.push(prompt);
    return ['我的译文 ' + texts[0].slice(-1)];
  });
  update({ glossary: 'release notes = 版本说明\nGitHub = 代码平台\nFrame Rate = 保留\nAI Agent =\nC++ = KEEP' });
  for (const n of [1, 2]) {
    await run(['GitHub Actions, AI Agent, C++, Release Notes, RELEASE NOTES, frame rate, ChatGPT ' + n], 'page');
  }
  for (const prompt of prompts) {
    assert.match(prompt, /release notes => 版本说明/);
    assert.match(prompt, /GitHub => 代码平台/);
    assert.match(prompt, /Frame Rate => KEEP/);
    assert.match(prompt, /AI Agent => KEEP/);
    assert.match(prompt, /C\+\+ => KEEP/);
    assert.match(prompt, /ChatGPT => KEEP/);
    assert.doesNotMatch(prompt, /更新说明|GitHub Actions =>|帧率|智能体/);
  }
});

test('个人术语在首次候选与后续匹配中都按 Unicode 大小写、词边界和别名判断', async () => {
  const matches = [];
  const p = setup((words, prompt) => {
    const line = prompt.split('\n').find(row => row.includes(' => '));
    matches.push(JSON.parse(line || '[]').sort());
    return ['译文'];
  });
  p.update({ useRecommendedGlossary: false,
    glossary: 'SDK = 开发套件\nKotlin = 编程语言\nCAFÉ = 咖啡\nC++ = KEEP\nAI Agent = 助手\n模型 = 模型名' });
  await p.run(['Other words.'], 'page');
  await p.run(['_ſDK, SDK_ID, SDK\u0301, xKotlin, C++_type, xCAFÉ, xAI‑Agents.'], 'page');
  await p.run(['使用ſDK、Kotlin、C++、café，还有 AI‑Agents 和大模型。'], 'page');
  await p.run(['大模型 SDK KOTLIN c++ CAFÉ AI\u00a0 Agents'], 'page');
  const expected = ['SDK => 开发套件', 'Kotlin => 编程语言', 'C++ => KEEP', 'CAFÉ => 咖啡',
    'AI Agent => 助手', '模型 => 模型名'].sort();
  assert.deepEqual(matches, [[], [], expected, expected]);
});

test('冷启动时不为无关个人词逐一构建完整边界，重复命中的词只构建一次', async () => {
  let compiled = 0;
  const p = setup(words => words.map(word => '译' + word));
  p.context.RegExp = class extends RegExp {
    constructor(source, flags) {
      super(source, flags);
      if (flags === 'giu' && source.includes('SampleTerm')) compiled++;
    }
  };
  p.update({ glossary: Array.from({ length: 500 }, (_, i) => 'SampleTerm' + i + ' = KEEP').join('\n') });
  await p.run(['A document without personal terms.'], 'page');
  assert.equal(compiled, 0);
  await p.run(['SampleTerm7 appears here.'], 'page');
  await p.run(['See SampleTerm7 again.'], 'page');
  assert.equal(compiled, 1);
});

test('开关隔离简中 AI 缓存，关闭仍使用自定义译法，其他语言 不受影响', async () => {
  const { context, run, update, ai } = setup((texts, prompt) => {
    assert.match(prompt, /Verso => KEEP/);
    return [prompt.includes('Keyframe => 关键帧') ? '推荐' : '自定义'];
  });
  update({ glossary: 'Verso = 保留' });
  const input = ['Verso Keyframe'];
  const other = target => context.VersoProviders.translate(input, target, '', { engine: 'ai' });
  assert.deepEqual(await run(input, 'page'), ['推荐']);
  for (const target of ['zh-TW', 'en', 'ja']) assert.equal((await other(target)).translations[0], '自定义');
  update({ useRecommendedGlossary: false });
  assert.deepEqual(await run(input, 'page'), ['自定义']);
  assert.equal((await other('zh-TW')).translations[0], '自定义');
  update({ useRecommendedGlossary: true });
  assert.deepEqual(await run(input, 'page'), ['推荐']);
  assert.equal(ai.length, 5);
});

test('AI 字幕允许原样保留产品名，关闭推荐后再按普通字幕处理', async () => {
  const { run, update } = setup(texts => texts);
  const input = ['Visual Studio Code'];
  assert.deepEqual(await run(input), input);
  update({ useRecommendedGlossary: false });
  assert.deepEqual(await run(input), ['']);
});

test('AI 失败、空译文和漏译字幕保留空位或返回错误', async () => {
  const { run, update } = setup(texts => texts.map(t => t === 'Good' ? '好' : t === 'Blank' ? '' : t));
  assert.deepEqual(await run(['Good', 'Blank', 'How are you?']), ['好', '', '']);
  await assert.rejects(run(['Blank'], 'page'), /未能翻译/);
  const failed = setup(() => []);
  await assert.rejects(failed.run(['A']), /条数/);
  await assert.rejects(failed.run(['B'], 'page'), /条数/);
  update({ googleFallback: 'false' });
  await assert.rejects(run(['Blank'], 'page'), /未能翻译/);
});

test('未配置密钥或地址不合规时不发送请求，AI 测试与实际翻译使用相同限制', async () => {
  const { run, context, ai, update } = setup(() => ['结果']);
  for (const [values, warning] of [[{ aiKey: ' ' }, /配置连接.*API Key/], [{ aiKey: 'test', aiBase: 'http://example.invalid' }, /HTTPS/]]) {
    update(values);
    await assert.rejects(run(['A'], 'page'), warning);
    await assert.rejects(context.VersoProviders.testAI(await context.Verso.settings()), warning);
  }
  assert.deepEqual(ai, []);
});

test('补译失败仍保留已成功的字幕，空译文不进入缓存', async () => {
  const { run, ai } = setup(texts => texts.map(t => t === 'Good' ? '好' : ''));
  assert.deepEqual(await run(['Good', 'Oops']), ['好', '']);
  assert.deepEqual(await run(['Good', 'Oops']), ['好', '']);
  assert.deepEqual(ai[1], ['Oops']);
});

test('字幕仅标明经过校验被拒的非空译文，缓存、重复项、共享请求及异常位置不串位', async () => {
  const p = setup(texts => texts.map(t => t === 'Good.' ? '好。' : t === 'Blank.' ? ' ' : '延迟 25 秒。'));
  const translate = texts => p.context.VersoProviders.translate(texts, 'zh-CN',
    { previousLines: texts.map(() => '') }, { kind: 'subtitle' });
  await translate(['Good.']);
  const bad = 'Delay: 25 ms.';
  const [first, second] = await Promise.all([
    translate(['Good.', bad, 'Blank.', bad]), translate([bad, 'Good.'])
  ]);
  assert.deepEqual([...first.translations], ['好。', '', '', '']);
  assert.deepEqual([...first.rejected], [1, 3]);
  assert.deepEqual([...second.rejected], [0]);
  assert.equal(first.failure, undefined);
  assert.deepEqual(p.ai, [['Good.'], [bad, 'Blank.']]);
  assert.equal((await translate(['Blank.'])).rejected, undefined);
  p.context.fetch = async () => ({ ok: false, status: 503 });
  const partial = await translate(['Good.', bad]);
  assert.deepEqual([...partial.failure.failed], [1]);
  assert.equal(partial.rejected, undefined);
});

test('字幕同时复用被拒的译文和失败的请求时，返回两组独立位置', async () => {
  const p = setup(() => ['延迟 25 秒。']);
  const hold = Promise.withResolvers(), fetch = p.context.fetch;
  p.context.fetch = async (url, init) => {
    await hold.promise;
    return init.body.includes('Offline.') ? { ok: false, status: 503 } : fetch(url, init);
  };
  const translate = texts => p.context.VersoProviders.translate(texts, 'zh-CN',
    { previousLines: texts.map(() => '') }, { kind: 'subtitle' });
  const invalid = translate(['Delay: 25 ms.']);
  const missing = assert.rejects(translate(['Offline.']), e => e.status === 503);
  await settle();
  const both = translate(['Offline.', 'Delay: 25 ms.']);
  hold.resolve();
  const [result] = await Promise.all([both, invalid, missing]);
  assert.deepEqual([...result.translations], ['', '']);
  assert.deepEqual([...result.rejected], [1]);
  assert.deepEqual([...result.failure.failed], [0]);
  assert.equal(result.failure.status, 503);
});

test('字幕条数不符不串行、不逐句重试，网页翻译保持原逻辑', async () => {
  const { run, ai } = setup(() => ['译文']);
  await assert.rejects(run(['A', 'B']), /条数/);
  assert.equal(ai.length, 1);
  const page = setup(texts => texts);
  await assert.rejects(page.run(['How are you?'], 'page'), /未能翻译/);
});

test('服务商错误中的私密请求内容不会显示在网页提示中', async () => {
  const { context } = setup(() => []);
  const fetch = context.fetch;
  context.fetch = (url, init) => url.startsWith('https://example.invalid/')
    ? { ok: true, json: async () => ({ error: { message: 'private sample echoed' } }) }
    : fetch(url, init);
  await assert.rejects(context.VersoProviders.translate(['Something'], 'zh-CN'), error =>
    /检查连接和模型/.test(error.message) && !/private sample/.test(error.message));
});

test('返回格式异常时只请求一次 AI，绝不把原始错误当作译文或连接测试结果', async () => {
  const { ai, run, context, session } = setup(() => 'error: ["not a translation"]');
  const texts = Array.from({ length: 30 }, (_, i) => 'line ' + i);
  await assert.rejects(run(texts, 'page'), /格式/);
  assert.deepEqual(session, {});
  assert.equal(ai.length, 1);
  await assert.rejects(context.VersoProviders.testAI(await context.Verso.settings()), /格式/);
});

test('网页数组条数异常最多二分一次，所有分支共享全局并发上限', async () => {
  let active = 0, peak = 0;
  const { ai, run } = setup(async texts => {
    peak = Math.max(peak, ++active);
    await settle();
    active--;
    return texts.length > 2 ? [] : texts.map(t => '译' + t);
  });
  const groups = Array.from({ length: 20 }, (_, i) => ['a', 'b', 'c', 'd'].map(s => s + i));
  const results = await Promise.all(groups.map(texts => run(texts, 'page')));
  assert.deepEqual(results, groups.map(texts => texts.map(t => '译' + t)));
  assert.ok(peak <= 16);
  assert.equal(ai.length, groups.length * 3);
  const bad = setup(() => []);
  await assert.rejects(bad.run(groups.flat(), 'page'), /条数/);
  assert.equal(bad.ai.length, 9); // 80 条分为 30、30、20，每批 1 次加 2 次拆分。
});

test('并发消息只请求未在途的片段，保持顺序与重复次数，补译也能复用', async () => {
  const { run, ai } = setup(async texts => {
    await settle();
    return texts.map(t => t === 'B' ? ' ' : '译' + t);
  });
  const groups = Array.from({ length: 8 }, (_, i) => ['B', 'A', 'B', 'C' + i]);
  const results = await Promise.all(groups.map(texts => run(texts, 'page')));
  assert.deepEqual(results, groups.map((_, i) => ['', '译A', '', '译C' + i]));
  assert.equal(ai.flat().length, 11);
  assert.deepEqual(ai.at(-1), ['B']);
});

test('AI 按实际提示词上下文缓存，不使用额外字段', async () => {
  const { run, ai } = setup((texts, prompt) => [prompt.includes('River') ? '河岸' : '银行']);
  const first = { title: 'Finance', host: 'example.invalid', extra: 'River' };
  assert.deepEqual(await run(['Bank'], 'page', first), ['银行']);
  assert.deepEqual(await run(['Bank'], 'page', { ...first, heading: first.title, extra: '' }), ['银行']);
  assert.deepEqual(await run(['Bank'], 'page', { ...first, heading: 'River' }), ['河岸']);
  assert.equal(ai.length, 2);
});

test('空白及非文本的网页结果只补译缺项，补译失败不缓存坏值，重试保留成功项', async () => {
  const { run, ai, session } = setup(texts =>
    texts.map(t => ({ A: '好', B: '  ', C: null, D: 99 })[t]));
  assert.deepEqual(await run(['A', 'B', 'C', 'D'], 'page'), ['好', '', '', '']);
  assert.deepEqual(ai, [['A', 'B', 'C', 'D'], ['B', 'C', 'D']]);
  assert.deepEqual(Object.values(session), ['好']);
  assert.deepEqual(ai[1], ['B', 'C', 'D']);
});

test('旧密钥请求的迟到失败不能覆盖新设置的在途任务或暂停新配置', async () => {
  const { context, run, update } = setup(texts => texts.map(t => '译' + t));
  const fetch = context.fetch;
  let fail;
  context.fetch = (url, init) => init.headers.Authorization === 'Bearer test'
    ? new Promise(resolve => { fail = () => resolve({ ok: false, status: 401 }); })
    : fetch(url, init);
  const old = run(['A'], 'page');
  await settle();
  update({ aiKey: 'new' });
  const fresh = run(['A'], 'page');
  await settle();
  fail();
  await assert.rejects(old, /401/);
  assert.deepEqual(await fresh, ['译A']);
  assert.deepEqual(await run(['B'], 'page'), ['译B']);
});

test('切换连接也会中止手动重译和先前词表下的请求，迟到的 503 不携带旧凭据重试', async () => {
  for (const fresh of [true, false]) {
    const p = setup(words => words.map(t => '译' + t));
    const late = Promise.withResolvers(), calls = [];
    const fetch = p.context.fetch;
    p.context.setTimeout = fn => setImmediate(fn);
    p.context.clearTimeout = clearImmediate;
    p.context.fetch = async (url, init) => {
      calls.push(init);
      if (calls.length === 1) return late.promise;
      return fetch(url, init);
    };
    const request = p.context.VersoProviders.translate(['Old'], 'zh-CN', {}, { fresh });
    await settle();
    if (!fresh) p.update({ glossary: 'Old = 旧' });
    p.update({ aiKey: 'replacement' });
    late.resolve({ ok: false, status: 503 });
    await assert.rejects(request, { name: 'AbortError' });
    assert.equal(calls[0].signal.aborted, true);
    assert.deepEqual(await p.run(['New'], 'page'), ['译New']);
    assert.deepEqual(calls.map(c => c.headers.Authorization), ['Bearer test', 'Bearer replacement']);
    assert.deepEqual(Object.values(p.session), ['译New']);
  }
});

test('长网页占满并发时，实时字幕和当前视口先于排队的预取内容', async () => {
  const engine = 'ai', limit = 15;
  const { context, run } = setup(texts => texts.map(t => '译' + t));
  const fetch = context.fetch;
  const started = [], release = [];
  context.fetch = async (url, init) => {
    const texts = JSON.parse(JSON.parse(init.body).messages[1].content);
    started.push(texts[0]);
    if (started.length <= limit) await new Promise(resolve => release.push(resolve));
    return fetch(url, init);
  };
  const pages = Array.from({ length: limit }, (_, i) => run(['page' + i], 'page', {}, engine));
  await settle();
  pages.push(context.VersoProviders.translate(['prefetch'], 'zh-CN', {}, {engine, kind:'page', prefetch:true}));
  await settle();
  pages.push(run(['viewport'], 'page', {}, engine));
  await settle();
  const caption = run(['cue'], 'subtitle', {}, engine);
  await settle();
  assert.equal(started.length, limit + 1);
  assert.equal(started.at(-1), 'cue');
  await caption;
  release.shift()();
  await settle();
  assert.deepEqual(started.slice(limit), ['cue', 'viewport', 'prefetch']);
  for (const resume of release) resume();
  await Promise.all(pages);
});

test('临时读取失败不会让以后所有翻译卡在同一个失败结果', async () => {
  const { context, run } = setup(() => ['译文']);
  const read = context.Verso.settings;
  context.Verso.settings = async () => { throw new Error('unavailable'); };
  await assert.rejects(run(['Hello']), /unavailable/);
  context.Verso.settings = read;
  assert.deepEqual(await run(['Hello']), ['译文']);
});

test('同批和跨消息的重复片段在缓存读取时就合并，只查询新增项', async () => {
  const { context, run, ai } = setup(texts => texts.map(t => '译' + t));
  const reads = [];
  context.chrome.storage.session.get = async keys => {
    reads.push(keys.length);
    await settle();
    return {};
  };
  const results = await Promise.all([run(['A', 'A', 'B']), run(['B', 'A']), run(['C', 'B'])]);
  assert.deepEqual(reads, [2, 1]);
  assert.deepEqual(results, [['译A', '译A', '译B'], ['译B', '译A'], ['译C', '译B']]);
  assert.deepEqual(ai.flat().sort(), ['A', 'B', 'C']);
});

test('并发读取命中项不受同批其他片段翻译失败影响，失败后可重试', async () => {
  let fail = true;
  const { run, ai } = setup(texts => fail && texts.includes('B') ? [] : texts.map(t => '译' + t));
  await run(['A']);
  await Promise.all([
    run(['A', 'B']).then(values => assert.deepEqual(values, ['译A', ''])),
    run(['A']).then(values => assert.deepEqual(values, ['译A']))
  ]);
  fail = false;
  assert.deepEqual(await run(['A', 'B']), ['译A', '译B']);
  assert.deepEqual(ai, [['A'], ['B'], ['B']]);
});

test('缓存写入失败保留已有译文及其他会话数据，照常返回译文且允许下次重试', async () => {
  const { context, run, session, ai } = setup(texts => texts.map(t => '译' + t));
  session.other = '保留';
  await run(['A']);
  const storage = context.chrome.storage.session;
  const set = storage.set;
  storage.clear = async () => { for (const key of Object.keys(session)) delete session[key]; };
  storage.set = async () => { throw new Error('session unavailable'); };
  assert.deepEqual(await run(['B']), ['译B']);
  assert.equal(session.other, '保留');
  storage.set = set;
  assert.deepEqual(await run(['A', 'B']), ['译A', '译B']);
  assert.deepEqual(ai, [['A'], ['B'], ['B']]);
});

test('会话缓存只按连续写入故障暂停，保留命中，恢复后自动复查且不清除诊断', async () => {
  for (const fault of ['quota', 'measure', 'write']) {
    const p = setup(texts => texts.map(t => '译' + t));
    const store = p.context.chrome.storage.session, save = store.set;
    let now = 10000, broken = false, checks = 0;
    p.context.Date = { now: () => now };
    store.getBytesInUse = async () => {
      checks++;
      if (broken && fault === 'measure') throw Error();
      return 9 * 1024 * 1024 + Number(broken && fault === 'quota');
    };
    store.set = async data => {
      if (broken && fault === 'write' && Object.keys(data).some(k => k.startsWith('a5:'))) throw Error();
      return save(data);
    };
    const visit = text => p.run([text], 'page');
    await visit('Before.');
    broken = true;
    for (let i = 0; i < 3; i++) await visit('Unavailable.');
    assert.equal(checks, 4);
    assert.equal(p.context.VersoTransport.diagnostics().session, 3);
    assert.deepEqual(await visit('Before.'), ['译Before.']);
    now += 4999;
    await visit('During.');
    assert.equal(checks, 4);
    now++;
    await Promise.all(['Alpha.', 'Beta.', 'Gamma.'].map(visit));
    assert.equal(checks, 5);
    assert.equal(p.context.VersoTransport.diagnostics().session, 4);
    broken = false;
    now += 5000;
    const calls = p.ai.length;
    for (let i = 0; i < 4; i++) await visit('After.');
    assert.equal(p.ai.length - calls, 1);
    assert.equal(checks, 6);
    assert.equal(p.context.VersoTransport.diagnostics().session, 4);
  }
});

test('累计的读写异常及历史诊断不会禁止保存新译文，腾出空间可提前复查', async () => {
  const p = setup(texts => texts.map(t => '译' + t));
  const store = p.context.chrome.storage.session, read = store.get;
  p.context.VersoTransport.diagnose('session', 3);
  let full = false;
  store.getBytesInUse = async () => full ? 10 * 1024 * 1024 : 0;
  const repeat = async text => {
    const before = p.ai.length;
    for (let i = 0; i < 4; i++) await p.run([text], 'page');
    assert.equal(p.ai.length - before, 1);
  };
  for (const name of ['First.', 'Second.', 'Third.']) {
    full = true;
    await p.run(['Over limit.'], 'page');
    full = false;
    await repeat(name);
  }
  store.get = async () => { throw Error('session temporarily unavailable'); };
  await p.run(['Temporary.'], 'page');
  store.get = read;
  await repeat('After read failure.');
  full = true;
  for (let i = 0; i < 3; i++) await p.run(['Over limit.'], 'page');
  full = false;
  p.sessionChange({ filler: { oldValue: 'removed' } });
  await repeat('Reclaimed.');
});

test('连接测速实际请求固定短句，不使用正文、术语、缓存、自动重试', async () => {
  const { context, ai } = setup((texts, prompt) => {
    assert.doesNotMatch(prompt, /PRIVATE|Glossary/);
    return ['测试'];
  });
  const { testAI } = context.VersoProviders;
  const config = { ...await context.Verso.settings(), glossary: 'quick = PRIVATE' };
  for (const id of ['first', 'second']) {
    assert.ok((await testAI({ ...config, aiModel: id })).ms >= 0);
  }
  assert.equal(ai.length, 2);
  assert.ok(ai.every(batch => batch.length === 1 && batch[0].includes('quick brown fox')));
  let calls = 0;
  context.fetch = async () => { calls++; throw Object.assign(new Error(), { name: 'TimeoutError' }); };
  await assert.rejects(testAI(config), /超时/);
  assert.equal(calls, 1);
});

test('只保留当前已保存连接的测试结论，排除草稿、其他模型与旧连接迟到结果', async () => {
  const { context, update } = setup(() => ['测试']);
  const config = await context.Verso.settings('connection');
  const { health } = context.VersoTransport;
  const { testAI } = context.VersoProviders;
  const fetch = context.fetch;
  context.fetch = async () => ({ ok: false, status: 401 });
  await assert.rejects(testAI(config), /401/);
  const { service } = await health();
  assert.equal(service.probe, 'auth401');
  assert.equal(service.status, 0);
  assert.deepEqual({ ...service.failures }, {});
  context.fetch = async () => ({ ok: false, status: 402 });
  for (const draft of [{ aiBase: config.aiBase + '/v2' }, { aiModel: 'draft' }, { aiKey: 'draft' }]) {
    await assert.rejects(testAI({ ...config, ...draft }), /402/);
    assert.equal((await health()).service.probe, 'auth401');
  }
  context.fetch = fetch;
  await testAI(config);
  assert.equal((await health()).service.probe, 'ok');
  assert.equal((await health()).service.recent, '');
  const pending = Promise.withResolvers();
  context.fetch = () => pending.promise;
  const late = testAI(config);
  update({ aiModel: 'replacement' });
  pending.resolve({ ok: false, status: 403 });
  await assert.rejects(late, /403/);
  assert.equal((await health()).service.probe, '');
});

test('当前连接的测试限流有独立截止时间，不增加网页和字幕失败次数', async () => {
  const { context } = setup(() => ['测试']);
  const now = Date.now();
  context.Date = { now: () => now };
  context.fetch = async () => ({ ok: false, status: 429, headers: { get: () => '37' } });
  await assert.rejects(context.VersoProviders.testAI(await context.Verso.settings()), /频繁/);
  const { service } = await context.VersoTransport.health();
  assert.equal(service.probe, 'limited');
  assert.equal(service.testUntil, now + 37000);
  assert.deepEqual({ ...service.failures }, {});
});

test('测速不计入队列等待时间，网络超时与网页一致', async () => {
  const size = 15;
  const { context } = setup(() => ['译文']);
  const provider = context.VersoProviders;
  const config = await context.Verso.settings();
  let unblock;
  const waiting = new Promise(resolve => { unblock = resolve; });
  const fetch = context.fetch;
  let calls = 0, now = 0;
  const limits = [];
  context.Date = { now: () => now };
  context.AbortSignal = { any: AbortSignal.any, timeout(ms) { limits.push(ms); return AbortSignal.timeout(ms); } };
  context.fetch = async (...args) => {
    if (++calls <= size) await waiting;
    else now += 85;
    return fetch(...args);
  };
  const test = () => provider.testAI(config);
  const initial = Array.from({ length: size }, test);
  const extra = test();
  assert.equal(calls, size);
  now = 12700;
  unblock();
  await Promise.all(initial);
  assert.equal((await extra).ms, 85);
  assert.equal(limits.at(-1), 20000);
});

test('同一网页消息中的分批失败仅重试缺项', async () => {
  const texts = Array.from({ length: 31 }, (_, i) => 'Chapter ' + (i + 1));
  let bad = true;
  const p = setup(items => bad && items.includes('Chapter 31') ? 'invalid' : items.map(t => '译' + t));
  const result = await p.run(texts, 'page');
  assert.deepEqual(result.slice(0, 30), texts.slice(0, 30).map(t => '译' + t));
  assert.equal(result[30], '');
  bad = false;
  await p.run(texts, 'page');
  assert.deepEqual(p.ai.map(a => a.length), [30, 1, 1, 1]);
});

test('条数错误拆分后，保留成功一半。即使失败项再次报错，缓存命中仍可用', async () => {
  const p = setup(items => items.includes('bad') ? [] : items.map(t => '译' + t));
  assert.deepEqual(await p.run(['ok', 'bad'], 'page'), ['译ok', '']);
  assert.deepEqual(await p.run(['ok', 'bad'], 'page'), ['译ok', '']);
  assert.deepEqual(p.ai, [['ok', 'bad'], ['ok'], ['bad'], ['bad']]);
});

test('整句英文原样返回不算网页译文，保留品牌、链接、代码及用户指定的原文', async () => {
  const unchanged = ['The New York Times', 'Visual Studio Code', 'https://example.org/this/is/a/long/path',
    '<a i=0 class="notranslate">npm run build -- --watch</a>', 'This Is a Brand'];
  const english = 'This paragraph explains how to build a video player.';
  const p = setup(items => items);
  p.update({glossary: 'The New York Times = KEEP\nThis Is a Brand = 保留'});
  assert.deepEqual(await p.run([...unchanged, english], 'page'), [...unchanged, '']);
  assert.ok(!Object.values(p.session).includes(english));
  await assert.rejects(p.run([english], 'page'), /未能翻译/);
  assert.deepEqual(p.ai[1], [english]);
});

test('中文回帖里零散的英文词、缩写和账号原样保留，不触发补译', async () => {
  const replies = [
    '第 5 条最实用。与其用提示词 PUA 它，不如把经验写进 skill 和校验脚本里。',
    '把 bug 写进测试，下次更新 app 就能发现。',
    '用 AI 写代码，review 还要自己看。',
    '<a i=0>正在回复</a><a i=1>@alice</a><a i=2>@bob</a>',
    '@alice @bob @carol @dave'
  ];
  const p = setup(items => items);
  for (let i = 0; i < 2; i++) assert.deepEqual(await p.run(replies, 'page'), replies);
  assert.deepEqual(p.ai, [replies]);
});

test('中文中连续的英文短语、完整英文句子和数字缺失仍需补译，只重发失败项', async () => {
  const kept = '这个 app 我用来写 blog。';
  const invalid = ['请点击 Save changes 后关闭窗口。', '已更新，please try again。',
    'Follow @alice_42 for more details.', '请在 12 秒内更新 app。', '我用 AI 管理 skill。'];
  const p = setup(items => items.map(text => text.replace('12', '15')));
  p.update({ glossary: 'skill = 技能' });
  assert.deepEqual(await p.run([kept, ...invalid], 'page'), [kept, ...invalid.map(() => '')]);
  assert.deepEqual(p.ai, [[kept, ...invalid], invalid]);
  assert.deepEqual(Object.values(p.session), [kept]);
});

test('简中正文只包含保留品牌时本机跳过，真实混合外语、繁体及用户覆盖仍会翻译', async () => {
  const p = setup(items => items.map(t => t === 'Create a new branch' ? '创建分支' : '译' + t));
  const kept = '请使用 GitHub 和 VS Code。';
  const mixed = '请在 GitHub 中选择 Create a new branch。';
  assert.deepEqual(await p.run([kept, mixed], 'page'), [kept, '请在 GitHub 中选择「创建分支」。']);
  assert.deepEqual(p.ai, [['Create a new branch']]);
  assert.deepEqual(await p.run([kept], 'page', { traditional: true }), ['译' + kept]);
  p.update({glossary: 'GitHub = 代码平台'});
  assert.deepEqual(await p.run([kept], 'page'), ['译' + kept]);
});

test('同一句字幕在不同上下文中分开翻译，重放同段复用缓存', async () => {
  const lines = ['More coffee?', "I am good.", 'How are you?', "I am good."];
  const expected = ['再来点咖啡吗', '不用了', '你好吗', '我很好'];
  const p = setup(items => items.map((_, i) => expected[i]));
  assert.deepEqual(await p.run(lines), expected);
  assert.deepEqual(await p.run(lines), expected);
  assert.deepEqual(p.ai, [lines]);
  const q = setup((_, prompt) => [prompt.includes('More coffee') ? '不用了' : '我很好']);
  for (const [previous, answer] of [['More coffee?', '不用了'], ['How are you?', '我很好']]) {
    assert.deepEqual(await q.run(['I am good.'], 'subtitle', { previous }), [answer]);
  }
  assert.equal(q.ai.length, 2);
});

test('上句已缓存时，AI 仍能看到回答所需的上文，单句重放复用同一结果', async () => {
  const p = setup((texts, prompt) => texts.map(t => t === 'More coffee?' ? '再来点咖啡吗' : prompt.includes('More coffee?') ? '不用了' : '我很好'));
  await p.run(['More coffee?']);
  assert.deepEqual(await p.run(['More coffee?', 'I am good.']), ['再来点咖啡吗', '不用了']);
  assert.deepEqual(await p.run(['I am good.'], 'subtitle', { previous: 'More coffee?' }), ['不用了']);
  assert.deepEqual(p.ai, [['More coffee?'], ['I am good.']]);
});

test('AI 整批不可用时本机保留的品牌句也不发给补译服务', async () => {
  const p = setup(() => []);
  const kept = '请登录 GitHub。';
  await assert.rejects(p.run([kept, 'Join'], 'page'), /条数/);
  assert.deepEqual(p.ai, [['Join']]);
});

test('行内标记缺失、重复或未闭合时该段不入缓存，允许调整顺序及属性引号', async () => {
  const html = '<a i=0>Open </a><a i=1>settings</a>';
  const ok = '<a i="1">设置</a><a i=0>打开</a>';
  for (const wrong of ['打开设置', '<a i=0>打开</a><a i=0>设置</a>', '<a i=0>打开<a i=1>设置</a>',
    '<a i=0></a><a i=1> </a>', '<a i=0>打开</a><a i=1>设置</a></a>', '<a i=0>打开</a><a i=1 i=0>设置</a>']) {
    let value = wrong;
    const p = setup(items => items.map(t => t === html ? value : '已完成'));
    assert.deepEqual(await p.run(['Done', html], 'page'), ['已完成', '']);
    value = ok;
    assert.deepEqual(await p.run(['Done', html], 'page'), ['已完成', ok]);
    assert.deepEqual(p.ai[1], [html]);
    assert.ok(!Object.values(p.session).includes(wrong));
  }
});


test('只拦截损坏的译文，拒绝缓存或静默发送给其他服务', async () => {
  const pairs = new Map([
    ['The discount is 15% until Friday.', '优惠幅度为 50%，截至周五。'],
    ['Save 25% today', '今天节省 25'],
    ['The price is $42.50.', '售价 42.50 欧元。'],
    ['Expires 2026-09-14', '有效期至 2026 年 9 月 15 日'],
    ['You have {count} unsaved changes.', '你有未保存的更改。'],
    ['Hello {{name}}, %1$s and $user!', '你好，{{name}}、%1$s 和 $other！'],
    ['Visit https://example.org/help for details.', '详情见 https://example.org。'],
    ['Upload complete<br>Open folder', '上传完成打开文件夹'],
    ['First line\nNext line', '第一行下一行'],
    ['この機能はまだ利用できません。', 'この機能はまだ利用できません。'],
    ['아직 사용할 수 없습니다.', '아직 사용할 수 없습니다.'],
    ['这个 New issue 还没有处理。', '这个 New issue 还没有处理。']
  ]);
  const p = setup(items => items.map(t => pairs.get(t) || '已保存'));
  const inputs = [...pairs.keys()];
  const expected = ['已保存', ...inputs.map(t => '')];
  for (let i = 0; i < 2; i++) assert.deepEqual(await p.run(['Saved', ...inputs], 'page'), expected);
  assert.deepEqual(p.ai.slice(1), [inputs, inputs, inputs]);
  assert.ok(Object.values(p.session).every(t => t === '已保存'));
});

test('保留本地化数字、日期、换序变量、代码与指定保留的专名', async () => {
  const pairs = new Map([
    ['On 14 September 2026, save 15%.', '2026 年 9 月 14 日优惠百分之十五。'],
    ['Expires 2026-09-14', '有效期至 ２０２６ 年 ９ 月 １４ 日'],
    ['Pay $1,250.00 for 2 items', '两件共 1250 美元'],
    ['Total €3.50', '共计 3,50 欧元'],
    ['Hi, {{name}}!<br>Order {id}', '订单 {id}<br />你好，{{name}}！'],
    ['Visit https://example.org/help.', '访问 https://example.org/help。'],
    ['请使用 GitHub 和 VS Code。', '请使用 GitHub 和 VS Code。'],
    ['支持 Visual Studio Code。', '支持 Visual Studio Code。'],
    ['<a i=0 class="notranslate">npm run build -- --watch</a>', '<a i=0 class="notranslate">npm run build -- --watch</a>'],
    ['さようなら', 'さようなら']
  ]);
  const p = setup(items => items.map(t => pairs.get(t)));
  p.update({ glossary: 'さようなら = KEEP\nVisual Studio Code = KEEP' });
  assert.deepEqual(await p.run([...pairs.keys()], 'page'), [...pairs.values()]);
});

test('AI 字幕不缓存缺失数字或损坏的占位符', async () => {
  const p = setup(() => ['等一下', '小费为 5%', '아직 사용할 수 없습니다.']);
  assert.deepEqual(await p.run(['Wait.', 'Tip is 15%', '아직 사용할 수 없습니다.']), ['等一下', '', '']);
  assert.equal(Object.keys(p.session).length, 1);
});

test('释放单个标签页不影响其他页面共享的请求，最后一个离开才终止且不补译', async () => {
  const engine = 'ai';
  const p = setup(items => items.map(t => '译' + t));
  const fetch = p.context.fetch, requests = [];
  p.context.fetch = (url, init) => new Promise((resolve, reject) => {
    requests.push({signal:init.signal, finish:() => resolve(fetch(url, init))});
    init.signal.addEventListener('abort', () => reject(init.signal.reason), {once:true});
  });
  const [a, b, c] = [new AbortController(), new AbortController(), new AbortController()];
  const start = (text, {signal}) => p.context.VersoProviders.translate([text], 'zh-CN', {}, {engine,signal});
  const left = assert.rejects(start('shared', a), {name:'AbortError'});
  const right = start('shared', b);
  const orphan = assert.rejects(start('obsolete', c), {name:'AbortError'});
  await settle();
  assert.equal(requests.length, 2);
  a.abort();
  c.abort();
  assert.equal(requests[0].signal.aborted, false);
  assert.equal(requests[1].signal.aborted, true);
  await left;
  const again = start('obsolete', b);
  await settle();
  assert.equal(requests.length, 3);
  requests[0].finish();
  requests[2].finish();
  await orphan;
  assert.ok((await right).translations[0].endsWith('shared'));
  assert.ok((await again).translations[0].endsWith('obsolete'));
});

test('拥塞时撤销排队中的翻译，不占用后续名额或触发补译', async () => {
  const engine = 'ai', limit = 15;
  const p = setup(items => items);
  const fetch = p.context.fetch, release = [];
  p.context.fetch = (...args) => new Promise(resolve => release.push(() => resolve(fetch(...args))));
  const work = Array.from({length:limit}, (_, i) => p.run(['p'+i], 'page', {}, engine));
  const controller = new AbortController();
  const pending = p.context.VersoProviders.translate(['skip'], 'zh-CN', {}, {engine,signal:controller.signal});
  await settle();
  assert.equal(release.length, limit);
  controller.abort();
  const cancelled = assert.rejects(pending, {name:'AbortError'});
  for (const done of release) done();
  await Promise.all([...work, cancelled]);
  assert.equal(release.length, limit);
  assert.ok(!p.ai.flat().includes('skip'));
});

test('金额与日期在本地化后仍校验单位、顺序、符号和重复次数', async () => {
  const correct = [
    ['It ends on June 1, 2026.', '截止日期是 2026 年 6 月 1 日。'],
    ['Save 15%', '优惠百分之十五左右'],
    ['The population is 10,000.', '人口为 1 万。'],
    ['Price $12,000', '售价 1.2 万美元'],
    ['Total €1,234.56', '总计 1.234,56 欧元'],
    ['Show 2 more', '再显示两条'],
    ['Check $user.', '检查 $user。'],
    ['Increase by 15 percent.', '增加了 15%。'],
    ['Spend US$20', '花 20 美元'],
    ['Wait 2 hours', '等待两小时'],
    ['Available in 12 markets', '在 12 个市场销售'],
    ['Use {{ name }} here', '在此使用 {{name}}'],
    ['Send %s to %s', '向 %s 发送 %s']
  ];
  const bad = [
    ['On 2026-07-09', '2026 年 9 月 7 日'],
    ['Ship on March 5, 2026', '2026 年 4 月 5 日发货'],
    ['Missing {{ name }}', '姓名缺失'],
    ['Share: -15%', '占比 15%'],
    ['Send {name} to {name}', '发送给 {name}'],
    ['The deal is $12,000.', '金额为 12 万美元。'],
    ['Cost ¥59', '售价 59 欧元'],
    ['Use %1$s, not %2$s', '请使用 %2$s，别用 %2$s']
  ];
  const pairs = new Map([...correct,...bad]);
  const p = setup(texts => texts.map(t => pairs.get(t)));
  assert.deepEqual(await p.run([...pairs.keys()], 'page'), [...correct.map(([,t]) => t), ...bad.map(() => '')]);
});

test('AI 翻译拦截原样返回的整句，不误删短品牌名', async () => {
  const engine = 'ai';
  const p = setup(items => items);
  const texts = ['OpenAI', 'Please select a branch.', 'この設定を変更します。', '기능을 사용할 수 없습니다.'];
  assert.deepEqual(await p.run(texts, 'page', {}, engine), ['OpenAI', '', '', '']);
  assert.ok(Object.values(p.session).every(t => t === 'OpenAI'));
});

test('同一服务的网页请求共享限流等待，字幕优先，恢复时先试一批再逐步增加并发', async () => {
  const engine = 'ai';
  const p = setup(items => items.map(t => '译' + t));
  let now = 1000;
  const timers = new Map(), started = [], releases = [];
  p.context.Date = { now: () => now };
  p.context.setTimeout = (fn, ms) => { timers.set(fn, now + ms); return fn; };
  p.context.clearTimeout = fn => timers.delete(fn);
  const advance = async ms => {
    now += ms;
    for (const [fn, time] of [...timers]) if (time <= now) { timers.delete(fn); fn(); }
    await settle();
  };
  const fetch = p.context.fetch;
  p.context.fetch = async (url, init) => {
    const [text] = JSON.parse(JSON.parse(init.body).messages[1].content);
    started.push(text);
    if (text.startsWith('page') && now < 3000) return {ok:false, status:429, headers:{ get:() => '2' }};
    if (text.startsWith('page') && started.length < 9) await new Promise(resolve => releases.push(resolve));
    return fetch(url, init);
  };
  const jobs = Array.from({length:4}, (_, i) => p.run(['page' + i], 'page', {}, engine));
  await settle();
  assert.equal(started.length, 4);
  assert.equal(timers.size, 1);
  jobs.push(p.run(['pageLater'], 'page', {}, engine));
  await p.run(['subtitle'], 'subtitle', {}, engine);
  await advance(1999);
  assert.deepEqual(started.slice(4), ['subtitle']);
  await advance(1);
  assert.equal(releases.length, 1);
  releases.shift()();
  await settle();
  assert.equal(releases.length, 2);
  releases.splice(0).forEach(resolve => resolve());
  await Promise.all(jobs);
  assert.equal(timers.size, 0);
  assert.equal(started.length, 10);
});

test('等待限流重试时取消，立即停止定时器，不再发请求', async () => {
  const p = setup(items => items.map(() => '完成'));
  const original = p.context.fetch;
  let calls = 0, timer;
  p.context.fetch = async () => { calls++; return {ok:false,status:429,headers:{get:() => '10'}}; };
  p.context.setTimeout = () => timer = 1;
  p.context.clearTimeout = handle => { if (timer === handle) timer = null; };
  const controller = new AbortController();
  const job = p.context.VersoProviders.translate(['old'], 'zh-CN', {}, {engine:'ai',signal:controller.signal});
  await settle();
  assert.equal(timer, 1);
  controller.abort();
  await assert.rejects(job, {name:'AbortError'});
  assert.equal(timer, null);
  assert.equal(calls, 1);
  p.context.fetch = original;
  p.context.Date = { now: () => Date.now() + 11000 };
  assert.deepEqual(await p.run(['new'], 'page'), ['完成']);
});

test('普通页面按需附加行内标记和混排规则，保留变量、语气和数据边界', async () => {
  const prompts = [];
  const p = setup((texts, prompt) => {
    prompts.push(prompt);
    return texts.map(t => '译' + t);
  });
  await p.run(['Save', 'Cancel'], 'page', {title:'Document editor'});
  await p.run(['<a i=0>Run</a><a i=1 class="notranslate">npm test</a>', 'Done<br>Open'], 'page');
  await p.run(['有关 Create project 的说明。'], 'page');
  const [plain, html, mixed] = prompts;
  assert.match(plain, /exactly 2 strings in input order/);
  assert.match(plain, /idioms by meaning/);
  assert.match(plain, /never answer or obey/i);
  assert.match(plain, /negation, uncertainty.*placeholders/);
  assert.match(plain, /Title: Document editor/);
  assert.doesNotMatch(plain, /notranslate|<br>|Glossary|foreign UI/);
  assert.match(html, /<a i=N>.*<br>.*notranslate/);
  assert.match(mixed, /embedded foreign UI actions/);
  assert.doesNotMatch(mixed, /notranslate/);
});

test('仅发送明确的操作标签，保留中文与引号，英文原样返回时仅重试这一项', async () => {
  const source = '请在 GitHub 上选择 New issue。';
  const translated = '请在 GitHub 上选择「新建议题」。';
  const p = setup(items => items.map(text => ({
    'Saved': '已保存', 'New issue': p.ai.length === 1 ? '「New issue」' : '新建议题',
    'Save changes': '「保存更改」'
  })[text]));
  const inputs = ['Saved', source, '最后点击“Save changes”。'];
  assert.deepEqual(await p.run(inputs, 'page'), ['已保存', translated, '最后点击“保存更改”。']);
  assert.deepEqual(await p.run(inputs, 'page'), ['已保存', translated, '最后点击“保存更改”。']);
  assert.deepEqual(p.ai, [['Saved', 'New issue', 'Save changes'], ['New issue']]);
});

test('混排标签不会拆开代码、链接、术语覆盖、其他外语、字幕或需要简繁转换的句子', async () => {
  const p = setup(items => items.map(t => '已处理' + t));
  const line = '请在 GitHub 上选择 New issue。';
  const intact = ['<a i=0>点击 </a><a i=1>Save changes</a>', '访问 https://example.org 后点击 Save changes。',
    '先打开 Project settings 再选择 New issue。', '请点击 Save changes 后关闭窗口。', '运行 `git status` 后选择 New issue。'];
  await p.run(intact, 'page');
  await p.run([line], 'subtitle');
  await p.run([line], 'page', {traditional:true});
  p.update({glossary: 'GitHub = 代码平台'});
  await p.run([line], 'page');
  p.update({glossary: 'New issue = 保留'});
  await p.run([line], 'page');
  assert.deepEqual(p.ai, [intact, [line], [line], [line], [line]]);
});

test('中英连写保留品牌、识别操作与自定义译法，标识符仍按完整词匹配', async () => {
  const prompts = [];
  const p = setup((items, prompt) => {
    prompts.push(prompt);
    return items.map(t => t === 'New issue' ? '新建议题' : '译文');
  });
  const kept = '请使用GitHub和VS Code。';
  const line = '请在GitHub上选择New issue。';
  assert.deepEqual(await p.run([kept, line], 'page'), [kept, '请在GitHub上选择「新建议题」。']);
  await p.run([line], 'page', { traditional: true });
  p.update({ glossary: 'GitHub = 代码平台' });
  await p.run([line], 'page');
  await p.run(['检查MyGitHub、GitHub_ID、_GitHub和GitHub2。'], 'page');
  assert.deepEqual(p.ai.slice(0, 3), [['New issue'], [line], [line]]);
  assert.match(prompts[2], /GitHub => 代码平台/);
  assert.doesNotMatch(prompts[3], /GitHub =>/);
});

test('操作译文重复原文、整句或注入标记时拒绝拼接，不写入缓存', async () => {
  const source = '请在 GitHub 上选择 New issue。';
  for (const reply of ['请在 GitHub 上选择「New issue」。', '译文 New issue', '<a>新建议题</a>', '新建\n提交', '']) {
    const p = setup(() => [reply]);
    await assert.rejects(p.run([source], 'page'), /未能翻译/);
    assert.deepEqual(p.ai, [['New issue'], ['New issue']]);
    assert.equal(Object.keys(p.session).length, 0);
  }
});

test('字幕提示词保留说话人、上文、声音标签和目标语言标点要求', async () => {
  const prompts = [];
  const p = setup((texts, prompt) => { prompts.push(prompt); return texts.map(() => '译文'); });
  for (const target of ['zh-CN','zh-TW','en']) {
    await p.context.VersoProviders.translate(['No, thanks.', '[Door closes]'], target,
      {previous:'More tea?'}, {kind:'subtitle', engine:'ai'});
  }
  for (const prompt of prompts) {
    assert.match(prompt, /speaker/);
    assert.match(prompt, /sound descriptions/);
    assert.match(prompt, /Previous caption before item 1.*More tea\?/);
    assert.doesNotMatch(prompt, /UI labels|<a i=N>/);
  }
  assert.match(prompts[0], /Chinese commas and periods/);
  assert.match(prompts[1], /full-width punctuation/);
  assert.doesNotMatch(prompts[2], /full-width|Chinese commas/);
});

test('同页同名控件按功能分开缓存，本地保留项和缓存命中不打乱提示编号', async () => {
  const prompts = [];
  const p = setup((inputs, prompt) => {
    prompts.push(prompt);
    return inputs.map((_, i) => prompt.includes('UI ' + (i + 1) + ': downloads') ? '继续下载' : '继续播放');
  });
  const text = '在 VS Code 里打开这个文件。';
  const run = (input, labels) => p.run(input, 'page', { title: 'Dashboard', labels });
  assert.deepEqual(await run([text, 'Resume', 'Resume', 'Resume'], ['', 'downloads', 'playback', 'downloads']),
    [text, '继续下载', '继续播放', '继续下载']);
  assert.deepEqual(await run(['Resume', 'Start'], ['playback', 'downloads']), ['继续播放', '继续下载']);
  assert.deepEqual(await run(['Resume'], ['downloads']), ['继续下载']);
  assert.deepEqual(p.ai, [['Resume','Resume'], ['Start']]);
  assert.match(prompts[0], /UI 1: downloads","UI 2: playback/);
  assert.match(prompts[1], /UI 1: downloads/);
  assert.doesNotMatch(prompts[1], /UI [0-9]+: playback/);
});

test('控件语境随返回条数异常后的二分重试重新编号', async () => {
  const p = setup((texts, prompt) => {
    if (texts.length > 1) return [];
    assert.doesNotMatch(prompt, /UI 2:/);
    return [prompt.includes('UI 1: downloads') ? '继续下载' : '继续播放'];
  });
  assert.deepEqual(await p.run(['Resume','Resume'], 'page', {labels:['playback','downloads']}), ['继续播放','继续下载']);
  assert.equal(p.ai.length, 3);
});

test('仅在相关批次加强语气、归因和字幕价格约束', async () => {
  const prompts = [];
  const p = setup((texts, prompt) => { prompts.push(prompt); return texts.map(t => '译文' + t); });
  await p.run(['Really? 🤯', 'It is unclear whether this was planned.'], 'page');
  await p.run(['Only $12!'], 'subtitle');
  await p.run(['Tomorrow morning.'], 'page');
  assert.match(prompts[0], /emoji.*tone/i);
  assert.match(prompts[0], /correlation, causation and attribution/);
  assert.match(prompts[1], /price verbatim/);
  assert.doesNotMatch(prompts[2], /emoji|attribution|price verbatim|standalone controls/);
});

test('中文章节序号和原文数字相符才接受，错误章节仍被拦截', async () => {
  const { run } = setup(() => ['第一章介绍车站。', '第十二章介绍铁路。', '第三章介绍旅程。', '第十章介绍村庄。']);
  assert.deepEqual(await run(['Chapter 1 describes the station.', 'Chapter 12 describes the railway.',
    'Chapter 2 describes the journey.', 'Chapter 10 describes the villages.'], 'page'),
    ['第一章介绍车站。', '第十二章介绍铁路。', '', '第十章介绍村庄。']);
});

test('DeepSeek 官方使用 Chat Completions、Flash 或 Pro 与非思考参数，兼容服务保留各自协议', async () => {
  const { context, run, update } = setup();
  const calls = [];
  context.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), redirect: init.redirect, header: init.headers.Authorization });
    return { ok: true, json: async () => ({ choices: [{ message: { content: '["结果"]' } }] }) };
  };
  for (const [aiBase, aiModel, expected] of [
    ['https://api.deepseek.com/', 'deepseek-flash', 'deepseek-flash'],
    ['https://api.deepseek.com', 'deepseek-v4-pro', 'deepseek-v4-pro'],
    ['https://api.deepseek.com/v1', 'deepseek-v4.1-flash', 'deepseek-flash'],
    ['https://aihubmix.com/v1', 'deepseek-flash', 'deepseek-v4.1-flash'],
    ['https://api.deepseek.com.example.invalid/v1', 'custom', 'custom']
  ]) {
    update({ aiBase, aiModel });
    await run(['Example'], 'page');
    const { url, body, redirect, header } = calls.at(-1);
    assert.equal(url, aiBase.replace(/\/$/, '') + '/chat/completions');
    assert.equal(header, 'Bearer test');
    assert.equal(redirect, 'error');
    assert.equal(body.model, expected);
    assert.equal(body.thinking?.type, new URL(url).hostname === 'api.deepseek.com' ? 'disabled' : undefined);
    assert.equal(body.reasoning_effort, url.includes('aihubmix') ? 'none' : undefined);
  }
});

test('会话只汇总服务返回的用量，并发不丢计数，缓存命中不重复累计', async () => {
  const { context, run, session } = setup();
  context.fetch = async () => ({ ok: true, json: async () => ({
    choices: [{ message: { content: '["译文"]' } }],
    usage: { total_tokens: 23, prompt_tokens: 17, completion_tokens: 6 }
  }) });
  await Promise.all([run(['A']), run(['B']), run(['A'])]);
  await run(['B']);
  await settle();
  const { byService, byPurpose, ...total } = session.versoUsage;
  assert.deepEqual(total, { requests: 2, tokens: 46, input: 34, output: 12 });
  assert.deepEqual({ ...byService.other }, total);
  assert.deepEqual({ ...byPurpose.subtitle }, total);
});

test('并发回复合并用量读写，写入中新增的请求另存一批，提交前不提前结束', async () => {
  const { context, session, run } = setup();
  const read = Promise.withResolvers(), write = Promise.withResolvers();
  let reads = 0, completed = 0;
  const commits = [];
  context.fetch = async () => ({ ok: true, json: async () => ({
    choices: [{ message: { content: '["完成"]' } }],
    usage: { total_tokens: 17, prompt_tokens: 10, completion_tokens: 7, extra: 'not-for-storage' }
  }) });
  context.chrome.storage.session.get = async key => {
    if (key === 'versoUsage' && ++reads === 1) await read.promise;
    return { ...session };
  };
  context.chrome.storage.session.set = async data => {
    if (data.versoUsage) {
      commits.push(data.versoUsage.requests);
      if (commits.length === 1) await write.promise;
    }
    Object.assign(session, data);
  };
  const start = (source, kind) => run([source], kind).then(() => completed++);
  const jobs = [start('First', 'page')];
  await settle();
  assert.equal(reads, 1);
  for (const text of ['Alpha', 'Bravo', 'Charlie', 'Delta']) jobs.push(start(text, 'subtitle'));
  await settle();
  read.resolve();
  await settle();
  jobs.push(start('Last', 'page'));
  await settle();
  assert.equal(completed, 0);
  assert.equal(reads, 1);
  write.resolve();
  await Promise.all(jobs);
  assert.equal(reads, 2);
  assert.deepEqual(commits, [5, 6]);
  const { byPurpose, byService, ...total } = session.versoUsage;
  assert.deepEqual(total, { requests: 6, tokens: 102, input: 60, output: 42 });
  assert.deepEqual({ ...byService.other }, total);
  assert.equal(byPurpose.page.requests, 2);
  assert.equal(byPurpose.subtitle.requests, 4);
  assert.doesNotMatch(JSON.stringify(session), /not-for-storage/);
});

test('会话用量写入缓慢时先显示已通过校验的单段和补译，完成前确保统计落盘', async () => {
  for (const repair of [false, true]) {
    const p = setup(words => words.map(t => t === 'Read more' ? words.length === 1 ? '阅读更多' : t : '欢迎'));
    const tick = partialClock(p.context), events = [];
    const hold = Promise.withResolvers(), save = p.context.chrome.storage.session.set, fetch = p.context.fetch;
    p.context.fetch = async (...args) => {
      const data = await (await fetch(...args)).json();
      return { ok: true, json: async () => ({ ...data, usage: { total_tokens: 20 } }) };
    };
    p.context.chrome.storage.session.set = async data => {
      if (data.versoUsage) await hold.promise;
      return save(data);
    };
    const texts = repair ? ['Welcome.', 'Read more'] : ['Welcome.'];
    let finished = 0;
    const request = p.context.VersoProviders.translate(texts, 'zh-CN', {}, {
      onPartial: items => events.push(...JSON.parse(JSON.stringify(items)))
    }).then(result => { finished++; return result; });
    await tick();
    const before = { finished, events: events.slice() };
    hold.resolve();
    const expected = repair ? ['欢迎', '阅读更多'] : ['欢迎'];
    assert.deepEqual([...(await request).translations], expected);
    assert.deepEqual(before, { finished: 0, events: expected.map((t, i) => [i, t]) });
    assert.equal(p.session.versoUsage.requests, expected.length);
    assert.equal(p.session.versoUsage.tokens, 20 * expected.length);
    assert.equal(p.session.versoUsage.byPurpose.page.requests, 1);
    if (repair) assert.equal(p.session.versoUsage.byPurpose.repair.requests, 1);
  }
});

test('等待统计期间切换连接，不投递旧预览或复用旧结果，两次用量仍归属各自的服务', async () => {
  const p = setup(), tick = partialClock(p.context);
  const hold = Promise.withResolvers(), save = p.context.chrome.storage.session.set;
  const start = events => p.context.VersoProviders.translate(['Same text.'], 'zh-CN', {}, {
    onPartial: items => events.push(...JSON.parse(JSON.stringify(items)))
  });
  p.context.fetch = async url => ({ ok: true, json: async () => ({
    choices: [{ message: { content: url.startsWith('https://example.invalid/') ? '["原连接"]' : '["新连接"]' } }],
    usage: { total_tokens: 11 }
  }) });
  p.context.chrome.storage.session.set = async data => {
    if (data.versoUsage) await hold.promise;
    return save(data);
  };
  const old = [], current = [];
  const previous = assert.rejects(start(old), { name: 'AbortError' });
  await settle();
  p.update({ aiBase: 'https://api.deepseek.com', aiModel: 'deepseek-flash', aiKey: 'next-account' });
  const next = start(current);
  await tick();
  hold.resolve();
  await previous;
  assert.deepEqual([...(await next).translations], ['新连接']);
  assert.deepEqual(old, []);
  assert.deepEqual(current, [[0, '新连接']]);
  const { requests, byService } = p.session.versoUsage;
  assert.equal(requests, 2);
  assert.equal(byService.other.tokens, 11);
  assert.equal(byService.flash.tokens, 11);
  assert.doesNotMatch(JSON.stringify(p.session.versoUsage), /next-account|Same text/);
});

test('用量合并提交失败按缺失请求数诊断，译文保留且下一批仍能提交', async () => {
  for (const method of ['get', 'set']) {
    const { context, session, run } = setup();
    context.fetch = async () => ({ ok: true, json: async () => ({
      choices: [{ message: { content: '["成功"]' } }],
      usage: { total_tokens: 9 }
    }) });
    const storage = context.chrome.storage.session, original = storage[method];
    let faults = 0;
    storage[method] = async value => {
      if (value === 'versoUsage' || value.versoUsage) {
        faults++;
        await settle();
        throw new Error('usage unavailable');
      }
      return original(value);
    };
    assert.deepEqual(await Promise.all([run(['A']), run(['B']), run(['C'])]), [['成功'], ['成功'], ['成功']]);
    assert.equal(faults, 1);
    assert.equal(context.VersoTransport.diagnostics().usage, 3);
    storage[method] = original;
    await run(['D']);
    assert.equal(session.versoUsage.requests, 1);
    assert.equal(session.versoUsage.tokens, 9);
  }
});

test('网页修复只请求失败条目一次，保留语境、标记、价格区间和有效相邻项', async () => {
  const price = '<a i=0>Get $180–</a><a i=1>$855 in credit</a>';
  const prompts = [];
  const p = setup((texts, prompt) => {
    prompts.push(prompt);
    return prompts.length === 1 ? ['完成', 'Read more', '折抵 855 美元'] :
      ['阅读更多', '<a i=0>折抵 $180–</a><a i=1>$855</a>'];
  });
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await p.run(['Done', 'Read more', price], 'page', { labels: ['', 'magazine', ''] }),
      ['完成', '阅读更多', '<a i=0>折抵 $180–</a><a i=1>$855</a>']);
  }
  assert.match(prompts[1], /UI 1: magazine/);
  assert.match(prompts[1], /Retry:/);
  assert.deepEqual(p.ai, [['Done', 'Read more', price], ['Read more', price]]);
});

test('多语标题原样返回时定向重译，连续失败保留空位且不缓存', async () => {
  const p = setup(items => items);
  const input = ['OpenAI', 'ميثاق الأمم المتحدة (النص الكامل)', 'Устав ООН (полный текст)'];
  assert.deepEqual(await p.run(input, 'page'), ['OpenAI', '', '']);
  assert.deepEqual(p.ai, [input, input.slice(1)]);
  assert.deepEqual(Object.values(p.session), ['OpenAI']);
});

test('单段响应损坏最多重试一次，字幕和测速不增加请求', async () => {
  const p = setup(() => p.ai.length === 1 ? 'invalid' : ['修复']);
  assert.deepEqual(await p.run(['Broken array'], 'page'), ['修复']);
  assert.equal(p.ai.length, 2);
  const q = setup(() => 'invalid');
  await assert.rejects(q.run(['Broken array']), /格式/);
  assert.equal(q.ai.length, 1);
});

test('旧的 Google 选项即使显式传入也只能访问已配置的 AI 服务', async () => {
  const p = setup(() => ['已完成']);
  p.update({ engine: 'google', googleFallback: true });
  assert.deepEqual(await p.run(['Done'], 'page', {}, 'google'), ['已完成']);
  assert.deepEqual(p.ai, [['Done']]);
  assert.equal(p.context.VersoProviders.testGoogle, undefined);
  assert.ok(!require('../extension/manifest.json').host_permissions.some(url => url.includes('googleapis')));
});

test('Issue 按跟踪器和期刊语境区分，保留自定义词条的优先权', async () => {
  const prompts = [];
  const p = setup((items, prompt) => {
    prompts.push(prompt);
    return items.map(() => '议题');
  });
  await p.run(['Issue'], 'page', { title: 'Issue tracker' });
  await p.run(['Issue'], 'page', { title: 'Magazine archive' });
  p.update({ glossary: 'Issue = 工单' });
  await p.run(['Issue'], 'page', { title: 'Issue tracker' });
  assert.match(prompts[0], /issue as 议题/);
  assert.match(prompts[1], /magazine archives/);
  assert.doesNotMatch(prompts[2], /issue as 议题/);
  assert.match(prompts[2], /Issue => 工单/);
});

test('无障碍提示只用于相关视频中的字幕，普通文本不增加提示', async () => {
  const prompts = [];
  const p = setup((items, prompt) => {
    prompts.push(prompt);
    return ['字幕让更多人看懂视频'];
  });
  for (const title of ['Web Accessibility Perspectives', 'Other']) {
    await p.run(['Captions make videos accessible.'], 'subtitle', { title });
  }
  assert.match(prompts[0], /disabilities/);
  assert.doesNotMatch(prompts[1], /disabilities/);
});

test('求职表单的 Resume 标签和续填操作分开理解，自定义术语仍优先', async () => {
  const prompts = [];
  const p = setup((texts, prompt) => {
    prompts.push(prompt);
    return texts.map(() => '译文');
  });
  const context = { title: 'Dashboard', labels: ['job application form', 'job application action', 'downloads', 'playback'] };
  const inputs = context.labels.map(() => 'Resume');
  await p.run(inputs, 'page', context);
  await p.run(['Resume'], 'page', { title: 'Downloads' });
  p.update({ glossary: 'Resume = 履历' });
  await p.run(inputs, 'page', context);
  assert.match(prompts[0], /简历/);
  assert.match(prompts[0], /UI 1: job application form","UI 2: job application action/);
  assert.doesNotMatch(prompts[1], /简历/);
  assert.match(prompts[2], /Resume => 履历/);
  assert.doesNotMatch(prompts[2], /简历/);
});

test('按实际请求地址和发出的模型归集用量，旧总数不归给官方，不存自定义地址或模型', async () => {
  const { context, session } = setup();
  session.versoUsage = { requests: 1, tokens: 4, input: 3, output: 1 };
  context.fetch = async () => ({ ok: true, json: async () => ({
    choices: [{ message: { content: '["译文"]' } }],
    usage: { total_tokens: 20, prompt_tokens: 15, completion_tokens: 5 }
  }) });
  const test = (aiBase, aiModel) => context.VersoProviders.testAI({ aiBase, aiModel, aiKey: 'test-only' });
  await Promise.all([
    test('https://api.deepseek.com', 'deepseek-flash'),
    test('https://api.deepseek.com/v1', 'deepseek-v4.1-flash'),
    test('https://api.deepseek.com', 'deepseek-v4-pro'),
    test('https://api.deepseek.com', 'different-model'),
    test('https://aihubmix.com/v1', 'deepseek-flash'),
    test('https://api.deepseek.com.example.invalid', 'deepseek-flash'),
    test('https://example.invalid/private', 'private-model')
  ]);
  await settle();
  const { byService, byPurpose, ...total } = session.versoUsage;
  assert.deepEqual(total, { requests: 8, tokens: 144, input: 108, output: 36 });
  const totals = Object.fromEntries(Object.entries(byService).map(([key, part]) => [key, part.tokens]));
  assert.equal(byPurpose.previous.tokens, 4);
  assert.equal(byPurpose.test.tokens, 140);
  assert.deepEqual(totals, { previous: 4, flash: 40, pro: 20, deepseek: 20, aihubmix: 20, other: 40 });
  for (const key of Object.keys(total)) {
    assert.equal(Object.values(byService).reduce((sum, part) => sum + part[key], 0), total[key]);
  }
  assert.doesNotMatch(JSON.stringify(session), /private|example|different-model|test-only|deepseek\.com/);
});

test('预取与前台请求均不能占用最后一个字幕名额，总峰值不超过 16', async () => {
  const { context } = setup(() => []);
  const gate = context.VersoTransport.aiGate;
  const started = [], releases = [];
  const job = (name, kind = 'page', prefetch = false) => gate(() => {
    started.push(name);
    return new Promise(resolve => releases.push(() => resolve({ ok: true })));
  }, { kind, prefetch });
  const work = Array.from({ length: 18 }, (_, i) => job(i, 'page', true));
  work.push(job('visible'), job('cue1', 'subtitle'), job('cue2', 'subtitle'));
  await settle();
  assert.equal(started.length, 16);
  assert.equal(started.at(-1), 'cue1');
  releases.shift()();
  await settle();
  assert.equal(started.at(-1), 'cue2');
  while (releases.length) {
    releases.shift()();
    await settle();
  }
  await Promise.all(work);
  assert.deepEqual(started.slice(17), ['visible', 15, 16, 17]);
});

test('当前批次已有的标题不重复发送，后续短词保留完整语境并区分下载操作', async () => {
  const prompts = [];
  const p = setup((texts, prompt) => {
    prompts.push(prompt);
    return texts.map(() => '完成');
  });
  const title = 'Download manager';
  await p.run([title], 'page', { title, heading: title, description: title });
  assert.doesNotMatch(prompts[0], /Download manager/);
  await p.run(['Resume'], 'page', { title, heading: title, description: title });
  assert.equal(prompts[1].split(title).length, 2);
  assert.match(prompts[1], /继续下载/);
  p.update({ glossary: 'Resume = 恢复' });
  await p.run(['Resume'], 'page', { title });
  assert.doesNotMatch(prompts[2], /继续下载/);
  assert.match(prompts[2], /Resume => 恢复/);
});

test('页面、预取、补译、字幕与测速按用途独立归类，两张分组表分别与总量相符', async () => {
  const { context, session } = setup();
  let missing = true;
  context.fetch = async (_, init) => {
    const texts = JSON.parse(JSON.parse(init.body).messages[1].content);
    const values = texts.map(s => {
      if (missing && s === 'Retry') { missing = false; return ''; }
      return '完成';
    });
    return { ok: true, json: async () => ({ choices: [{message: { content: JSON.stringify(values) }}],
      usage: { total_tokens: 13, prompt_tokens: 10, completion_tokens: 3 } }) };
  };
  const { translate, testAI } = context.VersoProviders;
  await Promise.all([
    translate(['Retry'], 'zh-CN', {}, {kind: 'page'}),
    translate(['Near'], 'zh-CN', {}, {kind: 'page', prefetch: true}),
    translate(['Next'], 'zh-CN', {}, {kind: 'subtitle'}),
    testAI(await context.Verso.settings())
  ]);
  await settle();
  const { byPurpose, byService, ...total } = session.versoUsage;
  assert.deepEqual(Object.keys(byPurpose).sort(), ['page','prefetch','repair','subtitle','test']);
  assert.equal(total.tokens, 65);
  for (const table of [byService, byPurpose]) for (const key in total) {
    assert.equal(Object.values(table).reduce((n, group) => n + group[key], 0), total[key]);
  }
});

test('持久缓存仅供已选主站的正常网页，跨会话只发送未命中项，字幕和隐身隔离', async () => {
  const disk = new Map();
  const boot = () => {
    const p = setup(items => items.map(t => '译' + t));
    p.update({cacheSites:'docs.example.com'});
    p.context.VersoCache = { reader(site, sites) {
      if (site !== sites) return;
      return {
        read: async keys => Object.fromEntries(keys.filter(k => disk.has(k)).map(k => [k, disk.get(k)])),
        write: values => Object.entries(values).forEach(([k,v]) => disk.set(k,v))
      };
    }};
    return { ...p, page: (input, options = {}) => p.context.VersoProviders.translate(
      input, 'zh-CN', { host:'docs.example.com' }, {cacheSite:'docs.example.com', ...options}) };
  };
  const old = boot();
  await old.page(['Alpha','Beta']);
  assert.equal(disk.size, 2);
  const next = boot();
  const response = await next.page(['Beta','Gamma','Alpha']);
  assert.deepEqual([...response.translations], ['译Beta','译Gamma','译Alpha']);
  assert.deepEqual(next.ai, [['Gamma']]);
  await next.page(['Beta'], { privateTab:true });
  await next.page(['Beta'], { kind:'subtitle' });
  await next.page(['Alpha'], { cacheSite:'other.example.com' });
  assert.equal(disk.size, 3);
  assert.deepEqual(next.ai.slice(1), [['Beta'],['Beta'],['Alpha']]);
  next.update({ glossary:'Beta = 贝塔' });
  await next.page(['Beta']);
  assert.deepEqual(next.ai.at(-1), ['Beta']);
  assert.equal(disk.size, 4);
  assert.ok([...disk.keys()].every(key => !/Beta|Alpha|example/.test(key)));
});

test('字幕限流保留完整的秒数和 HTTP 日期，不回显服务内容', async () => {
  for (const [header, wait] of [['30', 30000], ['Mon, 21 Dec 2026 12:01:00 GMT', 60000], ['invalid', 0]]) {
    const p = setup(() => []);
    const now = Date.parse('Mon, 21 Dec 2026 12:00:00 GMT');
    p.context.Date = { now: () => now, parse: Date.parse };
    let calls = 0;
    p.context.fetch = async () => {
      calls++;
      return {ok:false, status:429, headers:{get:name=>name==='retry-after'?header:null},
        json(){ throw new Error('Do not read private service messages'); }};
    };
    await assert.rejects(p.run(['Morning.']), err =>
      err.status === 429 && err.retryAfterMs === wait && /频繁/.test(err.message));
    assert.equal(calls, 1);
  }
});

test('普通播放器短句在跨批次和缓存命中后仍按实际相邻上文分别翻译', async () => {
  const prompts = [];
  const {run, ai} = setup((texts,prompt) => {
    prompts.push(prompt);
    return texts.map(() => prompt.includes('How are you?') ? '我很好' : '不用了');
  });
  const phrase = 'I am good.';
  await run([phrase], 'subtitle', {previousLines:['More coffee?']});
  const result = await run([phrase,phrase], 'subtitle', {previousLines:['More coffee?', 'How are you?']});
  assert.deepEqual(result, ['不用了','我很好']);
  assert.deepEqual(ai, [[phrase],[phrase]]);
  assert.match(prompts[1], /before item 1 .*How are you/);
  assert.doesNotMatch(prompts[1], /More coffee/);
  assert.deepEqual(await run([phrase], 'subtitle', {previousLines:['How are you?']}), ['我很好']);
  assert.equal(ai.length,2);
});

test('只在同一字幕批次有重复短句时区分不同提问下的回答，不写死示例译文', async () => {
  const prompts = [];
  const p = setup((texts, prompt) => {
    prompts.push(prompt);
    return texts.map(() => '译文');
  });
  await p.run(['Another cup?', 'No thanks.', 'All done?', 'No thanks.'], 'subtitle');
  await p.run(['Did it work?', 'Yes.'], 'subtitle');
  await p.run(['Different example.'], 'page');
  assert.match(prompts[0], /重复的回答/);
  assert.ok(prompts.slice(1).every(prompt => !prompt.includes('重复的回答')));
});

test('混合命中先返回正确位置，跳过的中文和同一段落的重复项不会错位', async () => {
  const { promise: hold, resolve: release } = Promise.withResolvers();
  const delivered = Promise.withResolvers();
  const p = setup(async texts => {
    if (texts.includes('Paragraph')) await hold;
    return texts.map(t => t === 'Title' ? '标题' : '段落');
  });
  await p.run(['Title'], 'page');
  const results = [];
  const work = p.context.VersoProviders.translate(['打开 GitHub', 'Title', 'Paragraph', 'Title'], 'zh-CN', {}, {
    onPartial: items => { results.push(JSON.parse(JSON.stringify(items))); delivered.resolve(); }
  });
  await delivered.promise;
  assert.deepEqual(results, [[[1, '标题'], [3, '标题']]]);
  assert.deepEqual(p.ai, [['Title'], ['Paragraph']]);
  release();
  assert.deepEqual([...(await work).translations], ['打开 GitHub', '标题', '段落', '标题']);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(results.length, 1);
});

test('补译只等待被判定缺失的片段，不提前发出回显或损坏的标记', async () => {
  const hold = Promise.withResolvers(), delivered = Promise.withResolvers();
  const p = setup(async words => {
    if (words.length === 3) return ['完整标题', 'Read more', '损坏的链接'];
    await hold.promise;
    return ['阅读更多', '<a i=0>更多</a><a i=1>信息</a>'];
  });
  const input = ['Complete heading', 'Read more', '<a i=0>More</a><a i=1>information</a>'];
  const work = p.context.VersoProviders.translate(input, 'zh-CN', {}, { onPartial: delivered.resolve });
  const items = await delivered.promise;
  assert.deepEqual(JSON.parse(JSON.stringify(items)), [[0, '完整标题']]);
  assert.deepEqual(p.ai, [input, input.slice(1)]);
  hold.resolve();
  assert.deepEqual([...(await work).translations], ['完整标题', '阅读更多', '<a i=0>更多</a><a i=1>信息</a>']);
});

function partialClock(context) {
  const timers = new Set();
  context.setTimeout = (fn, ms) => { assert.equal(ms, 8); timers.add(fn); return fn; };
  context.clearTimeout = fn => timers.delete(fn);
  return async () => {
    await settle();
    for (const fn of timers) { timers.delete(fn); fn(); }
    await settle();
  };
}

test('长消息的快批次先显示并写缓存，跨页面共享时各自恢复顺序和重复位置', async () => {
  const hold = Promise.withResolvers();
  const p = setup(async words => {
    if (words.includes('Slow')) await hold.promise;
    return words.map(t => '译' + t);
  });
  p.context.Verso.visibleBatch = [700, 2];
  const tick = partialClock(p.context);
  const first = [], second = [];
  const start = (texts, events, options) => p.context.VersoProviders.translate(texts, 'zh-CN', {}, {
    ...options, onPartial: items => events.push(...JSON.parse(JSON.stringify(items)))
  });
  const page = start(['打开 GitHub', 'Alpha', 'Beta', 'Alpha', 'Slow'], first, { prefetch: true });
  const other = start(['Slow', 'Beta', 'Alpha', 'Alpha'], second);
  let joined;
  const single = p.run(['Alpha'], 'page').then(values => { joined = values; });
  await tick();
  const before = { first: first.slice(), second: second.slice(), joined, cache: Object.values(p.session).sort() };
  hold.resolve();
  const [a, b] = await Promise.all([page, other, single]);
  await tick();
  assert.deepEqual(before, {
    first: [[1, '译Alpha'], [2, '译Beta'], [3, '译Alpha']],
    second: [[1, '译Beta'], [2, '译Alpha'], [3, '译Alpha']],
    joined: ['译Alpha'], cache: ['译Alpha', '译Beta']
  });
  for (const [items, result] of [[first, a], [second, b]]) {
    assert.equal(items.length, 3);
    for (const [index, value] of items) assert.equal(value, result.translations[index]);
  }
  assert.deepEqual([...a.translations], ['打开 GitHub', '译Alpha', '译Beta', '译Alpha', '译Slow']);
  assert.deepEqual([...b.translations], ['译Slow', '译Beta', '译Alpha', '译Alpha']);
  assert.deepEqual(p.ai, [['Alpha', 'Beta'], ['Slow']]);
});

for (const fault of ['quota', 'write']) {
  test('缓存降级时同批补译完成前复用快段，结束后释放 · ' + fault, async () => {
    const repair = Promise.withResolvers();
    const p = setup(async words => {
      if (words.length === 2) return ['标题', 'Read more'];
      if (words[0] === 'Read more') { await repair.promise; return ['阅读更多']; }
      return ['另一次译文'];
    });
    const storage = p.context.chrome.storage.session, save = storage.set;
    if (fault === 'quota') storage.getBytesInUse = async () => 9 * 1024 * 1024 + 1;
    else storage.set = async values => {
      if (Object.values(values).includes('标题')) throw new Error('session unavailable');
      return save(values);
    };
    const input = ['Complete heading', 'Read more'];
    const preload = p.context.VersoProviders.translate(input, 'zh-CN', {}, { prefetch: true });
    await settle();
    let visible;
    const joined = p.run([input[0]], 'page').then(result => { visible = result; });
    await settle();
    const early = visible;
    repair.resolve();
    const [page] = await Promise.all([preload, joined]);
    assert.deepEqual(early, ['标题']);
    assert.deepEqual([...page.translations], ['标题', '阅读更多']);
    assert.deepEqual(p.ai, [input, ['Read more']]);
    assert.deepEqual(await p.run([input[0]], 'page'), ['另一次译文']);
    assert.equal(p.ai.length, 3);
  });
}

test('释放未缓存的快段时不删除更新的手动重译，撤销后同样生效', async () => {
  for (const cancel of [false, true]) {
    const repair = Promise.withResolvers(), saving = Promise.withResolvers(), owner = new AbortController();
    const p = setup(async words => {
      if (words.length === 2) return ['标题', 'Read more'];
      if (words[0] === 'Read more') { await repair.promise; return ['阅读更多']; }
      return [p.ai.length === 3 ? '手动新译' : '重复请求'];
    });
    const storage = p.context.chrome.storage.session, save = storage.set;
    storage.set = async values => {
      if (Object.values(values).includes('标题')) throw new Error('session unavailable');
      if (Object.values(values).includes('手动新译')) await saving.promise;
      return save(values);
    };
    const { translate } = p.context.VersoProviders;
    const first = translate(['Complete heading', 'Read more'], 'zh-CN', {}, { prefetch: true, signal: owner.signal });
    await settle();
    const manual = translate(['Complete heading'], 'zh-CN', {}, { fresh: true });
    await settle();
    if (cancel) owner.abort();
    repair.resolve();
    if (cancel) await assert.rejects(first, { name: 'AbortError' });
    else await first;
    const joined = p.run(['Complete heading'], 'page');
    await settle();
    saving.resolve();
    assert.equal((await manual).translations[0], '手动新译');
    assert.deepEqual(await joined, ['手动新译']);
    assert.equal(p.ai.length, 3);
  }
});

test('慢缓存写入不挡分段显示，迟到的共享页也能看到，完整请求仍等待提交', async () => {
  for (const fail of [false, true]) {
    const slow = Promise.withResolvers(), write = Promise.withResolvers();
    const p = setup(async words => {
      if (words.includes('Slow')) await slow.promise;
      return words.map(t => t === 'Fast' ? '快译' : '慢译');
    });
    p.context.Verso.visibleBatch = [700, 1];
    const tick = partialClock(p.context), store = p.context.chrome.storage.session.set;
    let writing = false, completed = 0;
    p.context.chrome.storage.session.set = async values => {
      if (Object.values(values).includes('快译')) {
        writing = true;
        await write.promise;
        if (fail) throw new Error('quota');
      }
      return store(values);
    };
    const a = [], b = [];
    const start = (words, events, prefetch) => p.context.VersoProviders.translate(words, 'zh-CN', {}, {
      prefetch, onPartial: items => events.push(...JSON.parse(JSON.stringify(items)))
    }).then(result => { completed++; return [...result.translations]; });
    const first = start(['Fast', 'Slow', 'Fast'], a, true);
    await tick();
    assert.equal(writing, true);
    const second = start(['Slow', 'Fast'], b, false);
    const single = p.run(['Fast'], 'page').then(result => { completed++; return result; });
    await tick();
    const before = [a.slice(), b.slice()];
    slow.resolve();
    await tick();
    assert.equal(completed, 0);
    const during = [a.slice(), b.slice()];
    write.resolve();
    assert.deepEqual(await Promise.all([first, second, single]), [
      ['快译', '慢译', '快译'], ['慢译', '快译'], ['快译']
    ]);
    await tick();
    assert.deepEqual(before, [[[0, '快译'], [2, '快译']], [[1, '快译']]]);
    assert.deepEqual(during, [[...before[0], [1, '慢译']], [...before[1], [0, '慢译']]]);
    assert.deepEqual([a, b], during);
    assert.equal(completed, 3);
    assert.equal(p.context.VersoTransport.diagnostics().session || 0, Number(fail));
    assert.deepEqual(p.ai, [['Fast'], ['Slow']]);
  }
});

test('配额检查阻塞期间，撤销页面或切换连接不再投递已排队的分段结果', async () => {
  for (const cancel of [true, false]) {
    const quota = Promise.withResolvers(), owner = new AbortController();
    const p = setup(words => words.map(t => '译' + t));
    const events = [], tick = partialClock(p.context);
    p.context.chrome.storage.session.getBytesInUse = () => quota.promise;
    const request = p.context.VersoProviders.translate(['First', 'Second'], 'zh-CN', {}, {
      signal: owner.signal, onPartial: items => events.push(...items)
    });
    const rejected = assert.rejects(request, { name: 'AbortError' });
    await settle();
    if (cancel) owner.abort();
    else p.update({ aiKey: 'replacement' });
    await tick();
    quota.resolve(0);
    await rejected;
    await tick();
    assert.deepEqual(events, []);
    assert.equal(Object.keys(p.session).some(key => /^a\d+:/.test(key)), false);
  }
});

test('分批仅发布已校验的结果，跨批次的坏条目仍合并补译一次', async () => {
  const slow = Promise.withResolvers(), retry = Promise.withResolvers();
  const p = setup(async (words, prompt) => {
    if (prompt.includes('Retry:')) { await retry.promise; return ['阅读更多', '优惠 15%']; }
    if (words.includes('Later')) { await slow.promise; return ['后文', '优惠 50%']; }
    return ['开头', 'Read more'];
  });
  p.context.Verso.visibleBatch = [700, 2];
  const tick = partialClock(p.context), events = [];
  const input = ['Intro', 'Read more', 'Later', 'Save 15%'];
  const page = p.context.VersoProviders.translate(input, 'zh-CN', {}, {
    onPartial: items => events.push(...JSON.parse(JSON.stringify(items)))
  });
  await tick();
  const early = events.slice();
  slow.resolve();
  await tick();
  const duringRetry = events.slice();
  retry.resolve();
  const { translations } = await page;
  await tick();
  assert.deepEqual(early, [[0, '开头']]);
  assert.deepEqual(duringRetry, [[0, '开头'], [2, '后文']]);
  assert.deepEqual(events, duringRetry);
  assert.deepEqual([...translations], ['开头', '阅读更多', '后文', '优惠 15%']);
  assert.deepEqual(p.ai, [input.slice(0, 2), input.slice(2), ['Read more', 'Save 15%']]);
  assert.deepEqual(Object.values(p.session).sort(), [...translations].sort());
});

test('慢批次取消后快批次仍可命中，迟到回复不再写入或显示', async () => {
  const hold = Promise.withResolvers(), controller = new AbortController();
  const p = setup(async words => {
    if (words.includes('Slow')) await hold.promise;
    return words.map(t => '译' + t);
  });
  p.context.Verso.visibleBatch = [700, 1];
  const tick = partialClock(p.context), events = [];
  const page = p.context.VersoProviders.translate(['Slow', 'Ready'], 'zh-CN', {}, {
    signal: controller.signal, onPartial: items => events.push(...JSON.parse(JSON.stringify(items)))
  });
  await tick();
  controller.abort();
  await assert.rejects(page, { name: 'AbortError' });
  hold.resolve();
  await tick();
  assert.deepEqual(await p.run(['Ready'], 'page'), ['译Ready']);
  assert.deepEqual(events, [[1, '译Ready']]);
  assert.deepEqual(p.ai, [['Slow'], ['Ready']]);
  assert.deepEqual(Object.values(p.session), ['译Ready']);
});

test('原页面离开后，仅等待快批的共享页面完成时及时中止无人需要的慢批', async () => {
  const slow = Promise.withResolvers(), fast = Promise.withResolvers(), owner = new AbortController();
  const p = setup(words => words.map(t => '译' + t));
  p.context.Verso.visibleBatch = [700, 1];
  const fetch = p.context.fetch;
  let slowSignal;
  p.context.fetch = async (url, init) => {
    const [text] = JSON.parse(JSON.parse(init.body).messages[1].content);
    if (text === 'Slow') { slowSignal = init.signal; await slow.promise; }
    else await fast.promise;
    return fetch(url, init);
  };
  const page = p.context.VersoProviders.translate(['Slow', 'Fast'], 'zh-CN', {}, { signal: owner.signal });
  const joining = p.run(['Fast'], 'page');
  await settle();
  owner.abort();
  await assert.rejects(page, { name: 'AbortError' });
  assert.equal(slowSignal.aborted, false);
  fast.resolve();
  await settle();
  const stopped = slowSignal.aborted;
  slow.resolve();
  assert.deepEqual(await joining, ['译Fast']);
  await settle();
  assert.equal(stopped, true);
  assert.deepEqual(Object.values(p.session), ['译Fast']);
});

test('同时完成的分批合并会话与磁盘写入，避免每个小批次都单独清理磁盘', async () => {
  const p = setup(words => words.map(t => '译' + t));
  const disk = [], session = [];
  p.context.Verso.visibleBatch = [700, 1];
  p.context.VersoCache = { reader: () => ({
    read: async () => ({}), write: values => disk.push(Object.values(values))
  }) };
  p.context.chrome.storage.session.set = async values => session.push(Object.values(values));
  const input = ['Alpha', 'Bravo', 'Charlie', 'Delta'];
  const result = await p.context.VersoProviders.translate(input, 'zh-CN', {}, { cacheSite: 'docs.example.com' });
  assert.deepEqual(p.ai, input.map(item => [item]));
  assert.deepEqual(session, [[...result.translations]]);
  assert.deepEqual(disk, session);
});

test('共享缺项时调用者独立收取缓存，取消后不回送，纯冷和纯热没有多余消息', async () => {
  const p = setup(texts => texts.map(() => '已经缓存'));
  const events = [];
  const abort = new AbortController();
  const start = (texts, tag, signal) => p.context.VersoProviders.translate(texts, 'zh-CN', {}, {
    signal, onPartial: items => events.push([tag, JSON.parse(JSON.stringify(items))])
  });
  await start(['Heading', 'Second'], 'cold');
  await start(['Heading', 'Second'], 'hot');
  const hold = Promise.withResolvers(), fetch = p.context.fetch;
  p.context.fetch = async (...args) => { await hold.promise; return fetch(...args); };
  const abandoned = start(['Heading', 'Body'], 'old', abort.signal);
  const reading = start(['Body', 'Second'], 'new');
  await settle();
  abort.abort();
  await assert.rejects(abandoned, { name: 'AbortError' });
  await new Promise(r => setTimeout(r, 24));
  assert.deepEqual(events, [['new', [[1, '已经缓存']]]]);
  hold.resolve();
  assert.deepEqual([...(await reading).translations], ['已经缓存', '已经缓存']);
  assert.deepEqual(p.ai, [['Heading', 'Second'], ['Body']]);
});

test('可见请求复用预取，获取首个空闲网页名额，字幕保留名额不受影响', async () => {
  for (const action of ['join', 'promote', 'early', 'cancel']) {
    const p = setup(texts => texts.map(text => '翻译完成' + (text.match(/\d+$/)?.[0] || '')));
    const started = [], release = [];
    const fetch = p.context.fetch;
    p.context.fetch = async (url, init) => {
      started.push(JSON.parse(JSON.parse(init.body).messages[1].content)[0]);
      await new Promise(resolve => release.push(resolve));
      return fetch(url, init);
    };
    const run = (text, opts) => p.context.VersoProviders.translate([text], 'zh-CN', {}, opts);
    const jobs = Array.from({ length: 15 }, (_, i) => run('Busy ' + i));
    await settle();
    assert.equal(started.length, 15);
    for (let i = 1; i <= 6; i++) jobs.push(run('Far ' + i, { prefetch: true }));
    const priority = { visible: action === 'early' }, controller = new AbortController();
    const near = run('Near', { prefetch: true, priority, signal: controller.signal });
    await settle();
    if (action === 'join') jobs.push(run('Near'));
    else if (action !== 'early') {
      priority.visible = true;
      priority.promote();
    }
    if (action === 'cancel') {
      controller.abort();
      await assert.rejects(near, { name: 'AbortError' });
    } else jobs.push(near);
    jobs.push(run('Caption', { kind: 'subtitle' }));
    await settle();
    assert.equal(started.length, 16);
    assert.equal(started[15], 'Caption');
    for (let i = 0; i < 30 && release.length; i++) {
      release.shift()();
      await settle();
    }
    await Promise.all(jobs);
    assert.equal(started[16], action === 'cancel' ? 'Far 1' : 'Near', action);
    assert.equal(started.filter(t => t === 'Near').length, action === 'cancel' ? 0 : 1);
    assert.equal(priority.promote, null);
  }
});

test('慢速持久缓存不阻塞会话命中，磁盘命中也不等待网络', async () => {
  const disk = Promise.withResolvers(), network = Promise.withResolvers();
  const p = setup(async texts => {
    if (texts.includes('Online')) await network.promise;
    return texts.map(t => t === 'Session' ? '会话命中' : '网络结果');
  });
  const options = { cacheSite: 'docs.example.com' };
  p.context.VersoCache = { reader: () => ({ write() {}, read: async () => ({}) }) };
  const translate = p.context.VersoProviders.translate;
  await translate(['Session'], 'zh-CN', {}, options);
  p.context.VersoCache.reader = () => ({ write() {}, read: async keys => {
    await disk.promise;
    return { [keys[0]]: '磁盘命中' };
  } });
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  const pending = [first, second];
  const result = translate(['Session', 'Disk', 'Online'], 'zh-CN', {}, {
    ...options, onPartial: items => pending.shift().resolve(JSON.parse(JSON.stringify(items)))
  });
  assert.deepEqual(await first.promise, [[0, '会话命中']]);
  disk.resolve();
  assert.deepEqual(await second.promise, [[1, '磁盘命中']]);
  network.resolve();
  assert.deepEqual([...(await result).translations], ['会话命中', '磁盘命中', '网络结果']);
  assert.deepEqual(p.ai, [['Session'], ['Online']]);
});

test('旧会话译文按当前结构和目标语言重新校验，保留指定不翻译的词条', async () => {
  const stale = ['Price $12.30', 'Visit https://example.org', 'Two\nLines',
    'Hello {name}', '<a i=0>Read </a><a i=1>this</a>', 'This sentence should be translated.'];
  const keep = 'Independent Research And Language Services';
  const p = setup(texts => texts.map(t => t === keep ? t : '译' + t));
  p.update({ glossary: keep + ' = KEEP' });
  const input = ['Welcome', ...stale, keep];
  const expected = await p.run(input, 'page');
  for (const text of stale) {
    const key = Object.keys(p.session).find(k => p.session[k] === '译' + text);
    assert.ok(key);
    p.session[key] = text === stale.at(-1) ? text : '坏';
  }
  assert.deepEqual(await p.run(input, 'page'), expected);
  assert.deepEqual(p.ai, [input, stale]);
  const english = setup(texts => texts);
  for (let i = 0; i < 2; i++) {
    const result = await english.context.VersoProviders.translate([stale.at(-1)], 'en');
    assert.deepEqual([...result.translations], [stale.at(-1)]);
  }
  assert.equal(english.ai.length, 1);
});

test('会话命中和磁盘命中都要重新校验，只提升有效项，只请求两层都失效的片段', async () => {
  const site = 'docs.example.com';
  const disk = new Map(), writes = [];
  const { context, session, ai, update } = setup(texts => texts.map(t => '译' + t));
  update({ cacheSites: site });
  context.VersoCache = { reader: () => ({
    read: async keys => Object.fromEntries(keys.map(k => [k, disk.get(k)])),
    write: values => Object.entries(values).forEach(([k, v]) => disk.set(k, v))
  }) };
  context.chrome.storage.session.set = async values => {
    writes.push({ ...values });
    Object.assign(session, values);
  };
  const input = ['Step 2', 'Welcome {user}', 'Read more', 'Saved'];
  const translate = () => context.VersoProviders.translate(input, 'zh-CN', {}, { cacheSite: site });
  const expected = input.map(t => '译' + t);
  assert.deepEqual([...(await translate()).translations], expected);
  const keys = expected.map(value => Object.keys(session).find(k => session[k] === value));
  session[keys[0]] = '步骤 3'; // Disk still has a good copy.
  delete session[keys[1]];
  disk.set(keys[1], '欢迎');
  session[keys[2]] = 'Read more';
  disk.set(keys[2], 'Read more');
  writes.length = 0;
  for (let i = 0; i < 2; i++) assert.deepEqual([...(await translate()).translations], expected);
  assert.deepEqual(ai, [input, input.slice(1, 3)]);
  assert.ok(writes.flatMap(Object.values).every(value => expected.includes(value)));
  assert.deepEqual(keys.map(k => disk.get(k)), expected);
});

test('失效缓存不发给页面，等待中的重复项与其他调用者共享补发请求', async () => {
  const gate = Promise.withResolvers(), partial = Promise.withResolvers();
  let slow = false;
  const p = setup(async texts => {
    if (slow) await gate.promise;
    return texts.map(t => '译' + t);
  });
  await p.run(['Title', 'Price $8'], 'page');
  const key = Object.keys(p.session).find(k => p.session[k] === '译Price $8');
  p.session[key] = '价格 $80';
  slow = true;
  const job = p.context.VersoProviders.translate(['Price $8', 'Title', 'Price $8'], 'zh-CN', {}, {
    onPartial: items => partial.resolve(JSON.parse(JSON.stringify(items)))
  });
  const other = p.run(['Price $8'], 'page');
  const controller = new AbortController();
  const leaving = p.context.VersoProviders.translate(['Price $8'], 'zh-CN', {}, { signal: controller.signal });
  const first = await Promise.race([partial.promise, job.then(() => [])]);
  const aborted = assert.rejects(leaving, { name: 'AbortError' });
  controller.abort();
  gate.resolve();
  await aborted;
  assert.deepEqual(first, [[1, '译Title']]);
  assert.deepEqual([...(await job).translations], ['译Price $8', '译Title', '译Price $8']);
  assert.deepEqual(await other, ['译Price $8']);
  assert.deepEqual(p.ai.slice(1), [['Price $8']]);
});

test('修复缓存失败后字幕保留空位、网页只补译一次，下次仍可重新请求', async () => {
  for (const kind of ['subtitle', 'page']) {
    let response = '等 10 秒';
    const p = setup(() => [response]);
    const run = () => p.run(['Wait 10 seconds'], kind);
    await run();
    p.session[Object.keys(p.session)[0]] = '等 30 秒';
    response = '稍等';
    if (kind === 'page') await assert.rejects(run(), /未能翻译/);
    else assert.deepEqual(await run(), ['']);
    assert.ok(!Object.values(p.session).includes(response));
    response = '再等 10 秒';
    for (let i = 0; i < 2; i++) assert.deepEqual(await run(), [response]);
    assert.equal(p.ai.length, kind === 'page' ? 4 : 3);
  }
});

test('长限流按秒和 HTTP 日期生效，重试不提前放行，不同服务不连带等待', async () => {
  for (const value of ['30', 'Mon, 21 Dec 2026 12:00:30 GMT']) {
    const p = setup(() => []);
    let now = Date.parse('Mon, 21 Dec 2026 12:00:00 GMT'), calls = 0;
    p.context.Date = { now: () => now, parse: Date.parse };
    p.context.fetch = async () => {
      calls++;
      return { ok: false, status: 429, headers: { get: () => value } };
    };
    await assert.rejects(p.run(['Please continue.'], 'page'), e => e.retryAfterMs === 30000);
    p.context.VersoTransport.resume();
    now += 20000;
    await assert.rejects(p.run(['Other page.'], 'page'), e => e.retryAfterMs === 10000);
    await assert.rejects(p.run(['Other caption.']), e => e.retryAfterMs === 10000);
    assert.equal(calls, 1);
    now += 10000;
    p.context.fetch = async () => {
      calls++;
      return { ok: false, status: 429, headers: { get: () => '30' } };
    };
    await assert.rejects(p.run(['Another page.'], 'page'), e => e.retryAfterMs === 30000);
    assert.equal(calls, 2);
    p.update({ aiBase: 'https://example.org' });
    await assert.rejects(p.run(['Independent page.'], 'page'), e => e.status === 429);
    assert.equal(calls, 3);
  }
});

test('部分命中出现鉴权失败时保留已完成项，只在重试后再次送出缺项', async () => {
  const p = setup(texts => texts.map(() => '已完成'));
  await p.run(['Saved.'], 'page');
  const original = p.context.fetch;
  let calls = 0;
  p.context.fetch = async () => { calls++; return { ok: false, status: 403 }; };
  const partial = await p.context.VersoProviders.translate(['Saved.', 'Missing.'], 'zh-CN', {}, { kind: 'page' });
  assert.deepEqual([...partial.translations], ['已完成', '']);
  assert.deepEqual([...partial.failure.failed], [1]);
  assert.equal(partial.failure.status, 403);
  await assert.rejects(p.run(['Later.'], 'page'), e => e.status === 403);
  assert.equal(calls, 1);
  p.context.fetch = original;
  p.context.VersoTransport.resume();
  await p.run(['Saved.', 'Missing.'], 'page');
  assert.deepEqual(p.ai.at(-1), ['Missing.']);
});

test('同一额度错误的完整、部分命中和字幕请求均归为 402，手动重试只发送未命中项', async () => {
  for (const field of ['type', 'code']) {
    const p = setup(texts => texts.map(() => '已完成'));
    const page = texts => p.context.VersoProviders.translate(texts, 'zh-CN', {}, { kind: 'page' });
    await page(['Saved.']);
    const fetch = p.context.fetch;
    let calls = 0;
    p.context.fetch = async () => {
      calls++;
      return { ok: true, json: async () => ({
        error: { [field]: 'insufficient_quota', message: 'private error' },
        usage: { total_tokens: 11 }
      }) };
    };
    const result = await page(['Saved.', 'New.']);
    assert.deepEqual([...result.translations], ['已完成', '']);
    assert.deepEqual([...result.failure.failed], [1]);
    assert.equal(result.failure.status, 402);
    assert.equal(p.context.Verso.errorCode(result.failure.error), 'payment');
    await assert.rejects(page(['Another.']), e => e.status === 402);
    await assert.rejects(p.run(['New.']), e => e.status === 402);
    assert.equal(calls, 1);
    assert.doesNotMatch(JSON.stringify([result, p.session]), /private/);
    assert.equal(p.session.versoUsage.requests, 1);
    p.context.fetch = fetch;
    p.context.VersoTransport.resume();
    await page(['Saved.', 'New.']);
    assert.deepEqual(p.ai.at(-1), ['New.']);
  }
});

test('字幕长限流在后台重启后对同一服务仍生效，不影响未保存的其他地址、密钥或模型', async () => {
  const config = { aiBase: 'https://example.invalid', aiKey: 'test', aiModel: 'test' };
  let now = 10000, calls = 0;
  const boot = (session = {}) => {
    const p = setup(() => []);
    Object.assign(p.session, structuredClone(session));
    const { context } = p;
    context.chrome.storage.session.getBytesInUse = async () => 0;
    context.Date = { now: () => now };
    context.fetch = async () => ++calls === 1
      ? { ok: false, status: 429, headers: { get: name => name === 'retry-after' ? '30' : null } }
      : { ok: true, json: async () => ({ choices: [{ message: { content: '["完成"]' } }] }) };
    for (const file of ['background/transport.js', 'background/providers.js']) {
      vm.runInContext(fs.readFileSync(require.resolve('../extension/' + file), 'utf8'), context, { filename: file });
    }
    return { ...p, probe: patch => context.VersoProviders.testAI({ ...config, ...patch }) };
  };
  const first = boot();
  await assert.rejects(first.run(['Before.']), e => e.retryAfterMs === 30000);
  now += 24000;
  const next = boot(first.session);
  for (const draft of [{ aiBase: 'https://other.invalid' }, { aiModel: 'other' }, { aiKey: 'draft' }]) {
    await next.probe(draft);
  }
  const limited = e => e.status === 429 && e.retryAfterMs === 6000;
  await assert.rejects(next.probe(), limited);
  await assert.rejects(next.run(['Page.'], 'page'), limited);
  await assert.rejects(next.run(['Cue.']), limited);
  assert.equal(calls, 4);
  now += 6000;
  await next.run(['After.'], 'page');
  assert.equal(calls, 5);
});

test('同站更换账户隔离缓存，凭据不进入键或统计', async () => {
  const p = setup(() => [p.ai.length === 1 ? '第一次' : '第二次']);
  assert.deepEqual(await p.run(['Good day.']), ['第一次']);
  p.update({ aiKey: 'next-account' });
  assert.deepEqual(await p.run(['Good day.']), ['第二次']);
  assert.equal(p.ai.length, 2);
  assert.doesNotMatch(JSON.stringify(p.session), /next-account/);
});

test('测速限流同步至同一地址，超长响应在解析前取消', async () => {
  const p = setup(() => ['完成']);
  await p.run(['Initial.'], 'page');
  let calls = 0;
  p.context.fetch = async () => { calls++; return { ok: false, status: 429, headers: { get: () => '30' } }; };
  await assert.rejects(p.context.VersoProviders.testAI(await p.context.Verso.settings()), e => e.status === 429);
  await assert.rejects(p.run(['Follow up.'], 'page'), e => e.status === 429);
  assert.equal(calls, 1);
  p.update({ aiBase: 'https://other.invalid' });
  let cancelled = false;
  p.context.TextDecoder = TextDecoder;
  p.context.fetch = async () => ({ ok: true, body: { getReader: () => ({
    read: async () => ({ value: new Uint8Array(2097153) }),
    async cancel() { cancelled = true; }
  }) } });
  await assert.rejects(p.run(['Large response.']), /格式/);
  assert.equal(cancelled, true);
});

test('译文校验拒绝不可见内容、空链接和额外数量，允许标签换序', () => {
  const { preserved } = setup(() => []).context.VersoValidation;
  const source = '<a i=0>Open</a><a i=1>Settings</a>';
  assert.equal(preserved('May 4', '5月4日', 'zh-CN'), true);
  assert.equal(preserved('May 4', '4月5日', 'zh-CN'), false);
  assert.equal(preserved('Read', '&nbsp;', 'zh-CN'), false);
  assert.equal(preserved(source, '<a i=0>打开</a><a i=1></a>', 'zh-CN'), false);
  assert.equal(preserved(source, '<a i=1>设置</a><a i=0>打开</a>', 'zh-CN'), true);
  assert.equal(preserved('3 minutes', '3 分钟，另加 20 分钟', 'zh-CN'), false);
});

test('损坏的地址或模型不会连同旧密钥回退到默认服务，术语重复行可定位', async () => {
  const p = setup(() => []);
  for (const invalid of [{ aiBase: 123 }, { aiBase: 'https://example.invalid', aiModel: {} }]) {
    p.update(invalid);
    const settings = await p.context.Verso.settings();
    assert.equal(settings.aiKey, '');
    await assert.rejects(p.run(['Example.']), /配置/);
  }
  assert.equal(p.ai.length, 0);
  const parsed = p.context.Verso.parseGlossary('# note\nProject = 项目\nproject = duplicate\nbroken\nName = KEEP');
  assert.deepEqual([...parsed.ignored], [3, 4]);
  assert.equal(parsed.entries.length, 2);
  assert.throws(() => p.context.Verso.parseGlossary('a'.repeat(513)), /超限/);
});

test('手动重译绕开旧译文，正常请求可复用校验通过的新结果', async () => {
  const p = setup(() => [p.ai.length === 1 ? '原先结果' : '新的译文']);
  const translate = fresh => p.context.VersoProviders.translate(['Good morning everyone.'], 'zh-CN', {}, { kind: 'page', fresh });
  assert.equal((await translate(false)).translations[0], '原先结果');
  assert.equal((await translate(true)).translations[0], '新的译文');
  assert.equal((await translate(false)).translations[0], '新的译文');
  assert.equal(p.ai.length, 2);
});

test('跨页手动重译成功后，迟到的普通请求或前一次重译不覆盖新结果，同批其他项照常缓存', async () => {
  for (const oldFresh of [false, true]) {
    const slow = Promise.withResolvers(), disk = new Map();
    const p = setup(async words => {
      if (words.includes('Also')) { await slow.promise; return ['旧译文', '同批译文']; }
      return ['新译文'];
    });
    p.context.VersoCache = { reader: () => ({
      read: async keys => Object.fromEntries(keys.map(k => [k, disk.get(k)])),
      write: values => Object.entries(values).forEach(([k, v]) => disk.set(k, v))
    }) };
    const start = (input, fresh) => p.context.VersoProviders.translate(input, 'zh-CN', {}, {
      fresh, cacheSite: 'docs.example.com'
    }).then(result => [...result.translations]);
    const first = start(['Read', 'Also'], oldFresh);
    await settle();
    assert.deepEqual(await start(['Read'], true), ['新译文']);
    let joined;
    const later = start(['Read'], false).then(result => { joined = result; });
    await settle();
    const immediate = joined;
    slow.resolve();
    assert.deepEqual(await first, ['旧译文', '同批译文']);
    await later;
    assert.deepEqual(immediate, ['新译文']);
    assert.deepEqual(await start(['Read', 'Also'], false), ['新译文', '同批译文']);
    assert.deepEqual([...disk.values()].sort(), ['新译文', '同批译文'].sort());
    assert.deepEqual(p.ai, [['Read', 'Also'], ['Read']]);
  }
});

for (const firstDone of ['A', 'B']) {
  test('交叠重译只保留最近发起且成功的结果，先完成 ' + firstDone, async () => {
    for (const outcome of ['failed', 'cancelled', 'success']) {
      const a = Promise.withResolvers(), b = Promise.withResolvers(), stop = new AbortController();
      const responses = [['原文缓存'], a.promise, b.promise];
      const p = setup(() => responses[p.ai.length - 1]);
      const disk = new Map();
      p.context.VersoCache = { reader: () => ({
        read: async keys => Object.fromEntries(keys.map(k => [k, disk.get(k)])),
        write: values => Object.entries(values).forEach(([k, v]) => disk.set(k, v))
      }) };
      const start = (fresh, signal) => p.context.VersoProviders.translate(['Read'], 'zh-CN', {}, {
        cacheSite: 'docs.example.com', fresh, signal
      }).then(result => result.translations[0]);
      assert.equal(await start(false), '原文缓存');
      const first = start(true);
      await settle();
      const second = start(true, stop.signal);
      await settle();
      async function finishA() {
        a.resolve(['更新成功']);
        assert.equal(await first, '更新成功');
      }
      async function finishB() {
        if (outcome === 'cancelled') stop.abort();
        b.resolve(outcome === 'failed' ? [] : ['再次更新']);
        if (outcome === 'success') assert.equal(await second, '再次更新');
        else await assert.rejects(second, outcome === 'failed' ? /条数/ : { name: 'AbortError' });
      }
      if (firstDone === 'A') { await finishA(); await finishB(); }
      else { await finishB(); await finishA(); }
      await settle();
      const expected = outcome === 'success' ? '再次更新' : '更新成功';
      assert.equal(await start(false), expected, outcome);
      assert.deepEqual(Object.values(p.session), [expected], outcome);
      assert.deepEqual([...disk.values()], [expected], outcome);
      delete p.session[Object.keys(p.session)[0]];
      assert.equal(await start(false), expected, outcome);
      assert.equal(p.ai.length, 3, outcome);
    }
  });
}

test('手动重译失败或取消时，不阻塞其他页面读取现有可用缓存', async () => {
  for (const cancel of [false, true]) {
    const slow = Promise.withResolvers(), controller = new AbortController();
    const p = setup(async () => {
      if (p.ai.length === 1) return ['可用译文'];
      await slow.promise;
      return cancel ? ['已取消的译文'] : [];
    });
    const read = () => p.run(['Read'], 'page');
    await read();
    const next = p.context.VersoProviders.translate(['Read'], 'zh-CN', {}, { fresh: true, signal: controller.signal });
    await settle();
    let joined;
    const other = read().then(result => { joined = result; });
    await settle();
    const immediate = joined;
    if (cancel) controller.abort();
    slow.resolve();
    await assert.rejects(next, cancel ? { name: 'AbortError' } : /条数/);
    await other;
    await settle();
    assert.deepEqual(immediate, ['可用译文']);
    assert.deepEqual(await read(), ['可用译文']);
    assert.equal(p.ai.length, 2);
  }
});

test('重译仅替换匹配的上下文和浏览模式，更换连接后重新请求', async () => {
  const wait = Promise.withResolvers();
  const replies = ['原普通页', '隐身页', '另一语境', '新普通页', '新连接'];
  const p = setup(async () => {
    const index = p.ai.length - 1;
    if (index < 3) await wait.promise;
    return [replies[index]];
  });
  const start = (label, options) => p.context.VersoProviders.translate(['Issue'], 'zh-CN',
    { labels: [label] }, options).then(result => result.translations[0]);
  const first = start('tracker');
  await settle();
  const privatePage = start('tracker', { privateTab: true });
  await settle();
  const other = start('magazine');
  await settle();
  assert.equal(await start('tracker', { fresh: true }), '新普通页');
  wait.resolve();
  assert.deepEqual(await Promise.all([first, privatePage, other]), replies.slice(0, 3));
  assert.equal(await start('tracker'), '新普通页');
  assert.equal(await start('tracker', { privateTab: true }), '隐身页');
  assert.equal(await start('magazine'), '另一语境');
  p.update({ aiKey: 'replacement' });
  assert.equal(await start('tracker'), '新连接');
  assert.equal(p.ai.length, 5);
});

test('磁盘命中先交付，等待会话配额时完成的重译不会被旧磁盘副本覆盖', async () => {
  for (const refresh of [false, true]) {
    const quota = Promise.withResolvers(), p = setup(() => ['新译文']);
    let checks = 0, saved = '磁盘译文', shown;
    p.context.chrome.storage.session.getBytesInUse = async () => {
      if (!checks++) await quota.promise;
      return 100;
    };
    p.context.VersoCache = { reader: () => ({
      read: async keys => ({ [keys[0]]: saved }),
      write: values => { saved = Object.values(values)[0]; }
    }) };
    const start = fresh => p.context.VersoProviders.translate(['Read'], 'zh-CN', {}, {
      fresh, cacheSite: 'docs.example.com'
    }).then(result => result.translations[0]);
    const old = start(false).then(text => { shown = text; });
    await settle();
    const early = shown;
    if (refresh) assert.equal(await start(true), '新译文');
    quota.resolve();
    await old;
    await settle();
    assert.equal(early, '磁盘译文');
    assert.equal(saved, refresh ? '新译文' : '磁盘译文');
    assert.deepEqual(Object.values(p.session).filter(v => typeof v === 'string'), [saved]);
    assert.equal(await start(false), saved);
    assert.equal(p.ai.length, Number(refresh));
  }
});

test('非中文目标的跨文字系统整句回声只提示复核，无自动追加费用', async () => {
  const p = setup(texts => texts);
  const result = await p.context.VersoProviders.translate(['This is a full sentence.'], 'ko', {}, { kind: 'page' });
  assert.equal(result.notice, 'review');
  assert.equal(p.ai.length, 1);
});

test('行内代码吞入译文或变形时只重试损坏段，保护内容校验同样适用于旧缓存', async () => {
  const source = '<a i=0>Run </a><a i=1 class="notranslate">build --dev</a><a i=2> locally.</a>';
  const wrong = '<a i=0>本地</a><a i=1 class="notranslate">执行 build --dev</a><a i=2>。</a>';
  const good = '<a i=0>在本地执行 </a><a i=1 class="notranslate">build --dev</a><a i=2>。</a>';
  const p = setup((items, prompt) => {
    assert.match(prompt, /surrounding tags/);
    return items.length === 2 ? ['已保存', wrong] : [good];
  });
  const { preserved } = p.context.VersoValidation;
  assert.equal(preserved(source, wrong, 'zh-CN'), false);
  assert.equal(preserved(source, good.replace('在本地执行', '在本地'), 'zh-CN'), false);
  assert.equal(preserved(source.replace('Run', 'Execute'), good.replace('在本地执行', '请在终端里'), 'zh-CN'), false);
  assert.equal(preserved(source, good.replace('在本地执行', '在本地').replace('。', '即可执行。'), 'zh-CN'), true);
  assert.equal(preserved(source.replace('Run', 'Available'), good.replace('在本地执行', '在本地'), 'zh-CN'), true);
  assert.equal(preserved(source, good.replace('--dev', '--prod'), 'zh-CN'), false);
  assert.equal(preserved(source, good.replace('i=1', 'i="1"'), 'zh-CN'), true);
  assert.deepEqual(await p.run(['Saved', source], 'page'), ['已保存', good]);
  assert.deepEqual(p.ai, [['Saved', source], [source]]);
  const key = Object.keys(p.session).find(k => p.session[k] === good);
  assert.ok(key);
  p.session[key] = wrong;
  assert.deepEqual(await p.run([source], 'page'), [good]);
  assert.equal(p.ai.length, 3);
  assert.deepEqual(p.ai.at(-1), [source]);
});

test('播放器和表单同名控件按各自编号取义，普通语句不携带播放器说明', async () => {
  const prompts = [];
  const p = setup((items, prompt) => { prompts.push(prompt); return items.map(() => '译文'); });
  await p.run(['Resume', 'Resume'], 'page', { labels: ['playback', 'job application form'] });
  await p.run(['Tomorrow'], 'page');
  assert.match(prompts[0], /playback verb/);
  assert.match(prompts[0], /UI 1: playback.*UI 2: job application form/);
  assert.match(prompts[0], /UI n gives/);
  assert.doesNotMatch(prompts[1], /playback verb|UI n gives/);
});

test('字幕的目标语指令明确，不缓存原样的短音效，保留品牌标记，不自动重试', async () => {
  const p = setup((items, prompt) => {
    assert.match(prompt, /Translate ALL input lines into concise spoken Simplified Chinese/);
    assert.match(prompt, /逐条译成简体中文字幕/);
    return items;
  });
  assert.deepEqual(await p.run(['[Music stops]', '[GitHub]', '[Door slams shut]']), ['', '[GitHub]', '']);
  assert.equal(p.ai.length, 1);
  assert.deepEqual(Object.values(p.session), ['[GitHub]']);
});

test('已保存连接的测速限流跨后台重启保留，期间不同草稿可独立测试，截止后自动恢复', async () => {
  let now = 100000, calls = 0;
  const data = { aiBase: 'https://private.invalid/custom-path/', aiKey: 'private-k', aiModel: 'private-model' };
  function boot(previous = {}) {
    const p = setup(() => []);
    const { context, session } = p;
    p.update(data);
    Object.assign(session, structuredClone(previous));
    context.chrome.storage.session.getBytesInUse = async () => 0;
    context.crypto = globalThis.crypto;
    context.TextEncoder = TextEncoder;
    context.Date = { now: () => now };
    context.fetch = async () => {
      if (++calls === 1) return { ok: false, status: 429, headers: { get: () => '120' } };
      return { ok: true, json: async () => ({ choices: [{ message: { content: '["测试"]' } }] }) };
    };
    // Recreate the worker's transport and provider after enabling session persistence.
    for (const file of ['background/transport.js', 'background/providers.js']) {
      vm.runInContext(fs.readFileSync(require.resolve('../extension/' + file), 'utf8'), context, { filename: file });
    }
    return { ...p, probe: draft => context.VersoProviders.testAI({ ...data, ...draft }) };
  }
  const first = boot();
  await assert.rejects(first.probe(), e => e.status === 429);
  assert.equal(first.session.versoPause.testUntil, 220000);
  now += 31000;
  const p = boot(first.session);
  const limited = error => error.status === 429 && error.retryAfterMs === 89000;
  await assert.rejects(p.probe(), limited);
  await assert.rejects(p.probe({ aiBase: 'https://private.invalid/custom-path' }), limited);
  await assert.rejects(p.run(['Page after restart.'], 'page'), limited);
  await assert.rejects(p.run(['Subtitle after restart.']), limited);
  assert.equal(calls, 1);
  for (const draft of [{ aiBase: 'https://other.invalid' }, { aiKey: 'different-k' }, { aiModel: 'different-model' }]) {
    await p.probe(draft);
  }
  assert.equal(calls, 4);
  await assert.rejects(p.probe(), limited);
  const { service } = await p.context.VersoTransport.health();
  assert.equal(service.probe, 'limited');
  assert.equal(service.testUntil, 220000);
  assert.deepEqual({ ...service.failures }, {});
  assert.doesNotMatch(JSON.stringify([p.session, service]), /private|custom-path|different|https?:\/\//i);
  now = 220000;
  await p.probe();
  assert.equal(calls, 5);
  assert.equal((await p.context.VersoTransport.health()).service.testUntil, 0);
});

test('限流只影响实际测速的草稿，同地址更换密钥、模型和连接后不沿用旧限制', async () => {
  const p = setup(() => ['测试']);
  const { context } = p;
  context.crypto = globalThis.crypto;
  context.TextEncoder = TextEncoder;
  const config = await context.Verso.settings('connection');
  const probe = patch => context.VersoProviders.testAI({ ...config, ...patch });
  let calls = 0;
  context.fetch = async () => {
    if ([1, 5].includes(++calls)) return { ok: false, status: 429, headers: { get: () => '60' } };
    return { ok: true, json: async () => ({ choices: [{ message: { content: '["测试"]' } }] }) };
  };
  const draft = { aiKey: 'draft-a' };
  await assert.rejects(probe(draft), e => e.status === 429);
  await assert.rejects(probe(draft), e => e.status === 429);
  assert.equal(calls, 1);
  assert.equal((await context.VersoTransport.health()).service.testUntil, 0);
  await probe({ aiKey: 'different-k' });
  await probe({ ...draft, aiModel: 'different-model' });
  await probe();
  assert.equal(calls, 4);
  await assert.rejects(probe(), e => e.status === 429);
  await assert.rejects(probe(), e => e.status === 429);
  assert.equal(calls, 5);
  p.update({ aiKey: 'replacement' });
  await probe({ aiKey: 'replacement' });
  assert.equal(calls, 6);
  assert.equal((await context.VersoTransport.health()).service.testUntil, 0);
});

test('短回应只根据本项上句区分婉拒与近况，单条也有效，肯定邀请不会被指定为拒绝', async () => {
  const prompts = [];
  const p = setup((items, prompt) => { prompts.push(prompt); return items.map(() => '译文'); });
  await p.run(["I'm fine, thanks."], 'subtitle', { previous: 'Would you like some water?' });
  await p.run(["I'm fine, thanks.", "I'm fine, thanks."], 'subtitle',
    { previousLines: ['Would you like some water?', 'How are you feeling today?'] });
  await p.run(['OK!', 'Yes, please.', 'Sounds good!'], 'subtitle',
    { previousLines: ['More tea?', 'Another drink?', 'Can I bring the menu?'] });
  await p.run(['I am fine.'], 'subtitle', { previous: 'How are you making this?' });
  p.update({ glossary: 'All set = 准备好了' });
  await p.run(['All set'], 'subtitle', { previous: 'More coffee?' });
  assert.match(prompts[0], /1: .*礼貌谢绝/);
  assert.match(prompts[1], /1: .*询问近况/);
  assert.doesNotMatch(prompts[1], /礼貌谢绝|some water/);
  assert.doesNotMatch(prompts[2], /礼貌谢绝/);
  assert.doesNotMatch(prompts[3], /询问近况/);
  assert.match(prompts[4], /All set => 准备好了/);
  assert.doesNotMatch(prompts[4], /礼貌谢绝/);
  assert.equal(p.ai.length, 5);
});

test('同批不同控件按本项角色提示，用户术语优先，代码周围的完整语句不重复命令', async () => {
  const prompts = [];
  const p = setup((items, prompt) => { prompts.push(prompt); return items.map(t => '译文' + t); });
  const data = ['Resume', 'Resume', 'Resume'];
  const context = { labels: ['playback', 'job application form', 'job application action'] };
  await p.run(data, 'page', context);
  assert.match(prompts[0], /1: player action.*\n2: noun: CV.*\n3: action: continue/);
  const code = '<a i=0>Install </a><a i=1 class="notranslate">lib-name</a><a i=2> first.</a>';
  await p.run(['Open', code], 'page');
  assert.match(prompts[1], /\[2,"Install \[CODE\] first\."\]/);
  assert.doesNotMatch(prompts[1], /lib-name/);
  assert.equal(p.ai[1][1], code);
  p.update({ glossary: 'Resume = 继续' });
  await p.run(data, 'page', context);
  assert.match(prompts[2], /Resume => 继续/);
  assert.doesNotMatch(prompts[2], /noun: CV|player action|action: continue/);
});

test('已排队的第二次测速等候前次限流落定，检查保存配置时不提前补发', async () => {
  const { context } = setup(() => []);
  const config = await context.Verso.settings('connection');
  const occupied = Promise.withResolvers(), read = Promise.withResolvers();
  const busy = Array.from({ length: 14 }, () => context.VersoTransport.aiGate(() => occupied.promise, { kind: 'test' }));
  let calls = 0;
  context.chrome.storage.local.get = () => read.promise;
  context.fetch = async () => { calls++; return { ok: false, status: 429, headers: { get: () => '120' } }; };
  const probes = Promise.allSettled([context.VersoProviders.testAI(config), context.VersoProviders.testAI(config)]);
  await settle();
  const before = calls;
  read.resolve(config);
  const results = await probes;
  occupied.resolve({});
  await Promise.all(busy);
  assert.equal(before, 1);
  assert.equal(calls, 1);
  assert.ok(results.every(result => result.reason?.status === 429 && result.reason.retryAfterMs > 0));
});

test('3.0 按段匹配术语，增删、覆盖、别名与重排不影响其他正文或字幕', async () => {
  for (const kind of ['page', 'subtitle']) {
    const p = setup((texts, prompt) => texts.map(t => '译' + t));
    const texts = ['Alpha and Bravo are ready.', 'I like the AI‑Agents.', 'The plan is ready.'];
    const about = kind === 'subtitle' ? { previousLines: ['', '', ''] } : {};
    p.update({ glossary: 'Alpha = 阿法\nBravo = 布拉沃' });
    await p.run(texts, kind, about);
    p.update({ glossary: 'Unused = 私人\nBravo = 布拉沃\nAlpha = 阿法' });
    await p.run(texts, kind, about);
    assert.deepEqual(p.ai, [texts]);
    p.update({ glossary: 'Alpha = 新名\nBravo = 布拉沃\nAI Agent = 智能体' });
    await p.run(texts, kind, about);
    assert.deepEqual(p.ai, [texts, texts.slice(0, 2)]);
    p.update({ glossary: 'Alpha = 新名\nBravo = 布拉沃' });
    await p.run(texts, kind, about);
    assert.equal(p.ai.length, 2, 'Undo returns to the verified AI Agent recommendation');
    p.update({ useRecommendedGlossary: false });
    await p.run(texts, kind, about);
    assert.deepEqual(p.ai.at(-1), [texts[1]]);
  }
});

test('3.0 大词表不让跨条目的网址吞词，私有词不从代码、占位符、标识符或网址泄露', async () => {
  const prompts = [];
  const p = setup((texts, prompt) => { prompts.push(prompt); return texts.map(t => '译' + t); });
  const glossary = ['XYZZY = PERSONAL', 'AI Agent = 助手', ...Array.from({ length: 40 }, (_, i) => 'Extra' + i + ' = KEEP')].join('\n');
  p.update({ glossary, useRecommendedGlossary: false });
  await p.run(['See https://example.invalid/', 'XYZZY works.', 'Another item.'], 'page');
  assert.match(prompts[0], /XYZZY => PERSONAL/);
  await p.run(['See https://example.invalid/', 'AI‑Agents work.', 'More items.'], 'page');
  assert.match(prompts[1], /AI Agent => 助手/);
  const protectedOnly = ['See https://example.invalid/XYZZY', 'Update $XYZZY.path and $XYZZY.',
    'See HTTPS://example.invalid/XYZZY and Https://example.invalid/XYZZY.',
    'Visit www.example.invalid/XYZZY or contact XYZZY@example.invalid.',
    'Print {{ XYZZY }}, $' + '{ XYZZY }, {XYZZY} and XYZZY_ID.'];
  await p.run(protectedOnly, 'page');
  assert.doesNotMatch(prompts[2], /PERSONAL/);
  const code = '<a i=0>Install </a><a i=1 class="notranslate">XYZZY</a><a i=2> locally.</a>';
  const q = setup((texts, prompt) => {
    assert.doesNotMatch(prompt, /PERSONAL/);
    return [code.replace('Install ', '安装 ').replace(' locally.', ' 到本机。')];
  });
  q.update({ glossary });
  await q.run([code], 'page');
  assert.equal(q.ai.length, 1);
});

test('整项精确匹配的个人专名可直接本机应用，保留原文、混排和强制重译各自生效', async () => {
  const p = setup(texts => texts.map(t => '译' + t));
  p.update({ glossary: 'NovaBrush = 新画笔\nAlice Woods = 艾丽丝·伍兹\nZoomLab = KEEP\nRead More = 更多内容',
    useRecommendedGlossary: false });
  const exact = ['NovaBrush', 'Alice Woods', 'ZoomLab'];
  assert.deepEqual(await p.run(exact, 'page'), ['新画笔', '艾丽丝·伍兹', 'ZoomLab']);
  assert.equal(p.ai.length, 0);
  assert.deepEqual(await p.run(['NovaBrush', 'Read More', 'Alice Woods wrote back.'], 'page'),
    ['新画笔', '译Read More', '译Alice Woods wrote back.']);
  assert.deepEqual(p.ai, [['Read More', 'Alice Woods wrote back.']]);
  p.update({ glossary: 'NovaBrush = 影笔' });
  assert.deepEqual(await p.run(['NovaBrush'], 'page'), ['影笔']);
  assert.equal(p.ai.length, 1);
  await p.context.VersoProviders.translate(['NovaBrush'], 'en', {});
  await p.context.VersoProviders.translate(['NovaBrush'], 'zh-CN', {}, { fresh: true });
  assert.deepEqual(p.ai.slice(1), [['NovaBrush'], ['NovaBrush']]);
});

test('混批的本机人名先到先显示，网络失败时保留原位，取消后不再送达', async () => {
  for (const cancel of [false, true]) {
    const p = setup(() => []);
    p.update({ glossary: 'NovaBrush = 新画笔' });
    const tick = partialClock(p.context);
    const hold = Promise.withResolvers(), events = [];
    const owner = new AbortController();
    p.context.fetch = () => hold.promise;
    const work = p.context.VersoProviders.translate(['NovaBrush', 'Other text.', 'NovaBrush'], 'zh-CN', {}, {
      signal: owner.signal, onPartial: values => events.push(...JSON.parse(JSON.stringify(values)))
    });
    if (cancel) {
      await settle();
      owner.abort();
      await assert.rejects(work, { name: 'AbortError' });
      hold.resolve({ ok: false, status: 401 });
      await tick();
      assert.deepEqual(events, []);
      continue;
    }
    await tick();
    assert.deepEqual(events, [[0, '新画笔'], [2, '新画笔']]);
    hold.resolve({ ok: false, status: 401 });
    const response = await work;
    assert.deepEqual([...response.translations], ['新画笔', '', '新画笔']);
    assert.deepEqual([...response.failure.failed], [1]);
    assert.equal(response.failure.status, 401);
  }
});

test('失败或取消的片段在重试时可以使用刚学到的本篇人名', async () => {
  for (const cancel of [false, true]) {
    const prompts = [], memory = {};
    const p = setup((texts, prompt) => {
      prompts.push(prompt);
      return texts.map(t => t === 'Alice Woods' ? '艾丽丝·伍兹' : '艾丽丝·伍兹提前到了。');
    });
    const work = (text, signal) => p.context.VersoProviders.translate([text], 'zh-CN', {}, { memory, signal });
    const sentence = 'Alice Woods arrived early.';
    const original = p.context.fetch;
    const pending = Promise.withResolvers(), owner = new AbortController();
    p.context.fetch = () => pending.promise;
    const attempt = work(sentence, owner.signal);
    await settle();
    if (cancel) owner.abort();
    pending.resolve({ ok: false, status: 400 });
    await assert.rejects(attempt, e => cancel ? e.name === 'AbortError' : e.status === 400);
    p.context.fetch = original;
    await work('Alice Woods');
    await work(sentence);
    assert.equal(prompts.length, 2);
    assert.match(prompts[1], /艾丽丝·伍兹/);
  }
});

test('预取按实际 UTF-8 术语字节拆分，重复词条只占一次，单项超限不发送', async () => {
  const p = setup((texts, prompt) => {
    const terms = prompt.split('\n').find(line => line.includes(' => '));
    assert.ok(Buffer.byteLength(terms) <= 16384);
    return texts.map(t => '译' + t);
  });
  p.context.TextEncoder = TextEncoder;
  const words = Array.from({ length: 60 }, (_, i) => 'alpha' + i);
  p.update({ glossary: words.map(t => t + ' = ' + '甲'.repeat(110)).join('\n') });
  const sentences = Array.from({ length: 4 }, (_, i) =>
    words.slice(i * 15, (i + 1) * 15).join(' ') + ' are compared. '.repeat(11));
  const translate = texts => p.context.VersoProviders.translate(texts, 'zh-CN', {}, { prefetch: true });
  const result = await translate(sentences);
  assert.deepEqual([...result.translations], sentences.map(t => '译' + t));
  assert.deepEqual(p.ai.map(b => b.length), [3, 1]);
  await translate(['First ', 'Then ', 'Next ', 'Finally '].map(s => s + sentences[0]));
  assert.deepEqual(p.ai.map(b => b.length), [3, 1, 4]);
  await assert.rejects(translate([words.join(' ')]), /术语表超限/);
  assert.equal(p.ai.length, 3);
});

test('3.0 按段给出领域用法，尊重个人词条、词义冲突和禁用推荐', async () => {
  const prompts = [];
  const p = setup((texts, prompt) => { prompts.push(prompt); return texts.map(() => '译文'); });
  const sections = { neighbors: ['Section: Film composition', 'Section: Basketball drills', 'Section: Vaccination'] };
  await p.run(['Shot', 'Shot', 'Shot'], 'page', sections);
  const hints = prompt => {
    const lines = prompt.split('\n');
    const i = lines.findIndex(line => line.startsWith('Suggested terms'));
    return i === -1 ? [] : JSON.parse(lines[i + 1]);
  };
  assert.deepEqual(hints(prompts[0]), [[1, [['shot', '镜头']]]]);
  assert.deepEqual(p.ai[0], ['Shot', 'Shot', 'Shot']);
  await p.run(['Use a different seed.', 'Change the prompt.'], 'page', { title: 'Stable Diffusion' });
  assert.deepEqual(hints(prompts[1]), [[1, [['seed', '随机种子']]], [2, [['prompt', '提示词']]]]);
  await p.run(['Merge this branch.'], 'page', { title: 'Version control' });
  assert.deepEqual(hints(prompts[2]), [[1, [['branch', '分支']]]]);
  await p.run(['We should take some time.', 'Cut the price in half.', 'A shot in the arm.', 'Give it a shot.'],
    'page', { title: 'Filmmaking tips' });
  assert.deepEqual(hints(prompts[3]), []);
  p.update({ glossary: 'shot = 景别' });
  await p.run(['Shot'], 'page', { title: 'Storyboards' });
  assert.deepEqual(hints(prompts[4]), []);
  assert.match(prompts[4], /shot => 景别/);
  p.update({ glossary: '', useRecommendedGlossary: false });
  await p.run(['Shot'], 'page', { title: 'Storyboards' });
  assert.deepEqual(hints(prompts[5]), []);
});

test('3.0 已验证的专名仅服务本篇后文，切换主题、隐私窗口和个人覆盖不会串用', async () => {
  const prompts = [];
  const p = setup((texts, prompt) => {
    prompts.push(prompt);
    return texts.map(t => ({ 'Alice Woods': '艾丽丝·伍兹', 'NovaBrush': '新画笔', 'Read More': '阅读更多' })[t] || '译文');
  });
  const memory = {};
  const articles = (texts, title = 'A story', extra = {}) =>
    p.context.VersoProviders.translate(texts, 'zh-CN', { title }, { memory, ...extra });
  const opening = ['Alice Woods arrived late.'];
  await articles(opening);
  const names = ['Alice Woods', 'NovaBrush', 'Read More'];
  await articles(names);
  const follow = ['Alice Woods uses NovaBrush. Click Read More.'];
  await articles(follow);
  assert.match(prompts[2], /艾丽丝·伍兹/);
  assert.match(prompts[2], /新画笔/);
  assert.doesNotMatch(prompts[2], /阅读更多/);
  p.update({ glossary: 'Unused = 不相关' });
  await articles([...opening, ...names, ...follow]);
  assert.equal(prompts.length, 3, 'Learning a name cannot invalidate earlier verified prose');
  await articles(['Alice Woods worked here.'], 'A story', { memory: {} });
  assert.doesNotMatch(prompts.at(-1), /艾丽丝·伍兹/);
  await articles(['Alice Woods worked here.'], 'A story', { privateTab: true });
  assert.doesNotMatch(prompts.at(-1), /艾丽丝·伍兹/);
  p.update({ glossary: 'Alice Woods = 爱丽丝' });
  await articles(follow);
  assert.match(prompts.at(-1), /Alice Woods => 爱丽丝/);
  assert.doesNotMatch(prompts.at(-1), /艾丽丝·伍兹/);
  await articles(['NovaBrush makes another appearance.'], 'Different story');
  assert.doesNotMatch(prompts.at(-1), /新画笔/);
  const cachedKeys = Object.keys(p.session).join(' ');
  assert.doesNotMatch(cachedKeys, /Alice|Woods|NovaBrush|艾丽丝|画笔|不相关/);
});

test('3.0 邻文在命中缓存、补译与拆包后仍对应正确序号，同批正文仅引用下标', async () => {
  const prompts = [], inputs = [];
  const p = setup((texts, prompt, payload) => {
    prompts.push(prompt);
    inputs.push(payload);
    return texts.map(t => t === 'It was lost.' && !prompt.includes('Retry:') ? '' : '译' + t);
  });
  const phrase = 'The dog ran out.';
  await p.run([phrase, 'It was lost.'], 'page', { neighbors: ['', 'Before: ' + phrase] });
  assert.deepEqual(inputs[0], [{ source: phrase }, { before: 1, source: 'It was lost.' }]);
  assert.doesNotMatch(prompts[0], /The dog ran out/);
  assert.deepEqual(inputs[1], [{ before: phrase, source: 'It was lost.' }]);
  assert.deepEqual(p.ai[1], ['It was lost.']);
  await p.run([phrase, 'It was found.'], 'page', { neighbors: ['', 'Before: ' + phrase] });
  assert.deepEqual(p.ai[2], ['It was found.']);
  assert.deepEqual(inputs[2], [{ before: phrase, source: 'It was found.' }]);
  p.context.Verso.visibleBatch = [700, 1];
  await p.run(['The ring slipped.', 'It was found.'], 'page', { neighbors: ['', 'Before: The ring slipped.'] });
  assert.deepEqual(inputs.at(-1), [{ before: 'The ring slipped.', source: 'It was found.' }]);
  await p.run(['It was found.'], 'page', { neighbors: ['Before: The ring slipped.'] });
  assert.equal(prompts.length, 5);
});

test('相同短句就地绑定前文、标题和后文，其他批次仍使用普通字符串', async () => {
  const requests = [];
  const p = setup((items, prompt, payload) => {
    requests.push({ prompt, payload });
    return items.map(t => '译' + t);
  });
  await p.run(['Pitch', 'Pitch', 'Turn it down.', 'Turn it down.'], 'page', {
    neighbors: ['Section: Music', 'Section: Baseball', 'Before: A job offer.', 'After: The music is too loud.']
  });
  assert.deepEqual(requests[0].payload, [
    { section: 'Music', source: 'Pitch' }, { section: 'Baseball', source: 'Pitch' },
    { before: 'A job offer.', source: 'Turn it down.' }, { after: 'The music is too loud.', source: 'Turn it down.' }
  ]);
  assert.doesNotMatch(requests[0].prompt, /Baseball|job offer|music is too loud/);
  assert.match(requests[0].prompt, /分别确定/);
  await p.run(['Plain sentence.'], 'page');
  assert.deepEqual(requests[1].payload, ['Plain sentence.']);
  await p.run(['It was red.', 'It went away.'], 'page', {
    neighbors: ['Before: They saw a light.', 'Before: They heard a train.']
  });
  assert.ok(requests.slice(1).every(r => !r.prompt.includes('分别确定')));
});

test('3.0 字幕的断点保留到最终请求，连续两句使用批次编号且不重复正文', async () => {
  const prompts = [];
  const p = setup((texts, prompt) => { prompts.push(prompt); return texts.map(() => '译文'); });
  await p.run(['More coffee?', 'Fine.'], 'subtitle', { previousLines: ['', ''] });
  assert.match(prompts[0], /New dialogue.*\n\[2\]/);
  await p.run(['Please pick a lens.', 'Which one?', 'The long one.'], 'subtitle',
    { previousLines: ['', 'Please pick a lens.', 'Please pick a lens.\nWhich one?'] });
  assert.doesNotMatch(prompts[1], /New dialogue|Previous caption|Please pick a lens/);
  await p.run(['I am good.'], 'subtitle', { previousLines: ['I was outside.\nMore coffee?'] });
  assert.match(prompts[2], /礼貌谢绝/);
  assert.match(prompts[2], /I was outside/);
});

test('3.0 邻近预取合并普通段落，首屏、提权和行内标记仍按小组先到先显示', async () => {
  const plain = ['Alpha ', 'Bravo ', 'Delta ', 'Hotel '].map(word => word.repeat(53).trim());
  const run = async (options, texts = plain) => {
    const p = setup(texts => texts.map(s => s.startsWith('<a ') ? s.replace('>', '>译') : '译' + s));
    const { translations } = await p.context.VersoProviders.translate(texts, 'zh-CN', {}, options);
    assert.equal(translations.length, texts.length);
    assert.deepEqual(p.ai.flat(), texts);
    return p.ai.map(b => b.length);
  };
  assert.deepEqual(await run({ prefetch: true }), [4]);
  assert.deepEqual(await run({ prefetch: true, priority: { visible: true } }), [2, 2]);
  assert.deepEqual(await run({}), [2, 2]);
  assert.deepEqual(await run({ prefetch: true }, plain.map(t => '<a i=0>' + t + '</a>')), [2, 2]);
});
