// The part that must not depend on a model's attention: which task runs when, in which worktree,
// whether it passed, whether it goes round again, when it is merged, and what a restart picks up.
//
// A task goes through phases:  work → check → review → merge → done
// Any phase can send it back to `work` with the reason; after `maxRounds` of that it is `blocked`
// and the steward (a model, in the person's chat) hears about it. Every worker turn is a fresh
// agent in the task's own worktree, so a first run, a rework and a resume after a restart are the
// same operation with a different briefing.
//
// The engine knows nothing about dsh. Everything it needs from the host comes through `ports`:
//   spawn({ mission, task, role, label, prompt, cwd }) → { childId, result: Promise<{ stopReason, text, diagnostic }>, dispose() }
//   run({ mission, command, cwd, signal, timeoutMs }) → { ok, code, output, timedOut }
//   steer(mission, childId, text), notify(mission, text), usage(childId) → number | null
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { samePath } from "./git.mjs";
import { dependents, normalizeTasks, PlanError } from "./graph.mjs";
import { checkFeedback, readVerdict, readWorkerReport, reviewerPrompt, reviewFeedback, workerPrompt } from "./prompts.mjs";

export const DEFAULTS = {
  concurrency: 3, // per chat: a chat's agents share one pool in dsh
  maxAgents: 6, // all chats together: what this machine and the model quota carry
  maxRounds: 3,
  taskTimeoutMinutes: 45,
  checkTimeoutMinutes: 10,
  tokenBudget: 0, // per mission; 0 is no limit
  autoArchiveDays: 14, // 0 is never
  links: ["node_modules"],
  faultDelayMs: 5_000,
  capacityDelayMs: 15_000,
  noticeDelayMs: 1_200,
};
const MAX_FAULTS = 3;
const MAX_RESUMES = 5;
const tail = (s, n = 4000) => (s.length > n ? `…${s.slice(-n)}` : s);
const now = () => new Date().toISOString();
const RANK = { high: 0, normal: 1, low: 2 };
const OVER = ["finished", "delivered", "cancelled"];
export const tokensOf = (m) => m.tasks.reduce((n, t) => n + t.attempts.reduce((k, a) => k + (a.tokens ?? 0), 0), 0);

/** Raised inside a task's run to leave it: the mission was paused, or the task cancelled. */
class Leave extends Error {}

export class Engine {
  constructor({ store, git, ports, roles, config = {}, log = () => {} }) {
    this.store = store;
    this.git = git;
    this.ports = ports;
    this.roles = roles;
    this.config = { ...DEFAULTS, ...Object.fromEntries(Object.entries(config).filter(([, v]) => v !== undefined)) };
    this.log = log;
    this.live = new Map(); // "mission/task" → { controller, childId }
    this.activity = new Map(); // childId → { text, count, at }
    this.locks = new Map();
    this.listeners = new Set();
    this.notices = new Map();
    this.launching = new Set();
    this.closed = false;
  }

  // ---- reading

  mission(id) {
    const m = this.store.missions.get(id);
    if (!m) throw new Error(`没有编号为 ${id} 的任务单`);
    return m;
  }
  task(m, id) {
    const t = m.tasks.find((x) => x.id === id);
    if (!t) throw new Error(`任务单 ${m.id} 里没有任务 ${id}，现有：${m.tasks.map((x) => x.id).join("、")}`);
    return t;
  }
  list(sessionId) {
    return [...this.store.missions.values()].filter((m) => !sessionId || m.sessionId === sessionId).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }
  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  changed(m) {
    for (const fn of this.listeners) fn(m);
  }
  save(m) {
    this.store.save(m);
    this.changed(m);
  }
  event(m, text, extra = {}) {
    m.events.push({ at: now(), text, ...extra });
    if (m.events.length > 300) m.events.splice(0, m.events.length - 300);
    this.log({ mission: m.id, event: text, ...extra });
  }
  noteActivity(childId, text) {
    const a = this.activity.get(childId);
    if (!a) return;
    Object.assign(a, { text, count: a.count + 1, at: Date.now() });
    this.changed(this.store.missions.get(a.mission));
  }
  /** The mission and task a worker belongs to, while it runs. */
  owner(childId) {
    const a = this.activity.get(childId);
    return a ? { mission: this.store.missions.get(a.mission), taskId: a.task } : null;
  }

  // ---- what the steward asks for

  /** `after` names a mission that must be merged (or finished) first; until then this one is queued. */
  async start({ sessionId, callId, title, goal, directory, tasks, checks, project, priority, after }) {
    const planned = normalizeTasks(tasks, { roles: this.roles });
    if (typeof goal !== "string" || goal.trim().length < 5) throw new PlanError(["goal 要写清这件事做成什么样"]);
    if (after) this.mission(after);
    const m = {
      schema: 1,
      id: `m${new Date().toISOString().slice(5, 10).replace("-", "")}-${crypto.randomBytes(3).toString("hex")}`,
      title: String(title ?? "").trim().slice(0, 80) || goal.trim().slice(0, 40),
      goal: goal.trim(),
      sessionId,
      callId: callId ?? null,
      directory,
      project: project?.name ?? path.basename(directory),
      conventions: project?.notes ?? "",
      taskChecks: project?.taskChecks ?? [],
      priority: priority in RANK ? priority : "normal",
      kind: "plain",
      status: "queued",
      checks: [...new Set([...(Array.isArray(checks) ? checks : []), ...(project?.checks ?? [])].map((c) => String(c).trim()).filter(Boolean))],
      tasks: [],
      events: [],
      createdAt: now(),
    };
    m.tasks = planned.map((t) => this.newTask(t, m));
    if (after && !this.cleared(after)) {
      m.after = after;
      this.event(m, `排队：等“${this.mission(after).title}”完成后开始`);
      this.save(m);
      return m;
    }
    await this.setup(m);
    this.pump();
    return m;
  }

