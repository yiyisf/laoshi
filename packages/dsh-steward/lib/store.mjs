// Missions on disk, one JSON file each, so a restart of dsh loses nothing but the running turns.
import fs from "node:fs";
import path from "node:path";

export function createStore(dir) {
  const files = path.join(dir, "missions");
  fs.mkdirSync(files, { recursive: true, mode: 0o700 });
  const missions = new Map();
  const damaged = [];
  for (const name of fs.readdirSync(files)) {
    if (!name.endsWith(".json")) continue;
    try {
      const m = JSON.parse(fs.readFileSync(path.join(files, name), "utf8"));
      if (m?.schema === 1 && m.id) missions.set(m.id, m);
      else damaged.push(name);
    } catch {
      damaged.push(name); // left in place for a person to look at
    }
  }
  return {
    dir,
    missions,
    damaged,
    save(m) {
      m.updatedAt = new Date().toISOString();
      missions.set(m.id, m);
      const file = path.join(files, `${m.id}.json`);
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(m, null, 1), { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
    },
    remove(m) {
      missions.delete(m.id);
      fs.rmSync(path.join(files, `${m.id}.json`), { force: true });
      fs.rmSync(path.join(dir, "reports", m.id), { recursive: true, force: true });
    },
    reportFile: (m, taskId) => path.join(dir, "reports", m.id, `${taskId}.md`),
    writeReport(m, taskId, body) {
      const file = this.reportFile(m, taskId);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body);
      return file;
    },
    readReport(m, taskId) {
      try {
        return fs.readFileSync(this.reportFile(m, taskId), "utf8");
      } catch {
        return null;
      }
    },
  };
}
