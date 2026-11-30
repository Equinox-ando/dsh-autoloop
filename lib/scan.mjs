// autoloop scan：接入前体检（L1 环境与冲突 / L2 技术栈与测试面 / L3 文档标题）。
// 约束：只读。只给"建议 + 证据路径"，不写 01-spec/、不决定 target、不做任何判定。
// scan 命令本身不落盘；autoloop init 会在复制模板前调用它，并把结果写进 .autoloop/scan.json。
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { detectLayout, renderLayout } from "./layout.mjs";
import { DEFAULTS } from "./config.mjs";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "target", "vendor", ".next", "out", "coverage", ".venv", "venv", "__pycache__", ".autoloop"]);
const SKELETON_DIRS = new Set(["01-spec", "02-design", "03-plan", "05-test", "06-evidence", "07-acceptance", "08-delivery", "08-ops", "09-transfer", "10-retire"]);
const ROOT_MD_SKIP = new Set(["agents.md", "status.md", "changelog.md", "license.md", "code_of_conduct.md", "security.md"]);

function exists(p) { try { return fs.existsSync(p); } catch { return false; } }
function readJson(p) { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } }
function readText(p) { try { return fs.readFileSync(p, "utf8"); } catch { return ""; } }

function listFiles(dir, rel, acc, depth, maxDepth, state) {
  if (acc.length > 4000) { state.truncated = true; return acc; }
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const ent of ents) {
    const r = rel ? rel + "/" + ent.name : ent.name;
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      if (depth + 1 > maxDepth) { state.truncated = true; continue; }
      listFiles(path.join(dir, ent.name), r, acc, depth + 1, maxDepth, state);
    } else if (ent.isFile()) acc.push(r);
  }
  return acc;
}

function gitInfo(dir) {
  const r = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: dir, encoding: "utf8" });
  if (r.error || r.status !== 0 || String(r.stdout || "").trim() !== "true") return { repo: false, detail: "不是 git 仓库" };
  const br = spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: dir, encoding: "utf8" });
  const st = spawnSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" });
  const lg = spawnSync("git", ["log", "-1", "--format=%cs"], { cwd: dir, encoding: "utf8" });
  const dirty = String(st.stdout || "").split(/\r?\n/).filter(Boolean).length;
  return { repo: true, branch: String(br.stdout || "").trim() || "?", dirty, lastCommit: String(lg.stdout || "").trim() || "?" };
}

function detectStack(dir, topFiles) {
  const stack = { languages: [], managers: [], locks: [], ci: [], docker: [], manifests: [] };
  const has = (f) => topFiles.includes(f) || exists(path.join(dir, f));
  const add = (arr, v) => { if (v && !arr.includes(v)) arr.push(v); };
  if (has("package.json")) { add(stack.languages, "node"); add(stack.manifests, "package.json"); add(stack.managers, "npm"); }
  if (has("tsconfig.json")) add(stack.languages, "typescript");
  if (has("pnpm-lock.yaml")) { add(stack.locks, "pnpm-lock.yaml"); add(stack.managers, "pnpm"); }
  if (has("yarn.lock")) { add(stack.locks, "yarn.lock"); add(stack.managers, "yarn"); }
  if (has("package-lock.json")) { add(stack.locks, "package-lock.json"); add(stack.managers, "npm"); }
  if (has("bun.lockb") || has("bun.lock")) { add(stack.managers, "bun"); }
  if (has("pyproject.toml")) { add(stack.languages, "python"); add(stack.manifests, "pyproject.toml"); }
  if (has("requirements.txt")) { add(stack.languages, "python"); add(stack.manifests, "requirements.txt"); }
  if (has("Pipfile")) add(stack.manifests, "Pipfile");
  if (has("poetry.lock")) { add(stack.locks, "poetry.lock"); add(stack.managers, "poetry"); }
  if (has("uv.lock")) { add(stack.locks, "uv.lock"); add(stack.managers, "uv"); }
  if (has("go.mod")) { add(stack.languages, "go"); add(stack.manifests, "go.mod"); }
  if (has("go.sum")) add(stack.locks, "go.sum");
  if (has("Cargo.toml")) { add(stack.languages, "rust"); add(stack.manifests, "Cargo.toml"); }
  if (has("Cargo.lock")) add(stack.locks, "Cargo.lock");
  if (has("pom.xml")) { add(stack.languages, "java"); add(stack.manifests, "pom.xml"); add(stack.managers, "maven"); }
  if (has("build.gradle") || has("build.gradle.kts")) { add(stack.languages, "java"); add(stack.managers, "gradle"); }
  if (has("composer.json")) { add(stack.languages, "php"); add(stack.managers, "composer"); }
  if (has("Gemfile")) { add(stack.languages, "ruby"); add(stack.managers, "bundler"); }
  if (has("Dockerfile") || has("docker-compose.yml") || has("compose.yml")) add(stack.docker, "Dockerfile|compose");
  if (exists(path.join(dir, "k8s")) || exists(path.join(dir, "deploy", "k8s"))) add(stack.docker, "k8s/");
  if (exists(path.join(dir, "helm")) || exists(path.join(dir, "charts"))) add(stack.docker, "helm/");
  const wf = path.join(dir, ".github", "workflows");
  try { if (fs.existsSync(wf) && fs.readdirSync(wf).some((f) => /\.ya?ml$/.test(f))) add(stack.ci, ".github/workflows/"); } catch {}
  for (const f of [".gitlab-ci.yml", "Jenkinsfile", "azure-pipelines.yml", ".circleci/config.yml", ".travis.yml"]) if (has(f)) add(stack.ci, f);
  return stack;
}

