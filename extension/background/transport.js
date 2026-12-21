// All outgoing translation traffic, concurrency control and reported usage.
(() => {
  let writes = Promise.resolve();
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

  function recordUsage(usage, group, purpose) {
    if (!Number.isSafeInteger(usage?.total_tokens) || usage.total_tokens <= 0) return;
    // Fixed buckets only. Never persist a custom hostname, model ID or provider payload.
    const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
    const add = (prev = {}) => ({
      requests: count(prev.requests) + 1,
      tokens: count(prev.tokens) + usage.total_tokens,
      input: count(prev.input) + count(usage.prompt_tokens),
      output: count(prev.output) + count(usage.completion_tokens)
    });
    writes = writes.then(async () => {
      const { versoUsage = {} } = await chrome.storage.session.get('versoUsage');
      const { byService, byPurpose, ...total } = versoUsage;
      const previous = total.tokens ? { previous: total } : {};
      const groups = byService || previous;
      const purposes = byPurpose || previous;
      await chrome.storage.session.set({ versoUsage: {
        ...add(total), byService: { ...groups, [group]: add(groups[group]) },
        byPurpose: { ...purposes, [purpose]: add(purposes[purpose]) }
      } });
    }).catch(() => {});
  }

  // 同一服务的网页共用一个限流窗口。字幕保留优先权，仍受服务总并发上限约束。
  function limiter(size) {
    let active = 0, nonCaptions = 0, capacity = size, successes = 0, resumeAt = 0, timer = 0;
    const waiting = new Set(), preloads = new Set(), captions = new Set();

    // Keep one slot for a cue that arrives after page work has already started.
    // Captions still count against the global ceiling and the 429 recovery window.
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

    return async (task, { kind, signal, prefetch, priority } = {}) => {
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
        const result = await task();
        if (kind === 'page' && result.status === 429) {
          resumeAt = Math.max(resumeAt, Date.now() + result.wait);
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
  }
  const aiGate = limiter(16);

  const sleep = (ms, signal) => new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const cancel = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    signal?.addEventListener('abort', cancel, { once: true });
  });

  async function fetchJSON(gate, url, init, label, options) {
    const { kind, signal } = options;
    const retry = kind === 'page';
    let delay = 800;
    const once = async () => {
      signal?.throwIfAborted();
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
        // Captions wait on the player clock, so pass the full server delay back.
        return { status: response.status, retryAfterMs, wait: retryAfterMs ? Math.min(retryAfterMs, 10000) : delay };
      }
      try { return { ok: true, data: await response.json() }; }
      catch (error) {
        signal?.throwIfAborted();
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
      if (!retry || !retryable || attempt >= 3) {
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
    const data = await fetchJSON(aiGate, `${config.aiBase}/chat/completions`, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: `Bearer ${config.aiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...params, temperature: 0.2, messages })
    }, 'AI 翻译', { kind, signal: config.signal, prefetch: config.prefetch, priority: config.priority });
    // 服务端错误详情可能回显凭据，不能把原始消息带到网页状态栏。
    if (data?.error) throw new Error('AI 服务返回错误，请在设置中检查连接和模型');
    const purpose = kind === 'subtitle' || kind === 'test' ? kind : config.repair ? 'repair' : config.prefetch ? 'prefetch' : 'page';
    recordUsage(data?.usage, usageGroup(config.aiBase, params.model), purpose);
    return data?.choices?.[0]?.message?.content || '';
  }

  self.VersoTransport = { aiGate, aiRequest };
})();
