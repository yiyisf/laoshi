// The part of YAML that interface files are written in: maps, lists, scalars, quoted and block text,
// and short [a, b] / {a: b} forms. Anything else (anchors, tags, several documents) is refused with
// an error, so a file is either read right or not at all.
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

export function parseYaml(source) {
  const lines = [];
  source.replace(/^\uFEFF/, "").split(/\r?\n/).forEach((raw, n) => {
    if (/^\t+\S/.test(raw)) throw new Error(`第 ${n + 1} 行用了制表符缩进`);
    lines.push({ raw, n: n + 1, indent: raw.length - raw.trimStart().length, text: raw.trim() });
  });
  let i = 0;
  const skip = () => {
    while (i < lines.length && (!lines[i].text || lines[i].text[0] === "#")) i++;
    return lines[i];
  };
  const fail = (l, why) => { throw new Error(`第 ${l.n} 行${why}`); };
  if (skip()?.text === "---") i++;

  /** Without a comment at its end; quotes are respected. */
  const clean = (s) => {
    let q = null;
    for (let k = 0; k < s.length; k++) {
      if (q) (s[k] === "\\" && q === '"' ? k++ : s[k] === q && (q = null));
      else if ((s[k] === '"' || s[k] === "'") && (k === 0 || /[\s[{,:]/.test(s[k - 1]))) q = s[k];
      else if (s[k] === "#" && (k === 0 || /\s/.test(s[k - 1]))) return s.slice(0, k).trim();
    }
    return s.trim();
  };
  function scalar(s, l) {
    if (s === "" || s === "~" || s === "null") return null;
    if (s === "true" || s === "false") return s === "true";
    if (NUMBER.test(s)) return Number(s);
    if (s[0] === '"') {
      if (!/^"(?:\\.|[^"\\])*"$/.test(s)) fail(l, "的引号没有在同一行结束");
      return JSON.parse(s);
    }
    if (s[0] === "'") {
      if (!/^'(?:''|[^'])*'$/.test(s)) fail(l, "的引号没有在同一行结束");
      return s.slice(1, -1).replace(/''/g, "'");
    }
    if (s[0] === "[" || s[0] === "{") return flow(s, l);
    if (/^[&*!@`%]/.test(s)) fail(l, "用了不支持的写法");
    return s;
  }
  function flow(s, l) {
    let k = 0;
    const ws = () => { while (/\s/.test(s[k] ?? "")) k++; };
    const item = (ends) => {
      ws();
      if (s[k] === "[" || s[k] === "{") return nested();
      const from = k;
      if (s[k] === '"' || s[k] === "'") {
        const q = s[k++];
        while (k < s.length && s[k] !== q) k += s[k] === "\\" && q === '"' ? 2 : 1;
        k++;
      } else while (k < s.length && !ends.includes(s[k]) && !(s[k] === ":" && /\s|$/.test(s[k + 1] ?? "") && ends.includes(":"))) k++;
      const v = scalar(s.slice(from, k).trim(), l);
      ws();
      return v;
    };
    const nested = () => {
      const list = s[k] === "[";
      const end = list ? "]" : "}";
      const out = list ? [] : {};
      for (k++, ws(); s[k] !== end; ws()) {
        if (k >= s.length) fail(l, "的括号没有在同一行结束");
        if (list) out.push(item(",]"));
        else {
          const from = k;
          const key = item(",}:");
          if (s[k] !== ":" || k === from) fail(l, "看不懂");
          k++;
          out[key] = item(",}");
        }
        ws();
        if (s[k] === ",") k++;
        else if (s[k] !== end) fail(l, "看不懂");
      }
      k++;
      ws();
      return out;
    };
    const v = nested();
    if (k < s.length) fail(l, "看不懂");
    return v;
  }
  /** `key: rest`, or null. */
  const pair = (s) => {
    const m = /^("(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^\s"'[{&*!#-][^#]*?|-[^\s#][^#]*?)\s*:(?:\s+([\s\S]*))?$/.exec(s);
    if (!m) return null;
    // The first ": " ends a plain key.
    if (!/^["']/.test(m[1])) {
      const at = s.search(/:(?:\s|$)/);
      return [s.slice(0, at).trim(), s.slice(at + 1).trim()];
    }
    return [scalar(m[1]), m[2] ?? ""];
  };
  function block(style, parent) {
    const body = [];
    let indent = null;
    for (; i < lines.length; i++) {
      const l = lines[i];
      if (l.text && l.indent <= parent) break;
      if (l.text) indent ??= l.indent;
      body.push(l.raw.slice(indent ?? 0));
    }
    while (body.length && !body.at(-1).trim()) body.pop();
    const text = style[0] === "|" ? body.join("\n") : body.join(" ");
    return style.includes("-") ? text : `${text}\n`;
  }
  /** What stands behind `key:` or `-` whose own column is `parent`. */
  function value(rest, l, parent, listMayAlign) {
    let s = clean(rest);
    // Quoted text may go on over lines: a line break is a space, an empty line a break.
    for (const whole = { '"': /^"(?:\\[\s\S]|[^"\\])*"/, "'": /^'(?:''|[^'])*'/ }[rest[0]]; whole && !whole.test(rest); s = clean(rest)) {
      let breaks = 0;
      while (i < lines.length && !lines[i].text) (i++, breaks++);
      if (i >= lines.length || lines[i].indent <= parent) fail(l, "的引号没有结束");
      const glued = !breaks && rest[0] === '"' && /(?:^|[^\\])(?:\\\\)*\\$/.test(rest);
      const br = rest[0] === '"' ? "\\n" : "\n";
      rest = (glued ? rest.slice(0, -1) : rest + (breaks ? br.repeat(breaks) : " ")) + lines[i++].text;
    }
    if (/^[|>][+-]?$/.test(s)) return block(s, parent);
    if (s) {
      const next = lines[i];
      const more = [];
      if (!/^["'[{]/.test(s)) while (i < lines.length && lines[i].text && lines[i].indent > parent && lines[i].text[0] !== "#") more.push(clean(lines[i++].text)); // a plain text may go on
      if (more.some((m) => pair(m))) fail(next, "的缩进不对");
      return more.length ? [s, ...more].join(" ") : scalar(s, l);
    }
    const next = skip();
    if (!next || next.indent < parent || (next.indent === parent && !(listMayAlign && /^-(\s|$)/.test(next.text)))) return null;
    return node(next.indent);
  }
  function node(indent) {
    const first = skip();
    if (/^-(\s|$)/.test(first.text)) {
      const out = [];
      for (let l; (l = skip()) && l.indent === indent && /^-(\s|$)/.test(l.text); ) {
        const rest = l.text.slice(1).trimStart();
        const column = indent + l.text.length - rest.length;
        if (/^-(\s|$)/.test(rest) || (rest && !/^[[{]/.test(rest) && pair(clean(rest)))) {
          Object.assign(l, { indent: column, text: rest, raw: " ".repeat(column) + rest }); // a map or list that starts on the dash's line
          out.push(node(column));
        } else (i++, out.push(value(rest, l, indent, false)));
      }
      if (skip()?.indent > indent) fail(skip(), "的缩进不对");
      return out;
    }
    if (!pair(clean(first.text))) return (i++, value(first.text, first, indent - 1, false));
    const out = {};
    for (let l; (l = skip()) && l.indent === indent; ) {
      const p = /^-(\s|$)/.test(l.text) ? null : pair(l.text);
      if (!p) fail(l, "看不懂");
      if (p[0] === "<<") fail(l, "用了不支持的写法");
      i++;
      out[p[0]] = value(p[1], l, indent, true);
    }
    if (skip()?.indent > indent) fail(skip(), "的缩进不对");
    return out;
  }
  const start = skip();
  if (!start) return null;
  const v = node(start.indent);
  if (skip()) fail(skip(), lines[i].text === "---" ? "开始了另一个文档" : "看不懂");
  return v;
}
