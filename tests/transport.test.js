const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { setImmediate: settle } = require('node:timers/promises');

// Keep the actual transport, queue and retry loop. Only the network and the
// clock are replaced, so a burst of timeouts takes no wall-clock time.
const source = fs.readFileSync(require.resolve('../extension/background/transport.js'), 'utf8');
const success = { ok: true, json: async () => ({ choices: [{ message: { content: 'done' } }] }) };
const busy = seconds => ({ ok: false, status: 503, headers: { get: () => seconds } });
const service = { aiBase: 'https://example.invalid', aiKey: 'test-only', aiModel: 'test' };
function setup(respond, settings = async () => service, persistent = false) {
  let now = 1000;
  const timers = new Map(), calls = [], session = {};
  const context = {
    self: {}, AbortSignal, URL, TextDecoder, TextEncoder, crypto: globalThis.crypto, chrome: { storage: { session: {
      get: async key => ({ [key]: session[key] }), set: async values => Object.assign(session, values)
    } } },
    Verso: { modelParams: () => ({ model: 'test' }), serviceURL: url => new URL(url), defaults: {},
      settings, errorCode: status => status === 429 ? 'limited' : 'unavailable' },
    Date: { now: () => now, parse: Date.parse }, Math: Object.assign(Object.create(Math), { random: () => 0 }),
    setTimeout(fn, ms) { timers.set(fn, now + ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    fetch(url, init) {
      const name = JSON.parse(init.body).messages[0].content;
      calls.push(name);
      return respond(name, calls.length);
    }
  };
  if (persistent) context.chrome.storage.session.getBytesInUse = async () => 0;
  vm.runInNewContext(source, context);
  const transport = context.self.VersoTransport;
  const request = (name, options = {}, kind = 'page') =>
    transport.aiRequest([{ role: 'user', content: name }], { ...service, ...options }, kind);
  const probe = (name, config = service) => transport.testConnection(config, () => request(name, config, 'test'));
  async function advance(ms) {
    now += ms;
    for (const [fn, at] of [...timers]) if (at <= now && timers.delete(fn)) fn();
    await settle();
  }
  return { request, probe, advance, timers, calls, transport, session };
}

test('503 的短等待覆盖同一服务的所有网页，过载前发出的成功请求不能提前放宽并发', async () => {
  const old = Promise.withResolvers(), releases = [];
  const { request, advance, calls, transport } = setup((name, count) => {
    if (name === 'old') return old.promise;
    if (count === 2) return busy('2');
    if (name === 'cue') return success;
    return new Promise(resolve => releases.push(() => resolve(success)));
  });
  const jobs = [request('old'), request('retry')];
  await settle();
  jobs.push(request('prefetch', { prefetch: true }), request('visible1'), request('visible2'));
  await request('cue', {}, 'subtitle');
  await advance(1999);
  assert.deepEqual(calls, ['old', 'retry', 'cue']);
  await advance(1);
  old.resolve(success);
  await settle();
  assert.deepEqual(calls.slice(3), ['retry']);
  releases.shift()();
  await settle();
  assert.deepEqual(calls.slice(4), ['visible1', 'visible2']);
  releases.splice(0).forEach(release => release());
  await settle();
  assert.equal(calls.at(-1), 'prefetch');
  releases.shift()();
  await Promise.all(jobs);
  assert.deepEqual({ ...(await transport.health()).service.failures }, { unavailable: 1 });
});

test('同时释放名额和收到 503 时，刚被唤醒的排队任务也遵守新截止时间', async () => {
  const first = Promise.withResolvers(), second = Promise.withResolvers(), hold = Promise.withResolvers();
  const { request, calls, advance } = setup((name, count) => {
    if (count === 1) return first.promise;
    if (count === 2) return second.promise;
    return hold.promise;
  });
  const bad = assert.rejects(request('bad'), e => e.status === 400);
  const jobs = Array.from({ length: 15 }, (_, i) => request(String(i)));
  first.resolve({ ok: false, status: 400 });
  second.resolve(busy('2'));
  await bad;
  hold.resolve(success);
  await advance(1999);
  assert.equal(calls.length, 15);
  await advance(1);
  await Promise.all(jobs);
  assert.equal(calls.length, 17);
  assert.equal(calls.filter(name => name === '14').length, 1);
});

test('同批超时只保留一个等待计时器，恢复先放行一批，取消的请求不重发', async () => {
  const controller = new AbortController(), releases = [];
  const { request, advance, calls, timers, transport } = setup((name, count) => {
    if (count <= 4) throw new DOMException('Timed out', 'TimeoutError');
    return new Promise(resolve => releases.push(() => resolve(success)));
  });
  const jobs = ['a', 'b', 'c'].map(name => request(name));
  const cancelled = assert.rejects(request('leaving', { signal: controller.signal }), { name: 'AbortError' });
  await settle();
  assert.equal(timers.size, 1);
  controller.abort();
  await cancelled;
  await advance(799);
  assert.equal(calls.length, 4);
  await advance(1);
  assert.deepEqual(calls.slice(4), ['a']);
  releases.shift()();
  await settle();
  assert.deepEqual(calls.slice(5), ['b', 'c']);
  releases.splice(0).forEach(release => release());
  await Promise.all(jobs);
  assert.equal(timers.size, 0);
  assert.deepEqual({ ...(await transport.health()).service.failures }, { timeout: 4 });
});

test('网页队列已满时仍可使用预留字幕名额，未放行的任务不消耗请求预算', async () => {
  const hold = Promise.withResolvers(), budget = { remaining: 1 };
  const { request, calls } = setup(name => name === 'cue' ? success : hold.promise);
  const jobs = Array.from({ length: 15 + 128 }, (_, i) => request(String(i)));
  await assert.rejects(request('overflow', { budget }), error => error.status === 429);
  assert.equal(budget.remaining, 1);
  assert.equal(await request('cue', {}, 'subtitle'), 'done');
  assert.equal(calls.length, 16);
  assert.equal(calls.at(-1), 'cue');
  hold.resolve(success);
  await Promise.all(jobs);
  assert.equal(calls.length, jobs.length + 1);
});

test('网络失败、HTTP 故障与请求预算仍分别限制重试次数，长等待不自动重发', async () => {
  for (const [respond, delays, expected] of [
    [() => { throw new TypeError('offline'); }, [800, 1600], /网络/],
    [() => ({ ok: false, status: 408 }), [800, 1600, 3200], e => e.status === 408],
    [() => busy(null), [800, 1600, 3200], e => e.status === 503],
    [() => busy('25'), [], e => e.status === 503 && e.retryAfterMs === 25000]
  ]) {
    const { request, advance, timers, calls } = setup(respond);
    const result = assert.rejects(request('page'), expected);
    await settle();
    for (const delay of delays) await advance(delay);
    await result;
    assert.equal(calls.length, delays.length + 1);
    assert.equal(timers.size, 0);
  }
  const { request, advance, calls } = setup(() => busy('1'));
  const budget = { remaining: 1 };
  const capped = assert.rejects(request('page', { budget }), e => e.status === 429);
  await settle();
  await advance(1000);
  await capped;
  assert.equal(budget.remaining, 0);
  assert.deepEqual(calls, ['page']);
});

test('切换连接会清除旧等待，旧请求排队中或迟到的 503 均不再重发', async () => {
  const late = Promise.withResolvers();
  const { request, transport, calls, timers } = setup(name => {
    if (name === 'old') return late.promise;
    if (name === 'waiting') return busy('5');
    return success;
  });
  const old = assert.rejects(request('old'), /连接已变更/);
  const waiting = assert.rejects(request('waiting'), /连接已变更/);
  await settle();
  assert.equal(timers.size, 1);
  transport.aiGate.reset();
  assert.equal(timers.size, 0);
  late.resolve(busy('3'));
  await Promise.all([old, waiting]);
  assert.equal(await request('new'), 'done');
  assert.deepEqual(calls, ['old', 'waiting', 'new']);
  assert.deepEqual({ ...(await transport.health()).service.failures }, {});
});

test('清空密钥后，排队中的测速不能在解除网页限流时带旧密钥发出', async () => {
  const { request, probe, calls, transport } = setup(name => name === 'page'
    ? { ok: false, status: 429, headers: { get: () => '3' } } : success);
  const page = assert.rejects(request('page'), /连接已变更/);
  await settle();
  const queued = assert.rejects(probe('old'), /连接已变更/);
  assert.deepEqual(calls, ['page']);
  transport.aiGate.reset();
  await Promise.all([page, queued]);
  assert.deepEqual(calls, ['page']);
  assert.equal((await transport.health()).service.probe, '');
});

test('测速异步核对连接期间移除密钥，不放行原测速或写入新连接的诊断', async () => {
  const reading = Promise.withResolvers();
  let reads = 0;
  const { probe, calls, transport } = setup(name => name === 'first'
    ? { ok: false, status: 429, headers: { get: () => '60' } } : success,
    async () => ++reads === 1 ? service : reading.promise);
  await assert.rejects(probe('first'), e => e.status === 429 && e.retryAfterMs === 60000);
  const pending = assert.rejects(probe('old'), /连接已变更/);
  await settle();
  assert.equal(reads, 2);
  transport.aiGate.reset();
  reading.resolve({ ...service, aiKey: '' });
  await pending;
  assert.deepEqual(calls, ['first']);
  assert.equal((await transport.health()).service.probe, '');
});

test('服务未给 Retry-After 时，最后一次 429 仍返回网页队列的实际倒计时', async () => {
  const { request, advance, calls, transport } = setup(name => name === 'retry' ? { ok: false, status: 429 } : success);
  const rejected = assert.rejects(request('retry'), e => e.status === 429 && e.retryAfterMs === 6400);
  await settle();
  for (const delay of [800, 1600, 3200]) await advance(delay);
  await rejected;
  assert.equal((await transport.health()).service.until, 1000 + 800 + 1600 + 3200 + 6400);
  const next = request('next');
  await advance(6399);
  assert.equal(calls.length, 4);
  await advance(1);
  assert.equal(await next, 'done');
  assert.equal(calls.length, 5);
});

test('服务在 2xx 错误中报告有效用量时仍只记一次，错误详情不进入提示或账单', async () => {
  const { request, session, calls, transport } = setup(name => ({ ok: true, json: async () => ({
    error: { code: 'insufficient_quota', message: 'private error' },
    usage: name === 'charged' ? { total_tokens: 123, prompt_tokens: 100, completion_tokens: 23, extra: 'private field' } : undefined
  }) }));
  for (const name of ['charged', 'other']) {
    await assert.rejects(request(name, { repair: true }),
      e => e.serviceCode === 'payment' && e.status === 402 && !e.message.includes('private'));
    await assert.rejects(request('cue', {}, 'subtitle'), e => e.status === 402);
    await assert.rejects(request('blocked'), e => e.status === 402);
    const { service } = await transport.health();
    assert.equal(service.status, 402);
    assert.equal(service.recent, 'payment');
    assert.deepEqual({ ...service.failures }, { payment: calls.length });
    transport.resume();
  }
  assert.deepEqual(calls, ['charged', 'other']);
  const { byService, byPurpose, ...total } = session.versoUsage;
  assert.deepEqual(total, { requests: 1, tokens: 123, input: 100, output: 23 });
  assert.deepEqual({ ...byService.other }, total);
  assert.deepEqual({ ...byPurpose.repair }, total);
  assert.doesNotMatch(JSON.stringify(session), /private/);
});

test('429 仅在有限的 JSON 明确提示额度不足时中止重试，普通限流仍遵守期限', async () => {
  for (const mode of ['quota', 'rate', 'invalid', 'oversize', 'html']) {
    let reads = 0, cancelled = false;
    const { request, calls, transport, timers } = setup(() => ({
      ok: false, status: 429,
      headers: { get: name => ({
        'retry-after': '30',
        'content-type': mode === 'html' ? 'text/html' : 'application/json; charset=utf-8',
        'content-length': mode === 'oversize' ? '65536' : null
      })[name] },
      body: { async cancel() { cancelled = true; } },
      async json() {
        reads++;
        if (mode === 'invalid') throw new Error('private malformed response');
        return { error: { code: mode === 'rate' ? 'rate_limit_exceeded' : 'insufficient_quota', message: 'private' } };
      }
    }));
    const quota = mode === 'quota';
    await assert.rejects(request('page'), e => !e.message.includes('private') &&
      (quota ? e.status === 402 : e.status === 429 && e.retryAfterMs === 30000));
    await assert.rejects(request('follow'), e => e.status === (quota ? 402 : 429));
    const { service } = await transport.health();
    assert.equal(service.recent, quota ? 'payment' : 'limited');
    assert.doesNotMatch(JSON.stringify(service), /private/);
    assert.deepEqual(calls, ['page']);
    assert.equal(timers.size, 0);
    assert.equal(reads, ['oversize', 'html'].includes(mode) ? 0 : 1);
    if (reads === 0) assert.equal(cancelled, true);
  }
});

test('429 错误体按实际字节和时间设限，耗时计入原等待，明确的额度错误仍统计用量', async () => {
  const error = { code: 'insufficient_quota', message: 'private error' };
  const body = JSON.stringify({ error, usage: { total_tokens: 11 } });
  const response = new Response(body, { status: 429, headers: { 'content-type': 'application/problem+json' } });
  const quota = setup(() => response);
  await assert.rejects(quota.request('cue', {}, 'subtitle'), e => e.status === 402);
  assert.equal(quota.session.versoUsage.tokens, 11);
  assert.doesNotMatch(JSON.stringify(quota.session), /private/);
  assert.equal(quota.timers.size, 0);

  for (const mode of ['slow', 'oversize']) {
    let cancelled = false;
    const stream = new ReadableStream({
      start(controller) {
        // A syntactically valid prefix is insufficient when the body is incomplete.
        controller.enqueue(new TextEncoder().encode(body + (mode === 'oversize' ? ' '.repeat(16384) : '')));
      },
      cancel() { cancelled = true; }
    });
    const { request, calls, timers, advance } = setup((_, i) => i === 1 ? new Response(stream, {
      status: 429, headers: { 'retry-after': '2', 'content-type': 'application/json' }
    }) : success);
    const page = request('page');
    await settle();
    await advance(150);
    assert.equal(cancelled, true);
    await advance(1849);
    assert.deepEqual(calls, ['page']);
    await advance(1);
    assert.equal(await page, 'done');
    assert.deepEqual(calls, ['page', 'page']);
    assert.equal(timers.size, 0);
  }
});

test('429 同时报告额度不足和等待时间时保留两者，手动重试和测速也遵守原截止时间', async () => {
  for (const kind of ['page', 'subtitle', 'test']) {
    const { request, probe, advance, calls, session, transport } = setup((_, i) => i === 1
      ? Response.json({ error: { type: 'insufficient_quota', message: 'private response' }, usage: { total_tokens: 19 } },
        { status: 429, headers: { 'Retry-After': '30' } }) : success);
    const first = kind === 'test' ? probe('first') : request('first', {}, kind);
    await assert.rejects(first, e => e.status === 402 && e.serviceCode === 'payment' && e.retryAfterMs === 30000 &&
      !e.message.includes('private'));
    await advance(1000);
    transport.resume();
    const paused = e => e.status === 429 && e.retryAfterMs === 29000;
    await assert.rejects(probe('blocked probe'), paused);
    await assert.rejects(request('blocked cue', {}, 'subtitle'), paused);
    await assert.rejects(request('blocked page'), paused);
    const { service } = await transport.health();
    assert.equal(service.recent, 'payment');
    assert.equal(session.versoUsage.requests, 1);
    assert.equal(session.versoUsage.tokens, 19);
    assert.doesNotMatch(JSON.stringify([session, service]), /private/);
    assert.deepEqual(calls, ['first']);
    await advance(29000);
    assert.equal(await request('after'), 'done');
    assert.deepEqual(calls, ['first', 'after']);
  }
});

test('429 长等待从收到响应头开始，读取错误体期间不放行同一连接的新请求', async () => {
  for (const kind of ['page', 'subtitle', 'test']) {
    let end;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"error":{"code":"insufficient_quota"}}'));
        end = () => controller.close();
      }
    });
    const { request, probe, advance, calls, timers } = setup((_, i) => i === 1 ? new Response(stream, {
      status: 429, headers: { 'retry-after': '30', 'content-type': 'application/json' }
    }) : success);
    const first = kind === 'test' ? probe('first') : request('first', {}, kind);
    await settle();
    await advance(50);
    const paused = e => e.status === 429 && e.retryAfterMs === 29950;
    await assert.rejects(request('cue', {}, 'subtitle'), paused);
    await assert.rejects(request('page'), paused);
    await assert.rejects(probe('probe'), paused);
    assert.deepEqual(calls, ['first']);
    end();
    await assert.rejects(first, e => e.status === 402 && e.retryAfterMs === 29950);
    assert.equal(timers.size, 0);
  }
});

