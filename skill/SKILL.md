---
name: dsh-autoloop
description: 把需求文档一路做到可验收交付：需求条目化 → 方案 → 任务 DAG → 实现 → 四层测试 → 浏览器模拟用户 → 需求核查 → 代码审查 → 回归 → 发布/运维/退役。每阶段以门禁退出码结束，禁止模型口述通过。
---

# 自主闭环开发

## 0. 你负责什么，不负责什么

你负责让门禁变绿，并且让每一份结论都能被别人的进程复现。
你不负责宣布"已经符合需求"：那句话只能由 G0–G11 的输出加证据目录支撑。

前置：仓库根有 autoloop init 生成的骨架（01-spec/ 03-plan/ 05-test/ gates/ AGENTS.md STATUS.md）。没有就先跑 npx autoloop init。

## 1. 六个角色（上下文必须隔离）

| 角色 | 只做什么 | 只看什么 |
| --- | --- | --- |
| lead | 冻结需求与方案、提交共享文件、集成 | 全部 |
| case-author | 写验收用例（行为断言） | 01-spec/ + 02-design/ |
| builder | 实现一个节点 | 自己的 write_paths + 该节点的 REQ/验收项 |
| verifier | 跑用例、出证据 | 01-spec/ + 运行中的系统；不看 04-src/ |
| reviewer | 代码审查 | 04-src/ 的 diff；不改代码 |
| ops | 发布、演练、移交 | 08-delivery/ 08-ops/ |

派子代理时把不该看的路径从任务里删掉——上下文隔离是唯一可靠的"不许自证"手段。

## 2. 十二道门禁（0 通过 / 1 不通过 / 2 无法判定 / 3 不适用）

| 门 | 名称 | 通过条件 | 谁判 |
| --- | --- | --- | --- |
| G0 | 交底齐 | brief/decisions/env-allowlist 无占位、00-docs 非空、doc-outline 非空、target 合法 | gates/gate.sh |
| G1 | 需求冻结 | 每条 REQ 四要素齐、P0 无未决、doc-outline 每章在 doc-map 有处置、frozen: true | gates/gate.sh |
| G2 | 设计冻结 | 模块/数据流/失败模式齐、ADR 写了被否方案、perf 有 env | gates/project/G2.sh（参考实现随包） |
| G3 | 任务可执行 | plan 无环、write_paths 不冲突、acceptance 都来自需求、REQ 全覆盖 | gates/gate.sh |
| G4 | 节点完成 | 该节点的用例结果全 pass、证据存在、reviewer≠builder、case_author≠builder | gates/gate.sh G4 --node <id> |
| G5 | 系统 E2E | 真实启动 + 浏览器模拟用户主流程走通，证据含 run_id/commit | gates/project/G5.sh（参考实现随包） |
| G6 | 需求核查 | traceability 全绿、证据文件在、无手改、验收全覆盖、缺陷闭环、commit 真实存在 | gates/gate.sh |
| G7 | 回归 | 基线用例全在、无退化、flaky ≤ 5% | gates/gate.sh（+ 可选 project/G7.sh） |
| G8 | 交付可复现 | 一条命令可跑、版本一致、依赖锁定、复现日志带 sha256 | gates/project/G8.sh（参考实现随包） |
| G9 | 发布就绪 | VERSION 是 semver 且与 CHANGELOG 一致、runbook ≥3 步含回滚、迁移 up/down 成对 | gates/gate.sh（条件门） |
| G10 | 运维就绪 | health/metrics/log_fields≥4/alert/slo 齐、恢复演练 pass 且有证据 | gates/gate.sh（条件门） |
| G11 | 退役合规 | 归档位置/删除脚本/dry-run 证据/外部依赖四项齐 | gates/gate.sh（仅 production） |

条件门由 01-spec/brief.md 的 target 决定：local 时 G9–G11 输出 exit 3（不适用），必须把"为什么不适用"写进 ACCEPTANCE 第 5 节；service 时 G9/G10 必跑；production 时三门前跑。

## 3. 阶段流程

