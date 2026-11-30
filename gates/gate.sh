#!/usr/bin/env bash
# dsh-autoloop 门禁入口
# 用法: bash gates/gate.sh <G0..G11> [--node T-014]
# 退出码: 0 通过 / 1 不通过 / 2 无法判定（未实现或缺依赖）/ 3 不适用（条件门 + target 声明）
# 调用方只认 0；3 必须带理由进 ACCEPTANCE，不得当 0 吞掉
set -uo pipefail
GATE=""
[ $# -ge 1 ] && GATE="$1" && shift
NODE_ID=""
while [ $# -gt 0 ]; do
  case "$1" in
    --node) NODE_ID="$2"; shift 2 ;;
    *) shift ;;
  esac
done
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
rec() { # 每一次判定都落盘：run-all.sh 直调 gate.sh 也不能丢记录
  node -e '
const fs=require("fs"),path=require("path");
const a=process.argv.slice(1);
const root=a[0],gate=a[1],node=a[2],rc=Number(a[3]),detail=a[4]||"";
const dir=path.join(root,".autoloop");
try{ fs.mkdirSync(dir,{recursive:true}); }catch(e){}
const f=path.join(dir,"gate.json");
let st={records:[]};
try{ st=JSON.parse(fs.readFileSync(f,"utf8")); }catch(e){}
if(!Array.isArray(st.records)) st.records=[];
st.records.push({gate,node:node||null,rc,detail,at:new Date().toISOString()});
if(st.records.length>200) st.records=st.records.slice(-200);
st.updated=new Date().toISOString();
try{ fs.writeFileSync(f,JSON.stringify(st,null,2)); }catch(e){}
' "$ROOT" "$GATE" "$NODE_ID" "$1" "$2" 2>/dev/null || true
}
fail() { printf '{"gate":"%s","pass":false,"detail":"%s"}\n' "$GATE" "$1"; rec 1 "$1" ""; exit 1; }
skip() { printf '{"gate":"%s","pass":false,"skipped":"%s","detail":"%s"}\n' "$GATE" "$1" "$2"; rec 2 "$2" ""; exit 2; }
ok()   { printf '{"gate":"%s","pass":true,"detail":"%s"}\n' "$GATE" "$1"; rec 0 "$1" ""; exit 0; }
need() { [ -f "$ROOT/$1" ] || fail "缺 $1"; }
judge() { node "$ROOT/gates/judge.mjs" "$@"; }
run() { out="$(judge "$@" 2>&1)"; rc=$?; if [ $rc -ne 0 ]; then fail "$(printf '%s' "$out" | head -n 3 | tr '\n' ' ')"; fi; }
proj() { # 项目侧脚本自己决定 rc，但记录必须由我们写，否则 run-all 的记录会缺门
  local s="$ROOT/gates/project/$1.sh"
  [ -f "$s" ] || skip project-not-implemented "$1 由项目侧实现：gates/project/$1.sh"
  local out rc first
  out="$(bash "$s" 2>&1)"; rc=$?
  [ -n "$out" ] && printf '%s\n' "$out" >&2
  first="$(printf '%s' "$out" | head -n 1)"
  rec "$rc" "$first" ""
  exit "$rc"
}
tgt() { sed -n 's/^- *target: *\([a-z]*\).*/\1/p' "$ROOT/01-spec/brief.md" 2>/dev/null | head -n 1; }
provof() { sed -n 's/^- *provenance: *\([A-Za-z]*\).*/\1/p' "$ROOT/01-spec/brief.md" 2>/dev/null | head -n 1; }
na() { printf '{"gate":"%s","pass":null,"na":true,"detail":"%s"}\n' "$GATE" "$1"; rec 3 "$1" ""; exit 3; }
shippable() { case "$1" in service|production) return 0 ;; *) return 1 ;; esac; }