test('429 携带额度错误和长等待只限制当前测速草稿，未影响保存的连接', async () => {
  const { request, probe, transport, calls, session, advance } = setup((_, i) => i === 1
    ? Response.json({ error: { code: 'insufficient_quota' } }, { status: 429, headers: { 'retry-after': '30' } })
    : success);
  const draft = { ...service, aiKey: 'private-draft' };
  await assert.rejects(probe('draft', draft), e => e.status === 402 && e.retryAfterMs === 30000);
  await advance(1000);
  await assert.rejects(probe('blocked', draft), e => e.status === 429 && e.retryAfterMs === 29000);
  const info = await transport.health();
  assert.equal(info.service.testUntil, 0);
  assert.equal(info.service.probe, '');
  assert.doesNotMatch(JSON.stringify([info, session]), /private/);
  await probe('saved');
  await request('page');
  await request('cue', {}, 'subtitle');
  assert.deepEqual(calls, ['draft', 'saved', 'page', 'cue']);
});

test('读取 429 错误体期间取消网页，后台休眠前仍记录收到的长等待', async () => {
  const abort = new AbortController(), pending = Promise.withResolvers();
  const { request, session } = setup(() => ({
    ok: false, status: 429, json: () => pending.promise,
    headers: { get: name => ({ 'retry-after': '60', 'content-type': 'application/json' })[name] }
  }), undefined, true);
  const live = request('page', { signal: abort.signal });
  await settle();
  abort.abort();
  pending.reject(abort.signal.reason);
  await assert.rejects(live, e => e.name === 'AbortError');
  assert.equal(session.versoPause.until, 61000);
  assert.equal(session.versoPause.captions, 61000);
  assert.deepEqual({ ...session.versoPause.failures }, {});
});

