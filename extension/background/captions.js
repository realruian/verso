// An origin enters this list only after an explicit popup gesture. A host grant
// for a custom AI endpoint alone is never a preference to translate its media.
(() => {
  const id = 'verso-caption-sites';
  const popup = chrome.runtime.getURL('popup/popup.html');
  const optionsURL = chrome.runtime.getURL('options/options.html');
  const youtube = site => /^(?:www\.|m\.)?youtube\.com$/i.test(new URL(site).hostname);
  const origin = value => {
    try {
      const url = new URL(value);
      if (/^https?:$/.test(url.protocol) && !url.hostname.includes('*')) return url.origin;
    } catch {}
    return '';
  };
  const match = site => {
    const url = new URL(site);
    return url.protocol + '//' + url.hostname + '/*';
  };
  const has = site => chrome.permissions.contains({ origins: [match(site)] });
  const read = async () => (await chrome.storage.local.get('captionSites')).captionSites || {};
  // activeTab covers the current origin. A cross-origin player additionally
  // requires its own live grant, even if its content script is still present.
  async function canReadFrame(sender, tab = sender.tab) {
    if (!sender.frameId) return true;
    if (!tab?.url) tab = await chrome.tabs.get(sender.tab.id);
    if (tab.url?.startsWith('file:') && sender.url?.startsWith('file:')) return true;
    const main = origin(tab.url), frame = origin(sender.origin || sender.url);
    return !!main && !!frame && (main === frame || await has(frame));
  }
  // Serialize read/modify/write across tabs, including permission revocations.
  let queue = Promise.resolve();
  function serialize(fn) {
    const next = queue.then(fn);
    queue = next.catch(() => {});
    return next;
  }

  // Another window must not start sending captions from an intermediate
  // enable when the user has already queued a stop or a removal.
  globalThis.VersoCaptionSites = {
    canReadFrame,
    async confirmed() {
      for (;;) {
        const revision = queue;
        await revision;
        const snapshot = await read();
        if (revision === queue) return snapshot;
      }
    }
  };

  function hosts(sites) {
    return [...new Set(Object.entries(sites).flatMap(([site, pref]) => [site, ...pref.embeds])
      .filter(value => origin(value) === value && value).map(match))].sort();
  }

  async function register(sites) {
    const matches = hosts(sites);
    const [old] = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
    if (!matches.length) {
      if (old) await chrome.scripting.unregisterContentScripts({ ids: [id] });
      return;
    }
    const spec = { id, matches, js: ['content/video-probe.js'], allFrames: true,
      runAt: 'document_idle', persistAcrossSessions: true };
    if (old) await chrome.scripting.updateContentScripts([spec]);
    else await chrome.scripting.registerContentScripts([spec]);
  }

  async function reconcile() {
    const sites = await read();
    let changed = false;
    for (const [site, pref] of Object.entries(sites)) {
      if (!site || origin(site) !== site || youtube(site) || typeof pref?.enabled !== 'boolean' ||
          !Array.isArray(pref.embeds) || !(await has(site))) {
        delete sites[site];
        changed = true;
        continue;
      }
      for (const embed of pref.embeds) {
        if (!embed || origin(embed) !== embed || !(await has(embed))) {
          pref.embeds = pref.embeds.filter(value => value !== embed);
          changed = true;
        }
      }
    }
    if (changed) await chrome.storage.local.set({ captionSites: sites });
    await register(sites);
  }

  async function saveSites(before, sites) {
    // Register first. A failed registration must not leave a stored opt-in.
    await register(sites);
    try { await chrome.storage.local.set({ captionSites: sites }); }
    catch (error) { await register(before); throw error; }
    return { ok: true };
  }

  // Storage changes immediately stop the affected players. Never revoke a
  // host grant here: an AI endpoint or another embedded player can share it.
  async function forgetSite(site) {
    const before = await read();
    if (!Object.hasOwn(before, site)) return { ok: true };
    const sites = { ...before };
    delete sites[site];
    return saveSites(before, sites);
  }

  async function remember(message) {
    const tab = await chrome.tabs.get(message.tabId);
    const site = origin(tab.url);
    if (tab.incognito || !site || site !== message.site || youtube(site)) throw new Error();
    if (!message.remember) return forgetSite(site);
    if (!(await has(site))) throw new Error();
    const before = await read();
    const embeds = new Set(before[site]?.embeds || []);
    for (const value of message.embeds || []) {
      if (!value || origin(value) !== value || !(await has(value))) throw new Error();
      embeds.add(value);
    }
    return saveSites(before, { ...before, [site]: { enabled: message.enabled === true, embeds: [...embeds] } });
  }

  async function attach(sender, { manual, checkOnly, checkAccess }) {
    const tabId = sender.tab?.id;
    if (!Number.isInteger(tabId) || !sender.documentId ||
        (sender.documentLifecycle && sender.documentLifecycle !== 'active')) return;
    const [tab] = await Promise.all([chrome.tabs.get(tabId), revisionsReady]);
    const site = origin(tab.url);
    const file = tab.url?.startsWith('file:') && sender.url?.startsWith('file:');
    if ((!site && !file) || (site && youtube(site))) return;
    const frame = origin(sender.origin || sender.url);
    if (!file && !frame) return;
    if (checkAccess) return { ok: await canReadFrame(sender, tab) };
    const target = { tabId, documentIds: [sender.documentId] };
    // Bind to this document, never to a reused frame ID. A video in an embed
    // cannot inherit its own top-level site's preference on a different site.
    let injected = false;
    for (;;) {
      const revision = queue;
      await revision;
      const { captionSites, target: language, uiLanguage } = await chrome.storage.local.get(['captionSites', 'target', 'uiLanguage']);
      const pref = !tab.incognito && site && captionSites?.[site];
      const eligible = !!pref && (frame === site || pref.embeds?.includes(frame));
      // Match patterns do not include ports. Verify the exact top-level origin
      // and its allowed child origins before injecting beyond the lightweight probe.
      const authorized = eligible && await has(site) && (frame === site || await has(frame));
      if (revision !== queue) continue;
      const enabled = authorized && pref.enabled === true;
      if (checkOnly) return { ok: !!authorized, enabled };
      if (!manual && !authorized) return;
      if (manual && !authorized && !(await canReadFrame(sender, tab))) return;
      if (!injected) {
        await chrome.scripting.executeScript({ target, files: ['content/video-player.js', ...pageFiles], injectImmediately: true });
        injected = true;
        // The player might have missed a removal while installing its listener.
        if (revision !== queue) continue;
      }
      return chrome.tabs.sendMessage(tabId, {
        type: 'VERSO_ATTACH_CAPTIONS', site: tab.incognito ? '' : site, frame, enabled, remembered: !!authorized,
        target: language || Verso.defaults.target, uiLanguage, revisions: { ...revisions }
      }, { documentId: sender.documentId });
    }
  }

  async function toggle(message, sender) {
    const fromPopup = sender.url === popup;
    const tabId = fromPopup ? message.tabId : sender.tab?.id;
    if (!Number.isInteger(tabId) || typeof message.enabled !== 'boolean') throw new Error();
    const tab = await chrome.tabs.get(tabId);
    const site = origin(tab.url);
    if ((!site && !tab.url?.startsWith('file:')) || (site && youtube(site)) ||
        (tab.incognito ? '' : site) !== message.site) throw new Error();
    if (!fromPopup && !sender.documentId) throw new Error();
    if (!fromPopup && message.enabled && !(await canReadFrame(sender, tab))) return { ok: false, code: 'restricted' };
    const sites = !tab.incognito && site && await read();
    const pref = sites?.[site];
    const frame = origin(sender.origin || sender.url);
    const persist = pref && (fromPopup || frame === site || pref.embeds.includes(frame));
    if (persist && message.enabled && !(await has(site))) return { ok: false, code: 'restricted' };
    // A visit to an unsaved embed must never turn on automatic translation for
    // its parent. A remembered site's own button addresses only its linked frames.
    const options = !fromPopup && !persist ? { documentId: sender.documentId } : undefined;
    const linked = !fromPopup && persist ? [site, ...pref.embeds] : undefined;
    // Only an explicit re-enable resumes an authentication-paused connection.
    // Automatic site restoration must keep the pause and any rate limit intact.
    if (message.enabled) VersoTransport.resume();
    const response = await chrome.tabs.sendMessage(tabId, {
      type: 'VERSO_SUBTITLES', site: message.site, enabled: message.enabled, linked, subtitleEngine: 'ai'
    }, options).catch(() => null);
    if (!response?.ok && message.enabled) return { ok: false, code: 'disconnected' };
    if (persist && pref.enabled !== message.enabled) {
      pref.enabled = message.enabled;
      try { await chrome.storage.local.set({ captionSites: sites }); }
      catch { return { ok: false, code: 'unsaved' }; }
    }
    if (!response?.ok) return { ok: false, code: 'disconnected' };
    return { ok: true };
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.type === 'VERSO_FORGET_CAPTION_SITE') {
      const { site } = message;
      const valid = sender.id === chrome.runtime.id && (sender.frameId === undefined || sender.frameId === 0) &&
        (!sender.documentLifecycle || sender.documentLifecycle === 'active') && sender.url?.split('#')[0] === optionsURL &&
        only(message, ['type', 'site']) && typeof site === 'string' && site.length > 0 && site.length <= 2048 &&
        origin(site) === site && !youtube(site);
      if (!valid) { reply({ ok: false }); return false; }
      serialize(() => forgetSite(site)).then(reply, () => reply({ ok: false }));
      return true;
    }
    if (!['VERSO_PLAYER_READY', 'VERSO_REMEMBER_CAPTIONS', 'VERSO_CAPTION_TOGGLE'].includes(message?.type)) return false;
    const fromPopup = sender.url === popup && (sender.frameId ?? 0) === 0 && integer(message.tabId);
    const fromPlayer = integer(sender.tab?.id) && integer(sender.frameId) && !!sender.documentId &&
      /^(?:https?|file):/.test(sender.url) && (!sender.documentLifecycle || sender.documentLifecycle === 'active');
    const valid = message.type === 'VERSO_PLAYER_READY' ? fromPlayer &&
      ((typeof message.manual === 'boolean' && only(message, ['type', 'manual'])) ||
        (message.checkAccess === true && only(message, ['type', 'checkAccess'])) ||
        (message.checkOnly === true && only(message, ['type', 'checkOnly']))) :
      typeof message.enabled === 'boolean' && typeof message.site === 'string' && message.site.length <= 2048 &&
      (message.type === 'VERSO_REMEMBER_CAPTIONS' ?
        fromPopup && typeof message.remember === 'boolean' && Array.isArray(message.embeds) && message.embeds.length <= 16 &&
        message.embeds.every(v => typeof v === 'string' && v.length <= 2048) &&
        only(message, ['type', 'tabId', 'enabled', 'site', 'remember', 'embeds']) :
        (fromPopup || fromPlayer) && only(message, fromPopup ? ['type', 'tabId', 'site', 'enabled'] : ['type', 'site', 'enabled']));
    if (!valid || sender.id !== chrome.runtime.id) { reply({ ok: false }); return false; }
    let result;
    if (message?.type === 'VERSO_PLAYER_READY') result = attach(sender, message);
    else if (message?.type === 'VERSO_REMEMBER_CAPTIONS' && sender.url === popup) result = serialize(() => remember(message));
    else if (message?.type === 'VERSO_CAPTION_TOGGLE') result = serialize(() => toggle(message, sender));
    else return false;
    result.then(value => reply(value || { ok: false }), () => reply({ ok: false }));
    return true;
  });

  const refresh = () => serialize(reconcile).catch(() => badge());
  chrome.runtime.onStartup.addListener(refresh);
  chrome.runtime.onInstalled.addListener(refresh);
  chrome.permissions.onRemoved.addListener(async () => {
    await refresh();
    // A revoked host can disappear from tabs.query() URL fields immediately.
    // Ask attached players to recheck without broadcasting any site names.
    await broadcast({ captionAccess: true }).catch(() => badge());
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.captionSites && !Object.keys(changes.captionSites.newValue || {}).length) refresh();
  });
})();
