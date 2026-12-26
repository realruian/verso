const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = vm.createContext({ chrome: {} });
for (const file of ['shared/languages.js', 'options/glossary-merge.js']) {
  vm.runInContext(fs.readFileSync(require.resolve('../extension/' + file), 'utf8'), context, { filename: file });
}
const merge = context.VersoGlossaryMerge;

test('独立增删改保留注释、空行、大小写、分隔符与保留原文的原始写法', () => {
  const base = '# Names\nAgent = 代理\n\nOld = 旧\nPart = 部分\nVerso = 保留\n';
  const local = '# Names\n  AGENT → 智能体  \n\nPart = 部分\nVerso = 保留\n';
  const remote = '# Names\nAgent = 代理\n\nOld = 旧\nPart：章节\n# Tags\nTag: KEEP\nVerso = 保留\n';
  const expected = '# Names\n  AGENT → 智能体  \n\nPart：章节\n# Tags\nTag: KEEP\nVerso = 保留\n';
  for (const [one, two] of [[local, remote], [remote, local]]) {
    const plan = merge(base, one, two);
    assert.equal(plan.conflicts.length, 0);
    assert.equal(plan.resolve(), expected);
  }
});

test('只有一页换序时跟随该页，另一页新行插在相邻词条前，重复注释不折叠', () => {
  const base = 'A=a\nB=b\nC=c';
  const local = 'A=a\n# note\n# note\nExtra : -\nB=b\nC=c';
  const remote = 'C=c\nA=a\nB=b';
  assert.equal(merge(base, local, remote).resolve(), 'C=c\nA=a\n# note\n# note\nExtra : -\nB=b');
  assert.equal(merge(base, remote, local).resolve(), 'C=c\nA=a\n# note\n# note\nExtra : -\nB=b');
});

test('同义保留规则沿用先保存的原行，保留本页注释和单方面格式修改', () => {
  for (const keep of ['不翻译', 'KEEP', 'keep', '保留', '', '-']) {
    const local = '# 名称\nGitHub = ' + keep;
    assert.equal(merge('', local, 'github: 保留').resolve(), '# 名称\ngithub: 保留');
    assert.equal(merge('GitHub = 网站', local, 'github: 保留').resolve(), '# 名称\ngithub: 保留');
    assert.equal(merge('GitHub = 网站', local, local).resolve(), local);
    assert.equal(merge('github: 保留', local, 'github: 保留\nX=Y').resolve(), local + '\nX=Y');
  }
});

test('按源词忽略大小写判定冲突。保留原始行，逐条选择新增、不同译法和删除', () => {
  const plan = merge('A=甲\nB=乙\nC=丙', 'a=壹\nB=贰\nD=肆', 'A=一\nC=三\nd=四');
  assert.deepEqual(structuredClone(plan.conflicts), [
    { key: 'term:a', source: 'a', base: 'A=甲', local: 'a=壹', remote: 'A=一' },
    { key: 'term:b', source: 'B', base: 'B=乙', local: 'B=贰', remote: undefined },
    { key: 'term:c', source: 'C', base: 'C=丙', local: undefined, remote: 'C=三' },
    { key: 'term:d', source: 'D', base: undefined, local: 'D=肆', remote: 'd=四' }
  ]);
  const choices = new Map([['term:a', 'local'], ['term:b', 'remote']]);
  assert.equal(plan.resolve(choices), null);
  choices.set('term:c', 'local');
  choices.set('term:d', 'remote');
  assert.equal(plan.resolve(choices), 'a=壹\nd=四');
  choices.set('term:c', 'remote');
  assert.equal(plan.resolve(choices), 'a=壹\nC=三\nd=四');
});

test('两页均删除、仅一页删除、删除与修改冲突后选择清空', () => {
  assert.equal(merge('X=旧', '', '').resolve(), '');
  assert.equal(merge('X=旧', 'X=旧', '').resolve(), '');
  assert.equal(merge('X=旧', '', 'X=旧').resolve(), '');
  const plan = merge('X=旧', '', 'X=新');
  assert.equal(plan.resolve(), null);
  assert.equal(plan.resolve(new Map([['term:x', 'local']])), '');
});

test('只允许修正未再变化的旧错误值，拒绝静默吞掉任意一页的无效行和合并后超限的文本', () => {
  const old = 'A=旧\na=重复';
  assert.equal(merge('', old, '').invalid, 'local');
  assert.equal(merge('', 'X=新', old).invalid, 'remote');
  assert.equal(merge(old, 'X=新', 'A=已改').invalid, 'base');
  assert.equal(merge(old, 'A=修复', old).resolve(), 'A=修复');
  const rows = prefix => Array.from({ length: 1001 }, (_, i) => prefix + i + '=词').join('\n');
  assert.throws(() => merge('', rows('A'), rows('B')).resolve(), /超限/);
  const many = '#'.repeat(70000);
  assert.throws(() => merge('', many + 'A', many + 'B').resolve(), /超限/);
});
