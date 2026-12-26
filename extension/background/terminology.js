// Match on the device before using a cache. Neither the full glossary nor a
// document's temporary name index is included in a request.
(() => {
  const escapeTerm = source => source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const normalizeTerm = source => source.toLowerCase().replace(/[\p{Zs}\t\u2010\u2011-]+/gu, ' ');
  // 汉字与英文术语之间常常没有空格，英文标识符内部仍然不能命中。
  const identifier = '(?!\\p{Script=Han})[\\p{L}\\p{M}\\p{N}_]';
  const bounded = pattern => '(?<!' + identifier + ')(?:' + pattern + ')(?!' + identifier + ')';
  const alternatives = forms => [...forms].sort((a, b) => b.length - a.length).map(escapeTerm).join('|');

  let termIndex;
  function recommendations() {
    if (termIndex) return termIndex;
    const byForm = new Map();
    for (const [source, result, ...aliases] of Object.values(Verso.recommendedTerms).flat()) {
      const forms = [source, ...aliases].map(normalizeTerm);
      const entry = { source, result, forms };
      for (const form of forms) byForm.set(form, entry);
    }
    termIndex = { byForm, pattern: new RegExp(bounded(alternatives(byForm.keys())), 'gu') };
    return termIndex;
  }

  let glossaryCache = { text: null, entries: [], variants: [] };
  function glossary(text = '') {
    if (glossaryCache.text === text) return glossaryCache;
    const entries = [];
    for (const [source, result] of Verso.parseGlossary(text).entries) {
      const latin = /^[\p{Script=Latin}\d\s.+#&'’-]+$/u.test(source);
      const escaped = escapeTerm(source);
      const pattern = new RegExp(escaped, latin ? 'iu' : 'gi');
      entries.push({ source, result, pattern, needsBoundary: latin });
    }
    // The relative order of equal-length lines in settings must not cause a
    // new request for the same rules. Recommendations retain source order.
    entries.sort((a, b) => b.source.length - a.source.length || (a.source < b.source ? -1 : 1));
    const variants = [];
    const explicit = new Set(entries.map(entry => normalizeTerm(entry.source)));
    for (const entry of entries) {
      const key = normalizeTerm(entry.source);
      const known = recommendations().byForm.get(key);
      if (!known) continue;
      const forms = known.forms.filter(form => form === key || !explicit.has(form));
      variants.push({ entry, pattern: new RegExp(alternatives(forms), 'u'), needsBoundary: true });
    }
    glossaryCache = { text, entries, variants, exact: new Map(entries.map(e => [e.source, e.result])) };
    return glossaryCache;
  }

  // Protected code, link destinations and placeholders are not prose. In
  // particular, a mention inside them must not disclose a private definition.
  // Probe only at the beginning of a token, so a long identifier without an
  // @ or dot is scanned once. A plain dotted name can be code (e.g. Node.js).
  const email = /(?<![\w.+-])[\w.+-]+@[\w.-]+\.\w+/g;
  const address = /(?:(?:\b(?:https?|ftps?):)?\/\/|(?<![\w@.+-])www\.)[^\0\s<>"'，。！？、；：）】]+/gi;
  const host = /(?<![\w.-])(?:[a-z\d-]{1,63}\.)+[a-z]{2,63}(?![\w-])(?::\d{1,5})?(?:[/?#][^\0\s<>"'，。！？、；：）】]*)?/gi;
  const webSuffix = /\.(?:com|org|edu|gov|cn|co|uk|de|jp|dev|app|example|test|invalid|net)$/i;
  function prose(input) {
    return input.replace(/<a i=\d+ class="notranslate">.*?<\/a>/gs, '\0')
      .replace(/<\/?a\b[^>]*>/gi, '').replace(/<[^>]+>/g, '\0')
      .replace(address, '\0').replace(email, '\0')
      .replace(host, value => /[/?#:]/.test(value) || (webSuffix.test(value) && !/^asp\.net$/i.test(value)) ? '\0' : value)
      .replace(VersoValidation.literal, '\0');
  }

  function matchTerms(texts, config, custom = glossary(config.glossary)) {
    if (!custom.entries.length && !custom.variants.length && !config.useRecommendedGlossary) return [];
    let rest = prose(texts.join('\n'));
    const found = new Set();
    function take(entry, rule = entry) {
      // Avoid compiling Unicode word boundaries for every unused custom term.
      // The probe uses the same literal and flags. Only a bounded match counts.
      if (rule.needsBoundary) {
        const probe = rule.pattern;
        if (!probe.test(rest)) return;
        rule.pattern = new RegExp(bounded(probe.source), 'g' + probe.flags);
        rule.needsBoundary = false;
      }
      const { pattern } = rule;
      pattern.lastIndex = 0;
      if (!pattern.test(rest)) return;
      found.add(entry);
      rest = rest.replace(pattern, '\0');
    }
    // Exact user rules, then their known spelling variants, then recommendations.
    for (const entry of custom.entries) take(entry);
    if (custom.variants.length || config.useRecommendedGlossary) rest = normalizeTerm(rest);
    for (const variant of custom.variants) take(variant.entry, variant);
    if (config.useRecommendedGlossary) {
      const { byForm, pattern } = recommendations();
      for (const form of rest.match(pattern) || []) found.add(byForm.get(form));
    }
    return Array.from(found, ({ source, result }) => [source, result]);
  }

  function candidates(plans, config) {
    const custom = glossary(config.glossary);
    if (plans.length < 3 || custom.entries.length < 20) return custom;
    // A large glossary may have 2,000 lines. Probe for candidates once per
    // message, but still resolve overlap and precedence on each item.
    const text = plans.map(p => prose(p.input)).join('\0');
    const hits = input => rule => {
      rule.pattern.lastIndex = 0;
      return rule.pattern.test(input);
    };
    return { entries: custom.entries.filter(hits(text)),
      variants: custom.variants.length ? custom.variants.filter(hits(normalizeTerm(text))) : [] };
  }

  // An ambiguous word alone never selects a field. Local evidence wins over
  // broad metadata. Skip conflicting senses instead of imposing a translation.
  const fields = [
    [/\b(?:storyboards?|cinematography|filmmak(?:ing|ers?)|camera movements?|camera angles?|shot lists?|close[- ]ups?|wide shots?|film composition|film editing|video editing|film production)\b|分镜|摄影机|运镜|影视制作/i,
      { shot: '镜头', shots: '镜头' }],
    [/\b(?:diffusion models?|latent diffusion|stable diffusion|generative ai|text[- ]to[- ](?:image|video)|image generation|negative prompts?|denoising|image[- ]to[- ]video)\b|扩散模型|图像生成|文生图|图生视频/i,
      { prompt: '提示词', prompts: '提示词', seed: '随机种子', seeds: '随机种子', sampler: '采样器' }],
    [/\b(?:git (?:rebase|merge|checkout|push|pull)|version control|pull requests?|source control|git repositor(?:y|ies))\b|版本控制|代码仓库/i,
      { branch: '分支', branches: '分支', commit: '提交', commits: '提交' }]
  ];
  const unlikely = /\b(?:basketball|football|goalkeeper|scor(?:e|ed|ing)|vaccin\w*|injection|espresso|tequila|gunshot|gunfire|rifle|shot (?:at|by|in the arm|down|dead|of alcohol)|give it a shot|trees?|plants?|gardening|banking|bank account|command prompt|prompt (?:response|reply|payment)|commit (?:to|a crime))\b/i;
  const ambiguous = new RegExp(bounded(alternatives(fields.flatMap(([, words]) => Object.keys(words)))), 'gu');
  function fieldHints(text, neighbor, topic) {
    const words = text.toLowerCase().match(ambiguous);
    if (!words) return [];
    for (const evidence of [text, neighbor, topic]) {
      if (!evidence) continue;
      if (unlikely.test(evidence)) return [];
      const matching = fields.filter(([pattern]) => pattern.test(evidence));
      if (!matching.length) continue;
      if (matching.length > 1) return [];
      const meanings = matching[0][1];
      return [...new Set(words)].filter(word => Object.hasOwn(meanings, word))
        .map(word => [word, meanings[word]]);
    }
    return [];
  }

  // Only learn short, stand-alone names with an aligned, validated rendering.
  // Never guess word boundaries from an arbitrary sentence or overwrite a
  // personal rule. Conflicting renderings retire that candidate for this read.
  const multiName = /^[A-Z][a-z]{1,18}(?:[ -][A-Z][a-z]{1,18}){1,3}$/;
  const brand = /^(?:[A-Z]{3,10}|[a-zA-Z]{1,20}[a-z][A-Z][a-zA-Z]{1,18})$/;
  const uiWord = /^(?:Sign|Log|Read|Find|Show|Load|Get|View|Add|Edit|Open|Delete|Learn|See|Go|Try|Start|More|Next|Previous|Save|Skip|Back|Send|Change|Select|Contact|About|Download|Upload)\b/;
  const named = source => source.length <= 48 && (brand.test(source) || (multiName.test(source) && !uiWord.test(source)));
  const chineseName = /^[\p{Script=Han}]{1,12}(?:[·・][\p{Script=Han}]{1,8})?$/u;

  // A user's exact spelling of a stand-alone proper name is authoritative.
  // Leave inflections, ambiguous words and whole sentences to the translator.
  function personalName(source, config, target) {
    if (!config.glossary || !named(source)) return;
    const value = glossary(config.glossary).exact.get(source);
    if (value === '') return source;
    if (target === 'zh-CN' && value && chineseName.test(value)) return value;
  }

  function learn(prepared, plans, translations) {
    if (!prepared) return;
    const { names, seen } = prepared;
    for (const plan of plans) {
      const source = plan.input;
      const value = translations[plan.index]?.trim();
      if (!value) continue;
      // Pin a reading only after successful validation. A failed or cancelled
      // paragraph can then benefit from names learned before its next attempt.
      if (plan.nameKey && !seen.has(plan.nameKey)) {
        if (seen.size >= 8000) seen.delete(seen.keys().next().value);
        seen.set(plan.nameKey, plan.nameCount);
      }
      if (plan.hint || plan.mode !== 'full' || plan.matches.length || !named(source) ||
          !(value === source || chineseName.test(value))) continue;
      if (names.has(source)) {
        if (names.get(source)?.value !== value) names.set(source, null);
      } else if (names.size < 48) {
        names.set(source, { value, pattern: new RegExp(bounded(escapeTerm(source)), 'u') });
      }
    }
  }

  const byTerm = ([a], [b]) => a < b ? -1 : a > b ? 1 : 0;
  function prepare(plans, config, context, memory, topic, hash, kind) {
    const custom = candidates(plans, config);
    let names;
    if (memory && config.useRecommendedGlossary) {
      if (memory.topic !== topic) {
        memory.topic = topic;
        memory.names = new Map();
        memory.seen = new Map();
      }
      names = memory.names;
    }
    const subject = [context?.title, context?.heading].filter(Boolean).join('\n');
    for (const plan of plans) {
      plan.matches = matchTerms([plan.input], config, custom);
      if (!config.useRecommendedGlossary || plan.mode !== 'full' || (kind === 'page' && plan.hint)) continue;
      const text = prose(plan.input);
      const suggestions = fieldHints(text, plan.neighbor || plan.hint, subject);
      if (names) {
        // A later heading must not retroactively make a previously translated
        // sentence a cache miss. Retain only a fingerprint and a small count.
        const id = hash(JSON.stringify([plan.input, plan.neighbor, plan.matches]));
        plan.nameKey = id;
        plan.nameCount = memory.seen.get(id) ?? names.size;
        let count = plan.nameCount;
        for (const [source, rule] of names) {
          if (count-- === 0) break;
          if (rule && text !== source && text.includes(source) && rule.pattern.test(text)) {
            suggestions.push([source, rule.value]);
          }
        }
      }
      // Avoid a soft hint fighting a personal rule or a more specific phrase.
      const explicit = plan.matches.map(([term]) => normalizeTerm(term));
      plan.suggestions = suggestions.filter(([term]) => {
        const word = normalizeTerm(term);
        return !explicit.some(s => s.includes(word) || word.includes(s));
      }).sort(byTerm).slice(0, 4);
    }
    if (names) return { names, seen: memory.seen };
  }

  self.VersoTerms = { glossary, escapeTerm, matchTerms, normalizeTerm, recommendations, prepare, learn, personalName };
})();
