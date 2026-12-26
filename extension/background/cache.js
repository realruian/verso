// Optional disk cache for explicitly selected HTTPS sites. Keys are the same
// opaque IDs used by the session cache. Never store source text or page URLs.
(() => {
  const limit = 2000, lifetime = 24 * 60 * 60 * 1000;
  let dbPromise, generation = 0;

  let clearing = Promise.resolve(), disabled = false;
  const degraded = () => self.VersoTransport?.diagnose('disk');
  function database() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open('verso-translations', 1);
      let expired = false;
      function fail() {
        clearTimeout(timer);
        expired = true;
        reject(new Error('缓存打开失败'));
      }
      const timer = setTimeout(fail, 3000);
      request.onblocked = fail;
      request.onupgradeneeded = () => {
        request.result.createObjectStore('translations').createIndex('expires', 'expires');
      };
      request.onsuccess = () => {
        const db = request.result;
        clearTimeout(timer);
        if (expired) return db.close();
        const current = dbPromise;
        db.onclose = () => { if (dbPromise === current) dbPromise = null; };
        db.onversionchange = () => { db.onclose(); db.close(); };
        resolve(db);
      };
      request.onerror = fail;
    }).catch(error => { dbPromise = null; throw error; });
    return dbPromise;
  }

  async function transaction(mode, work, epoch = generation) {
    const db = await database();
    if (epoch !== null && (disabled || epoch !== generation)) return;
    return new Promise((resolve, reject) => {
      const tx = db.transaction('translations', mode);
      const timer = setTimeout(() => {
        try { tx.abort(); } catch { /* already finished */ }
        reject(new Error('缓存清理超时'));
      }, 3500);
      tx.oncomplete = () => { clearTimeout(timer); resolve(); };
      tx.onabort = () => { clearTimeout(timer); reject(tx.error); };
      work(tx.objectStore('translations'));
    });
  }

  function prune(store) {
    const index = store.index('expires');
    const now = Date.now();
    const count = store.count();
    count.onsuccess = () => {
      let excess = count.result - limit;
      const request = index.openKeyCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor || (excess <= 0 && cursor.key > now)) return;
        store.delete(cursor.primaryKey);
        excess--;
        cursor.continue();
      };
    };
  }

  function reader(site, sites) {
    if (disabled || !site || typeof sites !== 'string' || !sites.split('\n').includes(site)) return;
    const epoch = generation;
    return {
      async read(keys) {
        const hits = {};
        let timer;
        try {
          // Slow or unavailable storage must not stall the page.
          await Promise.race([
            transaction('readonly', store => {
              for (const key of keys) {
                const request = store.get(key);
                request.onsuccess = () => {
                  const row = request.result;
                  if (row?.expires > Date.now() && typeof row.value === 'string') hits[key] = row.value;
                };
              }
            }, epoch),
            new Promise(resolve => { timer = setTimeout(() => { degraded(); resolve(); }, 150); })
          ]);
          return epoch === generation ? { ...hits } : {};
        } catch { degraded(); return {}; }
        finally { clearTimeout(timer); }
      },
      async write(values) {
        await transaction('readwrite', store => {
          const expires = Date.now() + lifetime;
          for (const [key, value] of Object.entries(values)) {
            if (value.length <= 1600) store.put({ expires, value }, key);
            else self.VersoTransport?.diagnose('oversize');
          }
          prune(store);
        }, epoch).catch(degraded);
      }
    };
  }

  // The options page stores the marker with the new allowlist in one write.
  // A failed transaction leaves the marker intact across worker restarts.
  function clear() {
    disabled = true;
    const epoch = ++generation;
    const task = clearing.then(async () => {
      await chrome.storage.local.set({ cachePending: true });
      await transaction('readwrite', store => store.clear(), null);
      if (epoch === generation) {
        await chrome.storage.local.set({ cachePending: false });
        if (epoch === generation) disabled = false;
      }
    });
    clearing = task.catch(degraded);
    return task;
  }

  self.VersoCache = { reader, clear };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.cachePending?.newValue) disabled = true;
    if (changes.cacheSites && !changes.cachePending?.newValue) return clear();
  });
  async function recover(pruneExpired) {
    const { cacheSites, cachePending } = await chrome.storage.local.get(['cacheSites', 'cachePending']);
    if (cachePending && !generation) await clear();
    else if (pruneExpired && cacheSites) await transaction('readwrite', prune);
  }
  recover(false).catch(degraded);
  chrome.runtime.onStartup.addListener(() => recover(true).catch(degraded));
})();
