// The part that must not depend on a model's attention: which task runs when, in which worktree,
// whether it passed, whether it goes round again, when it is merged, and what a restart picks up.
//
// A task goes through phases:  work → check → review → merge → done
// Any phase can send it back to `work` with the reason; after `maxRounds` of that it is `blocked`
// and the steward (a model, in the person's chat) hears about it. A task's first turn is a fresh
// agent in the task's own worktree; later rounds go to the same agent, which knows the code by then.
// Where that is not possible, any turn can also be done by a fresh one with a different briefing.
//
// The engine knows nothing about dsh. Everything it needs from the host comes through `ports`:
//   spawn({ mission, task, role, label, prompt, cwd }) → { childId, result: Promise<{ stopReason, text, diagnostic }>, dispose() }
//   run({ mission, command, cwd, signal, timeoutMs }) → { ok, code, output, timedOut }
//   resume({ mission, task, role, childId, prompt }) → as spawn; throws when that agent cannot go on
//   steer(mission, childId, text), notify(mission, text)
//   usage(childId, above) → { fresh, cached } of the whole session, once more than `above` is known, or null
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { samePath } from "./git.mjs";
import { dependents, normalizeTasks, PlanError } from "./graph.mjs";
import { deliveryOrder, matches, SPECS } from "./system.mjs";
import { contractText, normalizeContracts } from "./contracts.mjs";
import { compare, INTERFACE_FILES, read, unanswered, withTypes } from "./interfaces.mjs";
import { secretsAdded } from "./secrets.mjs";
import { dropLinks, goWork, installCommand, LENT, lentDir, localRepository, markTouched, mavenOptions, modulesIn, neededBy } from "./packages.mjs";
import { addressName, answers, bootJar, broke, findConfig, freePort, inspectCode, isolation, javaOptions, listening, mask, portIn, READ, secretValues, settingsIn } from "./services.mjs";
import { createNotes } from "./notes.mjs";
import { checkFeedback, readVerdict, readWorkerReport, reviewerFollowUp, reviewerPrompt, reviewFeedback, surroundings, workerFollowUp, workerPrompt } from "./prompts.mjs";

export const DEFAULTS = {
  concurrency: 3, // per chat: a chat's agents share one pool in dsh
  maxAgents: 6, // all chats together: what this machine and the model quota carry
  maxRounds: 3,
  taskTimeoutMinutes: 45, // longer than this is worth mentioning; what still makes progress goes on
  stallMinutes: 15, // no sign of life for this long: stuck
  checkTimeoutMinutes: 10,
  tokenBudget: 0, // per mission; 0 is no limit
  autoArchiveDays: 14, // 0 is never
  reuseSessions: true, // later rounds go to the agent that did the earlier ones
  notes: true, // keep what workers found out, for the next ones
  baseline: true, // run the checks a repository always has once on the untouched code
  links: ["node_modules"],
  configDir: "", // where this person keeps settings that are not in git, for several repositories
  faultDelayMs: 5_000,
  capacityDelayMs: 15_000,
  noticeDelayMs: 1_200,
};
const MAX_FAULTS = 3;
const MAX_RESUMES = 5;
const MINUTE = 60_000;
const PATIENCE = 4; // times taskTimeoutMinutes: then an agent is asked to hand over what it has
const GRACE = 5; // minutes it gets for that
const MAX_TURNS = 6; // of one agent: after that its history costs more than a fresh look
const tail = (s, n = 4000) => (s.length > n ? `…${s.slice(-n)}` : s);
const now = () => new Date().toISOString();
const RANK = { high: 0, normal: 1, low: 2 };
/**
 * What holds the git half of the work: the mission itself when it is about one repository, or one
 * entry of `m.repos` for each repository of a change that spans several. Both have the same fields:
 * repo, baseBranch, baseCommit, branch, tree, checks, taskChecks, stat; and `standing`, those of
 * its checks that belong to the project rather than to this piece of work.
 */
/** What lies beside the repositories of a change to be read only: the project's documents. */
const shelf = (m) => (m.specs?.tree ? [m.specs] : []);
export const holders = (m) => m.repos ?? (m.kind === "git" ? [m] : []);
const holderOf = (m, t) => (m.repos ? m.repos.find((r) => r.name === t.repo) : m);
const said = (r, message) => (r.commit ? r.commit.replaceAll("{title}", message) : message);
const OVER = ["finished", "delivered", "cancelled"];
const total = (m, key) => m.tasks.reduce((n, t) => n + t.attempts.reduce((k, a) => k + (a[key] ?? 0), 0), 0);
/** What a mission used. Input the provider had cached costs a fraction, so it is counted by itself. */
export const tokensOf = (m) => total(m, "tokens");
export const cachedOf = (m) => total(m, "cached");
/** Whether a task's result is a change, to be merged. */
export const changes = (t) => t.writes && t.status === "done" && !t.unchanged;
const reading = (m) => !m.tasks.some((t) => t.writes);

/** The project's own Maven when its checks use that one. */
const mavenOf = (r) => (![...r.checks, ...(r.taskChecks ?? [])].some((c) => /\bmvnw\b/.test(c)) ? "mvn" : process.platform === "win32" ? "mvnw.cmd" : "sh ./mvnw");

/** Raised inside a task's run to leave it: the mission was paused, or the task cancelled. */
class Leave extends Error {}

export class Engine {
  constructor({ store, git, ports, roles, config = {}, log = () => {} }) {
    this.store = store;
    this.git = git;
    this.ports = ports;
    this.roles = roles;
    this.notes = createNotes(store.dir, git);
    this.config = { ...DEFAULTS, ...Object.fromEntries(Object.entries(config).filter(([, v]) => v !== undefined)) };
    this.log = log;
    this.live = new Map(); // "mission/task" → { controller, childId }
    this.activity = new Map(); // childId → { text, count, at }
    this.locks = new Map();
    this.listeners = new Set();
    this.notices = new Map();
    this.launching = new Set();
    this.surfaces = new Map(); // repository@commit → its interfaces, as read
    this.trials = new Map(); // mission → the run of its checks on the untouched code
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
  async start({ sessionId, callId, title, goal, directory, tasks, checks, project, priority, after, repos, branch, contracts, specs, unaffected, services, stepChecks, accepted }) {
    const planned = normalizeTasks(tasks, { roles: this.roles, repos: repos?.map((r) => r.name) });
    if (typeof goal !== "string" || goal.trim().length < 5) throw new PlanError(["goal 要写清这件事做成什么样"]);
    if (after) this.mission(after);
    this.assertReports(planned);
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
      standing: [...(project?.checks ?? []), ...(project?.taskChecks ?? [])],
      priority: priority in RANK ? priority : "normal",
      kind: "plain",
      status: "queued",
      checks: [...new Set([...(Array.isArray(checks) ? checks : []), ...(project?.checks ?? [])].map((c) => String(c).trim()).filter(Boolean))],
      tasks: [],
      events: [],
      createdAt: now(),
    };
    if (repos) Object.assign(m, { workBranch: branch || `feature/${m.id}`, repos, checks: [...new Set((checks ?? []).map((c) => String(c).trim()).filter(Boolean))], taskChecks: [], standing: [] });
    if (repos) Object.assign(m, { contracts: normalizeContracts(contracts, repos.map((r) => r.name)), unaffected: unaffected ?? [], services: services ?? [], stepChecks: [...new Set((stepChecks ?? []).map((c) => String(c).trim()).filter(Boolean))], accepted: accepted ?? [], ...(specs && !repos.some((r) => r.name === specs.name) ? { specs: { ...specs, role: "项目资料库，只读" } } : {}) });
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
    if (m.repos) await this.setupRepos(m);
    const repo = m.repos ? null : await this.git.inspect(m.directory);
    if (repo) {
      Object.assign(m, { kind: "git", repo: repo.root, baseBranch: repo.branch, baseCommit: repo.head, branch: null, dirtyAtStart: repo.dirty });
      await this.ground(m, !reading(m));
    }
    m.status = "running";
    m.startedAt = now();
    delete m.problem;
    this.event(m, `开始：${m.tasks.length} 个任务`);
    this.save(m);
    this.tryChecks(m);
  }

  /**
   * The mission's own worktrees. A mission that only reads has them on no branch; the branch is made
   * when the first task that writes comes along, also when that is after the mission had finished.
   */
  ground(m, writes) {
    return this.locked(`ground:${m.id}`, async () => {
      for (const r of [...holders(m), ...(m.specs ? [m.specs] : [])]) {
        const at = r.at ?? r.baseCommit;
        const dir = m.repos ? path.join(this.treeDir(m, "main"), r.dir) : this.treeDir(m, "main");
        const name = r === m.specs ? null : m.repos ? m.workBranch : `steward/${m.id}/main`;
        await this.locked(`repo:${r.repo}`, async () => {
          if (r.tree && (r.branch || !writes || !name)) return;
          if (r.tree) await this.git.startBranch(r.tree, name);
          else if ((r.branch || writes) && name) r.tree = await this.git.addWorktree(r.repo, dir, name, at);
          else r.tree = await this.git.addDetached(r.repo, dir, at);
          if (writes && name) r.branch = name;
        });
        if (r !== m.specs) this.link(r, r.tree);
      }
      this.save(m);
    });
  }
  /** Give back everything `ground` made; branches only where they hold nothing that is not in the base. */
  clear(m) {
    return this.locked(`ground:${m.id}`, async () => {
      for (const r of shelf(m)) await this.dropTree(m, r);
      for (const r of holders(m)) {
        await this.dropTree(m, r);
        for (const b of [...m.tasks.filter((t) => !m.repos || t.repo === r.name).map((t) => t.branch), r.branch].filter(Boolean)) await this.git.dropBranch(r.repo, b, r.baseCommit);
      }
    });
  }

  /**
   * One change over several repositories. Where each starts is settled for all of them before the
   * first branch is made, so a change that cannot start leaves nothing behind.
   */
  async setupRepos(m) {
    const problems = (await Promise.all(m.repos.map((r) => this.locate(m, r)))).flat();
    const dirs = m.repos.map((r) => r.dir?.toLowerCase());
    if (new Set(dirs).size !== dirs.length) problems.push("有两个仓库的目录名相同，它们要并排放，不能同名");
    if (problems.length) throw new PlanError([...new Set(problems)]);
    if (m.specs) {
      const x = await this.git.inspect(m.specs.path);
      if (!x) delete m.specs;
      else Object.assign(m.specs, { repo: x.root, dir: path.basename(x.root), at: x.head });
    }
    try {
      await this.ground(m, !reading(m));
    } catch (e) {
      await this.clear(m);
      throw e;
    }
    m.kind = "git";
    m.order = deliveryOrder(m.repos, m.tasks);
    for (const r of m.repos) this.event(m, `${r.name}：${r.branch ? `从 ${r.baseBranch}（${r.baseCommit.slice(0, 8)}）切出 ${r.branch}` : `只读，看的是 ${r.baseBranch ?? "现在检出的提交"}（${r.baseCommit.slice(0, 8)}）`}${r.notes.length ? `。${r.notes.join("；")}` : ""}`);
  }