  /** Has what a queued mission waits for reached the person's branch? A deleted one no longer holds anyone. */
  cleared(id) {
    const dep = this.store.missions.get(id);
    return !dep || dep.status === "delivered" || dep.status === "finished";
  }

  /** From here on the mission has its own branch, cut from what the person's branch holds now. */
  async setup(m) {
    const repo = await this.git.inspect(m.directory);
    if (repo) {
      Object.assign(m, { kind: "git", repo: repo.root, baseBranch: repo.branch, baseCommit: repo.head, branch: `steward/${m.id}/main`, dirtyAtStart: repo.dirty });
      m.tree = await this.locked(`repo:${m.repo}`, () => this.git.addWorktree(m.repo, this.treeDir(m, "main"), m.branch, repo.head));
      this.link(m, m.tree);
    }
    m.status = "running";
    m.startedAt = now();
    delete m.problem;
    this.event(m, `开始：${m.tasks.length} 个任务`);
    this.save(m);
  }

  /** Start queued missions whose turn has come; say so once when it never will by itself. */
  async advance() {
    for (const m of this.list()) {
      if (m.status !== "queued" || this.launching.has(m.id)) continue;
      const dep = this.store.missions.get(m.after);
      if (dep?.status === "cancelled" && !m.problem) {
        m.problem = `它在等的“${dep.title}”已经取消`;
        this.event(m, m.problem, { level: "warn" });
        this.save(m);
        this.notice(m, `${m.problem}。要不要照样开始，请和用户确认：开始用 resume，不做了用 cancel_mission。`);
      } else if (this.cleared(m.after)) await this.launch(m);
    }
  }

  async launch(m) {
    if (this.launching.has(m.id)) return;
    this.launching.add(m.id);
    try {
      await this.setup(m);
    } catch (e) {
      m.problem = `没能开始：${e?.message ?? e}`;
      this.event(m, m.problem, { level: "warn" });
      this.save(m);
      this.notice(m, m.problem);
    } finally {
      this.launching.delete(m.id);
    }
    this.pump();
  }

  addTasks(id, input) {
    const m = this.mission(id);
    this.assertOpen(m);
    const added = normalizeTasks(input, { roles: this.roles, existing: m.tasks });
    m.tasks.push(...added.map((t) => this.newTask(t, m)));
    this.event(m, `追加任务：${added.map((t) => t.title).join("、")}`);
    this.wake(m);
    this.save(m);
    this.pump();
    return m;
  }

  /** Give a stuck task another set of rounds, with what the person or the steward decided. */
  retry(id, taskId, message = "") {
    const m = this.mission(id);
    this.assertOpen(m);
    const t = this.task(m, taskId);
    if (t.status !== "blocked") throw new Error(`任务 ${taskId} 现在是“${STATUS[t.status]}”，只有卡住的任务可以重试；要给进行中的任务补充说明，用 message`);
    t.feedback = [message.trim() ? `## 对你上次提出的问题的答复\n\n${message.trim()}` : "", t.problem?.feedback ?? (t.problem ? `## 上次停下的原因\n\n${t.problem.text}` : "")].filter(Boolean).join("\n\n");
    // Guidance that changes the task has to reach the reviewer too, or it judges by the old brief.
    if (message.trim()) t.brief += `\n\n补充说明：${message.trim()}`;
    Object.assign(t, { status: "waiting", phase: "work", next: t.next === "conflict" ? "conflict" : t.problem?.asks ? "answer" : t.attempts.length ? "rework" : "first", round: 0, faults: 0, resumes: 0, problem: null });
    this.event(m, `重试：${t.title}`, { task: t.id });
    this.wake(m);
    this.save(m);
    this.pump();
    return m;
  }

  /** Say something to the worker while it works; it reads it at its next step. */
  async message(id, taskId, message) {
    const m = this.mission(id);
    const t = this.task(m, taskId);
    const live = this.live.get(`${m.id}/${t.id}`);
    if (t.status !== "running" || t.phase !== "work" || !live?.childId) throw new Error(`任务 ${taskId} 现在没有执行者在工作（${STATUS[t.status]}），补充说明没有送出`);
    await this.ports.steer(m, live.childId, message);
    t.brief += `\n\n补充说明：${message.trim()}`;
    this.event(m, `补充说明给：${t.title}`, { task: t.id });
    this.save(m);
    return m;
  }

  async cancelTask(id, taskId) {
    const m = this.mission(id);
    this.assertOpen(m);
    const t = this.task(m, taskId);
    if (t.status === "done") throw new Error(`任务 ${taskId} 已经完成并合并，不能取消；要撤回它的改动，请追加一个任务`);
    const gone = [t, ...dependents(m.tasks, t.id)].filter((x) => x.status !== "cancelled" && x.status !== "done");
    for (const x of gone) x.status = "cancelled";
    this.event(m, `取消：${gone.map((x) => x.title).join("、")}`);
    this.save(m);
    await Promise.all(gone.map((x) => this.halt(m, x.id)));
    for (const x of gone) await this.shelve(m, x);
    this.settle(m);
    this.pump();
    return { mission: m, cancelled: gone.map((x) => x.id) };
  }

