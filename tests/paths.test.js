const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const manifest = require('../extension/manifest.json');

const root = path.resolve(__dirname, '../extension');
function asset(name, from = 'manifest.json') {
  const file = path.resolve(root, path.dirname(from), name);
  assert.ok(file.startsWith(root + path.sep) && fs.statSync(file, { throwIfNoEntry: false })?.isFile(),
    from + ' references a missing or external asset: ' + name);
  return file;
}

test('清单入口、图标、内容脚本和后台依赖都在扩展目录内', () => {
  const worker = manifest.background.service_worker;
  const source = fs.readFileSync(asset(worker), 'utf8');
  for (const [, args] of source.matchAll(/importScripts\(([^)]+)\)/g)) {
    for (const [, name] of args.matchAll(/['"]([^'"]+)['"]/g)) asset(name, worker);
  }
  for (const name of Object.values(manifest.icons)) asset(name);
  for (const name of Object.values(manifest.action.default_icon)) asset(name);
  for (const script of manifest.content_scripts) {
    for (const name of script.js) asset(name);
  }
});

test('弹窗、设置页和离屏文档的脚本、样式和字体引用可解析', () => {
  for (const page of [manifest.action.default_popup, manifest.options_page, 'offscreen/scheme.html']) {
    const html = fs.readFileSync(asset(page), 'utf8');
    for (const [, attr, name] of html.matchAll(/(src|href)="([^"#]+)"/g)) {
      if (attr === 'href' && ['https://platform.deepseek.com/usage', 'https://console.aihubmix.com/'].includes(name)) continue;
      const file = asset(name, page);
      if (!name.endsWith('.css')) continue;
      const css = fs.readFileSync(file, 'utf8');
      for (const [, url] of css.matchAll(/url\(["']?([^"')]+)["']?\)/g)) {
        if (!url.startsWith('data:')) asset(url, path.relative(root, file));
      }
    }
  }
});

test('自定义模型 ID 为 ai 时使用通用图标，模型预设的品牌图标不变', () => {
  const source = fs.readFileSync(asset('shared/preferences.js'), 'utf8');
  const context = { Verso: {}, VersoIcon: { mount() {} }, CSS: { supports: () => false },
    document: { querySelector: () => null, querySelectorAll: () => [] } };
  require('node:vm').runInNewContext(source, context);
  assert.equal(context.serviceIcon('ai'), 'ai');
  assert.equal(context.serviceIcon('deepseek-flash'), 'deepseek');
  assert.equal(context.serviceIcon('__custom__'), 'settings');
});
