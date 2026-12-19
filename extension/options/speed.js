// Each row tests a single model without changing the selected model or saving timings.
optionsReady.then(() => {
  const list = $('#speed-list');
  const rows = [];
  let running = false;

  function addRow(id, label) {
    const row = document.createElement('div');
    row.className = 'row speed-row';
    const name = document.createElement('span');
    name.className = 'feature-label';
    const result = document.createElement('span');
    result.className = 'speed-result';
    result.setAttribute('role', 'status');
    const button = document.createElement('button');
    button.className = 'arc-btn arc-btn--sm arc-btn--secondary';
    button.type = 'button';
    button.textContent = tr('测试');
    button.setAttribute('aria-label', tr('测试 {name} 的连接速度', { name: label }));
    button.setAttribute('aria-describedby', 'speed-hint');
    name.append(VersoIcon(serviceIcon(id ?? 'google'), 17), label);
    row.append(name, result, button);
    list.append(row);
    const item = { id, row, result, button, revision: 0 };
    rows.push(item);
    button.addEventListener('click', () => test(item));
    return item;
  }

  async function test(item) {
    if (running) return;
    running = true;
    const { result, id, revision } = item;
    for (const row of rows) row.button.disabled = true;
    result.classList.remove('error');
    result.textContent = tr('测试中…');
    let config;
    try {
      if (id !== null) {
        const { aiBase = OpenTranslate.defaults.aiBase, aiKey } =
          await chrome.storage.local.get(['aiBase', 'aiKey']);
        if (item.revision !== revision) return;
        if (!aiKey?.trim()) throw new Error(tr('请在「管理连接」中填写 API Key'));
        const url = OpenTranslate.serviceURL(aiBase);
        if (!url) throw new Error(tr('请在「管理连接」中检查 API 地址。'));
        await ensureAccess(url);
        if (item.revision !== revision) return;
        config = { aiBase, aiKey: aiKey.trim(), aiModel: id };
      }
      const ms = await measureConnection(config);
      if (item.revision === revision) result.textContent = ms + ' ms';
    } catch (error) {
      if (item.revision !== revision) return;
      const message = error.message || tr('操作失败，请重试。');
      result.textContent = config ? message.replaceAll(config.aiKey, '••••') : message;
      result.classList.add('error');
    } finally {
      running = false;
      for (const row of rows) row.button.disabled = false;
    }
  }

  addRow(null, tr('Google 翻译'));
  for (const { id, label } of OpenTranslate.models) addRow(id, label);
  let customRow;
  function syncCustom() {
    const id = model.value === CUSTOM && custom.value.trim();
    if (customRow?.id === id) return;
    if (customRow) {
      customRow.revision++;
      customRow.row.remove();
      rows.pop();
      customRow = null;
    }
    if (!validModelId(id) || OpenTranslate.models.some(item => item.id === id)) return;
    customRow = addRow(id, id);
    customRow.button.disabled = running;
  }
  syncCustom();
  model.addEventListener('change', syncCustom);
  custom.addEventListener('input', syncCustom);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.aiModel) syncCustom();
    if (!changes.aiKey && !changes.aiBase) return;
    for (const item of rows) {
      if (item.id === null) continue;
      item.revision++;
      item.result.textContent = '';
      item.result.classList.remove('error');
    }
  });
});
