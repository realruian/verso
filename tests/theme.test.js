const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { setImmediate: settle } = require('node:timers/promises');

test('浅深模式切换和实时换色时，默认蓝底用白字，白底用黑字', async () => {
  const media = Object.assign(new EventTarget(), { matches: false });
  const style = new Map();
  const root = { dataset: {}, style: { setProperty: (key, value) => style.set(key, value) } };
  let changed;
  const context = vm.createContext({
    document: { documentElement: root }, matchMedia: () => media,
    chrome: { storage: {
      local: { get: async () => ({}) },
      onChanged: { addListener(fn) { changed = fn; } }
    } }
  });
  for (const file of ['shared/appearance.js', 'shared/theme.js']) {
    vm.runInContext(fs.readFileSync(require.resolve('../extension/' + file), 'utf8'), context, { filename: file });
  }
  await settle();
  const colors = () => [style.get('--brand'), style.get('--on-action')];
  const setColor = newValue => changed({ themeColor: { newValue } }, 'local');
  assert.deepEqual(colors(), ['#0285FF', '#fff']);
  for (const dark of [true, false]) {
    media.matches = dark;
    media.dispatchEvent(new Event('change'));
    assert.equal(root.dataset.theme, dark ? 'dark' : undefined);
    assert.deepEqual(colors(), ['#0285FF', '#fff']);
    assert.equal(style.get('--on-edge'), 'transparent');
    setColor('#ffffff');
    assert.deepEqual(colors(), ['#FFFFFF', '#000']);
    assert.equal(style.get('--on-edge'), dark ? 'transparent' : 'var(--track-edge)');
    setColor('#000000');
    assert.equal(style.get('--on-edge'), dark ? 'var(--track-edge)' : 'transparent');
    setColor('#0285FF');
    assert.deepEqual(colors(), ['#0285FF', '#fff']);
  }
});
