// Offline Chromium integration. Three real extension tabs share chrome.storage
// and Web Locks. Only the clipboard is replaced, before navigating to options.
const assert = require('node:assert/strict');
const { isolated } = require('./offline-browser');

async function check(context) {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const url = new URL('/options/options.html#terms', worker.url()).href;
  const original = await worker.evaluate(() => chrome.storage.local.get(['glossary', 'uiLanguage']));
  const pages = [], errors = [], blocked = [];
  const starter = '# Names\nAgent = Agent\nRelease = Release\nOld = Old';
  async function open(narrow) {
    const page = await context.newPage();
    pages.push(page);
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      if (route.request().url().startsWith('chrome-extension://')) return route.continue();
      blocked.push(route.request().resourceType());
      return route.abort();
    });
    await page.addInitScript(() => {
      const copies = [];
      const clipboard = { copies, async writeText(value) {
        if (clipboard.denied) throw Error('Denied by fixture');
        copies.push(value);
      } };
      Object.defineProperty(navigator, 'clipboard', { value: clipboard });
      window.fixtureClipboard = clipboard;
    });
    if (narrow) {
      await page.setViewportSize({ width: 320, height: 680 });
      await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    }
    await page.goto(url);
    await page.locator('#glossary').waitFor();
    assert.equal(await page.evaluate(() => !!window.fixtureClipboard && navigator.clipboard === window.fixtureClipboard), true);
    return page;
  }

  try {
    await worker.evaluate(glossary => chrome.storage.local.set({ glossary, uiLanguage: 'en' }), starter);
    const observer = await open(false), first = await open(false), second = await open(true);
    const editor = page => page.locator('#glossary');
    const focused = page => page.evaluate(() => document.activeElement.id);
    const review = second.locator('#glossary-review'), apply = second.locator('#apply-glossary');
    const preview = second.locator('#glossary-preview');
    const radio = (n, side) => review.locator('fieldset').nth(n).locator('input[value="' + side + '"]');
    const stored = () => observer.evaluate(async () => (await chrome.storage.local.get('glossary')).glossary);
    const clean = async expected => {
      await Promise.all(pages.map(page => page.waitForFunction(value =>
        document.querySelector('#glossary').value === value && document.querySelector('#copy-glossary').hidden &&
        document.querySelector('#glossary-review').hidden, expected, { polling: 25 })));
      assert.equal(await stored(), expected);
    };
    async function reset(value) {
      await observer.evaluate(glossary => chrome.storage.local.set({ glossary }), value);
      await clean(value);
    }
    async function edit(page, draft, blur = true) {
      await page.bringToFront();
      await editor(page).fill(draft);
      assert.equal(await focused(page), 'glossary');
      if (blur) await editor(page).press('Tab');
    }

    // Hold the actual browser lock until both saves are queued. No artificial
    // timeouts or substitute storage APIs are needed to force the collision.
    const queued = n => observer.waitForFunction(async n => {
      const { pending } = await navigator.locks.query();
      return pending.filter(lock => lock.name === 'verso-glossary').length === n;
    }, n, { polling: 25 });
    async function compete(one, two) {
      await observer.evaluate(() => new Promise(resolve => {
        navigator.locks.request('verso-glossary', () => new Promise(release => {
          window.releaseFixtureLock = release;
          resolve();
        }));
      }));
      try {
        await edit(first, one);
        await queued(1);
        await two();
        await queued(2);
      } finally {
        await observer.evaluate(() => window.releaseFixtureLock());
      }
    }

    await clean(starter);
    await compete('# Names\nAGENT → Agent A\nRelease = Release\nOld = Old\nVerso = KEEP',
      () => edit(second, '# Names\nAgent = Agent\nRelease = Notes', false));
    await clean('# Names\nAGENT → Agent A\nRelease = Notes\nVerso = KEEP');
    assert.equal(await focused(second), 'glossary');
    assert.equal(await editor(second).evaluate(node => node.value.slice(0, node.selectionStart)),
      '# Names\nAGENT → Agent A\nRelease = Notes');

    await reset('Alias = old');
    await compete('Alias = same', () => edit(second, 'Alias = same'));
    await clean('Alias = same');
    await reset('Alias = old');
    await observer.evaluate(() => {
      window.glossaryWrites = [];
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes.glossary) window.glossaryWrites.push(changes.glossary.newValue);
      });
    });
    await compete('Alias = KEEP', () => edit(second, 'alias → -'));
    await clean('Alias = KEEP');
    assert.deepEqual(await observer.evaluate(() => window.glossaryWrites), ['Alias = KEEP']);

    const term = 'LongWord'.repeat(30);
    const remote = term + ' = remote\nB = theirs\nRemote = KEEP';
    const draft = 'B = mine\nLocal = KEEP';
    await reset(term + ' = initial\nB = initial');
    await compete(remote, () => edit(second, draft));
    await review.waitFor();
    assert.equal(await editor(second).inputValue(), draft);
    assert.equal(await stored(), remote);
    assert.match(await review.innerText(), /Delete this term/);
    assert.doesNotMatch(await review.innerText(), /\p{Script=Han}/u);
    assert.equal(await apply.isDisabled(), true);
    await radio(0, 'local').press('Space');
    assert.equal(await apply.isDisabled(), true);
    await radio(1, 'remote').check();
    assert.equal(await preview.textContent(), 'B = theirs\nLocal = KEEP\nRemote = KEEP');
    assert.equal(await second.evaluate(() => document.body.scrollWidth <= innerWidth &&
      [...document.querySelectorAll('#glossary-review, #glossary-review fieldset, #glossary-preview')]
        .every(node => node.scrollWidth <= node.clientWidth + 1)), true);

    // The first tab commits a new version while the second is accepting its
    // preview. Keep the unrelated deletion choice but ask about B again.
    const later = remote.replace('theirs', 'revised') + '\nLatest = late';
    await compete(later, async () => {
      await second.bringToFront();
      await apply.press('Enter');
      assert.equal(await apply.isDisabled(), true);
    });
    await second.locator('#glossary-status').filter({ hasText: /Review the new result/ }).waitFor();
    assert.equal(await stored(), later);
    assert.equal(await editor(second).inputValue(), draft);
    assert.equal(await radio(0, 'local').isChecked(), true);
    assert.equal(await radio(1, 'remote').isChecked(), false);
    assert.equal(await apply.isDisabled(), true);
    assert.equal(await preview.textContent(), '');
    await radio(1, 'remote').press('Space');
    const final = 'B = revised\nLocal = KEEP\nRemote = KEEP\nLatest = late';
    assert.equal(await preview.textContent(), final);
    await apply.focus();
    assert.equal(await focused(second), 'apply-glossary');
    await second.keyboard.press('Enter');
    await clean(final);
    await second.locator('#glossary:focus').waitFor();

    await reset('Term = old');
    const invalid = 'Term = mine\nterm = duplicate\nunfinished';
    await edit(second, invalid);
    await second.locator('#glossary[aria-invalid="true"]').waitFor();
    await edit(first, 'Term = theirs');
    await observer.waitForFunction(() => document.querySelector('#glossary').value === 'Term = theirs');
    await second.bringToFront();
    assert.equal(await editor(second).inputValue(), invalid);
    assert.equal(await review.isVisible(), false);
    const copy = second.locator('#copy-glossary');
    await copy.click();
    assert.deepEqual(await second.evaluate(() => window.fixtureClipboard.copies), [invalid]);
    await second.evaluate(() => { window.fixtureClipboard.denied = true; });
    await copy.press('Enter');
    assert.equal(await editor(second).evaluate(node =>
      document.activeElement === node && node.selectionStart === 0 && node.selectionEnd === node.value.length), true);
    await second.locator('#glossary-jump').click();
    assert.equal(await editor(second).evaluate(node => node.value.slice(node.selectionStart, node.selectionEnd)), 'term = duplicate');
    assert.equal(await stored(), 'Term = theirs');
    await edit(second, 'Term = old\nLocal = KEEP');
    await clean('Term = theirs\nLocal = KEEP');

    await reset('Remove = old');
    await compete('Remove = edited', () => edit(second, ''));
    await radio(0, 'local').check();
    assert.match(await second.locator('#glossary-progress').innerText(), /clear your custom translations/);
    await apply.click();
    await clean('');
    await second.locator('#glossary:focus').waitFor();

    // Force a real quota rejection in this temporary profile. Releasing the
    // reserved bytes must be enough to retry the same approved preview.
    const large = 'Quota = mine\n' + Array.from({ length: 100 }, (_, i) => 'Term' + i + ' = ' + 'x'.repeat(80)).join('\n');
    await reset('Quota = old');
    await compete('Quota = theirs', () => edit(second, large));
    await radio(0, 'local').check();
    const filler = await observer.evaluate(async () => {
      const storage = chrome.storage.local;
      const key = 'fixture-' + crypto.randomUUID();
      await storage.set({ [key]: 'x'.repeat(storage.QUOTA_BYTES - await storage.getBytesInUse(null) - 4096) });
      return key;
    });
    try {
      await apply.press('Enter');
      await second.locator('#retry-glossary').waitFor();
      assert.equal(await stored(), 'Quota = theirs');
      assert.equal(await editor(second).inputValue(), large);
      assert.equal(await radio(0, 'local').isChecked(), true);
      assert.equal(await preview.textContent(), large);
    } finally {
      await observer.evaluate(key => chrome.storage.local.remove(key), filler);
    }
    await second.locator('#retry-glossary').press('Enter');
    await clean(large);
    await second.locator('#glossary:focus').waitFor();
    assert.deepEqual(errors, []);
    assert.deepEqual(blocked, []);
    console.log('Offline glossary passed: concurrent edits, deletion, equivalent terms, stale previews, drafts, quota retry, clipboard fallback and keyboard focus.');
  } finally {
    await Promise.all(pages.map(page => page.close()));
    await worker.evaluate(async original => {
      const removed = ['glossary', 'uiLanguage'].filter(key => !Object.hasOwn(original, key));
      if (removed.length) await chrome.storage.local.remove(removed);
      if (Object.keys(original).length) await chrome.storage.local.set(original);
    }, original);
  }
}

module.exports = check;
if (require.main === module) isolated(check, process.argv[2]).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
