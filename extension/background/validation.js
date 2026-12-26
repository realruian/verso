(() => {
  // 多节点段落需要完整的编号才能把链接、强调和代码写回原位。允许调整语序。
  function visible(text) {
    return !!text.replace(/<[^>]*>|&(?:nbsp|ensp|emsp|#(?:x0*(?:a0|20|200b)|0*(?:160|32|8203)));|[\s\u200b-\u200f\ufeff]/gi, '');
  }
  function intact(source, translation, target) {
    if (!visible(translation)) return false;
    if (!source.startsWith('<a i=0')) return true;
    const count = source.match(/<a i=\d+/g).length;
    const before = VersoInline(source, count), after = VersoInline(translation, count);
    if (!before || !after) return false;
    // The renderer always restores a code node from its source. If the model
    // moves a verb into that node it would disappear from the visible sentence.
    // Reject that paragraph before publishing or caching, including old hits.
    for (const [, index] of source.matchAll(/<a i=(\d+) class="notranslate">/g)) {
      if (before.values[index].trim() !== after.values[index].trim()) return false;
    }
    // A short instruction can retain every tag yet lose its only action.
    // Reject only plain locations around one protected command. A verb in
    // either neighbouring node is fine, including a reordered translation.
    if (target.startsWith('zh') && count === 3 && /^<a i=0>\s*(?:please\s+)?(?:run|execute|type|enter|install|open|start|launch|save|copy|paste)\s*<\/a><a i=1 class="notranslate">/i.test(source)) {
      const prose = (after.values[0] + after.values[2]).replace(/[\s\p{P}]/gu, '');
      if (/^(?:请|請)?(?:先)?(?:在|于|於|到)?(?:本地|本机|本機|终端|終端|命令行|命令列|控制台|控制臺|浏览器|瀏覽器|服务器|伺服器)(?:上|中|里|裡|内|內)?$/.test(prose)) return false;
    }
    return before.values.every((value, i) => !/[\p{L}\p{N}]/u.test(value) || visible(after.values[i]));
  }

  // 标签编号、网址和变量里的数字不参与数量比较。允许换序，保留重复项。
  const literal = /https?:\/\/[^\s<>"'，。！？、；：）】]+|\$?\{\{?[ \t]*[\w.-]+[ \t]*\}\}?|\$[a-zA-Z_]\w*(?:\.\w+)*|%(?:\d+\$)?[sdif]|\n/gi;
  function protectedParts(text) {
    const parts = [];
    const plain = text.replace(/<br\s*\/?>|\r\n?/gi, '\n').replace(/<\/?a\b[^>]*>/gi, ' ')
      .replace(/&amp;/g, '&').replace(literal, token => {
        parts.push(/^https?:/i.test(token) ? token.replace(/[.,;!?)]+$/, '') : token.replace(/[ \t]/g, ''));
        return ' ';
      });
    return { parts: parts.sort(), plain };
  }

  const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  function englishDate(original, day, month, year) {
    const name = month.toLowerCase().replace(/^sept$/, 'sep');
    const index = months.findIndex(item => item === name || item.slice(0, 3) === name);
    if (index < 0) return original;
    return year ? year + '-' + (index + 1) + '-' + day : (index + 1) + '月' + day + '日';
  }

  function chineseNumber(token) {
    const digit = s => '零一二三四五六七八九'.indexOf(s);
    const [a, b] = token.replace(/[两兩]/g, '二').split('十');
    const value = b === undefined ? digit(a) : (a ? digit(a) : 1) * 10 + digit(b);
    return value > 0 ? String(value) : token;
  }

  // Only compare explicit, familiar suffixes. A single "m" is ambiguous, for
  // example. Case matters for bits vs bytes. Shared units in a range and
  // unfamiliar localized spellings aren't evidence of a mistranslation.
  const unitNames = new Map([
    'ns|nanosecond|nanoseconds|纳秒|奈秒', 'μs|microsecond|microseconds|微秒',
    'ms|msec|millisecond|milliseconds|毫秒', 's|sec|secs|second|seconds|秒',
    'minute|minutes|分钟|分鐘', 'hour|hours|小时|小時',
    'px|pixel|pixels|像素|畫素', 'fps|FPS|frames per second|帧|幀',
    'Hz|hertz|赫兹|赫茲', 'kHz|kilohertz|千赫兹|千赫茲',
    'MHz|megahertz|兆赫兹|兆赫茲', 'GHz|gigahertz|吉赫兹|吉赫茲',
    'KB|kB|KBps|kilobyte|kilobytes|千字节', 'MB|MBps|megabyte|megabytes|兆字节',
    'GB|GBps|gigabyte|gigabytes|吉字节|千兆字节', 'TB|TBps|terabyte|terabytes',
    'kb|Kb|kbps|Kbps|kilobit|kilobits', 'Mb|Mbps|megabit|megabits',
    'Gb|Gbps|gigabit|gigabits', 'Tb|Tbps|terabit|terabits', 'KiB', 'MiB', 'GiB', 'TiB'
  ].flatMap(row => {
    const names = row.split('|');
    return names.map(name => [name, names[0]]);
  }));
  const unitSuffix = new RegExp('[ \\t]*(' + [...unitNames.keys()].join('|') + ')(?![a-zA-Z0-9_])', 'y');

  function quantities(text, chinese) {
    const dates = [];
    let plain = text.normalize('NFKC')
      .replace(/\b(\d{1,2})\s+([a-z]{3,9})\.?(?:,?\s+(\d{4}))?\b/gi, englishDate)
      .replace(/\b([a-z]{3,9})\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?\b/gi, (s, m, d, y) => englishDate(s, d, m, y))
      .replace(/(\d{4})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})日?/g, (_, y, m, d) => {
        dates.push(y + '-' + Number(m) + '-' + Number(d));
        return [y, m, d].join(' ');
      })
      .replace(/(\d{1,2})月(\d{1,2})(?:日|号)?(?!\d)/g, (original, month, day) => {
        if (+month < 1 || +month > 12 || +day < 1 || +day > 31) return original;
        dates.push(Number(month) + '-' + Number(day));
        return month + ' ' + day;
      })
      .replace(/(\d)\s*percent\b/gi, '$1%')
      .replace(/(\d)\.(?=\d{3}(?:\.\d{3})*,\d)/g, '$1')
      .replace(/(\d)[, ](?=\d{3}(?!\d))/g, '$1')
      .replace(/(\d),(?=\d)/g, '$1.');
    if (chinese) {
      plain = plain.replace(/百分之\s*([一二两兩三四五六七八九十]{1,3}|\d+(?:\.\d+)?)/g,
        (_, n) => chineseNumber(n) + '%')
        .replace(/每一秒/g, '每秒')
        .replace(/第([一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九])(?=[章节節])/g,
          (_, ordinal) => '第' + chineseNumber(ordinal))
        .replace(/[一二两兩三四五六七八九十]{1,3}(?=[个個件条條岁歲天年月日次分秒%帧幀]|小[时時]|[毫微纳奈]秒|像素|畫素|$|[，。！？\s])/g, chineseNumber)
        .replace(/美元|美金|US\$|USD|\bdollars?\b/gi, '$').replace(/欧元|歐元|EUR|\beuros?\b/gi, '€').replace(/英镑|英鎊|GBP(?![a-z])/gi, '£')
        .replace(/人民币|人民幣|日元|日圆|日圓|CNY|JPY|元/gi, '¥')
        .replace(/(\d+(?:\.\d+)?)\s*(万|萬|亿|億|million\b|billion\b|thousand\b)/gi, (_, raw, unit) => {
          const power = { 万: 4, 萬: 4, 亿: 8, 億: 8, million: 6, billion: 9, thousand: 3 }[unit.toLowerCase()];
          return String(Number(raw + 'e' + power));
        });
    }
    const items = new Map(), measures = new Map();
    for (const match of plain.matchAll(/(?<![a-zA-Z0-9_])([-−])?(?:([$€£¥])\s*)?(\d+(?:\.\d+)?)(?:\s*([%$€£¥]))?/g)) {
      const [, sign, prefix, raw, suffix] = match;
      const unit = prefix || suffix;
      const number = raw.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
      const key = (sign ? '-' : '') + number + (chinese || unit === '%' ? unit || '' : '');
      items.set(key, (items.get(key) || 0) + 1);
      if (unit) continue;
      unitSuffix.lastIndex = match.index + match[0].length;
      const name = unitSuffix.exec(plain)?.[1];
      if (!name) continue;
      if (!measures.has(key)) measures.set(key, []);
      let measure = unitNames.get(name);
      // Capacity and throughput can have the same number and byte prefix.
      // In Chinese the rate may come before the amount ("每秒下载 8 MB").
      if (chinese && /^[kKMGT]i?[Bb]$/.test(measure)) {
        const left = plain.slice(Math.max(0, match.index - 16), match.index);
        const right = plain.slice(unitSuffix.lastIndex, unitSuffix.lastIndex + 16);
        if (name.endsWith('ps') || /每秒[\p{Script=Han} \t]{0,12}$/u.test(left) ||
            /\b(?:every|each) second,?\s*$/i.test(left) ||
            /^\s*(?:\/\s*(?:s(?:ec(?:ond)?)?\b|秒)|(?:per|every|each|a)\s+second\b|每秒)/i.test(right)) measure += '/s';
      }
      measures.get(key).push(measure);
    }
    return { items, dates, measures };
  }

  function preserved(source, value, target) {
    if (typeof value !== 'string' || !value.trim() || !intact(source, value, target)) return false;
    if (!/[\d０-９{$%\r\n]|<br\b|https?:\/\//i.test(source + value)) return true;
    const before = protectedParts(source);
    const after = protectedParts(value);
    if (before.parts.length !== after.parts.length || before.parts.some((part, i) => part !== after.parts[i])) return false;
    if (!/[\d０-９]/.test(before.plain + after.plain)) return true;
    if (/(?:CNY|人民币|人民幣)/i.test(before.plain) && /(?:JPY|日元|日圓)/i.test(after.plain) ||
        /(?:JPY|日元|日圓)/i.test(before.plain) && /(?:CNY|人民币|人民幣)/i.test(after.plain)) return false;
    const chinese = target.startsWith('zh');
    const actual = quantities(after.plain, chinese);
    const expected = quantities(before.plain, chinese);
    // A month name may become numeric without adding a new quantity.
    for (const [, month] of before.plain.matchAll(/\b([A-Z][a-z]+)\b/g)) {
      const n = months.indexOf(month.toLowerCase()) + 1;
      if (n && new RegExp('(?:^|\\D)' + n + '\\s*月').test(after.plain) && !expected.items.has(String(n))) {
        expected.items.set(String(n), 1);
      }
    }
    if (actual.dates.length && expected.dates.some(d => !actual.dates.includes(d))) return false;
    for (const [key, count] of expected.items) {
      if ((actual.items.get(key) || 0) < count) return false;
      const units = expected.measures.get(key);
      const translated = actual.measures.get(key);
      if (units?.length === count && translated?.length === actual.items.get(key) &&
          units.sort().join() !== translated.sort().join()) return false;
    }
    // Only disallow additional explicit numbers. Chinese classifiers such as 一个
    // may be inserted by a fluent translation even when there is no quantity.
    if (/[0-9０-９]/.test(after.plain)) {
      const explicit = quantities(after.plain.replace(/[一二两兩三四五六七八九十]+/g, ' '), chinese);
      for (const [key, count] of explicit.items) if ((expected.items.get(key) || 0) < count) return false;
    }
    return true;
  }

  self.VersoValidation = { preserved, literal };
})();