### S0 摄取（G0）
1. 读 00-docs/ 全部文档（pdf/docx/xlsx 用对应读取工具，不要靠猜）。
2. 生成 01-spec/doc-outline.txt：一行一个真实章节标题，这是覆盖率的分母，不许手工增删。
3. 生成 01-spec/doc-map.md：每个章节一行，处置只能是 REQ / 无关 / 待澄清。
4. 填 01-spec/brief.md（含 target）、decisions.md（三条裁决口径）、env-allowlist.md。
5. 跑 G0。红了就按 detail 修，不要绕过。

### S1 需求条目化（G1）
1. 每条需求一个 ### REQ-xxx：来源、优先级、陈述、可判定验收（A1/A2…）、证据目录。
2. 陈述必须能判真假；"友好""快速"一律转数值或转成 P0 问题问人（只问一次，一次问全）。
3. 无法从文档判定的写进 open-questions.md，P0 未决不许冻结。
4. 冻结：frozen: true。此后变更走四步：req_rev+1 → 作废旧证据 → 重开受影响节点 → G6 校验 req_rev 一致。
5. 读代码：scan 已写 `.autoloop/read-list.json`（任务书，含每模块文件与行数）与 `01-spec/code-map.draft.md`。逐模块读完后写 `01-spec/code-read.md`：模块 → 读过的文件 → 结论 → 不确定项；没读就写没读，不许编。
6. 每条 REQ 补 `- 依据: code:<path>#Lx-Ly`（或 `doc:<章节>`）。G1 只查事实：code 路径必须存在；有 agent 初稿时 code-read.md 必须覆盖初稿的每个模块。读得对不对由 verifier 判，G1 不判。

### S2 方案与任务（G2/G3）
1. 02-design/architecture.md 只到模块、数据流、依赖方向、失败模式；ADR 必须写被否方案。
2. 05-test/cases/ 的验收用例由 case-author 按需求写行为断言（此时可以只写前置/步骤/期望）。
3. 03-plan/perf.md 写性能阈值：指标/目标/容差/采集方式/证据。阈值只能来自需求或用户答复。
4. 03-plan/plan.yaml：节点 = 一个可独立验收的改动单元；write_paths 互不相交；每个节点必须有验收用例文件。
5. 跑 G2（项目侧脚本，随包参考实现判结构与自洽）与 G3。

### S3 实现（每节点 G4）
1. 一次只做一个节点；不在自己 write_paths 里的文件不许写。
2. 先让该节点的验收用例从红变绿：用例先写（S2），这里只补绑定层（选择器/接口路径），断言语义不许改。
3. 跑 gates/gate.sh G4 --node <id>，绿了才提交。

### S4 系统级验证（G5）
1. 真启动服务，用浏览器工具模拟真实用户走主流程（点、填、提交、刷新、返回），每步截图进 06-evidence/<REQ>/。
2. 权限/边界/异常三类各至少一条：未登录能否访问、重复提交是否幂等、非法输入是否拒绝。
3. 失败即记缺陷（05-test/defects.csv），不许"下次再修"。

### S5 需求核查（G6）
1. node gates/judge.mjs trace --build 生成 traceability.csv（手写的不算）。
2. 跑 G6：全绿、证据在、commit 真实、验收全覆盖、缺陷闭环（blocker/major 必须有修复 commit 与 pass 的回归用例）。

### S6 代码审查（G7 前置）
1. reviewer 只看 diff，按六项清单逐条勾：边界条件、错误处理、并发、资源释放、日志与错误信息、测试是否测了行为。
2. 至少指出 3 处 文件:行号；分 BLOCKER/WARNING/INFO。
3. 同一节点 BLOCKER 返工最多 2 轮，第二轮还在就升级人工。

### S7 回归（G7）
1. 跑 G7：基线用例全在、无退化、flaky ≤ 5%。
2. flaky 用例必须查根因；不许靠重跑变绿，不许调断言通过。

### S8 交付（G8 + ACCEPTANCE）
1. 干净环境（无缓存、无残留依赖）跑通一条命令完成构建；产物校验和记入证据。
2. 写 ACCEPTANCE.md：REQ→用例→证据逐条对照、性能实测表、exit 3 的不适用说明、已知限制。