case "$GATE" in
  G0)
    need 01-spec/brief.md; need 01-spec/decisions.md; need 01-spec/env-allowlist.md
    prov="$(provof)"; [ -n "$prov" ] || prov=doc
    case "$prov" in doc|code|mixed) ;; *) fail "brief.md 的 provenance 非法（doc|code|mixed）：'$prov'" ;; esac
    for f in 01-spec/brief.md 01-spec/decisions.md 01-spec/env-allowlist.md; do
      grep -q '<待填>' "$ROOT/$f" && fail "$f 仍有 <待填>"
    done
    if [ "$prov" != "code" ]; then
      real="$(find "$ROOT/00-docs" -maxdepth 1 -type f ! -name README.md 2>/dev/null | head -n 1)"
      [ -n "$real" ] || fail "00-docs 只有模板 README.md：没有源文档就没有覆盖率基数（放一份真文档，或把 provenance 改成 code 走代码侧分母）"
      need 01-spec/doc-outline.txt
      [ -s "$ROOT/01-spec/doc-outline.txt" ] || fail "doc-outline.txt 为空：先生成源文档大纲"
    fi
    if [ "$prov" != "doc" ]; then
      if [ ! -f "$ROOT/01-spec/code-outline.txt" ] && [ -f "$ROOT/01-spec/code-outline.seed.txt" ]; then
        fail "code-outline.seed.txt 还没核对改名：看一眼 01-spec/code-outline.seed.txt，删掉不该出现的模块，再 mv 成 01-spec/code-outline.txt"
      fi
      need 01-spec/code-outline.txt
      [ -s "$ROOT/01-spec/code-outline.txt" ] || fail "code-outline.txt 为空：provenance=$prov 时它是覆盖率分母（一行一个模块，不留注释行/空行）"
    fi
    case "$(tgt)" in
      local|service|production) ;;
      *) fail "brief.md 缺 target 或取值非法（local|service|production）：'$(tgt)'" ;;
    esac
    adv=""
    if [ -f "$ROOT/.autoloop/adopt.json" ]; then
      sug="$(sed -n 's/.*"suggestedProvenance": *"\([a-z]*\)".*/\1/p' "$ROOT/.autoloop/adopt.json" | head -n 1)"
      if [ -n "$sug" ] && [ "$sug" != "$prov" ]; then
        adv=" / adopt 建议 provenance=$sug（非阻断：与 brief 不同，确认是有意选择即可）"
      fi
    fi
    ok "交底三件齐 + provenance=$prov 的分母存在 + target 合法$adv" ;;
  G1)
    command -v node >/dev/null 2>&1 || skip no-node "G1 需要 node 做结构校验"
    run spec
    grep -q 'frozen: true' "$ROOT/01-spec/requirement.md" || fail "requirement.md 未冻结（缺 frozen: true）"
    ok "需求冻结：四要素齐 / P0 未决 0 / 覆盖率 100%（分母按 provenance 取，见上一条 judge 输出）" ;;
  G2) proj G2 ;;
  G3)
    command -v node >/dev/null 2>&1 || skip no-node "G3 需要 node 解析 plan.yaml"
    run plan
    ok "任务可执行：无环 / 写路径不冲突 / REQ 全覆盖" ;;
  G4)
    [ -n "$NODE_ID" ] || fail "G4 必须指定 --node <id>"
    command -v node >/dev/null 2>&1 || skip no-node "G4 需要 node"
    run node "$NODE_ID"
    ok "$NODE_ID 单节点判定通过" ;;
  G5) proj G5 ;;
  G6)
    command -v node >/dev/null 2>&1 || skip no-node "G6 需要 node"
    run changes
    run trace --check
    run defects
    if git -C "$ROOT" rev-parse --git-dir >/dev/null 2>&1; then
      head="$(git -C "$ROOT" rev-parse --short HEAD)"
      while IFS= read -r c; do
        [ -z "$c" ] && continue
        git -C "$ROOT" cat-file -e "$c^{commit}" 2>/dev/null || fail "证据引用了不存在的 commit: $c"
      done < <(awk -F, 'NR>1 && $12!="" {print $12}' "$ROOT/05-test/traceability.csv")
      [ -n "$head" ] || fail "无法读取 HEAD"
    fi
    ok "需求核查：全绿 / 证据齐 / 验收全覆盖 / 无手改 / 变更留痕" ;;
  G7)
    command -v node >/dev/null 2>&1 || skip no-node "G7 需要 node"
    if [ -f "$ROOT/.autoloop/baseline.json" ] && grep -qE '"source"[[:space:]]*:[[:space:]]*"report"' "$ROOT/.autoloop/baseline.json" && [ -z "${AUTOLOOP_BASELINE_REPORT:-}" ]; then
      skip baseline-report-missing "基线来自测试报告：设 AUTOLOOP_BASELINE_REPORT=<junit|tap 文件>（可加 AUTOLOOP_BASELINE_FORMAT）再跑 G7，否则没有当前报告可比"
    fi
    if [ -f "$ROOT/.autoloop/baseline.json" ] && grep -qE '"coverage"[[:space:]]*:' "$ROOT/.autoloop/baseline.json" && [ -z "${AUTOLOOP_BASELINE_COVERAGE:-}" ]; then
      skip baseline-coverage-missing "基线锁的是覆盖行：设 AUTOLOOP_BASELINE_COVERAGE=<lcov 文件> 再跑 G7，否则没有当前覆盖率可比"
    fi
    if [ -f "$ROOT/.autoloop/baseline.json" ] && grep -qE '"hash"[[:space:]]*:' "$ROOT/.autoloop/baseline.json" && [ -z "${AUTOLOOP_BASELINE_HASH:-}" ]; then
      skip baseline-hash-missing "基线锁了文件指纹：设 AUTOLOOP_BASELINE_HASH=<file> 再跑 G7，否则不知道那个文件现在什么样"
    fi
    run baseline --check
    if [ -f "$ROOT/gates/project/G7.sh" ]; then bash "$ROOT/gates/project/G7.sh" || fail "项目侧回归脚本失败"; fi
    ok "回归：基线用例全在且无退化" ;;
  G8) proj G8 ;;
  G9)
    command -v node >/dev/null 2>&1 || skip no-node "G9 需要 node"
    shippable "$(tgt)" || na "target=$(tgt) 非可发布形态（service|production），G9 发布就绪不适用"
    run release
    ok "发布就绪：版本号/变更记录/runbook/迁移回滚" ;;
  G10)
    command -v node >/dev/null 2>&1 || skip no-node "G10 需要 node"
    shippable "$(tgt)" || na "target=$(tgt) 非可运维形态（service|production），G10 运维就绪不适用"
    run ops
    ok "运维就绪：可观测四项 + 恢复演练通过" ;;
  G11)
    command -v node >/dev/null 2>&1 || skip no-node "G11 需要 node"
    [ "$(tgt)" = "production" ] || na "target=$(tgt) 不要求退役条款（仅 production 必跑），G11 退役合规不适用"
    run retire
    ok "退役合规：归档位置/删除脚本/dry-run/外部依赖" ;;
  *) fail "未知门禁: $GATE" ;;
esac
