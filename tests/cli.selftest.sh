#!/usr/bin/env bash
# autoloop CLI 冒烟自测：不依赖网络，不碰调用者的仓库（全程在 mktemp 目录里）。
# 判定只看退出码：0 通过 / 1 不通过 / 2 判不了 / 3 不适用。
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
BIN="$HERE/../bin/autoloop.mjs"
pass=0
fail=0

expect() {
  local desc="$1" want="$2"; shift 2
  local out rc
  out="$("$@" 2>&1)"; rc=$?
  if [ "$rc" -eq "$want" ]; then
    pass=$((pass + 1)); printf 'OK   [rc=%s] %s\n' "$rc" "$desc"
  else
    fail=$((fail + 1)); printf 'BAD  [want %s got %s] %s\n    %s\n' "$want" "$rc" "$desc" "$(printf '%s' "$out" | head -n 3 | tr '\n' ' ')"
  fi
}

expect_contains() {
  local desc="$1" needle="$2" text="$3"
  if printf '%s' "$text" | grep -qF "$needle"; then
    pass=$((pass + 1)); printf 'OK   %s\n' "$desc"
  else
    fail=$((fail + 1)); printf 'BAD  %s（输出里没有 %s）\n' "$desc" "$needle"
  fi
}

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

expect "init 铺骨架" 0 node "$BIN" init --dir "$TMP"
created="$(find "$TMP" -type f | wc -l | tr -d ' ')"
if [ "$created" -ge 30 ]; then pass=$((pass + 1)); printf 'OK   init 落地 %s 个文件\n' "$created";
else fail=$((fail + 1)); printf 'BAD  init 只落地 %s 个文件（期望 >=30）\n' "$created"; fi

out="$(node "$BIN" doctor --dir "$TMP" 2>&1)"; rc=$?
if [ "$rc" -eq 1 ]; then pass=$((pass + 1)); printf 'OK   [rc=1] 非 git 仓库 doctor 判红\n';
else fail=$((fail + 1)); printf 'BAD  非 git 仓库 doctor 应为 rc=1，实际 %s\n' "$rc"; fi
expect_contains "doctor 指出缺 git" "不是 git 仓库" "$out"

expect "空模板 G0 判红" 1 node "$BIN" gate G0 --dir "$TMP"
out="$(node "$BIN" status --dir "$TMP" 2>&1)"
expect_contains "G0 红记录进了 gate.json" "FAIL  G0" "$out"

out="$(node "$BIN" next --dir "$TMP" 2>&1)"
expect_contains "next 给出下一道门" "下一个要变绿的门：" "$out"
expect_contains "next 带命令" "命令：autoloop gate" "$out"

# 项目侧三门：参考实现必须自己判红，而不是「没实现所以 rc=2」蒙过去
expect "空模板 G2 设计未冻结判红" 1 node "$BIN" gate G2 --dir "$TMP"
expect "空模板 G5 无 E2E 证据判红" 1 node "$BIN" gate G5 --dir "$TMP"
expect "空模板 G8 无锁文件判红" 1 node "$BIN" gate G8 --dir "$TMP"
if [ -x "$TMP/08-delivery/run-all.sh" ]; then
  pass=$((pass + 1)); printf 'OK   init 给 run-all.sh 加了可执行位\n'
else
  fail=$((fail + 1)); printf 'BAD  08-delivery/run-all.sh 不可执行（G8 会判红）\n'
fi

expect "G9 在 local 下 exit 3" 3 node "$BIN" gate G9 --dir "$TMP"
out="$(node "$BIN" status --dir "$TMP" 2>&1)"
expect_contains "G9 记为 N/A" "N/A   G9" "$out"

expect "未知门禁 G99 判红" 1 node "$BIN" gate G99 --dir "$TMP"

expect "G6 未绿时 report 拒绝" 1 node "$BIN" report --dir "$TMP"
if [ -f "$TMP/07-acceptance/ACCEPTANCE.md" ]; then
  fail=$((fail + 1)); printf 'BAD  report 拒绝了却写出了 ACCEPTANCE.md\n'
else
  pass=$((pass + 1)); printf 'OK   拒绝时没有产出报告\n'
fi