function detectTests(dir, stack) {
  const out = { frameworks: [], e2e: [], testScript: "" };
  const add = (arr, v) => { if (v && !arr.includes(v)) arr.push(v); };
  const pkg = readJson(path.join(dir, "package.json"));
  if (pkg) {
    const deps = Object.assign({}, pkg.dependencies || {}, pkg.devDependencies || {});
    const names = Object.keys(deps);
    for (const fw of ["vitest", "jest", "mocha", "ava", "tap", "jasmine", "karma", "@playwright/test", "playwright", "cypress", "puppeteer", "webdriverio", "nightwatch"]) {
      if (names.includes(fw)) { add(out.frameworks, fw); if (["@playwright/test", "playwright", "cypress", "puppeteer", "webdriverio", "nightwatch"].includes(fw)) add(out.e2e, fw); }
    }
    const sc = (pkg.scripts || {}).test;
    if (typeof sc === "string") out.testScript = sc;
  }
  const py = (readText(path.join(dir, "pyproject.toml")) + "\n" + readText(path.join(dir, "requirements.txt")));
  if (/pytest/.test(py)) add(out.frameworks, "pytest");
  if (stack.languages.includes("go")) add(out.frameworks, "go test");
  if (stack.languages.includes("rust")) add(out.frameworks, "cargo test");
  for (const d of ["e2e", "tests/e2e", "test/e2e", "cypress", "playwright"]) if (exists(path.join(dir, d))) add(out.e2e, d + "/");
  return out;
}

