#!/usr/bin/env node
// autoloop: dsh-autoloop 的随包 CLI。零依赖，只用 Node 22.5+ 内置模块。
// 用法：
//   autoloop init [--dir <path>] [--force]   把骨架复制到目标仓库（默认当前目录）
//   autoloop adopt [--dir <path>] [--intent <kind>] [--write]  场景分类（只读建议，不是判定）
//   autoloop status [--dir <path>]           打印最近门禁记录与未填占位
//   autoloop gate <G0..G11> [--node <id>] [--dir <path>]   转调 gates/gate.sh
//   autoloop help
//
// 设计约束：本文件不判定任何事。判定只发生在 gates/gate.sh 与 gates/judge.mjs 里，
// 这样"通过"永远来自进程退出码，而不是某个模型的转述。

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { collectFiles, detectScan, renderScan, saveScan, writeDocOutlineSeed, writeCodeOutlineSeed } from "../lib/scan.mjs";
import { writeDrafts } from "../lib/layout.mjs";
import { loadConfig } from "../lib/config.mjs";
import { buildReadList, readListSummary, writeReadList, writeCodeMapDraft } from "../lib/readlist.mjs";
import { runAgentRead, writeAgentArtifacts, writeAgentFailure } from "../lib/agent.mjs";
import { adoptFor, renderAdopt, writeAdopt } from "../lib/adopt.mjs";
import { runCases } from "../lib/run.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES = path.resolve(HERE, "..", "templates");
const BUNDLED_GATES = ["gate.sh", "judge.mjs"];
const PLACEHOLDER = "<待填";

function parseArgv(argv) {
  const out = { _: [], dir: process.cwd(), force: false, node: null, json: false, write: false, draft: false, configPath: null, src: [], modulesGlobs: [], docsDirs: [], depth: 0, agent: false, brief: false, native: false, agentCommand: null, agentTimeout: 0, intent: null, builder: null, verifier: null, testId: null, timeout: 0, dryRun: false, jobs: 1, junitOut: null, suggestMap: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dir") { out.dir = path.resolve(argv[++i] ?? "."); }
    else if (a === "--node") { out.node = argv[++i] ?? null; }
    else if (a === "--force") { out.force = true; }
    else if (a === "--json") { out.json = true; }
    else if (a === "--write") { out.write = true; }
    else if (a === "--draft") { out.draft = true; }
    else if (a === "--config") { out.configPath = argv[++i] ?? null; }
    else if (a === "--src") { const v = argv[++i]; if (v) out.src.push(v); }
    else if (a === "--modules-glob") { const v = argv[++i]; if (v) out.modulesGlobs.push(v); }
    else if (a === "--docs-dir") { const v = argv[++i]; if (v) out.docsDirs.push(v); }
    else if (a === "--depth") { const v = Number(argv[++i]); if (Number.isInteger(v) && v > 0) out.depth = v; }
    else if (a === "--agent") { out.agent = true; }
    else if (a === "--brief") { out.brief = true; }
    else if (a === "--native") { out.native = true; }
    else if (a === "--intent") { out.intent = argv[++i] ?? null; }
    else if (a === "--builder") { out.builder = argv[++i] ?? null; }
    else if (a === "--verifier") { out.verifier = argv[++i] ?? null; }
    else if (a === "--test") { out.testId = argv[++i] ?? null; }
    else if (a === "--timeout") { const v = Number(argv[++i]); if (Number.isInteger(v) && v > 0) out.timeout = v; }
    else if (a === "--dry-run") { out.dryRun = true; }
    else if (a === "--jobs") { const v = Number(argv[++i]); if (Number.isInteger(v) && v > 0) out.jobs = v; }
    else if (a === "--junit-out") { out.junitOut = argv[++i] ?? null; }
    else if (a === "--suggest-map") { out.suggestMap = argv[++i] ?? null; }
    else if (a === "--explain") { out.explain = true; }
    else if (a === "--agent-command") { out.agentCommand = argv[++i] ?? null; }
    else if (a === "--agent-timeout") { const v = Number(argv[++i]); if (Number.isInteger(v) && v >= 30000) out.agentTimeout = v; }
    else if (a === "-h" || a === "--help") { out.help = true; }
    else { out._.push(a); }
  }
  return out;
}

function walk(dir, rel, acc) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? rel + "/" + ent.name : ent.name;
    if (ent.isDirectory()) walk(path.join(dir, ent.name), r, acc);
    else if (ent.isFile()) acc.push(r);
  }
  return acc;
}

