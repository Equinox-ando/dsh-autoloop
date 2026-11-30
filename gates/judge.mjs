#!/usr/bin/env node
// dsh-autoloop 结构判定器。只读仓库；成功 exit 0，失败打印原因 exit 1。
// 用法: node gates/judge.mjs <spec|plan|trace --build|trace --check|node <id>|baseline [--from junit|tap <报告>] [--write]|perf|defects [--stats]|result --from junit|tap <报告> --map <映射>|result --from junit|tap <报告> --suggest-map <草稿>|changes>
import { readFileSync, existsSync, readdirSync, writeFileSync, appendFileSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve, isAbsolute } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const P = (rel) => join(ROOT, rel);
const has = (rel) => existsSync(P(rel));
const boom = (m) => { throw new Error(m); };
const text = (rel) => { if (!has(rel)) boom("缺文件: " + rel); return readFileSync(P(rel), "utf8"); };

const split = (s) => String(s).split(/\r?\n/);
const listOf = (v) => String(v).trim().replace(/^\[/, "").replace(/\]$/, "")
  .split(",").map((x) => x.trim()).filter(Boolean);

// ---------- 真值来源（provenance）：doc | code | mixed ----------
function provenance() {
  if (!has("01-spec/brief.md")) return "doc";
  const m = text("01-spec/brief.md").match(/^- *provenance: *([A-Za-z]+)/m);
  const v = m ? m[1] : "doc";
  if (!["doc", "code", "mixed"].includes(v)) boom("brief.md 的 provenance 非法（doc|code|mixed）：" + v);
  return v;
}
function outlineOf(rel, prov) {
  if (!has(rel)) boom("缺 " + rel + "（provenance=" + prov + " 的覆盖率分母）");
  const lines = split(text(rel)).map((s) => s.trim()).filter(Boolean);
  if (!lines.length) boom(rel + " 为空：没有分母就没有覆盖率（provenance=" + prov + "）");
  return lines;
}

