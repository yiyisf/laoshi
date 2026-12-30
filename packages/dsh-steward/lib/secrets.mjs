// Things that must not be committed in the clear. Certain ones are recognisable anywhere; in the
// repository for documents a written-out password counts too. A finding never repeats the value.
const CERTAIN = [
  ["私钥", /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/],
  ["访问密钥", /\b(?:AKIA[0-9A-Z]{16}|LTAI[0-9A-Za-z]{12,24}|gh[pousr]_[0-9A-Za-z]{36,}|glpat-[\w-]{20,}|sk-[A-Za-z0-9_-]{32,}|xox[baprs]-[\w-]{20,})\b/],
];
const HOLDER = /^(?:\$|\{|<|%|\*|#|@|xxx|x{3,}|\.\.\.|your|example|changeme|placeholder|todo|null|none|true|false|enc\(|vault|见|向|请|由|无|空)/i;
const NAMED = /(?:^|[\s"'`|_.-])(password|passwd|pwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|密码|口令|密钥)["'`]?\s*(?:[:=：]|\|)\s*["'`]?([^\s"'`|,，;；)）]{4,})/i;
const IN_URL = /[a-z][\w+.-]*:\/\/[^\s/:@]*:([^\s/@]{3,})@|[?&](?:password|pwd|token)=([^\s&"'`]{3,})/i;

/** What a text gives away, as [line, kind]. `strict` also takes passwords that are written out. */
export function secretsIn(text, { strict = false } = {}) {
  const out = [];
  String(text).split("\n").forEach((line, i) => {
    const kind = CERTAIN.find(([, re]) => re.test(line))?.[0];
    if (kind) return out.push([i + 1, kind]);
    if (!strict) return;
    const url = IN_URL.exec(line);
    if (url && !HOLDER.test(url[1] ?? url[2])) return out.push([i + 1, "连接地址里的密码"]);
    const named = NAMED.exec(line);
    // A word of explanation is not a password; letters, digits and marks without a space are.
    if (named && !HOLDER.test(named[2]) && !/[\u4e00-\u9fff]/.test(named[2]) && !/^[A-Z][A-Z0-9_]+$/.test(named[2]) && !/[(<]$/.test(named[2])) out.push([i + 1, "写明的密码或密钥"]);
  });
  return out;
}

/** The same, for the lines a diff adds: "file:line kind". */
export function secretsAdded(diff, options) {
  const out = [];
  let file = "", line = 0;
  for (const l of diff.split("\n")) {
    if (l.startsWith("+++ ")) file = l.slice(4).replace(/^b\//, "");
    else if (l.startsWith("@@")) line = Number(/\+(\d+)/.exec(l)[1]) - 1;
    else if (l[0] === "+") {
      line++;
      for (const [, kind] of secretsIn(l.slice(1), options)) out.push(`${file}:${line} ${kind}`);
    } else if (l[0] === " ") line++;
  }
  return out;
}
