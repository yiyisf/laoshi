// What workers found out about a repository, kept so that the next one does not look for it again.
//
// A note belongs to one file or directory and is worth something only while that file is as it was:
// it is kept with the file's git object id, and given out only where the same id is found. So a
// change to the file, by anyone, ends its notes; one made on a branch counts once it is merged.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { secretsIn } from "./secrets.mjs";

const PER_REPORT = 8;
const PER_FILE = 3;
const PER_REPOSITORY = 400;

/** `{ where, what }` entries as a worker wrote them, or none. Nothing that looks like a secret is kept. */
export function readNotes(input) {
  return (Array.isArray(input) ? input : [])
    .filter((n) => n && typeof n === "object" && typeof n.where === "string" && typeof n.what === "string")
    .map((n) => ({ where: n.where.trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/:\d[\d,:-]*$/, "").replace(/\/+$/, ""), what: n.what.replace(/\s+/g, " ").trim().slice(0, 300) }))
    .filter((n) => n.where && n.what && !path.posix.isAbsolute(n.where) && !/^[A-Za-z]:/.test(n.where) && !secretsIn(n.what, { strict: true }).length)
    .slice(0, PER_REPORT);
}

export function createNotes(dir, git) {
  const fileOf = (repo) => path.join(dir, "notes", `${crypto.createHash("sha256").update(path.resolve(repo)).digest("hex").slice(0, 16)}.json`);
  const load = (repo) => {
    try {
      const x = JSON.parse(fs.readFileSync(fileOf(repo), "utf8"));
      return Array.isArray(x?.notes) ? x.notes : [];
    } catch {
      return [];
    }
  };
  return {
    /** Keep what was found in `commit`; what names nothing in it is dropped. */
    async keep(repo, commit, notes, from = "") {
      if (!notes.length) return 0;
      const ids = await git.objects(repo, commit, notes.map((n) => n.where));
      const good = notes.filter((n) => ids.has(n.where)).map((n) => ({ ...n, ...ids.get(n.where), from, at: new Date().toISOString() }));
      if (!good.length) return 0;
      const seen = new Map();
      const all = [...good, ...load(repo)].filter((n, i, l) => {
        if (l.findIndex((o) => o.where === n.where && o.what === n.what && o.id === n.id) !== i) return false;
        const key = `${n.where}\n${n.id}`;
        seen.set(key, (seen.get(key) ?? 0) + 1);
        return seen.get(key) <= PER_FILE;
      });
      const file = fileOf(repo);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify({ repo: path.resolve(repo), notes: all.slice(0, PER_REPOSITORY) }, null, 1), { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
      return good.length;
    },
    /** What still holds in `commit`: first what `about` mentions, then the newest, within `room` characters. */
    async recall(repo, commit, { about = "", room = 2500 } = {}) {
      const all = load(repo);
      if (!all.length) return [];
      const ids = await git.objects(repo, commit, [...new Set(all.map((n) => n.where))]);
      const text = about.toLowerCase();
      const words = (n) => {
        const base = path.posix.basename(n.where).toLowerCase();
        return text.includes(n.where.toLowerCase()) ? 2 : base.length > 3 && text.includes(base.replace(/\.[^.]+$/, "")) ? 1 : 0;
      };
      const out = [];
      // A directory's id changes with everything in it; that it is still there has to do.
      for (const n of all.filter((x) => ids.has(x.where) && (x.type === "tree" || ids.get(x.where).id === x.id)).map((n, i) => ({ n, i, w: words(n) })).sort((a, b) => b.w - a.w || a.i - b.i).map((x) => x.n)) {
        room -= n.where.length + n.what.length + 6;
        if (room < 0) break;
        out.push({ where: n.where, what: n.what });
      }
      return out;
    },
  };
}
