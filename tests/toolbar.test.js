const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { setImmediate: settle } = require('node:timers/promises');

// 只记录底板和 Logo 的实际绘制色，图标与配色逻辑使用扩展源码。
class Canvas {
  constructor(width) { this.width = width; }
  getContext() { return this; }
  roundRect() {}
  drawImage(mark) {
    const size = this.width === 20 ? 24 : this.width;
    assert.equal(mark, 'chrome-extension://verso/icons/radial-' + size + '.png');
  }
  fillRect() { this.ink = this.fillStyle; }
  fill() { this.tile = this.fillStyle; }
  getImageData() { return [this.tile, this.ink]; }
}

async function toolbar(settings = {}) {
  const icons = [], tabIcons = [], opened = [], loads = [];
  const getURL = path => 'chrome-extension://verso/' + path;
  let changed, receive, startup, dark = false, watching = false;
  const chrome = {
    storage: {
      local: { get: async () => ({ ...settings }) },
      onChanged: { addListener(fn) { changed = fn; } }
    },
    action: {
      async setIcon({ tabId, imageData }) {
        assert.deepEqual(Object.keys(imageData), ['16', '20', '24', '32', '48']);
        if (tabId === undefined) icons.push(imageData[32]);
        else tabIcons.push([tabId, ...imageData[32]]);
      }
    },
    runtime: {
      id: 'verso', getURL,
      onStartup: { addListener(fn) { startup = fn; } },
      onMessage: { addListener(fn) { receive = fn; } },
      getContexts: async () => watching ? [{ documentUrl: getURL('offscreen/scheme.html') }] : [],
      sendMessage: async message => message.type === 'OT_READ_SCHEME' && watching && dark
    },
    offscreen: {
      async createDocument(options) { opened.push(options); watching = true; },
      async closeDocument() { watching = false; }
    }
  };
  const worker = vm.createContext({
    chrome, URL, OffscreenCanvas: Canvas,
    fetch: async url => { loads.push(url); return { blob: async () => url }; },
    createImageBitmap: async data => data
  });
  for (const file of ['shared/appearance.js', 'background/toolbar.js']) {
    vm.runInContext(fs.readFileSync(require.resolve('../extension/' + file), 'utf8'), worker, { filename: file });
  }
  await settle();
  return {
    icons, tabIcons, opened, loads, startup, watching: () => watching,
    async surface(dark, overrides = {}) {
      const sender = { tab: { id: 17 }, frameId: 0, url: 'https://www.youtube.com/watch?v=example', ...overrides };
      receive({ type: 'OT_TOOLBAR_SURFACE', dark }, sender, () => {});
      await settle();
    },
    async set(key, newValue, area = 'local') {
      if (area === 'local') settings[key] = newValue;
      changed({ [key]: { newValue } }, area);
      await settle();
    },
    async scheme(value) {
      dark = value;
      receive({ type: 'OT_SCHEME_CHANGED' }, { id: 'verso', url: getURL('offscreen/scheme.html') }, () => {});
      await settle();
    }
  };
}

test('工具栏按尺寸使用三向放射专版，切换主题时复用四张本地图形', async () => {
  const t = await toolbar();
  await t.set('themeColor', '#51708E');
  assert.equal(t.icons.length, 2);
  assert.deepEqual(t.loads, [16, 24, 32, 48].map(size => 'chrome-extension://verso/icons/radial-' + size + '.png'));
  for (const size of [16, 24, 32, 48]) {
    const png = fs.readFileSync(require.resolve('../extension/icons/radial-' + size + '.png'));
    assert.equal(png.readUInt32BE(16), size * 2);
    assert.equal(png.readUInt32BE(20), size * 2);
  }
});

test('启动时应用默认底色，仅本地外观变化更新工具栏', async () => {
  const t = await toolbar();
  assert.deepEqual(t.icons[0], ['#0285FF', '#ffffff']);
  await t.set('target', 'ja');
  await t.set('themeColor', '#C03840', 'sync');
  assert.equal(t.icons.length, 1);
  await t.set('themeColor', '#51708e');
  assert.deepEqual(t.icons.at(-1), ['#51708E', '#ffffff']);
  await t.set('themeColor', '#FFFFFF');
  assert.deepEqual(t.icons.at(-1), ['#FFFFFF', '#141517']);
  assert.equal(t.opened.length, 0);
  t.icons.length = 0;
  await t.startup();
  assert.deepEqual(t.icons[0], ['#FFFFFF', '#141517']);
});

test('透明图标跟随明暗变化，复用监听页，恢复底色后停止监听', async () => {
  const t = await toolbar({ themeColor: '#51708E' });
  await t.set('toolbarBackground', false);
  assert.deepEqual(t.icons.at(-1), [undefined, '#000000']);
  await t.scheme(true);
  assert.deepEqual(t.icons.at(-1), [undefined, '#ababab']);
  await t.scheme(false);
  assert.deepEqual(t.icons.at(-1), [undefined, '#000000']);
  assert.equal(t.opened.length, 1);
  assert.equal(t.opened[0].url, 'offscreen/scheme.html');
  assert.ok(t.opened[0].reasons.includes('MATCH_MEDIA'));
  await t.set('toolbarBackground', true);
  assert.deepEqual(t.icons.at(-1), ['#51708E', '#ffffff']);
  assert.equal(t.watching(), false);
});

test('无底色时可在自动和指定颜色之间切换', async () => {
  const t = await toolbar({ toolbarBackground: false, toolbarTone: 'light' });
  assert.deepEqual(t.icons[0], [undefined, '#ababab']);
  assert.equal(t.opened.length, 0);
  await t.set('toolbarTone', 'auto');
  assert.equal(t.watching(), true);
  await t.set('toolbarTone', 'dark');
  assert.deepEqual(t.icons.at(-1), [undefined, '#000000']);
  assert.equal(t.watching(), false);
});

test('YouTube 自动明暗仅更新发送消息的标签页，不覆盖全局图标', async () => {
  const t = await toolbar({ toolbarBackground: false });
  await t.surface(true);
  await t.surface(false, { tab: { id: 42 } });
  assert.deepEqual(t.tabIcons, [[17, undefined, '#ababab'], [42, undefined, '#000000']]);
  assert.deepEqual(t.icons, [[undefined, '#000000']]);
});

test('YouTube 明暗提示不能覆盖手动图标色或主题底色', async () => {
  for (const [settings, dark, tile, ink] of [
    [{ toolbarBackground: false, toolbarTone: 'light' }, false, undefined, '#ababab'],
    [{ toolbarBackground: false, toolbarTone: 'dark' }, true, undefined, '#000000'],
    [{ themeColor: '#51708E' }, true, '#51708E', '#ffffff']
  ]) {
    const t = await toolbar(settings);
    await t.surface(dark);
    assert.deepEqual(t.tabIcons, [[17, tile, ink]]);
    assert.deepEqual(t.icons, [[tile, ink]]);
  }
});

test('忽略子框架和非 YouTube 页面发送的工具栏明暗提示', async () => {
  const t = await toolbar({ toolbarBackground: false });
  await t.surface(true, { frameId: 3 });
  await t.surface(true, { url: 'https://www.youtube.com.example.org/' });
  assert.deepEqual(t.tabIcons, []);
  assert.equal(t.icons.length, 1);
});
