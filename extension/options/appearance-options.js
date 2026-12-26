(() => {
  const presets = [
    ['默认蓝', '#0285FF'], ['雾蓝', '#53759A'], ['青绿', '#27847B'], ['紫罗兰', '#825BC4'],
    ['玫瑰', '#C65076'], ['陶土', '#BD673E'], ['石墨', '#545962']
  ];
  const colors = $('#swatches');
  const picker = $('#theme-color');
  const hex = $('#theme-hex');
  const background = $('#toolbar-background');
  const tone = $('#toolbar-tone');
  const preview = $('#toolbar-preview').getContext('2d');
  const favicon = $('link[rel="icon"]');
  const originalIcon = favicon.href;
  let current;
  let tabColor;

  optionsReady.then(ready => {
  if (!ready) return;
    for (const [name, color] of presets) {
      const button = document.createElement('button');
      button.type = 'button';
      button.value = color;
      button.title = tr(name) + ' ' + color;
      button.setAttribute('aria-label', tr(name));
      button.setAttribute('aria-pressed', String(color === current.themeColor));
      button.style.setProperty('--swatch', color);
      button.append(VersoIcon('tick', 14));
      button.addEventListener('click', () => save({ themeColor: color }));
      colors.append(button);
    }
  });

  VersoTheme.subscribe(async (settings, dark) => {
    current = settings;
    const { themeColor, toolbarBackground, toolbarTone } = current;
    if (document.activeElement !== hex) hex.value = themeColor;
    picker.value = themeColor;
    for (const button of colors.children) button.setAttribute('aria-pressed', String(button.value === themeColor));
    picker.parentElement.classList.toggle('selected', !presets.some(([, color]) => color === themeColor));
    background.checked = toolbarBackground;
    tone.value = toolbarTone;
    $('#tone-choice').hidden = toolbarBackground;
    let pixels;
    try {
      if (!preview) throw new Error();
      pixels = await VersoAppearance.draw(32, settings, dark);
    } catch {
      if (settings === current) {
        favicon.href = originalIcon;
        tabColor = null;
        feedback(tr('图标更新失败'), true);
      }
      return;
    }
    if (settings !== current) return;
    preview.putImageData(pixels, 0, 0);

    // The tab keeps a colored tile even when the toolbar uses a transparent mark.
    if (themeColor !== tabColor) {
      if (themeColor === presets[0][1]) favicon.href = originalIcon;
      else {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        const tile = toolbarBackground ? pixels : await VersoAppearance.draw(32, { ...settings, toolbarBackground: true }, dark);
        if (settings !== current) return;
        canvas.getContext('2d').putImageData(tile, 0, 0);
        favicon.href = canvas.toDataURL();
      }
      tabColor = themeColor;
    }
  });

  picker.addEventListener('input', () => { hex.value = picker.value.toUpperCase(); });
  async function saveColor(themeColor) {
    if (!await save({ themeColor })) {
      picker.value = hex.value = current.themeColor;
    }
  }
  picker.addEventListener('change', () => saveColor(picker.value.toUpperCase()));
  hex.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') hex.value = current.themeColor;
    if (['Enter', 'Escape'].includes(event.key)) hex.blur();
  });
  hex.addEventListener('change', () => {
    const color = hex.value.trim().replace(/^#/, '').toUpperCase();
    if (!/^[0-9A-F]{6}$/.test(color)) {
      hex.value = current.themeColor;
      feedback(tr('请输入六位色值，例如 #0285FF'), true);
      return;
    }
    hex.value = '#' + color;
    if (hex.value !== current.themeColor) saveColor(hex.value);
  });
  background.addEventListener('change', async () => {
    if (!await save({ toolbarBackground: background.checked })) background.checked = current.toolbarBackground;
  });
  tone.addEventListener('change', async () => {
    if (!await save({ toolbarTone: tone.value })) tone.value = current.toolbarTone;
  });
})();
