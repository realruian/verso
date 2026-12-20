const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { setImmediate: settle } = require('node:timers/promises');

function setup(reply, { failGoogle = false, googleFallback = false } = {}) {
  const session = {}, google = [], ai = [];
  const config = { aiBase: 'https://example.invalid', aiKey: 'test', aiModel: 'test', glossary: 'The New York Times = 保留', googleFallback };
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
      const texts = init.body.getAll('q');
      google.push(texts);
      return failGoogle ? { ok: false, status: 403 } : { ok: true, json: async () => texts.map(t => ['补译' + t, 'en']) };
    }
  };
  context.self = context;
  vm.createContext(context);
  for (const file of ['shared/languages.js', 'shared/glossary.js', 'background/providers.js']) {
    vm.runInContext(fs.readFileSync(require.resolve('../extension/' + file), 'utf8'), context, { filename: file });
  }
  return {
    ai, google, context, session,
    update(values) { Object.assign(config, values); changed(values, 'local'); },
    async run(texts, kind = 'subtitle', page = {}, engine = 'ai') {
      const result = await context.OpenTranslateProviders.translate(texts, 'zh-CN', page, { engine, kind });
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
  const entries = Object.values(context.OpenTranslate.recommendedTerms).flat();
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
  const groups = Object.values(context.OpenTranslate.recommendedTerms);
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
  const { run, ai, google } = setup((texts, prompt) => {
    prompts.push(prompt);
    return texts.map(() => '译文');
  });
  const input = ['AI agents, AI Agent, Large Language Models, keyframes and KEY FRAMES.',
    'text to video, Image‑to‑Video, open-source, frame\u00a0 rates, frame-rate.',
    'Request bodies, component libraries, accent colours.'];
  for (const kind of ['page', 'subtitle']) await run(input, kind);
  assert.deepEqual(ai, [input, input]);
  assert.deepEqual(google, []);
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

test('开关隔离简中 AI 缓存，关闭仍使用自定义译法，其他语言和 Google 不受影响', async () => {
  const { context, run, update, ai, google } = setup((texts, prompt) => {
    assert.match(prompt, /Verso => KEEP/);
    return [prompt.includes('Keyframe => 关键帧') ? '推荐' : '自定义'];
  });
  update({ glossary: 'Verso = 保留' });
  const input = ['Verso Keyframe'];
  const other = target => context.OpenTranslateProviders.translate(input, target, '', { engine: 'ai' });
  assert.deepEqual(await run(input, 'page'), ['推荐']);
  for (const target of ['zh-TW', 'en', 'ja']) assert.equal((await other(target)).translations[0], '自定义');
  update({ useRecommendedGlossary: false });
  assert.deepEqual(await run(input, 'page'), ['自定义']);
  assert.equal((await other('zh-TW')).translations[0], '自定义');
  update({ useRecommendedGlossary: true });
  assert.deepEqual(await run(input, 'page'), ['推荐']);
  await run(input, 'page', {}, 'google');
  assert.equal(ai.length, 5);
  assert.deepEqual(google, [input]);
});

test('AI 字幕保留产品名不会触发 Google 补译，关闭推荐后再按普通字幕处理', async () => {
  const { run, update, google } = setup(texts => texts, { googleFallback: true });
  const input = ['Visual Studio Code'];
  assert.deepEqual(await run(input), input);
  assert.deepEqual(google, []);
  update({ useRecommendedGlossary: false });
  assert.deepEqual(await run(input), ['补译Visual Studio Code']);
  assert.deepEqual(google, [input]);
});

test('未允许 Google 补译时，AI 失败、空译文和漏译字幕不会发给 Google', async () => {
  const { run, google, update } = setup(texts => texts.map(t => t === 'Good' ? '好' : t === 'Blank' ? '' : t));
  assert.deepEqual(await run(['Good', 'Blank', 'How are you?']), ['好', '', '']);
  await assert.rejects(run(['Blank'], 'page'), /未能翻译/);
  assert.deepEqual(google, []);
  const failed = setup(() => []);
  await assert.rejects(failed.run(['A']), /条数/);
  await assert.rejects(failed.run(['B'], 'page'), /条数/);
  assert.deepEqual(failed.google, []);
  update({ googleFallback: 'false' });
  await assert.rejects(run(['Blank'], 'page'), /未能翻译/);
  assert.deepEqual(google, []);
  assert.deepEqual(await run(['Explicit'], 'page', {}, 'google'), ['补译Explicit']);
  assert.deepEqual(google, [['Explicit']]);
});

test('未配置密钥或地址不合规时不发送请求，AI 测试与实际翻译使用相同限制', async () => {
  const { run, context, ai, google, update } = setup(() => ['结果']);
  for (const [values, warning] of [[{ aiKey: ' ' }, /管理连接.*API Key/], [{ aiKey: 'test', aiBase: 'http://example.invalid' }, /HTTPS/]]) {
    update(values);
    await assert.rejects(run(['A'], 'page'), warning);
    await assert.rejects(context.OpenTranslateProviders.testAI(await context.OpenTranslate.settings()), warning);
  }
  assert.deepEqual(ai, []);
  assert.deepEqual(google, []);
});

test('允许补译后可临时改用 Google，关闭后不再复用暂停判定或 Google 补译结果', async () => {
  const { run, google, update } = setup(texts => texts[0] === 'Oops' ? [] : texts.map(t => t === 'Gap' ? '' : '好'));
  update({ googleFallback: true });
  assert.deepEqual(await run(['Gap']), ['补译Gap']);
  assert.deepEqual(await run(['Oops']), ['补译Oops']);
  assert.deepEqual(await run(['During pause']), ['补译During pause']);
  update({ googleFallback: false });
  assert.deepEqual(await run(['Gap', 'After pause']), ['', '好']);
  await assert.rejects(run(['Oops']), /条数/);
  assert.deepEqual(google.flat(), ['Gap', 'Oops', 'During pause']);
});

test('等待 AI 时关闭 Google 补译，迟到的请求失败或字幕缺失都不转发', async () => {
  for (const reply of [[], ['']]) {
    let release;
    const { run, google, update } = setup(() => new Promise(resolve => { release = resolve; }), { googleFallback: true });
    const pending = run(['Private']);
    await settle();
    update({ googleFallback: false });
    release(reply);
    if (reply.length) assert.deepEqual(await pending, ['']);
    else await assert.rejects(pending, /条数/);
    assert.deepEqual(google, []);
  }
});

test('关闭补译会阻止仍在排队的请求，不影响已选 Google 的正常翻译', async () => {
  const { run, context, google, update } = setup(() => [], { googleFallback: true });
  const fetch = context.fetch;
  const release = [];
  context.fetch = async (url, init) => {
    if (url.startsWith('https://translate.googleapis.com/') && release.length < 4) {
      await new Promise(resolve => release.push(resolve));
    }
    return fetch(url, init);
  };
  const direct = ['A', 'B', 'C', 'D'].map(t => run([t], 'page', {}, 'google'));
  await settle();
  assert.equal(release.length, 4);
  const waiting = run(['Private']);
  await settle();
  update({ googleFallback: false });
  release.forEach(resolve => resolve());
  await assert.rejects(waiting, /已关闭/);
  await Promise.all(direct);
  assert.deepEqual(google.flat(), ['A', 'B', 'C', 'D']);
});

test('AI 字幕只补译空行和整句英文原样返回，保留术语和其他行，补译结果复用缓存', async () => {
  const { run, ai, google } = setup(() => ['译文', '', 'How are you', 'The New York Times', 'OpenAI'], { googleFallback: true });
  const words = ['Here', 'Next', 'How are you?', 'The New York Times', 'OpenAI', 'Here'];
  const expected = ['译文', '补译Next', '补译How are you?', 'The New York Times', 'OpenAI', '译文'];
  assert.deepEqual(await run(words), expected);
  assert.deepEqual(await run(words), expected);
  assert.deepEqual(google, [['Next', 'How are you?']]);
  assert.equal(ai.length, 1);
});

test('补译失败仍保留已成功的字幕，空译文不进入缓存', async () => {
  const { run, ai } = setup(texts => texts.map(t => t === 'Good' ? '好' : ''), { failGoogle: true, googleFallback: true });
  assert.deepEqual(await run(['Good', 'Oops']), ['好', '']);
  assert.deepEqual(await run(['Good', 'Oops']), ['好', '']);
  assert.deepEqual(ai[1], ['Oops']);
});

test('字幕条数不符不串行、不逐句重试，网页翻译保持原逻辑', async () => {
  const { run, ai } = setup(() => ['译文'], { googleFallback: true });
  assert.deepEqual(await run(['A', 'B']), ['补译A', '补译B']);
  assert.equal(ai.length, 1);
  const page = setup(texts => texts);
  assert.deepEqual(await page.run(['How are you?'], 'page'), ['How are you?']);
  assert.deepEqual(page.google, []);
});

test('服务商错误中的私密请求内容不会显示在网页提示中', async () => {
  const { context } = setup(() => [], { googleFallback: true });
  const fetch = context.fetch;
  context.fetch = (url, init) => url.startsWith('https://example.invalid/')
    ? { ok: true, json: async () => ({ error: { message: 'private sample echoed' } }) }
    : fetch(url, init);
  const result = await context.OpenTranslateProviders.translate(['Something'], 'zh-CN', {}, { engine: 'ai' });
  assert.match(result.notice, /检查连接和模型/);
  assert.doesNotMatch(result.notice, /private sample/);
  assert.deepEqual([...result.translations], ['补译Something']);
});

test('返回格式异常时只请求一次 AI，绝不把原始错误当作译文或连接测试结果', async () => {
  const { ai, google, run, context, session } = setup(() => 'error: ["not a translation"]', { googleFallback: true });
  const texts = Array.from({ length: 30 }, (_, i) => 'line ' + i);
  assert.deepEqual(await run(texts, 'page'), texts.map(t => '补译' + t));
  assert.equal(ai.length, 1);
  assert.equal(google.length, 1);
  assert.ok(Object.values(session).every(value => value.startsWith('补译')));
  await assert.rejects(context.OpenTranslateProviders.testAI(await context.OpenTranslate.settings()), /格式/);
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
  const bad = setup(() => [], { googleFallback: true });
  assert.deepEqual(await bad.run(groups.flat(), 'page'), groups.flat().map(t => '补译' + t));
  assert.equal(bad.ai.length, 9); // 80 条分为 30、30、20，每批 1 次加 2 次拆分。
});

test('并发消息只请求未在途的片段，保持顺序与重复次数，补译也能复用', async () => {
  const { run, ai, google } = setup(async texts => {
    await settle();
    return texts.map(t => t === 'B' ? ' ' : '译' + t);
  }, { googleFallback: true });
  const groups = Array.from({ length: 8 }, (_, i) => ['B', 'A', 'B', 'C' + i]);
  const results = await Promise.all(groups.map(texts => run(texts, 'page')));
  assert.deepEqual(results, groups.map((_, i) => ['补译B', '译A', '补译B', '译C' + i]));
  assert.equal(ai.flat().length, 10);
  assert.deepEqual(google, [['B']]);
});

test('AI 按实际提示词上下文缓存，不使用额外字段，Google 不受页面变化影响', async () => {
  const { run, ai, google } = setup((texts, prompt) => [prompt.includes('River') ? '河岸' : '银行']);
  const first = { title: 'Finance', host: 'example.invalid', extra: 'River' };
  assert.deepEqual(await run(['Bank'], 'page', first), ['银行']);
  assert.deepEqual(await run(['Bank'], 'page', { ...first, heading: first.title, extra: '' }), ['银行']);
  assert.deepEqual(await run(['Bank'], 'page', { ...first, heading: 'River' }), ['河岸']);
  assert.equal(ai.length, 2);
  await run(['Bank'], 'page', first, 'google');
  await run(['Bank'], 'page', 'River', 'google');
  assert.equal(google.length, 1);
});

test('空白及非文本的网页结果只补译缺项，补译失败不缓存坏值，重试保留成功项', async () => {
  const { context, run, ai, google, session } = setup(texts =>
    texts.map(t => ({ A: '好', B: '  ', C: null, D: 99 })[t]), { googleFallback: true });
  const fetch = context.fetch;
  context.fetch = (url, init) => url.startsWith('https://example.invalid/')
    ? fetch(url, init) : { ok: true, json: async () => [' ', null, { message: 'unexpected' }] };
  assert.deepEqual(await run(['A', 'B', 'C', 'D'], 'page'), ['好', '', '', '']);
  assert.deepEqual(Object.values(session), ['好']);
  context.fetch = fetch;
  assert.deepEqual(await run(['A', 'B', 'C', 'D'], 'page'), ['好', '补译B', '补译C', '补译D']);
  assert.deepEqual(ai[1], ['B', 'C', 'D']);
  assert.deepEqual(google, [['B', 'C', 'D']]);
});

test('Google 返回部分空项时保持顺序且不缓存空项，条数错位时整批拒绝', async () => {
  const { context, run, google } = setup(() => []);
  const fetch = context.fetch;
  context.fetch = async () => ({ ok: true, json: async () => [['你好', 'en'], [' '], null] });
  const texts = ['Hello', 'World', 'Today'];
  assert.deepEqual(await run(texts, 'page', {}, 'google'), ['你好', '', '']);
  await assert.rejects(run(['Other'], 'page', {}, 'google'), /条数/);
  context.fetch = fetch;
  assert.deepEqual(await run(texts, 'page', {}, 'google'), ['你好', '补译World', '补译Today']);
  assert.deepEqual(google, [['World', 'Today']]);
});

test('旧密钥请求的迟到失败不能覆盖新设置的在途任务或暂停新配置', async () => {
  const { context, run, update } = setup(texts => texts.map(t => '译' + t), { googleFallback: true });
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
  assert.deepEqual(await old, ['补译A']);
  assert.deepEqual(await fresh, ['译A']);
  assert.deepEqual(await run(['B'], 'page'), ['译B']);
});

test('字幕的 Google 回退按实时超时，重叠请求共享同一次补译', async () => {
  const { run, context, ai, google } = setup(() => [], { googleFallback: true });
  const limits = [];
  context.AbortSignal = { any: AbortSignal.any, timeout(ms) { limits.push(ms); return AbortSignal.timeout(ms); } };
  await Promise.all([run(['A']), run(['A'])]);
  assert.equal(ai.length, 1);
  assert.deepEqual(google, [['A']]);
  assert.deepEqual(limits, [6000, 6000]);
});

test('长网页占满并发时，实时字幕和当前视口先于排队的预取内容', async () => {
  for (const [engine, limit] of [['ai', 16], ['google', 4]]) {
    const { context, run } = setup(texts => texts.map(t => '译' + t));
    const fetch = context.fetch;
    const started = [], release = [];
    context.fetch = async (url, init) => {
      const texts = engine === 'ai' ? JSON.parse(JSON.parse(init.body).messages[1].content) : init.body.getAll('q');
      started.push(texts[0]);
      if (started.length <= limit) await new Promise(resolve => release.push(resolve));
      return fetch(url, init);
    };
    const pages = Array.from({ length: limit }, (_, i) => run(['page' + i], 'page', {}, engine));
    await settle();
    pages.push(context.OpenTranslateProviders.translate(['prefetch'], 'zh-CN', {}, {engine, kind:'page', prefetch:true}));
    await settle();
    pages.push(run(['viewport'], 'page', {}, engine));
    await settle();
    const caption = run(['cue'], 'subtitle', {}, engine);
    await settle();
    assert.equal(started.length, limit);
    release.shift()();
    await caption;
    await settle();
    assert.deepEqual(started.slice(limit), ['cue', 'viewport', 'prefetch']);
    for (const resume of release) resume();
    await Promise.all(pages);
  }
});

test('临时读取失败不会让以后所有翻译卡在同一个失败结果', async () => {
  const { context, run } = setup(() => ['译文']);
  const read = context.OpenTranslate.settings;
  context.OpenTranslate.settings = async () => { throw new Error('unavailable'); };
  await assert.rejects(run(['Hello']), /unavailable/);
  context.OpenTranslate.settings = read;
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
  const { context, run, session, ai, google } = setup(texts => texts.map(t => '译' + t));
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
  assert.deepEqual(google, []);
});

test('连接测速实际请求固定短句，不使用正文、术语、缓存、自动重试或 Google 补译', async () => {
  const { context, ai, google } = setup((texts, prompt) => {
    assert.doesNotMatch(prompt, /PRIVATE|Glossary/);
    return ['测试'];
  }, { googleFallback: true });
  const { testAI, testGoogle } = context.OpenTranslateProviders;
  const config = { ...await context.OpenTranslate.settings(), glossary: 'quick = PRIVATE' };
  for (const id of ['first', 'second']) {
    assert.ok((await testAI({ ...config, aiModel: id })).ms >= 0);
    assert.ok((await testGoogle()).ms >= 0);
  }
  assert.equal(ai.length, 2);
  assert.deepEqual(ai, google);
  let calls = 0;
  context.fetch = async () => { calls++; throw Object.assign(new Error(), { name: 'TimeoutError' }); };
  await assert.rejects(testAI(config), /超时/);
  assert.equal(calls, 1);
  await assert.rejects(testGoogle(), /超时/);
  assert.equal(calls, 2);
});

test('测速不计入队列等待时间，网络超时与网页一致', async () => {
  for (const [kind, size] of [['google', 4], ['ai', 16]]) {
    const { context } = setup(() => ['译文']);
    const provider = context.OpenTranslateProviders;
    const config = await context.OpenTranslate.settings();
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
    const test = () => kind === 'ai' ? provider.testAI(config) : provider.testGoogle();
    const initial = Array.from({ length: size }, test);
    const extra = test();
    assert.equal(calls, size);
    now = 12700;
    unblock();
    await Promise.all(initial);
    assert.equal((await extra).ms, 85);
    assert.equal(limits.at(-1), 20000);
  }
});

test('同一网页消息中的分批失败仅重试缺项，Google 补译只接收失败段', async () => {
  const texts = Array.from({ length: 31 }, (_, i) => 'Chapter ' + (i + 1));
  for (const googleFallback of [false, true]) {
    let bad = true;
    const p = setup(items => bad && items.includes('Chapter 31') ? 'invalid' : items.map(t => '译' + t), { googleFallback });
    const result = await p.run(texts, 'page');
    assert.deepEqual(result.slice(0, 30), texts.slice(0, 30).map(t => '译' + t));
    assert.equal(result[30], googleFallback ? '补译Chapter 31' : '');
    assert.deepEqual(p.google, googleFallback ? [['Chapter 31']] : []);
    bad = false;
    await p.run(texts, 'page');
    assert.deepEqual(p.ai.map(a => a.length), googleFallback ? [30, 1] : [30, 1, 1]);
  }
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
  assert.equal(p.google.length, 0);
  const q = setup(items => items, {googleFallback:true});
  assert.deepEqual(await q.run([english, 'OpenAI'], 'page'), ['补译' + english, 'OpenAI']);
  assert.deepEqual(q.google, [[english]]);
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
  const p = setup(() => [], { googleFallback: true });
  const kept = '请登录 GitHub。';
  assert.deepEqual(await p.run([kept, 'Join'], 'page'), [kept, '补译Join']);
  assert.deepEqual(p.ai, [['Join']]);
  assert.deepEqual(p.google, [['Join']]);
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
  const q = setup(() => ['缺失'], { googleFallback: true });
  q.context.fetch = async () => ({ ok: true, json: async () => [['打开设置', 'en']] });
  assert.deepEqual(await q.run([html], 'page', {}, 'google'), ['']);
  assert.equal(Object.keys(q.session).length, 0);
});

test('Google 独立分批也保留成功部分，再次翻译时只请求失败项', async () => {
  const p = setup(() => []);
  const saved = p.context.fetch;
  const texts = Array.from({ length: 129 }, (_, i) => 'Line ' + i);
  p.context.fetch = async (url, init) => init.body.getAll('q').includes('Line 128')
    ? { ok: false, status: 403 } : saved(url, init);
  const results = await p.run(texts, 'page', {}, 'google');
  assert.equal(results.filter(Boolean).length, 128);
  assert.equal(results.at(-1), '');
  p.context.fetch = saved;
  assert.deepEqual(await p.run(texts, 'page', {}, 'google'), texts.map(t => '补译' + t));
  assert.deepEqual(p.google.at(-1), ['Line 128']);
  assert.equal(p.ai.length, 0);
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
  for (const googleFallback of [false, true]) {
    const p = setup(items => items.map(t => pairs.get(t) || '已保存'), { googleFallback });
    const inputs = [...pairs.keys()];
    const expected = ['已保存', ...inputs.map(t => googleFallback ? '补译' + t : '')];
    for (let i = 0; i < 2; i++) assert.deepEqual(await p.run(['Saved', ...inputs], 'page'), expected);
    assert.deepEqual(p.ai.slice(1), googleFallback ? [] : [inputs]);
    assert.deepEqual(p.google, googleFallback ? [inputs] : []);
    assert.ok(Object.values(p.session).every(t => t === '已保存' || t.startsWith('补译')));
  }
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

test('AI 字幕及直接选择的 Google 均不缓存缺失数字或损坏的占位符', async () => {
  const p = setup(() => ['等一下', '小费为 5%', '아직 사용할 수 없습니다.']);
  assert.deepEqual(await p.run(['Wait.', 'Tip is 15%', '아직 사용할 수 없습니다.']), ['等一下', '', '']);
  p.context.fetch = async () => ({ok:true, json:async () => [['已保存'], ['你好']]});
  assert.deepEqual(await p.run(['Saved', 'Hello {user}'], 'page', {}, 'google'), ['已保存', '']);
  assert.equal(Object.keys(p.session).length, 2);
});

test('释放单个标签页不影响其他页面共享的请求，最后一个离开才终止且不补译', async () => {
  for (const engine of ['ai', 'google']) {
    const p = setup(items => items.map(t => '译' + t), {googleFallback:true});
    const fetch = p.context.fetch, requests = [];
    p.context.fetch = (url, init) => new Promise((resolve, reject) => {
      requests.push({signal:init.signal, finish:() => resolve(fetch(url, init))});
      init.signal.addEventListener('abort', () => reject(init.signal.reason), {once:true});
    });
    const [a, b, c] = [new AbortController(), new AbortController(), new AbortController()];
    const start = (text, {signal}) => p.context.OpenTranslateProviders.translate([text], 'zh-CN', {}, {engine,signal});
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
    assert.equal(engine === 'ai' ? p.google.length : p.ai.length, 0);
  }
});

test('拥塞时撤销排队中的翻译，不占用后续名额或触发补译', async () => {
  for (const [engine, limit] of [['ai', 16], ['google', 4]]) {
    const p = setup(items => items, {googleFallback:true});
    const fetch = p.context.fetch, release = [];
    p.context.fetch = (...args) => new Promise(resolve => release.push(() => resolve(fetch(...args))));
    const work = Array.from({length:limit}, (_, i) => p.run(['p'+i], 'page', {}, engine));
    const controller = new AbortController();
    const pending = p.context.OpenTranslateProviders.translate(['skip'], 'zh-CN', {}, {engine,signal:controller.signal});
    await settle();
    assert.equal(release.length, limit);
    controller.abort();
    const cancelled = assert.rejects(pending, {name:'AbortError'});
    for (const done of release) done();
    await Promise.all([...work, cancelled]);
    assert.equal(release.length, limit);
    assert.ok(!p.google.flat().includes('skip'));
  }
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

test('Google 直接翻译或补译时，同样拦截原样返回的整句，不误删短品牌名', async () => {
  for (const engine of ['ai', 'google']) {
    const p = setup(items => items, {googleFallback:true});
    p.context.fetch = async (url, init) => {
      const texts = url.includes('googleapis') ? init.body.getAll('q') : JSON.parse(JSON.parse(init.body).messages[1].content);
      return {ok:true, json:async () => url.includes('googleapis') ? texts.map(t => [t, 'en']) : {choices:[{message:{content:JSON.stringify(texts)}}]}};
    };
    const texts = ['OpenAI', 'Please select a branch.', 'この設定を変更します。', '기능을 사용할 수 없습니다.'];
    assert.deepEqual(await p.run(texts, 'page', {}, engine), ['OpenAI', '', '', '']);
    assert.ok(Object.values(p.session).every(t => t === 'OpenAI'));
  }
});

test('同一服务的网页请求共享限流等待，字幕优先，恢复时先试一批再逐步增加并发', async () => {
  for (const engine of ['ai', 'google']) {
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
      const [text] = init.body instanceof URLSearchParams ? init.body.getAll('q') : JSON.parse(JSON.parse(init.body).messages[1].content);
      started.push(text);
      if (text.startsWith('page') && now < 3000) return {ok:false, status:429, headers:{ get:() => '2' }};
      if (text.startsWith('page') && started.length < 10) await new Promise(resolve => releases.push(resolve));
      return fetch(url, init);
    };
    const jobs = Array.from({length:4}, (_, i) => p.run(['page' + i], 'page', {}, engine));
    await settle();
    assert.equal(started.length, 4);
    assert.equal(timers.size, 1);
    jobs.push(p.run(['pageLater'], 'page', {}, engine));
    await p.run(['subtitle'], 'subtitle', {}, engine);
    await p.run(['other'], 'page', {}, engine === 'ai' ? 'google' : 'ai');
    await advance(1999);
    assert.deepEqual(started.slice(4), ['subtitle', 'other']);
    await advance(1);
    assert.equal(releases.length, 1);
    releases.shift()();
    await settle();
    assert.equal(releases.length, 2);
    releases.splice(0).forEach(resolve => resolve());
    await Promise.all(jobs);
    assert.equal(timers.size, 0);
    assert.equal(started.length, 11);
  }
});

test('等待限流重试时取消，立即停止定时器，不触发暂停或 Google 补译', async () => {
  const p = setup(items => items.map(() => '完成'), {googleFallback:true});
  const original = p.context.fetch;
  let calls = 0, timer;
  p.context.fetch = async () => { calls++; return {ok:false,status:429,headers:{get:() => '10'}}; };
  p.context.setTimeout = () => timer = 1;
  p.context.clearTimeout = handle => { if (timer === handle) timer = null; };
  const controller = new AbortController();
  const job = p.context.OpenTranslateProviders.translate(['old'], 'zh-CN', {}, {engine:'ai',signal:controller.signal});
  await settle();
  assert.equal(timer, 1);
  controller.abort();
  await assert.rejects(job, {name:'AbortError'});
  assert.equal(timer, null);
  assert.equal(calls, 1);
  p.context.fetch = original;
  p.context.Date = { now: () => Date.now() + 11000 };
  assert.deepEqual(await p.run(['new'], 'page'), ['完成']);
  assert.deepEqual(p.google, []);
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
  assert.deepEqual(await p.run(inputs, 'page'), ['已保存', '', '最后点击“保存更改”。']);
  assert.deepEqual(await p.run(inputs, 'page'), ['已保存', translated, '最后点击“保存更改”。']);
  assert.deepEqual(p.ai, [['Saved', 'New issue', 'Save changes'], ['New issue']]);
  assert.deepEqual(p.google, []);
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
    assert.deepEqual(p.ai, [['New issue']]);
    assert.deepEqual(p.google, []);
    assert.equal(Object.keys(p.session).length, 0);
  }
});

test('字幕提示词保留说话人、上文、声音标签和目标语言标点要求', async () => {
  const prompts = [];
  const p = setup((texts, prompt) => { prompts.push(prompt); return texts.map(() => '译文'); });
  for (const target of ['zh-CN','zh-TW','en']) {
    await p.context.OpenTranslateProviders.translate(['No, thanks.', '[Door closes]'], target,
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

test('Google 保留多次出现的应用名和带数字的品牌名，拒绝重复或遗漏的占位符', async () => {
  const p = setup(() => []);
  const requests = [];
  p.context.fetch = async (_, init) => {
    requests.push(init.body.getAll('q'));
    return { ok: true, json: async () => [
      ['从设置中移除 VXKEEP0XV，然后打开 VXKEEP1XV。'],
      ['VXKEEP0XV 每日'], ['VXKEEP0XV VXKEEP0XV'], ['禁止'], ['VXKEEP0XV'],
      ['请访问 https://example.org/Disbar 和 DisbarKit']
    ] };
  };
  const result = await p.run(['Remove Disbar then open Disbar.', '9to5Mac Daily', 'Remove Disbar',
    'Choose Disbar', 'Ask9to5Mac', 'Visit https://example.org/Disbar and DisbarKit'], 'page', {}, 'google');
  assert.deepEqual(requests[0].slice(0,2), ['Remove VXKEEP0XV then open VXKEEP1XV.', 'VXKEEP0XV Daily']);
  assert.equal(requests[0].at(-1), 'Visit https://example.org/Disbar and DisbarKit');
  assert.deepEqual(result, ['从设置中移除 Disbar，然后打开 Disbar。', '9to5Mac 每日', '', '', 'Ask9to5Mac',
    '请访问 https://example.org/Disbar 和 DisbarKit']);
});

test('Google 重复链接编号时只重译有问题的一句，保留链接、版本号和原有顺序', async () => {
  const p = setup(() => []);
  const calls = [];
  p.context.fetch = async (_, init) => {
    calls.push(init.body.getAll('q'));
    return { ok: true, json: async () => calls.length === 1
      ? [['标题'], ['<a i=0>最近</a><a i=1>更新</a><a i=2>详情</a><a i=2>1.3.4</a>']]
      : [['查看<a i="1">更新</a>，版本为 1.3.4。']] };
  };
  const html = '<a i=0>Read</a><a i=1>updates</a><a i=2>for version 1.3.4.</a>';
  const inputs = ['Title', html];
  const expected = ['标题', '<a i=0>查看</a><a i="1">更新</a><a i=2>，版本为 1.3.4。</a>'];
  assert.deepEqual(await p.run(inputs, 'page', {}, 'google'), expected);
  assert.deepEqual(await p.run(inputs, 'page', {}, 'google'), expected);
  assert.deepEqual(calls, [inputs, ['Read <a i=1>updates</a> for version 1.3.4.']]);
});

test('Google 按片段补译时跳过代码，并在编号或数字仍不完整时保留失败状态', async () => {
  const p = setup(() => []);
  const calls = [];
  p.context.fetch = async (_, init) => {
    calls.push(init.body.getAll('q'));
    return { ok: true, json: async () => calls.length === 1 ? [['缺失'], ['缺失']] : [['运行'], ['版本']] };
  };
  const inputs = ['<a i=0>Run</a><a i=1 class="notranslate">npm test</a>', '<a i=0>Version 4</a><a i=1>5</a>'];
  assert.deepEqual(await p.run(inputs, 'page', {}, 'google'), ['<a i=0>运行</a><a i=1 class="notranslate">npm test</a>', '']);
  assert.deepEqual(calls, [inputs, ['Run', 'Version 4']]);
});
