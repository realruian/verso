// Diagnostics are a local snapshot. Opening this panel must never probe a provider.
optionsReady.then(ready => {
  if (!ready) return;
  const panel = $('#diagnostics'), health = $('#health'), action = $('#diagnostics-action');
  const reveal = $('#diagnostics-reveal'), preview = $('#diagnostics-preview');
  const report = $('#diagnostics-report'), text = $('#diagnostics-text');
  const copy = $('#diagnostics-copy'), feedback = $('#diagnostics-feedback');
  const failures = {
    auth401: '密钥被拒绝（401）', auth403: '访问被拒绝（403）', payment: '检查账户额度',
    model: '检查模型兼容性', endpoint: '检查接口地址', limited: '请求受限',
    timeout: '服务超时', network: '网络连接失败', incomplete: '响应格式异常', unavailable: '服务异常'
  };
  const issues = {
    page: '网页连接中断', partial: '分段显示中断，已等待整批结果', usage: '用量记录不完整',
    unreported: '服务未报告用量', disk: '缓存读写受限，请重试清除', session: '会话存储受限',
    oversize: '超长译文未写入磁盘', icon: '图标更新失败'
  };
  const count = value => Number.isSafeInteger(value) && value > 0 ? value : 0;
  const totals = (labels, values) => Object.entries(labels)
    .filter(([key]) => count(values?.[key]))
    .map(([key, label]) => tr(label) + ' × ' + values[key].toLocaleString(Verso.locale())).join(' · ');
  let data, timer, request = 0, profileRequest = 0, revealed = false, snapshot = '';

  // Show the saved destination, including provider aliases, never a model draft.
  // Private identifiers are visible only on demand and never used in a report.
  function profile(local) {
    const url = Verso.serviceURL(endpoint);
    const id = Verso.validModel(committed.aiModel) && Verso.modelParams(committed.aiModel, endpoint).model;
    const host = url?.host;
    const knownHost = url?.origin === Verso.defaults.aiBase || url?.origin === 'https://aihubmix.com';
    const knownModel = id === 'deepseek-v4.1-flash' || Verso.models.some(item => item.id === id);
    const key = local?.aiKey?.trim().toLowerCase();
    const safe = value => local && !local.invalidConnection && (!key || !value.toLowerCase().includes(key)) &&
      !/^(?:sk-|bearer\s)|:\/\/|[?#@\u202a-\u202e\u2066-\u2069]/i.test(value);
    $('#diagnostics-host').textContent = !host ? tr('地址无效')
      : knownHost || safe(host) ? host : tr('自定义域名（已隐藏）');
    $('#diagnostics-model').textContent = !id ? tr('模型无效')
      : knownModel || safe(id) ? id : tr('自定义模型（已隐藏）');
    revealed = !!local;
    reveal.hidden = (!host || knownHost) && (!id || knownModel);
    reveal.setAttribute('aria-pressed', String(revealed));
    reveal.textContent = tr(revealed ? '隐藏本机详情' : '显示本机详情');
  }
  reveal.addEventListener('click', async () => {
    const run = ++profileRequest;
    if (revealed) return profile();
    const local = await Verso.settings('connection').catch(() => null);
    if (run !== profileRequest || !panel.open || document.hidden) return;
    if (!local || Verso.serviceURL(local.aiBase)?.origin !== endpoint || local.aiModel !== committed.aiModel) {
      reveal.textContent = tr('读取失败，请重试');
      return;
    }
    profile(local);
  });

  function waits(service) {
    const until = count(service.until), captions = count(service.captions), now = Date.now();
    const deadlines = until === captions ? [['网页和字幕', until]] : [['网页', until], ['字幕', captions]];
    if (count(service.testUntil)) deadlines.push(['连接测试', service.testUntil]);
    return deadlines.filter(([, end]) => end > now && end <= 8640000000000000).map(([scope, end]) => {
      const time = new Date(end).toLocaleString(Verso.locale(), {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit'
      });
      const { countdown, nextTick } = Verso.problem('limited', end);
      return { line: [tr(scope), time, countdown].join(' · '), nextTick, scope: tr(scope), seconds: Math.ceil((end - now) / 1000) };
    });
  }

  function diagnosis(service, waiting) {
    if (!data) return ['诊断暂不可用', '未能读取本机记录，请重试。', 'retry'];
    if (!data.protected) return ['请求已停止', '无法保护本地存储，已停止发送。', 'retry'];
    if (!endpoint) return ['地址无效', Verso.problem('endpoint').message];
    if (!Verso.validModel(committed.aiModel)) return ['模型无效', '请填写有效的模型 ID', 'model'];
    if (incompatible(committed.aiModel)) {
      return ['检查模型兼容性', '当前模型与官方地址不兼容，请调整模型。', 'model'];
    }
    if (!configured) return ['未配置密钥', Verso.problem('key').message];
    const blocked = [401, 402, 403].includes(service.status) && Verso.errorCode(service.status);
    const code = service.recent;
    if (blocked && service.probe === 'ok' && !code) {
      return ['可以重试', '当前连接测试通过，请回到网页重试翻译。', 'manage', true];
    }
    if (blocked && (!code || code !== service.probe)) return [failures[blocked], Verso.problem(blocked).message];
    if (waiting) return [code === 'limited' ? '请求受限' : '等待重试', '请等到下方时间再重试，避免重复请求。'];
    if (code === 'limited') return ['可以重试', '等待结束，可以重试。', 'manage', true];
    if (Object.hasOwn(failures, code)) {
      const advice = code === 'payment' ? '请检查服务商的余额和用量上限，或切换服务。' : Verso.problem(code).message;
      return [failures[code], advice, code === 'model' ? 'model' : 'manage'];
    }
    if (count(data.page)) return ['曾有网页失联', '若网页仍无响应，请先保存未提交的内容，再刷新网页并重新翻译。'];
    if (count(data.disk)) return ['缓存读写受限', '请在高级设置中重试清除磁盘缓存。', 'cache'];
    return [totals(failures, service.failures) || Object.hasOwn(failures, service.probe) ? '有历史失败记录' : '暂无失败记录',
      '仅记录本次会话中当前连接的情况。记录不代表实时连通性。', 'manage', true];
  }

  function line(selector, value) {
    const node = $(selector);
    node.hidden = !value;
    if (node.textContent !== value) node.textContent = value;
  }
  function render() {
    clearTimeout(timer);
    const service = data?.service || {};
    const waiting = waits(service);
    const [title, advice, next = 'manage', quiet] = diagnosis(service, waiting.length);
    const probe = service.probe === 'ok' ? '测试通过' : Object.hasOwn(failures, service.probe) && failures[service.probe];
    const failed = totals(failures, service.failures), events = totals(issues, data);
    const lastTest = probe && tr('上次连接测试') + ' · ' + tr(probe);
    const counts = failed && tr('网页和字幕失败请求（含重试）') + ' · ' + failed;
    const other = events && tr('本次会话的其他记录') + ' · ' + events;
    line('#health', tr(title));
    health.classList.toggle('error', !quiet && !!data && (data.protected === false || configured));
    line('#diagnostics-advice', tr(advice));
    line('#diagnostics-wait', waiting.map(item => item.line).join('\n'));
    line('#diagnostics-probe', lastTest || '');
    line('#diagnostics-failures', counts);
    line('#diagnostics-issues', other);
    action.dataset.next = next;
    action.textContent = tr(({ retry: '重新读取', model: '选择模型', cache: '查看缓存设置', manage: configured ? '管理连接' : '配置连接' })[next]);
    action.setAttribute('aria-haspopup', next === 'manage' ? 'dialog' : 'false');
    if (waiting.length && !document.hidden) {
      const delay = Math.min(...waiting.map(item => panel.open ? item.nextTick : item.seconds * 1000));
      timer = setTimeout(render, Math.min(delay, 2147483647));
    }
    // Build the shareable fields separately from all DOM text and private values.
    return [tr(title), ...waiting.map(item => tr('{scope}等待 {n} 秒', { scope: item.scope, n: item.seconds })),
      lastTest, counts, other].filter(Boolean);
  }

  async function refresh() {
    const run = ++request;
    const result = await command({ type: 'VERSO_DIAGNOSTICS' }, 5000).catch(() => null);
    if (run !== request) return;
    data = typeof result?.protected === 'boolean' ? result : null;
    render();
  }
  action.addEventListener('click', () => {
    switch (action.dataset.next) {
      case 'retry': return refresh();
      case 'model': return $('#model-options').focus();
      case 'cache':
        $('#cache-panel').open = true;
        return $('#clear-cache').focus();
      default: $('#manage').click();
    }
  });
  function closeReport() {
    snapshot = text.value = feedback.textContent = '';
    report.hidden = true;
    preview.textContent = tr('预览脱敏报告');
    preview.setAttribute('aria-expanded', 'false');
  }
  preview.addEventListener('click', () => {
    if (!report.hidden) return closeReport();
    const version = chrome.runtime.getManifest().version;
    const heading = 'Verso' + (/^\d{1,5}(?:\.\d{1,5}){0,3}$/.test(version) ? ' ' + version : '');
    snapshot = text.value = [heading + ' · ' + tr('脱敏诊断报告'), ...render()].join('\n');
    report.hidden = false;
    preview.textContent = tr('收起报告');
    preview.setAttribute('aria-expanded', 'true');
    text.focus();
  });
  copy.addEventListener('click', async () => {
    if (!panel.open || report.hidden || !snapshot || copy.disabled) return;
    if (text.value !== snapshot) {
      text.value = snapshot;
      feedback.textContent = tr('请核对预览后再复制。');
      return;
    }
    const value = snapshot, focused = document.activeElement === copy;
    copy.disabled = true;
    try {
      await navigator.clipboard.writeText(value);
      if (snapshot === value) feedback.textContent = tr('已复制报告');
    } catch {
      if (snapshot === value) {
        text.focus();
        text.select();
        feedback.textContent = tr('无法访问剪贴板，已选中报告，请手动复制。');
      }
    } finally {
      copy.disabled = false;
      if (focused && !report.hidden && document.activeElement === document.body) copy.focus({ preventScroll: true });
    }
  });

  function hideDetails() {
    profileRequest++;
    profile();
  }
  globalThis.addEventListener?.('hashchange', hideDetails);
  panel.addEventListener('toggle', () => {
    if (panel.open) refresh();
    else { hideDetails(); closeReport(); render(); }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hideDetails(); clearTimeout(timer); }
    else refresh();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.aiModel || changes.aiBase || changes.aiKey)) {
      hideDetails();
      closeReport();
      refresh();
    } else if (area === 'session' && (changes.versoPause || changes.versoIssues)) refresh();
  });
  profile();
  refresh();
});
