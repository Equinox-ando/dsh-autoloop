// autoloop run：把验收用例里声明的命令真跑一遍，产出证据与结果行。
// 边界：本模块不判"对不对"，只执行并如实记录退出码；判定仍由 gates/gate.sh 与 judge.mjs 产生。
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const PLACEHOLDER = /<待填/;
const RESULTS_DIR = "05-test/results";
const CASES_DIR = "05-test/cases";

function read(root, rel) { return fs.readFileSync(path.join(root, rel), "utf8"); }
function has(root, rel) { return fs.existsSync(path.join(root, rel)); }
function writeFile(root, rel, data) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, data, "utf8");
}

function listItems(v) {
  return String(v || "").split(/[,，、;；\s]+/).map((s) => s.trim()).filter(Boolean);
}

// 只解析 plan.yaml 里本方案模板的形状（与 judge.mjs 同口径，但不引入判定）
export function parsePlanNodes(root) {
  const rel = "03-plan/plan.yaml";
  if (!has(root, rel)) return [];
  const nodes = [];
  let cur = null, mode = null;
  for (const line of read(root, rel).split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    if (/^nodes:\s*$/.test(line)) { mode = "nodes"; cur = null; continue; }
    if (/^shared_paths:\s*$/.test(line)) { mode = "shared"; cur = null; continue; }
    if (mode === "shared") continue;
    const idm = line.match(/^\s*-\s*id:\s*(\S+)/);
    if (idm) { cur = { id: idm[1], req: [], acceptance: [], writePaths: [] }; nodes.push(cur); mode = null; continue; }
    if (!cur) continue;
    const kv = line.match(/^\s{4}([A-Za-z_]+):\s*(.*)$/);
    if (kv) {
      const k = kv[1], v = kv[2].trim();
      if (k === "req") cur.req = listItems(v);
      else if (k === "acceptance") cur.acceptance = listItems(v);
      else if (k === "write_paths" && v === "") { mode = "wp"; continue; }
      else if (k === "write_paths") cur.writePaths = listItems(v);
      mode = null; continue;
    }
    const item = line.match(/^\s{6}-\s*(\S.*)$/);
    if (item && mode === "wp") cur.writePaths.push(item[1].trim());
    else if (mode === "wp") mode = null;
  }
  return nodes;
}

function grab(body, keys) {
  for (const k of keys) {
    const re = new RegExp("^[ \\t]*-?[ \\t]*" + k + "[ \\t]*[:：][ \\t]*(.+?)[ \\t]*$", "m");
    const m = body.match(re);
    if (m) return m[1].trim();
  }
  return null;
}

