const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { setImmediate: settle } = require('node:timers/promises');

// 记录底板、前景色，并提供三个可检查的图标采样点。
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
  getImageData() {
    const rgba = color => [...color.slice(1).match(/../g).map(value => parseInt(value, 16)), 255];
    const data = new Uint8ClampedArray(this.width ** 2 * 4);
    if (this.width === 32) {
      for (const offset of [9 * 32 + 9, 9 * 32 + 23, 21 * 32 + 16]) data.set(rgba(this.ink), offset * 4);
    }
    if (this.tile) data.set(rgba(this.tile), 4);
    return { tile: this.tile, ink: this.ink, data };
  }
}

async function toolbar(settings = {}, session = {}) {
  const icons = [], tabIcons = [], opened = [], loads = [], samples = [], writes = [];
  const getURL = path => 'chrome-extension://verso/' + path;
  let changed, receive, startup, dark = false, watching = false;
  const chrome = {
    storage: {
      local: { get: async () => ({ ...settings }) },
      session: {
        async get() { return session; },
        async set(values) { writes.push(values); Object.assign(session, structuredClone(values)); }
      },
      onChanged: { addListener(fn) { changed = fn; } }
    },
    action: {
      async setIcon({ tabId, imageData }) {
        assert.deepEqual(Object.keys(imageData), ['16', '20', '24', '32', '48']);
        const { tile, ink, data } = imageData[32];
        if (tabId === undefined) icons.push([tile, ink]);
        else {
          tabIcons.push([tabId, tile, ink]);
          const pixel = (x, y) => [...data.slice((y * 32 + x) * 4, (y * 32 + x + 1) * 4)];
          samples.push({ tabId, rays: [pixel(9, 9), pixel(23, 9), pixel(16, 21)], background: pixel(1, 0) });
        }
      }
    },
    runtime: {
      id: 'verso', getURL,
      onStartup: { addListener(fn) { startup = fn; } },
      onMessage: { addListener(fn) { receive = fn; } },
      getContexts: async () => watching ? [{ documentUrl: getURL('offscreen/scheme.html') }] : [],
      sendMessage: async message => message.type === 'VERSO_READ_SCHEME' && watching && dark
    },
    offscreen: {
      async createDocument(options) { opened.push(options); watching = true; },
      async closeDocument() { watching = false; }
    }
  };
  const worker = vm.createContext({
    chrome, URL, OffscreenCanvas: Canvas, structuredClone,
    fetch: async url => { loads.push(url); return { blob: async () => url }; },
    createImageBitmap: async data => data
  });
  for (const file of ['shared/appearance.js', 'background/toolbar.js']) {
    vm.runInContext(fs.readFileSync(require.resolve('../extension/' + file), 'utf8'), worker, { filename: file });
  }
  await settle();
  return {
    ...worker.VersoToolbar, icons, tabIcons, opened, loads, startup, samples, writes, watching: () => watching,
    async surface(dark, overrides = {}) {
      const sender = { tab: { id: 17 }, frameId: 0, url: 'https://www.youtube.com/watch?v=example', ...overrides };
      receive({ type: 'VERSO_TOOLBAR_SURFACE', dark }, sender, () => {});
      await settle();
    },
    async set(key, newValue, area = 'local') {
      if (area === 'local') settings[key] = newValue;
      changed({ [key]: { newValue } }, area);
      await settle();
    },
    async scheme(value) {
      dark = value;
      receive({ type: 'VERSO_SCHEME_CHANGED' }, { id: 'verso', url: getURL('offscreen/scheme.html') }, () => {});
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

test('按真实进度分段点亮三向标志，底色固定，重复进度不触发储存或绘制', async () => {
  const t = await toolbar();
  for (let completed = 0; completed < 100; completed++) {
    await t.busy(17, true, { completed, total: 100 });
  }
  await t.busy(17, false);
  await t.busy(17, false);
  assert.equal(t.samples.length, 8);
  assert.equal(t.icons.length, 1);
  assert.equal(t.loads.length, 4);
  assert.equal(t.writes.length, 1);
  const light = t.samples.map(sample => sample.rays.map(([red]) => red));
  assert.ok(light[0][0] > light[0][1]);
  assert.ok(light[2][1] > light[2][2]);
  for (const [index, sample] of t.samples.entries()) {
    assert.deepEqual(sample.background, [2, 133, 255, 255]);
    assert.ok(sample.rays.every(([, , , alpha]) => alpha === 255));
    if (index) assert.ok(light[index].some((red, ray) => red > light[index - 1][ray]));
  }
  assert.deepEqual(light.at(-1), [255, 255, 255]);
});

test('透明图标在不同标签页保留各自的明暗与进度，取消后立即恢复并继续跟随偏好', async () => {
  const t = await toolbar({ toolbarBackground: false });
  await t.busy(17, true);
  await t.busy(42, true);
  await t.surface(true);
  const rays = id => t.samples.findLast(item => item.tabId === id).rays;
  assert.ok(rays(17).every(([red, , , alpha]) => red === 171 && alpha < 255));
  assert.ok(rays(42).every(([red, , , alpha]) => red === 0 && alpha < 255));
  await t.busy(42, false);
  await t.scheme(true);
  assert.ok(rays(42).every(([red, , , alpha]) => red === 171 && alpha === 255));
  assert.ok(rays(17).every(([, , , alpha]) => alpha < 255));
  await t.scheme(false);
  assert.ok(rays(42).every(([red]) => red === 0));
  await t.busy(17, false);
  assert.ok(rays(17).every(([red, , , alpha]) => red === 171 && alpha === 255));
  await t.set('toolbarTone', 'dark');
  assert.ok(rays(17).every(([red]) => red === 0));
});

test('减少动态效果时不启动进度效果，翻译中途启用也能立即恢复', async () => {
  const t = await toolbar({ toolbarBackground: false });
  await t.busy(17, true, { reducedMotion: true });
  await t.busy(17, false);
  assert.equal(t.tabIcons.length, 0);
  assert.equal(t.writes.length, 0);
  await t.busy(17, true);
  await t.busy(17, true, { reducedMotion: true });
  assert.equal(t.tabIcons.length, 2);
  assert.ok(t.samples.at(-1).rays.every(([, , , alpha]) => alpha === 255));
});

test('快速启动停止或导航可取消排队的绘制，后续更新不再触及已离开的标签', async () => {
  const session = {};
  const t = await toolbar({ toolbarBackground: false }, session);
  await Promise.all([t.busy(17, true), t.busy(17, false)]);
  assert.ok(t.samples.every(sample => sample.rays.every(([, , , alpha]) => alpha === 255)));
  const count = t.samples.length;
  await Promise.all([t.busy(17, true), t.forget(17)]);
  await t.set('toolbarTone', 'light');
  assert.equal(t.samples.length, count);
  assert.deepEqual(session.toolbarTabs, []);
});

test('后台休眠后继续更新已覆盖的标签图标，标签关闭后清理会话', async () => {
  const session = {};
  const t = await toolbar({ toolbarBackground: false }, session);
  await t.surface(true);
  await t.busy(42, true);
  assert.deepEqual(session.toolbarTabs, [[17, true], [42, null]]);
  const restarted = await toolbar({ toolbarBackground: false }, session);
  await restarted.busy(42, false);
  assert.equal(restarted.samples.length, 1);
  assert.ok(restarted.samples[0].rays.every(([, , , alpha]) => alpha === 255));
  await restarted.scheme(false);
  assert.deepEqual(restarted.tabIcons.slice(-2).sort(([a], [b]) => a - b), [[17, undefined, '#ababab'], [42, undefined, '#000000']]);
  await restarted.forget(17);
  await restarted.forget(42);
  assert.deepEqual(session.toolbarTabs, []);
});
