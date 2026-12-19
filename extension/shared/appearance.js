// Shared by the service worker, popup and settings. No DOM or storage access here.
globalThis.VersoAppearance = (() => {
  const keys = ['themeColor', 'toolbarBackground', 'toolbarTone'];
  function normalize(values) {
    const color = values.themeColor;
    return {
      themeColor: typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? color.toUpperCase() : '#0285FF',
      toolbarBackground: values.toolbarBackground !== false,
      toolbarTone: ['light', 'dark'].includes(values.toolbarTone) ? values.toolbarTone : 'auto'
    };
  }

  function luminance(hex) {
    const [r, g, b] = hex.slice(1).match(/../g).map(pair => {
      const c = parseInt(pair, 16) / 255;
      return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
    });
    return .2126 * r + .7152 * g + .0722 * b;
  }

  // Each optical size has a separate 2x mask. The 20 px toolbar uses the 24 px design.
  const masks = new Map();
  function loadMask(size) {
    const variant = size === 20 ? 24 : size;
    if (!masks.has(variant)) {
      const url = chrome.runtime.getURL(`icons/radial-${variant}.png`);
      masks.set(variant, fetch(url).then(r => r.blob()).then(blob => createImageBitmap(blob))
        .catch(error => { masks.delete(variant); throw error; }));
    }
    return masks.get(variant);
  }

  async function draw(size, { themeColor, toolbarBackground: tile, toolbarTone }, systemDark) {
    const mark = await loadMask(size);
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext('2d');
    const side = size * (tile ? .94 : 1.04);
    const inset = (size - side) / 2;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(mark, inset, inset - size * .03, side, side);
    // Transparent buttons use the two foreground colors sampled from Aside.
    const light = toolbarTone === 'auto' ? systemDark : toolbarTone === 'light';
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = tile ? (luminance(themeColor) > .30 ? '#141517' : '#ffffff') : (light ? '#ababab' : '#000000');
    ctx.fillRect(0, 0, size, size);
    if (tile) {
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = themeColor;
      ctx.roundRect(0, 0, size, size, size * .23);
      ctx.fill();
    }
    return ctx.getImageData(0, 0, size, size);
  }

  return { keys, normalize, luminance, draw };
})();
