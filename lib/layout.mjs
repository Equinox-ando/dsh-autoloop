// autoloop L4：模块图 + 计划草稿。规则只给结构（谁在哪、谁引用谁），判断（行为是什么）留给人。
import fs from "node:fs";
import path from "node:path";

const SRC_ROOTS = ["src", "lib", "app", "internal", "cmd", "pkg", "packages", "apps", "modules"];
const LANG_BY_EXT = { ".js": "js", ".mjs": "js", ".cjs": "js", ".ts": "ts", ".tsx": "ts", ".jsx": "js", ".py": "py", ".go": "go", ".rs": "rs", ".java": "java", ".rb": "rb", ".php": "php", ".cs": "cs", ".kt": "kt", ".swift": "swift", ".vue": "vue", ".svelte": "svelte" };
const SRC_EXT = new Set(Object.keys(LANG_BY_EXT));
const NON_MODULE = new Set(["node_modules", ".git", "dist", "build", "target", "vendor", "coverage", "docs", "doc", "test", "tests", "__tests__", "spec", "fixtures", "assets", "public", "static", "scripts", "gates", "templates", "skill", "00-docs", "01-spec", "02-design", "03-plan", "04-src", "05-test", "06-evidence", "07-acceptance", "08-delivery", "08-ops", "09-transfer", "10-retire", ".autoloop", ".github"]);

function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }
function extOf(p) { const i = p.lastIndexOf("."); return i < 0 ? "" : p.slice(i).toLowerCase(); }
function readText(p) { try { return fs.readFileSync(p, "utf8"); } catch { return ""; } }