### S9 发布（G9，条件门）
VERSION + CHANGELOG 一致、runbook 可照单执行且含回滚、迁移 up/down 成对。

### S10 运维与移交（G10，条件门）
monitoring.md 五件事齐、日志字段 ≥4、备份恢复到临时库真跑一次并把输出存证据、09-transfer/ 手册可照着做。

### S11 退役（G11，仅 production）
归档位置、删除脚本、dry-run 输出证据、外部依赖下线清单。

## 4. 主循环（无人值守时照这个走）

0. 读 .autoloop/gate.json 与 STATUS.md，取"最后绿门禁"与"当前红灯"。
1. 取当前阶段的第一个红门；没有红门则推进到下一阶段。
2. 拆成不超过 3 个动作，逐步执行；每步先跑对应门禁。
3. 门禁红 → 读 detail 原文，改一个原因，重跑；同一门连续 2 轮不绿则停。
4. 绿 → 把结果写进 .autoloop/gate.json（含 gate、pass、detail、commit、时间），由 lead 统一提交。
5. 每轮结束覆盖写 STATUS.md（阶段/目标/最后绿门/当前红灯/下一步/待问人）。
6. 检查时间与预算；超限即停并写 BLOCKERS.md。

## 5. 恢复协议（新会话接手时）

1. 先跑 bash gates/gate.sh G0，再依次跑到第一个红门——只信退出码，不信 STATUS.md 的自述。
2. git log 看最近提交与 05-test/results/ 的时间戳是否一致；不一致说明结果过期，重跑。
3. 若证据引用的 commit 已不存在（force push/改写历史），G6 会红：重跑出证据，不要改 csv。

## 6. 停工线（必须停下来问人的三种情况）

1. 需要凭据、需要人在浏览器里登录或过验证码。
2. 需求 P0 未决或两份文档冲突且裁决口径覆盖不到。
3. 同一门禁连续 2 轮不绿，或单节点重试 > 3 次，或预算超限。

问的时候一次问全：要什么、为什么需要、不给会怎样、给了之后我做什么。

## 7. 反自欺七条

1. 退出码 2 不是 0；exit 3 不是 0。
2. 改断言 = 改需求，必须走变更四步。
3. 删用例、标 waived 不是通关手段（waived 需要理由与批准人）。
4. "我没观察到问题"不是结论；没跑就是没跑。
5. 手写 traceability.csv 是伪证（G6 比对手改）。
6. 不许把性能结果跑一次再往回填阈值。
7. 不许用下游检查放行上游缺陷（例如靠回归兜住需求缺失）。

## 8. 目录速查

| 路径 | 是什么 |
| --- | --- |
| 00-docs/ | 源文档，覆盖率分母 |
| 01-spec/ | 交底、需求、未决、术语、大纲、映射 |
| 02-design/ | 架构、数据模型、ADR |
| 03-plan/ | plan.yaml、perf.md |
| 04-src/ | 实现 |
| 05-test/ | cases/ results/ perf/ defects.csv traceability.csv |
| 06-evidence/ | 证据，按 REQ 编号分目录 |
| 08-delivery/ | VERSION CHANGELOG runbook |
| 08-ops/ | monitoring.md backup-restore.md |
| 09-transfer/ | 运维手册、用户手册 |
| 10-retire/ | 退役条款 |
| gates/ | gate.sh（入口，同时把每次判定写进 .autoloop/gate.json） judge.mjs（判定） project/（G2/G5/G8 参考实现，G7 可选） |

