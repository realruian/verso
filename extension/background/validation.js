// Verify structural and numeric invariants before caching or displaying a translation.
(() => {
  // 多节点段落需要完整的编号才能把链接、强调和代码写回原位。允许调整语序。
  function intact(source, translation) {
    if (!source.startsWith('<a i=0')) return true;
    const count = source.match(/<a i=\d+/g).length;
    const seen = new Set();
    let open = false;
    for (const [, id] of translation.matchAll(/<a\s+i\s*=\s*["']?(\d+)["']?[^>]*>|<\/a\s*>/gi)) {
      if (id === undefined) {
        if (!open) return false;
        open = false;
      } else {
        const index = Number(id);
        if (open || index >= count || seen.has(index)) return false;
        seen.add(index);
        open = true;
      }
    }
    return !open && seen.size === count;
  }

  // 标签编号、网址和变量里的数字不参与数量比较。允许换序，保留重复项。
  const literal = /https?:\/\/[^\s<>"'，。！？、；：）】]+|\$?\{\{?[ \t]*[\w.-]+[ \t]*\}\}?|\$[a-zA-Z_]\w*(?:\.\w+)*|%(?:\d+\$)?[sdif]|\n/g;
  function protectedParts(text) {
    const parts = [];
    const plain = text.replace(/<br\s*\/?>|\r\n?/gi, '\n').replace(/<\/?a\b[^>]*>/gi, ' ')
      .replace(/&amp;/g, '&').replace(literal, token => {
        parts.push(token.startsWith('http') ? token.replace(/[.,;!?)]+$/, '') : token.replace(/[ \t]/g, ''));
        return ' ';
      });
    return { parts: parts.sort(), plain };
  }

  const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  function englishDate(original, day, month, year) {
    const name = month.toLowerCase().replace(/^sept$/, 'sep');
    const index = months.findIndex(item => item === name || item.slice(0, 3) === name);
    if (index < 0) return original;
    return (year ? year + '-' : '') + (index + 1) + '-' + day;
  }

  function chineseNumber(token) {
    const digit = s => '零一二三四五六七八九'.indexOf(s);
    const [a, b] = token.replace(/[两兩]/g, '二').split('十');
    const value = b === undefined ? digit(a) : (a ? digit(a) : 1) * 10 + digit(b);
    return value > 0 ? String(value) : token;
  }

  function quantities(text, chinese) {
    const dates = [];
    let plain = text.normalize('NFKC')
      .replace(/\b(\d{1,2})\s+([a-z]{3,9})\.?(?:,?\s+(\d{4}))?\b/gi, englishDate)
      .replace(/\b([a-z]{3,9})\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?\b/gi, (s, m, d, y) => englishDate(s, d, m, y))
      .replace(/(\d{4})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})日?/g, (_, y, m, d) => {
        dates.push(y + '-' + Number(m) + '-' + Number(d));
        return [y, m, d].join(' ');
      })
      .replace(/(\d)\s*percent\b/gi, '$1%')
      .replace(/(\d)\.(?=\d{3}(?:\.\d{3})*,\d)/g, '$1')
      .replace(/(\d)[, ](?=\d{3}(?!\d))/g, '$1')
      .replace(/(\d),(?=\d)/g, '$1.');
    if (chinese) {
      // 只在量词和百分比等上下文解析中文数字。
      plain = plain.replace(/百分之\s*([一二两兩三四五六七八九十]{1,3}|\d+(?:\.\d+)?)/g,
        (_, n) => chineseNumber(n) + '%')
        .replace(/第([一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九])(?=[章节節])/g,
          (_, ordinal) => '第' + chineseNumber(ordinal))
        .replace(/[一二两兩三四五六七八九十]{1,3}(?=[个個件条條岁歲天年月日次分秒%]|小[时時]|$|[，。！？\s])/g, chineseNumber)
        .replace(/美元|美金|US\$|USD|\bdollars?\b/gi, '$').replace(/欧元|歐元|EUR|\beuros?\b/gi, '€').replace(/英镑|英鎊|GBP/gi, '£')
        .replace(/人民币|人民幣|日元|日圆|日圓|CNY|JPY|元/gi, '¥')
        .replace(/(\d+(?:\.\d+)?)\s*(万|萬|亿|億|million\b|billion\b|thousand\b)/gi, (_, raw, unit) => {
          const power = { 万: 4, 萬: 4, 亿: 8, 億: 8, million: 6, billion: 9, thousand: 3 }[unit.toLowerCase()];
          return String(Number(raw + 'e' + power));
        });
    }
    const items = new Map();
    for (const [, sign, prefix, raw, suffix] of plain.matchAll(/(?<![a-zA-Z0-9_])([-−])?(?:([$€£¥])\s*)?(\d+(?:\.\d+)?)(?:\s*([%$€£¥]))?/g)) {
      const unit = prefix || suffix;
      const number = raw.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
      const key = (sign ? '-' : '') + number + (chinese || unit === '%' ? unit || '' : '');
      items.set(key, (items.get(key) || 0) + 1);
    }
    return { items, dates };
  }

  function preserved(source, value, target) {
    if (typeof value !== 'string' || !value.trim() || !intact(source, value)) return false;
    if (!/[\d０-９{$%\r\n]|<br\b|https?:\/\//i.test(source)) return true;
    const before = protectedParts(source);
    const after = protectedParts(value);
    if (before.parts.length !== after.parts.length || before.parts.some((part, i) => part !== after.parts[i])) return false;
    if (!/[\d０-９]/.test(before.plain)) return true;
    const chinese = target.startsWith('zh');
    const actual = quantities(after.plain, chinese);
    const expected = quantities(before.plain, chinese);
    if (actual.dates.length && expected.dates.some(d => !actual.dates.includes(d))) return false;
    for (const [key, count] of expected.items) {
      if ((actual.items.get(key) || 0) < count) return false;
    }
    return true;
  }

  self.VersoValidation = { preserved };
})();