function usage() {
  console.log([
    "autoloop - dsh-autoloop 骨架与门禁入口",
    "",
    "  autoloop scan   [<dir>] [--json] [--write] [--draft] [--brief|--agent|--native]",
    "                            接入前体检：git / 冲突 / 技术栈 / 测试 / 文档标题 / 模块 / 读码任务书",
    "  autoloop init   [<dir>] [--force]          先体检再复制骨架（不覆盖已有文件；默认当前目录）",
    "  autoloop status [--dir <path>]             看最近门禁记录与剩余占位",
    "  autoloop gate <G0..G11> [--node <id>]      转调 gates/gate.sh",
    "  autoloop adopt  [<dir>] [--intent <kind>] [--json] [--write] [--explain]",
    "                            场景分类：按资产+意图给场景/建议 provenance/缺件/下一步（只读，--write 存 .autoloop/adopt.json；--explain 打印每条结论的依据）",
    "                            意图：greenfield | extend | bugfix | test-only",
    "  autoloop run    [--node <id>] [--test <T-xxx>] --builder <id> --verifier <id>",
    "                  [--timeout <ms>] [--jobs <n>] [--dry-run] [--json] [--dir <path>]",
    "                            真跑用例的「执行」命令行，把 stdout/stderr 存 06-evidence/、15 列结果写 05-test/results/（--jobs 并发）",
    "  autoloop next   [--dir <path>]             下一个该变绿的门（读 gate.json 算出来）",
    "  autoloop doctor [--dir <path>]             环境与仓库体检（缺什么会红）",
    "  autoloop report [--dir <path>] [--junit-out <file>]",
    "                            生成 07-acceptance/ACCEPTANCE.md（要求 G6 全绿）；--junit-out 另导一份 junit 给 CI",
    "  autoloop help",
    "",
    "  配置：项目根放 autoloop.config.json（sourceRoots / modules.globs / testGlobs / docsDirs / aliases / exclude / maxDepth）",
    "        或命令行覆盖：--config <file> --src <dir>（可重复）--modules-glob <g>（可重复）--docs-dir <dir>（可重复）--depth <n>",
    "  读码：scan.codeReading = brief | agent | native；native 由 DSH 里的 autoloop_* 工具驱动，CLI 只写任务书",
    "        CLI 覆盖：--brief / --agent / --native / --agent-command \"<cmd>\" / --agent-timeout <ms>",
    "",
    "退出码：0 通过 / 1 不通过 / 2 无法判定 / 3 不适用（条件门）。",
    "2 与 3 都不是 0：判不了就必须说判不了。",
  ].join("\n"));
}

function templatePaths() {
  const files = fs.existsSync(TEMPLATES) ? walk(TEMPLATES, "", []) : [];
  return files.concat(BUNDLED_GATES.map((n) => "gates/" + n));
}

function scanOptions(opts) {
  const info = loadConfig(opts.dir, {
    configPath: opts.configPath, srcRoots: opts.src, modulesGlobs: opts.modulesGlobs, docsDirs: opts.docsDirs, depth: opts.depth,
    codeReading: opts.native ? "native" : opts.agent ? "agent" : opts.brief ? "brief" : undefined,
    agentCommand: opts.agentCommand,
    agentTimeout: opts.agentTimeout || 0,
  });
  for (const w of info.warnings) console.error("[autoloop] 配置：" + w);
  return { templateFiles: templatePaths(), templateRoot: TEMPLATES, gatesRoot: path.resolve(HERE, "..", "gates"), config: info.config, configFile: info.file };
}

function runCodeReading(opts, so, rep, reason) {
  const cfg = so.config;
  const mode = cfg.scan.codeReading;
  const { files } = collectFiles(opts.dir, cfg);
  const rl = buildReadList(opts.dir, rep, files, mode);
  const lines = [];
  const rel = (p) => (p ? p.slice(opts.dir.length + 1) : "");
  if (mode === "brief" && !opts.write && reason !== "init") {
    lines.push("[autoloop] 读码任务书未写盘：加 --write 存 .autoloop/read-list.json");
    return { rl, rc: 0, lines };
  }
  const rlFile = writeReadList(opts.dir, rl);
  const map = writeCodeMapDraft(opts.dir, rl);
  lines.push("[autoloop] 读码任务书 " + rel(rlFile) + "（" + readListSummary(rl) + "）");
  if (map) lines.push("[autoloop] 代码地图草稿 " + rel(map));
  if (mode === "native") {
    lines.push("  模式 native：读码由 DSH 里的 autoloop_* 工具驱动（CLI 无模型，只写任务书）");
    lines.push("  下一步：在会话里调 autoloop_read_code 拿任务书，读完后调 autoloop_write_code_read 提交 01-spec/code-read.md");
    return { rl, rc: 0, lines };
  }
  if (mode !== "agent") {
    lines.push("  模式 brief：S1 由读码代理逐文件读，读完写 01-spec/code-read.md（模块 -> 读过的文件 -> 结论 -> 不确定项），REQ 带 - 依据: code:<path>");
    return { rl, rc: 0, lines };
  }
  const res = runAgentRead(opts.dir, cfg.scan.agent, rl);
  if (!res.ok) {
    const log = writeAgentFailure(opts.dir, res);
    lines.push("[autoloop] agent 读码失败（" + res.code + "）：" + res.message);
    lines.push("  未降级：没有 agent 产物，S1 不能假装读过。");
    if (log) lines.push("  现场日志 " + rel(log));
    lines.push("  改 brief（--brief）或修 scan.agent.command（--agent-command \"...\"）后重跑。");
    return { rl, rc: 2, lines };
  }
  const art = writeAgentArtifacts(opts.dir, rl, res);
  lines.push("[autoloop] agent 读码完成：" + res.covered + "/" + rl.modules.length + " 个模块，耗时 " + res.ms + "ms");
  lines.push("  初稿 " + rel(art.jsonFile) + (art.md ? " / " + rel(art.md) : ""));
  for (const w of (res.warnings || []).slice(0, 6)) lines.push("  注意 " + w);
  lines.push("  初稿未复核：S1 必须逐条核对后写 01-spec/code-read.md，本文件不能当证据");
  return { rl, rc: 0, lines };
}

