// Only portable preferences. In particular never read, import or reset the local endpoint/key pair.
(() => {
  const maxBytes = 10 * 1024 * 1024;
  const oneOf = (...choices) => value => choices.includes(value);
  const flag = value => typeof value === 'boolean';
  const fields = {
    uiLanguage: oneOf('auto', 'zh-CN', 'en'),
    target: oneOf(...Verso.languages.map(item => item.code)),
    scope: oneOf('lazy', 'full'),
    display: oneOf('replace', 'bilingual'),
    useRecommendedGlossary: flag,
    subtitleOn: flag,
    aiModel: validModelId,
    glossary: text => typeof text === 'string',
    themeColor: color => typeof color === 'string' && /^#[a-f\d]{6}$/i.test(color),
    toolbarBackground: flag,
    toolbarTone: oneOf('auto', 'light', 'dark')
  };
  const keys = Object.keys(fields);
  const defaults = { ...VersoAppearance.normalize({}), subtitleOn: false };
  function snapshot(values = {}) {
    return Object.fromEntries(keys.map(key => [
      key, values[key] ?? defaults[key] ?? Verso.defaults[key]
    ]));
  }
  function validate(data) {
    // Settings exported before 2.4.6 omit this flag. Validate all other fields as before.
    if (!data?.preferences || typeof data.preferences !== 'object') throw new Error('Invalid Verso settings');
    const prefs = { useRecommendedGlossary: Verso.defaults.useRecommendedGlossary, ...data.preferences };
    // Migrate old exports without enabling a paid caption service by accident.
    if ('googleFallback' in prefs || 'engine' in prefs || 'subtitleEngine' in prefs) {
      const engine = oneOf('google', 'ai');
      if (!engine(prefs.engine) || !engine(prefs.subtitleEngine) || !flag(prefs.googleFallback) || !flag(prefs.subtitleOn)) throw new Error('Invalid legacy settings');
      prefs.subtitleOn = Verso.aiCaptionsEnabled(prefs);
      delete prefs.engine;
      delete prefs.subtitleEngine;
      delete prefs.googleFallback;
    }
    if (data?.type !== 'verso-settings' || data.version !== 1 || Object.keys(data).length !== 3 ||
        Object.keys(prefs).length !== keys.length ||
        !keys.every(key => Object.hasOwn(prefs, key) && fields[key](prefs[key]))) {
      throw new Error('Invalid Verso settings');
    }
    return snapshot(prefs);
  }

  const file = $('#config-file');
  const importButton = $('#import-settings');
  const resetButton = $('#reset-settings');
  const result = $('#config-result');
  const confirm = $('#confirm-config');
  const apply = $('#apply-config');
  const cancel = $('#cancel-config');
  const error = $('#confirm-error');
  let pending;

  function report(text, failed = false) {
    result.classList.toggle('error', failed);
    result.textContent = text;
    result.hidden = !text;
  }
  $('#export-settings').addEventListener('click', async () => {
    report('');
    try {
      await waitForModel();
      if (drafts.has('glossary') && !await saveGlossary()) throw new Error();
      const stored = await chrome.storage.local.get([...keys, 'subtitleEngine']);
      const preferences = snapshot(stored);
      preferences.subtitleOn = Verso.aiCaptionsEnabled(stored);
      const data = { type: 'verso-settings', version: 1, preferences };
      validate(data);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      if (blob.size > maxBytes) return report(tr('配置超过 10 MB，请缩减术语表。'), true);
      const link = document.createElement('a');
      link.download = 'Verso-settings.json';
      link.href = URL.createObjectURL(blob);
      try { link.click(); report(tr('已请求下载，请检查浏览器下载记录。')); } finally { setTimeout(() => URL.revokeObjectURL(link.href), 1000); }
    } catch {
      report(tr('导出失败，请检查偏好设置后重试。'), true);
    }
  });

  function review(preferences, reset = false) {
    report('');
    pending = reset ? { ...preferences, cacheSites: '', cachePending: true, captionSites: {} } : preferences;
    error.hidden = true;
    $('#confirm-title').textContent = tr(reset ? '恢复默认设置？' : '导入配置？');
    const details = [tr(reset
      ? '将重置偏好，清空自定义译法和网站字幕记忆，并关闭跨会话缓存。保留本机的 API 地址和密钥。'
      : '将覆盖当前偏好和术语表。保留本机的 API 地址和密钥。')];
    if (!reset) {
      const warning = glossaryStatus(preferences.glossary);
      if (warning) details.push(warning);
      if (incompatible(preferences.aiModel)) details.push(tr('当前模型与官方地址不兼容，请调整模型。'));
      if (preferences.subtitleOn) details.push(tr('会开启 YouTube 中文字幕并将字幕发送给所选服务。'));
    }
    $('#confirm-description').textContent = details.join('\n');
    apply.textContent = tr(reset ? '恢复默认' : '导入');
    const trigger = reset ? resetButton : importButton;
    trigger.disabled = false;
    trigger.focus({ preventScroll: true });
    confirm.showModal();
  }

  importButton.addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const selected = file.files[0];
    file.value = '';
    if (!selected || importButton.disabled || confirm.open) return;
    if (selected.size > maxBytes) return report(tr('请选择小于 10 MB 的配置文件。'), true);
    importButton.disabled = resetButton.disabled = true;
    try {
      const data = JSON.parse(await selected.text());
      review(validate(data));
    } catch {
      report(tr('文件无效或版本不兼容。请选择 Verso 导出的 JSON 文件。'), true);
    } finally {
      importButton.disabled = resetButton.disabled = false;
    }
  });
  resetButton.addEventListener('click', () => review(snapshot(), true));
  cancel.addEventListener('click', () => confirm.close());
  confirm.addEventListener('cancel', event => { if (apply.disabled) event.preventDefault(); });
  confirm.addEventListener('close', () => {
    if (!confirm.open) pending = null;
    applyPendingLanguage();
  });
  apply.addEventListener('click', async () => {
    if (!pending || !confirm.open || apply.disabled) return;
    apply.disabled = cancel.disabled = true;
    error.hidden = true;
    try {
      await replacePreferences({ ...pending, engine: 'ai', subtitleEngine: 'ai' });
      if (pending.cachePending && !await confirmClear()) {
        error.textContent = pendingWarning();
        error.hidden = false;
        return;
      }
      confirm.close();
      reloadOptions();
    } catch {
      error.textContent = tr('未能应用配置，请检查本机存储空间后重试。');
      error.hidden = false;
    } finally {
      apply.disabled = cancel.disabled = false;
    }
  });
})();
