// The steward's tools, mounted only in the steward preset (cordis.patch.yml).
export const name = "dsh-steward-tools";
export const inject = ["tools", "steward", "systemPrompt"];

const taskSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "title", "brief"],
  properties: {
    id: { type: "string", description: "小写英文短名，如 login-api" },
    title: { type: "string", description: "给用户看的中文短标题" },
    brief: { type: "string", description: "完整的任务说明。执行者看不到对话：写清背景、涉及的文件、具体要求、用户定过的事、不要做什么" },
    role: { type: "string", description: "交给谁，默认 builder" },
    repo: { type: "string", description: "在哪个仓库里做。任务单写了 repos 时必填；一件事要改几个仓库，就每个仓库拆成一个任务" },
    depends_on: { type: "array", items: { type: "string" }, description: "要先完成的任务 id。只写真正需要对方结果的，其余会并行" },
    acceptance: { type: "array", items: { type: "string" }, description: "验收标准，逐条可以核对。会改文件的任务必填" },
    checks: { type: "array", items: { type: "string" }, description: "完成后由程序运行的命令，退出码 0 才算过。只写项目里确实存在的命令" + (process.platform === "win32" ? "，写成 npm test 这样直接调用程序的形式；这台机器由 cmd.exe 执行，不要用 PowerShell 或 bash 的语法" : "") },
    review: { type: "boolean", description: "是否需要独立评审，默认需要。错字、文案、注释、配置值这类一眼能看清的小改动设为 false" },
    reports: { type: "array", items: { type: "string" }, description: "把以前调研任务的报告原文交给这个执行者，写成 任务单编号/任务 id，可以是别的任务单的。这样不用重新查，也不用把报告抄进 brief。同一份任务单里用 depends_on 就会自动带上" },
  },
};

const contractSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "title", "provider", "consumers", "detail", "compat"],
  properties: {
    id: { type: "string", description: "小写英文短名" },
    title: { type: "string" },
    provider: { type: "string", description: "提供方仓库" },
    consumers: { type: "array", items: { type: "string" }, description: "使用方仓库" },
    detail: { type: "string", description: "改动前后各是什么：路径、字段、类型、是否必填、默认值、出错时怎样；附一个真实的示例，两边都用它做测试数据" },
    compat: { type: "string", enum: ["compatible", "breaking", "unknown"], description: "没有改的使用方还能不能照常工作" },
    transition: { type: "string", description: "不是 compatible 时必填：上线过程中新旧版本并存时怎么办" },
  },
};

const output = {
  schema: { type: "object", additionalProperties: false, required: ["mission", "text"], properties: { mission: { type: "string" }, text: { type: "string" } } },
  render: (_args, value) => [{ type: "text", text: value.text }],
  presentationMeta: (_args, value) => ({ mission: value.mission }),
};

const LAOSHI = `

## 和 laoshi 怎么分工

这里装了 laoshi，它负责把一个需求从对齐、方案、开发、验证带到验收，留下需求说明和验收记录。

- 交给 laoshi：面向业务的新功能或规则变化，需要逐项对齐、要有人验收的。提需求的是测试、产品、项目经理时，一般都走它。
- 你自己安排：工程上的事，如修复原因清楚的缺陷、重构、调研、补测试、升级依赖、批量修改。
- 拿不准就问用户一句，说明两种做法的区别。一件事只走一边，不要两边同时做；不要改动 laoshi 正在开发的需求所在的目录和分支。
- laoshi 等用户回答时，把问题讲清楚，用户答了再用 reply 转达。方案由用户确认，你不能代替。`;