# ---- 读码两模式（brief / agent）与 G1 事实规则 ----
mkdir -p "$TMP/src/orders"
printf 'export function list() { return []; }\n' > "$TMP/src/orders/export.js"
expect "init 已写读码任务书" 0 test -f "$TMP/.autoloop/read-list.json"
expect "init 已写代码地图草稿" 0 test -f "$TMP/01-spec/code-map.draft.md"
expect "scan --write 刷新任务书" 0 node "$BIN" scan --dir "$TMP" --write

STUB="$TMP/stub-agent.mjs"
cat > "$STUB" <<'JS'
import { readFileSync } from "node:fs";
const mode = process.env.STUB_MODE || "ok";
readFileSync(0, "utf8");
if (mode === "fail") { console.error("stub: cannot read"); process.exit(3); }
if (mode === "garbage") { console.log("nope {"); process.exit(0); }
const rl = JSON.parse(readFileSync(process.env.AUTOLOOP_READ_LIST, "utf8"));
console.log(JSON.stringify({ summary: "stub",
  modules: rl.modules.map((m) => ({ dir: m.dir, responsibility: "r", behaviors: ["b"], references: [], uncertainties: [] })),
  open_questions: [] }));
JS
printf '{"scan":{"codeReading":"agent","agent":{"command":["node","stub-agent.mjs"],"timeoutMs":60000}}}\n' > "$TMP/autoloop.config.json"
expect "agent 模式 runner 成功" 0 node "$BIN" scan --dir "$TMP"
expect "agent 初稿落盘" 0 test -f "$TMP/.autoloop/agent-read.json"
out="$(node "$BIN" scan --dir "$TMP" 2>&1)"
expect_contains "agent 结果标注未复核" "初稿未复核" "$out"
expect "runner 非 0 退出 -> rc=2" 2 env STUB_MODE=fail node "$BIN" scan --dir "$TMP"
expect "失败后删掉上一轮初稿" 1 test -f "$TMP/.autoloop/agent-read.json"
expect "runner 输出不是 JSON -> rc=2" 2 env STUB_MODE=garbage node "$BIN" scan --dir "$TMP"
expect "agent 没有 command -> rc=2" 2 node "$BIN" scan --dir "$TMP" --agent-command ""
expect "命令行 --brief 覆盖配置" 0 node "$BIN" scan --dir "$TMP" --brief --write

JT="$(mktemp -d)"
expect "judge fixture init" 0 node "$BIN" init --dir "$JT"
mkdir -p "$JT/src/orders"
printf 'export function list() { return []; }\n' > "$JT/src/orders/export.js"
node "$BIN" scan --dir "$JT" --write >/dev/null 2>&1
printf '§1 概述\n' > "$JT/01-spec/doc-outline.txt"
printf '| 章节 | 位置 | 处置 | REQ |\n| --- | --- | --- | --- |\n| §1 概述 | 00-docs/x.md §1 | REQ | REQ-001 |\n' > "$JT/01-spec/doc-map.md"
printf 'frozen: true\nreq_rev: 1\n### REQ-001 订单列表\n- 来源: 00-docs/x.md §1\n- 优先级: P0\n- 陈述: 列表返回订单数组\n- 依据: code:src/orders/export.js#L1-L1\n- 可判定验收:\n  - A1 空仓返回空数组\n- 证据: 06-evidence/REQ-001/\n' > "$JT/01-spec/requirement.md"
printf '{"version":1,"modules":[{"dir":"src/orders"}]}\n' > "$JT/.autoloop/agent-read.json"
jspec() { bash -c "cd '$JT' && node gates/judge.mjs spec" 2>&1; }
expect "初稿未复核 -> G1 红" 1 jspec
printf '# 读码结论\n\n## src/orders\n- 只有 list()\n' > "$JT/01-spec/code-read.md"
expect "复核后 G1 绿" 0 jspec
sed -i "s#code:src/orders/export.js#code:src/orders/missing.js#" "$JT/01-spec/requirement.md"
expect "依据指向不存在的文件 -> G1 红" 1 jspec
sed -i "s#code:src/orders/missing.js\#L1-L1#doc:x.md §1#" "$JT/01-spec/requirement.md"
printf 'shared_paths:\n  - path: package.json\n    owner: lead\nnodes:\n  - id: T-001\n    req: [REQ-001]\n    deps: []\n    acceptance: [A1]\n    write_paths:\n      - 04-src/orders.js\n      - 05-test/cases/T-001.md\n' > "$JT/03-plan/plan.yaml"
jplan() { bash -c "cd '$JT' && node gates/judge.mjs plan" 2>&1; }
expect "读码清单有记录 -> G3 绿" 0 jplan
printf '# 读码结论\n\n（漏了模块）\n' > "$JT/01-spec/code-read.md"
expect "读码清单没记录 -> G3 红" 1 jplan

