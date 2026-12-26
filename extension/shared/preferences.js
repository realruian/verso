VersoIcon.mount();
// Translate only extension-owned markup. Never walk a host page or re-create controls.
Verso.localize = doc => {
  doc.documentElement.lang = Verso.locale();
  if (Verso.locale() !== 'en') return;
  const translate = text => text.replace(/\S[\s\S]*\S|\S/, value => Verso.t(value));
  const nodes = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  while (nodes.nextNode()) {
    const node = nodes.currentNode;
    if (!node.parentElement.closest('svg,script,style,textarea,[lang="en"]:not(html)') && /[\u3400-\u9fff]/.test(node.data)) {
      node.data = translate(node.data);
    }
  }
  for (const attr of ['aria-label', 'title', 'placeholder']) {
    for (const el of doc.querySelectorAll('[' + attr + ']')) el.setAttribute(attr, translate(el.getAttribute(attr)));
  }
  doc.title = translate(doc.title);
};
const supportsPicker = CSS.supports('(appearance: base-select) and selector(select::picker(select))');
function serviceIcon(id) {
  if (id.startsWith('deepseek-')) return 'deepseek';
  if (id.startsWith('gpt-')) return 'gpt';
  if (id.startsWith('claude-')) return 'claude';
  if (id === '__custom__') return 'settings';
  return 'ai';
}

function updateServiceIcons() {
  for (const select of document.querySelectorAll('.choice select')) {
    const slot = select.previousElementSibling;
    if (slot?.classList.contains('service-icon')) {
      const name = serviceIcon(select.value);
      if (slot.dataset.current !== name) {
        slot.dataset.current = name;
        slot.replaceChildren(VersoIcon(name, 17));
      }
    }
    if (!supportsPicker) continue;
    for (const option of select.options) {
      const glyph = slot ? serviceIcon(option.value) : '';
      if (option.dataset.glyph === glyph && option.childElementCount) continue;
      const title = document.createElement('span');
      title.textContent = option.textContent;
      const tick = VersoIcon('tick', 16);
      tick.classList.add('tick');
      option.replaceChildren(title, tick);
      if (glyph) option.prepend(VersoIcon(glyph, 17));
      option.dataset.glyph = glyph;
    }
  }
}

const settingsNav = document.querySelector('nav');
if (settingsNav) {
  const sections = [...settingsNav.querySelectorAll('a')];
  function navigate() {
    const diagnosis = location.hash === '#diagnostics' && document.querySelector('#services #diagnostics');
    const active = sections.find(link => link.hash === (diagnosis ? '#services' : location.hash)) || sections[0];
    for (const link of sections) {
      document.querySelector(link.hash).hidden = link !== active;
      if (link === active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    document.querySelector('#heading').textContent = active.textContent;
    document.title = active.textContent + (Verso.locale() === 'en' ? ' · Verso Settings' : ' · Verso 设置');
    if (diagnosis) {
      // Treat this as an action. A second click must reopen the panel even
      // when the user has since collapsed it without leaving settings.
      history.replaceState(history.state, '', '#services');
      diagnosis.open = true;
      diagnosis.querySelector('summary').focus({ preventScroll: true });
      diagnosis.scrollIntoView({ block: 'nearest' });
      return;
    }
    window.scrollTo(0, 0);
  }
  addEventListener('hashchange', navigate);
  document.addEventListener('change', () => updateServiceIcons());
  Verso.ready = chrome.storage.local.get('uiLanguage').catch(() => ({})).then(({ uiLanguage }) => {
    Verso.setLocale(uiLanguage);
    Verso.localize(document);
    navigate();
  });
}
