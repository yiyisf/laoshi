# 环境准备与服务

流水线在服务启动验证、功能验证、缺陷修复和复验之前，要用当前代码把项目的服务启动起来。服务定义由 `/laoshi-setup` 生成：Paseo 上是 `paseo.json`，其他平台是 `.laoshi/services.json`。

## Paseo：paseo.json

`paseo.json` 是 Paseo 自己的项目文件，放在仓库根目录并提交。`/laoshi-setup` 可以生成它：

```json
{
  "worktree": { "setup": ["npm ci", "node scripts/paseo/copy-local-files.mjs .env"] },
  "scripts": {
    "test": { "command": "npm test" },
    "web": { "type": "service", "command": "node scripts/paseo/with-port.mjs npm run dev -- --port {PORT}" }
  }
}
```

`paseo.json` 是团队共用的，而 Paseo 在各系统上用不同的 shell 执行它的命令（macOS/Linux：bash 和 sh；Windows：准备命令用 PowerShell，带 `-ExecutionPolicy Bypass`，不受执行策略限制；脚本和服务用 cmd.exe）。所以 `/laoshi-setup` 只写各系统一样的命令，用到环境变量的地方交给它写进项目的两个小脚本：`scripts/paseo/copy-local-files.mjs`（从来源目录复制不提交的本地文件，没有就跳过）和 `scripts/paseo/with-port.mjs`（把 `{PORT}` 换成 Paseo 分配的端口，并设置 `PORT`）。手写 `$PASEO_PORT`、`%PASEO_PORT%`、`cp`、`Copy-Item` 这类只在某个系统上能用的命令时，`/laoshi-doctor` 会指出：在本机上会失败的标为⚠，只是换系统会失败的给出提示。

- `worktree.setup`：Paseo 新建 worktree 工作区时自动执行，新需求的工作区一建好就装好了依赖、带上了本地配置。
- `"type": "service"` 的脚本：流水线在服务启动验证、功能验证、缺陷修复和复验之前，通过 Paseo 带着当前代码重启它们，把地址（`http://web--<分支>--<项目>.localhost:6767` 这样的代理地址）交给步骤 agent，验证结束后停止。Paseo 为每个工作区分配独立端口，几个需求同时验证不会冲突，服务必须监听 Paseo 分配的端口（环境变量 `PASEO_PORT`，用 `with-port.mjs` 传给程序）。
- 服务没有启动成功时，最后的输出写到功能目录的 `.pipeline/services/<服务名>.log`，交给步骤 agent 查原因。
- 只有从 Paseo 对话启动的流水线才会这样做（需要知道是哪个工作区）。不想用时在配置中设 `"platformServices": "off"`，步骤 agent 会像以前一样自己启动服务。`serviceReadySeconds`（默认 120）是等待服务就绪的时间。
- 在 Paseo 设置中打开 **Enable Paseo tools** 后，步骤 agent 改完代码还可以自己重启这些服务。
- 写错时服务起不来，流水线会改由步骤 agent 自己启动服务，不会中断。
- PowerShell 被完全禁用（不只是执行策略）的 Windows 机器上，`worktree.setup` 无法执行；新工作区不会自动装依赖，步骤 agent 会按验证方法自己准备。

## 其他平台：.laoshi/services.json

DeepSeek Harness、摸高等没有内置服务管理的平台，由 laoshi 自己管理服务：`.laoshi/services.json` 写新建工作区时运行的准备命令和各个服务（启动命令、健康检查），laoshi 为每个工作区分配端口、启动服务、验证结束后停止。`/laoshi-setup` 会生成它，`laoshi doctor` 会检查它。
