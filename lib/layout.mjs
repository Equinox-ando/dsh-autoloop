// autoloop L4：从代码结构反推"计划草稿"（模块 -> REQ -> 节点），只写 *.draft.*，永不覆盖正式 spec。
// 约束：规则只能给结构与骨架，判断（模块到底提供什么行为）仍要人/agent 读代码。
import fs from "node:fs";
import path from "node:path";

const NON_MODULE = new Set(["node_modules", ".git", "dist", "build", "target", "vendor", "coverage", "docs", "doc", "test", "tests", "__tests__", "spec", "fixtures", "assets", "public", "static", "scripts", "gates", "templates", "skill", "00-docs", "01-spec", "02-design", "03-plan", "04-src", "05-test", "06-evidence", "07-acceptance", "08-delivery", "08-ops", "09-transfer", "10-retire", ".autoloop", ".github"]);
const SRC_ROOTS = ["src", "lib", "app", "internal", "cmd", "pkg", "packages", "apps", "modules"];
const LANG_BY_EXT = { ".js": "js", ".mjs": "js", ".cjs": "js", ".ts": "ts", ".tsx": "ts", ".jsx": "js", ".py": "py", ".go": "go", ".rs": "rs", ".java": "java", ".rb": "rb", ".php": "php", ".cs": "cs", ".kt": "kt", ".swift": "swift", ".vue": "vue", ".svelte": "svelte" };
const SRC_EXT = new Set(Object.keys(LANG_BY_EXT));

function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }
function readText(p) { try { return fs.readFileSync(p, "utf8"); } catch { return ""; } }

function extOf(p) { const i = p.lastIndexOf("."); return i < 0 ? "" : p.slice(i).toLowerCase(); }

export function detectLayout(dir, files) {
  const roots = SRC_ROOTS.filter((r) => isDir(path.join(dir, r)) && files.some((f) => f.startsWith(r + "/")));
  const sourceRoot = roots[0] || "";
  let modDirs = [];
  if (sourceRoot) {
    try {
      for (const e of fs.readdirSync(path.join(dir, sourceRoot), { withFileTypes: true })) {
        if (!e.isDirectory() || e.name.startsWith(".") || NON_MODULE.has(e.name)) continue;
        modDirs.push(sourceRoot + "/" + e.name);
      }
    } catch { modDirs = []; }
  } else {
    const top = [];
    for (const f of files) {
      const s = f.split("/");
      if (s.length < 2) continue;
      if (s[0].startsWith(".") || NON_MODULE.has(s[0])) continue;
      if (!top.includes(s[0])) top.push(s[0]);
    }
    modDirs = top;
  }
  modDirs = modDirs.filter((m) => files.some((f) => f.startsWith(m + "/") && SRC_EXT.has(extOf(f)))).slice(0, 16);
  const modules = modDirs.map((m) => {
    const mfiles = files.filter((f) => f.startsWith(m + "/"));
    const langs = [];
    for (const f of mfiles) { const l = LANG_BY_EXT[extOf(f)]; if (l && !langs.includes(l)) langs.push(l); }
    const entry = mfiles.find((f) => new RegExp("^" + m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "/(index|main|app|mod|lib|__init__)\\.[a-z]+$").test(f)) || mfiles.find((f) => SRC_EXT.has(extOf(f))) || "";
    const base = m.split("/").pop();
    const tests = files.filter((f) => {
      const isTest = /(^|\/)(tests?|__tests__|spec)\//.test(f) || /\.(test|spec)\.[a-z]+$/i.test(f);
      return isTest && (f.includes("/" + base + "/") || f.includes(base + ".") || f.split("/").pop().indexOf(base) >= 0);
    });
    return { dir: m, name: base, files: mfiles.length, langs, entry, tests };
  });

  const edges = [];
  const findOwner = (p) => {
    let best = "";
    for (const md of modDirs) if (p === md || p.startsWith(md + "/")) { if (md.length > best.length) best = md; }
    return best;
  };
  for (const m of modules) {
    const seen = new Set();
    const srcFiles = files.filter((f) => f.startsWith(m.dir + "/") && SRC_EXT.has(extOf(f))).slice(0, 80);
    for (const f of srcFiles) {
      const txt = readText(path.join(dir, f));
      if (!txt || txt.length > 400000) continue;
      const re = /(?:from\s+|require\(\s*|import\s*\(?\s*)["\x27](\.[^"\x27]+)["\x27]/g;
      let mm;
      while ((mm = re.exec(txt))) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(f), mm[1]));
        const owner = findOwner(target);
        if (!owner || owner === m.dir || seen.has(owner)) continue;
        seen.add(owner);
        edges.push({ from: m.dir, to: owner });
      }
    }
  }
  const cycles = findCycles(modules.map((m) => m.dir), edges);
  const uncovered = modules.filter((m) => !m.tests.length).map((m) => m.dir);
  return { sourceRoot, modules, edges, cycles, uncovered };
}

function findCycles(nodes, edges) {
  const adj = new Map(nodes.map((n) => [n, []]));
  for (const e of edges) if (adj.has(e.from) && adj.has(e.to)) adj.get(e.from).push(e.to);
  const state = new Map();
  const out = [];
  const stack = [];
  const dfs = (n) => {
    state.set(n, 1); stack.push(n);
    for (const t of adj.get(n) || []) {
      if (state.get(t) === 1) { const i = stack.indexOf(t); out.push(stack.slice(i).concat([t]).join(" -> ")); }
      else if (!state.get(t)) dfs(t);
    }
    stack.pop(); state.set(n, 2);
  };
  for (const n of nodes) if (!state.get(n)) dfs(n);
  return out.slice(0, 5);
}