function cmdScan(opts) {
  const so = scanOptions(opts);
  const rep = detectScan(opts.dir, so);
  if (opts.json) {
    console.log(JSON.stringify(rep, null, 2));
    if (opts.write) {
    console.error("[autoloop] 已写入 " + saveScan(opts.dir, rep));
    const cseed = writeCodeOutlineSeed(opts.dir, rep.layout);
    if (cseed) console.error("[autoloop] 代码大纲种子：" + cseed + "（核对后改名 01-spec/code-outline.txt）");
  }
    const cr = runCodeReading(opts, so, rep, "scan");
    for (const l of cr.lines) console.error(l);
    if (opts.draft) { const d = writeDrafts(opts.dir, rep.layout, rep.docs.headings); console.error("[autoloop] 草稿：" + (d ? d.reqFile + " / " + d.planFile : "未生成（无模块或骨架未初始化）")); }
    process.exit(cr.rc);
  }
  for (const line of renderScan(rep)) console.log(line);
  if (opts.write) {
    console.log("\n[autoloop] 已写入 " + saveScan(opts.dir, rep));
    const cseed = writeCodeOutlineSeed(opts.dir, rep.layout);
    if (cseed) console.log("[autoloop] 代码大纲种子：" + cseed + "（一行一个模块，核对后改名 01-spec/code-outline.txt）");
  } else console.log("\n（只读：加 --write 保存到 .autoloop/scan.json 与 read-list.json，加 --draft 生成计划草稿）");
  const cr = runCodeReading(opts, so, rep, "scan");
  console.log("\n" + cr.lines.join("\n"));
  if (opts.draft) {
    const d = writeDrafts(opts.dir, rep.layout, rep.docs.headings);
    console.log(d ? "[autoloop] 草稿已生成：" + d.reqFile + "\n          " + d.planFile + "\n          （" + d.modules + " 个模块；<待填> 必须读代码后填成行为断言，草稿不能直接冻结）" : "[autoloop] 未生成草稿：没有识别到模块，或 01-spec/ 03-plan/ 尚未初始化");
  }
  process.exit(cr.rc);
}