function mdHeadings(file) {
  const out = [];
  let fence = false;
  for (const raw of readText(file).split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) { fence = !fence; continue; }
    if (fence) continue;
    const m = raw.match(/^#{1,2}\s+(.+)$/);
    if (m) { const t = m[1].replace(/\s+#+\s*$/, "").trim(); if (t) out.push(t); }
  }
  return out;
}

function detectDocs(dir, files, skip, docsDirs) {
  const picked = [];
  for (const rel of files) {
    if (!rel.toLowerCase().endsWith(".md")) continue;
    if (skip && skip.has(rel)) continue;
    const seg = rel.split("/");
    if (seg.length === 1 && rel.toLowerCase() === "readme.md") { picked.push(rel); continue; }
    if (seg.length === 1) { if (!ROOT_MD_SKIP.has(rel.toLowerCase())) picked.push(rel); continue; }
    if (SKELETON_DIRS.has(seg[0])) continue;
    if (docsDirs.includes(seg[0]) || docsDirs.some((d) => rel.startsWith(d.replace(/\/$/, "") + "/"))) picked.push(rel);
  }
  const headings = [];
  const seen = new Set();
  let total = 0;
  for (const rel of picked.slice(0, 60)) {
    const hs = mdHeadings(path.join(dir, rel));
    total += hs.length;
    for (const h of hs) { const k = h.replace(/\s+/g, ""); if (seen.has(k)) continue; seen.add(k); if (headings.length < 40) headings.push(h); }
  }
  return { files: picked.slice(0, 60), headings, headingCount: total };
}

function detectShared(dir, files) {
  const cands = ["package.json", "pnpm-lock.yaml", "package-lock.json", "yarn.lock", "tsconfig.json", "vite.config.ts", "vite.config.js", "next.config.js", "next.config.mjs", "docker-compose.yml", "Makefile", ".github/workflows"];
  const out = [];
  for (const c of cands) {
    if (files.includes(c) || exists(path.join(dir, c))) out.push(c);
    else if (c.endsWith("workflows") && exists(path.join(dir, c))) out.push(c + "/");
  }
  return out;
}

export function collectFiles(dir, cfg = DEFAULTS) {
  const state = { truncated: false };
  const files = listFiles(dir, "", [], 0, cfg.maxDepth, state);
  return { files, truncated: state.truncated };
}

export function detectScan(dir, opts = {}) {
  const cfg = opts.config || DEFAULTS;
  const { files, truncated } = collectFiles(dir, cfg);
  const templateFiles = opts.templateFiles || [];
  const conflicts = [];
  const same = [];
  for (const rel of templateFiles) {
    const p = path.join(dir, rel);
    if (!exists(p)) continue;
    let identical = false;
    const bundled = /^gates\/[^/]+$/.test(rel) && opts.gatesRoot;
    const src = bundled ? path.join(opts.gatesRoot, rel.slice(6)) : (opts.templateRoot ? path.join(opts.templateRoot, rel) : "");
    if (src) { try { identical = fs.readFileSync(p).equals(fs.readFileSync(src)); } catch { identical = false; } }
    if (identical) same.push(rel); else conflicts.push(rel);
  }
  const git = gitInfo(dir);
  const stack = detectStack(dir, files);
  const tests = detectTests(dir, stack);
  const docs = detectDocs(dir, files, new Set(templateFiles || []), cfg.docsDirs);
  const shared = detectShared(dir, files);
  const layout = detectLayout(dir, files, cfg);
  const targetWhy = [];
  if (stack.docker.length) targetWhy.push(stack.docker.join("+") + "（可部署产物）");
  if (stack.ci.length) targetWhy.push(stack.ci.join("+") + "（CI 流水线）");
  const target = targetWhy.length ? "service" : "local";
  const risks = [];
  if (!git.repo) risks.push("G6：不是 git 仓库，证据无法绑 commit");
  risks.push("G4/G6/G7：还没有 05-test/results/，用例结果必须由测试运行器产出");
  if (!tests.e2e.length) risks.push("G5：未发现 e2e 框架，至少要有一条 kind=e2e 的 pass 结果");
  if (!stack.locks.length) risks.push("G8：没有依赖锁文件，依赖不锁定就不可复现");
  if (target === "service") risks.push("G9/G10：target=service 后必须补 08-delivery（VERSION/CHANGELOG/runbook+回滚）与 08-ops（监测五项+恢复演练）");
  const reqHint = docs.headings.length
    ? "按文档 " + docs.headings.length + " 个一级/二级标题分块，建议 " + Math.min(docs.headings.length, 12) + " 条 REQ，每条配 1 条 A1 冒烟验收（存量功能粒度要粗，否则证据债会压垮你）"
    : "先补 00-docs/ 源文档（覆盖率的分母），再定 REQ 粒度";
  return {
    dir,
    at: new Date().toISOString(),
    initialized: exists(path.join(dir, ".autoloop", "gate.json")),
    fileCount: files.length,
    git,
    conflicts,
    same,
    stack,
    tests,
    docs,
    layout,
    config: {
      file: opts.configFile || null,
      docsDirs: cfg.docsDirs,
      sourceRoots: cfg.sourceRoots,
      modulesGlobs: cfg.modulesGlobs,
      testGlobs: cfg.testGlobs,
      maxDepth: cfg.maxDepth,
      truncated,
    },
    suggest: { target, targetWhy, shared, risks, reqHint },
  };
}

export function renderScan(rep) {
  const out = [];
  out.push("autoloop scan：" + rep.dir);
  const cf = rep.config || {};
  out.push("  配置      " + (cf.file ? cf.file.replace(/\\/g, "/") : "默认值（可放 autoloop.config.json 覆盖 sourceRoots/modules.globs/docsDirs/aliases）") + "；文档目录 " + (cf.docsDirs || []).join("/") + "，最大深度 " + (cf.maxDepth ?? "?"));
  out.push("  L1  宿主      " + (rep.git.repo ? "git " + rep.git.branch + "（工作区" + (rep.git.dirty ? "有 " + rep.git.dirty + " 处改动" : "干净") + "，最近提交 " + rep.git.lastCommit + "）" : "不是 git 仓库（G6 无法校验证据 commit）"));
  out.push("      骨架      " + (rep.initialized ? "已初始化（有 .autoloop/gate.json）" : "未初始化（无 .autoloop/）") + "；目录内共 " + rep.fileCount + " 个文件（已跳过 node_modules 等）");
  if (cf.truncated) out.push("      截断      已到深度上限 " + cf.maxDepth + " 或文件数 4000：更深的文件没扫，结论按已扫范围成立（调大 maxDepth 或收窄 sourceRoots）");
  if (rep.conflicts.length) {
    out.push("      冲突      " + rep.conflicts.length + " 个文件与模板同名且内容不同（init 会跳过，不覆盖）：");
    for (const c of rep.conflicts.slice(0, 10)) out.push("                - " + c);
    if (rep.conflicts.length > 10) out.push("                … 另 " + (rep.conflicts.length - 10) + " 个");
  } else if (rep.same && rep.same.length) {
    out.push("      冲突      无（有 " + rep.same.length + " 个文件与模板一致，重复 init 无副作用）");
  } else {
    out.push("      冲突      无（模板文件都不会覆盖现有文件）");
  }
  const langs = rep.stack.languages.length ? rep.stack.languages.join(" + ") : "未识别（没有 package.json/pyproject.toml/go.mod 等）";
  out.push("  L2  栈        " + langs + (rep.stack.managers.length ? "；包管理器 " + rep.stack.managers.join("/") : ""));
  out.push("      依赖锁    " + (rep.stack.locks.length ? rep.stack.locks.join("、") : "无（G8 会红：依赖不锁定不可复现）"));
  out.push("      测试      " + (rep.tests.frameworks.length ? rep.tests.frameworks.join("、") : "未发现测试框架") + (rep.tests.testScript ? "；npm test = " + rep.tests.testScript : ""));
  out.push("      e2e       " + (rep.tests.e2e.length ? rep.tests.e2e.join("、") : "未发现（G5 需要一条 kind=e2e 的证据）"));
  out.push("      CI/部署   " + ([].concat(rep.stack.ci, rep.stack.docker).join("、") || "无"));
  out.push("  L3  文档      " + (rep.docs.files.length ? rep.docs.files.length + " 个 md（" + rep.docs.files.slice(0, 3).join("、") + (rep.docs.files.length > 3 ? " …" : "") + "），一二级标题 " + rep.docs.headingCount + " 个" : "未发现 README.md / docs/ 下的 md"));
  if (rep.docs.headings.length) {
    out.push("      doc-outline 种子（前 " + Math.min(rep.docs.headings.length, 8) + " 行）：");
    for (const h of rep.docs.headings.slice(0, 8)) out.push("                " + h);
    if (rep.docs.headings.length > 8) out.push("                … 共 " + rep.docs.headings.length + " 个标题可入大纲");
  }
  if (rep.layout && rep.layout.modules) for (const line of renderLayout(rep.layout)) out.push(line);
  out.push("  建议");
  out.push("      target    " + rep.suggest.target + (rep.suggest.targetWhy.length ? "（依据: " + rep.suggest.targetWhy.join("；") + "）" : "（未发现 CI/容器等可部署证据）"));
  out.push("      REQ 粒度  " + rep.suggest.reqHint);
  if (rep.suggest.shared.length) out.push("      共享文件  " + rep.suggest.shared.join("、") + "（写进 shared_paths，owner: lead）");
  for (const r of rep.suggest.risks.slice(0, 5)) out.push("      预警      " + r);
  return out;
}

export function saveScan(dir, rep) {
  const d = path.join(dir, ".autoloop");
  fs.mkdirSync(d, { recursive: true });
  const f = path.join(d, "scan.json");
  fs.writeFileSync(f, JSON.stringify(rep, null, 2) + "\n", "utf8");
  return f;
}

export function writeDocOutlineSeed(dir, headings) {
  if (!headings.length) return null;
  const spec = path.join(dir, "01-spec");
  if (!exists(spec)) return null;
  const f = path.join(spec, "doc-outline.seed.txt");
  fs.writeFileSync(f, headings.join("\n") + "\n", "utf8");
  return f;
}
// 代码侧分母的种子：一行一个模块，供人核对后改名 01-spec/code-outline.txt。
// 只写模块目录，不写注释行——注释会被 judge 的 outlineOf 当成大纲条目。
export function writeCodeOutlineSeed(dir, layout) {
  const modules = (layout && Array.isArray(layout.modules)) ? layout.modules : [];
  if (!modules.length) return null;
  const spec = path.join(dir, "01-spec");
  if (!exists(spec)) return null;
  const f = path.join(spec, "code-outline.seed.txt");
  fs.writeFileSync(f, modules.map((m) => m.dir).join("\n") + "\n", "utf8");
  return f;
}

