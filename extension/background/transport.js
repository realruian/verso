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
      chrome.storage.session.set({ versoIssues: { ...issues } }).catch(() => { issues.session ||= 1; });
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
  const insufficientQuota = error => error?.code === 'insufficient_quota' || error?.type === 'insufficient_quota';
  function outcome(result) {
    if (result.ok) {
      const error = result.data?.error;
      const content = result.data?.choices?.[0]?.message?.content;
      if (!error) return typeof content === 'string' && content.trim() ? '' : 'incomplete';
      if (insufficientQuota(error)) return 'payment';
      if (['model_not_found', 'model_not_supported', 'unsupported_model'].includes(error.code)) return 'model';
      return 'unavailable';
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

  const maxWait = 10000;
  const retryable = status => status === 429 || status === 408 || status >= 500;

  function pauseService(current, until) {
    current.until = Math.max(current.until, until);
    current.captions = Math.max(current.captions, until);
  }

  // 同一服务的网页共用一个退避窗口。字幕保留优先权，仍受服务总并发上限约束。
  function limiter(size) {
    let active = 0, nonCaptions = 0, capacity = size, successes = 0;
    let generation = 0, resumeAt = 0, timer = 0;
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

    const gate = async (task, options = {}) => {
      const { kind, signal, prefetch, priority } = options;
      const current = connection;
      if (restore) await restore;
      signal?.throwIfAborted();
      const realtime = kind === 'subtitle';
      const available = realtime ? active < size : pageRoom() && !waiting.size && Date.now() >= resumeAt;
      // A full *queue* cannot consume the free slot reserved for a live cue.
      if (!available && waiting.size + preloads.size + captions.size >= (prefetch ? 80 : 128)) throw blocked(429, 1000);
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
        if (current !== connection) throw new Error('连接已变更');
        if (kind !== 'test' && current.status) throw blocked(current.status);
        const wait = Math.max(realtime ? current.captions : current.until, current.testUntil) - Date.now();
        if (kind !== 'test' && wait > 0) throw blocked(429, wait);
        // Another response can impose a pause between granting a queued
        // slot and resuming its promise. Release this claim in finally.
        if (kind === 'page' && (Date.now() < resumeAt || active > capacity)) return gate(task, options);
        const started = generation;
        const result = await task();
        if (current !== connection) return result;
        const failure = kind !== 'test' && outcome(result);
        if (failure === 'payment') current.status = 402;
        else if ([401, 403].includes(result.status) && kind !== 'test') current.status = result.status;
        if (result.status === 429 || result.retryAfterMs) {
          const until = result.until ?? Date.now() + result.wait;
          // A long, explicit delay applies to the same saved connection in
          // both directions. Short page waits still leave room for live cues.
          if (result.wait > maxWait || failure === 'payment') pauseService(current, until);
          else if (realtime) current.captions = Math.max(current.captions, until);
        }
        if (kind !== 'test') recordFailure(current, failure);
        if (kind === 'page' && (result.error || retryable(result.status))) {
          // Share the wait across tabs, including new work and prefetches.
          // Explicit throttling resumes with one request. Other transient
          // failures halve concurrency, down to one during a burst.
          if (result.wait > 0 && result.wait <= maxWait) resumeAt = Math.max(resumeAt, result.until ?? Date.now() + result.wait);
          capacity = result.status === 429 || result.retryAfterMs ? 1 : Math.max(1, Math.floor(capacity / 2));
          successes = 0;
          generation++;
        } else if (kind === 'page' && !failure && started === generation && capacity < size &&
                   Date.now() >= resumeAt && ++successes >= capacity) {
          // A delayed success from before the failure says nothing about recovery.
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
    gate.retryAt = () => Math.max(resumeAt, connection.until, connection.testUntil);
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

  // The headers can impose a wait before we know the outcome of the probe.
  // Never apply a draft's deadline or result to the saved connection.
  async function recordProbe(current, config, deadline, probe) {
    const saved = await savedProbe(config);
    if (current !== connection) return;
    if (saved) {
      if (probe) {
        current.probe = probe;
        current.recent = probe === 'ok' ? '' : probe;
      }
      current.testUntil = Math.max(deadline, current.testUntil > Date.now() ? current.testUntil : 0);
      remember();
    } else if (deadline && saved === false) {
      const id = await draftId(config);
      if (current === connection) draftPauses.set(id, Math.max(deadline, draftPauses.get(id) || 0));
    }
  }

  function testConnection(config, task) {
    const current = connection;
    return aiGate(async () => {
      // The gate has restored session deadlines. A local refusal must not
      // replace the last probe or clear its deadline before the next call.
      const now = Date.now();
      for (const [key, until] of draftPauses) if (until <= now) draftPauses.delete(key);
      if (Math.max(current.until, current.testUntil) > now || draftPauses.size) {
        const saved = await savedProbe(config);
        const until = saved !== false ? Math.max(current.until, current.testUntil)
          : draftPauses.size && draftPauses.get(await draftId(config));
        const wait = until - Date.now();
        // Settings or draft lookup can outlive the credentials of this probe.
        if (current !== connection) throw new Error('连接已变更');
        if (wait > 0) throw blocked(429, wait);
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
        await recordProbe(current, config, deadline, probe);
      }
    }, { kind: 'test', signal: config.signal });
  }

  async function readJSON(response, limit = 2 * 1024 * 1024, timeoutMs = 0) {
    if (Number(response.headers?.get('content-length')) > limit) throw new Error();
    if (!response.body?.getReader) return response.json();
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let bytes = 0, text = '', expired = false;
    const timer = timeoutMs && setTimeout(() => {
      expired = true;
      reader.cancel().catch(() => {});
    }, timeoutMs);
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (expired) throw new Error();
        if (done) return JSON.parse(text + decoder.decode());
        if ((bytes += value.byteLength) > limit) {
          reader.cancel().catch(() => {});
          throw new Error();
        }
        text += decoder.decode(value, { stream: true });
      }
    } finally { if (timer) clearTimeout(timer); }
  }

  async function fetchJSON(gate, url, init, label, options) {
    const { kind, signal } = options;
    const owner = connection, retry = kind === 'page';
    const networkRetries = 2, httpRetries = 3;
    const once = async attempt => {
      signal?.throwIfAborted();
      if (attempt && owner !== connection) throw new Error('连接已变更');
      if (options.budget) {
        if (options.budget.remaining <= 0) throw blocked(429);
        options.budget.remaining--;
      }
      const delay = 800 * 2 ** attempt;
      const timeout = AbortSignal.timeout(kind === 'subtitle' ? 6000 : 20000);
      let response;
      try {
        response = await fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      } catch (error) {
        signal?.throwIfAborted();
        return { error: timeout.aborted ? timeout.reason : error, wait: attempt < networkRetries ? delay : 0 };
      }
      if (!response.ok) {
        const header = String(response.headers?.get('retry-after') ?? '').trim();
        let retryAfterMs = 0;
        if (header) {
          const ms = /^\d+(?:\.\d+)?$/.test(header) ? Number(header) * 1000 : Date.parse?.(header) - Date.now();
          if (Number.isFinite(ms) && ms > 0) retryAfterMs = Math.ceil(ms);
        }
        const backoff = response.status === 429 || attempt < httpRetries;
        const wait = retryAfterMs || (backoff ? Math.ceil(delay * (1 + Math.random() * .2)) : 0);
        const until = Date.now() + wait;
        // Some compatible APIs report an exhausted balance as 429. Only
        // inspect a small JSON error envelope, within the existing wait.
        if (response.status === 429 && /^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(response.headers?.get('content-type'))) {
          // Do not leave a window for another page, cue or connection test
          // to send work while the 429 body is still arriving.
          let pause;
          if (retryAfterMs > maxWait && owner === connection) {
            if (kind === 'test') pause = recordProbe(owner, options.probe, until);
            else {
              pauseService(owner, until);
              remember(); // A page may close before the body can be classified.
            }
          }
          try {
            const [data] = await Promise.all([readJSON(response, 16 * 1024, Math.min(wait, 150)), pause]);
            if (insufficientQuota(data?.error)) return { status: 402, data, retryAfterMs, wait, until };
          } catch { signal?.throwIfAborted(); }
        }
        if (!response.body?.locked) response.body?.cancel?.().catch(() => {});
        if (kind === 'test' && response.status === 429) retryAfterMs = wait;
        return { status: response.status, retryAfterMs, wait, until };
      }
      try { return { ok: true, data: await readJSON(response) }; }
      catch (error) {
        signal?.throwIfAborted();
        // A 2xx body may already have been billed. Reduce concurrency on
        // timeout but never replay the request just to read the body again.
        if (timeout.aborted || error?.name === 'TimeoutError') {
          return { error: timeout.aborted ? timeout.reason : error, wait: 0 };
        }
        if (kind !== 'test') recordFailure(owner, 'incomplete');
        throw new Error(`${label}返回的数据格式有误`);
      }
    };
    for (let attempt = 0; ; attempt++) {
      // 测速在计时前已经排队。普通请求每次只占用一次网络往返的名额。
      const response = kind === 'test' ? await once(attempt) : await gate(() => once(attempt), options);
      // An explicit quota response may still contain reported usage.
      if (response.ok || (response.status === 402 && response.data)) return response;
      if ('error' in response) {
        if (retry && response.wait) continue;
        if (response.error?.name === 'TimeoutError') throw new Error(`${label}响应超时`);
        throw new Error(`${label}连接失败，请检查网络或代理`);
      }
      if (!retry || !retryable(response.status) || response.wait > maxWait || attempt >= httpRetries) {
        const { status } = response;
        // The page queue also backs off when the server omitted Retry-After.
        const remaining = response.retryAfterMs ? Math.max(0, response.until - Date.now()) : 0;
        const retryAfterMs = retry && status === 429 && owner === connection
          ? Math.max(remaining, gate.retryAt() - Date.now()) : remaining;
        const message = status === 429 ? `${label}请求过于频繁，请稍后重试` : status === 401 || status === 403
          ? `${label}拒绝访问（${status}），请检查密钥` : `${label}暂时不可用（${status}）`;
        throw Object.assign(new Error(message), { status, retryAfterMs });
      }
    }
  }

  async function aiRequest(messages, config, kind) {
    const params = Verso.modelParams(config.aiModel, config.aiBase);
    const body = JSON.stringify({ ...params, temperature: 0.2, messages });
    const bytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(body).length : body.length;
    if (bytes > 256 * 1024) throw new Error('请求格式超限');
    const { data, retryAfterMs, until } = await fetchJSON(aiGate, `${config.aiBase}/chat/completions`, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: `Bearer ${config.aiKey}`, 'Content-Type': 'application/json' },
      body
    }, 'AI 翻译', { kind, signal: config.signal, prefetch: config.prefetch, priority: config.priority, budget: config.budget,
      probe: kind === 'test' ? config : undefined });
    // Some compatible services report billable work alongside an error.
    if (!data?.error || data.usage) {
      const purpose = kind === 'subtitle' || kind === 'test' ? kind : config.repair ? 'repair' : config.prefetch ? 'prefetch' : 'page';
      const commit = recordUsage(data?.usage, usageGroup(config.aiBase, params.model), purpose);
      // Writes are serial. The newest commit includes every earlier batch
      // and repair for this job, even if different pages shared one write.
      if (commit && kind === 'page' && config.accounting) config.accounting.commit = commit;
      else await commit;
    }
    // 服务端错误详情可能回显凭据，不能把原始消息带到网页状态栏。
    if (data?.error) {
      const serviceCode = outcome({ ok: true, data });
      const error = serviceCode === 'payment' ? blocked(402, retryAfterMs ? until - Date.now() : 0)
        : new Error('AI 服务返回错误，请在设置中检查连接和模型');
      throw Object.assign(error, { serviceCode });
    }
    const text = data?.choices?.[0]?.message?.content;
    return typeof text === 'string' ? text : '';
  }

  self.VersoTransport = {
    aiGate, aiRequest, testConnection, diagnose, resetCache, diagnostics: () => ({ ...issues }),
    async health() {
      await restore;
      const service = snapshot();
      if (service.until > Date.now()) service.testUntil = Math.max(service.testUntil, service.until);
      service.until = aiGate.retryAt();
      service.captions = Math.max(service.captions, service.testUntil);
      return { ...issues, service };
    },
    resume() {
      connection.resumed = true;
      if (connection.status) { connection.status = 0; remember(); }
    }
  };
})();