  /** No new work starts; a phase under way finishes first. */
  pause(id) {
    const m = this.mission(id);
    if (m.status !== "running") throw new Error(`任务单现在是“${MISSION_STATUS[m.status]}”，不能暂停`);
    m.status = "paused";
    this.event(m, "暂停");
    this.save(m);
    return m;
  }
  resume(id) {
    const m = this.mission(id);
    if (m.status === "queued") {
      this.launch(m);
      return m;
    }
    if (m.status !== "paused") throw new Error(`任务单现在是“${MISSION_STATUS[m.status]}”，不需要继续`);
    // Going on past a spent budget grants another one, not a mission without limits.
    if (m.overBudget) m.budget = tokensOf(m) + this.config.tokenBudget;
    delete m.overBudget;
    m.status = "running";
    this.event(m, "继续");
    this.save(m);
    this.settle(m);
    this.pump();
    return m;
  }

  async cancel(id) {
    const m = this.mission(id);
    this.assertOpen(m);
    m.status = "cancelled";
    m.endedAt = now();
    delete m.problem;
    this.event(m, "任务单取消");
    const open = m.tasks.filter((t) => t.status !== "done" && t.status !== "cancelled");
    for (const t of open) t.status = "cancelled";
    this.save(m);
    await Promise.all([...open.map((t) => this.halt(m, t.id)), this.halt(m, "")]);
    for (const t of open) await this.shelve(m, t);
    if (m.tree) await this.dropTree(m, m);
    this.save(m);
    await this.advance();
    this.pump();
    return m;
  }

  setPriority(id, priority) {
    const m = this.mission(id);
    if (!(priority in RANK)) throw new Error(`priority 只能是 ${Object.keys(RANK).join("、")}`);
    m.priority = priority;
    this.save(m);
    this.pump();
    return m;
  }

  // ---- putting finished work away

  archive(id) {
    const m = this.mission(id);
    if (!OVER.includes(m.status)) throw new Error(`任务单现在是“${MISSION_STATUS[m.status]}”，结束后才能归档${m.status === "ready" ? "；要么合并，要么放弃合并" : ""}`);
    m.archivedAt ??= now();
    this.save(m);
    return m;
  }
  unarchive(id) {
    const m = this.mission(id);
    delete m.archivedAt;
    m.keptAt = now(); // or the next sweep would put it straight back
    this.save(m);
    return m;
  }
  /** Forget an archived mission: its record and reports. Commits and branches stay in the repository. */
  remove(id) {
    const m = this.mission(id);
    if (!m.archivedAt) throw new Error("先归档，再删除");
    this.store.remove(m);
    this.changed(m);
  }
  sweep() {
    const days = this.config.autoArchiveDays;
    if (!days) return;
    for (const m of this.list()) {
      if (m.archivedAt || !OVER.includes(m.status)) continue;
      if (Date.now() - Date.parse(m.keptAt ?? m.endedAt ?? m.updatedAt) > days * 86_400_000) this.archive(m.id);
    }
  }

  /** Why the result cannot be merged into the person's branch right now, or null. */
  async deliverable(id) {
    const m = this.mission(id);
    if (m.kind !== "git" || !m.tasks.some((t) => t.writes && t.status === "done")) return "这份任务单没有要合并的改动";
    if (m.status !== "ready") return `任务单现在是“${MISSION_STATUS[m.status]}”，全部任务完成并通过总检查后才能合并`;
    const at = await this.git.inspect(m.repo);
    if (!m.baseBranch) return `开始时仓库不在任何分支上，不知道该合到哪里。结果在分支 ${m.branch}，请用户自己合并`;
    if (at?.branch !== m.baseBranch) return `仓库现在在分支 ${at?.branch ?? "（无）"}，任务单是从 ${m.baseBranch} 开始的。请用户切回 ${m.baseBranch}，或自己合并分支 ${m.branch}`;
    if (at.dirty) return `仓库里有 ${at.dirty} 处没提交的改动，直接合并可能弄乱它们。请用户先提交或收起，再来合并`;
    return null;
  }

  /**
   * Merge into the person's branch. When that branch has moved since the mission began (another
   * mission was merged, say), what was checked is not what would result: the new commits are brought
   * in and the closing checks run again first.
   */
  async deliver(id) {
    const m = this.mission(id);
    const ready = await this.deliverable(id);
    if (ready) throw new Error(ready);
    return this.locked(`deliver:${m.repo}`, async () => {
      const problem = await this.deliverable(id); // it may have waited behind another delivery
      if (problem) throw new Error(problem);
      const { head } = await this.git.inspect(m.repo);
      m.status = "delivering";
      this.save(m);
      try {
        if (!(await this.git.isAncestor(m.repo, head, m.branch))) await this.catchUp(m, head);
        await this.locked(`repo:${m.repo}`, async () => {
          const at = await this.git.inspect(m.repo);
          if (at.head !== head || at.branch !== m.baseBranch || at.dirty) throw new Error("仓库刚刚又有变化，没有合并。请再试一次");
          const r = await this.git.merge(m.repo, m.repo, m.branch, `${m.title}\n\n由 DSH 总管安排完成（${m.id}）`);
          if (!r.ok) throw new Error(`和 ${m.baseBranch} 上的改动冲突：${r.conflicts.join("、")}。仓库已恢复原样`);
          m.status = "delivered";
          m.deliveredAt = now();
          m.deliveredCommit = await this.git.head(m.repo);
          this.event(m, `合并到 ${m.baseBranch}`, { level: "ok" });
          await this.dropTree(m, m);
          for (const b of [...m.tasks.map((t) => t.branch).filter(Boolean), m.branch]) await this.git.deleteMerged(m.repo, b);
        });
      } catch (e) {
        if (m.status === "delivering") m.status = "ready";
        throw e;
      } finally {
        this.save(m);
        this.pump();
      }
      this.advance();
      return m;
    });
  }

