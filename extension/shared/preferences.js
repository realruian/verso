// Style the browser's picker without replacing select semantics or keyboard navigation.
VersoIcon.mount();
// Translate only extension-owned markup. Never walk a host page or re-create controls.
OpenTranslate.localize = doc => {
  doc.documentElement.lang = OpenTranslate.locale();
  if (OpenTranslate.locale() !== 'en') return;
  const translate = text => text.replace(/\S[\s\S]*\S|\S/, value => OpenTranslate.t(value));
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
function serviceIcon(value, currentModel) {
  if (value === 'google') return 'google';
  const id = value === 'ai' ? currentModel || '' : value;
  if (id.startsWith('deepseek-')) return 'deepseek';
  if (id.startsWith('gpt-')) return 'gpt';
  if (id.startsWith('claude-')) return 'claude';
  if (id === '__custom__') return 'settings';
  return 'ai';
}

function updateServiceIcons(modelId) {
  for (const select of document.querySelectorAll('.choice select')) {
    const slot = select.previousElementSibling;
    if (slot?.classList.contains('service-icon')) {
      const name = serviceIcon(select.value, modelId);
      if (slot.dataset.current !== name) {
        slot.dataset.current = name;
        slot.replaceChildren(VersoIcon(name, 17));
      }
    }
    if (!supportsPicker) continue;
    for (const option of select.options) {
      const glyph = slot ? serviceIcon(option.value, modelId) : '';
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
    const active = sections.find(link => link.hash === location.hash) || sections[0];
    for (const link of sections) {
      document.querySelector(link.hash).hidden = link !== active;
      if (link === active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    document.querySelector('#heading').textContent = active.textContent;
    document.title = active.textContent + (OpenTranslate.locale() === 'en' ? ' · Verso Settings' : ' · Verso 设置');
    window.scrollTo(0, 0);
  }
  addEventListener('hashchange', navigate);
  document.addEventListener('change', () => updateServiceIcons());
  OpenTranslate.ready = chrome.storage.local.get('uiLanguage').catch(() => ({})).then(({ uiLanguage }) => {
    OpenTranslate.setLocale(uiLanguage);
    OpenTranslate.localize(document);
    navigate();
  });
}