printf '{"scan":{"codeReading":"native"}}\n' > "$JT/autoloop.config.json"
out="$(node "$BIN" scan --dir "$JT" 2>&1)"; rc=$?
if [ "$rc" -eq 0 ]; then pass=$((pass + 1)); printf 'OK   [rc=0] native 模式 scan 不需要外部 runner\n'; else fail=$((fail + 1)); printf 'BAD  native 模式 scan 应为 rc=0，实际 %s\n    %s\n' "$rc" "$out"; fi
expect_contains "native 模式指向原生工具" "autoloop_read_code" "$out"
printf '# 读码结论\n\n## src/orders\n- 只有 list()\n' > "$JT/01-spec/code-read.md"
printf '{"version":1,"at":"x","mode":"native","modules":[{"dir":"src/orders"}]}\n' > "$JT/.autoloop/code-read.json"
expect "native 提交覆盖模块 -> G1 绿" 0 jspec
printf '{"version":1,"at":"x","mode":"native","modules":[{"dir":"src/other"}]}\n' > "$JT/.autoloop/code-read.json"
expect "native 提交漏模块 -> G1 红" 1 jspec
rm -f "$JT/.autoloop/code-read.json"
rm -rf "$JT"

# ---------- provenance / junit 导入 / 变更请求 / 缺陷先红后绿 ----------
CT="$(mktemp -d)"
expect "provenance fixture init" 0 node "$BIN" init --dir "$CT"
mkdir -p "$CT/src/orders" "$CT/06-evidence/REQ-001"
printf 'export function list() { return []; }\n' > "$CT/src/orders/export.js"
printf '# 项目交底\n\n- target: local\n- provenance: code\n- 项目名: prov\n- 一句话: 代码接入\n- 交付形态: 内部\n- 验收准绳: 行为不变\n\n## 范围\n订单\n\n## 明确不做（非目标）\n无\n\n## 已知约束\n- 运行环境: Node 22\n- 时间/预算: 无\n- 依赖与网络: 无\n' > "$CT/01-spec/brief.md"
printf '# 裁决口径\n\n1. 代码现状优先。\n' > "$CT/01-spec/decisions.md"
printf '# 环境白名单\n\n- 运行时: Node 22\n- 依赖: 无\n' > "$CT/01-spec/env-allowlist.md"
printf 'src/orders\n' > "$CT/01-spec/code-outline.txt"
printf '# 读码结论\n\n## src/orders\n- 读过: src/orders/export.js\n- 结论: list() 返回空数组\n' > "$CT/01-spec/code-read.md"
printf '| 章节 | 位置 | 处置 | REQ |\n| --- | --- | --- | --- |\n| src/orders | src/orders/export.js | REQ | REQ-001 |\n' > "$CT/01-spec/doc-map.md"
printf 'frozen: true\nreq_rev: 1\n### REQ-001 订单列表\n- 来源: 代码 src/orders\n- 优先级: P0\n- 陈述: list() 返回空数组\n- 依据: code:src/orders/export.js#L1-L1\n- 可判定验收:\n  - A1 返回 []\n- 证据: 06-evidence/REQ-001/\n' > "$CT/01-spec/requirement.md"
cg0() { bash -c "cd '$CT' && bash gates/gate.sh G0" 2>&1; }
cg1() { bash -c "cd '$CT' && node gates/judge.mjs spec" 2>&1; }
expect "provenance=code -> G0 绿" 0 cg0
expect "provenance=code 有依据 -> G1 绿" 0 cg1
sed -i '/依据: code:/d' "$CT/01-spec/requirement.md"
expect "provenance=code 无依据 -> G1 红" 1 cg1
printf -- '- 依据: code:src/orders/export.js#L1-L1\n' >> "$CT/01-spec/requirement.md"
sed -i 's/^- provenance: code/- provenance: doc/' "$CT/01-spec/brief.md"
expect "doc 模式只有模板 README -> G0 红" 1 cg0
sed -i 's/^- provenance: doc/- provenance: code/' "$CT/01-spec/brief.md"