  /** Bring `head` into the mission's branch. Throws when it cannot be merged yet, with what happens next. */
  async catchUp(m, head) {
    this.event(m, `${m.baseBranch} 有新提交，先合进来再检查一遍`);
    this.save(m);
    const r = await this.git.merge(m.tree, m.repo, head, `合并 ${m.baseBranch} 的新提交`);
    if (!r.ok) {
      const n = m.tasks.filter((t) => t.mergeFrom).length + 1;
      m.tasks.push(
        this.newTask({
          id: `sync-${n}`, title: `和 ${m.baseBranch} 的新改动合在一起`, role: "builder", writes: true, dependsOn: [], checks: [], review: true, mergeFrom: head,
          brief: `这份任务单做完以后，${m.baseBranch} 上又有了别的改动，和这里的改动冲突。请解决冲突，让两边的功能都保持完整。`,
          acceptance: ["没有遗留的冲突标记", `${m.baseBranch} 上的新改动没有丢失或被改坏`, "这份任务单原有的改动仍然有效"],
        }, m),
      );
      m.status = "running";
      this.event(m, `和 ${m.baseBranch} 的新改动冲突，已安排任务处理`, { level: "warn" });
      throw new Error(`${m.baseBranch} 上有新的改动和这里冲突（${r.conflicts.join("、")}）。还没有合并，已经自动安排一个任务来处理，处理并检查通过后会再次等待合并`);
    }
    m.baseCommit = head;
    if (m.checks.length) {
      const failed = await this.runChecks(m, m.checks, m.tree.path, new AbortController().signal, (x) => (m.lastChecks = x));
      await this.git.discard(m.tree, this.config.links);
      if (failed) {
        m.status = "attention";
        m.problem = `和 ${m.baseBranch} 的新改动合在一起后，检查没通过：${failed.command}`;
        this.event(m, m.problem, { level: "warn" });
        throw new Error(`${m.problem}。还没有合并。请追加一个修复任务。输出末尾：\n${tail(failed.tail, 1500)}`);
      }
    }
    const stat = await this.git.diffStat(m.tree, head);
    m.stat = { files: stat.files.length, add: stat.add, del: stat.del };
  }

  // ---- after a restart

  /** Take up what was running when the process ended. */
  recover() {
    for (const m of this.store.missions.values()) {
      if (m.status === "delivering") {
        m.status = "ready";
        this.save(m);
      }
      if (!["running", "paused"].includes(m.status)) continue;
      let touched = false;
      for (const t of m.tasks) {
        if (t.status !== "running") continue;
        touched = true;
        const last = t.attempts.at(-1);
        if (last && !last.endedAt) Object.assign(last, { endedAt: now(), outcome: "dsh 重启，中断" });
        t.status = "waiting";
        if (t.phase === "work" && last) t.next = t.next === "conflict" ? "conflict" : "resume";
        if (++t.resumes > MAX_RESUMES) this.block(m, t, "反复中断，没能做完", { quiet: true });
      }
      if (touched) {
        this.event(m, "dsh 重启后接着做");
        this.save(m);
      }
      for (const a of m.tasks.flatMap((t) => t.attempts)) if (a.childId && a.endedAt && !a.tokens) this.countUsage(m, a);
      this.settle(m);
    }
    this.sweep();
    this.pump();
    this.advance();
  }

  async close() {
    this.closed = true;
    for (const n of this.notices.values()) clearTimeout(n.timer);
    const running = [...this.live.values()];
    for (const l of running) l.controller.abort(new Leave("closing"));
    await Promise.allSettled(running.map((l) => l.done));
  }

  // ---- scheduling

  newTask(t, m) {
    const checks = t.writes ? [...new Set([...t.checks, ...(m.taskChecks ?? [])])] : t.checks;
    return { ...t, checks, status: "waiting", phase: "work", next: "first", round: 0, faults: 0, resumes: 0, attempts: [], summary: null, problem: null, feedback: "", tree: null, branch: null };
  }
  /** New work arrived: go on, unless the mission is being held. */
  wake(m) {
    if (!["paused", "queued"].includes(m.status)) m.status = "running";
    if (m.status !== "queued") delete m.problem;
    delete m.endedAt;
  }
  assertOpen(m) {
    if (m.status === "delivering") throw new Error("正在合并，请稍后再试");
    if (["delivered", "cancelled"].includes(m.status)) throw new Error(`任务单 ${m.id} 已经${MISSION_STATUS[m.status]}，请新开一份`);
  }

