// Read only the local preference, even when its site is no longer open.
// The worker owns registrations and serializes changes with player actions.
optionsReady.then(async ready => {
  if (!ready) return;
  const panel = $('#caption-sites'), list = $('#caption-site-list');
  const count = $('#caption-site-count'), result = $('#caption-site-result');
  let revision = 0, unreadable = false, removing = false;
  let sites = [], buttons = [];

  function isOrigin(value) {
    try {
      const url = new URL(value);
      return /^https?:$/.test(url.protocol) && url.origin === value;
    } catch { return false; }
  }

  function feedback(text, error = false) {
    result.classList.toggle('error', error);
    result.textContent = text;
    result.hidden = !text;
  }

  function render() {
    const index = buttons.indexOf(document.activeElement);
    buttons = [];
    const rows = sites.map(([site, pref]) => {
      const row = document.createElement('div');
      row.className = 'row';
      const name = document.createElement('span');
      name.textContent = site;
      name.dir = 'ltr';
      const state = document.createElement('small');
      state.textContent = tr(pref.enabled ? '自动开启' : '保持关闭');
      row.append(name, state);
      const embeds = Array.isArray(pref.embeds) ? pref.embeds.filter(isOrigin) : [];
      if (embeds.length) {
        const players = document.createElement('small');
        players.textContent = tr('嵌入播放器 · {origins}', { origins: embeds.join(', ') });
        row.append(players);
      }
      const forget = document.createElement('button');
      forget.type = 'button';
      forget.className = 'arc-btn arc-btn--sm arc-btn--secondary';
      forget.textContent = tr('忘记');
      forget.setAttribute('aria-label', tr('忘记网站 {site}', { site }));
      forget.disabled = removing;
      forget.addEventListener('click', () => remove(site, forget));
      buttons.push(forget);
      row.append(forget);
      return row;
    });
    list.replaceChildren(...rows);
    if (index >= 0 && !removing) focusNear(index);
  }

  function focusNear(index) {
    const next = buttons[Math.min(index, buttons.length - 1)] || $('#caption-sites summary');
    next.focus({ preventScroll: true });
  }

  function update(records) {
    revision++;
    unreadable = false;
    sites = Object.entries(records || {}).filter(([site, pref]) => isOrigin(site) && typeof pref?.enabled === 'boolean');
    count.textContent = sites.length ? tr('已开启 {on} / {total}', {
      on: sites.filter(([, pref]) => pref.enabled).length, total: sites.length
    }) : tr('未添加');
    $('#caption-site-help').textContent = tr(sites.length
      ? '忘记网站后，Verso 会停止自动翻译该站的字幕。浏览器的访问权限保留。'
      : '在有视频的网页打开 Verso，勾选「记住本站的字幕开关」。YouTube 使用独立开关。');
    feedback('');
    if (panel.open) render();
  }

  async function read() {
    const start = revision;
    try {
      const { captionSites } = await chrome.storage.local.get('captionSites');
      if (revision === start) update(captionSites);
    } catch {
      if (revision !== start) return;
      unreadable = true;
      count.textContent = tr('读取失败');
      feedback(tr('未能读取网站列表，请重新展开。'), true);
    }
  }

  async function remove(site, button) {
    if (removing) return;
    const index = buttons.indexOf(button);
    if (index < 0) return;
    const focused = button === document.activeElement;
    removing = true;
    for (const item of buttons) item.disabled = true;
    feedback('');
    try {
      const reply = await command({ type: 'VERSO_FORGET_CAPTION_SITE', site }, 8000);
      if (!reply?.ok) throw new Error();
      // The event can arrive before or after the command acknowledgement.
      if (sites.some(([key]) => key === site)) await read();
      if (!unreadable && !sites.some(([key]) => key === site)) feedback(tr('已忘记 {site}。', { site }));
    } catch {
      feedback(tr('未能忘记 {site}，请重试。', { site }), true);
    } finally {
      removing = false;
      for (const item of buttons) item.disabled = false;
      if (focused && panel.open && document.activeElement === document.body) focusNear(index);
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.captionSites) update(changes.captionSites.newValue);
  });
  panel.addEventListener('toggle', () => {
    if (!panel.open) return;
    if (unreadable) read();
    else render();
  });
  await read();
});
