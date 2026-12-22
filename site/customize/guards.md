# 安全护栏

步骤 agent 通常以免确认模式运行。下面三项检查默认开启，按命令文字和改动内容拦截常见的危险情况，但它们不是沙箱。基本的安全原则见[安全须知](/install/security)。

## 拦截危险命令

配置项 `dangerGuard`，默认开启。步骤运行时，流水线每 15 秒看一次 agent 运行过和正在运行的命令（读 Paseo 的记录，不用模型）。下面这些会被处理：推送（`git push`，强推、删除远程分支单独标出）、改远程地址；发布制品（`npm publish`、`mvn deploy`、`gradle publish`、`docker push` 等）；改动集群和基础设施（`kubectl apply/delete/exec…`、`helm install/upgrade…`、`terraform apply/destroy`、`ansible-playbook`）；连接其他机器上的数据库（`mysql -h <带点的主机名或地址>` 等，`localhost` 和 docker compose 里的服务名如 `db` 不算）；登录或复制到其他机器（`ssh`、`scp`、`rsync`，`git@` 不算）；删除仓库以外的目录（`rm -rf ~`、`/`、`..`、仓库外的绝对路径，临时目录除外）；下载脚本直接执行（`curl … | sh`）；关机、格式化等系统级操作；以及命令里出现 `production` 中任何一项（生产环境的主机名、地址、库名）。还在运行的命令立即打断，告诉 agent 不要再做、把需要人做的写进产物；已经运行完的也会告诉它。每次都通知需求的对话（和外部通知的 `alert` 事件，`details.kind` 为 `danger`），记在状态文件的 `dangers` 里，并写进完成报告。这是按命令文字的检查，能拦住常见的情况，不是沙箱。

```json
"dangerGuard": { "enabled": true, "production": ["prod.example.com", "10.8.0."], "allow": ["^ssh test-box"] }
```

`production`：生产环境的标记（出现在命令或访问的地址里就拦），建议团队配置里写上；`allow`：放行的命令（正则表达式），例如测试机的登录；`enabled: false` 关闭。

## 密钥扫描

配置项 `secretScan`，默认开启。每个改代码的步骤之后（和质量门一起），流水线检查本需求新增的内容：从这次尝试开始时的提交以来，每次提交加进来的行、还没提交的改动和新文件。常见格式的密钥（私钥、AWS、GitHub、GitLab、Slack、模型服务的 API 密钥、JWT、地址里带的口令）在任何文件里都算；`password = "…"`、`token: …` 这样的赋值只在代码和配置里算，测试和文档不算，值是占位符（`${…}`、`<your-token>`、`changeme`）或从环境变量读取的也不算。发现了就交回这一步的 agent：改成从配置或环境变量读取；已经写进本需求提交的，用 `git commit --fixup` 和非交互的 `git rebase --autosquash` 从这些还没推送的提交里去掉；确实不是密钥的，在那一行加注释 `laoshi:allow-secret`。最多要求 `qualityGate.fixAttempts` 次，仍有的通知需求的对话、写进代码评审和完成报告；配置了 `push` 的需求**不会推送**有疑似密钥的分支。

```json
"secretScan": { "enabled": true, "allow": ["test/fixtures/**"] }
```

`allow`：不扫描的文件（路径或通配符）；`enabled: false` 关闭。

## 打断大目录搜索

配置项 `scanGuard`，默认开启。步骤 agent 有时为了找一个类或一个包，去搜索整个磁盘、用户目录、Maven 本地仓库（`~/.m2`）、Gradle 缓存、全局 `node_modules` 或整个 `node_modules`，一次就是几十分钟，这一步迟迟做不完。步骤运行时，流水线大约每分钟看一次 agent 正在运行的命令：搜索这类大目录的命令运行超过 1 分钟、或者任何搜索命令运行超过 `minutes` 分钟，就打断它，并告诉 agent 改用什么办法（在仓库里用 `git grep`；按 `pom.xml` 里的坐标直接打开那一个依赖目录、用 `unzip -l` 看那一个 jar；`mvn dependency:tree`；找不到就写进"假设"继续）。构建和测试命令（`mvn`、`gradle`、`npm test` 等）不打断；只搜具体的子目录（如 `~/.m2/repository/com/acme/foo`）或排除了 `node_modules` 的搜索也不算。同一个命令只打断一次，每轮最多打断 5 次；每次都记在进度日志和 `recoveries`（`stop_scan`）中。各步骤的提示词里也写明了只在仓库里搜索。

```json
"scanGuard": { "enabled": true, "minutes": 5, "paths": ["D:/share"] }
```

`paths`：另外不允许整个搜索的目录（例如共享盘）；`enabled: false` 关闭。