  /** Start whatever can start: urgent missions first, then the older ones. */
  pump() {
    if (this.closed) return;
    const missions = this.list().reverse().sort((a, b) => (RANK[a.priority] ?? 1) - (RANK[b.priority] ?? 1));
    const chat = new Map();
    let total = 0;
    for (const key of this.live.keys()) {
      if (key.endsWith("/")) continue; // closing checks: no agent
      const s = this.store.missions.get(key.split("/")[0]).sessionId;
      chat.set(s, (chat.get(s) ?? 0) + 1);
      total++;
    }
    for (const m of missions) {
      if (m.status !== "running") continue;
      for (const t of m.tasks) {
        if (total >= this.config.maxAgents) return;
        if ((chat.get(m.sessionId) ?? 0) >= this.config.concurrency) break;
        if (t.status !== "waiting" || this.live.has(`${m.id}/${t.id}`)) continue;
        if (!t.dependsOn.every((d) => m.tasks.find((x) => x.id === d)?.status === "done")) continue;
        // Without git there is one shared directory: whoever writes has it alone.
        if (m.kind === "plain") {
          const busy = [...this.store.missions.values()].flatMap((x) => (x.kind === "plain" && samePath(x.directory, m.directory) ? x.tasks.filter((y) => y.status === "running") : []));
          if (busy.length && (t.writes || busy.some((y) => y.writes))) continue;
        }
        total++;
        chat.set(m.sessionId, (chat.get(m.sessionId) ?? 0) + 1);
        this.drive(m, t);
      }
    }
  }

  drive(m, t) {
    const key = `${m.id}/${t.id}`;
    const entry = { controller: new AbortController(), childId: null, done: null };
    this.live.set(key, entry);
    t.status = "running";
    t.startedAt ??= now();
    this.save(m);
    entry.done = this.runTask(m, t, entry)
      .catch((e) => {
        if (e instanceof Leave || entry.controller.signal.aborted) return;
        this.log({ mission: m.id, task: t.id, error: String(e?.stack ?? e).slice(0, 1500) });
        this.block(m, t, `程序处理时出错：${e?.message ?? e}`);
      })
      .finally(() => {
        this.live.delete(key);
        if (this.closed) return;
        if (t.status === "running") t.status = "waiting"; // paused between phases
        this.save(m);
        this.settle(m);
        this.pump();
      });
  }

  async runTask(m, t, entry) {
    const { signal } = entry.controller;
    if (m.kind === "git" && !t.tree) {
      t.branch = `steward/${m.id}/${t.id}`;
      t.tree = await this.locked(`repo:${m.repo}`, () => this.git.addWorktree(m.repo, this.treeDir(m, t.id), t.branch, m.branch));
      this.link(m, t.tree);
      t.base = await this.git.head(t.tree);
      this.save(m);
    }
    if (t.mergeFrom && !t.merged) {
      const r = await this.git.merge(t.tree, m.repo, t.mergeFrom, `合并 ${m.baseBranch} 的新提交`, { keep: true });
      t.merged = true;
      if (r.ok) this.go(t, "check");
      else Object.assign(t, { conflicts: r.conflicts, next: "conflict", feedback: `## 冲突的文件\n\n${r.conflicts.map((f) => `- ${f}`).join("\n")}` });
      this.save(m);
    }
    while (t.status === "running") {
      if (signal.aborted) throw new Leave();
      if (m.status !== "running") throw new Leave("paused");
      await this[`phase_${t.phase}`](m, t, entry);
      this.save(m);
    }
  }

  // ---- phases

  async phase_work(m, t, entry) {
    const kind = t.next;
    const r = await this.agentTurn(m, t, entry, {
      role: t.role,
      kind,
      prompt: workerPrompt({ mission: m, task: t, kind, feedback: t.feedback, readReport: (id) => this.store.readReport(m, id) }),
    });
    if (!r) return; // a fault, already dealt with
    const report = readWorkerReport(r.text);
    if (report.status === "blocked") return this.block(m, t, report.question, { asks: true });
    t.summary = report.summary;
    if (!t.writes) {
      if (!report.body) return this.again(m, t, "resume", "## 上一轮没有交报告\n\n最后一条消息是空的。请给出完整报告。", "没有交报告");
      this.store.writeReport(m, t.id, report.body);
      return this.finish(m, t);
    }
    if (m.kind === "plain") return this.go(t, "check");

    const merging = t.next === "conflict";
    if (merging) {
      const left = this.git.unresolved(t.tree, t.conflicts ?? []);
      if (left.length) return this.again(m, t, "conflict", `## 还有没解决的冲突\n\n${left.map((f) => `- ${f}`).join("\n")}`, "冲突没有解决完");
    }
    await this.git.commitAll(t.tree, m.repo, `${t.title}\n\n${t.summary ?? ""}`.trim(), this.config.links);
    const stat = await this.git.diffStat(t.tree, t.base);
    if (!stat.files.length) {
      if (t.emptyOnce) return this.block(m, t, `执行者两次都没有产生任何改动。它的说明：${t.summary || "（无）"}`);
      t.emptyOnce = true;
      return this.again(m, t, "rework", "## 没有检测到改动\n\n工作目录里没有任何文件改动。请实际完成修改；如果确实不需要改，用 blocked 说明依据。", "没有产生改动");
    }
    t.stat = { files: stat.files.length, add: stat.add, del: stat.del };
    this.go(t, "check");
  }

  async phase_check(m, t, entry) {
    const cwd = m.kind === "git" ? t.tree.path : m.directory;
    const step = { role: "check", kind: "check", round: t.round + 1, startedAt: now(), childId: null };
    if (t.checks.length) t.attempts.push(step);
    this.save(m);
    const failed = await this.runChecks(m, t.checks, cwd, entry.controller.signal, (r) => (t.lastChecks = step.checks = r)).finally(() => (step.endedAt = now()));
    step.outcome = failed ? "不通过" : "通过";
    if (m.kind === "git") await this.git.discard(t.tree, this.config.links);
    if (failed) return this.again(m, t, "rework", checkFeedback(failed), `检查没通过：${failed.command}`);
    if (t.checks.length) this.event(m, `检查通过：${t.title}`, { task: t.id });
    // Without git there is no diff to show a reviewer.
    this.go(t, t.review && m.kind === "git" ? "review" : m.kind === "git" ? "merge" : "end");
  }

