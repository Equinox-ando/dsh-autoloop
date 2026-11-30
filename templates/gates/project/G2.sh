#!/usr/bin/env bash
# G2 设计冻结（项目侧参考实现）
# 判定：架构写到模块/数据流/失败模式、ADR 写了被否方案、数据模型有实体、性能阈值有采集环境。
# 退出码：0 通过 / 1 不通过 / 2 无法判定（缺文件不是判不了，是没做）
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT" || { echo "进不去仓库根: $ROOT" >&2; exit 2; }

bad=""
note() { bad="$bad$1
"; }
# 取某一段（## 标题）下的表格数据行。用 node 而不是 awk：MSYS 的 mawk 遇中文会报
# Invalid multibyte data detected 并把匹配结果弄空（这是实测踩到的）。
table_rows() {
  "${NODE:-node}" -e '
const fs=require("fs");
const lines=fs.readFileSync(process.argv[1],"utf8").split(/\r?\n/);
const key=process.argv[2];
let on=false; const out=[];
for (const l of lines) {
  if (l.startsWith("## ")) { on=l.includes(key); continue; }
  if (on && l.startsWith("|") && !/^\|[- |:]*$/.test(l)) out.push(l);
}
console.log(out.join("\n"));
' "$1" "$2"
}
no_blank() {
  local f="$1"
  if grep -q "<待填" "$f" 2>/dev/null; then
    note "$f 仍有 <待填> 占位（未填完不算冻结）"
  fi
}

for f in 02-design/architecture.md 02-design/data-model.md 03-plan/perf.md; do
  [ -f "$f" ] || note "缺 $f（设计没做，不是判不了）"
done

if [ -f 02-design/architecture.md ]; then
  no_blank 02-design/architecture.md
  grep -q "模块划分" 02-design/architecture.md || note "architecture.md 缺「模块划分」段"
  grep -q "失败模式" 02-design/architecture.md || note "architecture.md 缺「失败模式」段（只写正常路径的架构是半张图）"
  grep -q "明确不做" 02-design/architecture.md || note "architecture.md 缺「明确不做」段（不写边界就会无限扩张）"
  [ -n "$(table_rows 02-design/architecture.md 模块划分)" ] || note "architecture.md 的模块表为空"
fi

if [ -f 02-design/data-model.md ]; then
  no_blank 02-design/data-model.md
  [ -n "$(table_rows 02-design/data-model.md 实体)" ] || note "data-model.md 的实体表为空"
fi

if [ -f 03-plan/perf.md ]; then
  no_blank 03-plan/perf.md
  grep -q 'cpu' 03-plan/perf.md || note "perf.md 的 env 缺 cpu（没有环境的阈值无法复现）"
  grep -q 'ram_gb' 03-plan/perf.md || note "perf.md 的 env 缺 ram_gb"
  grep -q 'os' 03-plan/perf.md || note "perf.md 的 env 缺 os"
  grep -q '采集方式' 03-plan/perf.md || note "perf.md 缺「采集方式」列"
fi

shopt -s nullglob
adrs=(02-design/adr/ADR-*.md)
if [ ${#adrs[@]} -eq 0 ]; then
  note "02-design/adr/ 没有 ADR-*.md（关键决策没有记录）"
fi
for a in "${adrs[@]}"; do
  grep -q "被否方案" "$a" || note "$a 缺「被否方案」段（写不出被否方案的 ADR 不是 ADR，是日记）"
  [ -n "$(table_rows "$a" 被否方案)" ] || note "$a 的「被否方案」表为空"
done

if [ -n "$bad" ]; then
  printf '%s' "$bad" >&2
  exit 1
fi
echo "设计冻结：模块/数据流/失败模式齐，ADR 有被否方案，perf 有 env"
exit 0
