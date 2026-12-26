const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: settle } = require('node:timers/promises');
const fs = require('node:fs');
const vm = require('node:vm');

function fixture(pending = false) {
  const data = { cachePending: pending, cacheSites: '' };
  const events = { addListener() {} };
  const stats = { clears: 0, closed: 0, writes: 0, commits: 0, fail: '' };
  const indexedDB = {
    open() {
      const request = {};
      request.result = {
        close() { stats.closed++; },
        transaction() {
          const tx = {
            objectStore: () => ({
              clear() { stats.clears++; },
              put() { stats.writes++; },
              index() {}, count() { return {}; }
            })
          };
          queueMicrotask(() => {
            if (stats.fail === 'abort') {
              tx.error = new Error('abort');
              tx.onabort();
            } else { stats.commits++; tx.oncomplete(); }
          });
          return tx;
        }
      };
      stats.db = request.result;
      queueMicrotask(() => {
        if (stats.fail === 'blocked') request.onblocked();
        request.onsuccess();
      });
      return request;
    }
  };
  const local = { get: async () => ({ ...data }), set: async values => Object.assign(data, values) };
  const chrome = { storage: { local, onChanged: events }, runtime: { onStartup: events } };
  const context = { chrome, indexedDB, setTimeout, clearTimeout };
  context.self = context;
  vm.runInNewContext(fs.readFileSync(require.resolve('../extension/background/cache.js'), 'utf8'), context);
  const cache = context.VersoCache;
  return { data, cache, stats, reader: () => cache.reader('example.org', 'example.org') };
}

for (const fault of ['blocked', 'abort']) {
  test('清库失败后暂停旧读写，保留标记并允许重试 · ' + fault, async () => {
    const { data, stats, reader, cache } = fixture();
    const old = reader();
    stats.fail = fault;
    await assert.rejects(cache.clear());
    assert.equal(data.cachePending, true);
    assert.equal(reader(), undefined);
    if (fault === 'blocked') assert.equal(stats.closed, 1);
    stats.fail = '';
    await Promise.all([cache.clear(), cache.clear()]);
    assert.equal(data.cachePending, false);
    assert.equal(stats.commits, 2);
    await old.write({ old: '旧' });
    assert.equal(stats.writes, 0);
    stats.db.onversionchange();
    const previous = stats.db;
    await reader().write({ new: '新' });
    assert.notEqual(stats.db, previous);
    assert.equal(stats.writes, 1);
  });
}

test('即使域名列表已清空，后台重启也继续执行待清任务', async () => {
  const { data, stats } = fixture(true);
  await settle();
  assert.equal(stats.clears, 1);
  assert.equal(stats.commits, 1);
  assert.equal(data.cachePending, false);
});