  async phase_review(m, t, entry) {
    const base = await this.git.mergeBase(t.tree, "HEAD", m.branch);
    const stat = await this.git.diffStat(t.tree, base);
    let verdict = null;
    for (let i = 0; i < 2 && !verdict; i++) {
      const r = await this.agentTurn(m, t, entry, { role: "reviewer", kind: "review", prompt: reviewerPrompt({ mission: m, task: t, base, stat, again: i > 0 }) });
      await this.git.discard(t.tree, this.config.links); // a reviewer changes nothing
      if (!r) return;
      verdict = readVerdict(r.text);
    }
    if (!verdict) return this.block(m, t, "评审两次都没有给出明确结论，不能当作通过");
    Object.assign(t.attempts.at(-1), { verdict });
    t.attempts.at(-1).outcome = verdict.pass ? "通过" : "不通过";
    t.verdict = verdict;
    if (!verdict.pass) return this.again(m, t, "rework", reviewFeedback(verdict), `评审没通过：${verdict.summary}`);
    this.event(m, `评审通过：${t.title}`, { task: t.id });
    this.go(t, "merge");
  }

  async phase_merge(m, t) {
    await this.locked(`merge:${m.id}`, async () => {
      const r = await this.git.merge(m.tree, m.repo, t.branch, `合并任务：${t.title}`);
      if (r.ok) {
        t.commit = await this.git.head(m.tree);
        t.files = (await this.git.diffStat(m.tree, `${t.commit}^1`, t.commit)).files.slice(0, 300).map((f) => f.file);
        if (t.mergeFrom) m.baseCommit = t.mergeFrom;
        t.attempts.push({ role: "merge", kind: "merge", round: t.round + 1, startedAt: now(), endedAt: now(), childId: null, outcome: "合入", commit: t.commit });
        return this.finish(m, t);
      }
      // Bring the others' work into the task's worktree and let a worker reconcile the two there.
      const c = await this.git.merge(t.tree, m.repo, m.branch, `合并 ${m.branch}`, { keep: true });
      if (c.ok) return; // merged cleanly from this side: the next pass merges it back
      t.conflicts = c.conflicts;
      this.again(m, t, "conflict", `## 冲突的文件\n\n${c.conflicts.map((f) => `- ${f}`).join("\n")}`, `和其他任务的改动冲突：${c.conflicts.join("、")}`);
    });
  }

  async phase_end(m, t) {
    await this.finish(m, t);
  }

  // ---- steps the phases share

  go(t, phase) {
    t.phase = phase;
    t.feedback = "";
    t.next = "rework";
  }

  /** Back to work with the reason, unless the rounds are used up. */
  again(m, t, kind, feedback, why) {
    t.round++;
    if (t.round >= this.config.maxRounds) return this.block(m, t, `做了 ${t.round} 轮仍没有通过。最后一次：${why}`, { feedback });
    Object.assign(t, { phase: "work", next: kind, feedback });
    this.event(m, `第 ${t.round + 1} 轮：${t.title}（${why}）`, { task: t.id });
  }

  block(m, t, text, { asks = false, feedback, quiet = false } = {}) {
    t.status = "blocked";
    t.problem = { text, asks, at: now(), ...(feedback ? { feedback } : {}) };
    this.event(m, `${asks ? "需要决定" : "卡住"}：${t.title}`, { task: t.id, level: "warn" });
    if (!quiet) this.notice(m, `任务“${t.title}”（${t.id}）${asks ? "的执行者需要一个决定" : "卡住了"}：\n${tail(text, 1500)}`);
  }

  async finish(m, t) {
    if (t.tree) await this.dropTree(m, t);
    Object.assign(t, { status: "done", phase: "done", endedAt: now(), feedback: "" });
    this.event(m, `完成：${t.title}`, { task: t.id, level: "ok" });
  }

