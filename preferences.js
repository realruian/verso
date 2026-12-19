// Style the browser's picker without replacing select semantics or keyboard navigation.
VersoIcon.mount();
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
    document.title = active.textContent + ' · Verso 设置';
    window.scrollTo(0, 0);
  }
  addEventListener('hashchange', navigate);
  document.addEventListener('change', () => updateServiceIcons());
  navigate();
}
