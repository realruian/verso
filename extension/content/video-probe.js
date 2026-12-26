// Shared by the popup and opted-in sites. Only the isolated world sees this object.
// No text, resource URLs, player styles or translations are read on an idle page.
(() => {
  if (globalThis.__versoProbe) return globalThis.__versoProbe.inspect();
  const type = document.contentType || '';
  if (type === 'application/pdf') return 'pdf';
  if (/^(image|audio)\//.test(type)) return 'media';
  if (window === top && /^(?:www\.|m\.)?youtube\.com$/i.test(location.hostname)) return '';
  const roots = new Set([document]);
  const nativeVideos = document.getElementsByTagName('video');
  let pending;
  let connected = false;
  const media = video => video.textTracks.length || video.querySelector('track') ||
    video.closest('.video-js,.plyr,.shaka-video-container,[data-shaka-player-container]') ||
    (!video.loop && (video.controls || video.currentSrc || video.srcObject || video.src || video.querySelector('source')));
  function found(event) {
    if (event && (event.target.localName !== 'video' || !media(event.target))) return;
    if (connected) return globalThis.__verso?.playersChanged?.();
    if (pending || !chrome.runtime?.id) return pending;
    const manual = !!globalThis.__versoCaptionVisit;
    pending = chrome.runtime.sendMessage({ type: 'VERSO_PLAYER_READY', manual }).then(result => {
      connected = !!result?.ok;
    }).catch(() => {}).finally(() => { pending = null; });
    return pending;
  }
  function watch(root) {
    root.addEventListener('playing', found, true);
    root.addEventListener('loadedmetadata', found, true);
  }
  function videos() {
    const list = [];
    for (const root of roots) {
      if (root.host && !root.host.isConnected) {
        root.removeEventListener('playing', found, true);
        root.removeEventListener('loadedmetadata', found, true);
        roots.delete(root);
      } else list.push(...(root === document ? nativeVideos : root.querySelectorAll('video')));
    }
    return list;
  }
  function shadow(root) {
    if (!root || roots.has(root)) return;
    roots.add(root);
    watch(root);
    if (root.querySelector('video')) found();
  }
  // A single bounded walk for already-playing custom elements. Late shadow hosts
  // are picked up from composed events, without observing the whole document.
  function findRoots() {
    let budget = 3500;
    for (const root of roots) {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      for (let node; budget-- > 0 && (node = walk.nextNode());) shadow(node.shadowRoot);
      if (budget <= 0) break;
    }
  }
  function near(event) {
    if (!event.target.shadowRoot) return;
    for (const node of event.composedPath()) if (node.shadowRoot) shadow(node.shadowRoot);
  }
  async function inspect() {
    if (!document.querySelector('video') || !connected) findRoots();
    const list = videos();
    const kind = type.startsWith('video/') ? 'video-only' : list.some(media) ? 'video' : '';
    if (kind) {
      // The popup can open while a registered probe is waiting for a decision.
      if (pending && globalThis.__versoCaptionVisit) await pending;
      await found();
    }
    const embeds = new Set();
    if (window === top && globalThis.__versoCaptionVisit) {
      for (const frame of document.querySelectorAll('iframe[src]')) {
        if (!frame.matches('[allowfullscreen],[allow*="fullscreen" i],[allow*="autoplay" i]') &&
            !/player|video|embed|视频/i.test(frame.title + ' ' + frame.src)) continue;
        if (frame.offsetWidth < 160 || frame.offsetHeight < 90) continue;
        try {
          const url = new URL(frame.src);
          if (/^https?:$/.test(url.protocol) && url.origin !== location.origin) embeds.add(url.origin);
        } catch {}
        if (embeds.size >= 8) break;
      }
    }
    return { kind, origin: location.origin, embeds: [...embeds], connected, status: globalThis.__verso?.captionState?.() };
  }
  watch(document);
  const events = ['pointerover', 'focusin', 'click'];
  for (const event of events) document.addEventListener(event, near, { capture: true, passive: true });
  function reset(dispose = false) {
    connected = false;
    if (!dispose) return;
    for (const root of roots) {
      root.removeEventListener('playing', found, true);
      root.removeEventListener('loadedmetadata', found, true);
    }
    for (const event of events) document.removeEventListener(event, near, true);
    roots.clear();
    delete globalThis.__versoProbe;
    delete globalThis.__versoCaptionVisit;
  }
  globalThis.__versoProbe = { inspect, videos, reset };
  return inspect();
})();