## 9. 常用命令

    bash gates/gate.sh G0
    bash gates/gate.sh G1
    bash gates/gate.sh G3
    bash gates/gate.sh G4 --node T-001
    node gates/judge.mjs trace --build
    bash gates/gate.sh G6
    node gates/judge.mjs baseline --write   # 第一次锁定基线，之后 --check
    bash gates/gate.sh G7
    bash 08-delivery/run-all.sh            # 一次跑完 G0–G11（G4 逐节点）
    npx autoloop scan <repo>               # 接入前体检（只读）：git/冲突/技术栈/测试/文档标题
    npx autoloop scan <repo> --json --write # 机器可读 + 存 .autoloop/scan.json
    npx autoloop scan <repo> --draft       # 按模块生成 requirement.draft.md + plan.draft.yaml
    npx autoloop scan <repo> --agent       # 让外部 runner 先读一遍（要配 scan.agent.command）
    npx autoloop scan <repo> --brief       # 只出任务书，S1 由代理读（默认）
    npx autoloop next                      # 下一个该变绿的门
    npx autoloop doctor                    # 环境/仓库体检
    npx autoloop report                    # 只有 G6 绿才出 ACCEPTANCE.md

`scan --draft`（或 `init`）会按模块生成 `01-spec/requirement.draft.md` 与 `03-plan/plan.draft.yaml`：
草稿里的 `<待填>` 是故意的——规则只能看到模块存在，看不到行为对不对。并入正式 spec 前必须读代码，
把陈述与 A1 改成可判真假的行为断言；直接抄草稿过不了 G1。

### 目录不按惯例时：autoloop.config.json

默认识别源码根 `src/ lib/ app/ internal/ cmd/ pkg/ packages/ apps/ modules/` 与文档目录 `docs/ doc/ documentation/ 00-docs/`。
不符合惯例**不要让它猜**——项目根放 `autoloop.config.json`（或用 `--config` 指别处）：

    { "sourceRoots": ["server", "client"], "modules": { "globs": ["services/*"] },
      "testGlobs": ["**/*.test.ts"], "docsDirs": ["spec"], "aliases": { "@srv": "server" },
      "exclude": ["generated"], "maxDepth": 8 }

