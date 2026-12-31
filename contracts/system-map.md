# 系统地图：`.laoshi/system.json`

说明一个系统由哪些仓库组成、谁依赖谁、各仓库从哪条分支开始工作。有项目资料库 `project-specs` 时放在它里面（`project-specs/.laoshi/system.json`，由团队提交后共用），否则放在各仓库的上级目录下（`<上级目录>/.laoshi/system.json`）。两份都有时用资料库里的。目前由总管（`packages/dsh-steward/lib/system.mjs`）读写；laoshi 以后读同一份文件。

```json
{
  "schema": 1,
  "name": "商城",
  "commit": "feat: {title}",
  "branches": { "protected": ["main", "release/*"] },
  "repos": {
    "stock-service": {
      "path": "stock-service",
      "role": "库存查询和扣减",
      "branches": { "base": "release/*" },
      "provides": [{ "id": "stock-api", "kind": "http", "file": "docs/openapi.yaml" }],
      "consumes": ["com.mall:mall-common", { "id": "order-events", "sure": false, "why": "按名字推断" }],
      "taskChecks": ["mvn -q -o compile"],
      "checks": ["mvn -q test"],
      "run": {
        "service": "stock-service",
        "module": "stock-app",
        "config": ["stock-app/src/main/resources/application-dev.yml"],
        "env": ["DB_PASSWORD"],
        "properties": { "spring.profiles.active": "dev" }
      }
    }
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `repos.<名字>.path` | 必填。相对地图所在的目录（`.laoshi` 的上级；在资料库里时，写成 `../order-service`），也可以是绝对路径。各仓库的目录名不能相同 |
| `role`、`notes` | 负责什么；给执行者看的约定 |
| `branches.base` | 从哪条分支开始。写固定的名字；含 `*` 时（如 `release/*`）每次列出对得上的分支，由人选；不写则列出常见的几条，由人选。程序从不自己猜 |
| `branches.protected` | 不能用作工作分支的名字，可以含 `*` |
| `deliver` | `push`：推送工作分支，由人在代码平台上合并；`merge`：合并到本地的基线分支，不推送。不写时，有远程就是 `push` |
| `commit` | 提交说明的格式，必须含 `{title}`，用于有提交规范的仓库 |
| `provides` | 提供的内容：`id`、`kind`（`http`、`library`、`message`、`database`、`file`）、`file` |
| `consumes` | 用到的内容，写对方 `provides` 的 `id` 或仓库名。`sure: false` 表示是推断的，还没有人确认 |
| `taskChecks`、`checks` | 每个任务完成后、全部任务合在一起后运行的命令 |
| `run` | 怎么在本机启动它的服务，用于联合检查，见下 |

`run` 里只写名字和路径，不写密码。都可以省略：

| 字段 | 说明 |
| --- | --- |
| `service` | 注册中心里的服务名。不写时读 `spring.application.name`，再没有就用仓库名 |
| `module` | Spring Boot 模块的目录，默认是仓库根目录。程序用 Maven 构建后运行里面的 jar |
| `build`、`start` | 不是 Spring Boot 或不用 Maven 时写。`start` 里用 `{port}` 表示程序分配的端口，如 `go run ./cmd/stock --port {port}` |
| `config` | 要用到、但不提交的配置文件，写在仓库里的相对路径。必须已经被 git 忽略 |
| `env` | 需要的环境变量名，从 dsh 所在的环境取 |
| `properties` | 附加的 Spring 配置项，如启用的 profile。也用来说明代码里读不出来的消费组和主题 |
| `addresses` | 环境变量名到仓库名的对应。对方也在本机启动时，值是它的地址；否则不设 |
| `ready` | 判断已经就绪的路径，如 `/actuator/health`。不写时，端口能连上就算 |

- `branches` 和 `commit` 可以写在最外层作为默认值，仓库里写的优先。
- 不认识的字段会保留，不会报错。
- 保存前会检查明文的密码和密钥，发现就不保存。
- 扫描生成的草稿不会包含数据库地址、账号和密码。
