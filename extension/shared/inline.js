// 只有完整、无重复、互不嵌套的编号才可写回。标签外的标点跟随前一段。
globalThis.VersoInline = (html, count) => {
  const values = new Array(count);
  const order = [];
  let open = false, end = 0, prefix = '';
  for (const match of html.matchAll(/<\/?a\b[^<>]*(?:>|(?=<)|$)/gi)) {
    const text = html.slice(end, match.index);
    if (order.length) values[order.at(-1)] += text;
    else prefix = text;
    end = match.index + match[0].length;
    if (/^<\/a\s*>$/i.test(match[0])) {
      if (!open) return null;
      open = false;
      continue;
    }
    const tag = /^<a\s+i\s*=\s*(["']?)(\d+)\1(?:\s+class\s*=\s*(["']?)notranslate\3)?\s*>$/i.exec(match[0]);
    if (open || !tag) return null;
    const id = Number(tag[2]);
    if (id >= count || values[id] !== undefined) return null;
    values[id] = prefix;
    prefix = '';
    order.push(id);
    open = true;
  }
  if (open || !count || order.length !== count) return null;
  values[order.at(-1)] += html.slice(end);
  if (!values.some(text => text.replace(/<[^>]*>|&nbsp;/gi, '').trim())) return null;
  return { values, order };
};