export function parseCaseFile(root, rel) {
  const body = read(root, rel);
  const clean = (s) => {
    const v = String(s || "").replace(/[（(].*$/, "").trim();
    return v || null;
  };
  const titleId = (body.match(/^#\s+(T-[A-Za-z0-9_.-]+)/m) || [])[1];
  const fileId = path.basename(rel).replace(/\.md$/i, "");
  return {
    file: rel,
    testId: titleId || fileId,
    caseAuthor: (body.match(/^case_author:\s*(\S+)/m) || [])[1] || null,
    req: listItems(grab(body, ["覆盖需求", "req", "需求"])),
    acceptance: listItems(grab(body, ["覆盖验收", "acceptance", "验收项"])),
    kind: clean(grab(body, ["类型", "kind"])),
    invoke: grab(body, ["执行", "invoke", "命令"]),
  };
}

export function collectCases(root, opts) {
  const problems = [];
  const wanted = new Set();
  if (opts.node) {
    const n = parsePlanNodes(root).find((x) => x.id === opts.node);
    if (!n) return { cases: [], problems: ["03-plan/plan.yaml 里没有节点: " + opts.node] };
    for (const w of n.writePaths) if (w.startsWith(CASES_DIR + "/") && w.endsWith(".md")) wanted.add(w);
    if (!wanted.size) return { cases: [], problems: [opts.node + " 的 write_paths 里没有 " + CASES_DIR + "/*.md（没有用例就没有可跑的）"] };
  } else {
    if (!has(root, CASES_DIR)) return { cases: [], problems: ["缺 " + CASES_DIR + "/：没有用例就没有可跑的"] };
    for (const f of fs.readdirSync(path.join(root, CASES_DIR)).filter((f) => f.endsWith(".md")).sort()) {
      wanted.add(CASES_DIR + "/" + f);
    }
  }
  const cases = [];
  for (const rel of [...wanted].sort()) {
    if (/\.example\.md$/i.test(rel)) { problems.push(rel + " 是示例文件，不是真用例（改名去掉 .example 再跑）"); continue; }
    if (!has(root, rel)) { problems.push("用例文件不存在: " + rel + "（plan 里写了但没建）"); continue; }
    const c = parseCaseFile(root, rel);
    if (opts.test && c.testId !== opts.test) continue;
    cases.push(c);
  }
  return { cases, problems };
}

function specRev(root) {
  const rel = "01-spec/requirement.md";
  if (!has(root, rel)) return 1;
  const m = read(root, rel).match(/^req_rev:\s*(\d+)/m);
  return m ? Number(m[1]) : 1;
}

export function gitHead(root) {
  const r = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" });
  if (r.status !== 0) return null;
  return String(r.stdout || "").trim() || null;
}

function makeRunId() {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const salt = Math.random().toString(16).slice(2, 6);
  return "run-" + stamp.replace(/\..*$/, "") + "-" + salt;
}

// 一个用例覆盖多条 REQ 或多个验收项时的配对规则：
// 1 条需求对 N 条验收 → 全部配给这条需求；N 条需求对 1 条验收 → 每条需求各配一次；
// 两者都多 → 必须一一对应（数量相同），否则拒绝猜测。
export function pairCoverage(c) {
  const reqs = c.req, accs = c.acceptance;
  if (!reqs.length || !accs.length) return { pairs: [], error: c.file + " 缺覆盖需求/覆盖验收（结果行必须能对上 REQ×A）" };
  if (reqs.length === 1) return { pairs: accs.map((a) => ({ req: reqs[0], acc: a })) };
  if (accs.length === 1) return { pairs: reqs.map((r) => ({ req: r, acc: accs[0] })) };
  if (reqs.length === accs.length) return { pairs: reqs.map((r, i) => ({ req: r, acc: accs[i] })) };
  return { pairs: [], error: c.file + " 覆盖需求 " + reqs.length + " 条 / 覆盖验收 " + accs.length + " 条，数量不等无法配对（一条用例只能一对一：拆用例或在结果里写清）" };
}

export function runOne(root, c, opts) {
  const refused = (why) => ({ case: c, refused: true, reason: why, pass: false });
  if (!c.invoke) return refused(c.file + " 缺「执行」行：没有命令就没法真跑（写 - 执行: node --test tests/x.test.mjs）");
  if (PLACEHOLDER.test(c.invoke)) return refused(c.file + " 的执行命令还是 <待填>：占位命令不许跑");
  if (!c.caseAuthor) return refused(c.file + " 缺 case_author 行：谁写的用例必须留名");
  if (c.caseAuthor === opts.builder) return refused(c.file + " 的 case_author 与 builder 相同: " + opts.builder + "（用例不许自写自证）");
  const cover = pairCoverage(c);
  if (cover.error) return refused(cover.error);
  const commit = gitHead(root);
  if (!commit) return refused("不是 git 仓库或没有提交：结果必须绑 commit（git init && git commit 后再跑）");
  const reqRev = specRev(root);
  const runId = makeRunId();
  const startedAt = new Date().toISOString();
  const res = spawnSync("bash", ["-c", c.invoke], {
    cwd: root, encoding: "utf8", timeout: opts.timeoutMs, maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, AUTOLOOP_TEST_ID: c.testId, AUTOLOOP_REQ: c.req.join(","), AUTOLOOP_ACCEPTANCE: c.acceptance.join(",") },
  });
  const timedOut = !!(res.error && (res.error.code === "ETIMEDOUT" || /timed? ?out/i.test(String(res.error.message || ""))));
  const exit = timedOut ? "timeout" : res.status === null ? "spawn-failed" : String(res.status);
  const pass = res.status === 0;
  const body = String(res.stdout || "") + String(res.stderr || "");
  const evRel = "06-evidence/" + (c.req[0] || "unmapped") + "/" + c.testId + "-" + runId + ".log";
  writeFile(root, evRel, [
    "# test: " + c.testId,
    "# req: " + c.req.join(","),
    "# acceptance: " + c.acceptance.join(","),
    "# invoke: " + c.invoke,
    "# exit: " + exit,
    "# commit: " + commit,
    "# at: " + startedAt,
    "",
    body,
  ].join("\n"));
  const rows = cover.pairs.map((p) => ({
    req_id: p.req, req_rev: reqRev, acceptance: p.acc, test_id: c.testId,
    kind: c.kind || "auto", invoke: c.invoke, evidence: evRel,
    builder: opts.builder, verifier: opts.verifier, run_at: startedAt,
    result: pass ? "pass" : "fail", commit, run_id: runId, case_author: c.caseAuthor,
  }));
  const outRel = RESULTS_DIR + "/" + c.testId + "-" + runId + ".json";
  writeFile(root, outRel, JSON.stringify(rows.length === 1 ? rows[0] : rows, null, 2) + "\n");
  return { case: c, pass, exit, rows, resultFile: outRel, evidence: evRel, log: body };
}

export function runCases(root, opts) {
  const summary = { cases: [], problems: [], ran: [], failed: [], refused: [], dryRun: !!opts.dryRun };
  if (!opts.builder) summary.problems.push("缺 --builder：谁写的实现必须留名（口述不算证据）");
  if (!opts.verifier) summary.problems.push("缺 --verifier：谁跑的验证必须留名");
  if (opts.builder && opts.verifier && opts.builder === opts.verifier) summary.problems.push("--builder 与 --verifier 相同：自己跑自己写的代码不算验证");
  const picked = collectCases(root, opts);
  summary.cases = picked.cases;
  summary.problems.push(...picked.problems);
  if (!picked.cases.length) return summary;
  if (summary.problems.length) return summary;
  for (const c of picked.cases) {
    if (opts.dryRun) { summary.ran.push({ case: c, dryRun: true }); continue; }
    const r = runOne(root, c, opts);
    if (r.refused) { summary.refused.push(r); continue; }
    summary.ran.push(r);
    if (!r.pass) summary.failed.push(r);
  }
  return summary;
}
