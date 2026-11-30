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

printf '\n通过 %s / 失败 %s\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
