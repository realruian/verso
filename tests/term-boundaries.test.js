const { test } = require('node:test');
const assert = require('node:assert/strict');
const { provider } = require('./evaluation/run');

// Observe the real prompt, including prefiltering for large dictionaries.
// The transport is a local echo and never contacts a translation service.
function engine() {
  const prompts = [];
  const glossary = ['XYZZY = PRIVATE_VALUE', 'NovaBrush = 新画笔', 'Node.js = KEEP',
    'ASP.NET = KEEP', 'JSON.parse = KEEP', 'Vue.js = KEEP',
    ...Array.from({ length: 20 }, (_, i) => 'Extra' + i + ' = KEEP')].join('\n');
  const api = provider({ aiBase: 'https://example.invalid', aiKey: 'fixture', aiModel: 'fixture',
    glossary, useRecommendedGlossary: false }, async (_, init) => {
    const [system, user] = JSON.parse(init.body).messages;
    prompts.push(system.content);
    const values = JSON.parse(user.content).map(text => '译' + text);
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(values) } }] }) };
  });
  return async texts => {
    prompts.length = 0;
    const result = await api.translate(texts, 'zh-CN');
    assert.ok(result.translations.every(Boolean));
    assert.ok(prompts.length);
    return prompts.join('\n');
  };
}

test('网址和邮箱里的私人术语不会写入提示，保留网址后及下一项的正文匹配', async () => {
  const translate = engine();
  for (const url of [
    '//assets.example.org/XYZZY', 'ftp://assets.example.org/XYZZY', 'FTPS://files.example.org:2121/XYZZY',
    'assets.example.org/XYZZY', 'app.test:8080?q=XYZZY', 'sub.example.co.uk#XYZZY', 'XYZZY.example.org',
    'HTTPS://example.invalid/XYZZY', 'WWW.example.org/XYZZY', 'XYZZY+team@example.org', 'a@XYZZY.example.org',
    'XYZZY@www.example.org', 'XYZZY@portal.www.example.org', 'api.XYZZY.example.net'
  ]) {
    const prompt = await translate(['Open ' + url + '，推荐 NovaBrush。', 'New examples.', 'Other text.']);
    assert.doesNotMatch(prompt, /PRIVATE_VALUE/, url);
    assert.match(prompt, /NovaBrush => 新画笔/, url);
  }
  const prompt = await translate(['Visit docs.example.org/', 'XYZZY released today.', 'Another paragraph.']);
  assert.match(prompt, /XYZZY => PRIVATE_VALUE/);
});

test('普通技术名称及长英文标识符后的词条仍可匹配', async () => {
  const translate = engine();
  const prompt = await translate(['Try Node.js or Vue.js with ASP.NET. Use JSON.parse().',
    'A'.repeat(4096) + ' supports NovaBrush.', 'Contact user+XYZZY@example.org to learn more.']);
  for (const term of ['Node.js', 'ASP.NET', 'Vue.js', 'JSON.parse']) assert.ok(prompt.includes(term + ' => KEEP'), term);
  assert.match(prompt, /NovaBrush => 新画笔/);
  assert.doesNotMatch(prompt, /PRIVATE_VALUE/);
});