function cmdInit(opts) {
  if (!fs.existsSync(TEMPLATES)) {
    console.error("[autoloop] 找不到 templates 目录：" + TEMPLATES);
    process.exit(2);
  }
  const dest = opts.dir;
  fs.mkdirSync(dest, { recursive: true });
  const so = scanOptions(opts);
  const report = detectScan(dest, so);
  for (const line of renderScan(report)) console.log(line);
  console.log("");
  const files = walk(TEMPLATES, "", []);
  let created = 0;
  const skipped = [];
  for (const rel of files) {
    const from = path.join(TEMPLATES, rel);
    const to = path.join(dest, rel);
    if (fs.existsSync(to) && !opts.force) { skipped.push(rel); continue; }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    if (to.endsWith(".sh")) { try { fs.chmodSync(to, 0o755); } catch {} }
    created++;
  }
  // 判定程序本体不在 templates/ 里（它是可执行文件，不是模板），单独从包内 gates/ 复制。
  const gatesSrc = path.resolve(HERE, "..", "gates");
  for (const name of BUNDLED_GATES) {
    const from = path.join(gatesSrc, name);
    const to = path.join(dest, "gates", name);
    if (!fs.existsSync(from)) { console.error("[autoloop] 包内缺失 " + from); process.exit(2); }
    if (fs.existsSync(to) && !opts.force) { skipped.push("gates/" + name); continue; }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    if (to.endsWith(".sh")) { try { fs.chmodSync(to, 0o755); } catch {} }
    created++;
  }
  const stateDir = path.join(dest, ".autoloop");
  fs.mkdirSync(stateDir, { recursive: true });
  const gateFile = path.join(stateDir, "gate.json");
  if (!fs.existsSync(gateFile)) {
    fs.writeFileSync(gateFile, JSON.stringify({ records: [], updated: null }, null, 2) + "\n");
  }
  try { saveScan(dest, report); } catch (e) { console.error("[autoloop] 写 scan.json 失败：" + e.message); }
  const seed = writeDocOutlineSeed(dest, report.docs.headings);
  const cseed = writeCodeOutlineSeed(dest, report.layout);
  const drafts = writeDrafts(dest, report.layout, report.docs.headings);
  console.log("[autoloop] 骨架就绪：" + dest);
  if (report.config && report.config.file) console.log("  配置 " + report.config.file.replace(/\\/g, "/"));
  console.log("  新建 " + created + " 个文件" + (skipped.length ? "，跳过已存在 " + skipped.length + " 个" : ""));
  console.log("");
  console.log("建议 target：" + report.suggest.target + (report.suggest.targetWhy.length ? "（依据: " + report.suggest.targetWhy.join("；") + "）" : "（未发现 CI/容器证据）"));
  console.log("下一步：");
  console.log("  1. 把源文档放进 00-docs/（这就是覆盖率的分母）");
  console.log("  2. 填 01-spec/brief.md（含 target）、decisions.md、env-allowlist.md");
  console.log("  3. 生成 01-spec/doc-outline.txt 与 doc-map.md");
  console.log("  4. bash gates/gate.sh G0");
  if (seed) console.log("  提示：文档标题已抽到 " + seed.slice(dest.length + 1) + "，核对后覆盖 01-spec/doc-outline.txt（G1 的覆盖率分母）");
  if (cseed) console.log("  提示：代码模块已抽到 " + cseed.slice(dest.length + 1) + "，核对后改名 01-spec/code-outline.txt（provenance=code|mixed 的分母）");
  if (drafts) console.log("  提示：已按 " + drafts.modules + " 个模块生成 " + drafts.reqFile.slice(dest.length + 1) + " 与 " + drafts.planFile.slice(dest.length + 1) + "（草稿含 <待填>，填完再并入正式 spec）");
  const cr = runCodeReading(opts, so, report, "init");
  for (const l of cr.lines) console.log(l);
  if (skipped.length) {
    console.log("");
    console.log("跳过的文件（已存在，未覆盖）：" + skipped.slice(0, 8).join(", ") + (skipped.length > 8 ? " ..." : ""));
  }
  return cr.rc;
}

function cmdStatus(opts) {
  const dest = opts.dir;
  const gateFile = path.join(dest, ".autoloop", "gate.json");
  let state = { records: [], updated: null };
  if (fs.existsSync(gateFile)) {
    try { state = JSON.parse(fs.readFileSync(gateFile, "utf8")); } catch (e) { console.error("[autoloop] gate.json 解析失败：" + e.message); }
  } else {
    console.log("[autoloop] 没有 .autoloop/gate.json（这个目录还没 init 过，或还没跑过门禁）");
  }
  const recs = Array.isArray(state.records) ? state.records : [];
  console.log("最近门禁记录（最新在后）：");
  if (!recs.length) console.log("  （空）");
  for (const r of recs.slice(-10)) {
    const rc = r.rc ?? (r.pass === true ? 0 : r.pass === false ? 1 : r.na ? 3 : 1);
    const pass = rc === 0 ? "PASS" : rc === 1 ? "FAIL" : rc === 2 ? "SKIP" : rc === 3 ? "N/A " : "??? ";
    console.log("  " + pass + "  " + String(r.gate ?? "?") + (r.node ? " --node " + r.node : "") + "  " + String(r.detail ?? ""));
  }
  const placeholders = [];
  const scan = ["01-spec", "02-design", "03-plan"];
  for (const sub of scan) {
    const dir = path.join(dest, sub);
    if (!fs.existsSync(dir)) continue;
    for (const rel of walk(dir, sub, [])) {
      if (/\.example\.md$/.test(rel) || rel.endsWith("/README.md")) continue; // 示例与说明不算待填
      const text = fs.readFileSync(path.join(dest, rel), "utf8");
      const hits = text.split("\n").filter((l) => l.includes(PLACEHOLDER)).length;
      if (hits) placeholders.push(rel + " (" + hits + ")");
    }
  }
  console.log("");
  console.log("剩余占位 " + PLACEHOLDER + ">：");
  if (!placeholders.length) console.log("  （无）");
  else for (const p of placeholders) console.log("  " + p);
  const rlFile = path.join(dest, ".autoloop", "read-list.json");
  if (fs.existsSync(rlFile)) {
    let mods = "?";
    try { mods = JSON.parse(fs.readFileSync(rlFile, "utf8")).modules.length; } catch {}
    const codeRead = fs.existsSync(path.join(dest, "01-spec", "code-read.md"));
    const draft = fs.existsSync(path.join(dest, ".autoloop", "agent-read.json"));
    console.log("");
    console.log("读码：" + (codeRead ? "S1 已读（01-spec/code-read.md）" : "S1 还没读（没有 01-spec/code-read.md）") + (draft ? "；有 agent 初稿未复核" : "") + "；任务书 " + mods + " 个模块");
  }
}