test('更换连接后不重新启用旧 429 的等待时间或额度错误', async () => {
  for (const kind of ['page', 'test']) {
    const pending = Promise.withResolvers();
    const { request, probe, calls, transport } = setup((_, i) => i === 1
      ? { ok: false, status: 429, json: () => pending.promise,
        headers: { get: name => ({ 'retry-after': '30', 'content-type': 'application/json' })[name] } }
      : success);
    const first = kind === 'test' ? probe('first') : request('first');
    await settle();
    assert.equal((await transport.health()).service.until, 31000);
    transport.aiGate.reset();
    pending.resolve({ error: { code: 'insufficient_quota' } });
    await assert.rejects(first, e => e.status === 402);
    const { service } = await transport.health();
    assert.deepEqual([service.until, service.captions, service.testUntil, service.status], [0, 0, 0, 0]);
    assert.equal(service.recent, '');
    await request('new');
    assert.deepEqual(calls, ['first', 'new']);
  }
});

test('网页或字幕收到长等待时，自动请求与同一连接的测速都等到期，短等待仍区分优先级', async () => {
  for (const kind of ['subtitle', 'page']) {
    for (const status of [429, 503]) {
      const { request, probe, advance, calls, transport } = setup((_, i) => i === 1
        ? { ok: false, status, headers: { get: name => name === 'retry-after' ? '30' : null } } : success);
      await assert.rejects(request('first', {}, kind), e => e.status === status && e.retryAfterMs === 30000);
      await advance(22000);
      transport.resume();
      const paused = e => e.status === 429 && e.retryAfterMs === 8000;
      await assert.rejects(request('caption', {}, 'subtitle'), paused);
      await assert.rejects(request('preload', { prefetch: true }), paused);
      await assert.rejects(probe('probe'), paused);
      assert.deepEqual(calls, ['first']);
      const { service } = await transport.health();
      assert.deepEqual([service.until, service.captions, service.testUntil], [31000, 31000, 31000]);
      assert.deepEqual({ ...service.failures }, { [status === 429 ? 'limited' : 'unavailable']: 1 });
      await advance(8000);
      assert.equal(await probe('ok'), 'done');
      assert.equal(await request('new'), 'done');
    }
  }
  const { request, calls } = setup((_, i) => i === 1 ? { ok: false, status: 429, headers: { get: () => '2' } } : success);
  await assert.rejects(request('caption', {}, 'subtitle'), e => e.retryAfterMs === 2000);
  await assert.rejects(request('caption-again', {}, 'subtitle'), e => e.retryAfterMs === 2000);
  assert.equal(await request('page'), 'done');
  assert.deepEqual(calls, ['caption', 'page']);
});

test('已收到成功状态后读取超时只降低并发，不重放可能已计费的请求', async () => {
  const hold = Promise.withResolvers();
  const { request, calls, transport } = setup(name => name === 'slow'
    ? { ok: true, json: async () => { throw new DOMException('Timed out', 'TimeoutError'); } }
    : hold.promise);
  await assert.rejects(request('slow'), /超时/);
  assert.deepEqual(calls, ['slow']);
  const pages = Array.from({ length: 10 }, (_, i) => request(String(i)));
  await settle();
  assert.equal(calls.length, 1 + 8);
  hold.resolve(success);
  await Promise.all(pages);
  assert.equal(calls.length, 1 + 10);
  assert.deepEqual({ ...(await transport.health()).service.failures }, { timeout: 1 });
});