export function renderLayout(lay) {
  const out = [];
  if (!lay.modules.length) {
    out.push("  L4  计划      未识别出模块（没有 src/lib/app 之类源码目录，或目录里没有源码文件）");
    return out;
  }
  out.push("  L4  计划      源码根 " + (lay.sourceRoot || "(仓库根)") + "，模块 " + lay.modules.length + " 个" + (lay.uncovered.length ? "，其中 " + lay.uncovered.length + " 个无测试" : ""));
  for (const m of lay.modules.slice(0, 8)) {
    const ts = m.tests.length ? m.tests.length + " 个测试文件" : "无测试";
    out.push("                " + pad(m.dir, 26) + " " + m.files + " 文件 / " + (m.langs.join("+") || "?") + " / " + ts + (m.entry ? " / 入口 " + m.entry : ""));
  }
  if (lay.modules.length > 8) out.push("                … 另 " + (lay.modules.length - 8) + " 个模块");
  if (lay.edges.length) {
    const shown = lay.edges.slice(0, 8).map((e) => e.from + " -> " + e.to);
    out.push("                模块间引用 " + lay.edges.length + " 条：" + shown.join("，") + (lay.edges.length > 8 ? " …" : ""));
  }
  for (const c of lay.cycles) out.push("                循环引用（需人工拆）：" + c);
  out.push("                可生成草稿：requirement.draft.md（每模块 1 条 REQ）+ plan.draft.yaml（每模块 1 节点）");
  out.push("                注意：草稿的「陈述/验收」故意留 <待填>，判据必须你读代码后写成可判真假的行为断言");
  return out;
}

function pad(s, n) { return s.length >= n ? s : s + " ".repeat(n - s.length); }

export function writeDrafts(dir, lay, headings) {
  if (!lay || !lay.modules.length) return null;
  const specDir = path.join(dir, "01-spec");
  const planDir = path.join(dir, "03-plan");
  if (!isDir(specDir) || !isDir(planDir)) return null;
  const hs = (headings || []).map((h) => h.toLowerCase());
  const req = [];
  req.push("# 需求规格（S1）—— 草稿，不许直接冻结");
  req.push("");
  req.push("frozen: false");
  req.push("req_rev: 1");
  req.push("");
  req.push("<!-- 本文件由 autoloop scan 从代码结构生成，不是正式 spec。");
  req.push("     要生效：把内容并入 01-spec/requirement.md，逐条把 <待填> 改成可判真假的行为断言，再把 frozen 改 true。");
  req.push("     判据来自读代码，不是来自本文件的自述。 -->");
  req.push("");
  const plan = [];
  plan.push("# 任务分解（S2）—— 草稿，不许直接当 plan.yaml");
  plan.push("# 由 autoloop scan 按模块生成：一模块一节点；deps 全部留空，模块间引用只作参考（见文件末尾注释）。");
  plan.push("");
  plan.push("shared_paths:");
  plan.push("  - path: 01-spec/");
  plan.push("    owner: lead");
  plan.push("  - path: 05-test/traceability.csv");
  plan.push("    owner: lead");
  plan.push("");
  plan.push("nodes:");
  lay.modules.forEach((m, i) => {
    const n = i + 1;
    const rid = "REQ-" + String(n).padStart(3, "0");
    const tid = "T-" + String(n).padStart(3, "0");
    const doc = hs.find((h) => m.name && h.includes(m.name.toLowerCase()));
    req.push("### " + rid + " " + m.dir + "（草稿）");
    req.push("- 来源: 代码模块 " + m.dir + "/（" + m.files + " 个文件" + (m.entry ? "，入口 " + m.entry : "") + "）" + (doc ? "；可能相关章节：文档标题含「" + doc + "」" : ""));
    req.push("- 优先级: P1");
    req.push("- 陈述: <待填：模块 " + m.name + " 对外提供什么可判真假的行为？只写行为，不写实现>");
    req.push("- 可判定验收:");
    req.push("  - A1 <待填：一条冒烟断言，例：调用 X 得到 Y，且证据可复现>");
    req.push("- 证据: 06-evidence/" + rid + "/");
    req.push("");
    plan.push("  - id: " + tid);
    plan.push("    req: [" + rid + "]");
    plan.push("    acceptance: [A1]");
    plan.push("    deps: []");
    plan.push("    write_paths:");
    plan.push("      - " + m.dir + "/");
    plan.push("      - 05-test/cases/" + tid + ".md");
    plan.push("");
  });
  if (lay.edges.length) {
    plan.push("# 检测到的模块引用（仅参考，不要直接抄成 deps）：");
    for (const e of lay.edges.slice(0, 20)) plan.push("#   " + e.from + " -> " + e.to);
  }
  const rf = path.join(specDir, "requirement.draft.md");
  const pf = path.join(planDir, "plan.draft.yaml");
  fs.writeFileSync(rf, req.join("\n") + "\n", "utf8");
  fs.writeFileSync(pf, plan.join("\n") + "\n", "utf8");
  return { reqFile: rf, planFile: pf, modules: lay.modules.length };
}