function readRecords(dir) {
  const p = path.join(dir, ".autoloop", "gate.json");
  try {
    const o = JSON.parse(fs.readFileSync(p, "utf8"));
    return Array.isArray(o.records) ? o : { records: [], updated: null };
  } catch { return { records: [], updated: null }; }
}


function cmdGate(opts) {
  const gate = opts._[1];
  if (!gate) { console.error("用法：autoloop gate <G0..G11> [--node <id>]"); process.exit(2); }
  const script = path.join(opts.dir, "gates", "gate.sh");
  if (!fs.existsSync(script)) { console.error("[autoloop] 找不到 " + script); process.exit(2); }
  const args = [script, gate];
  if (opts.node) args.push("--node", opts.node);
  const r = spawnSync("bash", args, { encoding: "utf8" });
  if (r.error) { console.error("[autoloop] 无法执行 bash：" + r.error.message); process.exit(2); }
  const out = (r.stdout ?? "") + (r.stderr ?? "");
  if (out) process.stdout.write(out.endsWith("\n") ? out : out + "\n");
  const rc = r.status ?? 2;
  // 记录由 gates/gate.sh 自己写（含 run-all.sh 直调的场合），这里不再重复写。
  process.exit(rc);
}

function readRequirement(dir) {
  const file = path.join(dir, "01-spec", "requirement.md");
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, "utf8");
  const reqs = [];
  let cur = null;
  let accMode = false;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\s+$/, "");
    const m = line.match(/^###\s+(REQ-[A-Za-z0-9-]+)/);
    if (m) { cur = { id: m[1], stmt: "", acc: [] }; reqs.push(cur); accMode = false; continue; }
    if (!cur) continue;
    if (/^\s*-\s*陈述:/.test(line)) { cur.stmt = line.replace(/^\s*-\s*陈述:\s*/, "").trim(); accMode = false; continue; }
    if (/^\s*-\s*可判定验收:/.test(line)) { accMode = true; continue; }
    if (accMode) {
      const a = line.match(/^\s{2,}-\s+(A\d+)\s*(.*)$/);
      if (a) { cur.acc.push({ id: a[1], text: a[2].trim() }); continue; }
      if (/^\s*-\s+/.test(line)) accMode = false;
    }
  }
  return { reqs, frozen: /^frozen:\s*true/m.test(text), reqRev: (text.match(/^req_rev:\s*(\d+)/m) || [])[1] || "?", file };
}

function readResultRows(dir) {
  const d = path.join(dir, "05-test", "results");
  if (!fs.existsSync(d)) return [];
  const rows = [];
  for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
    if (!ent.isFile() || !ent.name.endsWith(".json")) continue;
    let data;
    try { data = JSON.parse(fs.readFileSync(path.join(d, ent.name), "utf8")); } catch { continue; }
    for (const r of Array.isArray(data) ? data : [data]) {
      if (!r || typeof r !== "object") continue;
      rows.push({
        req_id: String(r.req_id ?? ""),
        acceptance: String(r.acceptance ?? ""),
        test_id: String(r.test_id ?? ent.name.replace(/\.json$/, "")),
        result: String(r.result ?? ""),
        evidence: String(r.evidence ?? ""),
        commit: String(r.commit ?? ""),
      });
    }
  }
  return rows;
}

function readDefectRows(dir) {
  const file = path.join(dir, "05-test", "defects.csv");
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const head = lines[0].split(",").map((s) => s.trim());
  return lines.slice(1).map((l) => {
    const cells = l.split(",");
    const o = {};
    head.forEach((h, i) => { o[h] = (cells[i] ?? "").trim(); });
    return o;
  });
}

function readTarget(dir) {
  const file = path.join(dir, "01-spec", "brief.md");
  if (!fs.existsSync(file)) return "local";
  const m = fs.readFileSync(file, "utf8").match(/^-\s*target:\s*(\S+)/m);
  return m ? m[1] : "local";
}

const GATE_ORDER = ["G0", "G1", "G2", "G3", "G4", "G5", "G6", "G7", "G8", "G9", "G10", "G11"];

function lastRecord(records, gate, node) {
  let found = null;
  for (const r of records) {
    if (r.gate !== gate) continue;
    if (gate === "G4" && (r.node ?? null) !== (node ?? null)) continue;
    found = r;
  }
  return found;
}

function lastAny(records, gate) {
  let found = null;
  for (const r of records) if (r.gate === gate) found = r;
  return found;
}

function planNodeIds(dir) {
  const file = path.join(dir, "03-plan", "plan.yaml");
  if (!fs.existsSync(file)) return [];
  const ids = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s{2}-\s+id:\s*(\S+)\s*$/);
    if (m) ids.push(m[1]);
  }
  return ids;
}