printf '<?xml version="1.0"?>\n<testsuite name="orders" timestamp="2026-11-30T21:00:00+08:00">\n  <testcase classname="tests/export" name="list returns []" time="0.01"/>\n</testsuite>\n' > "$CT/05-test/junit.xml"
printf '{"req_id":"REQ-001","acceptance":"A1","builder":"b","verifier":"v","case_author":"cw","commit":"0000000","kind":"unit","invoke":"node --test","evidence":"06-evidence/REQ-001/T-001.log","tests":{"tests/export#list returns []":{"test_id":"T-001"}}}\n' > "$CT/05-test/junit-map.json"
printf 'ok\n' > "$CT/06-evidence/REQ-001/T-001.log"
jres() { bash -c "cd '$CT' && node gates/judge.mjs result --from junit 05-test/junit.xml --map 05-test/junit-map.json --out 05-test/results/junit.xml.json" 2>&1; }
expect "junit 导入通过报告 -> rc=0" 0 jres
printf '<?xml version="1.0"?>\n<testsuite name="orders"><testcase classname="tests/export" name="unknown"/></testsuite>\n' > "$CT/05-test/junit-extra.xml"
jre2() { bash -c "cd '$CT' && node gates/judge.mjs result --from junit 05-test/junit-extra.xml --map 05-test/junit-map.json" 2>&1; }
expect "junit 有未映射用例 -> rc=1" 1 jre2

jch() { bash -c "cd '$CT' && node gates/judge.mjs changes" 2>&1; }
expect "req_rev=1 无变更请求 -> 绿" 0 jch
sed -i 's/^req_rev: 1/req_rev: 2/' "$CT/01-spec/requirement.md"
expect "req_rev 涨到 2 却没 CR -> 红" 1 jch
mkdir -p "$CT/01-spec/changes"
printf '# CR-001\n\n- 标题: 加排序\n- 发起人: lead\n- 批准人: owner\n- 日期: 2026-11-30\n- 是否改需求: yes\n- 提升到 req_rev: 2\n- 影响 REQ: REQ-001\n- 理由: 用户要求倒序\n' > "$CT/01-spec/changes/CR-001.md"
expect "有 CR 但条目没标 rev -> 红" 1 jch
printf -- '- rev: 2\n' >> "$CT/01-spec/requirement.md"
expect "CR 改了需求但漏重开节点 -> 红" 1 jch
printf -- '- 重开节点: T-001, T-002\n' >> "$CT/01-spec/changes/CR-001.md"
expect "CR 齐且重开受影响节点 -> 绿" 0 jch

jd() { bash -c "cd '$CT' && node gates/judge.mjs defects" 2>&1; }
printf 'id,severity,req_id,repro,fixed_commit,regression_test,closed_by,closed_at\n' > "$CT/05-test/defects.csv"
expect "旧 8 列 defects.csv -> 红" 1 jd
printf 'id,severity,req_id,repro,fail_commit,fail_evidence,fixed_commit,regression_test,closed_by,closed_at\nD-001,blocker,REQ-001,x,,,abc1234,T-001,reviewer-1,2026-11-30\n' > "$CT/05-test/defects.csv"
expect "blocker 缺失败现场 -> 红" 1 jd
printf 'id,severity,req_id,repro,fail_commit,fail_evidence,fixed_commit,regression_test,closed_by,closed_at\nD-001,minor,REQ-001,x,,,abc1234,T-001,reviewer-1,2026-11-30\n' > "$CT/05-test/defects.csv"
expect "minor 不要求失败现场 -> 绿" 0 jd
rm -rf "$CT"

