// 原生读码工具：把 scan 问出来的事实（目录/文件/行数/入口/测试）做成 DSH 模型可直接调用的工具。
// 这些工具只搬运事实与落盘文本，不产生任何 pass/fail：判定仍然只发生在 gates/gate.sh 与 gates/judge.mjs。
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { collectFiles, detectScan, renderScan, saveScan } from "./scan.mjs";
import { loadConfig } from "./config.mjs";
import { buildReadList, readListPath, readListSummary, writeCodeMapDraft, writeReadList } from "./readlist.mjs";
import { adoptFor, renderAdopt, writeAdopt } from "./adopt.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(HERE, "..");
const TEMPLATES = path.join(PKG_ROOT, "templates");
const GATES = path.join(PKG_ROOT, "gates");
const BUNDLED_GATES = ["gate.sh", "judge.mjs"];

function walk(dir, rel, acc) {
  let entries = [];
  try { entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch (e) { return acc; }
  for (const e of entries) {
    const next = rel ? rel + "/" + e.name : e.name;
    if (e.isDirectory()) walk(dir, next, acc);
    else acc.push(next);
  }
  return acc;
}

function templateFiles() {
  const files = fs.existsSync(TEMPLATES) ? walk(TEMPLATES, "", []) : [];
  return files.concat(BUNDLED_GATES.map(function (n) { return "gates/" + n; }));
}

function scanFor(dir) {
  const info = loadConfig(dir, {});
  const rep = detectScan(dir, { templateFiles: templateFiles(), templateRoot: TEMPLATES, gatesRoot: GATES, config: info.config, configFile: info.file });
  return { info: info, rep: rep };
}

function text(value) { return [{ type: "text", text: value }]; }
function posix(p) { return String(p || "").split("\\").join("/"); }

async function sessionCwd(ctx, exec) {
  const wd = ctx && typeof ctx.get === "function" ? ctx.get("workingDirectory") : undefined;
  if (wd && exec && exec.agent) {
    try { const v = await wd.ensure(exec.agent, exec.signal); if (v) return v; } catch (e) {}
    try { const v = exec.agent.session ? wd.get(exec.agent.session) : undefined; if (v) return v; } catch (e) {}
  }
  return process.cwd();
}

async function resolveDir(ctx, exec, dir) {
  const base = await sessionCwd(ctx, exec);
  return dir ? path.resolve(base, dir) : path.resolve(base);
}

const NL = String.fromCharCode(10);
const READ_CODE_INSTRUCTIONS = [
  "读码要求（工具只给事实，语义结论由你写）：",
  "1. 逐个模块把文件真的读一遍（read/grep 都行），不许按文件名猜职责。",
  "2. 每读完一个模块，在 01-spec/code-read.md 里写：模块 -> 读过的文件 -> 职责与可判真假的行为断言 -> 不确定项。",
  "3. 每条 REQ 都要能指到依据：- 依据: code:<path>#Lx-Ly（或 doc:<章节>）。指不到就别写这条 REQ。",
  "4. 不确定就写不确定；写没读到、无法判定是合格答案，编造不是。",
  "5. 读完调用 autoloop_write_code_read 提交全文；它只检查覆盖与长度，不判对错。",
].join(NL);
function renderModules(rl, dir) {
  const lines = [];
  lines.push("读码任务书：" + posix(dir));
  lines.push("模块 " + rl.modules.length + " 个；" + readListSummary(rl));
  lines.push("完整清单：" + posix(readListPath(dir)));
  lines.push("");
  for (const m of rl.modules) {
    lines.push("## " + m.dir + "（" + m.files.length + "/" + m.fileCount + " 个文件" + (m.truncated ? "，已截断" : "") + "）");
    if (m.entry) lines.push("入口：" + m.entry);
    if (m.tests && m.tests.length) lines.push("测试：" + m.tests.slice(0, 12).join("、"));
    for (const f of m.files.slice(0, 15)) lines.push("  " + f.path + "  [" + f.lines + " 行]");
    if (m.files.length > 15) lines.push("  …还有 " + (m.files.length - 15) + " 个文件（见 read-list.json）");
    lines.push("");
  }
  lines.push(READ_CODE_INSTRUCTIONS);
  return lines.join("\n");
}

export function createAutoloopTools(ctx) {
  return [
    {
      name: "autoloop_scan",
      description: "Run the dsh-autoloop pre-adoption scan on a repository: git state, template conflicts, stack, test frameworks, doc headings, module layout, suggested target. Read-only unless write=true (saves .autoloop/scan.json). Use before init or when deciding REQ granularity.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          dir: { type: "string", description: "Repository root; relative to the session cwd, default the session cwd." },
          write: { type: "boolean", description: "Save the report to .autoloop/scan.json; default false." }
        }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            dir: { type: "string" },
            report: { type: "string" },
            target: { type: "string" },
            fileCount: { type: "integer" },
            moduleCount: { type: "integer" },
            docHeadings: { type: "integer" },
            conflicts: { type: "array", items: { type: "string" } },
            written: { type: "string" }
          },
          required: ["dir", "report", "target", "fileCount", "moduleCount", "docHeadings", "conflicts", "written"]
        },
        render: function (_args, value) { return text(value.report); }
      },
      async execute(args, exec) {
        const dir = await resolveDir(ctx, exec, args.dir);
        const scanned = scanFor(dir);
        const rep = scanned.rep;
        const written = args.write ? posix(saveScan(dir, rep)) : "";
        const body = renderScan(rep).join("\n")
          + (scanned.info.warnings.length ? "\n配置：" + scanned.info.warnings.join("；") : "")
          + (written ? "\n已写入：" + written : "");
        return {
          dir: posix(dir), report: body, target: rep.suggest.target,
          fileCount: rep.fileCount, moduleCount: (rep.layout.modules || []).length,
          docHeadings: (rep.docs.headings || []).length,
          conflicts: rep.conflicts.slice(0, 40), written: written
        };
      }
    },
    {
      name: "autoloop_read_code",
      description: "Build the code-reading assignment: writes .autoloop/read-list.json and 01-spec/code-map.draft.md, then returns every module with its files and line counts. Call at S1 before reading any source, read the listed files, then submit with autoloop_write_code_read.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          dir: { type: "string", description: "Repository root; relative to the session cwd, default the session cwd." }
        }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            dir: { type: "string" },
            task: { type: "string" },
            modules: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  dir: { type: "string" },
                  name: { type: "string" },
                  entry: { type: "string" },
                  fileCount: { type: "integer" },
                  files: {
                    type: "array",
                    items: {
                      type: "object",
                      additionalProperties: false,
                      properties: { path: { type: "string" }, lines: { type: "integer" } },
                      required: ["path", "lines"]
                    }
                  }
                },
                required: ["dir", "name", "entry", "fileCount", "files"]
              }
            },
            readList: { type: "string" },
            codeMap: { type: "string" },
            truncated: { type: "boolean" }
          },
          required: ["dir", "task", "modules", "readList", "codeMap", "truncated"]
        },
        render: function (_args, value) { return text(value.task); }
      },
      async execute(args, exec) {
        const dir = await resolveDir(ctx, exec, args.dir);
        const scanned = scanFor(dir);
        const files = collectFiles(dir, scanned.info.config).files;
        const rl = buildReadList(dir, scanned.rep, files, "native");
        const rlFile = writeReadList(dir, rl);
        const map = writeCodeMapDraft(dir, rl);
        const modules = rl.modules.map(function (m) {
          return {
            dir: m.dir,
            name: m.name,
            entry: m.entry || "",
            fileCount: m.fileCount,
            files: m.files.slice(0, 40).map(function (f) { return { path: f.path, lines: f.lines }; })
          };
        });
        return {
          dir: posix(dir),
          task: renderModules(rl, dir),
          modules: modules,
          readList: posix(rlFile),
          codeMap: posix(map || ""),
          truncated: !!rl.truncated
        };
      }
    },
    {
      name: "autoloop_write_code_read",
      description: "Submit the code-reading record. Validates that 01-spec/code-read.md mentions every module in .autoloop/read-list.json and is not empty, then writes it plus .autoloop/code-read.json. It checks coverage and facts only, never whether the understanding is right; on failure nothing is written.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          dir: { type: "string", description: "Repository root; relative to the session cwd, default the session cwd." },
          markdown: { type: "string", description: "Complete 01-spec/code-read.md content: per module the files read, responsibilities, testable behavior claims, uncertainties, plus the basis (code:<path>#Lx-Ly) behind each requirement." }
        },
        required: ["markdown"]
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            ok: { type: "boolean" },
            written: { type: "string" },
            modules: { type: "integer" },
            missing: { type: "array", items: { type: "string" } },
            chars: { type: "integer" },
            message: { type: "string" }
          },
          required: ["ok", "written", "modules", "missing", "chars", "message"]
        },
        render: function (_args, value) { return text(value.message); }
      },
      async execute(args, exec) {
        const dir = await resolveDir(ctx, exec, args.dir);
        const markdown = String(args.markdown || "");
        const chars = markdown.trim().length;
        let rl = null;
        try { rl = JSON.parse(fs.readFileSync(readListPath(dir), "utf8")); } catch (e) { rl = null; }
        if (!rl || !Array.isArray(rl.modules) || !rl.modules.length) {
          const scanned = scanFor(dir);
          const files = collectFiles(dir, scanned.info.config).files;
          rl = buildReadList(dir, scanned.rep, files, "native");
          writeReadList(dir, rl);
          writeCodeMapDraft(dir, rl);
        }
        const modules = rl.modules.length;
        const missing = rl.modules
          .filter(function (m) { return !markdown.includes(m.dir) && !markdown.includes(m.name); })
          .map(function (m) { return m.dir; });
        if (!chars) {
          return { ok: false, written: "", modules: modules, missing: missing, chars: 0, message: "markdown 为空：读码记录必须写每个模块读了哪些文件与结论，不写就不算读过。" };
        }
        if (chars < 200) {
          return { ok: false, written: "", modules: modules, missing: missing, chars: chars, message: "markdown 只有 " + chars + " 字，太短，不足以记录 " + modules + " 个模块的读码结论。" };
        }
        if (missing.length) {
          return { ok: false, written: "", modules: modules, missing: missing, chars: chars, message: "没有写这些模块的读码记录（没写就是没读，不能当成读过）：" + missing.join("、") + "。补上后重新提交。" };
        }
        const specDir = path.join(dir, "01-spec");
        fs.mkdirSync(specDir, { recursive: true });
        const target = path.join(specDir, "code-read.md");
        fs.writeFileSync(target, markdown.endsWith("\n") ? markdown : markdown + "\n");
        const stateDir = path.join(dir, ".autoloop");
        fs.mkdirSync(stateDir, { recursive: true });
        fs.writeFileSync(path.join(stateDir, "code-read.json"), JSON.stringify({
          version: 1,
          at: new Date().toISOString(),
          mode: "native",
          modules: rl.modules.map(function (m) { return m.dir; }),
          chars: chars
        }, null, 2) + "\n");
        return {
          ok: true, written: posix(target), modules: modules, missing: [], chars: chars,
          message: "已写入 01-spec/code-read.md（" + chars + " 字，覆盖 " + modules + " 个模块）。覆盖不等于理解正确：结论对不对仍由 G1/G3 与人工复核看。"
        };
      }
    },
    {
      name: "autoloop_gate",
      description: "Run one machine gate (gates/gate.sh G0..G11) inside the repository and return its process exit code plus the JSON detail line. Exit code is the verdict: 0 pass, 1 fail, 2 cannot judge (project side missing), 3 not applicable. Never infer a verdict from reading the code yourself.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          dir: { type: "string", description: "Repository root; relative to the session cwd, default the session cwd." },
          gate: { type: "string", enum: ["G0", "G1", "G2", "G3", "G4", "G5", "G6", "G7", "G8", "G9", "G10", "G11"], description: "Gate id." },
          node: { type: "string", description: "Node id for G4; ignored by other gates." }
        },
        required: ["gate"]
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            exitCode: { type: "integer" },
            verdict: { type: "string" },
            detail: { type: "string" },
            output: { type: "string" }
          },
          required: ["exitCode", "verdict", "detail", "output"]
        },
        render: function (_args, value) {
          const head = value.verdict + "（exit " + value.exitCode + "）" + (value.detail ? "：" + value.detail : "");
          return text(value.output ? head + "\n" + value.output : head);
        }
      },
      async execute(args, exec) {
        const dir = await resolveDir(ctx, exec, args.dir);
        const gateFile = path.join(dir, "gates", "gate.sh");
        if (!fs.existsSync(gateFile)) {
          return { exitCode: -1, verdict: "ERROR", detail: "找不到 " + posix(gateFile) + "：这个目录还不是 autoloop 骨架", output: "" };
        }
        const argv = ["gates/gate.sh", String(args.gate || "")];
        if (args.node) argv.push("--node", String(args.node));
        const r = spawnSync("bash", argv, { cwd: dir, encoding: "utf8", timeout: 600000, maxBuffer: 16 * 1024 * 1024 });
        const out = String(r.stdout || "") + String(r.stderr || "");
        const rc = r.status === null ? -1 : r.status;
        const verdict = rc === 0 ? "PASS" : rc === 1 ? "FAIL" : rc === 2 ? "SKIP" : rc === 3 ? "N/A" : "ERROR";
        let detail = "";
        for (const line of out.split("\n")) {
          const s = line.trim();
          if (!s.startsWith("{")) continue;
          try { const j = JSON.parse(s); detail = String(j.detail || j.skipped || ""); break; } catch (e) { continue; }
        }
        if (!detail && r.error) detail = String(r.error.message || r.error);
        if (!detail) detail = verdict;
        return { exitCode: rc, verdict: verdict, detail: detail, output: out.slice(-6000) };
      }
    },
    {
      name: "autoloop_adopt",
      description: "Classify the adoption scenario from repository assets plus declared intent (greenfield / extend / bugfix / test-only): S1 docs-only, S2 docs+test docs, S3 docs+code, S4 code-only, S5 extending an existing system, S6 bugfix, S7 test-only finish. Returns the scenario, suggested provenance, missing artifacts and next commands. It is advice, never a verdict; read-only unless write=true (saves .autoloop/adopt.json).",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          dir: { type: "string", description: "Repository root; relative to the session cwd, default the session cwd." },
          intent: { type: "string", enum: ["greenfield", "extend", "bugfix", "test-only"], description: "What this engagement is for; overrides - intent: in 01-spec/brief.md." },
          write: { type: "boolean", description: "Save the classification to .autoloop/adopt.json; default false." }
        }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            scenario: { type: "string" },
            label: { type: "string" },
            intent: { type: "string" },
            suggestedProvenance: { type: "string" },
            briefProvenance: { type: "string" },
            missing: { type: "array", items: { type: "string" } },
            warnings: { type: "array", items: { type: "string" } },
            report: { type: "string" },
            written: { type: "string" }
          },
          required: ["scenario", "label", "intent", "suggestedProvenance", "briefProvenance", "missing", "warnings", "report", "written"]
        },
        render: function (_args, value) { return text(value.report); }
      },
      async execute(args, exec) {
        const dir = await resolveDir(ctx, exec, args.dir);
        const scanned = scanFor(dir);
        const res = adoptFor(dir, scanned.rep, { intent: args.intent ? String(args.intent) : null });
        const written = args.write ? posix(writeAdopt(dir, res)) : "";
        const body = renderAdopt(res).join(NL) + (written ? NL + "已写入：" + written : "");
        return {
          scenario: res.scenario, label: res.label, intent: res.intent || "",
          suggestedProvenance: res.suggestedProvenance, briefProvenance: res.briefProvenance || "",
          missing: res.missing, warnings: res.warnings, report: body, written: written
        };
      }
    }
  ];
  }

export function registerAutoloopTools(ctx) {
  const disposers = [];
  for (const tool of createAutoloopTools(ctx)) {
    try {
      disposers.push(ctx.tools.register(tool));
    } catch (error) {
      console.warn("[autoloop] 工具注册失败 " + tool.name + "：" + String(error && error.message ? error.message : error));
    }
  }
  const disposeAutoloopTools = function disposeAutoloopTools() {
    for (const dispose of disposers) { try { dispose(); } catch (error) { /* 已卸载 */ } }
  };
  disposeAutoloopTools.count = disposers.length;
  return disposeAutoloopTools;
}