function cmdNext(opts) {
  const dir = opts.dir;
  const records = readRecords(dir).records;
  const target = readTarget(dir);
  const req = readRequirement(dir);
  const nodes = planNodeIds(dir);
  if (!req) {
    console.log("下一个要变绿的门：G0");
    console.log("  命令：autoloop gate G0");
    console.log("  说明：还没有 01-spec/requirement.md；G0 只查交底与大纲，需求条目化是 G1 的事。");
    process.exit(0);
  }
  const conditional = { G9: target === "service" || target === "production", G10: target === "service" || target === "production", G11: target === "production" };
  const pending = [];
  for (const gate of GATE_ORDER) {
    if (gate === "G4") {
      if (!nodes.length) { pending.push({ gate, node: null, why: "03-plan/plan.yaml 里没有节点" }); continue; }
      for (const node of nodes) {
        const r = lastRecord(records, "G4", node);
        if (!r || r.rc !== 0) pending.push({ gate, node, why: r ? "rc=" + r.rc + "  " + (r.detail || "") : "还没跑过" });
      }
      continue;
    }
    if (conditional[gate] === false) continue;
    const r = lastRecord(records, gate, null);
    if (r && (r.rc === 0 || r.rc === 3)) continue;
    pending.push({ gate, node: null, why: r ? "rc=" + r.rc + "  " + (r.detail || "") : "还没跑过" });
  }
  if (!pending.length) {
    console.log("所有在跑的门当前都是绿或已判不适用（target=" + target + "）。");
    console.log("  收尾：bash gates/judge.mjs trace --build 然后 autoloop gate G6；再 autoloop report 出验收报告。");
    process.exit(0);
  }
  const first = pending[0];
  console.log("下一个要变绿的门：" + first.gate + (first.node ? " --node " + first.node : ""));
  console.log("  原因：" + first.why);
  if (String(first.why).startsWith("rc=2")) console.log("  提示：rc=2 是判不了，不是通过。先在 gates/project/" + first.gate + ".sh 实现项目侧判定，或把裁决理由写进 01-spec/decisions.md 并让人签字。");
  console.log("  命令：autoloop gate " + first.gate + (first.node ? " --node " + first.node : ""));
  if (pending.length > 1) {
    console.log("  之后还有 " + (pending.length - 1) + " 项：" + pending.slice(1, 6).map((x) => x.gate + (x.node ? "/" + x.node : "")).join(", "));
  }
  process.exit(0);
}

function cmdDoctor(opts) {
  const dir = opts.dir;
  const out = [];
  let fails = 0;
  const ok = (m) => out.push("  OK    " + m);
  const warn = (m) => out.push("  WARN  " + m);
  const bad = (m) => { fails++; out.push("  FAIL  " + m); };
  const parts = process.versions.node.split(".");
  const major = Number(parts[0]);
  const minor = Number(parts[1]);
  if (major > 22 || (major === 22 && minor >= 5)) ok("node " + process.versions.node);
  else bad("node " + process.versions.node + " 低于 22.5");
  const bash = spawnSync("bash", ["--version"], { encoding: "utf8" });
  if (bash.error || bash.status !== 0) bad("bash 不可用：门禁全部跑不起来");
  else ok("bash " + String(bash.stdout || "").split("\n")[0].slice(0, 40));
  for (const rel of ["gates/gate.sh", "gates/judge.mjs"]) {
    if (fs.existsSync(path.join(dir, rel))) ok(rel);
    else bad("缺 " + rel + "（先跑 autoloop init）");
  }
  const git = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: dir, encoding: "utf8" });
  if (git.status === 0 && String(git.stdout).trim() === "true") ok("git 仓库（证据要绑 commit）");
  else bad("不是 git 仓库：G6 无法校验证据 commit");
  for (const sub of ["00-docs", "01-spec", "02-design", "03-plan", "05-test", "06-evidence", "08-delivery"]) {
    if (fs.existsSync(path.join(dir, sub))) ok(sub + "/");
    else warn("缺目录 " + sub + "/（没用到就可以没有）");
  }
  const req = readRequirement(dir);
  if (!req) warn("还没有 01-spec/requirement.md");
  else {
    if (req.frozen) ok("需求已冻结（frozen: true, req_rev " + req.reqRev + "）");
    else warn("需求未冻结（G1 会红）");
    const noAcc = req.reqs.filter((r) => !r.acc.length).map((r) => r.id);
    if (noAcc.length) bad("REQ 缺可判定验收：" + noAcc.join(", "));
    else ok(req.reqs.length + " 条 REQ 都有可判定验收");
  }
  const rows = readResultRows(dir);
  if (!rows.length) warn("05-test/results/ 里没有结果（G4/G6 会红）");
  else {
    const badRows = rows.filter((r) => r.result !== "pass" && r.result !== "waived").length;
    if (badRows) bad(badRows + " 条结果不是 pass/waived");
    else ok(rows.length + " 条结果全 pass/waived");
  }
  const defs = readDefectRows(dir);
  const open = defs.filter((d) => (d.severity === "blocker" || d.severity === "major") && !d.fixed_commit);
  if (open.length) bad(open.length + " 个 blocker/major 缺陷没有修复 commit（G6 会红）");
  else ok("无未修复的 blocker/major 缺陷");
  console.log("autoloop doctor：" + dir);
  console.log(out.join("\n"));
  process.exit(fails ? 1 : 0);
}

