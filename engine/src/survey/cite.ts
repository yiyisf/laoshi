// A quote counts only when it is in the material word for word; whitespace may differ, because
// models re-wrap lines.

/** Where `quote` is in `text` ([from, to) in the original), ignoring whitespace; null when it is not there. */
export function locateQuote(text: string, quote: string): [number, number] | null {
  const wanted = quote.replace(/\s+/g, "");
  if (wanted === "") return null;
  const at: number[] = [];
  let packed = "";
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    packed += text[i];
    at.push(i);
  }
  const found = packed.indexOf(wanted);
  return found < 0 ? null : [at[found], at[found + wanted.length - 1] + 1];
}
