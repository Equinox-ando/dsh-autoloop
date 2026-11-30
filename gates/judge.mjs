#!/usr/bin/env node
// dsh-autoloop 结构判定器。只读仓库；成功 exit 0，失败打印原因 exit 1。
// 用法: node gates/judge.mjs <spec|plan|trace --build|trace --check|node <id>|baseline --check|perf>
import { readFileSync, existsSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const P = (rel) => join(ROOT, rel);
const has = (rel) => existsSync(P(rel));
const boom = (m) => { throw new Error(m); };
const text = (rel) => { if (!has(rel)) boom("缺文件: " + rel); return readFileSync(P(rel), "utf8"); };

const split = (s) => String(s).split(/\r?\n/);
const listOf = (v) => String(v).trim().replace(/^\[/, "").replace(/\]$/, "")
  .split(",").map((x) => x.trim()).filter(Boolean);

// ---------- requirement.md ----------
function parseSpec() {
  if (!has("01-spec/requirement.md")) boom("缺 01-spec/requirement.md");
  const reqs = [];
  let cur = null, accMode = false;
  for (const line of split(text("01-spec/requirement.md"))) {
    const h = line.match(/^###\s+(REQ-[A-Za-z0-9_-]+)/);
    if (h) { cur = { id: h[1], src: false, prio: null, stmt: false, acc: [], evidence: false, lines: [] }; reqs.push(cur); accMode = false; continue; }
    if (/^###\s+/.test(line)) { cur = null; accMode = false; continue; }
    if (!cur) continue;
    cur.lines.push(line);
    if (/^\s*-\s*来源[:：]/.test(line)) cur.src = true;
    if (/^\s*-\s*优先级[:：]/.test(line)) { const m = line.match(/P\d/); cur.prio = m ? m[0] : "?"; }
    if (/^\s*-\s*陈述[:：]/.test(line)) cur.stmt = true;
    if (/^\s*-\s*证据[:：]/.test(line)) cur.evidence = true;
    if (/^\s*-\s*可判定验收[:：]/.test(line)) { accMode = true; continue; }
    const a = line.match(/^\s{2}-\s*(A\d+)/);
    if (a && accMode) { cur.acc.push(a[1]); continue; }
    if (accMode && /^\s*-\s*\S/.test(line) && !a) accMode = false;
  }
  return reqs;
}

// ---------- plan.yaml（只解析本方案模板的形状） ----------
function parsePlan() {
  const nodes = [], shared = [];
  let cur = null, mode = null, curShared = null;
  for (const line of split(text("03-plan/plan.yaml"))) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    if (/^shared_paths:\s*$/.test(line)) { mode = "shared"; cur = null; continue; }
    if (/^nodes:\s*$/.test(line)) { mode = "nodes"; cur = null; continue; }
    if (mode === "shared") {
      const sp = line.match(/^\s{2}-\s*path:\s*(\S+)/);
      if (sp) { curShared = { path: sp[1], owner: null }; shared.push(curShared); continue; }
      const ow = line.match(/^\s{4}owner:\s*(\S+)/);
      if (ow && curShared) { curShared.owner = ow[1]; continue; }
      continue;
    }
    const idm = line.match(/^\s*-\s*id:\s*(\S+)/);
    if (idm) { cur = { id: idm[1], req: [], deps: [], acceptance: [], write_paths: [] }; nodes.push(cur); mode = null; continue; }
    if (!cur) continue;
    const kv = line.match(/^\s{4}([A-Za-z_]+):\s*(.*)$/);
    if (kv) {
      const k = kv[1], v = kv[2].trim();
      if (k === "deps") cur.deps = listOf(v);
      else if (k === "req") cur.req = listOf(v);
      else if (k === "acceptance") cur.acceptance = listOf(v);
      else if (k === "write_paths" && v === "") { mode = "wp"; continue; }
      else if (k === "write_paths") cur.write_paths = listOf(v);
      mode = null; continue;
    }
    const item = line.match(/^\s{6}-\s*(\S.*)$/);
    if (item && mode === "wp") { cur.write_paths.push(item[1].trim()); continue; }
    if (mode === "wp") mode = null;
  }
  for (const s of shared) if (!s.owner) boom("shared_paths 条目缺 owner: " + s.path);
  return { nodes, shared };
}

// ---------- 05-test/results/*.json ----------
const COLS = ["req_id","req_rev","acceptance","test_id","kind","invoke","evidence","builder_id","reviewer_id","last_run","result","commit","run_id","case_author","defect_id"];
function loadResults() {
  const dir = "05-test/results";
  if (!has(dir)) boom("缺 05-test/results/（判定结果必须由测试运行器产出，不能手写 csv）");
  const rows = [];
  for (const f of readdirSync(P(dir)).filter((x) => x.endsWith(".json")).sort()) {
    let data;
    try { data = JSON.parse(readFileSync(P(dir + "/" + f), "utf8")); }
    catch (e) { boom("结果文件不是合法 JSON: " + f + " (" + e.message + ")"); }
    for (const r of Array.isArray(data) ? data : [data]) {
      for (const c of COLS) {
        if (c === "defect_id") continue; // 可选：只有回归缺陷的用例才背 defect_id
        const v = fieldOf(r, c);
        if (v === undefined || v === null || v === "") boom("结果 " + f + " 缺字段: " + c);
      }
      rows.push({ ...r, builder_id: r.builder, reviewer_id: r.verifier, last_run: r.run_at });
    }
  }
  if (!rows.length) boom("05-test/results/ 没有任何结果");
  return rows;
}
const fieldOf = (r, c) => c === "builder_id" ? r.builder : c === "reviewer_id" ? r.verifier : c === "last_run" ? r.run_at : r[c];
function csvOf(rows) {
  const out = [COLS.join(",")];
  for (const r of rows) {
    const cells = COLS.map((c) => {
      const raw = fieldOf(r, c);
      const v = raw === undefined || raw === null ? "" : String(raw);
      if (v.includes(",") || v.includes("\n")) boom("字段含逗号/换行，禁止: " + c + "=" + v);
      return v;
    });
    out.push(cells.join(","));
  }
  return out.join("\n") + "\n";
}
const norm = (s) => s.replace(/\r\n/g, "\n").replace(/\s+$/gm, "");

// ---------- 检查 ----------
function cmdSpec() {
  const reqs = parseSpec();
  if (!reqs.length) boom("requirement.md 没有 REQ 条目");
  const ids = new Set();
  for (const r of reqs) {
    if (ids.has(r.id)) boom("REQ 重复: " + r.id);
    ids.add(r.id);
    const miss = [];
    if (!r.src) miss.push("来源");
    if (!r.prio) miss.push("优先级");
    if (!r.stmt) miss.push("陈述");
    if (!r.acc.length) miss.push("可判定验收");
    if (!r.evidence) miss.push("证据");
    if (miss.length) boom(r.id + " 四要素不全，缺: " + miss.join("/"));
    const blank = (r.lines || []).find((l) => l.includes("<待填"));
    if (blank) boom(r.id + " 仍含占位 <待填>: " + blank.trim() + "（需求不许留白冻结：缺什么写进 open-questions.md 去问人）");
  }
  // 依据必须落地：code:<path> 指向的文件要真存在（G1 只查事实，不判理解对错）
  for (const r of reqs) {
    for (const line of r.lines || []) {
      const b = line.match(/依据[:：]\s*(.+)$/);
      if (!b) continue;
      for (const m of b[1].matchAll(/code:\s*([^\s#]+)/g)) {
        const p = m[1].replace(/^["'`]|["'`]$/g, "");
        if (!has(p)) boom(r.id + " 的依据指向不存在的文件: " + p + "（读码结论必须能在代码里指到）");
      }
    }
  }
  // scan 阶段的读码产出（agent 初稿 / native 提交）都要在 01-spec/code-read.md 有正式记录
  const draftFiles = [".autoloop/agent-read.json", ".autoloop/code-read.json"];
  for (const draftFile of draftFiles) {
    if (!has(draftFile)) continue;
    let draft = null;
    try { draft = JSON.parse(text(draftFile)); }
    catch (e) { boom(draftFile + " 不是合法 JSON: " + e.message); }
    const mods = (draft && Array.isArray(draft.modules) ? draft.modules : [])
      .map((m) => String(m.dir || "").replace(/\\/g, "/").replace(/\/+$/, "")).filter(Boolean);
    if (!mods.length) continue;
    if (!has("01-spec/code-read.md")) boom("读码产出 " + draftFile + " 存在，但缺 01-spec/code-read.md：初稿未复核不算读过（S1 逐模块核对后写正式结论）");
    const body = text("01-spec/code-read.md");
    const miss = mods.filter((d) => !body.includes(d) && !body.includes(d.split("/").pop()));
    if (miss.length) boom("01-spec/code-read.md 没覆盖 " + draftFile + " 里的 " + miss.length + " 个模块，例如: " + miss.slice(0, 3).join(" / "));
  }
  // P0 未决
  if (has("01-spec/open-questions.md")) {
    for (const line of split(text("01-spec/open-questions.md"))) {
      if (!line.startsWith("|")) continue;
      if (/P0/.test(line) && /未决/.test(line)) boom("存在 P0 未决问题，需求不许冻结: " + line.trim());
    }
  }
  // 文档覆盖率：源文档大纲的每一行都必须出现在 doc-map.md
  if (!has("01-spec/doc-outline.txt")) boom("缺 01-spec/doc-outline.txt（覆盖率的分母）");
  if (!has("01-spec/doc-map.md")) boom("缺 01-spec/doc-map.md（章节→REQ 映射）");
  const outline = split(text("01-spec/doc-outline.txt")).map((s) => s.trim()).filter(Boolean);
  if (!outline.length) boom("doc-outline.txt 为空：没有分母就没有覆盖率");
  const mapped = new Set();
  for (const line of split(text("01-spec/doc-map.md"))) {
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length < 5) continue;
    if (/^-+$/.test(cells[1]) || cells[1] === "章节") continue;
    if (!/^(REQ|无关|待澄清)$/.test(cells[3])) boom("doc-map 处置列只能是 REQ/无关/待澄清: " + line.trim());
    mapped.add(cells[1]);
  }
  const missing = outline.filter((o) => !mapped.has(o));
  if (missing.length) boom("doc-map 漏映射 " + missing.length + " 个章节，例如: " + missing.slice(0, 3).join(" / "));
  const extra = [...mapped].filter((m) => m && !outline.includes(m));
  if (extra.length) boom("doc-map 含大纲中不存在的章节（疑似手写虚构）: " + extra.slice(0, 3).join(" / "));
  console.log("REQ " + reqs.length + " 条，四要素齐；P0 未决 0；文档章节覆盖 " + outline.length + "/" + outline.length);
}

function cmdPlan() {
  const { nodes, shared } = parsePlan();
  if (!nodes.length) boom("plan.yaml 没有节点");
  const reqs = parseSpec();
  const reqIds = new Set(reqs.map((r) => r.id));
  const specAcc = new Map(reqs.map((r) => [r.id, new Set(r.acc)]));
  const ids = new Set();
  for (const n of nodes) { if (ids.has(n.id)) boom("节点 id 重复: " + n.id); ids.add(n.id); }
  for (const n of nodes) {
    if (!n.req.length) boom(n.id + " 未关联 REQ");
    for (const r of n.req) if (!reqIds.has(r)) boom(n.id + " 引用了不存在的 REQ: " + r);
    if (!n.acceptance.length) boom(n.id + " 的 acceptance 为空，无法判定完成");
    const allowed = new Set();
    for (const r of n.req) for (const a of specAcc.get(r) || []) allowed.add(a);
    for (const a of n.acceptance) if (!allowed.has(a)) boom(n.id + " 的 acceptance " + a + " 在 requirement.md 找不到对应验收条目（判据必须来自需求）");
    if (!n.write_paths.length) boom(n.id + " 未声明 write_paths，无法保证并发安全");
    for (const d of n.deps) if (!ids.has(d)) boom(n.id + " 的依赖不存在: " + d);
    if (n.deps.includes(n.id)) boom(n.id + " 依赖自己");
  }
  // 环检测（Kahn）
  const indeg = new Map(nodes.map((n) => [n.id, 0]));
  const adj = new Map(nodes.map((n) => [n.id, []]));
  for (const n of nodes) for (const d of n.deps) { adj.get(d).push(n.id); indeg.set(n.id, indeg.get(n.id) + 1); }
  const q = [...indeg.entries()].filter((e) => e[1] === 0).map((e) => e[0]);
  let seen = 0;
  while (q.length) {
    const id = q.shift(); seen++;
    for (const t of adj.get(id)) { indeg.set(t, indeg.get(t) - 1); if (indeg.get(t) === 0) q.push(t); }
  }
  if (seen !== nodes.length) boom("deps 有环，拓扑不可解");
  // 写路径互斥 + 共享路径只有 owner 可写
  const owner = new Map(shared.map((s) => [s.path, s.owner]));
  const writer = new Map();
  for (const n of nodes) for (const w of n.write_paths) {
    if (writer.has(w)) boom("write_paths 冲突: " + w + " 同时属于 " + writer.get(w) + " 与 " + n.id);
    writer.set(w, n.id);
    if (owner.has(w) && owner.get(w) !== n.id) boom("共享路径只有 owner 能写: " + w + " 属于 " + owner.get(w) + "，但 " + n.id + " 也声明了");
  }
  // owner 只能是某个节点 id，或 "lead"（集成者，负责 01-spec/ 与生成物这类共享文件）
  for (const s of shared) if (s.owner !== "lead" && !ids.has(s.owner)) boom("shared_paths 的 owner 必须是节点 id 或 lead: " + s.path + " -> " + s.owner);
  const covered = new Set();
  for (const n of nodes) for (const r of n.req) covered.add(r);
  const orphan = reqs.map((r) => r.id).filter((r) => !covered.has(r));
  if (orphan.length) boom("有 REQ 没有被任何节点覆盖: " + orphan.join(","));
  // 读码覆盖面：清单里的模块必须在 01-spec/code-read.md 有记录（不许挑着读）
  if (has("01-spec/code-read.md") && has(".autoloop/read-list.json")) {
    let rl = null;
    try { rl = JSON.parse(text(".autoloop/read-list.json")); }
    catch (e) { boom(".autoloop/read-list.json 不是合法 JSON: " + e.message); }
    const dirs = (rl && Array.isArray(rl.modules) ? rl.modules : [])
      .map((m) => String(m.dir || "").replace(/\\/g, "/").replace(/\/+$/, "")).filter(Boolean);
    const body = text("01-spec/code-read.md");
    const miss = dirs.filter((d) => !body.includes(d));
    if (miss.length) boom("读码清单里的模块在 01-spec/code-read.md 里没有记录（读码不许挑着读）: " + miss.slice(0, 3).join(" / "));
  }
  console.log("节点 " + nodes.length + " 个；deps 无环；write_paths 两两不交；REQ 全覆盖");
}

function cmdTrace(mode) {
  const rows = loadResults();
  const csv = csvOf(rows);
  if (mode === "--build") { writeFileSync(P("05-test/traceability.csv"), csv); console.log("已生成 05-test/traceability.csv（" + rows.length + " 行）"); return; }
  if (!has("05-test/traceability.csv")) boom("缺 05-test/traceability.csv：先跑 judge.mjs trace --build");
  const committed = norm(text("05-test/traceability.csv"));
  if (committed !== norm(csv)) boom("traceability.csv 与 results/ 不一致：疑似手改，重跑 trace --build");
  const reqs = parseSpec();
  const byReq = new Map(reqs.map((r) => [r.id, new Set(r.acc)]));
  const seenKey = new Set();
  const defIds = has("05-test/defects.csv") ? new Set(loadDefects().map((d) => d.id)) : new Set();
  let flaky = 0;
  for (const r of rows) {
    if (!byReq.has(r.req_id)) boom("结果引用了不存在的 REQ: " + r.req_id);
    if (!byReq.get(r.req_id).has(r.acceptance)) boom(r.test_id + " 的 acceptance 不属于 " + r.req_id + ": " + r.acceptance);
    if (!has(r.evidence)) boom(r.test_id + " 的证据文件不存在: " + r.evidence);
    if (r.result === "flaky") flaky++;
    else if (r.result === "fail") boom(r.test_id + " 未通过（result=fail），先修再谈需求核查");
    else if (r.result !== "pass" && r.result !== "waived") boom(r.test_id + " 的 result 非法: " + r.result);
    if (r.result === "waived" && r.reviewer_id === r.builder_id && !/ADR-\d+/.test(r.commit + " " + r.invoke)) boom(r.test_id + " waived 但 builder==reviewer 且无 ADR 说明");
    if (r.result === "pass" && r.reviewer_id === r.builder_id) boom(r.test_id + " 的 reviewer 与 builder 相同: " + r.builder_id);
    if (r.case_author === r.builder_id) boom(r.test_id + " 的 case_author 与 builder 相同: " + r.builder_id + "（用例不许自写自证）");
    if (r.defect_id) { if (!has("05-test/defects.csv")) boom("用例背了 defect_id 但缺 05-test/defects.csv: " + r.defect_id); if (!defIds.has(r.defect_id)) boom(r.test_id + " 引用了不存在的缺陷: " + r.defect_id); }
    seenKey.add(r.req_id + "/" + r.acceptance);
  }
  const gaps = [];
  for (const [id, accs] of byReq) for (const a of accs) if (!seenKey.has(id + "/" + a)) gaps.push(id + "/" + a);
  if (gaps.length) boom("有 " + gaps.length + " 条验收没有任何用例: " + gaps.slice(0, 5).join(", "));
  const rate = flaky / rows.length;
  if (rate > 0.05) boom("flaky 率 " + (rate * 100).toFixed(1) + "% 超过 5%（flaky 不是 pass）");
  console.log(rows.length + " 行全绿；证据齐全；验收覆盖 " + seenKey.size + " 条；flaky " + flaky + " 条");
}

function cmdNode(id) {
  const { nodes, shared } = parsePlan();
  const node = nodes.find((n) => n.id === id);
  if (!node) boom("plan.yaml 没有节点: " + id);
  const rows = loadResults().filter((r) => node.req.includes(r.req_id) && node.acceptance.includes(r.acceptance));
  if (!rows.length) boom(id + " 没有任何用例结果（acceptance " + node.acceptance.join(",") + "）");
  // 验收用例：必须声明在 write_paths、必须由非实现者写、必须引用需求与验收项
  const caseFiles = node.write_paths.filter((w) => w.startsWith("05-test/cases/"));
  if (!caseFiles.length) boom(id + " 未声明验收用例文件（write_paths 里要有 05-test/cases/*.md）");
  for (const cf of caseFiles) {
    if (!has(cf)) boom(id + " 的验收用例文件不存在: " + cf);
    const body = text(cf);
    const m = body.match(/^case_author:\s*(\S+)/m);
    if (!m) boom(cf + " 缺 case_author 行：谁写的用例必须留名");
    for (const r of rows) if (m[1] === r.builder_id) boom(cf + " 的 case_author 与实现者相同: " + m[1] + "（用例不许自写自证）");
    for (const a of node.acceptance) if (!new RegExp("\\b" + a + "\\b").test(body)) boom(cf + " 未引用验收项 " + a + "（用例与验收脱钩）");
    for (const rq of node.req) if (!body.includes(rq)) boom(cf + " 未引用 " + rq);
  }
  for (const r of rows) {
    if (r.result !== "pass" && r.result !== "waived") boom(r.test_id + " 未通过: " + r.result);
    if (!has(r.evidence)) boom(r.test_id + " 证据缺失: " + r.evidence);
    if (r.reviewer_id === r.builder_id) boom(r.test_id + " reviewer==builder");
  }
  console.log(id + " 通过：" + rows.length + " 条用例全绿");
}

function cmdBaseline(write) {
  const rows = loadResults();
  const cases = rows.map((r) => r.test_id).sort();
  const f = ".autoloop/baseline.json";
  if (write) { mkdirSync(P(".autoloop"), { recursive: true }); writeFileSync(P(f), JSON.stringify({ cases, results: Object.fromEntries(rows.map((r) => [r.test_id, r.result])) }, null, 2)); console.log("已写入基线 " + cases.length + " 条"); return; }
  if (!has(f)) boom("缺基线 .autoloop/baseline.json（首次全绿时用 baseline --write 锁存）");
  const base = JSON.parse(readFileSync(P(f), "utf8"));
  const cur = new Set(cases);
  const missing = base.cases.filter((c) => !cur.has(c));
  if (missing.length) boom("基线用例消失 " + missing.length + " 条（删测试不能当修复）: " + missing.slice(0, 5).join(","));
  const degraded = Object.entries(base.results || {}).filter(([k, v]) => v === "pass" && (rows.find((r) => r.test_id === k) || {}).result !== "pass");
  if (degraded.length) boom("基线通过的用例退化了: " + degraded.map((d) => d[0]).join(","));
  console.log("基线 " + base.cases.length + " 条齐全，无退化");
}

function cmdPerf() {
  const dir = "05-test/perf";
  if (!has(dir)) boom("缺 05-test/perf/");
  const files = readdirSync(P(dir)).filter((x) => x.endsWith(".json"));
  if (!files.length) boom("05-test/perf/ 没有结果");
  for (const f of files) {
    const d = JSON.parse(readFileSync(P(dir + "/" + f), "utf8"));
    if (!d.env || !d.env.cpu || !d.env.ram_gb || !d.env.os) boom(f + " 未记录测量环境（换机器数字不可比）");
    if (typeof d.actual_ms !== "number" || typeof d.target_ms !== "number") boom(f + " 缺 actual_ms/target_ms");
    if (d.pass !== true) boom(f + " 未达标: " + d.actual_ms + "ms > " + d.target_ms + "ms");
  }
  console.log("性能 " + files.length + " 项达标且记录了环境");
}

// ---------- 05-test/defects.csv（缺陷实体） ----------
const DEFECT_COLS = ["id","severity","req_id","repro","fixed_commit","regression_test","closed_by","closed_at"];
function loadDefects() {
  const rel = "05-test/defects.csv";
  if (!has(rel)) boom("缺 " + rel + "（缺陷必须有机读实体：只在 md 里写等于没记）");
  const lines = split(text(rel)).filter((l) => l.trim());
  if (!lines.length) boom(rel + " 为空，至少要表头");
  if (lines[0].trim() !== DEFECT_COLS.join(",")) boom(rel + " 表头必须是 " + DEFECT_COLS.join(","));
  return lines.slice(1).map((line) => {
    const c = line.split(",");
    if (c.length !== DEFECT_COLS.length) boom("defects.csv 行字段数应为 8 实际 " + c.length + ": " + line);
    return Object.fromEntries(DEFECT_COLS.map((h, i) => [h, c[i].trim()]));
  });
}
function cmdDefects() {
  const rows = loadDefects();
  const ids = new Set(), specIds = new Set(parseSpec().map((r) => r.id));
  const results = has("05-test/results") ? loadResults() : [];
  for (const d of rows) {
    if (!d.id) boom("缺陷行缺 id");
    if (ids.has(d.id)) boom("缺陷 id 重复: " + d.id);
    ids.add(d.id);
    if (!/^(blocker|major|minor)$/.test(d.severity)) boom(d.id + " 严重级非法: " + d.severity);
    if (!specIds.has(d.req_id)) boom(d.id + " 关联的 REQ 不存在: " + d.req_id);
    if (!d.repro) boom(d.id + " 缺复现步骤（不可复现 = 不可判定）");
    if (!d.closed_by) boom(d.id + " 缺关闭人（自关自放行）");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.closed_at)) boom(d.id + " 关闭时间格式应为 YYYY-MM-DD: " + d.closed_at);
    if (d.severity === "blocker" || d.severity === "major") {
      if (!/^[0-9a-f]{7,40}$/.test(d.fixed_commit)) boom(d.id + " 是 " + d.severity + "，必须有修复 commit（hex 7-40）");
      if (!d.regression_test) boom(d.id + " 必须有回归用例：删用例不算修");
      const hit = results.find((r) => r.test_id === d.regression_test);
      if (!hit) boom(d.id + " 的回归用例不存在: " + d.regression_test);
      if (hit.result !== "pass") boom(d.id + " 的回归用例未通过: " + d.regression_test + "=" + hit.result);
    }
  }
  console.log("缺陷 " + rows.length + " 条：blocker/major 均有修复 commit 且回归用例 pass");
}

// ---------- 08-delivery（发布就绪） ----------
function cmdRelease() {
  if (!has("08-delivery/VERSION")) boom("缺 08-delivery/VERSION：没有版本号就无法说清交付的是哪一版");
  const ver = text("08-delivery/VERSION").trim();
  if (!/^\d+\.\d+\.\d+$/.test(ver)) boom("VERSION 不是 semver: " + ver);
  if (!has("08-delivery/CHANGELOG.md")) boom("缺 08-delivery/CHANGELOG.md");
  if (!text("08-delivery/CHANGELOG.md").includes(ver)) boom("CHANGELOG 里没有 " + ver + " 的条目：版本号与变更记录不一致");
  if (!has("08-delivery/runbook.md")) boom("缺 08-delivery/runbook.md：发布要能照单执行");
  const rb = text("08-delivery/runbook.md");
  const steps = split(rb).filter((l) => /^\s*\d+\.\s+\S/.test(l));
  if (steps.length < 3) boom("runbook 编号步骤不足 3 条（当前 " + steps.length + "）");
  if (!/回滚|rollback/i.test(rb)) boom("runbook 缺回滚段：只能升级不能回退不算可发布");
  let mig = 0;
  for (const dir of ["04-src/migrations", "02-design/migrations"]) {
    if (!has(dir)) continue;
    for (const f of readdirSync(P(dir)).filter((x) => x.endsWith(".up.sql"))) {
      mig++;
      const down = f.replace(/\.up\.sql$/, ".down.sql");
      if (!has(dir + "/" + down)) boom("迁移缺 down（不可回滚）: " + dir + "/" + down);
    }
  }
  console.log("发布就绪：v" + ver + " / CHANGELOG 一致 / runbook " + steps.length + " 步含回滚 / 迁移 " + mig + " 对可回滚");
}

// ---------- 08-ops（运维就绪） ----------
function cmdOps() {
  const mon = "08-ops/monitoring.md";
  if (!has(mon)) boom("缺 " + mon + "：没有可观测性就没有运维");
  const m = text(mon);
  for (const k of ["health_url", "metrics_url", "log_fields", "alert", "slo"]) {
    if (!new RegExp("^" + k + ":", "m").test(m)) boom(mon + " 缺 " + k + " 定义");
  }
  const fields = (m.match(/^log_fields:\s*(.+)$/m) || [])[1] || "";
  if (fields.split(",").filter(Boolean).length < 4) boom("log_fields 少于 4 个字段：出了故障无法按 req_id/route 定位");
  const bk = "08-ops/backup-restore.md";
  if (!has(bk)) boom("缺 " + bk + "：备份没演练过等于没有备份");
  const b = text(bk);
  const drill = (b.match(/^演练日期:\s*(\S+)$/m) || [])[1];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(drill || "")) boom(bk + " 缺演练日期（YYYY-MM-DD）");
  if (!/^恢复结果:\s*pass$/m.test(b)) boom(bk + " 恢复结果不是 pass：演练失败不能当草稿过期");
  const ev = (b.match(/^证据:\s*(\S+)$/m) || [])[1];
  if (!ev) boom(bk + " 缺证据路径");
  if (!has(ev)) boom("恢复演练证据不存在: " + ev);
  console.log("运维就绪：健康/指标/日志字段 " + fields.split(",").filter(Boolean).length + " 个/告警/SLO 齐；恢复演练 " + drill + " pass");
}

// ---------- 10-retire（退役合规） ----------
function cmdRetire() {
  const f = "10-retire/retire-plan.md";
  if (!has(f)) boom("缺 " + f + "：退役没有书面条款就是数据裸奔");
  const t = text(f);
  for (const k of ["归档位置", "删除脚本", "dry-run 输出", "外部依赖"]) {
    if (!new RegExp("^" + k + ":", "m").test(t)) boom(f + " 缺 " + k + " 条款");
  }
  const dry = (t.match(/^dry-run 输出:\s*(\S+)$/m) || [])[1];
  if (!dry || !has(dry)) boom("删除脚本 dry-run 输出不存在: " + (dry || "(空)") + "：没演练过就不知道会删什么");
  console.log("退役合规：归档位置/删除脚本/dry-run 证据/外部依赖四项齐");
}

const [cmd, a1, a2] = process.argv.slice(2);
try {
  if (cmd === "spec") cmdSpec();
  else if (cmd === "plan") cmdPlan();
  else if (cmd === "trace") cmdTrace(a1);
  else if (cmd === "node") cmdNode(a1);
  else if (cmd === "baseline") cmdBaseline(a1 === "--write");
  else if (cmd === "perf") cmdPerf();
  else if (cmd === "defects") cmdDefects();
  else if (cmd === "release") cmdRelease();
  else if (cmd === "ops") cmdOps();
  else if (cmd === "retire") cmdRetire();
  else boom("未知子命令: " + cmd);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
