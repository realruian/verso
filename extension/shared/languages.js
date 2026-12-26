(function (root) {
  // Reinjecting a content script into the same document must preserve its translations.
  if (root.Verso?.addMessages && root.__verso?.alive?.(chrome.runtime.getManifest().version)) return;

  const messages = new Map();
  const addMessages = entries => {
    for (const [source, en] of Object.entries(entries)) messages.set(source, en);
  };
  let locale;
  function setLocale(value) {
    const language = value === 'en' || value === 'zh-CN' ? value : chrome.i18n?.getUILanguage?.() || 'zh-CN';
    locale = /^en\b/i.test(language) ? 'en' : 'zh-CN';
  }
  setLocale('auto');
  function t(source, params) {
    const text = locale === 'en' ? messages.get(source) ?? source : source;
    if (!params) return text;
    return text.replace(/\{(\w+)\}/g, (token, key) => Object.hasOwn(params, key) ? String(params[key]) : token);
  }

  const untranslatedPage = '网页内容未能翻译，请重试';
  // Only emit known, actionable messages. Never echo provider payloads or URLs to a page.
  const problems = {
    review: ['', '有译文与原文相同。可选中段落，在弹窗中重译。', 'Some text is unchanged. Select a paragraph and retry it from the popup.'],
    noSelection: ['', '请重新选中同一段内的文字。', 'Select text within one paragraph again.'],
    subtitleSave: ['retry', '本页字幕已停用，未能保存字幕偏好。下次可能仍开启，请重试。', 'Captions stopped here. Saving failed. Retry to keep them off next time.'],
    apply: ['retry', '偏好已保存，当前页未能应用，请重试。', 'Saved, but could not apply to this page. Retry.'],
    noRetry: ['retry', '未找到可重试的段落，请重新翻译。', 'No matching sections to retry. Translate again.'],
    storage: ['services', '请检查扩展存储和连接配置后重试。', 'Check extension storage and connection settings.'],
    store: ['', '浏览器不允许扩展翻译商店页面。', 'The browser blocks extensions on store pages.'],
    browser: ['', '浏览器内部页面无法翻译，请打开普通网页。', 'Open a web page to translate it. Browser pages are restricted.'],
    file: ['access', '请在扩展详情中开启「允许访问文件网址」。', 'Turn on “Allow access to file URLs” in the extension details.'],
    pdf: ['', '暂不支持翻译 PDF，请打开网页版。', 'PDF translation is unavailable. Open the web version instead.'],
    captions: ['', '没有可用的字幕，请先打开播放器字幕。', 'No captions found. Turn on captions in the player.'],
    reload: ['reload', '网页与扩展的连接已中断，请刷新页面。', 'The page lost its connection to Verso. Reload the page.'],
    auth401: ['services', `AI 服务拒绝访问（401），请检查密钥和模型权限。`, `Access denied (401). Check your API key and model access.`],
    auth403: ['services', `AI 服务拒绝访问（403），请检查密钥和模型权限。`, `Access denied (403). Check your API key and model access.`],
    key: ['services', '还未配置 AI 密钥，请在「翻译服务」中填写。', 'Add an API key in Services.'],
    endpoint: ['services', '请检查服务地址、模型 ID 和站点访问权限。', 'Check the endpoint, model ID and site permissions.'],
    payment: ['services', '可用额度不足，请检查服务商的账户余额或用量上限。', 'Insufficient quota. Check your provider balance or usage limit.'],
    model: ['services', '服务拒绝了请求，请检查模型 ID 和服务地址。', 'The request was rejected. Check your model ID and endpoint.'],
    limited: ['retry', '请求过于频繁，请稍后重试。', 'Rate limit reached. Wait a moment and retry.'],
    timeout: ['retry', '服务响应超时，请检查网络后重试。', 'The request timed out. Check your connection and retry.'],
    network: ['retry', '无法连接翻译服务，请检查网络或代理后重试。', 'Cannot reach the translation service. Check your network or proxy and retry.'],
    untranslated: ['retry', '已保留原文，可单独重试。', 'The original text is still visible. Retry just the missing sections.'],
    incomplete: ['retry', '服务返回的译文不完整，请重试或切换服务。', 'The response was incomplete. Retry or switch services.'],
    unavailable: ['retry', '翻译服务暂时不可用，请稍后重试。', 'The translation service is unavailable. Try again later.'],
    unknown: ['retry', '翻译未完成，请重试或检查翻译服务。', 'Translation failed. Retry or check your translation service.']
  };
  function errorCode(raw) {
    const text = String(raw || '');
    if (/未能保存字幕/.test(text)) return 'subtitleSave';
    if (/偏好已保存/.test(text)) return 'apply';
    if (/未找到可重试/.test(text)) return 'noRetry';
    if (/存储|配置异常/.test(text)) return 'storage';
    if (Object.hasOwn(problems, text)) return text;
    if (/扩展商店/.test(text)) return 'store';
    if (/浏览器内部|没有可翻译的页面/.test(text)) return 'browser';
    if (/文件网址/.test(text)) return 'file';
    if (/PDF/i.test(text)) return 'pdf';
    if (/字幕为空/.test(text)) return 'captions';
    if (/无法访问此页面|刷新|context invalidated|Receiving end|message (port|channel)|Could not establish/i.test(text)) {
      return 'reload';
    }
    if (/401|403/.test(text)) {
      const code = text.includes('401') ? 401 : 403;
      return 'auth' + code;
    }
    if (/API Key|密钥/i.test(text)) return 'key';
    if (/地址|权限|HTTPS|404/i.test(text)) return 'endpoint';
    if (/402/.test(text)) return 'payment';
    if (/模型|400|422/.test(text)) return 'model';
    if (/频繁|429/.test(text)) return 'limited';
    if (/超时|408|504|timeout/i.test(text)) return 'timeout';
    if (/连接失败|网络|连接中断|fetch/i.test(text)) return 'network';
    if (text.includes(untranslatedPage)) return 'untranslated';
    if (/格式|条数|空白|完整译文|漏译/.test(text)) return 'incomplete';
    if (/暂时不可用/.test(text)) return 'unavailable';
    return 'unknown';
  }

  function problem(raw, retryAt) {
    const code = errorCode(raw);
    const [action, zh, en] = problems[code];
    if (code === 'limited' && Number.isSafeInteger(retryAt) && retryAt > 0) {
      const remaining = retryAt - Date.now();
      if (remaining <= 0) return { action, message: locale === 'en' ? 'You can retry now.' : '等待结束，可以重试。' };
      // Keep the live region stable. Only the disabled button counts down.
      const minutes = remaining > 60000;
      const unit = minutes ? 60000 : 1000;
      const n = Math.ceil(remaining / unit);
      const countdown = locale === 'en' ? 'Retry in ' + n + (minutes ? ' min' : ' s')
        : n + (minutes ? ' 分钟后重试' : ' 秒后重试');
      return { action, message: locale === 'en' ? 'Rate limit reached.' : '请求过于频繁。', countdown,
        nextTick: remaining - (n - 1) * unit };
    }
    return { message: locale === 'en' ? en : zh, action };
  }

  // One recovery action for all outstanding failures, independent of arrival order.
  function primaryError(codes) {
    let first = '', limited = false;
    for (const code of codes) {
      if (!code) continue;
      if (Object.hasOwn(problems, code) && problems[code][0] === 'services') return code;
      if (code === 'limited') limited = true;
      if (!first || first === 'untranslated') first = code;
    }
    return limited ? 'limited' : first;
  }

  // Also passed to scripting.executeScript as a standalone function. A reload
  // drops the isolated world (including source strings), but not the page DOM.
  // Older builds had no explicit marker. Their toast survives visual dismissal.
  function pageNeedsRefresh() {
    if (globalThis.__verso) return globalThis.__verso.needsRefresh === true;
    const doc = globalThis.document;
    if (!doc?.documentElement) return false;
    return !!(doc.documentElement.hasAttribute?.('data-verso-page-active') ||
      doc.querySelector?.('verso-tr[data-verso-translation][data-verso-ignore], verso-toast[data-verso-ignore]:not([data-verso-bound])'));
  }

  // 仅在接收旧版内容脚本的状态时识别旧文案。
  function pageState({ message, error, notice, ...state }) {
    if (state.mode === 'translated' && !state.completion) {
      state.completion = message === '页面已是目标语言' ? 'none'
        : message === '已翻译可见内容，滚动时自动继续' ? 'visible' : 'full';
    }
    if (state.mode === 'error') state.errorCode = errorCode(state.errorCode || error || message);
    if (notice || state.noticeCode) state.noticeCode = errorCode(state.noticeCode || notice);
    return state;
  }
  // Keep source text, track URLs and provider responses out of status messages.
  const captionLabels = {
    off: ['中文字幕已关闭', 'Chinese captions off'],
    waiting: ['等待视频播放', 'Waiting for playback'],
    detecting: ['正在检测字幕…', 'Looking for captions…'],
    ready: ['已找到字幕，等待下一句', 'Captions found. Waiting for the next line.'],
    translating: ['正在翻译字幕…', 'Translating captions…'],
    active: ['中文字幕已生效', 'Showing translated captions'],
    native: ['播放器已在显示中文字幕', 'The player is already showing Chinese captions.'],
    chineseTrack: ['已有中文字幕，请在播放器中选择中文。', 'A Chinese track is available. Select it in the player.'],
    empty: ['未检测到可读字幕。请先打开播放器字幕（CC）。画面中的硬字幕无法识别。', 'No readable captions yet. Turn on CC. Burned-in captions cannot be read.'],
    unreadable: ['发现字幕轨，但暂时读不到文字。请尝试切换字幕轨。', 'Caption track found but unreadable. Try another track.'],
    restricted: ['无法访问嵌入内容，暂时无法确认字幕。请检查站点权限。', 'Cannot access embedded content to check for captions. Check site access.'],
    disconnected: ['未能连接到播放器，请刷新网页后重试。', 'Could not reach the player. Reload the page and try again.'],
    unsupported: ['当前字幕格式无法读取，已保留原文。', 'Cannot read this caption format. The original is unchanged.'],
    failed: ['字幕翻译失败，请重试或检查翻译服务。', 'Caption translation failed. Retry or check Services.'],
    services: ['字幕翻译失败，请检查密钥和模型权限。', 'Check your API key and model access for captions.'],
    payment: problems.payment.slice(1),
    limited: ['字幕翻译受限流影响，稍后自动重试。', 'Caption rate limit reached. Retrying later.'],
    unsaved: ['字幕开关未能保存，请重试。', 'Could not save the caption preference. Try again.'],
    stopped: ['本页已停用字幕，未能保存。下次可能仍开启，请重试。', 'Captions stopped on this page. Saving failed. They may turn on next time.']
  };
  const captionOrder = ['disconnected', 'unsaved', 'payment', 'services', 'limited', 'failed', 'active', 'translating', 'native', 'ready', 'chineseTrack',
    'unsupported', 'unreadable', 'empty', 'detecting', 'waiting', 'restricted', 'off'];
  const languages = [
    { code: 'zh-CN', label: '简体中文', name: 'Simplified Chinese' },
    { code: 'zh-TW', label: '繁體中文', name: 'Traditional Chinese' },
    { code: 'en', label: 'English', name: 'English' },
    { code: 'ja', label: '日本語', name: 'Japanese' },
    { code: 'ko', label: '한국어', name: 'Korean' },
    { code: 'fr', label: 'Français', name: 'French' },
    { code: 'de', label: 'Deutsch', name: 'German' },
    { code: 'es', label: 'Español', name: 'Spanish' },
    { code: 'pt', label: 'Português', name: 'Portuguese' },
    { code: 'ru', label: 'Русский', name: 'Russian' },
    { code: 'it', label: 'Italiano', name: 'Italian' },
    { code: 'nl', label: 'Nederlands', name: 'Dutch' },
    { code: 'ar', label: 'العربية', name: 'Arabic' },
    { code: 'hi', label: 'हिन्दी', name: 'Hindi' },
    { code: 'th', label: 'ไทย', name: 'Thai' },
    { code: 'vi', label: 'Tiếng Việt', name: 'Vietnamese' },
    { code: 'id', label: 'Bahasa Indonesia', name: 'Indonesian' }
  ];

  const models = [
    { id: 'deepseek-flash', label: 'DeepSeek Flash' },
    { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' },
    { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna', effort: 'none' },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', effort: 'none' }
  ];

  function browserLanguage() {
    const ui = (chrome.i18n?.getUILanguage?.() || 'zh-CN').toLowerCase();
    if (ui.startsWith('zh')) return /tw|hk|mo|hant/.test(ui) ? 'zh-TW' : 'zh-CN';
    return languages.find((item) => ui.split('-')[0] === item.code)?.code || 'zh-CN';
  }

  const defaults = {
    uiLanguage: 'auto',
    target: browserLanguage(),
    display: 'bilingual',
    scope: 'lazy',
    engine: 'ai',
    subtitleEngine: 'ai',
    aiKey: '',
    aiBase: 'https://api.deepseek.com',
    aiModel: models[0].id,
    useRecommendedGlossary: true,
    cacheSites: '',          // Local opt-in only. Never part of portable preferences.
    glossary: ''
  };
  const choices = {
    uiLanguage: ['auto', 'zh-CN', 'en'], display: ['replace', 'bilingual'],
    scope: ['lazy', 'full'], target: languages.map(item => item.code)
  };
  const preference = (key, value) => choices[key].includes(value) ? value : defaults[key];
  // Keep connection fields together for validation and legacy endpoint handling.
  // Only the provider and the full settings editor need the user's glossary.
  const connection = ['aiBase', 'aiKey', 'aiModel'];
  const settingsKeys = {
    all: [...Object.keys(defaults), 'aiEpoch', 'cachePending'],
    popup: [...connection, ...Object.keys(choices)],
    page: ['target', 'display', 'scope', 'aiModel', 'aiEpoch'], captions: ['target'], connection
  };

  root.Verso = {
    t, addMessages, setLocale, locale: () => locale, problem, errorCode, primaryError, pageState, pageNeedsRefresh, untranslatedPage,
    failureText(count, reason) {
      if (!count) return reason;
      if (locale === 'en') return `Couldn’t translate ${count} ${count === 1 ? 'section' : 'sections'}. ${reason}`;
      return `有 ${count} 段内容未能翻译。${reason}`;
    },
    languages,
    models,
    defaults, preference,
    pageRevision(revisions, target) {
      return Math.max(revisions.connection, revisions.glossary, target === 'zh-CN' ? revisions.preset : 0);
    },
    // Read the stored fields together. Defaults must not opt legacy captions into paid AI.
    aiCaptionsEnabled({ subtitleOn, subtitleEngine }) {
      return subtitleOn === true && subtitleEngine === 'ai';
    },
    captionLabel(code) {
      return (Object.hasOwn(captionLabels, code) ? captionLabels[code] : captionLabels.failed)[locale === 'en' ? 1 : 0];
    },
    captionSummary(codes) {
      return captionOrder.find(key => codes.includes(key)) || '';
    },
    captionFailure(error) {
      if (error.status === 402 || errorCode(error.message) === 'payment') return 'payment';
      if (error.status === 429 || /429|频繁/.test(error.message)) return 'limited';
      return problem(error.message).action === 'services' || [401, 403, 404].includes(error.status) ? 'services' : 'failed';
    },
    captionError({ error, status, retryAfterMs }) {
      return Object.assign(new Error(error), { status, retryAfterMs });
    },
    // A seek or a switch from track to live text cannot fix the connection.
    captionDelay(error) {
      if ([401, 402, 403, 404].includes(error.status) ||
          (!error.status && problem(error.message).action === 'services')) return Infinity;
      if (Number.isFinite(error.retryAfterMs) && error.retryAfterMs > 0) return error.retryAfterMs;
      if (error.status === 429 || /429|过于频繁/.test(error.message)) return 5000;
      return 0;
    },
    visibleBatch: [700, 30], // 首屏单次 AI 请求的字符数和片段数
    language(code) {
      return languages.find((item) => item.code === code) || languages[0];
    },
    languageLabel(code) {
      const item = this.language(code);
      return locale === 'en' ? item.name : item.label;
    },
    // 服务地址后面还会拼接请求路径。原始字符串检查也能拦住空的 ? 和 #。
    serviceURL(value) {
      if (typeof value !== 'string' || value.length > 2048 || !value.trim() || /[?#\x00-\x1f]/.test(value)) return null;
      try {
        const url = new URL(value.trim());
        if (url.username || url.password) return null;
        const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
        return url.protocol === 'https:' || (url.protocol === 'http:' && local) ? url : null;
      } catch {
        return null;
      }
    },
    // Provider aliases are scoped to their origin. Custom endpoints receive the exact ID.
    modelParams(model, base) {
      const origin = this.serviceURL(base)?.origin;
      if (origin === defaults.aiBase) {
        if (model === 'deepseek-v4.1-flash') model = 'deepseek-flash';
        return { model, thinking: { type: 'disabled' } };
      }
      if (origin === 'https://aihubmix.com' && model === 'deepseek-flash') model = 'deepseek-v4.1-flash';
      const effort = model === 'deepseek-v4.1-flash' ? 'none' : models.find(item => item.id === model)?.effort;
      return effort ? { model, reasoning_effort: effort } : { model };
    },
    fillSelect(select) {
      select.append(...languages.map((item) => new Option(this.languageLabel(item.code), item.code)));
    },
    restriction(url = '') {
      if (/^https:\/\/(chromewebstore\.google\.com(?:\/|$)|chrome\.google\.com\/webstore(?:\/|$))/.test(url)) return '浏览器不允许在扩展商店页面运行扩展';
      if (!/^(https?|file):/i.test(url)) return '这是浏览器内部页面，无法翻译';
      return '';
    },
    validModel(value) {
      return typeof value === 'string' && value.length <= 512 && value !== '__custom__' && !!value.trim() && value.trim() === value && !/[\x00-\x1f\x7f]/.test(value);
    },
    validKey(value) {
      return typeof value === 'string' && value.length <= 4096 && !/[\x00-\x1f\x7f]/.test(value);
    },
    parseGlossary(text) {
      const entries = [], ignored = [], seen = new Set();
      if (typeof text !== 'string' || text.length > 131072) throw new Error('术语表超限');
      const lines = text.split(/\r?\n/);
      if (lines.length > 2000) throw new Error('术语表超限');
      lines.forEach((line, i) => {
        if (!line.trim() || line.trimStart().startsWith('#')) return;
        if (line.length > 512) throw new Error('术语表超限');
        const match = /^(.+?)\s*(?:=>|=|→|：|:)\s*(.*?)\s*$/.exec(line.trim());
        const source = match?.[1].trim();
        if (!source || seen.has(source.toLowerCase())) return ignored.push(i + 1);
        seen.add(source.toLowerCase());
        entries.push([source, /^(保留|不翻译|keep|-)?$/i.test(match[2]) ? '' : match[2]]);
      });
      return { entries, ignored };
    },
    async settings(view = 'all') {
      const stored = await chrome.storage.local.get(settingsKeys[view]);
      // Older installs could omit the former default endpoint. Never forward their key to a new host.
      if (stored.aiKey && !Object.hasOwn(stored, 'aiBase')) stored.aiBase = 'https://aihubmix.com/v1';
      const result = { ...defaults };
      for (const key of Object.keys(defaults)) {
        if (typeof stored[key] === typeof defaults[key]) result[key] = stored[key];
      }
      for (const key of Object.keys(choices)) result[key] = preference(key, result[key]);
      if (('aiKey' in stored && !this.validKey(stored.aiKey)) ||
          ('aiBase' in stored && !this.serviceURL(stored.aiBase)) ||
          ('aiModel' in stored && !this.validModel(stored.aiModel))) {
        result.aiKey = '';
        result.invalidConnection = true;
      }
      if (typeof stored.aiEpoch === 'string') result.aiEpoch = stored.aiEpoch;
      if (stored.cachePending) result.cachePending = true;
      result.engine = result.subtitleEngine = 'ai';
      return result;
    }
  };
})(typeof self !== 'undefined' ? self : globalThis);