const globCache = new Map();
export function globToRe(g) {
  if (globCache.has(g)) return globCache.get(g);
  let out = "^";
  for (let i = 0; i < g.length; i++) {
    const ch = g[i];
    if (ch === "*" && g[i + 1] === "*") { out += ".*"; i++; if (g[i + 1] === "/") i++; }
    else if (ch === "*") out += "[^/]*";
    else if (ch === "?") out += "[^/]";
    else out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  const re = new RegExp(out + "$");
  globCache.set(g, re);
  return re;
}

function globMatch(g, s) { try { return globToRe(g).test(s); } catch { return false; } }

function allDirs(files) {
  const set = new Set();
  for (const f of files) {
    const segs = f.split("/");
    for (let i = 1; i < segs.length; i++) set.add(segs.slice(0, i).join("/"));
  }
  return [...set];
}

function childrenOf(dir, base) {
  try {
    return fs.readdirSync(path.join(dir, base), { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !NON_MODULE.has(e.name))
      .map((e) => (base ? base + "/" + e.name : e.name));
  } catch { return []; }
}

function ecosystem(dir, files) {
  const has = (f) => files.includes(f) || fs.existsSync(path.join(dir, f));
  if (has("pom.xml") || has("build.gradle") || has("build.gradle.kts")) return "java";
  if (has("go.mod")) return "go";
  if (has("Cargo.toml")) return "rust";
  if (has("pyproject.toml") || has("setup.py") || has("setup.cfg") || has("requirements.txt")) return "python";
  if (has("package.json")) return "node";
  return "";
}

function mavenModules(dir) {
  const out = [];
  const pom = path.join(dir, "pom.xml");
  const txt = readText(pom);
  if (txt) { const re = /<module>([^<]+)<\/module>/g; let m; while ((m = re.exec(txt))) out.push(m[1].trim().replace(/\/$/, "")); }
  if (out.length) return out;
  for (const e of ["modules", "services"]) {
    if (!isDir(path.join(dir, e))) continue;
    for (const d of childrenOf(dir, e)) if (fs.existsSync(path.join(dir, d, "pom.xml"))) out.push(d);
  }
  if (out.length) return out;
  for (const d of childrenOf(dir, "")) if (fs.existsSync(path.join(dir, d, "pom.xml"))) out.push(d);
  return out;
}

function moduleDirs(dir, files, cfg, eco) {
  const has = (f) => files.includes(f) || fs.existsSync(path.join(dir, f));
  const present = (r) => has(r) || files.some((f) => f.startsWith(r + "/"));
  if (cfg.modulesGlobs.length) {
    const dirs = allDirs(files).filter((d) => cfg.modulesGlobs.some((g) => globMatch(g, d)));
    return { dirs: dirs.slice(0, 16), root: cfg.sourceRoots[0] || "(globs)" };
  }
  const explicit = cfg.sourceRoots.filter(present);
  if (explicit.length) {
    const dirs = [];
    for (const r of explicit) for (const d of childrenOf(dir, r)) dirs.push(d);
    return { dirs: dirs.slice(0, 16), root: explicit.join(" + ") };
  }
  if (eco === "java") {
    const mods = mavenModules(dir);
    if (mods.length) return { dirs: mods.slice(0, 16), root: "." };
    if (present("src/main/java")) return { dirs: ["src/main/java"], root: "src/main/java" };
  }
  if (eco === "go") {
    const roots = ["cmd", "internal", "pkg"].filter(present);
    const dirs = [];
    for (const r of roots) for (const d of childrenOf(dir, r)) dirs.push(d);
    if (dirs.length) return { dirs: dirs.slice(0, 16), root: roots.join(" + ") };
  }
  if (eco === "rust" && present("src")) return { dirs: ["src"], root: "src" };
  const defaults = SRC_ROOTS.filter(present);
  if (defaults.length) {
    const dirs = [];
    for (const r of defaults) for (const d of childrenOf(dir, r)) dirs.push(d);
    if (dirs.length) return { dirs: dirs.slice(0, 16), root: defaults.join(" + ") };
  }
  const top = [];
  for (const f of files) {
    const s = f.split("/");
    if (s.length < 2 || s[0].startsWith(".") || NON_MODULE.has(s[0])) continue;
    if (!top.includes(s[0])) top.push(s[0]);
  }
  return { dirs: top.slice(0, 16), root: "(仓库根)" };
}

function testNameBase(f) {
  const base = f.split("/").pop() || f;
  return base.replace(/\.[a-z0-9]+$/i, "").toLowerCase()
    .replace(/^test_/, "").replace(/^test/, "").replace(/_test$/, "").replace(/\.test$/, "").replace(/\.spec$/, "").replace(/test$/, "");
}

function isTestFile(f, cfg) {
  if (cfg.testGlobs.length) return cfg.testGlobs.some((g) => globMatch(g, f));
  return /(^|\/)(tests?|__tests__|spec)\//.test(f) || /\.(test|spec)\.[a-z0-9]+$/i.test(f) || /_test\.[a-z0-9]+$/i.test(f) || /(^|\/)test_[^/]+\.[a-z0-9]+$/i.test(f) || /Test\.java$/.test(f);
}

export function detectLayout(dir, files, cfg) {
  const c = cfg || { sourceRoots: [], modulesGlobs: [], testGlobs: [], docsDirs: [], aliases: {}, exclude: [], maxDepth: 8 };
  const excluded = (f) => (c.exclude || []).some((x) => f === x || f.startsWith(x.replace(/\/$/, "") + "/"));
  const scoped = files.filter((f) => !excluded(f));
  const eco = ecosystem(dir, scoped);
  const md = moduleDirs(dir, scoped, c, eco);
  const modDirs = md.dirs.filter((m) => scoped.some((f) => f.startsWith(m + "/") && SRC_EXT.has(extOf(f))));
  const tests = scoped.filter((f) => isTestFile(f, c));
  const modules = modDirs.map((m) => {
    const mfiles = scoped.filter((f) => f.startsWith(m + "/"));
    const langs = [];
    for (const f of mfiles) { const l = LANG_BY_EXT[extOf(f)]; if (l && !langs.includes(l)) langs.push(l); }
    const esc = m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const entry = mfiles.find((f) => new RegExp("^" + esc + "/(index|main|app|mod|lib|__init__)\.[a-z0-9]+$").test(f)) || mfiles.find((f) => SRC_EXT.has(extOf(f))) || "";
    const base = m.split("/").pop();
    const mine = tests.filter((f) => {
      if (f.startsWith(m + "/")) return true;
      if (modDirs.length === 1 && SRC_EXT.has(extOf(f))) return true;
      return testNameBase(f).includes(base.toLowerCase());
    });
    return { dir: m, name: base, files: mfiles.length, langs, entry, tests: mine };
  });
  const edges = [];
  const findOwner = (p) => { let best = ""; for (const m of modDirs) if (p === m || p.startsWith(m + "/")) { if (m.length > best.length) best = m; } return best; };
  const aliasTo = (spec) => {
    for (const k of Object.keys(c.aliases || {})) {
      const v = c.aliases[k];
      if (spec === k) return v;
      if (spec.startsWith(k + "/")) return v + spec.slice(k.length);
    }
    return "";
  };
  for (const m of modules) {
    const seen = new Set();
    const srcFiles = scoped.filter((f) => f.startsWith(m.dir + "/") && SRC_EXT.has(extOf(f))).slice(0, 120);
    for (const f of srcFiles) {
      const txt = readText(path.join(dir, f));
      if (!txt || txt.length > 400000) continue;
      const re = /(?:from\s+|require\(\s*|import\s*\(?\s*)["\x27]([^"\x27]+)["\x27]/g;
      let mm;
      while ((mm = re.exec(txt))) {
        const spec = mm[1];
        let target = "";
        if (spec.startsWith(".")) target = path.posix.normalize(path.posix.join(path.posix.dirname(f), spec));
        else target = aliasTo(spec);
        if (!target) continue;
        const owner = findOwner(target);
        if (!owner || owner === m.dir || seen.has(owner)) continue;
        seen.add(owner);
        edges.push({ from: m.dir, to: owner });
      }
    }
  }
  const cycles = findCycles(modules.map((m) => m.dir), edges);
  const uncovered = modules.filter((m) => !m.tests.length).map((m) => m.dir);
  return { ecosystem: eco, sourceRoot: md.root, modules, edges, cycles, uncovered, testCount: tests.length };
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

function pad(s, n) { return s.length >= n ? s : s + " ".repeat(n - s.length); }

export function renderLayout(lay) {
  const out = [];
  if (!lay.modules.length) {
    out.push("  L4  计划      未识别出模块（可用 autoloop.config.json 的 sourceRoots / modules.globs 指定）");
    return out;
  }
  out.push("  L4  计划      生态 " + (lay.ecosystem || "未识别") + "，模块根 " + lay.sourceRoot + "，模块 " + lay.modules.length + " 个" + (lay.uncovered.length ? "，其中 " + lay.uncovered.length + " 个无测试" : ""));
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