  /** Where work in one repository starts: fills in the entry, and returns what stands in the way. */
  async locate(m, r) {
    const at = await this.git.inspect(r.path);
    if (!at) return [`${r.name}：${r.path} 不是有提交的 git 仓库`];
    const problems = [];
    Object.assign(r, { repo: at.root, dir: path.basename(at.root), dirtyAtStart: at.dirty, notes: [], remote: await this.git.remoteOf(at.root) });
    r.deliver ||= r.remote ? "push" : "merge";
    if (reading(m) && !r.baseBranch) {
      // Only to be read, and nobody said which version: what the person has checked out.
      Object.assign(r, { baseBranch: at.branch, baseCommit: at.head, at: at.head });
      return [];
    }
    const local = await this.git.resolve(r.repo, `refs/heads/${r.baseBranch}`);
    // Merging happens in the person's own branch, so that is what the work has to fit onto.
    let from = local;
    if (r.deliver === "push" && !r.remote) return [`${r.name}：没有可以推送的远程仓库`];
    if (r.deliver === "push") {
      const got = await this.git.fetch(r.repo, r.remote, r.baseBranch);
      from = await this.git.resolve(r.repo, `refs/remotes/${r.remote}/${r.baseBranch}`);
      if (from && !got.ok) r.notes.push(`连不上远程，用的是上次取到的 ${r.baseBranch}（${got.error.split("\n")[0]}）`);
      if (local && from && !(await this.git.isAncestor(r.repo, local, from))) r.notes.push(`本地的 ${r.baseBranch} 有还没推送的提交，这次变更里不包含它们`);
    }
    if (!from) problems.push(`${r.name}：${r.deliver === "push" ? "远程" : "本地"}没有分支 ${r.baseBranch}`);
    r.baseCommit = r.at = from;
    if (reading(m)) return problems;
    if (!(await this.git.validBranch(r.repo, m.workBranch))) return [...problems, `${m.workBranch} 不能用作分支名`];
    if (m.workBranch === r.baseBranch || r.protected?.some((p) => matches(p, m.workBranch))) problems.push(`${r.name}：${m.workBranch} 是受保护的分支，不能直接在上面改`);
    else if (await this.git.resolve(r.repo, `refs/heads/${m.workBranch}`)) problems.push(`${r.name}：已经有分支 ${m.workBranch}，请换一个分支名`);
    else if (r.remote && (await this.git.remoteBranches(r.repo, r.remote)).names.includes(m.workBranch)) problems.push(`${r.name}：远程已经有分支 ${m.workBranch}，请换一个分支名`);
    return problems;
  }

