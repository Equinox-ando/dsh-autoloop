# ROADMAP / 待办

本文件只记**尚未实现**的能力。已实现的能力以 README 与 skill/SKILL.md 为准。
状态：`planned` 未开工 · `wip` 进行中 · `done` 已完成（完成后移出本文件，写进 README）。

---

## T1 堵住 doc-map 的「待澄清」后门

状态：planned ｜ 估：~80 行 + 6 条 selftest ｜ 优先级：高（最便宜的假绿）

**现象**：doc-map 处置列只允许 `REQ / 无关 / 待澄清`（gates/judge.mjs:196），但全库没有任何后续
检查要求「待澄清」转正 —— 这个字符串只出现在 judge.mjs:196、skill/SKILL.md:52、
templates/01-spec/doc-map.md。

**后果**：读不懂的章节全标「待澄清」，G1 仍报「覆盖率 100%」。那个 100% 是「每个章节都处置过了」，
不是「每个章节都写清楚了」。存量项目（S4/S5/S7）最容易整章标待澄清。

**目标**：待澄清必须显形且有人负责，而不是静默通过。

**判定口径（建议，实现时二选一或组合）**：

1. `judge spec --check` 之后打印「待澄清 N 条（附章节清单）」；N>0 时 G1 仍可绿（文档读不全不是错），
   但 **G3（计划冻结）必须红**：`待澄清 3 条未处置：§2.1 / §4.3 / §7 —— 计划不能建在没读懂的文档上`。
2. 放行方式：doc-map 该行写成 `待澄清:<批准人>:<YYYY-MM-DD>`，并在 01-spec/decisions.md 有对应条目；
   批准人缺失或日期已过 → 红。
3. 与 CR 联动：待澄清条目被后续版本澄清时，必须在 01-spec/changes/ 留 CR（否则等于悄悄补需求）。

**改动点**：
- gates/judge.mjs：parseSpec 旁增加 doc-map 处置统计（复用 196 行附近的解析），新增 `pendingList()`；
  cmdPlan 里拦截；`--json` 输出 `pending` 计数。
- gates/gate.sh：G3 段在 `run plan` 前/后加 pending 检查，ok 文案追加「/ 待澄清 0 条」。
- templates/01-spec/doc-map.md：注释补「待澄清必须带批准人与日期」。
- skill/SKILL.md §5、README 的 gates 表。

**selftest（tests/cli.selftest.sh）**：
- 模板原样（2 条待澄清无批准人）→ G3 红，文案含「待澄清 2 条未处置」。
- 改成 `待澄清:alice:2026-12-31` + decisions 条目 → G3 绿。
- 日期 2020-01-01（已过）→ 红，文案含「已过期」。
- 无 doc-map 待澄清行 → G3 绿（存量兼容）。

**风险**：存量项目升级后 G3 立刻变红。缓解：红的信息里给出一行修法（标批准人 or 写 ADR），
不做自动放行 —— 这正是要暴露的东西。

---

## T2 code-outline 被删掉的模块要留痕

状态：planned ｜ 估：~100 行 + 5 条 selftest ｜ 优先级：高（分母可自选）

**现象**：G0 只要求 `01-spec/code-outline.txt` 非空（gates/gate.sh:70-74），G1 只校验「声明的大纲
被 code-read 读全」。seed 由 `scan --write` 生成，但你可以删掉不想测的模块再改名 —— 覆盖率分母因此
可以自己挑小。

**目标**：scan 看到过、最终没进 outline 的模块，必须逐条声明「为什么不算」，否则 G0 红。

**判定口径**：
- `scan --write` / `init` 在写 `code-outline.seed.txt` 的同时写 `.autoloop/code-outline.seed.json`
  （`{ at, commit, modules: [...] }`，模块为 scan 的目录列表）。
- G0：若 seed.json 存在且 `seed.modules - outline` 非空 → 红，列出缺失模块；
  放行方式：`01-spec/code-outline.excluded.md` 里逐条 `- <module>: <理由>（批准人: <id>）`。
- 反向不红：outline 里比 seed 多的模块（人工补充）允许。

**改动点**：lib/scan.mjs（writeCodeOutlineSeed 旁边写 json）、bin/autoloop.mjs（init/scan 提示）、
gates/gate.sh G0、gates/judge.mjs（解析 excluded.md 并校验格式/批准人）、
templates/01-spec/code-outline.excluded.md（新模板，勿被 G0 的模板扫描误判）、SKILL §11、README。

**selftest**：
- seed 3 模块 → outline 写 2 → G0 红，文案含缺失模块名。
- 补 excluded.md（模块 + 理由 + 批准人）→ G0 绿。
- excluded 缺批准人 → 红。
- outline 多一个模块 → 不红。
- 无 seed.json（老项目）→ 退化为现状，不红。

**风险**：seed.json 与当前代码不同步（scan 之后又加模块）会误报 —— 只对 seed 时刻的模块集合做差集，
并允许 `scan --write` 刷新 seed（刷新后旧 excluded 条目保留）。

---

## T3 真·行为判定：变异测试逃生门

状态：planned ｜ 估：大（300+ 行 + 并发 + 超时）｜ 优先级：低（代价高，先不做进门禁）

**为什么现在不做**：断言静态检查（B2）只证明「有 assert」，覆盖率基线（B1）只证明「执行过」。
两者都判不了「断言有没有用」。变异测试是目前唯一便宜可自动化的近似：把代码改坏一点点，
看测试会不会红。但它要跑 N 次测试（10–100× 时间），且等价变异体会误报。

**目标形态（逃生门，不进 G0–G11 默认流程）**：

    node gates/judge.mjs mutation --cmd "<跑测试的命令>" --target src/core.js --max-mutants 40

- 文本级变异（先只支持 JS/TS）：`===`↔`!==`、`<`↔`<=`、`>`↔`>=`、`&&`↔`||`、删 `!`、常量 ±1。
- 每个变异体：备份文件 → 改写 → 跑 `--cmd`（超时 N 秒）→ 恢复 → 记录 killed/survived。
- 输出 `06-evidence/mutation/<ts>.json` + 控制台 `killing rate 82%（33/40）；存活 7 个：src/core.js:41 …`。
- 只作为 **G9 的可选附加证据**：设了 `AUTOLOOP_MUTATION_REPORT` 才校验（P0 文件 killing rate ≥ 阈值，
  阈值默认 60% 可配）；不设则完全不影响现有门禁。

**改动点**：gates/judge.mjs 新增 cmdMutation（数百行，含 spawn 并发与文件备份恢复）、
gates/gate.sh G9 可选段、templates/05-test/results/README.md、SKILL 新增 §15、README。

**selftest**（用小 fixture，2 个变异体足够）：
- 测试能杀掉全部变异体 → rc0。
- 测试是空壳 → killing rate 0 → 设了环境变量时 G9 红。
- 未设环境变量 → G9 行为不变。
- 超时/命令失败 → 变异体记 survived 而不是 crash。

**风险**：等价变异体（改动不改变语义）会压低 killing rate → 阈值必须可配且报告列出存活位置供人复核；
文件改动期间进程崩溃可能留下脏文件 → 用临时副本跑测试（cwd 指向 shadow 目录）而不是原地改。

---

## 不做的事（避免反复讨论）

- 行为等价的自动判定：不可判定，只能靠人 + 变异测试近似。
- 断言内容的语义判定：模型判断言 = 让被审对象审自己。
- CI 平台 API 集成：给 junit/lcov 文件即可，不绑定厂商。
