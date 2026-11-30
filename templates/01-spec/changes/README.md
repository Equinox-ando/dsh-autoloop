# 变更请求目录（01-spec/changes/）

冻结（`frozen: true`）之后，任何需求改动都必须留一份 `CR-<序号>.md`，否则 G6 会红。

规则（`node gates/judge.mjs changes` 逐条机器核对）：

1. 文件名 `CR-001.md`、`CR-002.md`…；`*.example.md` 与 README 不计入。
2. 必填：标题 / 发起人 / 批准人 / 日期 / 理由 / 是否改需求（yes|no）/ 提升到 req_rev。
3. 批准人必须与发起人不同（自己批自己不算批准）。
4. `提升到 req_rev: N` 必须 >= 2、<= 当前 `requirement.md` 的 `req_rev`，且每个版本只能被一份 CR 提升一次。
5. 当前 `req_rev` 是 N 时，版本 2..N 必须全部被 CR 覆盖——rev 不会自己涨。
6. 受影响 REQ 必须存在，且该条目里要写 `- rev: N` 与之相同（改了要标版本）。
7. 列了 `作废证据` 的文件必须真实存在（这是「旧证据作废」的机器痕迹）；列了 `重开节点` 的必须在 plan.yaml 里。

改完之后照旧：`node gates/judge.mjs trace --build` 重生成 traceability（旧结果的 req_rev 会对不上而被 G6 拦下），再重跑用例。
