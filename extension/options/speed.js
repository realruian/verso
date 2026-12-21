// Each row tests a single model without changing the selected model or saving timings.
optionsReady.then(() => {
  const list = $('#speed-list');
  const errors = $('#speed-errors');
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
    const detail = document.createElement('p');
    detail.className = 'hint error';
    detail.hidden = true;
    detail.id = 'speed-error-' + rows.length;
    errors.append(detail);
    const button = document.createElement('button');
    button.className = 'arc-btn arc-btn--sm arc-btn--secondary';
    button.type = 'button';
    button.textContent = tr('测试');
    button.setAttribute('aria-label', tr('测试 {name} 的连接速度', { name: label }));
    button.setAttribute('aria-describedby', 'speed-hint ' + detail.id);
    name.append(VersoIcon(serviceIcon(id), 17), label);
    row.append(name, result, button);
    list.append(row);
    const item = { id, label, row, result, button, detail, revision: 0 };
    rows.push(item);
    button.addEventListener('click', () => test(item));
    return item;
  }

  function clearResult({ detail, result }) {
    detail.hidden = true;
    detail.textContent = result.title = result.textContent = '';
    result.classList.remove('error');
  }

  async function test(item) {
    if (running) return;
    running = true;
    const { result, id, revision, button, detail } = item;
    const focused = document.activeElement === button;
    for (const row of rows) row.button.disabled = true;
    clearResult(item);
    result.textContent = tr('测试中…');
    let config;
    try {
      const { aiBase, aiKey } = await Verso.settings();
      if (item.revision !== revision) return;
      if (!aiKey?.trim()) throw new Error(tr('请在「配置连接」中填写 API Key'));
      const url = Verso.serviceURL(aiBase);
      if (!url) throw new Error(tr('请在「管理连接」中检查 API 地址。'));
      await ensureAccess(url);
      if (item.revision !== revision) return;
      config = { aiBase, aiKey: aiKey.trim(), aiModel: id };
      const ms = await measureConnection(config);
      if (item.revision === revision) result.textContent = ms + ' ms';
    } catch (error) {
      if (item.revision !== revision) return;
      const message = error.message || tr('操作失败，请重试。');
      // Keep each test target fixed. Longer explanations follow the list.
      result.title = config ? message.replaceAll(config.aiKey, '••••') : message;
      result.textContent = tr('失败');
      result.classList.add('error');
      detail.textContent = item.label + ' · ' + result.title;
      detail.hidden = false;
    } finally {
      running = false;
      for (const row of rows) row.button.disabled = false;
      if (focused && document.activeElement === document.body) button.focus({ preventScroll: true });
    }
  }

  for (const { id, label } of Verso.models) addRow(id, label);
  function filterModels() {
    const official = $('#provider-name').textContent === 'DeepSeek';
    for (const { id, row, detail } of rows) {
      row.hidden = official && /^(gpt-|claude-)/.test(id);
      if (row.hidden) detail.hidden = true;
    }
  }
  filterModels();
  let customRow;
  function syncCustom() {
    const id = model.value === CUSTOM && custom.value.trim();
    if (customRow?.id === id) return;
    if (customRow) {
      customRow.revision++;
      customRow.row.remove();
      customRow.detail.remove();
      rows.pop();
      customRow = null;
    }
    if (!validModelId(id) || Verso.models.some(item => item.id === id)) return;
    customRow = addRow(id, id);
    customRow.button.disabled = running;
    filterModels();
  }
  syncCustom();
  model.addEventListener('change', syncCustom);
  custom.addEventListener('input', syncCustom);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.aiModel) syncCustom();
    if (!changes.aiKey && !changes.aiBase) return;
    filterModels();
    for (const item of rows) {
      item.revision++;
      clearResult(item);
    }
  });
});
