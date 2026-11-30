// 读码任务书：把 scan 的事实（目录/文件/行数/入口/测试）写成“该读哪些文件”的清单。
// 这里不产生任何语义结论：模块职责、行为断言必须由读码者写，且标明依据。
import fs from "node:fs";
import path from "node:path";

const LANG_BY_EXT = { ".js": "js", ".mjs": "js", ".cjs": "js", ".ts": "ts", ".tsx": "ts", ".jsx": "ts", ".py": "py", ".go": "go", ".rs": "rs", ".java": "java", ".rb": "rb", ".php": "php", ".cs": "cs", ".kt": "kt", ".swift": "swift", ".vue": "vue", ".svelte": "svelte" };
const SRC_EXT = new Set(Object.keys(LANG_BY_EXT));
export const LIMITS = { filesPerModule: 120, maxFileBytes: 400000, modules: 16, filesInPrompt: 60, charsPerPrompt: 24000 };

function extOf(p) { const i = p.lastIndexOf("."); return i < 0 ? "" : p.slice(i).toLowerCase(); }
function statSize(p) { try { return fs.statSync(p).size; } catch { return 0; } }
function lineCount(p) { try { const t = fs.readFileSync(p, "utf8"); return t ? t.split("\n").length : 0; } catch { return 0; } }

export function readListPath(dir) { return path.join(dir, ".autoloop", "read-list.json"); }

export function buildReadList(dir, rep, files, mode) {
  const lay = rep.layout || { modules: [], edges: [] };
  const modules = [];
  for (const m of (lay.modules || []).slice(0, LIMITS.modules)) {
    const mine = files.filter((f) => f.startsWith(m.dir + "/") && SRC_EXT.has(extOf(f)));
    const picked = [];
    let truncated = false;
    for (const f of mine) {
      if (picked.length >= LIMITS.filesPerModule) { truncated = true; break; }
      const size = statSize(path.join(dir, f));
      if (!size || size > LIMITS.maxFileBytes) { truncated = true; continue; }
      picked.push({ path: f, lines: lineCount(path.join(dir, f)), bytes: size, entry: f === m.entry, lang: LANG_BY_EXT[extOf(f)] || "" });
    }
    modules.push({ dir: m.dir, name: m.name, langs: m.langs, entry: m.entry, tests: m.tests, files: picked, fileCount: mine.length, truncated });
  }
  return {
    version: 1,
    at: new Date().toISOString(),
    root: dir.replace(/\\/g, "/"),
    mode,
    modules,
    edges: lay.edges || [],
    docs: { files: (rep.docs && rep.docs.files) || [], headings: (rep.docs && rep.docs.headings) || [] },
    limits: LIMITS,
    truncated: !!(rep.config && rep.config.truncated),
    instructions: "每条 REQ 写 - 依据: code:<path>#Lx-Ly（或 doc:<文档章节>）；读完后写 01-spec/code-read.md：模块 -> 读过的文件 -> 结论 -> 不确定项。不确定就写不确定，不许编。",
  };
}

export function writeReadList(dir, rl) {
  const d = path.join(dir, ".autoloop");
  fs.mkdirSync(d, { recursive: true });
  const f = readListPath(dir);
  fs.writeFileSync(f, JSON.stringify(rl, null, 2) + "\n", "utf8");
  return f;
}

export function readListSummary(rl) {
  const files = rl.modules.reduce((a, m) => a + m.files.length, 0);
  const trunc = rl.modules.filter((m) => m.truncated).length;
  return rl.modules.length + " 个模块 / " + files + " 个文件（上限 " + LIMITS.filesPerModule + "/模块）" + (trunc ? "，" + trunc + " 个模块被截断" : "") + (rl.truncated ? "；目录扫描已到深度上限" : "");
}

function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }

export function writeCodeMapDraft(dir, rl) {
  if (!isDir(path.join(dir, "01-spec"))) return null;
  const out = [];
  out.push("# 代码地图（scan 自动生成，勿直接当结论）");
  out.push("");
  out.push("- 生成时间: " + rl.at);
  out.push("- 根目录: " + rl.root);
  out.push("- 读码模式: " + rl.mode + (rl.mode === "brief" ? "（任务书已生成，S1 由读码代理逐文件读）" : "（scan 阶段已调用外部 runner，产物是草稿）"));
  out.push("- 事实来源: 目录遍历 + 文件名 + 行数；模块划分与引用边是启发式，可能漏");
  out.push("");
  out.push("## 模块");
  out.push("");
  out.push("| 模块 | 语言 | 文件数 | 入口 | 测试文件 | 已列待读 |");
  out.push("| --- | --- | --- | --- | --- | --- |");
  for (const m of rl.modules) out.push("| " + m.dir + " | " + ((m.langs || []).join("+") || "?") + " | " + m.fileCount + " | " + (m.entry || "—") + " | " + ((m.tests || []).length ? (m.tests || []).length : "0") + " | " + m.files.length + (m.truncated ? "（截断）" : "") + " |");
  if (!rl.modules.length) out.push("| （未识别出模块） | — | — | — | — | — |");
  out.push("");
  out.push("## 引用边（启发式，只解析相对路径与 aliases）");
  out.push("");
  if (!rl.edges.length) out.push("（未解析到边：包名导入、全限定名、未配置的别名都解析不到）");
  for (const e of rl.edges) out.push("- " + e.from + " -> " + e.to);
  out.push("");
  out.push("## 待读清单（每模块前 8 个文件；完整清单在 .autoloop/read-list.json）");
  out.push("");
  for (const m of rl.modules) {
    out.push("### " + m.dir);
    out.push("");
    for (const f of m.files.slice(0, 8)) out.push("- [ ] " + f.path + "（" + f.lines + " 行" + (f.entry ? "，入口" : "") + "）");
    if (m.files.length > 8) out.push("- … 另 " + (m.files.length - 8) + " 个文件");
    out.push("");
  }
  out.push("## 不确定项（读码后补，必须写清楚没读什么）");
  out.push("");
  out.push("- （读码后补）");
  const f = path.join(dir, "01-spec", "code-map.draft.md");
  fs.writeFileSync(f, out.join("\n") + "\n", "utf8");
  return f;
}
