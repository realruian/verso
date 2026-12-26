(() => {
  let writes = Promise.resolve(), usageBatch;
  const issues = {};
  const issueKeys = ['partial', 'usage', 'unreported', 'session', 'disk', 'oversize', 'icon', 'page'];
  const failureKeys = ['auth401', 'auth403', 'payment', 'model', 'endpoint', 'limited', 'timeout', 'network', 'incomplete', 'unavailable'];
  function diagnose(key, amount = 1) {
    if (!issueKeys.includes(key) || !Number.isSafeInteger(amount) || amount <= 0) return;
    const before = issues[key] || 0;
    issues[key] = before + amount;
    if (chrome.storage.session?.getBytesInUse && (key === 'page' || !before || Math.floor(before / 20) !== Math.floor(issues[key] / 20))) {
      chrome.storage.session.set({ versoIssues: { ...issues } }).catch(() => { issues.session = 1; });
    }
  }
  function resetCache() {
    for (const key of ['disk', 'session', 'oversize']) delete issues[key];
    if (chrome.storage.session?.getBytesInUse) chrome.storage.session.set({ versoIssues: { ...issues } }).catch(() => diagnose('session'));
  }
  const newConnection = () => ({ until: 0, status: 0, captions: 0, recent: '', failures: {}, probe: '', testUntil: 0 });
  let connection = newConnection();
  // Only time, counters and fixed status codes survive worker suspension.
  const session = chrome.storage.session;
  const initial = connection;
  const restore = session?.getBytesInUse ? session.get(['versoPause', 'versoIssues']).then(data => {
    for (const key of issueKeys) {
      const value = data.versoIssues?.[key];
      if (Number.isSafeInteger(value) && value > 0) issues[key] = (issues[key] || 0) + value;
    }
    const pause = data.versoPause;
    if (!pause || initial !== connection) return;
    for (const key of ['until', 'captions', 'testUntil']) {
      if (Number.isSafeInteger(pause[key]) && pause[key] > Date.now()) initial[key] = pause[key];
    }
    if (!initial.resumed && [401, 402, 403].includes(pause.status)) initial.status = pause.status;
    if (failureKeys.includes(pause.recent)) initial.recent = pause.recent;
    if (pause.probe === 'ok' || failureKeys.includes(pause.probe)) initial.probe = pause.probe;
    for (const key of failureKeys) {
      const n = pause.failures?.[key];
      if (Number.isSafeInteger(n) && n > 0) initial.failures[key] = n;
    }
  }).catch(() => diagnose('session')) : null;
  function snapshot() {
    // Only counters, fixed status codes and deadlines may enter session storage.
    const { until, captions, status, recent, failures, probe, testUntil } = connection;
    return { until, captions, status, recent, failures: { ...failures }, probe, testUntil };
  }
  function remember() {
    if (!restore) return;
    session.set({ versoPause: snapshot() }).catch(() => diagnose('session'));
  }
  // Count actual exchanges with the saved service. Rejections in the local
  // queue, cancellations and tests of unsaved credentials are not exchanges.
  function outcome(result) {
    if (result.ok) {
      const error = result.data?.error;
      const content = result.data?.choices?.[0]?.message?.content;
      if (!error) return typeof content === 'string' && content.trim() ? '' : 'incomplete';
      if (['model_not_found', 'model_not_supported', 'unsupported_model'].includes(error.code)) return 'model';
      return error.code === 'insufficient_quota' ? 'payment' : 'unavailable';
    }
    if (result.error) return result.error.name === 'TimeoutError' ? 'timeout' : 'network';
    return ({ 400: 'model', 401: 'auth401', 402: 'payment', 403: 'auth403', 404: 'endpoint',
      408: 'timeout', 422: 'model', 429: 'limited', 504: 'timeout' })[result.status] || 'unavailable';
  }
  function recordFailure(current, code) {
    if (current !== connection || (!code && !current.recent)) return;
    if (code) current.failures[code] = (current.failures[code] || 0) + 1;
    current.recent = code;
    remember();
  }
  const draftPauses = new Map();
  function blocked(status, wait = 0) {
    return Object.assign(new Error(status === 429 ? '请求过于频繁' : 'AI 服务拒绝访问（' + status + '）'),
      { status, retryAfterMs: Math.max(0, wait) });
  }
  function usageGroup(base, model) {
    const url = Verso.serviceURL(base);
    if (url?.origin === Verso.defaults.aiBase) {
      if (model === 'deepseek-flash') return 'flash';
      if (model === 'deepseek-v4-pro') return 'pro';
      return 'deepseek';
    }
    if (url?.protocol === 'https:' && /(^|\.)aihubmix\.com$/.test(url.hostname)) return 'aihubmix';
    return 'other';
  }

  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
  function addUsage(prev = {}, item) {
    return {
      requests: count(prev.requests) + 1,
      tokens: count(prev.tokens) + item.tokens,
      input: count(prev.input) + item.input,
      output: count(prev.output) + item.output
    };
  }

  function recordUsage(usage, group, purpose) {
    if (!Number.isSafeInteger(usage?.total_tokens) || usage.total_tokens <= 0) return diagnose('unreported');
    // Join the current read until its snapshot arrives. All callers await the
    // commit, including the last one before a service worker goes idle.
    if (!usageBatch) {
      const batch = usageBatch = [];
      writes = writes.then(async () => {
        const { versoUsage = {} } = await chrome.storage.session.get('versoUsage');
        usageBatch = null;
        const { byService, byPurpose, ...prior } = versoUsage;
        const previous = prior.tokens ? { previous: prior } : {};
        const groups = { ...(byService || previous) }, purposes = { ...(byPurpose || previous) };
        let total = prior;
        for (const item of batch) {
          total = addUsage(total, item);
          groups[item.group] = addUsage(groups[item.group], item);
          purposes[item.purpose] = addUsage(purposes[item.purpose], item);
        }
        await chrome.storage.session.set({ versoUsage: { ...total, byService: groups, byPurpose: purposes } });
      }).catch(() => {
        if (usageBatch === batch) usageBatch = null;
        diagnose('usage', batch.length);
      });
    }
    // Fixed buckets only. Never retain a custom hostname, model ID or provider payload.
    usageBatch.push({ group, purpose, tokens: usage.total_tokens,
      input: count(usage.prompt_tokens), output: count(usage.completion_tokens) });
    return writes;
  }

  // 同一服务的网页共用一个限流窗口。字幕保留优先权，仍受服务总并发上限约束。
  function limiter(size) {
    let active = 0, nonCaptions = 0, capacity = size, successes = 0, resumeAt = 0, timer = 0;
    const waiting = new Set(), preloads = new Set(), captions = new Set();

    // Keep one slot for a cue that arrives after page work has already started.
    const pageRoom = () => active < capacity && nonCaptions < size - 1;
    function drain() {
      for (const resume of captions) {
        if (active >= size) break;
        resume();
      }
      if (!waiting.size && !preloads.size) {
        if (timer) clearTimeout(timer);
        timer = 0;
        return;
      }
      const remaining = resumeAt - Date.now();
      if (remaining > 0) {
        if (!timer) timer = setTimeout(() => { timer = 0; drain(); }, remaining);
        return;
      }
      for (const queue of [waiting, preloads]) {
        for (const resume of queue) {
          if (!pageRoom()) return;
          resume();
        }
      }
    }

    const gate = async (task, { kind, signal, prefetch, priority } = {}) => {
      const current = connection;
      if (restore) await restore;
      if (waiting.size + preloads.size + captions.size >= (prefetch ? 80 : 128)) throw blocked(429, 1000);
      signal?.throwIfAborted();
      const realtime = kind === 'subtitle';
      const available = realtime ? active < size : pageRoom() && !waiting.size && Date.now() >= resumeAt;
      const claim = () => {
        active++;
        if (!realtime) nonCaptions++;
      };
      if (available) claim();
      else await new Promise((resolve, reject) => {
        let queue = realtime ? captions : prefetch && !priority?.visible ? preloads : waiting;
        const promote = () => {
          preloads.delete(resume);
          priority.listeners.delete(promote);
          queue = waiting;
          queue.add(resume);
          drain();
        };
        const remove = () => {
          queue.delete(resume);
          priority?.listeners.delete(promote);
          signal?.removeEventListener('abort', cancel);
        };
        const resume = () => {
          remove();
          claim();
          resolve();
        };
        const cancel = () => {
          remove();
          drain();
          reject(signal.reason);
        };
        queue.add(resume);
        if (queue === preloads) priority?.listeners.add(promote);
        signal?.addEventListener('abort', cancel, { once: true });
        drain();
      });
      try {
        signal?.throwIfAborted();
        if (current !== connection && kind !== 'test') throw new Error('连接已变更');
        if (kind !== 'test' && current.status) throw blocked(current.status);
        const wait = Math.max(realtime ? current.captions : current.until, current.testUntil) - Date.now();
        if (kind !== 'test' && wait > 0) throw blocked(429, wait);
        const result = await task();
        if (current !== connection) return result;
        if ([401, 402, 403].includes(result.status) && kind !== 'test') current.status = result.status;
        if (result.status === 429 || result.retryAfterMs) {
          const until = Date.now() + result.wait;
          if (realtime || result.wait > 10000) current.captions = Math.max(current.captions, until);
          if (!realtime && result.wait > 10000) current.until = Math.max(current.until, until);
        }
        if (kind !== 'test') recordFailure(current, outcome(result));
        if (kind === 'page' && result.status === 429) {
          if (result.wait <= 10000) resumeAt = Math.max(resumeAt, Date.now() + result.wait);
          capacity = 1;
          successes = 0;
        } else if (kind === 'page' && result.ok && capacity < size &&
                   Date.now() >= resumeAt && ++successes >= capacity) {
          capacity = Math.min(size, capacity * 2);
          successes = 0;
        }
        return result;
      } finally {
        active--;
        if (!realtime) nonCaptions--;
        drain();
      }
    };
    gate.retryAt = () => resumeAt;
    gate.reset = () => {
      connection = newConnection();
      draftPauses.clear();
      remember();
      if (timer) clearTimeout(timer);
      timer = resumeAt = successes = 0;
      capacity = size;
      drain();
    };
    return gate;
  }
  const aiGate = limiter(16);

  async function savedProbe(config) {
    const saved = await Verso.settings('connection').catch(() => null);
    return saved && !saved.invalidConnection && saved.aiKey.trim() === config.aiKey &&
      Verso.serviceURL(saved.aiBase)?.href.replace(/\/+$/, '') === config.aiBase &&
      Verso.modelParams(saved.aiModel, saved.aiBase).model === Verso.modelParams(config.aiModel, config.aiBase).model;
  }

  // Drafts on the same host can use different accounts or models. Keep only
  // an in-memory digest for rate-limited drafts, never their credentials.
  async function draftId(config) {
    const model = Verso.modelParams(config.aiModel, config.aiBase).model;
    const bytes = new TextEncoder().encode(JSON.stringify([config.aiBase, model, config.aiKey]));
    return String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
  }

  function testConnection(config, task) {
    const current = connection;
    return aiGate(async () => {
      // The gate has restored session deadlines. A local refusal must not
      // replace the last probe or clear its deadline before the next call.
      const now = Date.now();
      for (const [key, until] of draftPauses) if (until <= now) draftPauses.delete(key);
      if (current.testUntil > now || draftPauses.size) {
        const saved = await savedProbe(config);
        const until = saved !== false ? current.testUntil : draftPauses.size && draftPauses.get(await draftId(config));
        const wait = until - Date.now();
        if (current === connection && wait > 0) throw blocked(429, wait);
      }
      let probe = 'ok', deadline = 0;
      try {
        return await task();
      } catch (error) {
        const code = error.serviceCode || Verso.errorCode(error.status || error.message);
        probe = failureKeys.includes(code) ? code : 'unavailable';
        if (error.retryAfterMs > 0) deadline = Date.now() + error.retryAfterMs;
        throw error;
      } finally {
        // Record the outcome before releasing this slot to the next waiter.
        const saved = await savedProbe(config);
        if (current === connection && saved) {
          current.probe = probe;
          current.recent = probe === 'ok' ? '' : probe;
          current.testUntil = Math.max(deadline, current.testUntil > Date.now() ? current.testUntil : 0);
          remember();
        } else if (current === connection && deadline && saved === false) {
          const id = await draftId(config);
          if (current === connection) draftPauses.set(id, Math.max(deadline, draftPauses.get(id) || 0));
        }
      }
    }, { kind: 'test', signal: config.signal });
  }

  const sleep = (ms, signal) => new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const cancel = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    signal?.addEventListener('abort', cancel, { once: true });
  });

  async function readJSON(response) {
    const limit = 2 * 1024 * 1024;
    if (Number(response.headers?.get('content-length')) > limit) throw new Error();
    if (!response.body?.getReader) return response.json();
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let bytes = 0, text = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      if ((bytes += value.byteLength) > limit) {
        await reader.cancel();
        throw new Error();
      }
      text += decoder.decode(value, { stream: true });
    }
  }

  async function fetchJSON(gate, url, init, label, options) {
    const { kind, signal } = options;
    const retry = kind === 'page';
    let delay = 800;
    const once = async () => {
      signal?.throwIfAborted();
      if (options.budget && --options.budget.remaining < 0) throw blocked(429);
      const active = connection;
      let response;
      try {
        const timeout = AbortSignal.timeout(kind === 'subtitle' ? 6000 : 20000);
        response = await fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      } catch (error) {
        signal?.throwIfAborted();
        return { error };
      }
      if (!response.ok) {
        const header = String(response.headers?.get('retry-after') ?? '').trim();
        let retryAfterMs = 0;
        if (header) {
          const ms = /^\d+(?:\.\d+)?$/.test(header) ? Number(header) * 1000 : Date.parse?.(header) - Date.now();
          if (Number.isFinite(ms) && ms > 0) retryAfterMs = Math.ceil(ms);
        }
        response.body?.cancel?.().catch(() => {});
        const wait = retryAfterMs || Math.ceil(delay * (1 + Math.random() * .2));
        if (kind === 'test' && response.status === 429) retryAfterMs = wait;
        return { status: response.status, retryAfterMs, wait };
      }
      try { return { ok: true, data: await readJSON(response) }; }
      catch (error) {
        signal?.throwIfAborted();
        if (kind !== 'test') recordFailure(active, error?.name === 'TimeoutError' ? 'timeout' : 'incomplete');
        if (error?.name === 'TimeoutError') throw new Error(`${label}响应超时`);
        throw new Error(`${label}返回的数据格式有误`);
      }
    };
    for (let attempt = 0; ; attempt++) {
      // 测速在计时前已经排队。普通请求每次只占用一次网络往返的名额。
      const response = kind === 'test' ? await once() : await gate(once, options);
      if (response.ok) return response.data;
      if ('error' in response) {
        const { error } = response;
        if (!retry || attempt >= 2) {
          if (error?.name === 'TimeoutError') throw new Error(`${label}响应超时`);
          throw new Error(`${label}连接失败，请检查网络或代理`);
        }
        await sleep(delay, signal);
        delay *= 2;
        continue;
      }
      const retryable = response.status === 429 || response.status === 408 || response.status >= 500;
      if (!retry || !retryable || response.wait > 10000 || attempt >= 3) {
        const { status, retryAfterMs } = response;
        const message = status === 429 ? `${label}请求过于频繁，请稍后重试` : status === 401 || status === 403
          ? `${label}拒绝访问（${status}），请检查密钥` : `${label}暂时不可用（${status}）`;
        throw Object.assign(new Error(message), { status, retryAfterMs });
      }
      if (response.status !== 429) await sleep(response.wait, signal);
      delay *= 2;
    }
  }

  async function aiRequest(messages, config, kind) {
    const params = Verso.modelParams(config.aiModel, config.aiBase);
    const body = JSON.stringify({ ...params, temperature: 0.2, messages });
    const bytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(body).length : body.length;
    if (bytes > 256 * 1024) throw new Error('请求格式超限');
    const data = await fetchJSON(aiGate, `${config.aiBase}/chat/completions`, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: `Bearer ${config.aiKey}`, 'Content-Type': 'application/json' },
      body
    }, 'AI 翻译', { kind, signal: config.signal, prefetch: config.prefetch, priority: config.priority, budget: config.budget });
    // 服务端错误详情可能回显凭据，不能把原始消息带到网页状态栏。
    if (data?.error) throw Object.assign(new Error('AI 服务返回错误，请在设置中检查连接和模型'),
      { serviceCode: outcome({ ok: true, data }) });
    const purpose = kind === 'subtitle' || kind === 'test' ? kind : config.repair ? 'repair' : config.prefetch ? 'prefetch' : 'page';
    await recordUsage(data?.usage, usageGroup(config.aiBase, params.model), purpose);
    const text = data?.choices?.[0]?.message?.content;
    return typeof text === 'string' ? text : '';
  }

  self.VersoTransport = {
    aiGate, aiRequest, testConnection, diagnose, resetCache, diagnostics: () => ({ ...issues }),
    async health() {
      await restore;
      const service = snapshot();
      service.until = Math.max(service.until, aiGate.retryAt(), service.testUntil);
      service.captions = Math.max(service.captions, service.testUntil);
      return { ...issues, service };
    },
    resume() {
      connection.resumed = true;
      if (connection.status) { connection.status = 0; remember(); }
    }
  };
})();
