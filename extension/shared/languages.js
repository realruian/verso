(function (root) {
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
    { id: 'deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', effort: 'none' },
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
    target: browserLanguage(),
    display: 'bilingual',   // bilingual | replace
    scope: 'lazy',          // lazy（随滚动翻译）| full（整页一次翻完）
    engine: 'google',       // google | ai
    subtitleEngine: 'google', // google | ai
    googleFallback: false,
    aiKey: '',
    aiBase: 'https://aihubmix.com/v1',
    aiModel: models[0].id,
    glossary: ''            // AI 术语表：每行 “原文 = 译文”
  };

  root.OpenTranslate = {
    languages,
    models,
    defaults,
    language(code) {
      return languages.find((item) => item.code === code) || languages[0];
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
    modelOptions(model) {
      const effort = models.find((item) => item.id === model)?.effort;
      return effort ? { reasoning_effort: effort } : {};
    },
    fillSelect(select) {
      select.append(...languages.map((item) => new Option(item.label, item.code)));
    },
    // 浏览器不允许扩展运行的页面：返回原因；可以翻译时返回空字符串
    restriction(url = '') {
      if (/^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/.test(url)) return '浏览器不允许在扩展商店页面运行扩展';
      if (!/^(https?|file):/i.test(url)) return '这是浏览器内部页面，无法翻译';
      return '';
    },
    async settings() {
      const stored = await chrome.storage.local.get(Object.keys(defaults));
      return { ...defaults, ...stored };
    }
  };
})(typeof self !== 'undefined' ? self : globalThis);