  /** One turn of one agent. Returns null when it did not finish and the task's next step is set. */
  async agentTurn(m, t, entry, { role, kind, prompt }) {
    const { signal } = entry.controller;
    const def = this.roles[role] ?? { ...this.roles.builder, writes: t.writes }; // a role taken out of the settings meanwhile
    const attempt = { role, kind, round: t.round + 1, startedAt: now(), childId: null };
    const label = `${def.name}：${t.title}${kind === "first" || (kind === "review" && !t.round) ? "" : `（${{ review: `第 ${t.round + 1} 次`, rework: "返工", resume: "续做", answer: "答复后继续", conflict: "解决冲突" }[kind]}）`}`;
    let run;
    for (;;) {
      if (signal.aborted) throw new Leave();
      try {
        run = await this.ports.spawn({ mission: m, task: t, role: def, label, prompt, cwd: t.tree?.path ?? m.directory });
        break;
      } catch (e) {
        if (e?.code !== "ACTIVATION_LIMIT_REACHED") {
          await this.fault(m, t, signal, `启动执行者失败：${e?.message ?? e}`, t.next);
          return null;
        }
        // Other agents of the same chat hold every slot; waiting is not a failure.
        await this.sleep(this.config.capacityDelayMs, signal);
      }
    }
    attempt.childId = run.childId;
    entry.childId = run.childId;
    t.attempts.push(attempt);
    this.activity.set(run.childId, { mission: m.id, task: t.id, text: "", count: 0, at: Date.now() });
    this.save(m);

    let timer;
    const stopped = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ stopReason: "timeout" }), this.config.taskTimeoutMinutes * 60_000);
      signal.addEventListener("abort", () => resolve({ stopReason: "left" }), { once: true });
    });
    const r = await Promise.race([run.result.catch((e) => ({ stopReason: "error", diagnostic: String(e?.message ?? e) })), stopped]);
    clearTimeout(timer);
    await run.dispose().catch(() => {});
    this.activity.delete(run.childId);
    entry.childId = null;
    attempt.endedAt = now();
    // Only for the record: the task does not wait for it.
    this.countUsage(m, attempt);
    if (r.stopReason === "left") {
      attempt.outcome = "中断";
      throw new Leave();
    }
    if (r.stopReason === "completed") {
      t.faults = 0;
      attempt.outcome = "交付";
      return r;
    }
    attempt.outcome = { timeout: "超时", error: "出错", aborted: "被中断", "max-tokens": "超出长度", refusal: "拒绝" }[r.stopReason] ?? r.stopReason;
    if (r.stopReason === "error") {
      await this.fault(m, t, signal, `模型或网络出错：${r.diagnostic || "没有说明"}`, t.next === "conflict" ? "conflict" : "resume");
    } else if (r.stopReason === "aborted") {
      this.block(m, t, `${def.name}被人手动停止了`);
    } else if (r.stopReason === "refusal") {
      this.block(m, t, `模型拒绝了这项任务：${r.diagnostic || tail(r.text ?? "", 600) || "没有说明"}`);
    } else if (role === "reviewer") {
      this.block(m, t, `评审没有做完：${attempt.outcome}`);
    } else {
      this.again(m, t, t.next === "conflict" ? "conflict" : "resume", t.feedback, attempt.outcome);
    }
    return null;
  }

  countUsage(m, attempt) {
    this.ports.usage(attempt.childId).then((n) => {
      if (!n || this.closed) return;
      attempt.tokens = n;
      this.save(m);
      this.watchBudget(m);
    }).catch(() => {});
  }

  watchBudget(m) {
    const limit = m.budget ?? this.config.tokenBudget;
    const used = tokensOf(m);
    if (!limit || used <= limit || m.status !== "running") return;
    m.status = "paused";
    m.overBudget = true;
    this.event(m, `用量超过上限，暂停（已用 ${used} token）`, { level: "warn" });
    this.save(m);
    this.notice(m, `已经用了 ${used} token，超过每份任务单 ${limit} 的上限，所以暂停了，正在做的一步会先做完。请告诉用户目前的进展，问要不要继续；继续用 resume，会再给 ${this.config.tokenBudget} 的额度。`);
  }

  /** Something around the work failed, not the work: wait and try the same phase again, a few times. */
  async fault(m, t, signal, text, next) {
    t.faults++;
    if (t.faults >= MAX_FAULTS) return this.block(m, t, `连续 ${t.faults} 次${text}`);
    if (t.phase === "work") t.next = next;
    this.event(m, `${text}，稍后重试`, { task: t.id, level: "warn" });
    this.save(m);
    await this.sleep(this.config.faultDelayMs * 4 ** (t.faults - 1), signal);
  }

  /** Runs commands in order; resolves to the first failure, or null. */
  async runChecks(m, commands, cwd, signal, keep) {
    const results = [];
    for (const command of commands) {
      if (signal.aborted) throw new Leave();
      const started = Date.now();
      const r = await this.ports.run({ mission: m, command, cwd, signal, timeoutMs: this.config.checkTimeoutMinutes * 60_000 });
      if (signal.aborted) throw new Leave();
      results.push({ command, ok: r.ok, code: r.code, timedOut: Boolean(r.timedOut), ms: Date.now() - started, tail: tail(r.output ?? "") });
      keep(results);
      if (!r.ok) return results.at(-1);
    }
    keep(results);
    return null;
  }

  // ---- the mission as a whole

  /** When nothing is left to do: the checks on the merged result, then tell the steward. */
  settle(m) {
    if (m.status !== "running" || this.live.has(`${m.id}/`) || m.tasks.some((t) => !["done", "cancelled"].includes(t.status))) return;
    if (!m.tasks.some((t) => t.status === "done")) return;
    const entry = { controller: new AbortController(), childId: null, done: null };
    this.live.set(`${m.id}/`, entry);
    entry.done = this.conclude(m, entry.controller.signal)
      .catch((e) => {
        if (e instanceof Leave) return;
        m.status = "attention";
        m.problem = `总检查出错：${e?.message ?? e}`;
        this.notice(m, m.problem);
      })
      .finally(() => {
        this.live.delete(`${m.id}/`);
        if (this.closed) return;
        this.save(m);
        this.settle(m); // work added while the checks ran may already be finished
        this.pump();
      });
  }

  async conclude(m, signal) {
    const changed = m.kind === "git" && m.tasks.some((t) => t.writes && t.status === "done");
    const cwd = m.kind === "git" ? m.tree.path : m.directory;
    const before = m.tasks.length;
    if (m.checks.length && (changed || m.kind === "plain")) {
      this.event(m, "全部任务完成，运行总检查");
      this.save(m);
      const failed = await this.runChecks(m, m.checks, cwd, signal, (r) => (m.lastChecks = r));
      if (m.kind === "git") await this.git.discard(m.tree, this.config.links);
      if (m.status !== "running" || m.tasks.length !== before) return; // cancelled, or more work was added meanwhile
      if (failed) {
        m.status = "attention";
        m.problem = `合在一起后检查没通过：${failed.command}`;
        this.event(m, m.problem, { level: "warn" });
        this.notice(m, `每个任务单独都通过了，但合在一起后 \`${failed.command}\` 失败。请追加一个修复任务。输出末尾：\n${tail(failed.tail, 1500)}`);
        return;
      }
    }
    if (changed) {
      const stat = await this.git.diffStat(m.tree, m.baseCommit);
      m.stat = { files: stat.files.length, add: stat.add, del: stat.del };
    }
    m.status = changed ? "ready" : "finished";
    m.endedAt = now();
    if (!changed && m.tree) {
      await this.dropTree(m, m);
      for (const b of [...m.tasks.map((t) => t.branch).filter(Boolean), m.branch]) await this.git.deleteMerged(m.repo, b);
    }
    this.event(m, changed ? "全部完成，等待合并" : "全部完成", { level: "ok" });
    if (!changed) this.advance();
    const results = m.tasks.filter((t) => t.status === "done").map((t) => `- ${t.title}（${t.id}）：${tail(t.summary ?? "", 500)}`);
    this.notice(m, `${changed ? `全部完成并通过验收，改动在分支 ${m.branch}（${m.stat.files} 个文件，+${m.stat.add} -${m.stat.del}），还没有合并到 ${m.baseBranch ?? "用户的分支"}。` : "全部完成。"}\n${results.join("\n")}`);
  }

  /** Something the person did on the page. The steward learns of it with the next message, not by being woken. */
  note(m, text) {
    (m.asides ??= []).push(text);
    this.event(m, text);
    this.save(m);
  }

  /** What a task changed (`taskId`), or the whole mission. Null when there is nothing to show. */
  async diff(id, taskId) {
    const m = this.mission(id);
    if (m.kind !== "git") return null;
    const t = taskId ? this.task(m, taskId) : null;
    if (t) {
      if (t.commit) return this.git.diffText(m.repo, `${t.commit}^1`, t.commit);
      return t.tree ? this.git.diffText(t.tree, await this.git.mergeBase(t.tree, "HEAD", m.branch)) : null;
    }
    if (m.deliveredCommit) return this.git.diffText(m.repo, `${m.deliveredCommit}^1`, m.deliveredCommit);
    return m.branch && m.status !== "queued" ? this.git.diffText(m.repo, m.baseCommit, m.branch) : null;
  }

  /** Tell the steward, folding what happens within a moment into one message. */
  notice(m, text) {
    const n = this.notices.get(m.id) ?? { texts: [], timer: null };
    n.texts.push(text);
    clearTimeout(n.timer);
    n.timer = setTimeout(() => {
      this.notices.delete(m.id);
      if (m.asides?.length) {
        n.texts.push(`在这之前，用户在任务页上自己做了这些：\n${m.asides.map((a) => `- ${a}`).join("\n")}`);
        delete m.asides;
        this.save(m);
      }
      Promise.resolve(this.ports.notify(m.sessionId, `任务单“${m.title}”（${m.id}）\n\n${n.texts.join("\n\n")}`)).catch((e) => this.log({ mission: m.id, notifyError: String(e?.message ?? e) }));
    }, this.config.noticeDelayMs);
    this.notices.set(m.id, n);
  }

  // ---- worktrees

  treeDir(m, name) {
    return path.join(this.store.dir, "worktrees", m.id, name);
  }
  /** Installed dependencies are not in git; lend the checkout's to the worktree. */
  link(m, tree) {
    for (const name of this.config.links) {
      const from = path.join(m.repo, name);
      const to = path.join(tree.path, name);
      if (fs.existsSync(from) && !fs.existsSync(to)) fs.symlinkSync(from, to, "junction");
    }
  }
  async dropTree(m, holder) {
    if (!holder.tree) return;
    const tree = holder.tree;
    await this.locked(`repo:${m.repo}`, () => this.git.removeWorktree(m.repo, tree, this.config.links), { nested: m.status === "delivered" });
    holder.tree = null;
  }
  /** A cancelled task's half-done work stays on its branch; only the directory goes. */
  async shelve(m, t) {
    if (!t.tree) return;
    if (!fs.existsSync(path.join(t.tree.gitDir, "MERGE_HEAD"))) await this.git.commitAll(t.tree, m.repo, `未完成（已取消）：${t.title}`, this.config.links).catch(() => {});
    await this.dropTree(m, t);
    this.save(m);
  }
  /** Stop a task's run, or with "" the mission's closing checks, and wait until it has stopped. */
  async halt(m, taskId) {
    const entry = this.live.get(`${m.id}/${taskId}`);
    if (!entry) return;
    entry.controller.abort(new Leave("cancelled"));
    await entry.done;
  }

  /** One at a time per key. `nested`: the caller already holds it. */
  locked(key, fn, { nested = false } = {}) {
    if (nested) return fn();
    const next = (this.locks.get(key) ?? Promise.resolve()).then(fn, fn);
    this.locks.set(key, next.catch(() => {}));
    return next;
  }
  sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      const stop = () => (clearTimeout(timer), reject(new Leave()));
      const timer = setTimeout(() => (signal.removeEventListener("abort", stop), resolve()), ms);
      signal.addEventListener("abort", stop, { once: true });
    });
  }
}

export const STATUS = { waiting: "等待", running: "进行中", done: "完成", blocked: "卡住", cancelled: "取消" };
export const PHASE = { work: "执行", check: "检查", review: "评审", merge: "合并", end: "收尾", done: "完成" };
export const MISSION_STATUS = { queued: "排队", delivering: "正在合并", running: "进行中", paused: "暂停", attention: "需要处理", ready: "等待合并", finished: "完成", delivered: "已合并", cancelled: "取消" };
