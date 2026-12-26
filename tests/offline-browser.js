'use strict';
// Keep unpacked extensions and every profile (including restarts) in one disposable root.
// With no archive, use a throw-away source copy. CI passes the built ZIP explicitly.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: pause } = require('node:timers/promises');
const { chromium } = require('playwright-core');

async function until(check, label, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() >= deadline) throw Error('Timed out waiting for ' + label);
    await pause(50);
  }
}

async function isolated(check, archive, { headless = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'verso-chromium-'));
  const profile = path.join(root, 'profile');
  const unpacked = path.join(root, 'extension');
  let context, n = 0;
  function install(file) {
    const next = path.join(root, 'copy-' + ++n);
    if (file) execFileSync('unzip', ['-q', path.resolve(file), '-d', next]);
    else fs.cpSync(path.resolve(__dirname, '../extension'), next, {
      recursive: true, filter: file => path.basename(file) !== '_metadata'
    });
    if (fs.existsSync(unpacked)) fs.renameSync(unpacked, path.join(root, 'old-' + n));
    fs.renameSync(next, unpacked);
  }
  async function boot() {
    await context?.close();
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless, offline: true, viewport: { width: 1280, height: 800 },
      ignoreDefaultArgs: ['--disable-extensions', ...(headless ? [] :
        ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'])],
      args: ['--disable-extensions-except=' + unpacked, '--load-extension=' + unpacked,
        '--disable-background-networking', '--disable-component-update', '--proxy-server=127.0.0.1:9',
        '--proxy-bypass-list=<-loopback>', '--host-resolver-rules=MAP * ~NOTFOUND']
    });
    context.setDefaultTimeout(10000);
    // More specific local fixture routes installed by each suite take precedence.
    await context.route('**/*', route => route.request().url().startsWith('chrome-extension://')
      ? route.continue() : route.abort());
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    return { context, worker };
  }
  try {
    install(archive);
    const { context: ctx, worker } = await boot();
    await until(() => ctx.pages().some(p => p.url().includes('/options/options.html')), 'first-run setup');
    await check(ctx, { boot, install, worker });
  } finally {
    try { await context?.close(); } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
}

async function reload(context, worker) {
  const admin = await context.newPage();
  const id = new URL(worker.url()).host;
  try {
    await admin.goto('chrome://extensions/?id=' + id);
    const toggle = admin.getByRole('switch', { name: /Developer mode|开发者模式/i });
    if (await toggle.getAttribute('aria-checked') !== 'true') await toggle.click();
    const [next] = await Promise.all([
      context.waitForEvent('serviceworker', { predicate: w => w !== worker && new URL(w.url()).host === id }),
      admin.getByRole('button', { name: /^(Reload|重新加载)$/i }).click()
    ]);
    return next;
  } finally { await admin.close(); }
}

module.exports = { isolated, reload, until };
