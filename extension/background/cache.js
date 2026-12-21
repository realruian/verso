// Optional disk cache for explicitly selected HTTPS sites. Keys are the same
// opaque IDs used by the session cache. Never store source text or page URLs.
(() => {
  const limit = 2000, lifetime = 24 * 60 * 60 * 1000;
  let dbPromise, generation = 0;

  function database() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open('verso-translations', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('translations').createIndex('expires', 'expires');
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        db.onclose = () => { dbPromise = null; };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch(error => { dbPromise = null; throw error; });
    return dbPromise;
  }

  async function transaction(mode, work, epoch = generation) {
    const db = await database();
    if (epoch !== generation) return;
    return new Promise((resolve, reject) => {
      const tx = db.transaction('translations', mode);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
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
    if (!site || typeof sites !== 'string' || !sites.split('\n').includes(site)) return;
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
            new Promise(resolve => { timer = setTimeout(resolve, 150); })
          ]);
          return epoch === generation ? { ...hits } : {};
        } catch { return {}; }
        finally { clearTimeout(timer); }
      },
      async write(values) {
        await transaction('readwrite', store => {
          const expires = Date.now() + lifetime;
          for (const [key, value] of Object.entries(values)) {
            if (value.length <= 1600) store.put({ expires, value }, key);
          }
          prune(store);
        }, epoch).catch(() => {});
      }
    };
  }

  function clear() {
    generation++; // A late response from before Clear must never repopulate the cache.
    return transaction('readwrite', store => store.clear());
  }

  self.VersoCache = { reader, clear };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.cacheSites) clear().catch(() => {});
  });
  chrome.runtime.onStartup.addListener(async () => {
    const { cacheSites } = await chrome.storage.local.get('cacheSites');
    if (cacheSites) await transaction('readwrite', prune).catch(() => {});
  });
})();
