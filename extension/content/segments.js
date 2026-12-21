// One codec for webpage runs, inline links and caption text. No HTML is evaluated.
(() => {
  const SEGMENT_CHARS = 4000;

  function escapeHTML(text) {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
  }

  function splitLong(text) {
    if (text.length <= SEGMENT_CHARS) return [text];
    const pieces = [];
    let rest = text;
    while (rest.length > SEGMENT_CHARS) {
      const window = rest.slice(0, SEGMENT_CHARS);
      const cut = Math.max(window.lastIndexOf('. '), window.lastIndexOf('。'), window.lastIndexOf('! '), window.lastIndexOf('? '), window.lastIndexOf('\n'));
      let at = cut > SEGMENT_CHARS * 0.4 ? cut + 1 : SEGMENT_CHARS;
      if (/[\uD800-\uDBFF]/.test(rest[at - 1])) at -= 1;
      pieces.push(rest.slice(0, at));
      rest = rest.slice(at);
    }
    if (rest) pieces.push(rest);
    return pieces;
  }

  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  function decodeHTML(html) {
    return html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/?[a-z][^>]*>/gi, '')
      .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (match, code) => {
        if (code[0] === '#') {
          const value = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
          return Number.isFinite(value) && value <= 0x10ffff ? String.fromCodePoint(value) : match;
        }
        const name = code.toLowerCase();
        return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : match;
      });
  }

  const TAG = /<a\s+i\s*=\s*["']?(\d+)["']?[^>]*>|<\/a\s*>/gi;
  function splitTagged(html, count) {
    const output = new Array(count).fill(null);
    const order = [];
    let current = -1;
    let previous = -1;
    let leading = '';
    let last = 0;
    const append = (text) => {
      if (!text) return;
      const id = current >= 0 ? current : previous;
      if (id >= 0) output[id] = (output[id] ?? '') + text;
      else leading += text;
    };
    TAG.lastIndex = 0;
    for (let match; (match = TAG.exec(html));) {
      append(html.slice(last, match.index));
      if (match[1] !== undefined) {
        const id = Number(match[1]);
        current = id < count ? id : -1;
        if (current >= 0 && !order.includes(current)) order.push(current);
        if (current >= 0 && leading) {
          output[current] = leading + (output[current] ?? '');
          leading = '';
        }
      } else {
        if (current >= 0) previous = current;
        current = -1;
      }
      last = TAG.lastIndex;
    }
    append(html.slice(last));
    if (leading && output.every((text) => text == null)) output.fill('').splice(0, 1, leading); // 标记全丢：整句放第一处
    return { values: output.map((text) => (text == null ? null : decodeHTML(text))), order };
  }

  // 译文语序与原文不同（如 “Posted 3 hours ago” → “3 小时前发布”）：
  // 不含链接/代码时按译文顺序依次写回，读起来通顺；否则按标记对位，保证链接文字正确
  function mapParts(parts, html) {
    const { values, order } = splitTagged(html, parts.length);
    const reordered = order.some((id, index) => index > 0 && id < order[index - 1]);
    let inPlace = values;
    if (reordered && order.length === parts.length && !parts.some((part) => part.record.keep || part.record.node?.parentElement?.closest('a,button,label,b,strong,em,i,mark,s'))) {
      inPlace = order.map((id) => values[id]);
    }
    return { inPlace, values, order };
  }

  globalThis.VersoSegments = { SEGMENT_CHARS, escapeHTML, splitLong, decodeHTML, mapParts };
})();