export function apply(ctx) {
  const { steward } = ctx;
  const tool = (def) =>
    ctx.tools.register({
      output,
      host: "independent",
      ...def,
      execute: async (args, exec) => {
        if (!exec.agent) throw new Error("只能在对话中使用");
        return def.execute(args && typeof args === "object" ? args : {}, exec);
      },
    });

  tool({
    name: "mission_start",
    description: "建立一份任务单并立即在后台执行。每个任务交给一个独立的执行者；程序负责并行、隔离、检查、评审、返工和汇总。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["title", "goal", "tasks"],
      properties: {
        title: { type: "string", description: "任务单的短标题" },
        goal: { type: "string", description: "整体要达到的结果，执行者和评审都会看到" },
        ...(Object.keys(steward.projects).length ? { project: { type: "string", enum: Object.keys(steward.projects), description: "在哪个项目里做，默认是对话所在的目录" } } : {}),
        repos: {
          type: "array",
          description: "改动涉及几个仓库时必填，也包括只需要一起验证、不改动的仓库。全部任务都只是调研时，写要看的仓库即可，不用选基线和分支。仓库名从 system_map 得到",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["name"],
            properties: {
              name: { type: "string" },
              base: { type: "string", description: "从哪条分支开始。地图里规定了固定分支的不用写；其余要先让用户选定，不能自己猜" },
              checks: { type: "array", items: { type: "string" }, description: "全部任务完成后在这个仓库里运行的检查，会加在地图里已有的检查之外" },
            },
          },
        },
        contracts: { type: "array", items: contractSchema, description: "仓库之间的约定：接口、消息、表结构、公共包。写了以后程序会弹窗请用户确认，再原样交给两边的执行者和评审" },
        unaffected: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "why"], properties: { name: { type: "string" }, why: { type: "string", description: "依据，写出文件" } } }, description: "地图里用到了要改的仓库、但判断为不受影响的仓库" },
        branch: { type: "string", description: "各仓库共用的工作分支名，按用户的习惯起，如 feature/需求号-短名；只在写了 repos 时有用" },
        tasks: { type: "array", items: taskSchema },
        priority: { type: "string", enum: ["high", "normal", "low"], description: "几份任务单同时进行时谁先用执行者，默认 normal" },
        after: { type: "string", description: "要等哪份任务单合并后再开始，写它的编号。这份工作建立在那份的结果上、或两份会改同一批文件时用" },
        services: { type: "array", items: { type: "string" }, description: "运行最后的 checks 之前，在本机启动哪些仓库的服务（仓库名，地图里要有 run）。只写这次改动的服务和它们之间要连起来的；没写的依赖用共享开发环境。程序会先请用户同意。checks 里用环境变量 <仓库名大写、连字符换成下划线>_URL 得到地址，如 STOCK_SERVICE_URL" },
        step_checks: { type: "array", items: { type: "string" }, description: "写了 services 且改动不止一个服务时用：改动之前就能用、合并过程中也不能坏的用法，写成命令。几个仓库是先后合并的，程序会按顺序启动每种新旧搭配来运行它们，也会在全部改完后运行。不要写这次新增的功能。不通过不算任务失败，会报告给用户决定" },
        checks: { type: "array", items: { type: "string" }, description: "全部任务合在一起后再运行的检查，如完整测试。写了 repos 时，在各仓库并排放着的上级目录里运行，用来验证它们连起来能不能用" },
      },
    },
    execute: (args, exec) => steward.start(exec, args),
  });
  tool({
    name: "mission_status",
    description: "查看任务单的进展；写上 task 可以看单个任务的过程、检查输出、评审意见和报告全文；再写上 step 可以看那一步里 agent 具体做了什么，用来分析为什么失败、返工或太慢。进展会主动通知你，只在用户询问或需要细节时使用。",
    parameters: { type: "object", additionalProperties: false, properties: { mission: { type: "string", description: "任务单编号，只有一份时可省略" }, task: { type: "string" }, step: { type: "integer", minimum: 1, description: "任务的第几个步骤" } } },
    execute: async (args, exec) => steward.status(exec, args),
  });
  tool({
    name: "mission_update",
    description: "调整进行中的任务单。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["action"],
      properties: {
        mission: { type: "string", description: "任务单编号，只有一份时可省略" },
        action: {
          type: "string",
          enum: ["add_tasks", "retry", "message", "cancel_task", "pause", "resume", "recheck", "cancel_mission", "set_priority", "archive", "check_merged", "mark_merged", "change_contract"],
          description: "set_priority 调整先后；archive 归档已结束的任务单；recheck 任务都做完、但停在最后检查时，环境修好以后只重新运行检查；add_tasks 追加任务（可依赖已有任务）；retry 让卡住的任务带着 message 里的答复重做；message 给正在工作的执行者补充说明；cancel_task 取消任务和依赖它的任务；pause 不再开始新的工作；cancel_mission 停掉整份任务单；check_merged 马上到远程核对推送的分支合并了没有；mark_merged 把一个仓库（写 repo）标记为已合并，只在程序核对不出来而用户明确说已经合并时用；change_contract 修改或增加一条约定（写 contract，整条写全），会弹窗请用户确认，并通知正在做的两边",
        },
        task: { type: "string" },
        repo: { type: "string" },
        contract: contractSchema,
        message: { type: "string" },
        priority: { type: "string", enum: ["high", "normal", "low"] },
        tasks: { type: "array", items: taskSchema },
      },
    },
    execute: (args, exec) => steward.update(exec, args),
  });
  tool({
    name: "mission_deliver",
    description: "交付已完成的改动，程序会弹窗请用户批准。一个仓库的：合并到用户开始时所在的分支，不推送。几个仓库的：全部预检通过后，按依赖顺序推送各自的工作分支，由用户在代码平台上合并；没有远程的仓库合并到本地。中途失败可以再次调用，会从没完成的仓库接着来。",
    parameters: { type: "object", additionalProperties: false, properties: { mission: { type: "string", description: "任务单编号，只有一份时可省略" } } },
    execute: (args, exec) => steward.deliver(exec, args),
  });

  tool({
    name: "mission_search",
    description: "在所有对话的任务单（包括已归档的）里查找以前做过的事：怎么拆的、结果如何、改了哪些文件；还会列出以前的执行者在这个项目的哪些文件里查清了什么。只能看，不能改别的对话的任务单。",
    parameters: { type: "object", additionalProperties: false, properties: { query: { type: "string", description: "关键词，空格分开表示都要出现；不写则列出最近的" } } },
    execute: async (args, exec) => steward.search(exec, args),
  });
  tool({
    name: "system_map",
    description:
      "系统地图：哪些仓库要一起改、谁提供什么、谁用到什么、各自从哪条分支开始、用什么命令检查。show 查看，并列出每个仓库现在的分支和可选的基线；scan 扫描各仓库，给出一份地图草稿，不保存；save 保存用户确认过的地图，程序会再弹窗请用户批准。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["show", "scan", "save"] },
        map: { type: "object", additionalProperties: true, description: "save 时写整份地图，格式和 scan 给出的一样。每个仓库还可以写 role（负责什么）、notes（约定）、branches.base（固定分支名，或 release/* 这样每次由用户选的）、branches.protected、commit（提交说明的格式，含 {title}）、deliver（push 或 merge）、checks、taskChecks、run（怎么在本机启动它的服务：service 注册的服务名、module Spring Boot 模块的目录、config 不提交的配置文件、env 需要的环境变量名、properties 附加的配置项、addresses 环境变量到仓库名的对应、ready 就绪检查的路径；不是 Spring Boot 的写 build 和 start，start 里用 {port} 表示端口）。只写名字和路径，不写密码" },
        ...(Object.keys(steward.projects).length ? { project: { type: "string", enum: Object.keys(steward.projects), description: "默认是对话所在的目录" } } : {}),
      },
    },
    execute: (args, exec) => steward.system(exec, args),
  });
  const withLaoshi = steward.laoshi.available();
  if (withLaoshi)
    tool({
      name: "laoshi",
      description:
        "和 laoshi（需求开发体系）配合。list 看它的需求进展；detail 看一个需求的步骤和文档；start 把一个新需求交给它，它会新开对话和用户对齐；reply 把用户的回答转给它；approve 在用户明确同意方案后确认（会再弹窗请用户确认）；resume 继续中断的；stop 停止。",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["action"],
        properties: {
          action: { type: "string", enum: ["list", "detail", "start", "reply", "approve", "resume", "stop"] },
          key: { type: "string", description: "需求的 key，从 list 得到" },
          text: { type: "string", description: "start：用户的需求，尽量用原话，附上已经谈清楚的内容；reply：用户的回答，不要替用户编" },
          title: { type: "string" },
          ...(Object.keys(steward.projects).length ? { project: { type: "string", enum: Object.keys(steward.projects), description: "start 时在哪个项目里做，默认当前目录" } } : {}),
        },
      },
      execute: (args, exec) => steward.requirement(exec, args),
    });

  const roles = Object.entries(steward.roles).filter(([, r]) => !r.internal);
  const projects = Object.entries(steward.projects);
  ctx.systemPrompt.section({
    name: "steward:roster",
    order: ctx.systemPrompt.getSectionOrder("DEPLOYMENT_PERSONA_PREFIX") + 0.5,
    text: `可以安排的角色：\n${roles.map(([id, r]) => `- ${id}（${r.name}）：${r.notes}`).join("\n")}${projects.length ? `\n\n登记的项目：\n${projects.map(([id, p]) => `- ${id}：${p.path}`).join("\n")}` : ""}${withLaoshi ? LAOSHI : ""}`,
  });
}