function cmdReport(opts) {
  const dir = opts.dir;
  const records = readRecords(dir).records;
  const g6 = lastRecord(records, "G6", null);
  if (!g6 || g6.rc !== 0) {
    console.error("[autoloop] 拒绝出报告：G6 最近一次 " + (g6 ? "rc=" + g6.rc + "  " + (g6.detail || "") : "还没跑过"));
    console.error("  报告每一行都必须能从 results/ 与门禁记录复算出来；先让 G6 全绿再生成。");
    process.exit(1);
  }
  const req = readRequirement(dir);
  const rows = readResultRows(dir);
  const defs = readDefectRows(dir);
  const target = readTarget(dir);
  const byKey = new Map();
  for (const r of rows) byKey.set(r.req_id + "|" + r.acceptance, r);
  const out = [];
  out.push("# 验收报告（生成物，勿手改）");
  out.push("");
  out.push("- 生成时间: " + new Date().toISOString());
  out.push("- target: " + target);
  out.push("- req_rev: " + (req ? req.reqRev : "?"));
  out.push("- 需求条目: " + (req ? req.reqs.length : 0) + "  结果行: " + rows.length + "  缺陷: " + defs.length);
  out.push("");
  out.push("## 1 需求覆盖");
  out.push("");
  out.push("| REQ | 陈述 | 验收项 | 用例 | 结果 | 证据 |");
  out.push("| --- | --- | --- | --- | --- | --- |");
  for (const r of req ? req.reqs : []) {
    for (const a of r.acc) {
      const hit = byKey.get(r.id + "|" + a.id);
      out.push("| " + r.id + " | " + r.stmt.replace(/\|/g, "\\|") + " | " + a.id + " | " + (hit ? hit.test_id : "—") + " | " + (hit ? hit.result : "缺") + " | " + (hit && hit.evidence ? hit.evidence : "—") + " |");
    }
  }
  out.push("");
  out.push("## 2 门禁状态（每门取最近一次）");
  out.push("");
  out.push("| 门 | 结果 | 详情 | 时间 |");
  out.push("| --- | --- | --- | --- |");
  const need = { G9: target === "service" || target === "production", G10: target === "service" || target === "production", G11: target === "production" };
  for (const gate of GATE_ORDER) {
    const r = lastAny(records, gate);
    const label = !r ? (need[gate] === false ? "不适用（target=" + target + "）" : "未跑") : r.rc === 0 ? "pass" : r.rc === 1 ? "fail" : r.rc === 2 ? "判不了" : r.rc === 3 ? "不适用" : "rc=" + r.rc;
    out.push("| " + gate + " | " + label + " | " + (r ? String(r.detail).replace(/\|/g, "\\|") : "—") + " | " + (r ? r.at : "—") + " |");
  }
  out.push("");
  out.push("## 3 缺陷");
  out.push("");
  if (!defs.length) out.push("（无）");
  else {
    out.push("| id | 严重级 | REQ | 修复 commit | 回归用例 | 关闭时间 |");
    out.push("| --- | --- | --- | --- | --- | --- |");
    for (const d of defs) {
      out.push("| " + [d.id, d.severity, d.req_id, d.fixed_commit || "—", d.regression_test || "—", d.closed_at || "—"].join(" | ") + " |");
    }
  }
  out.push("");
  out.push("## 4 判不了与不适用");
  out.push("");
  const special = records.filter((r) => r.rc === 2 || r.rc === 3);
  if (!special.length) out.push("（无）");
  else for (const r of special.slice(-12)) out.push("- " + r.gate + " rc=" + r.rc + "：" + r.detail);
  out.push("");
  const dest = path.join(dir, "07-acceptance", "ACCEPTANCE.md");
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, out.join("\n") + "\n", "utf8");
  console.log("[autoloop] 已生成 " + dest);
  if (opts.junitOut) {
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));
    const byReq = new Map();
    for (const r of rows) {
      if (!byReq.has(r.req_id)) byReq.set(r.req_id, []);
      byReq.get(r.req_id).push(r);
    }
    const suites = [];
    for (const [reqId, list] of [...byReq.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])))) {
      const fails = list.filter((r) => r.result !== "pass").length;
      const cases = list.map((r) => {
        const head = '    <testcase classname="' + esc(reqId) + '" name="' + esc(r.test_id + "." + r.acceptance) + '" time="0"';
        const body = (r.result === "pass" ? "" : '<failure message="' + esc("result=" + r.result) + '">' + esc(String(r.evidence || "")) + "</failure>")
          + '<system-out>evidence: ' + esc(String(r.evidence || "")) + " commit: " + esc(String(r.commit || "")) + "</system-out>";
        return head + ">" + body + "</testcase>";
      });
      suites.push('  <testsuite name="' + esc(reqId) + '" tests="' + list.length + '" failures="' + fails + '">\n' + cases.join("\n") + "\n  </testsuite>");
    }
    const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="autoloop" tests="' + rows.length + '" failures="'
      + rows.filter((r) => r.result !== "pass").length + '">\n' + suites.join("\n") + "\n</testsuites>\n";
    const jdest = path.isAbsolute(opts.junitOut) ? opts.junitOut : path.join(opts.dir, opts.junitOut);
    fs.mkdirSync(path.dirname(jdest), { recursive: true });
    fs.writeFileSync(jdest, xml, "utf8");
    console.log("[autoloop] 已导出 junit：" + jdest + "（" + rows.length + " 个用例）");
  }
  console.log("  这是生成物：改它不会改判定，只会在下一份报告里被覆盖。");
  process.exit(0);
}