// ---------- requirement.md ----------
function parseSpec() {
  if (!has("01-spec/requirement.md")) boom("缺 01-spec/requirement.md");
  const reqs = [];
  let cur = null, accMode = false;
  for (const line of split(text("01-spec/requirement.md"))) {
    const h = line.match(/^###\s+(REQ-[A-Za-z0-9_-]+)/);
    if (h) { cur = { id: h[1], src: false, prio: null, stmt: false, acc: [], evidence: false, rev: null, lines: [] }; reqs.push(cur); accMode = false; continue; }
    if (/^###\s+/.test(line)) { cur = null; accMode = false; continue; }
    if (!cur) continue;
    cur.lines.push(line);
    if (/^\s*-\s*来源[:：]/.test(line)) cur.src = true;
    if (/^\s*-\s*优先级[:：]/.test(line)) { const m = line.match(/P\d/); cur.prio = m ? m[0] : "?"; }
    if (/^\s*-\s*陈述[:：]/.test(line)) cur.stmt = true;
    if (/^\s*-\s*证据[:：]/.test(line)) cur.evidence = true;
    if (/^\s*-\s*rev[:：]/.test(line)) { const m = line.match(/\d+/); cur.rev = m ? Number(m[0]) : null; }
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
  // 覆盖率分母由 provenance 决定：文档大纲 / 代码大纲 / 两者
  const prov = provenance();
  const docOutline = prov === "code" ? [] : outlineOf("01-spec/doc-outline.txt", prov);
  const codeOutline = prov === "doc" ? [] : outlineOf("01-spec/code-outline.txt", prov);
  if (!has("01-spec/doc-map.md")) boom("缺 01-spec/doc-map.md（章节/模块 → REQ 映射）");
  const outline = docOutline.concat(codeOutline);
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
  if (missing.length) boom("doc-map 漏映射 " + missing.length + " 项，例如: " + missing.slice(0, 3).join(" / "));
  const extra = [...mapped].filter((m) => m && !outline.includes(m));
  if (extra.length) boom("doc-map 含大纲中不存在的章节/模块（疑似手写虚构）: " + extra.slice(0, 3).join(" / "));
  // 代码侧分母：必须逐个模块留下读码结论；provenance=code 时每条 REQ 必须指到实现文件
  if (prov !== "doc") {
    if (!has("01-spec/code-read.md")) boom("provenance=" + prov + " 但缺 01-spec/code-read.md：代码侧分母必须有读码结论（模块 → 读过的文件 → 结论）");
    const body = text("01-spec/code-read.md");
    const missMods = codeOutline.filter((m) => !body.includes(m));
    if (missMods.length) boom("01-spec/code-read.md 没覆盖 code-outline 里的 " + missMods.length + " 个模块，例如: " + missMods.slice(0, 3).join(" / ") + "（读码不许挑着读）");
  }
  if (prov === "code") {
    for (const r of reqs) {
      const ok = (r.lines || []).some((l) => /依据[:：]/.test(l) && /code:\s*[^\s#]+/.test(l));
      if (!ok) boom(r.id + " 在 provenance=code 下没有 code 依据：代码接入的每条 REQ 必须指到实现文件（依据: code:<path>#Lx-Ly）");
    }
  }
  console.log("REQ " + reqs.length + " 条，四要素齐；P0 未决 0；" + (prov === "doc" ? "文档" : prov === "code" ? "代码" : "文档+代码") + "覆盖 " + outline.length + "/" + outline.length);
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
  const curRev = specRev();
  const wantRev = new Map(reqs.map((r) => [r.id, Number(r.rev) || curRev]));
  const seenKey = new Set();
  const defIds = has("05-test/defects.csv") ? new Set(loadDefects().map((d) => d.id)) : new Set();
  let flaky = 0;
  for (const r of rows) {
    if (!byReq.has(r.req_id)) boom("结果引用了不存在的 REQ: " + r.req_id);
    if (!byReq.get(r.req_id).has(r.acceptance)) boom(r.test_id + " 的 acceptance 不属于 " + r.req_id + ": " + r.acceptance);
    const want = String(wantRev.get(r.req_id));
    if (String(r.req_rev) !== want) boom(r.test_id + " 的 req_rev=" + r.req_rev + " 已过期（" + r.req_id + " 当前 rev=" + want + "）：需求改过，旧证据作废，重跑该用例并重开节点");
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

function parseReport(fmt, file) {
  if (fmt === "junit") return parseJunit(file);
  if (fmt === "tap") return parseTap(file);
  boom("--from 只支持 junit|tap: " + fmt);
}
// lcov：SF: 文件、DA: 行,命中次数。只锁「当时覆盖到的行」，不锁总覆盖率（新增没覆盖不算退化）。
function normPath(p) {
  let s = String(p).trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (isAbsolute(s)) {
    const root = ROOT.replace(/\\/g, "/").replace(/\/$/, "") + "/";
    if (s.startsWith(root)) s = s.slice(root.length);
  }
  return s;
}
function parseLcov(file) {
  if (!existsSync(file)) boom("覆盖率报告不存在: " + file);
  const out = new Map();
  let cur = null;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const sf = line.match(/^SF:(.+)$/);
    if (sf) { cur = normPath(sf[1]); if (!out.has(cur)) out.set(cur, new Map()); continue; }
    const da = line.match(/^DA:(\d+),(\d+)/);
    if (da && cur) out.get(cur).set(Number(da[1]), Number(da[2]));
  }
  if (!out.size) boom("lcov 里没有 SF/DA 记录: " + file + "（报告为空不算覆盖率基线）");
  return out;
}
function sha256(file) {
  if (!existsSync(file)) boom("要锁的文件不存在: " + file);
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function baselineEvidenceCheck(base, covFile, hashFile) {
  const abs = (x) => (isAbsolute(x) ? x : P(x));
  if (base.coverage) {
    const cur = covFile || process.env.AUTOLOOP_BASELINE_COVERAGE;
    if (!cur) boom("基线是覆盖率基线，但这次没给当前报告：设 AUTOLOOP_BASELINE_COVERAGE=<lcov>，或显式 --coverage <lcov>");
    const now = parseLcov(abs(cur));
    const lost = [];
    for (const [file, lines] of Object.entries(base.coverage.files)) {
      const map = now.get(file);
      if (!map) { lost.push(file + "（整个文件不在报告里）"); continue; }
      for (const ln of lines) if (!(map.get(ln) > 0)) lost.push(file + ":" + ln);
    }
    if (lost.length) boom("覆盖基线里 " + lost.length + " 处原先覆盖、现在没覆盖（删测试或让代码路径失联不能当重构）: " + lost.slice(0, 6).join(", "));
    console.log("覆盖基线齐全：" + base.coverage.lines + " 行 / " + Object.keys(base.coverage.files).length + " 个文件仍被覆盖");
  }
  if (base.hash) {
    const cur = hashFile || process.env.AUTOLOOP_BASELINE_HASH;
    if (!cur) boom("基线锁了文件指纹（" + base.hash.file + "），但这次没给当前文件：设 AUTOLOOP_BASELINE_HASH=<file>，或显式 --hash <file>");
    const now = sha256(abs(cur));
    if (now !== base.hash.sha256) boom("文件指纹变了: " + base.hash.file + "（基线 " + base.hash.sha256.slice(0, 12) + "… 现在 " + now.slice(0, 12) + "…）：确认是有意变更就走变更请求，别默默改");
    console.log("文件指纹一致：" + base.hash.file);
  }
}

function cmdBaseline(args) {
  let write = false, fmt = null, src = null, covFile = null, hashFile = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--write") write = true;
    else if (a === "--check") continue;
    else if (a === "--from") { fmt = args[i + 1]; src = args[i + 2]; i += 2; }
    else if (a === "--coverage") covFile = args[++i];
    else if (a === "--hash") hashFile = args[++i];
    else boom("未知参数: " + a);
  }
  const f = ".autoloop/baseline.json";
  const abs = (x) => (isAbsolute(x) ? x : P(x));
  if (write && (covFile || hashFile)) {
    const out = { at: new Date().toISOString() };
    try { out.commit = String(execFileSync("git", ["-C", ROOT, "rev-parse", "HEAD"], { encoding: "utf8" })).trim(); } catch { out.commit = null; }
    if (covFile) {
      const lc = parseLcov(abs(covFile));
      const files = {};
      let lines = 0;
      for (const [file, map] of lc) {
        const hit = [...map.entries()].filter(([, n]) => n > 0).map(([ln]) => ln).sort((a, b) => a - b);
        if (!hit.length) continue;
        files[file] = hit;
        lines += hit.length;
      }
      if (!Object.keys(files).length) boom("覆盖率报告里没有任何被执行到的行: " + covFile + "（没有覆盖就没有可锁的基线）");
      out.coverage = { files, lines };
      out.source = "coverage";
      out.format = "lcov";
      out.report = covFile;
    }
    if (hashFile) {
      out.hash = { file: hashFile, sha256: sha256(abs(hashFile)) };
      if (!out.source) out.source = "hash";
    }
    mkdirSync(P(".autoloop"), { recursive: true });
    writeFileSync(P(f), JSON.stringify(out, null, 2) + "\n");
    console.log("已写入基线：" + (covFile ? "覆盖 " + out.coverage.lines + " 行 / " + Object.keys(out.coverage.files).length + " 个文件" : "")
      + (hashFile ? (covFile ? "；" : "") + "sha256 " + out.hash.sha256.slice(0, 12) + "…（" + hashFile + "）" : ""));
    return;
  }
  if (write) {
    let cases, results, source;
    if (fmt) {
      if (!src) boom("--from " + fmt + " 后要跟报告路径");
      const rep = parseReport(fmt, abs(src));
      cases = rep.cases.map((c) => c.id).sort();
      results = Object.fromEntries(rep.cases.map((c) => [c.id, c.status === "pass" ? "pass" : c.status === "skip" ? "waived" : "fail"]));
      source = "report";
    } else {
      const rows = loadResults();
      cases = rows.map((r) => r.test_id).sort();
      results = Object.fromEntries(rows.map((r) => [r.test_id, r.result]));
      source = "results";
    }
    let commit = null;
    try { commit = String(execFileSync("git", ["-C", ROOT, "rev-parse", "HEAD"], { encoding: "utf8" })).trim(); } catch { commit = null; }
    mkdirSync(P(".autoloop"), { recursive: true });
    const out = { cases, results, source, at: new Date().toISOString() };
    if (commit) out.commit = commit;
    if (fmt) { out.format = fmt; out.report = src; }
    writeFileSync(P(f), JSON.stringify(out, null, 2) + "\n");
    console.log("已写入基线 " + cases.length + " 条（来源 " + source + (fmt ? ": " + src : "") + "）");
    return;
  }
  if (!has(f)) boom("缺基线 .autoloop/baseline.json（首次全绿时用 baseline --write 锁存，或用 --from junit|tap <报告> --write 从真实报告锁）");
  const base = JSON.parse(readFileSync(P(f), "utf8"));
  baselineEvidenceCheck(base, covFile, hashFile);
  if (!base.cases) return;
  let curCases, curResult;
  let fromReport = false;
  if (base.source === "report" || fmt) {
    fromReport = true;
    let useFmt = fmt, useSrc = src;
    if (!useFmt) {
      useFmt = process.env.AUTOLOOP_BASELINE_FORMAT || base.format || "junit";
      useSrc = process.env.AUTOLOOP_BASELINE_REPORT || base.report;
      if (!useSrc) boom("基线来自测试报告，但这次没给当前报告：设 AUTOLOOP_BASELINE_REPORT=<file>（可选 AUTOLOOP_BASELINE_FORMAT=junit|tap），或显式 --from junit|tap <file>");
    }
    const rep = parseReport(useFmt, abs(useSrc));
    curCases = new Set(rep.cases.map((c) => c.id));
    curResult = Object.fromEntries(rep.cases.map((c) => [c.id, c.status === "pass" ? "pass" : c.status]));
  } else {
    const rows = loadResults();
    curCases = new Set(rows.map((r) => r.test_id));
    curResult = Object.fromEntries(rows.map((r) => [r.test_id, r.result]));
  }
  const missing = base.cases.filter((c) => !curCases.has(c));
  if (missing.length) boom("基线用例消失 " + missing.length + " 条（删测试不能当修复）: " + missing.slice(0, 5).join(","));
  const degraded = Object.entries(base.results || {}).filter(([k, v]) => v === "pass" && curResult[k] !== "pass");
  if (degraded.length) boom("基线通过的用例退化了: " + degraded.map((d) => d[0]).join(","));
  console.log("基线 " + base.cases.length + " 条齐全，无退化（来源 " + (base.source || "results") + (fromReport ? "，按报告核对" : "") + "）");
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
// 一行一个缺陷，状态由字段推出来，不另设状态列：
//   未关（open）：fixed_commit 空，closed_by/closed_at 也空 —— 在办缺陷
//   已修待验（fixed）：fixed_commit 有，closed_by/closed_at 空
//   已关闭（closed）：fixed_commit + closed_by + closed_at 齐
function defectOpen(d) { return !d.closed_by && !d.closed_at; }
function headSha() {
  try { return String(execFileSync("git", ["-C", ROOT, "rev-parse", "HEAD"], { encoding: "utf8" })).trim() || null; } catch { return null; }
}
const DEFECT_HISTORY = ".autoloop/defect-history.jsonl";
function defectSnapshot(rows) {
  const sev = { blocker: 0, major: 0, minor: 0 };
  const open = { blocker: 0, major: 0, minor: 0 };
  for (const d of rows) { sev[d.severity]++; if (defectOpen(d)) open[d.severity]++; }
  return { at: new Date().toISOString(), commit: headSha(), total: rows.length, sev, open, open_total: open.blocker + open.major + open.minor };
}
function readHistory() {
  if (!has(DEFECT_HISTORY)) return [];
  return split(text(DEFECT_HISTORY)).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
function appendHistory(snap) {
  const hist = readHistory();
  const last = hist[hist.length - 1];
  const same = last && last.commit === snap.commit && last.total === snap.total
    && last.open_total === snap.open_total && last.open.blocker === snap.open.blocker
    && last.open.major === snap.open.major && last.open.minor === snap.open.minor;
  if (same) return hist;
  mkdirSync(P(".autoloop"), { recursive: true });
  appendFileSync(P(DEFECT_HISTORY), JSON.stringify(snap) + "\n", "utf8");
  return [...hist, snap];
}
function renderTrend(hist, limit) {
  const tail = hist.slice(-limit);
  if (!tail.length) { console.log("还没有缺陷历史：先跑一次 node gates/judge.mjs defects（会记一条快照）"); return; }
  console.log("缺陷趋势（最近 " + tail.length + " 次，最新在下）：");
  let prev = null;
  for (const h of tail) {
    const open = h.open_total || 0;
    const delta = prev == null ? "" : (open - prev >= 0 ? "  Δ未关 +" + (open - prev) : "  Δ未关 " + (open - prev));
    console.log("  " + String(h.at).slice(0, 16).replace("T", " ") + "  " + String(h.commit || "no-git").slice(0, 7)
      + "  总 " + h.total + "  未关 " + open + "（B" + h.open.blocker + "/M" + h.open.major + "/m" + h.open.minor + "）" + delta);
    prev = open;
  }
}
const DEFECT_COLS = ["id","severity","req_id","repro","fail_commit","fail_evidence","fixed_commit","regression_test","closed_by","closed_at"];
const gitOk = (args) => { try { execFileSync("git", ["-C", ROOT, ...args], { stdio: "ignore" }); return true; } catch { return false; } };
function loadDefects() {
  const rel = "05-test/defects.csv";
  if (!has(rel)) boom("缺 " + rel + "（缺陷必须有机读实体：只在 md 里写等于没记）");
  const lines = split(text(rel)).filter((l) => l.trim() && !l.trim().startsWith("#"));
  if (!lines.length) boom(rel + " 为空，至少要表头");
  if (lines[0].trim() !== DEFECT_COLS.join(",")) boom(rel + " 表头必须是 " + DEFECT_COLS.join(","));
  return lines.slice(1).map((line) => {
    const c = line.split(",");
    if (c.length !== DEFECT_COLS.length) boom("defects.csv 行字段数应为 " + DEFECT_COLS.length + " 实际 " + c.length + ": " + line);
    return Object.fromEntries(DEFECT_COLS.map((h, i) => [h, c[i].trim()]));
  });
}
function cmdDefects(args) {
  const argv = Array.isArray(args) ? args : [];
  const wantStats = argv.includes("--stats");
  if (argv.includes("--trend")) {
    const li = argv.indexOf("--limit");
    renderTrend(readHistory(), li >= 0 ? Number(argv[li + 1]) || 10 : 10);
    return;
  }
  const rows = loadDefects();
  const ids = new Set(), specIds = new Set(parseSpec().map((r) => r.id));
  const results = has("05-test/results") ? loadResults() : [];
  const isGit = gitOk(["rev-parse", "--git-dir"]);
  for (const d of rows) {
    if (!d.id) boom("缺陷行缺 id");
    if (ids.has(d.id)) boom("缺陷 id 重复: " + d.id);
    ids.add(d.id);
    if (!/^(blocker|major|minor)$/.test(d.severity)) boom(d.id + " 严重级非法: " + d.severity);
    if (!specIds.has(d.req_id)) boom(d.id + " 关联的 REQ 不存在: " + d.req_id);
    if (!d.repro) boom(d.id + " 缺复现步骤（不可复现 = 不可判定）");
    const closed = !!(d.closed_by || d.closed_at);
    if (d.closed_by && !d.closed_at) boom(d.id + " 关闭信息不完整：有 closed_by 却没有 closed_at（关闭时间是证据）");
    if (!d.closed_by && d.closed_at) boom(d.id + " 关闭信息不完整：有 closed_at 却没有 closed_by（谁关的必须留名）");
    if (d.closed_at && !/^\d{4}-\d{2}-\d{2}$/.test(d.closed_at)) boom(d.id + " 关闭时间格式应为 YYYY-MM-DD: " + d.closed_at);
    if (d.severity === "blocker" || d.severity === "major") {
      if (!/^[0-9a-f]{7,40}$/.test(d.fail_commit || "")) boom(d.id + " 缺失败现场 commit（fail_commit）：先红后绿，红也是要留痕的证据");
      if (!d.fail_evidence) boom(d.id + " 缺失败证据（fail_evidence）");
      if (!has(d.fail_evidence)) boom(d.id + " 的失败证据文件不存在: " + d.fail_evidence);
      if (!d.fixed_commit) {
        if (closed) boom(d.id + " 没有修复提交却已关闭：先有 fix 才能关（未关的 blocker/major 必须在台账里显形）");
        continue;
      }
      if (!/^[0-9a-f]{7,40}$/.test(d.fixed_commit)) boom(d.id + " 是 " + d.severity + "，修复 commit 必须是 hex 7-40: " + d.fixed_commit);
      if (d.fail_commit === d.fixed_commit) boom(d.id + " 的 fail_commit 与 fixed_commit 相同：同一个提交不可能既是失败现场又是修复");
      if (isGit) {
        if (!gitOk(["cat-file", "-e", d.fail_commit + "^{commit}"])) boom(d.id + " 的 fail_commit 在仓库里不存在: " + d.fail_commit);
        if (!gitOk(["cat-file", "-e", d.fixed_commit + "^{commit}"])) boom(d.id + " 的 fixed_commit 在仓库里不存在: " + d.fixed_commit);
        if (!gitOk(["merge-base", "--is-ancestor", d.fail_commit, d.fixed_commit])) boom(d.id + " 的 fail_commit 不是 fixed_commit 的祖先：先红后绿，失败现场必须在修复之前（拿修复后的提交冒充红不算）");
      }
      if (!d.regression_test) boom(d.id + " 必须有回归用例：删用例不算修");
      const hit = results.find((r) => r.test_id === d.regression_test);
      if (!hit) boom(d.id + " 的回归用例不存在: " + d.regression_test);
      if (hit.result !== "pass") boom(d.id + " 的回归用例未通过: " + d.regression_test + "=" + hit.result);
    }
  }
  const snap = defectSnapshot(rows);
  const hist = appendHistory(snap);
  if (wantStats) {
    const reqs = new Set(rows.map((d) => d.req_id));
    const reg = rows.filter((d) => d.regression_test).length;
    console.log("缺陷统计：" + rows.length + " 条（blocker " + snap.sev.blocker + " / major " + snap.sev.major + " / minor " + snap.sev.minor + "）；"
      + "未关 " + snap.open_total + "（B" + snap.open.blocker + "/M" + snap.open.major + "/m" + snap.open.minor + "）；关联 REQ " + reqs.size + " 个；带回归用例 " + reg + " 条");
  }
  const openBlockers = rows.filter((d) => d.severity === "blocker" && defectOpen(d)).map((d) => d.id);
  if (openBlockers.length) boom("还有未关闭的 blocker 缺陷: " + openBlockers.join(",") + "（G6 是测试与缺陷门：blocker 未关不能过，修完再来）");
  const prev = hist[hist.length - 2];
  if (prev) {
    const p = (prev.open.blocker || 0) + (prev.open.major || 0);
    const c = snap.open.blocker + snap.open.major;
    if (p > 0 && c > p) boom("缺陷在恶化：未关闭 blocker+major 从 " + p + " 增到 " + c + "（新增比修掉的多，先止血再谈过门；历史见 .autoloop/defect-history.jsonl）");
  }
  console.log("缺陷台账 " + rows.length + " 条：未关 " + snap.open_total + "（B" + snap.open.blocker + "/M" + snap.open.major + "/m" + snap.open.minor + "）"
    + "；blocker/major 有失败现场且回归用例 pass" + (isGit ? "" : "（非 git 仓库，祖先关系未校验）"));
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
  if (!has("05-test/defects.csv")) boom("缺 05-test/defects.csv：发布必须能列出已知缺陷（哪怕只有表头）");
  const openBad = loadDefects().filter((d) => (d.severity === "blocker" || d.severity === "major") && defectOpen(d)).map((d) => d.id + "(" + d.severity + ")");
  if (openBad.length) boom("发布前仍有未关闭的 blocker/major 缺陷: " + openBad.join(",") + "（修完再发；确认不修就写 ADR 并把 severity 降为 minor，不许直接删行）");
  const p0 = new Set(parseSpec().filter((r) => /^P0/i.test(String(r.prio || ""))).map((r) => r.id));
  const shell = loadResults().filter((r) => typeof r.assertion_count === "number" && r.assertion_count === 0 && !r.assertion_waived && p0.has(r.req_id));
  if (shell.length) boom("P0 的用例断言数为 0: " + [...new Set(shell.map((r) => r.test_id))].join(",") + "（空壳用例不算通过；补断言，或在用例里写「- 断言: 无（<理由>）」并留 waived 痕迹）");
  console.log("发布就绪：v" + ver + " / CHANGELOG 一致 / runbook " + steps.length + " 步含回滚 / 迁移 " + mig + " 对可回滚 / 无未关闭 blocker-major / P0 无用例空壳");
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

// ---------- junit 导入：--from junit <报告> --map <映射> ----------
function xmlAttr(s, k) { const m = s.match(new RegExp("\\b" + k + '="([^"]*)"')); return m ? m[1] : undefined; }
function parseJunit(file) {
  if (!existsSync(file)) boom("junit 报告不存在: " + file);
  const xml = readFileSync(file, "utf8");
  const cases = [];
  const re = /<testcase\b([^>]*?)(\/?)>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const name = xmlAttr(m[1], "name");
    if (!name) boom("junit testcase 缺 name 属性: " + file);
    const cls = xmlAttr(m[1], "classname") || "";
    let status = "pass", detail = "";
    if (m[2] !== "/") {
      const end = xml.indexOf("</testcase>", re.lastIndex);
      const body = end < 0 ? "" : xml.slice(re.lastIndex, end);
      if (/<failure\b/.test(body) || /<error\b/.test(body)) {
        status = "fail";
        const fm = body.match(/<(?:failure|error)\b[^>]*message="([^"]*)"/);
        detail = fm ? fm[1] : "";
      } else if (/<skipped\b/.test(body)) status = "skip";
      if (end >= 0) re.lastIndex = end + "</testcase>".length;
    }
    cases.push({ id: (cls ? cls + "#" : "") + name, name, cls, status, detail });
  }
  if (!cases.length) boom("junit 报告里没有 <testcase>: " + file + "（套件被跳过/报告为空都算一次没跑）");
  const tm = xml.match(/<testsuite\b[^>]*\btimestamp="([^"]*)"/);
  return { cases, runAt: tm ? tm[1] : new Date().toISOString() };
}
// TAP：`ok N - name` / `not ok N - name`，`# SKIP` / `# TODO` 都算没通过（需要映射里 waived）
function parseTap(file) {
  if (!existsSync(file)) boom("TAP 报告不存在: " + file);
  const body = readFileSync(file, "utf8");
  const cases = [];
  for (const raw of split(body)) {
    const m = raw.match(/^\s*(not ok|ok)\s+\d+\s*(?:-\s*)?(.*)$/);
    if (!m) continue;
    let desc = m[2].trim();
    const directive = desc.match(/\s*#\s*(SKIP|TODO)\b/i);
    const status = m[1] === "ok" ? "pass" : "fail";
    let detail = "";
    if (directive) { detail = directive[1].toUpperCase(); desc = desc.slice(0, directive.index).trim(); }
    if (!desc) boom("TAP 行没有用例名: " + raw.trim());
    cases.push({ id: desc, name: desc, cls: "", status: directive ? "skip" : status, detail });
  }
  if (!cases.length) boom("TAP 报告里没有 ok/not ok 行: " + file + "（空报告算一次没跑）");
  const runAt = new Date(statSync(file).mtimeMs).toISOString();
  return { cases, runAt };
}
function suggestMap(fmt, src) {
  const cases = has("05-test/cases") ? readdirSync(P("05-test/cases")).filter((f) => f.endsWith(".md") && !/\.example\.md$/i.test(f)) : [];
  const parsed = cases.map((f) => {
    const body = text("05-test/cases/" + f);
    const grab = (keys) => {
      for (const k of keys) {
        const m = body.match(new RegExp("^[ \\t]*-?[ \\t]*" + k + "[ \\t]*[:：][ \\t]*(.+?)[ \\t]*$", "m"));
        if (m) return m[1].trim();
      }
      return null;
    };
    const list = (v) => String(v || "").split(/[,，、;；\s]+/).map((s) => s.trim()).filter(Boolean);
    return {
      file: "05-test/cases/" + f,
      testId: (body.match(/^#\s+(T-[A-Za-z0-9_.-]+)/m) || [])[1] || f.replace(/\.md$/i, ""),
      req: list(grab(["覆盖需求", "req"])),
      acceptance: list(grab(["覆盖验收", "acceptance"])),
      kind: grab(["类型", "kind"]),
      invoke: grab(["执行", "invoke"]),
      caseAuthor: (body.match(/^case_author:\s*(\S+)/m) || [])[1] || null,
    };
  });
  const j = parseReport(fmt, src);
  const tests = {}, stats = { high: 0, medium: 0, low: 0 };
  for (const c of j.cases) {
    const tail = String(c.id).split("#").pop();
    let hit = parsed.find((p) => p.testId === c.name || p.testId === tail);
    let level = hit ? "high" : null;
    if (!hit) {
      const lowName = String(c.name || c.id).toLowerCase();
      hit = parsed.find((p) => lowName.includes(String(p.testId).toLowerCase()));
      if (hit) level = "medium";
    }
    stats[level || "low"]++;
    const entry = { test_id: hit ? hit.testId : "", req_id: hit && hit.req.length === 1 ? hit.req[0] : "", acceptance: hit && hit.acceptance.length === 1 ? hit.acceptance[0] : "",
      kind: (hit && hit.kind) || "", invoke: (hit && hit.invoke) || "", evidence: hit && hit.req.length === 1 ? "06-evidence/" + hit.req[0] + "/" + hit.testId + ".log" : "",
      case_author: (hit && hit.caseAuthor) || "", confidence: level || "low", case_file: hit ? hit.file : "" };
    if (c.status === "skip") entry.waived = false;
    tests[c.id] = entry;
  }
  return { map: { builder: "", verifier: "", case_author: "", commit: "", kind: "", invoke: "", req_rev: specRev(), tests }, stats, total: j.cases.length };
}

function cmdResult(args) {
  let fmt = null, src = null, mapFile = null, out = null, suggest = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--from") { fmt = args[i + 1]; src = args[i + 2]; i += 2; }
    else if (a === "--map") mapFile = args[++i];
    else if (a === "--out") out = args[++i];
    else if (a === "--suggest-map") suggest = args[++i];
    else boom("未知参数: " + a);
  }
  if (suggest) {
    if (fmt !== "junit" && fmt !== "tap") boom("--suggest-map 需要 --from junit|tap <报告>: 先给报告才知道有哪些用例");
    if (!src) boom("--suggest-map 需要报告路径: judge.mjs result --from junit <报告> --suggest-map <草稿.json>");
    const relp = (f) => {
      if (isAbsolute(f)) return f;
      const c = resolve(process.cwd(), f);
      return existsSync(c) ? c : P(f);
    };
    const s = suggestMap(fmt, relp(src));
    const dest = isAbsolute(suggest) ? suggest : resolve(process.cwd(), suggest);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, JSON.stringify(s.map, null, 2) + "\n");
    console.log("已写出映射草稿：" + dest + "（" + s.total + " 个用例）");
    console.log("  按用例名对上 case 文件（high）: " + s.stats.high);
    console.log("  只是名字里包含（medium，要人确认）: " + s.stats.medium);
    console.log("  完全没对上（low）: " + s.stats.low);
    console.log("草稿不是判定：空的 builder/verifier/commit/evidence 必须人填，填完再用 --map 导入。");
    return;
  }
  if (fmt !== "junit" && fmt !== "tap") boom("--from 只支持 junit|tap: " + fmt + "（其它运行器请自己产出 15 列 json，字段见 05-test/results/README.md）");
  if (!src) boom("缺报告路径: judge.mjs result --from junit|tap <file> --map <file>");
  if (!mapFile) boom("缺 --map <file>: junit 只给用例名，REQ/验收项/角色一律不许猜");
  const abs = (f) => {
    if (isAbsolute(f)) return f;
    const c = resolve(process.cwd(), f);
    return existsSync(c) ? c : P(f);
  };
  src = abs(src); mapFile = abs(mapFile);
  if (out) out = abs(out);
  if (!existsSync(mapFile)) boom("映射文件不存在: " + mapFile);
  let map;
  try { map = JSON.parse(readFileSync(mapFile, "utf8")); } catch (e) { boom("映射文件不是合法 JSON: " + e.message); }
  for (const k of ["builder", "verifier", "case_author", "commit", "kind", "invoke"]) if (!map[k]) boom("映射文件缺字段: " + k);
  if (!map.tests || typeof map.tests !== "object") boom("映射文件缺 tests: { \"<junit 用例 id>\": { test_id, evidence, ... } }");
  const j = parseReport(fmt, src);
  const rows = [], unmapped = [];
  for (const c of j.cases) {
    const t = map.tests[c.id] || map.tests[c.name];
    if (!t) { unmapped.push(c.id); continue; }
    if (!t.test_id) boom("映射 " + c.id + " 缺 test_id");
    const reqId = t.req_id || map.req_id;
    const acc = t.acceptance || map.acceptance;
    if (!reqId || !acc) boom("映射 " + c.id + " 缺 req_id/acceptance（一次覆盖多条 REQ 时必须逐条写）");
    if (c.status === "skip" && !t.waived) boom(c.id + " 在 " + fmt + " 里被 skipped：skip 不是 pass（要嘛补跑，要嘛映射里写 waived: true 并给 ADR 说明）");
    const ev = t.evidence || map.evidence;
    if (!ev) boom("映射 " + c.id + " 缺 evidence：没有证据文件的结果不算结果");
    rows.push({
      req_id: reqId, req_rev: t.req_rev || map.req_rev || 1, acceptance: acc, test_id: t.test_id,
      kind: t.kind || map.kind, invoke: t.invoke || (map.invoke + " :: " + c.id),
      evidence: Array.isArray(ev) ? ev.join(" ") : String(ev),
      builder: t.builder || map.builder, verifier: t.verifier || map.verifier,
      run_at: t.run_at || map.run_at || j.runAt,
      result: c.status === "fail" ? "fail" : c.status === "skip" ? "waived" : "pass",
      commit: t.commit || map.commit, run_id: map.run_id || ("run-" + Date.now()),
      case_author: t.case_author || map.case_author,
    });
  }
  if (unmapped.length) boom(fmt + " 里有 " + unmapped.length + " 个用例没写映射（不许整批放行），例如: " + unmapped.slice(0, 3).join(" / "));
  const strip = fmt === "tap" ? /\.tap$/i : /\.xml$/i;
  const target = out || P("05-test/results/" + fmt + "-" + src.split(/[\\/]/).pop().replace(strip, "") + ".json");
  mkdirSync(P("05-test/results"), { recursive: true });
  writeFileSync(target, JSON.stringify(rows, null, 2) + "\n");
  const fails = rows.filter((r) => r.result === "fail").length;
  console.log("已导入 " + rows.length + " 行 → " + target + "（fail " + fails + " 行）");
  console.log(fails ? "有 fail：先修再谈 G6（fail 不许进 trace）" : "下一步: node gates/judge.mjs trace --build，再跑 G6");
}

// ---------- 变更请求（01-spec/changes/CR-*.md） ----------
function specRev() {
  if (!has("01-spec/requirement.md")) return 1;
  const m = text("01-spec/requirement.md").match(/^req_rev:\s*(\d+)/m);
  return m ? Number(m[1]) : 1;
}
function parseCR(file) {
  const o = { file, lines: [] };
  for (const line of split(text(file))) {
    o.lines.push(line);
    const m = line.match(/^\s*-\s*([^:：]+)[:：]\s*(.*)$/);
    if (!m) continue;
    const k = m[1].trim(), v = m[2].trim();
    if (k === "影响 REQ") o.reqs = listOf(v);
    else if (k === "重开节点") o.nodes = listOf(v);
    else if (k === "作废证据") o.evidence = listOf(v);
    else if (k === "提升到 req_rev") o.toRev = Number((v.match(/\d+/) || [0])[0]);
    else if (k === "是否改需求") o.needChange = /^(yes|是)/i.test(v);
    else o[k] = v;
  }
  return o;
}
function cmdChanges() {
  const dir = "01-spec/changes";
  const cur = specRev();
  const files = has(dir)
    ? readdirSync(P(dir)).filter((f) => /^CR-.*\.md$/.test(f) && !/\.example\.md$/.test(f)).sort()
    : [];
  const crs = files.map((f) => parseCR(dir + "/" + f));
  for (const c of crs) {
    for (const k of ["标题", "发起人", "批准人", "日期", "理由"]) if (!c[k]) boom(c.file + " 缺字段: " + k);
    if (c["发起人"] === c["批准人"]) boom(c.file + " 的批准人与发起人相同：自己批自己不算变更批准");
    if (c.needChange === undefined) boom(c.file + " 缺字段: 是否改需求（yes|no）");
    if (!c.toRev) boom(c.file + " 缺字段: 提升到 req_rev（写成 - 提升到 req_rev: 2）");
    if (c.toRev < 2) boom(c.file + " 的提升到 req_rev 必须 >= 2（首次冻结是 1）");
    if (c.toRev > cur) boom(c.file + " 提升到 req_rev=" + c.toRev + " 超过当前 requirement.md 的 req_rev=" + cur);
    if (c.needChange && !(c.reqs || []).length) boom(c.file + " 说改了需求却没列影响 REQ");
    if (!c.needChange && (c.reqs || []).length) boom(c.file + " 说没改需求却列了影响 REQ");
    for (const f of c.evidence || []) if (!has(f)) boom(c.file + " 列作废证据但文件不存在: " + f);
    if ((c.nodes || []).length && has("03-plan/plan.yaml")) {
      const ids = new Set(parsePlan().nodes.map((n) => n.id));
      for (const n of c.nodes) if (!ids.has(n)) boom(c.file + " 要重开的节点不在 plan.yaml 里: " + n);
    }
  }
  if (!crs.length) {
    if (cur > 1) boom("requirement.md 的 req_rev=" + cur + " 但 01-spec/changes/ 里没有 CR-*.md：rev 不会自己涨，每次改需求都要留变更请求");
    console.log("无变更请求（req_rev=1，首发冻结）");
    return;
  }
  const reqs = parseSpec();
  const byId = new Map(reqs.map((r) => [r.id, r]));
  const covered = new Set();
  for (const c of crs) {
    if (covered.has(c.toRev)) boom("req_rev=" + c.toRev + " 被两个变更请求重复提升（一个版本只能由一次变更产生）");
    covered.add(c.toRev);
    for (const id of c.reqs || []) {
      const r = byId.get(id);
      if (!r) boom(c.file + " 引用了不存在的 REQ: " + id);
      if (!r.rev) boom(id + " 被 " + c.file + " 改了，但条目里没有 - rev: " + c.toRev + "（改了要标版本，否则旧证据继续冒充有效）");
      if (Number(r.rev) !== c.toRev) boom(id + " 的 rev=" + r.rev + " 与 " + c.file + " 的提升到 req_rev=" + c.toRev + " 不一致");
    }
    if (c.needChange && (c.reqs || []).length && has("03-plan/plan.yaml")) {
      const affected = new Set(c.reqs);
      const covering = parsePlan().nodes.filter((n) => n.req.some((r) => affected.has(r))).map((n) => n.id);
      const reopened = new Set(c.nodes || []);
      const miss = covering.filter((id) => !reopened.has(id));
      if (miss.length) boom(c.file + " 改了 " + [...affected].join(",") + "，但这些节点没列进「重开节点」: " + miss.join(", ") + "（需求变了，旧节点的证据不能继续算数）");
    }
  }
  const missed = [];
  for (let v = 2; v <= cur; v++) if (!covered.has(v)) missed.push(v);
  if (missed.length) boom("req_rev=" + cur + " 但这些版本没有变更请求: " + missed.join(", ") + "（偷偷改需求 = 无来源变更）");
  console.log("变更请求 " + crs.length + " 份：rev 2.." + cur + " 全覆盖；批准人 != 发起人；受影响 REQ 已标 rev");
}

const [cmd, a1, a2] = process.argv.slice(2);
try {
  if (cmd === "spec") cmdSpec();
  else if (cmd === "plan") cmdPlan();
  else if (cmd === "trace") cmdTrace(a1);
  else if (cmd === "node") cmdNode(a1);
  else if (cmd === "baseline") cmdBaseline(process.argv.slice(3));
  else if (cmd === "perf") cmdPerf();
  else if (cmd === "defects") cmdDefects(process.argv.slice(3));
  else if (cmd === "release") cmdRelease();
  else if (cmd === "ops") cmdOps();
  else if (cmd === "retire") cmdRetire();
  else if (cmd === "result") cmdResult(process.argv.slice(3));
  else if (cmd === "changes") cmdChanges();
  else boom("未知子命令: " + cmd);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
