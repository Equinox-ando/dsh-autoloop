#!/usr/bin/env bash
# G5 系统端到端（项目侧参考实现）
# 判定：至少一条 kind=e2e 的结果为 pass，证据文件真实存在；06-evidence/E2E 下有截图或日志。
# 为什么不能只看单测：单测证明函数对，E2E 才证明用户点得动。
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT" || { echo "进不去仓库根: $ROOT" >&2; exit 2; }

NODE_BIN="${NODE:-node}"
command -v "$NODE_BIN" >/dev/null 2>&1 || { echo "缺 node，无法解析 results/" >&2; exit 2; }

out="$("$NODE_BIN" -e '
const fs=require("fs"),path=require("path");
const dir="05-test/results";
let files=[];
try { files=fs.readdirSync(dir).filter(f=>f.endsWith(".json")); } catch(e) { console.log("NO_RESULTS"); process.exit(0); }
const rows=[];
for (const f of files) {
  let v; try { v=JSON.parse(fs.readFileSync(path.join(dir,f),"utf8")); } catch(e) { continue; }
  for (const r of Array.isArray(v)?v:[v]) rows.push(r);
}
const e2e=rows.filter(r=>String(r.kind||"").toLowerCase()==="e2e" || String(r.test_id||"").startsWith("E2E-"));
if (!e2e.length) { console.log("NO_E2E"); process.exit(0); }
const bad=[];
for (const r of e2e) {
  const id=r.test_id||"?";
  if (r.result!=="pass" && r.result!=="waived") bad.push(id+" result="+r.result);
  if (r.result==="pass" && (!r.evidence || !fs.existsSync(r.evidence))) bad.push(id+" 证据文件不存在: "+(r.evidence||"(空)"));
  if (r.result==="pass" && (!r.run_id || !r.commit)) bad.push(id+" 缺 run_id/commit（E2E 证据必须能追到某次运行）");
}
console.log(bad.length? "BAD:"+bad.join(" | ") : "OK:"+e2e.length);
')"
rc=$?
[ $rc -eq 0 ] || { echo "解析 results 失败（rc=$rc）: $out" >&2; exit 2; }

case "$out" in
  NO_RESULTS) echo "05-test/results/ 没有任何结果：E2E 没跑过。用真实启动 + 浏览器模拟用户跑主流程。" >&2; exit 1 ;;
  NO_E2E) echo "没有任何 kind=e2e 的结果：单测/集成测不能替 E2E。给 E2E 用例加 kind 字段 e2e。" >&2; exit 1 ;;
  BAD:*) echo "E2E 未通过：${out#BAD:}" >&2; exit 1 ;;
esac

shopt -s nullglob
shots=(06-evidence/E2E/*.png 06-evidence/E2E/*.jpg 06-evidence/E2E/*.log)
if [ ${#shots[@]} -eq 0 ]; then
  echo "06-evidence/E2E/ 没有截图或日志：E2E 结论必须留证据，不能只有 results 里的 pass。" >&2
  exit 1
fi
echo "E2E 通过：${out#OK:} 条结果 pass，证据 ${#shots[@]} 个"
exit 0
