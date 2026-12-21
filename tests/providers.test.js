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
        const texts = JSON.parse(messages[1].content);
        ai.push(texts);
        const content = JSON.stringify(await reply(texts, messages[0].content));
        return { ok: true, json: async () => ({ choices: [{ message: { content } }] }) };
      }
      throw new Error('Unexpected provider');
    }
  };
  context.self = context;
  vm.createContext(context);
  for (const file of ['shared/languages.js', 'shared/glossary.js', 'background/validation.js', 'background/transport.js', 'background/providers.js']) {
    vm.runInContext(fs.readFileSync(require.resolve('../extension/' + file), 'utf8'), context, { filename: file });
  }
  return {
    ai, context, session,
    update(values) { Object.assign(config, values); changed(values, 'local'); },
    async run(texts, kind = 'subtitle', page = {}, engine = 'ai') {
      const result = await context.VersoProviders.translate(texts, 'zh-CN', page, { engine, kind });
      return [...result.translations];
    }
  };
}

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
    matches = prompt.split('\n').filter(line => line.includes(' => '));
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
    const lines = prompt.split('\n').filter(line => line.includes(' => '));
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
    assert.rejects(run(['A', 'B']), /条数/),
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
  for (const wrong of ['打开设置', '<a i=0>打开</a><a i=0>设置</a>', '<a i=0>打开<a i=1>设置</a>']) {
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
  assert.match(prompts[0], /UI 1: downloads\nUI 2: playback/);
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
  assert.match(prompts[0], /UI 1: job application form\nUI 2: job application action/);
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