  /**
   * The checks, once, on the code as it was: a command that cannot run here, or
   * already fails, is worth knowing before the work is done rather than after. Work does not wait;
   * the checks of the work do, since two test runs at once may get in each other's way. A check
   * written for this piece of work is expected to fail now: of those only "cannot run" is news.
   */
  tryChecks(m) {
    const todo = holders(m).map((r) => [r, [...new Set([...(r.taskChecks ?? []), ...r.checks])]]).filter(([, c]) => c.length);
    if (!this.config.baseline || !todo.length || this.trials.has(m.id) || reading(m)) return;
    const controller = new AbortController();
    const run = async () => {
      const bad = [];
      const trees = [];
      try {
        // All of them, side by side: a check may read the repository next door.
        for (const r of holders(m)) {
          const dir = m.repos ? path.join(this.treeDir(m, "base"), r.dir) : this.treeDir(m, "base");
          const tree = await this.locked(`repo:${r.repo}`, async () => {
            await this.git.removeWorktree(r.repo, { path: dir }, this.config.links); // left behind when dsh was killed
            return this.git.addDetached(r.repo, dir, r.baseCommit);
          });
          trees.push([r, tree]);
          this.link(r, tree);
        }
        for (const [r, commands] of todo) {
          const results = [];
          for (const command of commands) {
            const x = await this.ports
              .run({ mission: m, command, cwd: trees.find(([y]) => y === r)[1].path, signal: controller.signal, timeoutMs: this.config.checkTimeoutMinutes * 60_000 })
              .catch((e) => ({ ok: false, cannot: true, output: String(e?.message ?? e) }));
            if (controller.signal.aborted) return;
            results.push({ command, ok: x.ok, cannot: Boolean(x.cannot), tail: tail(x.output ?? "", 1500) });
            if (x.cannot || (!x.ok && r.standing?.includes(command))) bad.push(`${m.repos ? `${r.name}：` : ""}\`${command}\` ${x.cannot ? "在这台机器上不能运行" : "在改动之前就没通过"}：\n${tail(x.output ?? "", 800)}`);
          }
          r.baseline = results;
        }
        this.event(m, bad.length ? `试跑检查：${bad.length} 条有问题` : "试跑检查：没有发现问题", { level: bad.length ? "warn" : "ok" });
        if (bad.length) this.notice(m, `开始前先在没改过的代码上试跑了检查，发现下面的问题。工作照常进行；改动之前就没通过的检查，之后不会算到这次改动头上，但也就证明不了改动没有影响它。请告诉用户，看要不要先修好环境或换检查命令。\n${bad.join("\n")}`);
        this.save(m);
      } finally {
        for (const [r, tree] of trees) await this.locked(`repo:${r.repo}`, () => this.git.removeWorktree(r.repo, tree, this.config.links)).catch(() => {});
        fs.rmSync(this.treeDir(m, "base"), { recursive: true, force: true });
      }
    };
    const done = run().catch((e) => !this.closed && this.log({ mission: m.id, baselineError: String(e?.message ?? e) })).finally(() => this.trials.delete(m.id));
    this.trials.set(m.id, { controller, done });
  }
  async stopTrial(m) {
    const t = this.trials.get(m.id);
    t?.controller.abort(new Leave("over"));
    await t?.done;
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
    const added = normalizeTasks(input, { roles: this.roles, existing: m.tasks, repos: m.repos?.map((r) => r.name) });
    this.assertReports(added);
    if (m.repos && reading(m) && added.some((t) => t.writes)) throw new PlanError(["这份任务单只是查看几个仓库，没有选定基线、约定和工作分支。要改代码，请另开一份任务单，并在任务的 reports 里写上这份的报告（任务单编号/任务 id），执行者就不用重新查"]);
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
    // What stopped was the machine, not the work: with nothing new to say, only the check is repeated.
    if (t.problem?.recheck && !message.trim()) {
      Object.assign(t, { status: "waiting", feedback: "", faults: 0, problem: null });
      this.event(m, `重新检查：${t.title}`, { task: t.id });
      this.wake(m);
      this.save(m);
      this.pump();
      return m;
    }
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
    const pushed = m.repos?.filter((r) => r.delivery).map((r) => r.name) ?? [];
    if (pushed.length) this.event(m, `${pushed.join("、")} 已经推送或合并的内容没有撤回`, { level: "warn" });
    const open = m.tasks.filter((t) => t.status !== "done" && t.status !== "cancelled");
    for (const t of open) t.status = "cancelled";
    this.save(m);
    await Promise.all([...open.map((t) => this.halt(m, t.id)), this.halt(m, "")]);
    await this.stopTrial(m);
    for (const t of open) await this.shelve(m, t);
    await this.clear(m); // branches with work on them stay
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
    if (m.kind !== "git" || !m.tasks.some(changes)) return "这份任务单没有要合并的改动";
    if (m.status !== "ready") return `任务单现在是“${MISSION_STATUS[m.status]}”，全部任务完成并通过总检查后才能合并`;
    if (m.repos) return null; // each repository is looked at when it is delivered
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
    if (m.repos) return this.deliverRepos(m);
    return this.locked(`deliver:${m.repo}`, async () => {
      const problem = await this.deliverable(id); // it may have waited behind another delivery
      if (problem) throw new Error(problem);
      const { head } = await this.git.inspect(m.repo);
      m.status = "delivering";
      this.save(m);
      try {
        if (!(await this.git.isAncestor(m.repo, head, m.branch))) await this.catchUp(m, head);
        await this.stopTrial(m);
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

  /** Repositories whose work still has to go out, in the order to do it. */
  async outstanding(m) {
    const out = [];
    for (const name of m.order) {
      const r = m.repos.find((x) => x.name === name);
      if (!r.tree) continue;
      r.head = await this.git.head(r.tree);
      if (r.head === r.baseCommit || !(await this.git.diffStat(r.tree, r.baseCommit)).files.length) continue;
      if (r.delivery?.commit !== r.head) out.push(r);
    }
    return out;
  }

  /**
   * Several repositories cannot be merged as one. So: everything that can go wrong is tried on all
   * of them first, then they go one after another, and what has gone is recorded as it happens.
   */
  async deliverRepos(m) {
    return this.locked(`deliver:${m.id}`, async () => {
      if (m.status !== "ready") throw new Error(`任务单现在是“${MISSION_STATUS[m.status]}”，不能交付`);
      m.status = "delivering";
      this.save(m);
      try {
        const moved = [];
        for (const r of await this.outstanding(m)) {
          if (r.remote && r.deliver === "push") {
            const got = await this.git.fetch(r.repo, r.remote, r.baseBranch);
            if (!got.ok) throw new Error(`${r.name}：取不到远程的 ${r.baseBranch}，还没有交付任何仓库。${got.error}`);
          }
          const head = await this.git.resolve(r.repo, r.deliver === "push" ? `refs/remotes/${r.remote}/${r.baseBranch}` : `refs/heads/${r.baseBranch}`);
          if (!(await this.git.isAncestor(r.repo, head, r.branch))) {
            await this.catchUp(m, head, r);
            moved.push(r.name);
          }
        }
        if (moved.length) await this.recheckAll(m, moved);
        if (moved.length) await this.measure(m);
        const todo = await this.outstanding(m);
        const problems = [];
        for (const r of todo) {
          if (r.deliver === "push") {
            const dry = await this.git.push(r.repo, r.remote, r.head, r.branch, { dry: true });
            if (!dry.ok) problems.push(`${r.name}：不能推送。${dry.error}`);
          } else {
            const at = await this.git.inspect(r.repo);
            if (at.branch !== r.baseBranch) problems.push(`${r.name}：仓库现在在分支 ${at.branch ?? "（无）"}，要先切回 ${r.baseBranch}`);
            else if (at.dirty) problems.push(`${r.name}：有 ${at.dirty} 处没提交的改动，要先提交或收起`);
          }
        }
        if (problems.length) throw new Error(`预检没有通过，一个仓库都没有交付：\n- ${problems.join("\n- ")}`);
        for (const [i, r] of todo.entries()) {
          const error = await this.send(m, r).then(() => null, (e) => String(e?.message ?? e));
          this.save(m);
          if (error) throw new Error(`${r.name} 没有成功：${error}\n这次已经交付 ${i}/${todo.length} 个${i ? `（${todo.slice(0, i).map((x) => x.name).join("、")}）` : ""}，后面的没有动。解决后再交付一次，会从这里接着来`);
        }
        m.status = "merging";
        m.lastChecked = null;
      } catch (e) {
        if (m.status === "delivering") m.status = "ready";
        this.save(m);
        this.pump();
        throw e;
      }
      this.save(m);
      await this.checkMerged(m.id, { fetch: false });
      return m;
    });
  }

  /** One repository's part goes out: to the remote for the person to merge there, or into their branch here. */
  async send(m, r) {
    if (r.deliver === "push") {
      const out = await this.git.push(r.repo, r.remote, r.head, r.branch);
      if (!out.ok) throw new Error(out.error);
      r.delivery = { state: "pushed", commit: r.head, at: now(), url: out.url ?? r.delivery?.url ?? null };
      this.event(m, `${r.name}：已推送 ${r.branch}，等待合并到 ${r.baseBranch}`, { level: "ok" });
      return;
    }
    await this.locked(`repo:${r.repo}`, async () => {
      const at = await this.git.inspect(r.repo);
      if (at.branch !== r.baseBranch || at.dirty) throw new Error("仓库刚刚又有变化");
      const x = await this.git.merge(r.repo, r.repo, r.branch, said(r, `${m.title}\n\n由 DSH 总管安排完成（${m.id}）`));
      if (!x.ok) throw new Error(`和 ${r.baseBranch} 上的改动冲突：${x.conflicts.join("、")}。仓库已恢复原样`);
      r.delivery = { state: "merged", commit: r.head, at: now(), url: null };
      this.event(m, `${r.name}：已合并到本地的 ${r.baseBranch}`, { level: "ok" });
    });
  }

  /** Look on the remotes whether what was pushed has been merged there; the last one ends the mission. */
  checkMerged(id, options) {
    return this.locked(`merged:${id}`, () => this.lookForMerges(id, options));
  }
  async lookForMerges(id, { fetch = true } = {}) {
    const m = this.mission(id);
    if (m.status !== "merging") return m;
    const errors = [];
    for (const r of m.repos) {
      if (m.status !== "merging" || r.delivery?.state !== "pushed") continue;
      if (fetch) {
        const got = await this.git.fetch(r.repo, r.remote, r.baseBranch);
        if (!got.ok) errors.push(`${r.name}：${got.error}`);
      }
      const base = await this.git.resolve(r.repo, `refs/remotes/${r.remote}/${r.baseBranch}`);
      if (base && (await this.git.contains(r.repo, base, r.delivery.commit))) this.merged(m, r, "已在代码平台合并");
    }
    if (fetch) m.lastChecked = { at: now(), error: errors.join("；") || null };
    await this.concludeMerging(m);
    return m;
  }
  merged(m, r, how) {
    r.delivery = { ...r.delivery, state: "merged", mergedAt: now() };
    this.event(m, `${r.name}：${how}到 ${r.baseBranch}`, { level: "ok" });
  }
  /** The person's word, where the program cannot tell (their server rewrote the commits, say). */
  markMerged(id, name) {
    return this.locked(`merged:${id}`, async () => {
      const m = this.mission(id);
      const r = m.repos?.find((x) => x.name === name);
      if (m.status !== "merging" || r?.delivery?.state !== "pushed") throw new Error("只有已推送、等待合并的仓库可以标记");
      this.merged(m, r, "由用户标记为已合并");
      await this.concludeMerging(m);
      return m;
    });
  }
  /** Every mission that waits for merges elsewhere. */
  async followMerges() {
    for (const m of this.list()) if (m.status === "merging" && !this.closed) await this.checkMerged(m.id);
  }
  async concludeMerging(m) {
    if (m.status !== "merging") return;
    if (m.repos.some((r) => r.delivery?.state === "pushed")) return this.save(m);
    m.status = "delivered";
    m.deliveredAt = now();
    this.event(m, "所有仓库都已合并", { level: "ok" });
    await this.stopTrial(m);
    for (const r of shelf(m)) await this.dropTree(m, r);
    for (const r of m.repos) {
      r.head ??= r.tree ? await this.git.head(r.tree) : null;
      await this.dropTree(m, r);
      for (const b of [...m.tasks.filter((t) => t.repo === r.name).map((t) => t.branch).filter(Boolean), r.branch]) await this.git.dropBranch(r.repo, b, r.head);
    }
    this.save(m);
    this.notice(m, "所有仓库的改动都已经合并，这次变更结束了。");
    this.advance();
  }

  /** After new commits from a base branch: that repository's checks again, and those over all of them. */
  async recheckAll(m, names) {
    const failed = await this.closingChecks(m, m.repos.filter((r) => names.includes(r.name)), new AbortController().signal);
    if (!failed) return;
    m.status = "attention";
    m.problem = `和基线的新改动合在一起后，检查没通过：${failed.repo ? `${failed.repo}：` : ""}${failed.command}`;
    this.event(m, m.problem, { level: "warn" });
    throw new Error(`${m.problem}。还没有交付任何仓库。请追加一个修复任务。输出末尾：\n${tail(failed.tail, 1500)}`);
  }

  /** Each repository's own checks in the merged result, then those that need all of them. */
  async closingChecks(m, repos, signal) {
    for (const r of repos) {
      const failed = await this.runChecks(m, r.checks, r.tree.path, signal, (x) => (r.lastChecks = x), r);
      await this.git.discard(r.tree, this.config.links);
      if (failed) return { ...failed, repo: r.name };
    }
    // What worked before has to work at the end as well, not only halfway.
    const run = (extra) => this.runChecks(m, extra ? [...m.checks, ...(m.stepChecks ?? [])] : m.checks, this.treeDir(m, "main"), signal, (x) => (m.lastChecks = x), null, extra);
    delete m.joint;
    delete m.steps;
    const failed = m.services?.length && m.checks.length ? await this.together(m, signal, run) : await run();
    for (const r of m.repos) await this.git.discard(r.tree, this.config.links);
    return failed;
  }

  /** Bring `head` into the branch of `h`. Throws when it cannot be merged yet, with what happens next. */
  async catchUp(m, head, h = m) {
    this.event(m, `${m.repos ? `${h.name}：` : ""}${h.baseBranch} 有新提交，先合进来再检查一遍`);
    this.save(m);
    const r = await this.git.merge(h.tree, h.repo, head, said(h, `合并 ${h.baseBranch} 的新提交`));
    if (!r.ok) {
      const n = m.tasks.filter((t) => t.mergeFrom).length + 1;
      m.tasks.push(
        this.newTask({
          id: `sync-${n}`, title: `和 ${h.baseBranch} 的新改动合在一起`, role: "builder", writes: true, dependsOn: [], checks: [], review: true, mergeFrom: head, ...(m.repos ? { repo: h.name } : {}),
          brief: `这份任务单做完以后，${h.baseBranch} 上又有了别的改动，和这里的改动冲突。请解决冲突，让两边的功能都保持完整。`,
          acceptance: ["没有遗留的冲突标记", `${h.baseBranch} 上的新改动没有丢失或被改坏`, "这份任务单原有的改动仍然有效"],
        }, m),
      );
      m.status = "running";
      this.event(m, `和 ${h.baseBranch} 的新改动冲突，已安排任务处理`, { level: "warn" });
      throw new Error(`${h.baseBranch} 上有新的改动和这里冲突（${r.conflicts.join("、")}）。还没有合并，已经自动安排一个任务来处理，处理并检查通过后会再次等待合并`);
    }
    h.baseCommit = head;
    if (m.repos) return void (h.at = await this.git.head(h.tree));
    if (m.checks.length) {
      const failed = await this.runChecks(m, m.checks, m.tree.path, new AbortController().signal, (x) => (m.lastChecks = x), m);
      await this.git.discard(m.tree, this.config.links);
      if (failed) {
        m.status = "attention";
        m.problem = `和 ${h.baseBranch} 的新改动合在一起后，检查没通过：${failed.command}`;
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
      if (m.kind === "git" && !holders(m).some((r) => r.baseline)) this.tryChecks(m);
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
    const all = [...running, ...this.trials.values()];
    for (const l of all) l.controller.abort(new Leave("closing"));
    await Promise.allSettled(all.map((l) => l.done));
  }

  // ---- scheduling

  newTask(t, m) {
    const checks = t.writes ? [...new Set([...t.checks, ...(holderOf(m, t)?.taskChecks ?? [])])] : t.checks;
    return { ...t, checks, ownChecks: t.checks, status: "waiting", phase: "work", next: "first", round: 0, faults: 0, resumes: 0, attempts: [], summary: null, problem: null, feedback: "", tree: null, branch: null };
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
  /** `reports: ["mission/task"]` on a task: earlier findings its worker gets to read. */
  reportsOf(t) {
    return (t.reports ?? []).map((ref) => {
      const [id, task] = ref.split("/");
      const m = this.store.missions.get(id);
      const from = m?.tasks.find((x) => x.id === task);
      const body = from && this.store.readReport(m, task);
      return { ref, title: from?.title, at: from?.endedAt ?? m?.createdAt, body };
    });
  }
  assertReports(tasks) {
    const missing = tasks.flatMap((t) => this.reportsOf(t).filter((r) => !r.body).map((r) => `${t.id}：没有报告 ${r.ref}。写成 任务单编号/任务 id，只有调研任务有报告`));
    if (missing.length) throw new PlanError(missing);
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
        this.block(m, t, `程序处理时出错：${e?.message ?? e}`, { recheck: t.phase === "check" });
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
    const h = holderOf(m, t);
    if (m.kind === "git" && !t.tree) {
      const first = t.writes && !h.branch;
      await this.ground(m, t.writes);
      if (first) this.tryChecks(m);
      const dir = m.repos ? path.join(this.treeDir(m, `t-${t.id}`), h.dir) : this.treeDir(m, t.id);
      const from = await this.git.head(h.tree);
      if (t.writes) t.branch = `steward/${m.id}/${t.id}`;
      t.tree = await this.locked(`repo:${h.repo}`, () => (t.writes ? this.git.addWorktree(h.repo, dir, t.branch, from) : this.git.addDetached(h.repo, dir, from)));
      this.link(h, t.tree);
      t.base = await this.git.head(t.tree);
      this.save(m);
    }
    // The other repositories lie next to it, as they do on the person's disk, with this change's work so far.
    for (const r of m.repos ? [...m.repos, ...shelf(m)] : []) {
      const beside = r !== h && path.join(path.dirname(t.tree.path), r.dir);
      if (beside && !fs.existsSync(beside)) fs.symlinkSync(r.tree.path, beside, "junction");
    }
    if (t.mergeFrom && !t.merged) {
      const r = await this.git.merge(t.tree, h.repo, t.mergeFrom, said(h, `合并 ${h.baseBranch} 的新提交`), { keep: true });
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
    const env = t.writes ? await this.lend(m, t.repo, t.tree?.path, entry.controller.signal) : null;
    const repos = this.around(m, t);
    const r = await this.agentTurn(m, t, entry, {
      role: t.role,
      kind,
      around: surroundings({ repos, env }),
      prompt: async () => workerPrompt({ mission: m, repos, env, task: t, kind, feedback: t.feedback, notes: await this.known(m, t), reports: this.reportsOf(t).filter((x) => x.body), readReport: (id) => this.store.readReport(m, id) }),
      followUp: (_last, around) => workerFollowUp({ task: t, kind, feedback: t.feedback, around }),
    });
    if (!r) return; // a fault, already dealt with
    const h = holderOf(m, t);
    const report = readWorkerReport(r.text);
    if (report.status === "blocked") return this.block(m, t, report.question, { asks: true });
    t.summary = report.summary;
    if (report.notes.length) t.notes = [...report.notes, ...(t.notes ?? [])].slice(0, 16);
    if (!t.writes) {
      if (!report.body) return this.again(m, t, "resume", "## 上一轮没有交报告\n\n最后一条消息是空的。请给出完整报告。", "没有交报告");
      this.store.writeReport(m, t.id, report.body);
      return this.finish(m, t);
    }
    if (m.kind === "plain") return this.go(t, "check");

    const strayed = await this.strayed(m, t);
    if (strayed.length) return this.again(m, t, "rework", `## 改动了别的仓库\n\n${strayed.join("、")} 不属于这项任务，那里的改动已经撤销。需要改那边时，用 blocked 说明要改什么、为什么。`, `改动了别的仓库：${strayed.join("、")}`);
    const merging = t.next === "conflict";
    if (merging) {
      const left = this.git.unresolved(t.tree, t.conflicts ?? []);
      if (left.length) return this.again(m, t, "conflict", `## 还有没解决的冲突\n\n${left.map((f) => `- ${f}`).join("\n")}`, "冲突没有解决完");
    }
    await this.git.commitAll(t.tree, h.repo, said(h, `${t.title}\n\n${t.summary ?? ""}`.trim()), this.config.links);
    const stat = await this.git.diffStat(t.tree, t.base);
    delete t.unchanged;
    if (!stat.files.length) {
      // Asked once whether that is meant; after that the checks decide, and the steward hears the grounds.
      if (report.status !== "unchanged" && !t.emptyOnce) {
        t.emptyOnce = true;
        return this.again(m, t, "rework", "## 没有检测到改动\n\n工作目录里没有任何文件改动。该改的请实际改好；确实什么都不用改时，把 status 写成 unchanged，在 summary 里写明依据。", "没有产生改动");
      }
      t.unchanged = true;
      delete t.stat;
      return this.go(t, "check");
    }
    t.stat = { files: stat.files.length, add: stat.add, del: stat.del };
    this.go(t, "check");
  }

  async phase_check(m, t, entry) {
    const cwd = m.kind === "git" ? t.tree.path : m.directory;
    const step = { role: "check", kind: "check", round: t.round + 1, startedAt: now(), childId: null };
    if (t.checks.length) t.attempts.push(step);
    this.save(m);
    const failed = await this.runChecks(m, t.checks, cwd, entry.controller.signal, (r) => (t.lastChecks = step.checks = r), { ...holderOf(m, t), never: t.ownChecks }).finally(() => (step.endedAt = now()));
    step.outcome = failed ? "不通过" : "通过";
    if (m.kind === "git") await this.git.discard(t.tree, this.config.links);
    await this.strayed(m, t); // what a check wrote next door is nobody's work
    if (failed) return this.again(m, t, "rework", checkFeedback(failed), `检查没通过：${failed.command}`);
    if (t.checks.length) this.event(m, `检查通过：${t.title}`, { task: t.id });
    if (t.unchanged) return this.go(t, "end");
    const wrong = m.repos && (await this.inspectChange(m, t));
    if (wrong) return this.again(m, t, "rework", wrong.feedback, wrong.why);
    // Without git there is no diff to show a reviewer.
    this.go(t, t.review && m.kind === "git" ? "review" : m.kind === "git" ? "merge" : "end");
  }

  async phase_review(m, t, entry) {
    const base = await this.git.mergeBase(t.tree, "HEAD", holderOf(m, t).branch);
    const stat = await this.git.diffStat(t.tree, base);
    let verdict = null;
    const env = await this.lend(m, t.repo, t.tree.path, entry.controller.signal);
    const repos = this.around(m, t);
    const seen = await this.git.head(t.tree);
    for (let i = 0; i < 2 && !verdict; i++) {
      const r = await this.agentTurn(m, t, entry, {
        role: "reviewer",
        kind: "review",
        seen,
        around: surroundings({ repos, env }, true),
        prompt: async () => reviewerPrompt({ mission: m, repos, env, task: t, base, stat, notes: await this.known(m, t), again: i > 0 }),
        followUp: (last, around) => reviewerFollowUp({ task: t, base, last, around }),
      });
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
    const h = holderOf(m, t);
    await this.locked(`merge:${m.id}:${h.repo}`, async () => {
      if (m.repos) await this.git.discard(h.tree, this.config.links, h.at); // a worker next door may be writing here
      const r = await this.git.merge(h.tree, h.repo, t.branch, said(h, `合并任务：${t.title}`));
      if (r.ok) {
        t.commit = h.at = await this.git.head(h.tree);
        t.files = (await this.git.diffStat(h.tree, `${t.commit}^1`, t.commit)).files.slice(0, 300).map((f) => f.file);
        if (t.mergeFrom) h.baseCommit = t.mergeFrom;
        t.attempts.push({ role: "merge", kind: "merge", round: t.round + 1, startedAt: now(), endedAt: now(), childId: null, outcome: "合入", commit: t.commit });
        return this.finish(m, t);
      }
      // Bring the others' work into the task's worktree and let a worker reconcile the two there.
      const c = await this.git.merge(t.tree, h.repo, h.branch, said(h, `合并 ${h.branch}`), { keep: true });
      if (c.ok) return; // merged cleanly from this side: the next pass merges it back
      t.conflicts = c.conflicts;
      this.again(m, t, "conflict", `## 冲突的文件\n\n${c.conflicts.map((f) => `- ${f}`).join("\n")}`, `和其他任务的改动冲突：${c.conflicts.join("、")}`);
    });
  }

  /** What the program itself reads in a task's change: secrets, and interfaces others already use. */
  async inspectChange(m, t) {
    const h = holderOf(m, t);
    const base = await this.git.mergeBase(t.tree, "HEAD", h.branch);
    const secrets = secretsAdded((await this.git.diffText(t.tree, base, "HEAD")).text, { strict: h.name === SPECS });
    if (secrets.length) return { why: "写进了敏感信息", feedback: `## 写进了敏感信息\n\n下面几处不能明文提交。改成配置项的名字，说明用途和向谁申请；示例用 \`\${名字}\` 或 \`<密码>\` 这样的占位。\n\n${secrets.slice(0, 30).map((s) => `- ${s}`).join("\n")}` };
    const head = await this.git.head(t.tree);
    const report = await this.interfaces(m, { [h.name]: head }).catch((e) => void this.log({ mission: m.id, interfaces: String(e?.message ?? e) }));
    const agreed = (name) => m.contracts?.some((c) => c.provider === name && c.compat === "breaking");
    const breaks = (report?.repos ?? []).filter((r) => !agreed(r.name)).flatMap((r) => r.breaks.map((b) => `${r.name}：${b}`));
    const before = new Set(t.breaks ?? []);
    t.breaks = breaks;
    // Said once: reading code by its text can be wrong, so the second time it goes to the reviewer and into the result.
    const fresh = breaks.filter((b) => !before.has(b));
    if (fresh.length) return { why: "改动会影响已有的使用方", feedback: `## 接口改动和已有的使用方不兼容\n\n程序比较了改动前后的接口，发现：\n\n${fresh.slice(0, 30).map((b) => `- ${b}`).join("\n")}\n\n确认的约定里没有说可以这样改。请改成兼容的做法，如保留原来的字段、新参数设为可选。如果必须这样改，用 blocked 说明原因；如果是程序认错了，在 summary 里写明依据。` };
    return null;
  }

  /** How the interfaces of a change differ from where each repository began. `at`: commits to read instead of the merged ones. */
  async interfaces(m, at = {}) {
    const wanted = (n) => n.endsWith(".java") || INTERFACE_FILES.test(n);
    const surface = async (r, commit) => {
      const key = `${r.repo}@${commit}`;
      if (!this.surfaces.has(key)) {
        if (this.surfaces.size > 24) this.surfaces.delete(this.surfaces.keys().next().value);
        const files = await this.git.readFiles(r.repo, commit, wanted);
        this.surfaces.set(key, files ? read(files) : { ...read([]), unknown: ["文件太多，没有比较接口"] });
      }
      return this.surfaces.get(key);
    };
    const all = [];
    for (const r of m.repos) {
      const now_ = at[r.name] ?? r.at;
      const touched = now_ !== r.baseCommit && (await this.git.diffStat(r.repo, r.baseCommit, now_)).files.some((f) => wanted(f.file));
      all.push({ r, now: now_, touched });
    }
    if (!all.some((x) => x.touched)) return { repos: [], calls: [] };
    for (const x of all) Object.assign(x, { was: await surface(x.r, x.r.baseCommit), is: await surface(x.r, x.now) });
    const repos = [];
    for (const x of all) {
      const others = all.filter((o) => o !== x);
      if (!x.was.endpoints.size && !x.is.endpoints.size) continue;
      const d = compare(withTypes(x.was, others.map((o) => o.was)), withTypes(x.is, others.map((o) => o.is)));
      if (!x.touched && !d.breaks.length) continue;
      repos.push({ name: x.r.name, source: x.is.source, ...d });
    }
    const calls = [];
    for (const c of all) for (const p of all) {
      const known = (service) => service === p.r.name || (p.r.provides ?? []).some((q) => q.id === service);
      if (c === p) continue;
      const old = new Set(unanswered(c.was, p.was, known)); // wrong already, or not understood: nothing this change did
      calls.push(...unanswered(c.is, p.is, known).filter((u) => !old.has(u)).map((u) => `${c.r.name} → ${p.r.name}：${u}`));
    }
    return { repos, calls };
  }

  /** The person agreed to change what was agreed: both sides hear of it. Returns what is already done on the old words. */
  async changeContract(id, input) {
    const m = this.mission(id);
    this.assertOpen(m);
    const [c] = normalizeContracts([input], (m.repos ?? []).map((r) => r.name));
    const i = (m.contracts ??= []).findIndex((x) => x.id === c.id);
    if (i < 0) m.contracts.push(c);
    else m.contracts[i] = c;
    const involved = m.tasks.filter((t) => t.writes && [c.provider, ...c.consumers].includes(t.repo));
    for (const t of involved) {
      const live = this.live.get(`${m.id}/${t.id}`);
      if (t.status === "running" && t.phase === "work" && live?.childId) await this.ports.steer(m, live.childId, `约定改了，以这份为准：\n${contractText(c)}`).catch(() => {});
    }
    this.event(m, `${i < 0 ? "增加" : "修改"}约定：${c.title}`);
    this.save(m);
    return involved.filter((t) => t.status === "done" || (t.status === "running" && t.phase !== "work"));
  }

  /** For the worker: the repositories around its own. */
  around(m, t) {
    if (!m.repos) return undefined;
    const contracts = (m.contracts ?? []).filter((c) => c.provider === t.repo || c.consumers.includes(t.repo)).map((c) => ({ side: c.provider === t.repo ? "提供方" : "使用方", text: contractText(c) }));
    return Object.assign([...m.repos, ...shelf(m)].map((r) => ({ name: r.name, dir: r.dir, role: r.role, mine: r.name === t.repo, specs: r.name === SPECS, notes: r.conventions })), { contracts });
  }
  /** Other repositories the worker wrote to although only its own is its business; put back as they were. */
  async strayed(m, t) {
    const out = [];
    for (const r of m.repos ? [...m.repos, ...shelf(m)] : []) {
      if (r.name === t.repo) continue;
      await this.locked(`merge:${m.id}:${r.repo}`, async () => {
        if (!r.tree || ((await this.git.head(r.tree)) === r.at && !(await this.git.changes(r.tree, this.config.links)))) return;
        await this.git.discard(r.tree, this.config.links, r.at);
        out.push(r.name);
      });
    }
    return out;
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

  block(m, t, text, { asks = false, feedback, quiet = false, recheck = false } = {}) {
    t.status = "blocked";
    t.problem = { text, asks, at: now(), ...(feedback ? { feedback } : {}), ...(recheck ? { recheck } : {}) };
    this.event(m, `${asks ? "需要决定" : "卡住"}：${t.title}`, { task: t.id, level: "warn" });
    if (!quiet) this.notice(m, `任务“${t.title}”（${t.id}）${asks ? "的执行者需要一个决定" : "卡住了"}：\n${tail(text, 1500)}`);
  }

  async finish(m, t) {
    if (t.tree) {
      await this.remember(m, t).catch((e) => this.log({ mission: m.id, task: t.id, notes: String(e?.message ?? e) }));
      await this.dropTree(m, t);
    }
    Object.assign(t, { status: "done", phase: "done", endedAt: now(), feedback: "" });
    this.event(m, `${t.unchanged ? "完成，没有需要改的" : "完成"}：${t.title}`, { task: t.id, level: "ok" });
  }

  /** What the worker says it found out, kept for the repository it is about. */
  async remember(m, t) {
    const notes = t.notes ?? [];
    delete t.notes;
    if (!this.config.notes || !notes.length) return;
    const h = holderOf(m, t);
    const next = m.repos ? [...m.repos, ...shelf(m)] : [];
    const beside = (n) => next.find((r) => r !== h && n.where.startsWith(`../${r.dir}/`));
    await this.notes.keep(h.repo, t.commit ?? (await this.git.head(t.tree)), notes.filter((n) => !n.where.startsWith("../")), t.title);
    for (const r of next) await this.notes.keep(r.repo, r.at, notes.filter((n) => beside(n) === r).map((n) => ({ ...n, where: n.where.slice(r.dir.length + 4) })), t.title);
  }
  /** What is known of the task's repository and, more briefly, of those beside it. */
  async known(m, t) {
    if (!this.config.notes || !t.tree) return [];
    const h = holderOf(m, t);
    const about = `${t.title}\n${t.brief}\n${t.acceptance.join("\n")}`;
    try {
      const out = await this.notes.recall(h.repo, await this.git.head(t.tree), { about });
      for (const r of m.repos ? [...m.repos, ...shelf(m)] : []) if (r !== h) out.push(...(await this.notes.recall(r.repo, r.at, { about, room: 600 })).map((n) => ({ ...n, where: `../${r.dir}/${n.where}` })));
      return out;
    } catch (e) {
      this.log({ mission: m.id, task: t.id, notes: String(e?.message ?? e) });
      return [];
    }
  }

  /** The agent of an earlier round that can go on, or null: it has to be the same kind, and not have gone wrong. */
  earlier(t, role, as) {
    if (!this.config.reuseSessions || !this.ports.resume) return null;
    const a = t.attempts.findLast((x) => x.role === role && x.childId);
    if (!a || a.as !== as || !a.endedAt || ["超出长度", "拒绝", "被中断"].includes(a.outcome)) return null;
    if (["出错", "超时"].includes(a.outcome) && t.faults > 1) return null; // its history may be what it chokes on
    return t.attempts.filter((x) => x.childId === a.childId).length < MAX_TURNS ? a : null;
  }

  /** One turn of one agent. Returns null when it did not finish and the task's next step is set. */
  async agentTurn(m, t, entry, { role, kind, prompt, followUp, around = "", seen }) {
    const { signal } = entry.controller;
    const def = this.roles[role] ?? { ...this.roles.builder, writes: t.writes }; // a role taken out of the settings meanwhile
    const as = JSON.stringify([def.model ?? null, def.preset ?? null]);
    const told = crypto.createHash("sha256").update(around).digest("hex").slice(0, 12);
    const attempt = { role, kind, round: t.round + 1, startedAt: now(), childId: null, as, told, ...(seen ? { seen } : {}) };
    let last = this.earlier(t, role, as);
    const label = `${def.name}：${t.title}${kind === "first" || (kind === "review" && !t.round) ? "" : `（${{ review: `第 ${t.round + 1} 次`, rework: "返工", resume: "续做", answer: "答复后继续", conflict: "解决冲突" }[kind]}）`}`;
    let run;
    for (;;) {
      if (signal.aborted) throw new Leave();
      try {
        run = last
          ? await this.ports.resume({ mission: m, task: t, role: def, childId: last.childId, prompt: followUp(last, last.told === told ? "" : around) })
          : await this.ports.spawn({ mission: m, task: t, role: def, label, prompt: await prompt(), cwd: t.tree?.path ?? m.directory });
        break;
      } catch (e) {
        if (last && e?.code !== "ACTIVATION_LIMIT_REACHED") {
          this.log({ mission: m.id, task: t.id, notResumed: String(e?.message ?? e).slice(0, 400) });
          last = null; // a fresh one can do it as well, it only has to look around first
          continue;
        }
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
    this.activity.set(run.childId, { mission: m.id, task: t.id, text: "", count: 0, at: Date.now(), alive: Date.now(), running: 0, waiting: 0 });
    this.save(m);

    let watch;
    const stopped = new Promise((resolve) => {
      watch = this.watch(m, t, run.childId, (why) => resolve({ stopReason: "timeout", diagnostic: why }));
      signal.addEventListener("abort", () => resolve({ stopReason: "left" }), { once: true });
    });
    const r = await Promise.race([run.result.catch((e) => ({ stopReason: "error", diagnostic: String(e?.message ?? e) })), stopped]);
    clearInterval(watch);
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
    } else if (r.stopReason === "timeout") {
      await this.fault(m, t, signal, `${def.name}${r.diagnostic}，已经停下`, t.next === "conflict" ? "conflict" : "resume");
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

  /** A sign that an agent is at work: words from the model, or a tool (`running`) or a person (`waiting`) it waits for. */
  alive(childId, change = {}) {
    const a = this.activity.get(childId);
    if (!a) return;
    a.alive = Date.now();
    for (const [k, n] of Object.entries(change)) a[k] = Math.max(0, a[k] + n);
  }

  /**
   * Stops an agent that is stuck, not one that is slow. Work that goes on past the expected time is
   * mentioned once; long after that the agent is asked for what it has, and only then stopped.
   */
  watch(m, t, childId, stop) {
    let spent = 0, last = Date.now(), told = false, asked = null;
    const tick = Math.min(15_000, (Math.min(this.config.stallMinutes, this.config.taskTimeoutMinutes) * MINUTE) / 4);
    return setInterval(() => {
      const a = this.activity.get(childId);
      const at = Date.now();
      const passed = at - last;
      last = at;
      if (!a) return;
      if (a.waiting || passed > tick * 4) return void (a.alive = at); // a person's time, or the machine slept
      spent += passed;
      const { stallMinutes, taskTimeoutMinutes: expected } = this.config;
      const quiet = a.running ? Math.max(expected, stallMinutes) : stallMinutes; // a build may say nothing for long
      if (at - a.alive > quiet * MINUTE) return stop(`${quiet} 分钟没有动静`);
      if (asked !== null) return void (spent - asked > GRACE * MINUTE && stop(`做了 ${Math.round(spent / MINUTE)} 分钟，提醒后仍没有交付`));
      if (spent > expected * MINUTE && !told) {
        told = true;
        this.event(m, `已经做了 ${expected} 分钟，还在进行：${t.title}`, { task: t.id });
        this.save(m);
        this.notice(m, `任务“${t.title}”（${t.id}）这一轮已经做了 ${expected} 分钟，仍在正常进行${a.text ? `（最近：${a.text}）` : ""}，程序没有停它。告诉用户即可，不用处理；用户想先看现有的结论，就用 message 让它收尾。`);
      }
      if (spent > expected * PATIENCE * MINUTE) {
        asked = spent;
        this.event(m, `时间太长，请执行者先交付已有的结果：${t.title}`, { task: t.id, level: "warn" });
        this.ports.steer(m, childId, `这一轮已经用了很长时间。请不要再展开新的内容，在 ${GRACE} 分钟内收尾，按规定的格式交付现在已有的结果，并写明哪些还没有做、没有看。没有核实的不要写成结论。`).catch((e) => this.log({ mission: m.id, task: t.id, wrapUp: String(e?.message ?? e) }));
      }
    }, tick);
  }

  countUsage(m, attempt) {
    // A session's figures only grow: a later round's share is what came on top of the earlier ones.
    this.locked(`usage:${attempt.childId}`, async () => {
      const before = { tokens: 0, cached: 0 };
      for (const a of m.tasks.flatMap((t) => t.attempts)) if (a !== attempt && a.childId === attempt.childId) for (const k of Object.keys(before)) before[k] += a[k] ?? 0;
      const u = await this.ports.usage(attempt.childId, before.tokens);
      if (!u || this.closed) return;
      attempt.tokens = Math.max(0, u.fresh - before.tokens);
      attempt.cached = Math.max(0, u.cached - before.cached);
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
    this.event(m, `用量超过上限，暂停（已用 ${used} token，不含缓存）`, { level: "warn" });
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
  async runChecks(m, commands, cwd, signal, keep, h = null, { env: given, secrets = [], lend = true } = {}) {
    const results = [];
    const trial = commands.length && this.trials.get(m.id)?.done;
    if (trial) await Promise.race([trial, new Promise((r) => signal.addEventListener("abort", r, { once: true }))]);
    const lent = lend && commands.length ? await this.lend(m, h?.name, cwd, signal) : null;
    const env = lent || given ? { ...lent, ...given } : null;
    for (const command of commands) {
      if (signal.aborted) throw new Leave();
      const started = Date.now();
      const r = await this.ports.run({ mission: m, command, cwd, signal, timeoutMs: this.config.checkTimeoutMinutes * 60_000, ...(env ? { env } : {}) });
      if (signal.aborted) throw new Leave();
      results.push({ command, ok: r.ok, code: r.code, timedOut: Boolean(r.timedOut), ms: Date.now() - started, tail: tail(mask(r.output ?? "", secrets)) });
      keep(results);
      if (r.ok) continue;
      // Was it failing before anything was changed? Then no rework of this task will make it pass.
      if (h?.standing?.includes(command) && !h.never?.includes(command)) {
        const before = h.baseline?.find((b) => b.command === command);
        if (before && !before.ok && !before.cannot) {
          results.at(-1).before = true;
          this.event(m, `检查没通过，但改动之前就没通过：${command}`, { level: "warn" });
          continue;
        }
      }
      return results.at(-1);
    }
    keep(results);
    return null;
  }

  // ---- packages changed here and used next door

  /** The packages of every repository of the change, as merged so far, marked where the change touched them. */
  async packages(m) {
    const all = [];
    for (const r of m.repos) {
      const files = r.at === r.baseCommit ? [] : (await this.git.diffStat(r.repo, r.baseCommit, r.at)).files.map((f) => f.file);
      all.push(...markTouched(await modulesIn(this.git, r.tree.path), files).map((x) => ({ ...x, repo: r.name, at: path.join(r.tree.path, x.dir) })));
    }
    return all;
  }

  /**
   * Puts the changed packages that repository `name` uses within reach of the worktree at `cwd`; without
   * a name, those that any repository uses from another. Returns the environment that makes the
   * build tools look there, or null when nothing is needed.
   */
  async lend(m, name, cwd, signal) {
    if (!m.repos) return null;
    // One at a time: what is being installed for one task must not be copied half done for another.
    return this.locked(`packages:${m.id}`, async () => {
      if (signal.aborted) throw new Leave();
      const all = await this.packages(m);
      const roots = name ? (await modulesIn(this.git, cwd)).map((x) => ({ ...x, repo: name, at: path.join(cwd, x.dir) })) : all;
      const needed = name ? neededBy(roots, all) : m.repos.flatMap((r) => neededBy(all.filter((x) => x.repo === r.name), all)).filter((x, i, l) => l.indexOf(x) === i);
      const env = {};
      const jars = needed.filter((x) => x.kind === "maven");
      if (jars.length) {
        let ready = true;
        for (const x of jars) ready &&= await this.install(m, x, all, signal);
        if (ready) env.MAVEN_OPTS = await this.borrow(m, jars, cwd);
      }
      const go = needed.filter((x) => x.kind === "go");
      if (go.length) {
        env.GOWORK = path.join(lentDir(cwd), "steward.work");
        // The copies in `cwd` come first: a repository's own module may also be needed by what it uses.
        const own = roots.filter((x) => x.kind === "go");
        fs.rmSync(env.GOWORK, { force: true });
        fs.writeFileSync(env.GOWORK, goWork([...own, ...go.filter((x) => !own.some((o) => o.id === x.id))]));
      }
      return Object.keys(env).length ? env : null;
    });
  }

  /** Builds one changed package where its repository is merged, into that worktree's own Maven repository. False when there is no Maven to do it with. */
  async install(m, x, all, signal) {
    const r = m.repos.find((y) => y.name === x.repo);
    const mine = all.filter((y) => y.repo === r.name);
    return this.locked(`merge:${m.id}:${r.repo}`, async () => {
      const store = path.join(r.tree.path, LENT, "m2");
      if (r.installed?.at === r.at && r.installed.ids.includes(x.id) && fs.existsSync(store)) return true;
      const run = (command, env) => this.ports.run({ mission: m, command, cwd: r.tree.path, signal, timeoutMs: this.config.checkTimeoutMinutes * 60_000, ...(env ? { env } : {}) });
      const mvn = mavenOf(r);
      this.personal ??= new Map();
      if (!this.personal.has(mvn)) {
        const said_ = (await run(`${mvn} -X -B -N validate`)).output ?? "";
        if (signal.aborted) throw new Leave();
        const found = localRepository(said_);
        if (!found) {
          // The work itself may do without; that its checks saw the released package is said with the result.
          if (!m.noMaven) this.event(m, `运行不了 ${mvn}，改过的公共包没有提供给使用方：${tail(said_.trim(), 300)}`, { level: "warn" });
          m.noMaven = true;
          return false;
        }
        this.personal.set(mvn, found);
      }
      delete m.noMaven;
      r.mavenHome = this.personal.get(mvn);
      const command = installCommand(x, mine, mvn);
      const done = await run(command, { MAVEN_OPTS: await this.borrow(m, neededBy([x], all).filter((y) => y.kind === "maven" && y.repo !== r.name), r.tree.path, r) });
      if (signal.aborted) throw new Leave();
      await this.git.discard(r.tree, this.config.links, r.at);
      if (!done.ok) throw new Error(`公共包 ${x.id}（${r.name}）没有构建成功，用到它的仓库不能编译。命令 \`${command}\` ${done.timedOut ? "超时" : `退出码 ${done.code}`}：\n${tail(done.output ?? "", 1500)}`);
      r.installed = { at: r.at, ids: [...(r.installed?.at === r.at ? r.installed.ids : []), x.id] };
      this.event(m, `${r.name}：公共包 ${x.id} 已提供给这次变更里的使用方`);
      this.save(m);
      return true;
    });
  }

  /** Copies installed packages into the Maven repository of a worktree, and returns the settings to use it. */
  async borrow(m, jars, tree, self = null) {
    const lentTo = lentDir(tree);
    const own = path.join(lentTo, "m2");
    if (fs.lstatSync(own, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(own);
    fs.mkdirSync(own, { recursive: true });
    const from = m.repos.filter((r) => jars.some((x) => x.repo === r.name));
    const list = path.join(lentTo, "m2.json");
    let had = {};
    try {
      had = JSON.parse(fs.readFileSync(list, "utf8"));
    } catch {}
    for (const r of from) {
      const store = path.join(r.tree.path, LENT, "m2");
      const now_ = JSON.stringify(r.installed);
      // With an old Maven this holds everything it downloaded, so not again for every check.
      if (store === own || had[r.name] === now_) continue;
      dropLinks(own); // this runs outside the sandbox: a link a worker left there would lead the copy elsewhere
      await fs.promises.cp(store, own, { recursive: true, force: true });
      had[r.name] = now_;
    }
    fs.rmSync(list, { force: true });
    fs.writeFileSync(list, JSON.stringify(had));
    return mavenOptions(own, (self ?? from.find((r) => r.mavenHome))?.mavenHome);
  }

  // ---- the changed services, running together

  /** The commit work in a repository would start from now, as far as this machine knows. */
  async startOf(r) {
    const at = await this.git.inspect(r.path);
    const remote = at && (await this.git.remoteOf(at.root));
    return at && ((remote && (await this.git.resolve(at.root, `refs/remotes/${remote}/${r.baseBranch}`))) || (await this.git.resolve(at.root, `refs/heads/${r.baseBranch}`)));
  }

  /** What running a repository's service at `commit` takes and does: for the person to agree to, and again before each run. */
  async survey(r, commit) {
    const { run } = r;
    const missing = [];
    const config = run.config.map((file) => ({ file, from: findConfig(file, { checkout: r.repo ?? r.path, name: r.name, own: this.config.configDir }) }));
    for (const c of config) if (!c.from) missing.push(`${r.name}：找不到配置文件 ${c.file}（在仓库目录${this.config.configDir ? `和 ${this.config.configDir}` : ""}里找过${this.config.configDir ? "" : "；放在别处时，请在设置里填“本机配置目录”"}）`);
    for (const e of run.env) if (!process.env[e]) missing.push(`${r.name}：没有环境变量 ${e}，设好以后要重启 dsh`);
    const settings = {};
    for (const c of config) if (c.from) Object.assign(settings, settingsIn(c.file, fs.readFileSync(c.from, "utf8")));
    for (const [k, v] of Object.entries(run.properties)) settings[k] = String(v);
    const files = await this.git.readFiles(r.repo ?? r.path, commit, READ);
    if (!files) missing.push(`${r.name}：代码文件太多，看不出启动后会不会影响开发环境`);
    const code = inspectCode(files ?? [], settings);
    for (const u of code.unknown) missing.push(`${r.name}：${u}，不能保证不和开发环境抢消息。请在地图的 run.properties 里写明用到的配置项在开发环境的值`);
    const secrets = secretValues({ ...settings, ...Object.fromEntries(run.env.filter((e) => process.env[e]).map((e) => [e, process.env[e]])) }, run.env);
    return { missing, config, secrets, service: run.service || code.service || r.name, listeners: code.listeners, dangers: code.dangers.map((d) => `${r.name}：${d}`) };
  }

  /** The closing checks with the changed services running, then the states in between, as repositories get merged. */
  async together(m, signal, checks) {
    // One change at a time: several sets of services are more than a development machine carries.
    return this.locked("services", async () => {
      if (signal.aborted) throw new Leave();
      const repos = deliveryOrder(m.repos, m.tasks).map((n) => m.repos.find((r) => r.name === n)).filter((r) => m.services.includes(r.name));
      const built = new Set();
      const failed = await this.withServices(m, signal, repos, built, checks, (up, plans, bad) => {
        m.joint = { at: now(), ok: !bad, services: up.map((u) => ({ repo: u.r.name, service: plans.get(u.r).service, commit: u.r.at, config: u.r.run.config })), muted: up.flatMap((u) => plans.get(u.r).listeners.map((l) => `${l.topic}（${l.group}）`)) };
      });
      if (!failed && m.stepChecks?.length) await this.halfway(m, signal, repos, built);
      return failed;
    });
  }

  /**
   * While the repositories are merged one after the other, new and old versions run side by side. Each
   * such state is started and tried with what worked before the change. What does not work is for the
   * person to decide on, so it is reported and does not fail the work.
   */
  async halfway(m, signal, repos, built) {
    const changed = repos.filter((r) => r.at !== r.baseCommit);
    if (changed.length < 2) return;
    const trees = [];
    const old = new Map();
    const place = async (r, dir) => {
      const tree = await this.locked(`repo:${r.repo}`, async () => {
        await this.git.removeWorktree(r.repo, { path: dir }, this.config.links); // left behind when dsh was killed
        return this.git.addDetached(r.repo, dir, r.baseCommit);
      });
      trees.push([r, tree]);
      this.link(r, tree);
      return tree;
    };
    // The checks run where every repository lies in the version of that state.
    const stage = (cast) => {
      const dir = this.treeDir(m, "step");
      fs.rmSync(dir, { recursive: true, force: true }); // holds links only, which are removed and not followed
      fs.mkdirSync(dir, { recursive: true });
      for (const r of [...m.repos.map((x) => cast.find((y) => y.name === x.name) ?? x), ...shelf(m)]) fs.symlinkSync(r.tree.path, path.join(dir, r.dir), "junction");
      return dir;
    };
    const attempt = async (cast) => {
      const cwd = stage(cast);
      let results = [];
      const failed = await this.withServices(m, signal, cast, built, (extra) => this.runChecks(m, m.stepChecks, cwd, signal, (x) => (results = x), null, { ...extra, lend: false }));
      return failed ?? results.find((x) => !x.ok) ?? null;
    };
    m.steps = [];
    try {
      for (const r of changed) old.set(r, { ...r, old: true, at: r.baseCommit, tree: await place(r, path.join(this.treeDir(m, "before"), r.dir)) });
      let before; // does it hold with nothing merged at all? Asked only when something fails.
      for (let i = 1; i < changed.length; i++) {
        const merged = changed.slice(0, i);
        const step = { merged: merged.map((r) => r.name), waiting: changed.slice(i).map((r) => r.name), commits: Object.fromEntries(repos.map((r) => [r.name, merged.includes(r) || !old.has(r) ? r.at : r.baseCommit])) };
        m.steps.push(step);
        this.event(m, `检查合并到一半的情况：${step.merged.join("、")} 已合并，${step.waiting.join("、")} 还没有`);
        this.save(m);
        try {
          const bad = await attempt(repos.map((r) => (merged.includes(r) ? r : (old.get(r) ?? r))));
          step.ok = !bad;
          if (bad) {
            before ??= (await attempt(repos.map((r) => old.get(r) ?? r))) ? "bad" : "good";
            if (before === "bad") Object.assign(step, { ok: null, why: "同样的用法在改动之前就不通过，说明不了问题" });
            else Object.assign(step, { command: bad.command, tail: tail(bad.tail, 1500) });
          }
        } catch (e) {
          if (e instanceof Leave) throw e;
          Object.assign(step, { ok: null, why: String(e?.message ?? e).slice(0, 600) });
        }
        this.event(m, step.ok ? "合并到一半时能正常使用" : step.ok === false ? `合并到一半时用不了：${step.command}` : `合并到一半的情况没有检查成：${step.why}`, { level: step.ok ? "ok" : "warn" });
      }
    } finally {
      fs.rmSync(this.treeDir(m, "step"), { recursive: true, force: true });
      for (const [r, tree] of trees) await this.locked(`repo:${r.repo}`, () => this.git.removeWorktree(r.repo, tree, this.config.links)).catch((e) => this.log({ mission: m.id, before: String(e?.message ?? e) }));
      fs.rmSync(this.treeDir(m, "before"), { recursive: true, force: true });
    }
  }

  /** Starts these services one after the other, runs `checks` against them, and stops them whatever happens. */
  async withServices(m, signal, repos, built, checks, keep = () => {}) {
    const plans = new Map();
    for (const r of repos) plans.set(r, { ...(await this.survey(r, r.at)), port: await freePort() });
    const missing = [...plans.values()].flatMap((p) => p.missing);
    if (missing.length) throw new Error(`服务没有启动，这台机器上还缺：\n- ${missing.join("\n- ")}\n补好以后用 recheck 重新检查`);
    const fresh = [...plans.values()].flatMap((p) => p.dangers).filter((d) => !m.accepted.includes(d));
    if (fresh.length) throw new Error(`服务没有启动，改动后的代码里有用户还没有同意的情况：\n- ${fresh.join("\n- ")}\n请告诉用户；用 recheck 时会请用户确认`);
    const secrets = [...new Set([...plans.values()].flatMap((p) => p.secrets))].sort((a, b) => b.length - a.length);
    const up = [];
    try {
      for (const r of repos) {
        this.event(m, `启动 ${r.name}${r.old ? "（改动前的版本）" : ""}，用于联合检查`);
        this.save(m);
        const failed = await this.launchService(m, r, plans, up, signal, secrets, built);
        if (failed) return failed;
      }
      const env = Object.fromEntries(up.map((u) => [addressName(u.r.name), u.url]));
      const failed = await checks({ env, secrets });
      const at = up.map((u) => [u, broke(u.log())]).find(([, x]) => x);
      if (at) throw new Error(`${at[0].r.name} ${at[1]}，已经停掉。远程配置里可能写了相反的设置，请告诉用户核对`);
      keep(up, plans, failed);
      if (failed) for (const u of up) failed.tail = tail(`${failed.tail}\n\n--- ${u.r.name} 的日志末尾 ---\n${tail(mask(u.log(), secrets), 1200)}`, 6000);
      return failed;
    } finally {
      for (const u of up) u.stop.abort();
      await Promise.all(up.map((u) => u.done));
      for (const u of up) u.clean();
    }
  }

  /** One service; it is added to `up` once there is something to stop. Resolves to a failed check, or null when it answers. */
  async launchService(m, r, plans, up, signal, secrets, built) {
    const plan = plans.get(r);
    const { run } = r;
    const dir = lentDir(r.tree.path);
    const temp = path.join(dir, "tmp");
    const file = path.join(dir, "service.log");
    const copied = [];
    const stop = new AbortController();
    const quit = () => stop.abort();
    signal.addEventListener("abort", quit, { once: true });
    const log = () => { try { return fs.readFileSync(file, "utf8").slice(-400_000); } catch { return ""; } };
    const me = { r, stop, url: "", done: null, log, clean: () => {
      signal.removeEventListener("abort", quit);
      // Settings and log may hold passwords.
      for (const f of [...copied, file, temp]) {
        try {
          fs.rmSync(f, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); // Windows holds on to files for a moment
        } catch (e) {
          this.event(m, `${r.name}：没能删除 ${f}（${e.code}）。里面可能有本机配置，请手动删除`, { level: "warn" });
        }
      }
    } };
    up.push(me);
    const failed = (command, output, timedOut = false) => ({ command, ok: false, code: 1, timedOut, repo: r.name, tail: tail(mask(output, secrets)) });
    fs.rmSync(temp, { recursive: true, force: true });
    fs.mkdirSync(temp);
    fs.rmSync(file, { force: true });
    const root = fs.realpathSync(r.tree.path);
    for (const c of plan.config) {
      const to = path.join(r.tree.path, c.file);
      if (!(await this.git.ignored(r.tree, c.file))) throw new Error(`${r.name}：${c.file} 没有被 git 忽略，不能把本机配置放进去。请先把它写进 .gitignore`);
      // What a worker committed may be a link that leads out of the worktree.
      let above = path.dirname(to);
      while (!fs.existsSync(above)) above = path.dirname(above);
      const real = fs.realpathSync(above);
      if (real !== root && !real.startsWith(root + path.sep)) throw new Error(`${r.name}：${c.file} 所在的目录指向仓库外面`);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.rmSync(to, { force: true });
      copied.push(to);
      fs.copyFileSync(c.from, to);
    }

    const lent = r.old ? null : await this.lend(m, r.name, r.tree.path, signal);
    const limit = this.config.checkTimeoutMinutes * 60_000;
    const build = run.build || (run.start ? "" : `${mavenOf(r)} -q -B -DskipTests${run.module === "." ? "" : ` -pl "${run.module}" -am`} package`);
    if (build && !built.has(r.tree.path)) {
      const b = await this.ports.run({ mission: m, command: build, cwd: r.tree.path, signal: stop.signal, timeoutMs: limit, ...(lent ? { env: lent } : {}) });
      if (signal.aborted) throw new Leave();
      if (!b.ok) return failed(build, b.output ?? "", b.timedOut);
      built.add(r.tree.path);
    }
    const jar = run.start ? null : bootJar(path.join(r.tree.path, run.module));
    if (!run.start && !jar) return failed(build, `构建后在 ${run.module}/target 里没有找到可以运行的 jar`);
    const java = process.env.JAVA_HOME ? `"${path.join(process.env.JAVA_HOME, "bin", "java")}"` : "java";
    const command = run.start ? run.start.replaceAll("{port}", String(plan.port)) : `${java} -jar "${path.relative(r.tree.path, jar)}"`;
    const peers = Object.fromEntries([...plans].filter(([x]) => x !== r).map(([x, p]) => [p.service, `http://127.0.0.1:${p.port}`]));
    const urlOf = (name) => [...plans].find(([x, p]) => x.name === name || p.service === name)?.[1].port;
    const env = {
      ...lent,
      ...Object.fromEntries(run.env.map((e) => [e, process.env[e]])),
      ...Object.fromEntries(Object.entries(run.addresses).filter(([, n]) => urlOf(n)).map(([e, n]) => [e, `http://127.0.0.1:${urlOf(n)}`])),
      PORT: String(plan.port),
      SPRING_APPLICATION_JSON: JSON.stringify(isolation({ port: plan.port, listeners: plan.listeners, peers, properties: run.properties })),
      JAVA_TOOL_OPTIONS: [process.env.JAVA_TOOL_OPTIONS, javaOptions(temp)].filter(Boolean).join(" "),
    };
    let ended = null;
    // Its output goes to a file: this is how the program can read it while the service runs.
    me.done = this.ports.run({ mission: m, command: `${command} > "${path.join(LENT, "service.log")}" 2>&1`, cwd: r.tree.path, signal: stop.signal, timeoutMs: 24 * 3600_000, env }).then((x) => (ended = x), (e) => (ended = { output: String(e?.message ?? e) }));
    const until = Date.now() + Math.min(limit, 5 * 60_000);
    for (;;) {
      if (signal.aborted) throw new Leave();
      const seen = log();
      const wrong = broke(seen);
      if (wrong) throw new Error(`${r.name} ${wrong}，已经停掉。远程配置里可能写了相反的设置，请告诉用户核对`);
      if (ended) return failed(`启动 ${r.name}`, `${seen}\n${ended.output ?? ""}`);
      const port = portIn(seen) ?? plan.port;
      if ((await listening(port)) && (!run.ready || (await answers(port, run.ready)))) {
        if (port !== plan.port && up.some((u) => u !== me)) this.event(m, `${r.name} 的远程配置把端口固定为 ${port}；比它先启动的服务如果要调用它，会连不上`, { level: "warn" });
        plan.port = port;
        me.url = `http://127.0.0.1:${port}`;
        return null;
      }
      if (Date.now() > until) return failed(`启动 ${r.name}`, `${seen}\n等了 ${Math.round((Math.min(limit, 5 * 60_000)) / 60_000)} 分钟，服务还没有准备好`, true);
      await this.sleep(300, signal);
    }
  }

  /** The closing checks again, after something around the work was put right. */
  recheck(id, accepted = []) {
    const m = this.mission(id);
    if (m.status !== "attention" || m.tasks.some((t) => !["done", "cancelled"].includes(t.status))) throw new Error("只有任务都做完、停在最后检查的任务单可以重新检查");
    if (m.repos) m.accepted = [...new Set([...(m.accepted ?? []), ...accepted])];
    delete m.problem;
    m.status = "running";
    this.event(m, "重新运行最后的检查");
    this.save(m);
    this.settle(m);
    return m;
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
    const changed = m.kind === "git" && m.tasks.some(changes);
    const cwd = m.kind === "git" && !m.repos ? m.tree.path : m.directory;
    const before = m.tasks.length;
    if ((m.repos ? m.checks.length || m.repos.some((r) => r.checks.length) : m.checks.length) && (changed || m.kind === "plain")) {
      this.event(m, "全部任务完成，运行总检查");
      this.save(m);
      const failed = m.repos ? await this.closingChecks(m, m.repos, signal) : await this.runChecks(m, m.checks, cwd, signal, (r) => (m.lastChecks = r), m);
      if (m.kind === "git" && !m.repos) await this.git.discard(m.tree, this.config.links);
      if (m.status !== "running" || m.tasks.length !== before) return; // cancelled, or more work was added meanwhile
      if (failed) {
        m.status = "attention";
        m.problem = `合在一起后检查没通过：${failed.repo ? `${failed.repo}：` : ""}${failed.command}`;
        this.event(m, m.problem, { level: "warn" });
        this.notice(m, `每个任务单独都通过了，但合在一起后${failed.repo ? `，${failed.repo} 的` : ""} \`${failed.command}\` 失败。请追加一个修复任务。输出末尾：\n${tail(failed.tail, 1500)}`);
        return;
      }
    }
    if (changed) await this.measure(m);
    else {
      await this.stopTrial(m);
      await this.clear(m);
      if (m.status !== "running" || m.tasks.length !== before) return; // new work gets its worktrees again
    }
    m.status = changed ? "ready" : "finished";
    m.endedAt = now();
    this.event(m, changed ? (m.repos ? "全部完成，等待交付" : "全部完成，等待合并") : "全部完成", { level: "ok" });
    if (!changed) this.advance();
    const results = m.tasks.filter((t) => t.status === "done").map((t) => `- ${t.title}（${t.id}）${t.unchanged ? `：没有需要改的，${t.checks.length ? "检查也通过" : "没有自动检查可以证明，请核对执行者给的依据"}。依据` : ""}：${tail(t.summary ?? "", 500)}`);
    this.notice(m, `${changed ? m.repos ? `全部完成，每个仓库都有自己的分支 ${m.workBranch}，还没有交付：\n${m.order.map((n) => m.repos.find((r) => r.name === n)).filter((r) => r.stat.files).map((r, i) => `${i + 1}. ${r.name} → ${r.baseBranch}：${r.stat.files} 个文件，+${r.stat.add} -${r.stat.del}`).join("\n")}\n${this.unproven(m)}` : `全部完成并通过验收，改动在分支 ${m.branch}（${m.stat.files} 个文件，+${m.stat.add} -${m.stat.del}），还没有合并到 ${m.baseBranch ?? "用户的分支"}。` : m.kind === "git" ? "全部完成，仓库没有改动，也没有留下分支。" : "全部完成。"}\n${results.join("\n")}`);
  }

  async measure(m) {
    if (m.repos) m.order = deliveryOrder(m.repos, m.tasks);
    const sum = { files: 0, add: 0, del: 0 };
    for (const r of holders(m)) {
      const stat = await this.git.diffStat(r.tree, r.baseCommit);
      if (m.repos) r.head = await this.git.head(r.tree);
      r.stat = { files: stat.files.length, add: stat.add, del: stat.del };
      for (const k of Object.keys(sum)) sum[k] += r.stat[k];
    }
    m.stat = sum;
    if (m.repos) m.shared = await this.sharedPackages(m).catch((e) => void this.log({ mission: m.id, packages: String(e?.message ?? e) }));
    if (m.repos) m.interfaces = await this.interfaces(m).catch((e) => ({ repos: [], calls: [], error: String(e?.message ?? e).slice(0, 300) }));
  }

  /** Packages this change touched that another of its repositories uses: they are released before that one is merged. */
  async sharedPackages(m) {
    const all = await this.packages(m);
    const out = [];
    for (const x of all.filter((y) => y.touched && y.id)) {
      const users = m.repos.filter((r) => r.name !== x.repo && neededBy(all.filter((y) => y.repo === r.name), all).includes(x)).map((r) => r.name);
      if (users.length) out.push({ id: x.id, kind: x.kind, version: x.version, repo: x.repo, users });
    }
    return out;
  }

  /** What the checks could not show; said with the result, never left out. */
  unproven(m) {
    const out = holders(m).flatMap((r) => [...(r.lastChecks ?? []).filter((c) => c.before).map((c) => `${m.repos ? `${r.name}：` : ""}\`${c.command}\` 改动之前就没通过，证明不了没有影响`), ...(m.repos && !r.checks.length ? [`${r.name}：没有配置检查命令`] : [])]);
    if (m.repos && !m.checks.length) out.push("没有把几个仓库连起来验证过");
    else if (m.repos && !m.services?.length) out.push("联合检查时没有启动服务");
    for (const x of m.steps ?? []) {
      const state = `${x.merged.join("、")} 已合并、${x.waiting.join("、")} 还没合并时`;
      if (x.ok === false) out.push(`${state}，原来的用法不能用：\`${x.command}\`。要么改成新旧都能用，要么一起上线`);
      else if (x.ok === null) out.push(`${state}能不能用，没有检查成：${x.why}`);
    }
    if (m.joint?.ok && m.repos.filter((r) => m.services.includes(r.name) && r.at !== r.baseCommit).length > 1 && !m.stepChecks?.length) out.push("没有检查合并到一半时，新旧版本能不能一起用");
    if (m.joint?.ok) {
      out.push(`联合检查只覆盖从本机服务发起的调用；开发环境里的服务用的仍是原来的版本`);
      if (m.joint.muted.length) out.push(`联合检查时本机没有消费消息：${m.joint.muted.join("、")}`);
    }
    for (const x of m.shared ?? []) out.push(`${x.repo} 的公共包 ${x.id}${x.version && !x.version.includes("$") ? ` ${x.version}` : ""} 还没有正式发布。${x.kind === "npm" || (x.kind === "maven" && m.noMaven) ? `${x.users.join("、")} 检查时用的是已发布的旧版本` : "检查时用的是这次变更里的版本"}。先按你们的流程发布它，${x.users.join("、")} 改用发布后的版本号，再合并`);
    for (const r of m.interfaces?.repos ?? []) out.push(...r.breaks.map((b) => `${r.name} 的接口不兼容：${b}`), ...r.unknown.slice(0, 8).map((u) => `${r.name} 的接口不能确定：${u}`));
    out.push(...(m.interfaces?.calls ?? []).map((c) => `调用对不上：${c}`));
    if (m.interfaces?.error) out.push(`接口没有比较成：${m.interfaces.error}`);
    return out.length ? `没有证明或需要留意的：\n- ${out.join("\n- ")}` : "";
  }

  /** Something the person did on the page. The steward learns of it with the next message, not by being woken. */
  note(m, text) {
    (m.asides ??= []).push(text);
    this.event(m, text);
    this.save(m);
  }

  /** What a task changed (`taskId`), or the whole mission. Null when there is nothing to show. */
  async diff(id, taskId, name) {
    const m = this.mission(id);
    if (m.kind !== "git") return null;
    const t = taskId ? this.task(m, taskId) : null;
    if (t) {
      const h = holderOf(m, t);
      if (t.commit) return this.git.diffText(h.repo, `${t.commit}^1`, t.commit);
      return t.tree ? this.git.diffText(t.tree, await this.git.mergeBase(t.tree, "HEAD", h.branch)) : null;
    }
    if (m.repos) {
      const parts = [];
      for (const r of m.repos) if ((!name || r.name === name) && r.head && r.stat?.files) parts.push(await this.git.diffText(r.repo, r.baseCommit, r.head, r.dir));
      return { text: parts.map((p) => p.text).join("\n"), truncated: parts.some((p) => p.truncated) };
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
  link(h, tree) {
    for (const name of this.config.links) {
      const from = path.join(h.repo, name);
      const to = path.join(tree.path, name);
      if (fs.existsSync(from) && !fs.existsSync(to)) fs.symlinkSync(from, to, "junction");
    }
  }
  async dropTree(m, holder) {
    if (!holder.tree) return;
    const tree = holder.tree;
    const h = m.tasks.includes(holder) ? holderOf(m, holder) : holder;
    // The links to the neighbours first: nothing may walk through them into another repository.
    if (m.repos && holder !== h) for (const r of [...m.repos, ...shelf(m)]) if (r !== h) fs.rmSync(path.join(path.dirname(tree.path), r.dir), { force: true });
    await this.locked(`repo:${h.repo}`, () => this.git.removeWorktree(h.repo, tree, this.config.links), { nested: m.status === "delivered" && !m.repos });
    if (m.repos) try {
      const around = path.dirname(tree.path);
      if (fs.readdirSync(around).every((n) => n === LENT)) fs.rmSync(path.join(around, LENT), { recursive: true, force: true });
      fs.rmdirSync(around);
    } catch {} // empty by now, unless other repositories are still there
    holder.tree = null;
  }
  /** A cancelled task's half-done work stays on its branch; only the directory goes. */
  async shelve(m, t) {
    if (!t.tree) return;
    if (t.branch && !fs.existsSync(path.join(t.tree.gitDir, "MERGE_HEAD"))) await this.git.commitAll(t.tree, holderOf(m, t).repo, `未完成（已取消）：${t.title}`, this.config.links).catch(() => {});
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

export const DELIVERY = { pushed: "已推送，等合并", merged: "已合并" };
export const STATUS = { waiting: "等待", running: "进行中", done: "完成", blocked: "卡住", cancelled: "取消" };
export const PHASE = { work: "执行", check: "检查", review: "评审", merge: "合并", end: "收尾", done: "完成" };
export const MISSION_STATUS = { queued: "排队", delivering: "正在合并", running: "进行中", paused: "暂停", attention: "需要处理", ready: "等待合并", merging: "已推送，等合并", finished: "完成", delivered: "已合并", cancelled: "取消" };