# ---------- run 真执行 / TAP 导入 / 报告基线 / 缺陷统计 ----------
RT="$(mktemp -d)"
expect "run fixture init" 0 node "$BIN" init --dir "$RT"
mkdir -p "$RT/src/app"
printf '%s\n' 'export const x = 1;' > "$RT/src/app/index.js"
printf '%s\n' 'frozen: true' 'req_rev: 1' '' '### REQ-001 加法' '- 来源: 代码 src/app' '- 优先级: P0' '- 陈述: add 返回和' '- 可判定验收:' '  - A1 1+1=2' '- 证据: 06-evidence/REQ-001/' > "$RT/01-spec/requirement.md"
printf '%s\n' 'nodes:' '  - id: T-001' '    req: [REQ-001]' '    acceptance: [A1]' '    deps: []' '    write_paths:' '      - src/app/' '      - 05-test/cases/T-001.md' > "$RT/03-plan/plan.yaml"
printf '%s\n' '# T-001' '' 'case_author: cw-1' '' '- 覆盖需求: REQ-001' '- 覆盖验收: A1' '- 类型: unit' '- 执行: node -e "process.exit(0)"' > "$RT/05-test/cases/T-001.md"
git -C "$RT" init -q -b main
git -C "$RT" config user.email run@example.com
git -C "$RT" config user.name run
git -C "$RT" add -A
git -C "$RT" commit -q -m fixture
rrun() { ( cd "$RT" && node "$BIN" run "$@" ); }
expect "run 真跑用例 -> rc=0" 0 rrun --node T-001 --builder b1 --verifier v1
if ls "$RT/05-test/results/"*.json >/dev/null 2>&1 && ls "$RT/06-evidence/REQ-001/"*.log >/dev/null 2>&1; then pass=$((pass + 1)); printf 'OK   run 产出结果与证据\n'; else fail=$((fail + 1)); printf 'BAD  run 没产出结果或证据\n'; fi
trace1() { ( cd "$RT" && node gates/judge.mjs trace --build && node gates/judge.mjs trace --check ); }
expect "run 的结果能进 trace（build+check）-> rc=0" 0 trace1
expect "run builder==verifier -> rc=2" 2 rrun --node T-001 --builder b1 --verifier b1
expect "run case_author==builder -> rc=2" 2 rrun --node T-001 --builder cw-1 --verifier v1
expect "run dry-run 不执行 -> rc=0" 0 rrun --node T-001 --builder b1 --verifier v1 --dry-run
printf '%s\n' '# T-001' '' 'case_author: cw-1' '' '- 覆盖需求: REQ-001' '- 覆盖验收: A1' '- 类型: unit' '- 执行: node -e "process.exit(3)"' > "$RT/05-test/cases/T-001.md"
expect "run 用例失败 -> rc=1" 1 rrun --node T-001 --builder b1 --verifier v1
printf '%s\n' 'ok 1 - adds' 'not ok 2 - fails' 'ok 3 - skipped # SKIP not today' > "$RT/report.tap"
printf '%s\n' '01-spec' > /dev/null
HEAD="$(git -C "$RT" rev-parse HEAD)"
printf '%s\n' "{\"builder\":\"b1\",\"verifier\":\"v1\",\"case_author\":\"cw-1\",\"commit\":\"$HEAD\",\"kind\":\"unit\",\"invoke\":\"tap\",\"evidence\":\"06-evidence/REQ-001/tap.log\",\"req_id\":\"REQ-001\",\"acceptance\":\"A1\",\"tests\":{\"adds\":{\"test_id\":\"T-101\"},\"fails\":{\"test_id\":\"T-102\"},\"skipped\":{\"test_id\":\"T-103\",\"waived\":true}}}" > "$RT/tap-map.json"
mkdir -p "$RT/06-evidence/REQ-001"; printf 'tap\n' > "$RT/06-evidence/REQ-001/tap.log"
jr() { ( cd "$RT" && node gates/judge.mjs "$@" ); }
rbin() { ( cd "$RT" && node "$BIN" "$@" ); }
expect "tap 导入 -> rc=0" 0 jr result --from tap report.tap --map tap-map.json
if ls "$RT/05-test/results/tap-report.json" >/dev/null 2>&1; then pass=$((pass + 1)); printf 'OK   tap 导入产出结果文件\n'; else fail=$((fail + 1)); printf 'BAD  tap 导入没写结果\n'; fi
printf '%s\n' 'ok 9 - mystery' > "$RT/report-extra.tap"
expect "tap 有未映射用例 -> rc=1" 1 jr result --from tap report-extra.tap --map tap-map.json
expect "baseline --from tap 锁基线 -> rc=0" 0 jr baseline --from tap report.tap --write
bcheck() { ( cd "$RT" && AUTOLOOP_BASELINE_REPORT=report.tap node gates/judge.mjs baseline --check ); }
expect "baseline 对同一报告 -> 绿" 0 bcheck
printf '%s\n' 'ok 1 - adds' 'ok 3 - skipped # SKIP' > "$RT/report-lite.tap"
bcheck2() { ( cd "$RT" && AUTOLOOP_BASELINE_REPORT=report-lite.tap node gates/judge.mjs baseline --check ); }
expect "baseline 少用例 -> 红" 1 bcheck2
printf '%s\n' 'id,severity,req_id,repro,fail_commit,fail_evidence,fixed_commit,regression_test,closed_by,closed_at' 'D-001,minor,REQ-001,x,,,,,qa-1,2026-11-30' > "$RT/05-test/defects.csv"
dstats() { ( cd "$RT" && node gates/judge.mjs defects --stats ); }
out="$(dstats 2>&1)"
expect "defects --stats -> rc=0" 0 dstats
expect_contains "defects --stats 输出统计" "缺陷统计：" "$out"
# A1/A2：未关缺陷可登记、趋势、恶化门禁、发布门禁
H1="$(git -C "$RT" rev-parse --short HEAD)"
git -C "$RT" commit -q --allow-empty -m second
H2="$(git -C "$RT" rev-parse --short HEAD)"
DHDR='id,severity,req_id,repro,fail_commit,fail_evidence,fixed_commit,regression_test,closed_by,closed_at'
printf '%s\n' "$DHDR" "D-010,blocker,REQ-001,x,$H1,06-evidence/REQ-001/tap.log,,,," > "$RT/05-test/defects.csv"
out="$( ( cd "$RT" && node gates/judge.mjs defects ) 2>&1 )"
expect "未关闭 blocker -> 红（G6 不放行）" 1 jr defects
expect_contains "未关闭 blocker 报错点明原因" "还有未关闭的 blocker 缺陷: D-010" "$out"
printf '%s\n' "$DHDR" "D-011,major,REQ-001,x,$H1,06-evidence/REQ-001/tap.log,,,," > "$RT/05-test/defects.csv"
expect "未关闭 major -> 允许登记（G6 绿）" 0 jr defects
out="$( ( cd "$RT" && node gates/judge.mjs defects --stats ) 2>&1 )"
expect_contains "stats 显示未关闭数量" "未关 1（B0/M1/m0）" "$out"
out="$( ( cd "$RT" && node gates/judge.mjs defects --trend ) 2>&1 )"
expect "defects --trend -> rc=0" 0 jr defects --trend
expect_contains "trend 输出趋势标题" "缺陷趋势（最近" "$out"
printf '%s\n' '{"at":"2026-11-01T00:00:00.000Z","commit":"old","total":1,"sev":{"blocker":0,"major":1,"minor":0},"open":{"blocker":0,"major":1,"minor":0},"open_total":1}' > "$RT/.autoloop/defect-history.jsonl"
printf '%s\n' "$DHDR" "D-011,major,REQ-001,x,$H1,06-evidence/REQ-001/tap.log,,,," "D-012,major,REQ-001,y,$H1,06-evidence/REQ-001/tap.log,,,," > "$RT/05-test/defects.csv"
out="$( ( cd "$RT" && node gates/judge.mjs defects ) 2>&1 )"
expect "未关 blocker+major 变多 -> 红（恶化）" 1 jr defects
expect_contains "恶化报错点明数字" "从 1 增到 2" "$out"
printf '%s\n' "$DHDR" "D-013,blocker,REQ-001,x,$H1,06-evidence/REQ-001/tap.log,,,qa-1,2026-11-30" > "$RT/05-test/defects.csv"
expect "没有修复提交却已关闭 -> 红" 1 jr defects
mkdir -p "$RT/08-delivery"
printf '1.0.0\n' > "$RT/08-delivery/VERSION"
printf '%s\n' '# CHANGELOG' '## 1.0.0' '- 首次发布' > "$RT/08-delivery/CHANGELOG.md"
printf '%s\n' '1. 备份数据' '2. 停服务并发布' '3. 验证健康检查' '' '回滚：git revert 上一个 tag 并重跑本单' > "$RT/08-delivery/runbook.md"
printf '%s\n' "$DHDR" "D-014,major,REQ-001,x,$H1,06-evidence/REQ-001/tap.log,,,," > "$RT/05-test/defects.csv"
out="$( ( cd "$RT" && node gates/judge.mjs release ) 2>&1 )"
expect "发布前有未关 major -> 红" 1 jr release
expect_contains "release 拦截话术" "发布前仍有未关闭的 blocker/major 缺陷: D-014(major)" "$out"
printf '%s\n' "$DHDR" "D-014,major,REQ-001,x,$H1,06-evidence/REQ-001/tap.log,$H2,T-101,qa-1,2026-11-30" > "$RT/05-test/defects.csv"
expect "修完并关闭 -> release 绿" 0 jr release
# A3：并发执行与 junit 导出
printf '%s\n' '# T-001' '' 'case_author: cw-1' '' '- 覆盖需求: REQ-001' '- 覆盖验收: A1' '- 类型: unit' '- 执行: node -e "process.exit(0)"' > "$RT/05-test/cases/T-001.md"
printf '%s\n' '# T-002' '' 'case_author: cw-2' '' '- 覆盖需求: REQ-001' '- 覆盖验收: A1' '- 类型: unit' '- 执行: node -e "process.exit(0)"' > "$RT/05-test/cases/T-002.md"
out="$( ( cd "$RT" && node "$BIN" run --jobs 2 --builder b1 --verifier v1 ) 2>&1 )"
expect "run --jobs 2 -> rc=0" 0 rrun --builder b1 --verifier v1 --jobs 2
expect_contains "run 输出并发数" "（并发 2）" "$out"
n2="$(ls "$RT/05-test/results/" 2>/dev/null | grep -c '^T-002-')"; if [ "$n2" -ge 1 ]; then pass=$((pass + 1)); printf 'OK   并发两条都写了结果\n'; else fail=$((fail + 1)); printf 'BAD  并发漏写结果\n'; fi
mkdir -p "$RT/.autoloop"
printf '%s\n' '{"records":[{"gate":"G6","node":null,"rc":0,"detail":"ok","at":"2026-11-30T00:00:00Z"}],"updated":"2026-11-30T00:00:00Z"}' > "$RT/.autoloop/gate.json"
expect "report --junit-out -> rc=0" 0 rbin report --junit-out ci/junit.xml
if grep -q '<testcase classname="REQ-001"' "$RT/ci/junit.xml" 2>/dev/null; then pass=$((pass + 1)); printf 'OK   junit 导出含 testcase\n'; else fail=$((fail + 1)); printf 'BAD  junit 导出不对\n'; fi
# A4：junit 映射草稿
printf '%s\n' '<?xml version="1.0"?><testsuite timestamp="2026-11-30T00:00:00Z"><testcase classname="tests/x" name="T-001"/><testcase classname="tests/x" name="mystery"/></testsuite>' > "$RT/05-test/junit-suggest.xml"
out="$( ( cd "$RT" && node gates/judge.mjs result --from junit 05-test/junit-suggest.xml --suggest-map 05-test/suggest.json ) 2>&1 )"
expect "suggest-map -> rc=0" 0 bash -c "cd '$RT' && node gates/judge.mjs result --from junit 05-test/junit-suggest.xml --suggest-map 05-test/suggest.json"
expect_contains "suggest-map 报 high 数量" "（high）: 1" "$out"
if grep -q '"confidence": "high"' "$RT/05-test/suggest.json" 2>/dev/null; then pass=$((pass + 1)); printf 'OK   suggest-map 落 high\n'; else fail=$((fail + 1)); printf 'BAD  suggest-map 没落 high\n'; fi
# B1/B3：覆盖率基线与文件指纹
printf '%s\n' 'SF:src/app/index.js' 'DA:1,1' 'DA:2,0' 'end_of_record' > "$RT/05-test/lcov.info"
expect "coverage baseline --write -> rc=0" 0 bash -c "cd '$RT' && node gates/judge.mjs baseline --coverage 05-test/lcov.info --write"
expect "coverage baseline check -> rc=0" 0 bash -c "cd '$RT' && node gates/judge.mjs baseline --check --coverage 05-test/lcov.info"
printf '%s\n' 'SF:src/app/index.js' 'DA:1,0' 'end_of_record' > "$RT/05-test/lcov-lost.info"
out="$( ( cd "$RT" && node gates/judge.mjs baseline --check --coverage 05-test/lcov-lost.info ) 2>&1 )"
expect "coverage 退化 -> rc=1" 1 bash -c "cd '$RT' && node gates/judge.mjs baseline --check --coverage 05-test/lcov-lost.info"
expect_contains "coverage 退化点明行号" "原先覆盖、现在没覆盖" "$out"
printf '%s\n' 'hello' > "$RT/05-test/hash-target.txt"
expect "hash baseline --write -> rc=0" 0 bash -c "cd '$RT' && node gates/judge.mjs baseline --hash 05-test/hash-target.txt --write"
expect "hash check -> rc=0" 0 bash -c "cd '$RT' && node gates/judge.mjs baseline --check --hash 05-test/hash-target.txt"
printf '%s\n' 'changed' >> "$RT/05-test/hash-target.txt"
out="$( ( cd "$RT" && node gates/judge.mjs baseline --check --hash 05-test/hash-target.txt ) 2>&1 )"
expect "hash 变化 -> rc=1" 1 bash -c "cd '$RT' && node gates/judge.mjs baseline --check --hash 05-test/hash-target.txt"
expect_contains "hash 变化点明文件" "文件指纹变了" "$out"
# B2：空壳用例拒跑
printf '%s\n' 'export const x = 1;' > "$RT/05-test/cases/empty.mjs"
printf '%s\n' '# T-003' '' 'case_author: cw-3' '' '- 覆盖需求: REQ-001' '- 覆盖验收: A1' '- 类型: unit' '- 执行: node 05-test/cases/empty.mjs' > "$RT/05-test/cases/T-003.md"
out="$( ( cd "$RT" && node "$BIN" run --builder b1 --verifier v1 --test T-003 ) 2>&1 )"
expect "无断言用例拒跑 -> rc=2" 2 rrun --builder b1 --verifier v1 --test T-003
expect_contains "无断言语术" "执行的文件里没有断言" "$out"
printf '%s\n' '- 断言: 无（冒烟脚本，只验证能启动）' >> "$RT/05-test/cases/T-003.md"
expect "写明无断言理由 -> rc=0" 0 rrun --builder b1 --verifier v1 --test T-003
out="$( ( cd "$RT" && node "$BIN" adopt --explain ) 2>&1 )"
expect "adopt --explain -> rc=0" 0 bash -c "cd '$RT' && node '$BIN' adopt --explain"
expect_contains "adopt --explain 打印依据" "依据（--explain" "$out"
rm -rf "$RT"


