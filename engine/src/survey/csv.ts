// Reading tables people export from Excel or a defect tracker: encoding (UTF-8, UTF-16 with a BOM,
// else GB18030, which Chinese Windows Excel writes), delimiter, quoted cells with line breaks,
// dates in the usual spellings, HTML descriptions. No dependency.

/** Text of an exported table and how it was read. */
export function decodeTable(buf: Buffer): { text: string; encoding: string } {
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: new TextDecoder("utf-16le").decode(buf), encoding: "UTF-16" };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(buf), encoding: "UTF-8" };
  } catch {
    try {
      return { text: new TextDecoder("gb18030", { fatal: true }).decode(buf), encoding: "GBK" };
    } catch {
      throw new Error("看不出文件的编码（不是 UTF-8，也不是 GBK）。请在 Excel 中另存为“CSV UTF-8（逗号分隔）”再试");
    }
  }
}

/** The delimiter used most in the first record, outside quotes. */
function sniffDelimiter(text: string): string {
  const counts: Record<string, number> = { ",": 0, "\t": 0, ";": 0 };
  let quoted = false;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === "\n") break;
    else if (!quoted && c in counts) counts[c] += 1;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
}

/** Records of a delimited table; cells may be quoted, with doubled quotes and line breaks inside. Blank records are dropped. */
export function parseTable(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, "");
  const delimiter = sniffDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let opened = 0;
  let line = 1;
  const endRow = () => {
    row.push(cell);
    cell = "";
    if (row.some((c) => c.trim() !== "")) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\n") line += 1;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (c === '"' && cell === "") {
      quoted = true;
      opened = line;
    } else if (c === delimiter) {
      row.push(cell);
      cell = "";
    } else if (c === "\n") endRow();
    else if (c !== "\r") cell += c;
  }
  if (quoted) throw new Error(`第 ${opened} 行的引号没有结束，表格可能不完整，请重新导出`);
  if (cell !== "" || row.length > 0) endRow();
  return rows;
}

/** Plain text of a description that may be HTML; images are counted, not read. */
export function plainText(value: string): { text: string; images: number } {
  const images = (value.match(/<img\b/gi) ?? []).length;
  if (!/<\/?[a-z][a-z0-9]*(\s[^<>]*)?\/?>/i.test(value)) return { text: value.replace(/\r\n?/g, "\n").trim(), images };
  const text = value
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    // Only real HTML elements: "List<String>" in a description is text.
    .replace(/<\/?(p|div|span|a|b|i|u|em|strong|font|img|ul|ol|li|table|tbody|thead|tr|td|th|h[1-6]|pre|code|blockquote|hr|label|input|section)(\s[^<>]*)?\/?>/gi, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&");
  return { text: text.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(), images };
}

/** "2026/8/1 10:20", "2026年8月1日", "20260801", an Excel day number → "2026-08-01"; null when it is not clearly a date. */
export function parseDay(value: string): string | null {
  const v = value.trim();
  const m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?!\d)/.exec(v) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  let y: number, mo: number, d: number;
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else if (/^\d{5}(\.\d+)?$/.test(v)) {
    // Days since 1899-12-30, what Excel shows when a date cell is formatted as a number.
    const t = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(v)) * 86_400_000);
    [y, mo, d] = [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
  } else return null;
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (y < 1990 || y > 2100 || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return t.toISOString().slice(0, 10);
}