命令行覆盖：`--src <dir>` / `--modules-glob <g>` / `--docs-dir <dir>`（这几个可重复）`--depth <n>` / `--config <file>`；
命令行优先于文件，未知键会提示并忽略。无配置时才自动识别 Maven/Gradle（`<module>` 或单模块 `src/main/java`）、
Go（cmd/internal/pkg 的子目录）、monorepo（packages/* apps/*）、Python（src/<pkg>）。
深度默认 8（上限 24，另有 4000 文件上限）；**被截断时报告会写「已到深度上限」**——没扫到 ≠ 没有。
记录由 gate.sh 自己写进 .autoloop/gate.json（含 run-all.sh 直调的场合），最多留 200 条。
不要手工改这个文件，也不要转述它：门禁结论只能来自退出码。

### 读代码：brief、agent 与 native 三模式

默认 `scan.codeReading = "brief"`：scan 只出任务书（`.autoloop/read-list.json` + `01-spec/code-map.draft.md`），S1 由代理逐文件读。想让 scan 先跑一遍，就配外部 runner：

    { "scan": { "codeReading": "agent",
                "agent": { "command": ["node", "tools/read-agent.mjs"], "timeoutMs": 600000 } } }

runner 协议：stdin 收任务书 JSON，stdout 只回一个 JSON 对象，不要 markdown 围栏：
`{summary, modules:[{dir,responsibility,behaviors,references,uncertainties}], open_questions}`；
环境变量 `AUTOLOOP_READ_LIST` 指向任务书文件。命令行覆盖：`--brief` / `--agent` / `--native` / `--agent-command "<cmd>"`（空值=清空）/ `--agent-timeout <ms>`。

第三种 `scan.codeReading = "native"`：不派外部命令，读码由本插件的模型工具驱动——
`autoloop_scan`（出报告）、`autoloop_read_code`（写并返回任务书）、`autoloop_write_code_read`（校验覆盖后写 `01-spec/code-read.md` + `.autoloop/code-read.json`）、`autoloop_gate`（跑一道门，只回报退出码）。
在 DSH 会话里的读码顺序就是：scan -> read_code -> 真的把文件读完 -> write_code_read -> gate。
提交时少于 200 字、或漏掉某个模块，工具会拒绝且不落盘（ok:false）；工具从不自己判定通过与否——判定只来自 `gates/gate.sh` 的退出码。

产物是**初稿**（`.autoloop/agent-read.json`、`01-spec/code-read.draft.md`，`reviewed:false`），不是证据：S1 必须逐条核对后写 `01-spec/code-read.md`，G1 才放行。
runner 超时、非 0 退出、输出不是 JSON、modules 为空、一个模块都对不上 → **退出码 2**，写 `.autoloop/agent-read.last.log`，并删掉上一轮初稿（旧产物不许冒充这次的结果）；
绝不降级到 brief——「判不了」不能当成「读过了」。

G1/G3 只查事实：`依据` 里的 `code:<path>` 必须存在；agent 初稿存在时 `code-read.md` 必须提到初稿的每个模块；G3 要求 read-list 的每个模块在 `code-read.md` 有记录。

注意：SKILL.md 是应用启动时注册的，改了它要重启 DSH 才生效；CLI 与门禁改动立即生效。
## 10. 骨架放在子目录（推荐，已实测）

ROOT 由 `gates/gate.sh` 自己的位置推出（`dirname $0/..`），`08-delivery/run-all.sh` 同理，
所以骨架整体放进 `build/autoloop/` 也能正常判定，不需要任何配置。

    # 初始化（<repo> 是 git 仓根；init 不建 git 仓，也不覆盖已有文件）
    node <pkg>/bin/autoloop.mjs init <repo>/build/autoloop
    # 之后所有 autoloop 子命令都带 --dir（或先 cd 进子目录）
    node <pkg>/bin/autoloop.mjs status --dir <repo>/build/autoloop
    node <pkg>/bin/autoloop.mjs next   --dir <repo>/build/autoloop
    # 门禁可以从仓库根直接调，ROOT 自动是子目录
    bash build/autoloop/gates/gate.sh G0
    bash build/autoloop/08-delivery/run-all.sh

子目录模式的三条注意：

1. 一切相对路径都相对 ROOT（子目录），不是仓库根：01-spec/、03-plan/、05-test/、06-evidence/ 必须都长在子目录里，
   否则判「证据缺失」。
2. `03-plan/plan.yaml` 的 write_paths 只做归属与冲突判定、不检查文件是否存在；代码放子目录的 04-src/ 最省事，
   若坚持留在仓库根，就写 `../04-src/xxx`（能过，但别和真实路径混着写）。
3. 证据 commit 校验靠 `git -C <ROOT>` 向上找到父仓，所以子目录必须在 git 仓内；仓库仍是同一个，不要在里面再 git init。

## 11. 存量项目接入（真值来源 / junit / 变更请求 / 缺陷先红后绿）

这四件是给「已经有代码或已经上线」的项目补的入口，绿地项目用默认值即可。

### 11.1 真值来源 provenance（01-spec/brief.md）

    - provenance: doc      # doc（默认）| code | mixed

- doc：文档当覆盖率分母。00-docs/ 里必须有一份真文档（模板 README.md 不算），并生成 doc-outline.txt。
- code：代码当分母。生成 01-spec/code-outline.txt（一行一个模块，通常是 scan 的 code-outline.seed.txt 核对后改名），
  必须有 01-spec/code-read.md 覆盖每个模块，且每条 REQ 带「- 依据: code:<path>#Lx-Ly」。
- mixed：两边都要，doc-map.md 要把两套分母都映射到 REQ。
- 反模式：只有代码却写 provenance: doc 再手搓一份大纲 —— G1 会查「doc-map 含大纲中不存在的章节（疑似手写虚构）」。

### 11.2 junit 导入（别再手抄结果）

    node gates/judge.mjs result --from junit <报告.xml> --map <映射.json> [--out <结果.json>]

映射文件字段：req_id / acceptance / builder / verifier / case_author / commit / kind / invoke / evidence；
tests 里用 "<classname>#<name>" 或裸 name 对到 test_id（一次覆盖多条 REQ 时逐条写 req_id/acceptance）。

- junit 只提供 pass/fail 与时间；缺映射的用例直接红（不许整批放行）。
- skipped 不是 pass：要么补跑，要么映射里写 waived: true 并给 ADR。
- 导入后照旧 node gates/judge.mjs trace --build，再跑 G6。

### 11.3 变更请求（需求改动的唯一入口）

冻结后改需求：req_rev += 1 → 写 01-spec/changes/CR-<n>.md（模板见 changes/CR-000.example.md）→
受影响条目加「- rev: <新 req_rev>」→ 旧证据在 CR 的「作废证据」里点名 → 重跑用例（新结果的 req_rev 必须是新值）。

node gates/judge.mjs changes 会查：必填字段齐、批准人 != 发起人、提升到 req_rev 与当前一致、
2..N 每个版本都被某份 CR 覆盖、受影响 REQ 的 - rev: 与 CR 相同、作废证据文件真实存在、重开节点在 plan.yaml 里。
trace 会拦下 req_rev 过期的结果行（旧证据不许继续冒充有效）。G6 已内置这两步。

### 11.4 缺陷先红后绿（05-test/defects.csv 10 列）

    id,severity,req_id,repro,fail_commit,fail_evidence,fixed_commit,regression_test,closed_by,closed_at

blocker/major 必须有：失败现场 commit、失败证据文件（真实存在）、修复 commit、能跑的回归用例（结果必须 pass）。
git 仓库里还会校验 fail_commit 是 fixed_commit 的严格祖先 —— 拿修复后的提交冒充红会被拦。
minor 只要求复现步骤与关闭人。

## 12. 判断接入场景（adopt，只读建议）

拿到一个陌生仓库，先用 adopt 把「机器能看到的资产」和「人知道的意图」分开：

    autoloop adopt [<dir>] [--intent greenfield|extend|bugfix|test-only] [--json] [--write]

- 资产（机器判定）：00-docs 真文档数（模板 README 不算）、模块与源文件数、测试框架、
  已有 results/cases/defects/CR、骨架是否初始化、是否 git 仓。
- 意图（人声明）：`--intent` 或 01-spec/brief.md 的 `- intent:`；都没写时 adopt 按资产推断并提示。

| 场景 | 资产 + 意图 | 建议 provenance | 第一道会拦它的门 |
| --- | --- | --- | --- |
| S1 | 只有文档（绿地） | doc | G1：缺 doc-outline / REQ |
| S2 | 文档 + 用例文档，没代码 | doc | G1：results 缺真实证据 |
| S3 | 文档 + 代码 | mixed | G1：代码侧没读 |
| S4 | 只有代码 | code | G1：缺 code-outline / code-read |
| S5 | 存量系统加/改功能 | mixed（无文档时 code） | G6：缺变更请求 |
| S6 | 修缺陷 | mixed（无文档时 code） | G6：缺陷缺真实红 |
| S7 | 基本完成，只补测试 | code | G1：反向 REQ 缺（证据没有分母） |

退出码：0 分类成功 / 2 没有可分类的资产（S0）。**adopt 不产生任何判定**：
G0 只在 .autoloop/adopt.json 与 brief.md 的 provenance 不一致时打印一条非阻断提示，
门禁从不读分类结果。场景选错是人的决定，靠后面门红来暴露，不靠 adopt 兜底。

配套：init / scan --write 会在有模块时写 01-spec/code-outline.seed.txt（一行一个模块）。
核对（删掉不该出现的目录）后改名 code-outline.txt，G0 才认；种子文件本身不算分母。
## 13. 真跑用例 / 报告基线 / 变更影响面

### 13.1 用 run 产出结果（不要手写 05-test/results）

    autoloop run --node T-001 --builder <实现者> --verifier <验证者>
    autoloop run --builder <实现者> --verifier <验证者> --dry-run

用例文件要写 4 行：`case_author:`、`- 覆盖需求:`、`- 覆盖验收:`、`- 执行: <命令>`。
run 在仓库根用 bash -c 执行，先写 06-evidence/<REQ>/<T-id>-<run_id>.log（含退出码与 commit），
再写 05-test/results/<T-id>-<run_id>.json（15 列，commit=HEAD）。
拒跑（rc=2，不写任何结果）：缺执行行/命令还是 <待填>/缺 case_author/case_author==builder/
builder==verifier/不是 git 仓/覆盖需求与验收无法一对一配对。退出码：0 全绿 / 1 有失败 / 2 没跑成。

### 13.2 报告基线（S4/S7 的 G7 分母）

    node gates/judge.mjs baseline --from junit report.xml --write
    node gates/judge.mjs baseline --from tap report.tap --write
    AUTOLOOP_BASELINE_REPORT=report.xml node gates/judge.mjs baseline --check

锁的是「用例身份 + 当时通过状态」，不是行为等价：它只能证明同名用例仍通过。
基线来源是报告时，G7 若没给当前报告 → exit 2（判不了），不是 0。

### 13.3 TAP 导入与缺陷统计

    node gates/judge.mjs result --from tap report.tap --map <映射.json>

TAP 的 `# SKIP`/`# TODO` 都按 skip 处理（映射里写 waived: true 才放行），run_at 取文件 mtime。
`node gates/judge.mjs defects --stats` 在原有校验后打印按严重级/关联 REQ/回归用例的统计。

### 13.4 变更影响面交叉校验

CR 列了「影响 REQ」后，这些 REQ 在 03-plan/plan.yaml 里被哪些节点覆盖，那些节点就必须出现在
CR 的「重开节点」里；漏一个 G6 的 judge changes 直接红（需求变了，旧节点的证据不能继续算数）。

## 14. 代理指标：并发、导出、覆盖率、断言、映射草稿

本节所有机制都是**代理指标**，不是等价证明。价值在于拦住最便宜的作假；判不了时返回 2，不假装通过。

### 14.1 并发执行与 CI 导出

    autoloop run --builder <实现者> --verifier <验证者> --jobs 4
    autoloop report --junit-out ci/junit.xml

--jobs 只改变同时跑几个，每个用例仍各写自己的证据与结果行。--junit-out 把验收结论导成 junit 给 CI；
XML 是生成物，不能反过来当输入。

### 14.2 覆盖率基线与文件指纹

    node gates/judge.mjs baseline --coverage coverage/lcov.info --write
    AUTOLOOP_BASELINE_COVERAGE=coverage/lcov.info node gates/judge.mjs baseline --check
    node gates/judge.mjs baseline --hash src/core.js --write
    AUTOLOOP_BASELINE_HASH=src/core.js node gates/judge.mjs baseline --check

覆盖基线锁「原先被执行到的行」：现在必须仍被覆盖（删测试、代码路径失联 → 红），新增未覆盖行不红。
指纹基线只证明文件没被悄悄改。两种基线在 G7 缺当前输入时返回 2。

### 14.3 断言静态检查

run 执行前扫「- 执行:」指向的测试文件，一个断言都没有就拒跑（rc=2）；确实要跑空壳就写
`- 断言: 无（<理由>）`。结果行记 assertion_count；P0 结果为 0 且未 waived，G9 拒绝发布。
正则粗筛，不判断言内容对不对。

### 14.4 junit 映射草稿

    node gates/judge.mjs result --from junit report.xml --suggest-map map.json

按用例名与 05-test/cases/*.md 的 `# T-xxx` 匹配，标 confidence（high/medium/low）。草稿不是判定：
角色、commit、证据空着的必须人填；没映射到的用例仍会让导入失败。

### 14.5 缺陷未关状态与趋势

closed_by/closed_at 留空 = 未关闭。G6 拒绝带未关 blocker 过门，G9 拒绝带任何未关 blocker/major 发布。
每次 defects 记快照到 .autoloop/defect-history.jsonl，未关 blocker+major 比上次多即红。
`defects --stats` 看当前台账，`defects --trend` 看历史。

### 14.6 adopt --explain 与变更影响面

adopt --explain 打印每条结论的依据（资产数字、意图来源、规则）。变更请求的影响面是机器交叉校验：
CR 里受影响 REQ 的覆盖节点必须出现在「重开节点」，漏一个就红。