# ---------- adopt：场景分类与代码大纲种子 ----------
AD="$(mktemp -d)"
mkdir -p "$AD/src/app"
printf 'export const x = 1;\n' > "$AD/src/app/index.js"
out="$(node "$BIN" adopt --dir "$AD" --json 2>&1)"
expect_contains "adopt 只有代码 -> S4" '"scenario": "S4"' "$out"
expect_contains "adopt 只有代码 -> 建议 provenance=code" '"suggestedProvenance": "code"' "$out"
expect_contains "adopt --intent bugfix -> S6" '"scenario": "S6"' "$(node "$BIN" adopt --dir "$AD" --intent bugfix --json 2>&1)"
EM="$(mktemp -d)"
expect "adopt 空目录 -> rc=2（S0）" 2 node "$BIN" adopt --dir "$EM"
rmdir "$EM"
expect "adopt --write 落盘" 0 node "$BIN" adopt --dir "$AD" --write
if [ -f "$AD/.autoloop/adopt.json" ]; then pass=$((pass + 1)); printf 'OK   adopt.json 已生成\n'; else fail=$((fail + 1)); printf 'BAD  adopt.json 没生成\n'; fi
expect "init 在代码仓库生成 code-outline 种子" 0 node "$BIN" init --dir "$AD"
if grep -qx 'src/app' "$AD/01-spec/code-outline.seed.txt" 2>/dev/null; then pass=$((pass + 1)); printf 'OK   种子内容是一行一个模块\n'; else fail=$((fail + 1)); printf 'BAD  种子内容不对\n'; fi
cat > "$AD/01-spec/brief.md" <<'EOS'
# 项目交底

- target: local
- provenance: code
- 项目名: seed 演示
- 一句话: 种子测试
- 交付形态: 库
- 验收准绳: 无
EOS
printf '1. 具体字段按通用规则。\n' > "$AD/01-spec/decisions.md"
printf '%s\n' '- 依赖来源: 无' '- 网络出口: 无' '- 凭据来源: 无' '- 可写目录: 项目目录' '- 禁止动作: 无' > "$AD/01-spec/env-allowlist.md"
out="$(bash -c "cd '$AD' && bash gates/gate.sh G0" 2>&1)"
expect "种子未改名 -> G0 红" 1 bash -c "cd '$AD' && bash gates/gate.sh G0"
expect_contains "G0 提示核对改名" 'code-outline.seed.txt 还没核对改名' "$out"
mv "$AD/01-spec/code-outline.seed.txt" "$AD/01-spec/code-outline.txt"
expect "种子改名后 G0 绿" 0 bash -c "cd '$AD' && bash gates/gate.sh G0"
rm -rf "$AD"


printf '\n通过 %s / 失败 %s\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
