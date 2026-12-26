// Parse with the translator's own grammar. Keep original lines for rendering,
// including the spelling of KEEP, separators, indentation and repeated notes.
globalThis.VersoGlossaryMerge = (() => {
  function rows(text) {
    const { entries, ignored } = Verso.parseGlossary(text);
    if (ignored.length) return null;
    const result = new Map(), notes = new Map();
    let index = 0;
    for (const raw of text ? text.split(/\r?\n/) : []) {
      if (!raw.trim() || raw.trimStart().startsWith('#')) {
        const n = (notes.get(raw) || 0) + 1;
        notes.set(raw, n);
        result.set('note:' + n + ':' + raw, { raw });
      } else {
        const [source, translation] = entries[index++];
        result.set('term:' + source.toLowerCase(), { source, translation, raw });
      }
    }
    return result;
  }

  // Keep the draft's order unless only the saved copy reordered existing
  // lines. Insert the other copy's additions just before their next anchor.
  function ordered(base, local, remote) {
    const shared = new Set([...base.keys()].filter(key => local.has(key) && remote.has(key)));
    const moved = doc => {
      const original = shared.values();
      for (const key of doc.keys()) if (shared.has(key) && key !== original.next().value) return true;
      return false;
    };
    const [first, second] = !moved(local) && moved(remote) ? [remote, local] : [local, remote];
    const before = new Map();
    let additions = [];
    for (const key of second.keys()) {
      if (!first.has(key)) additions.push(key);
      else if (additions.length) {
        before.set(key, additions);
        additions = [];
      }
    }
    const result = [];
    for (const key of first.keys()) {
      if (before.has(key)) result.push(...before.get(key));
      result.push(key);
    }
    return result.concat(additions);
  }

  return function merge(original, draft, saved) {
    const local = rows(draft);
    if (!local) return { invalid: 'local' };
    if (saved === original || saved === draft) return { conflicts: [], resolve: () => draft };
    const remote = rows(saved);
    if (!remote) return { invalid: 'remote' };
    const base = rows(original);
    if (!base) return { invalid: 'base' };
    const conflicts = [], lines = [];
    for (const key of ordered(base, local, remote)) {
      const a = base.get(key), l = local.get(key), r = remote.get(key);
      let line;
      if (l?.raw === a?.raw) line = r;
      else if (r?.raw === a?.raw) line = l;
      // The same effective change is already saved. Rewriting its spelling
      // would invalidate active page and subtitle translations a second time.
      else if (l && r && l.translation === r.translation) line = r;
      else {
        const conflict = { key, source: (l || r).source, base: a?.raw, local: l?.raw, remote: r?.raw };
        conflicts.push(conflict);
        lines.push(conflict);
      }
      if (line) lines.push(line.raw);
    }
    return {
      conflicts,
      resolve(choices = new Map()) {
        const output = [];
        for (const line of lines) {
          if (typeof line === 'string') output.push(line);
          else {
            const side = choices.get(line.key);
            if (side !== 'local' && side !== 'remote') return null;
            if (line[side] !== undefined) output.push(line[side]);
          }
        }
        const text = output.join(draft.includes('\r\n') ? '\r\n' : '\n');
        // Two legal documents can exceed the storage limits when combined.
        Verso.parseGlossary(text);
        return text;
      }
    };
  };
})();