function cmdAdopt(opts) {
  const so = scanOptions(opts);
  const rep = detectScan(opts.dir, so);
  const res = adoptFor(opts.dir, rep, { intent: opts.intent });
  if (opts.json) console.log(JSON.stringify(res, null, 2));
  else console.log(renderAdopt(res, { explain: !!opts.explain }).join("\n"));
  if (opts.write) console.log("\n[autoloop] 已写入 " + writeAdopt(opts.dir, res));
  process.exit(res.scenario === "S0" ? 2 : 0);
}

async function cmdRun(opts) {
  const summary = await runCases(opts.dir, {
    node: opts.node, test: opts.testId, builder: opts.builder, verifier: opts.verifier,
    timeoutMs: opts.timeout || 600000, dryRun: opts.dryRun, jobs: opts.jobs || 1,
  });
  if (opts.json) {
    console.log(JSON.stringify({
      dryRun: summary.dryRun,
      problems: summary.problems,
      cases: summary.cases.map((c) => ({ file: c.file, testId: c.testId, req: c.req, acceptance: c.acceptance, kind: c.kind, invoke: c.invoke })),
      ran: summary.ran.map((r) => ({ test: r.case.testId, pass: r.pass, exit: r.exit, resultFile: r.resultFile, evidence: r.evidence })),
      refused: summary.refused.map((r) => ({ file: r.case.file, reason: r.reason })),
    }, null, 2));
  } else {
    console.log("[autoloop] run：" + summary.cases.length + " 个用例" + (opts.node ? "（节点 " + opts.node + "）" : "") + (summary.dryRun ? "（dry-run，不执行）" : summary.jobs > 1 ? "（并发 " + summary.jobs + "）" : ""));
    for (const r of summary.ran) {
      if (r.dryRun) { console.log("  · " + r.case.testId + "  " + (r.case.invoke || "(缺执行行)")); continue; }
      console.log("  " + (r.pass ? "PASS" : "FAIL") + " " + r.case.testId + "  exit=" + r.exit + "  → " + r.resultFile);
    }
    for (const r of summary.refused) console.log("  SKIP " + r.case.testId + "  " + r.reason);
    for (const p of summary.problems) console.log("[autoloop] " + p);
    if (summary.ran.length && !summary.dryRun) console.log("[autoloop] 下一步：node gates/judge.mjs trace --build，然后 bash gates/gate.sh G6");
  }
  if (summary.problems.length || summary.refused.length || !summary.ran.length) process.exit(2);
  process.exit(summary.failed.length ? 1 : 0);
}

const opts = parseArgv(process.argv.slice(2));
const cmd = opts._[0];
if (opts.help || !cmd || cmd === "help") { usage(); process.exit(0); }
if (cmd === "scan") { if (opts._[1]) opts.dir = path.resolve(opts._[1]); cmdScan(opts); }
if (cmd === "init") { if (opts._[1]) opts.dir = path.resolve(opts._[1]); process.exit(cmdInit(opts) || 0); }
if (cmd === "adopt") { if (opts._[1]) opts.dir = path.resolve(opts._[1]); cmdAdopt(opts); }
if (cmd === "run") { if (opts._[1]) opts.dir = path.resolve(opts._[1]); await cmdRun(opts); }
if (cmd === "status") { cmdStatus(opts); process.exit(0); }
if (cmd === "gate") { cmdGate(opts); }
if (cmd === "next") { cmdNext(opts); }
if (cmd === "doctor") { cmdDoctor(opts); }
if (cmd === "report") { cmdReport(opts); }
console.error("未知子命令：" + cmd);
usage();
process.exit(2);
