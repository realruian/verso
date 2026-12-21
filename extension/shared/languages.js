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

  // Only emit known, actionable messages. Never echo provider payloads or URLs to a page.
  function problem(raw) {
    const text = String(raw || '');
    const result = (action, zh, en) => ({ message: locale === 'en' ? en : zh, action });
    if (/扩展商店/.test(text)) return result('', '浏览器不允许扩展翻译商店页面。', 'The browser blocks extensions on store pages.');
    if (/浏览器内部|没有可翻译的页面/.test(text)) return result('', '浏览器内部页面无法翻译，请打开普通网页。', 'Open a web page to translate it. Browser pages are restricted.');
    if (/文件网址/.test(text)) return result('access', '请在扩展详情中开启「允许访问文件网址」。', 'Turn on “Allow access to file URLs” in the extension details.');
    if (/PDF/i.test(text)) return result('', '暂不支持翻译 PDF，请打开网页版。', 'PDF translation is unavailable. Open the web version instead.');
    if (/字幕为空/.test(text)) return result('', '没有可用的字幕，请先打开播放器字幕。', 'No captions found. Turn on captions in the player.');
    if (/无法访问此页面|刷新|context invalidated|Receiving end|message (port|channel)|Could not establish/i.test(text)) {
      return result('reload', '网页与扩展的连接已中断，请刷新页面。', 'The page lost its connection to Verso. Reload the page.');
    }
    if (/401|403/.test(text)) {
      const code = text.includes('401') ? 401 : 403;
      return result('services', `AI 服务拒绝访问（${code}），请检查密钥和模型权限。`, `Access denied (${code}). Check your API key and model access.`);
    }
    if (/API Key|密钥/i.test(text)) return result('services', '还未配置 AI 密钥，请在「管理连接」中填写。', 'Add an API key under Manage connection.');
    if (/地址|权限|HTTPS|404/i.test(text)) return result('services', '请检查服务地址、模型 ID 和站点访问权限。', 'Check the endpoint, model ID and site permissions.');
    if (/402/.test(text)) return result('services', '账户额度不足（402），请检查服务余额或切换服务。', 'Payment required (402). Check your balance or switch providers.');
    if (/模型|400|422/.test(text)) return result('services', '服务拒绝了请求，请检查模型 ID 和服务地址。', 'The request was rejected. Check your model ID and endpoint.');
    if (/频繁|429/.test(text)) return result('retry', '请求过于频繁，请稍后重试。', 'Rate limit reached. Wait a moment and retry.');
    if (/超时|408|504|timeout/i.test(text)) return result('retry', '服务响应超时，请检查网络后重试。', 'The request timed out. Check your connection and retry.');
    if (/连接失败|网络|连接中断|fetch/i.test(text)) return result('retry', '无法连接翻译服务，请检查网络或代理后重试。', 'Cannot reach the translation service. Check your network or proxy and retry.');
    if (/格式|条数|空白|完整译文|漏译/.test(text)) return result('retry', '服务返回的译文不完整，请重试或切换服务。', 'The response was incomplete. Retry or switch services.');
    if (/暂时不可用/.test(text)) return result('retry', '翻译服务暂时不可用，请稍后重试。', 'The translation service is unavailable. Try again later.');
    return result('retry', '翻译未完成，请重试或检查翻译服务。', 'Translation failed. Retry or check your translation service.');
  }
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

  // 默认目标语言跟随浏览器界面语言
  function browserLanguage() {
    const ui = (chrome.i18n?.getUILanguage?.() || 'zh-CN').toLowerCase();
    if (ui.startsWith('zh')) return /tw|hk|mo|hant/.test(ui) ? 'zh-TW' : 'zh-CN';
    return languages.find((item) => ui.split('-')[0] === item.code)?.code || 'zh-CN';
  }

  const defaults = {
    uiLanguage: 'auto',
    target: browserLanguage(),
    display: 'bilingual',   // bilingual | replace
    scope: 'lazy',          // lazy（随滚动翻译）| full（整页一次翻完）
    engine: 'ai',
    subtitleEngine: 'ai',
    aiKey: '',
    aiBase: 'https://api.deepseek.com',
    aiModel: models[0].id,
    useRecommendedGlossary: true,
    cacheSites: '',          // Local opt-in only. Never part of portable preferences.
    glossary: ''            // AI 术语表：每行 “原文 = 译文”
  };

  root.Verso = {
    t, addMessages, setLocale, locale: () => locale, problem,
    failureText(count, reason) {
      if (!count) return reason;
      if (locale === 'en') return `Couldn’t translate ${count} ${count === 1 ? 'section' : 'sections'}. ${reason}`;
      return `有 ${count} 段内容未能翻译。${reason}`;
    },
    languages,
    models,
    defaults,
    // Read the stored fields together. Defaults must not opt legacy captions into paid AI.
    aiCaptionsEnabled({ subtitleOn, subtitleEngine }) {
      return subtitleOn === true && subtitleEngine === 'ai';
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
      if (typeof value !== 'string' || !value.trim() || /[?#]/.test(value)) return null;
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
    // 浏览器不允许扩展运行的页面：返回原因；可以翻译时返回空字符串
    restriction(url = '') {
      if (/^https:\/\/(chromewebstore\.google\.com(?:\/|$)|chrome\.google\.com\/webstore(?:\/|$))/.test(url)) return '浏览器不允许在扩展商店页面运行扩展';
      if (!/^(https?|file):/i.test(url)) return '这是浏览器内部页面，无法翻译';
      return '';
    },
    async settings() {
      const stored = await chrome.storage.local.get(Object.keys(defaults));
      // Older installs could omit the former default endpoint. Never forward their key to a new host.
      if (stored.aiKey && !Object.hasOwn(stored, 'aiBase')) stored.aiBase = 'https://aihubmix.com/v1';
      return { ...defaults, ...stored, engine: 'ai', subtitleEngine: 'ai' };
    }
  };
})(typeof self !== 'undefined' ? self : globalThis);
