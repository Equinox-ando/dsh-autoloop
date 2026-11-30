// autoloop adopt：接入场景分类器（只读）。
// 它只把「仓库里有什么」翻译成建议：场景编号、建议 provenance、缺件清单、下一步命令。
// 任何 pass/fail 都不在这里产生——判定只来自 gates/gate.sh 与 gates/judge.mjs 的退出码。
// 设计约束：不改盘（--write 只写 .autoloop/adopt.json），不要求门禁依赖分类结果。
import fs from "node:fs";
import path from "node:path";

const INTENTS = ["greenfield", "extend", "bugfix", "test-only"];

function readText(p) { try { return fs.readFileSync(p, "utf8"); } catch { return ""; } }
function isFile(p) { try { return fs.statSync(p).isFile(); } catch { return false; } }
function nonEmpty(p) { return readText(p).trim().length > 0; }
function listFiles(dir, re) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && (!re || re.test(e.name)))
      .map((e) => path.join(dir, e.name));
  } catch { return []; }
}

function briefField(dir, key) {
  const re = new RegExp("^-\\s*" + key + ":\\s*([A-Za-z][A-Za-z-]*)", "m");
  const m = readText(path.join(dir, "01-spec", "brief.md")).match(re);
  return m ? m[1] : null;
}

const LABELS = {
  S1: "只有需求文档（绿地）",
  S2: "有文档与用例文档，还没有代码",
  S3: "已有文档与代码（既有系统）",
  S4: "只有代码，没有文档",
  S5: "存量系统上增加或修改功能",
  S6: "修项目缺陷（先红后绿）",
  S7: "项目基本完成，只补测试与证据",
  S0: "还没有可分层的资产（先放源文档或铺骨架）"
};

const REQUIRED = {
  S0: [],
  S1: ["docs", "01-spec/doc-outline.txt", "01-spec/doc-map.md", "01-spec/requirement.md", "03-plan/plan.yaml"],
  S2: ["docs", "01-spec/doc-outline.txt", "01-spec/doc-map.md", "01-spec/requirement.md", "03-plan/plan.yaml", "05-test/cases/", "05-test/results/", "06-evidence/"],
  S3: ["01-spec/doc-outline.txt", "01-spec/code-outline.txt", "01-spec/code-read.md", "01-spec/doc-map.md", "01-spec/requirement.md", "03-plan/plan.yaml"],
  S4: ["01-spec/code-outline.txt", "01-spec/code-read.md", "01-spec/doc-map.md", "01-spec/requirement.md", "03-plan/plan.yaml"],
  S5: ["01-spec/doc-outline.txt", "01-spec/code-outline.txt", "01-spec/code-read.md", "01-spec/doc-map.md", "01-spec/requirement.md", "03-plan/plan.yaml", "01-spec/changes/"],
  S6: ["01-spec/doc-outline.txt", "01-spec/code-outline.txt", "01-spec/code-read.md", "01-spec/doc-map.md", "01-spec/requirement.md", "03-plan/plan.yaml", "05-test/defects.csv"],
  S7: ["01-spec/code-outline.txt", "01-spec/code-read.md", "01-spec/doc-map.md", "01-spec/requirement.md", "03-plan/plan.yaml", "05-test/cases/", "05-test/results/", "06-evidence/"]
};

const ADVICE = {
  S1: ["00-docs 里放真文档（模板 README.md 不算），doc-outline.seed.txt 核对后改名 doc-outline.txt", "需求条目化后才跑 G1：P0 未决必须清零，<待填> 不许留"],
  S2: ["没有代码时 results 必须来自测试脚本的真实运行；设计文档不能当失败/通过证据", "用例作者要与实现者不同标识（G4 会拦自写自证）"],
  S3: ["provenance 建议 mixed：文档大纲与代码大纲都要在 doc-map 里映射到 REQ", "存量模块先 autoloop scan --write 生成 code-outline.seed.txt，核对后改名"],
  S4: ["code-outline.txt 一行一个模块；autoloop scan --write 会生成 code-outline.seed.txt 供核对", "每条 REQ 必须带 依据: code:<path>#Lx-Ly，G1 会检查文件真存在"],
  S5: ["改需求走 01-spec/changes/CR-<n>.md：批准人 != 发起人，2..req_rev 每版都要有 CR，受影响条目加 - rev: N", "plan 节点的 write_paths 写存量路径（只判归属与冲突，不检查文件是否存在）"],
  S6: ["defects.csv 10 列；blocker/major 的 fail_commit 必须是 fixed_commit 的祖先，失败证据文件要真实存在", "回归用例必须有 pass 结果，否则 G6 红"],
  S7: ["补测试前先把既有行为写成 REQ（依据: code:...），否则覆盖率没有分母", "G7 baseline 只锁用例集合，不等于既有行为没退化"],
  S0: ["先放 00-docs 源文档（provenance=doc）或指向代码（provenance=code），再 autoloop adopt 重新分类"]
};

function assetsOf(dir, rep) {
  const docs00 = listFiles(path.join(dir, "00-docs"), /\.(md|txt|docx?|pdf)$/i)
    .filter((f) => !/^README\.md$/i.test(path.basename(f)));
  const modules = (rep.layout && Array.isArray(rep.layout.modules)) ? rep.layout.modules : [];
  const sourceFiles = modules.reduce((a, m) => a + (Number(m.files) || 0), 0);
  const results = listFiles(path.join(dir, "05-test", "results"), /\.json$/).length;
  const cases = listFiles(path.join(dir, "05-test", "cases"), /\.md$/).length;
  const defectLines = readText(path.join(dir, "05-test", "defects.csv"))
    .split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith("#")).length;
  const crs = listFiles(path.join(dir, "01-spec", "changes"), /\.md$/i)
    .filter((f) => !/README|example/i.test(path.basename(f))).length;
  const reqText = readText(path.join(dir, "01-spec", "requirement.md"));
  return {
    docs: (rep.docs.files || []).length,
    docHeadings: (rep.docs.headings || []).length,
    docsIn00: docs00.length,
    modules: modules.length,
    sourceFiles: sourceFiles,
    langs: (rep.stack.languages || []),
    frameworks: (rep.tests.frameworks || []),
    results: results,
    cases: cases,
    defects: defectLines > 0 ? defectLines - 1 : 0,
    crs: crs,
    requirement: isFile(path.join(dir, "01-spec", "requirement.md")),
    frozen: /^frozen:\s*true/m.test(reqText),
    plan: isFile(path.join(dir, "03-plan", "plan.yaml")),
    evidence: isFile(path.join(dir, "06-evidence", "README.md")) || listFiles(path.join(dir, "06-evidence"), null).length > 0,
    initialized: !!rep.initialized,
    git: !!(rep.git && rep.git.repo)
  };
}

function pickScenario(a, intent) {
  const code = a.modules > 0 || a.sourceFiles > 0;
  const docs = a.docs > 0;
  if (intent === "bugfix") return code ? "S6" : "S0";
  if (intent === "test-only") return code ? "S7" : (docs ? "S2" : "S0");
  if (intent === "extend") return code ? (docs ? "S5" : "S4") : "S0";
  if (intent === "greenfield") return docs ? "S1" : (code ? "S4" : "S0");
  if (code && docs) return "S3";
  if (code) return "S4";
  if (docs) return "S1";
  return "S0";
}

export function adoptFor(dir, rep, opts = {}) {
  const a = assetsOf(dir, rep);
  const briefIntent = briefField(dir, "intent");
  const intentFrom = opts.intent && INTENTS.includes(opts.intent) ? "cli" : (INTENTS.includes(briefIntent) ? "brief" : null);
  const intent = intentFrom === "cli" ? opts.intent : (intentFrom === "brief" ? briefIntent : null);
  const scenario = pickScenario(a, intent);
  const hasCode = a.modules > 0 || a.sourceFiles > 0;
  const suggestedProvenance = hasCode ? (a.docs > 0 ? "mixed" : "code") : "doc";
  const briefProvenance = briefField(dir, "provenance");
  const target = briefField(dir, "target") || "local";
  const checks = {
    "docs": () => a.docsIn00 > 0,
    "01-spec/doc-outline.txt": () => nonEmpty(path.join(dir, "01-spec", "doc-outline.txt")),
    "01-spec/code-outline.txt": () => nonEmpty(path.join(dir, "01-spec", "code-outline.txt")),
    "01-spec/code-read.md": () => nonEmpty(path.join(dir, "01-spec", "code-read.md")),
    "01-spec/doc-map.md": () => nonEmpty(path.join(dir, "01-spec", "doc-map.md")),
    "01-spec/requirement.md": () => a.requirement,
    "03-plan/plan.yaml": () => a.plan,
    "05-test/cases/": () => a.cases > 0,
    "05-test/results/": () => a.results > 0,
    "06-evidence/": () => a.evidence,
    "05-test/defects.csv": () => a.defects > 0,
    "01-spec/changes/": () => a.crs > 0
  };
  let required = (REQUIRED[scenario] || []).slice();
  if (suggestedProvenance === "code") required = required.filter((k) => k !== "docs" && k !== "01-spec/doc-outline.txt");
  else if (suggestedProvenance === "doc") required = required.filter((k) => k !== "01-spec/code-outline.txt" && k !== "01-spec/code-read.md");
  const missing = required.filter((k) => !checks[k]());
  const warnings = [];
  if (briefProvenance && briefProvenance !== suggestedProvenance) {
    warnings.push("brief.md 写 provenance=" + briefProvenance + "，资产更像 " + suggestedProvenance + "（不阻断；分母选错会让 G1 查错对象）");
  }
  if (!a.git) warnings.push("不是 git 仓库：G6 无法校验证据 commit");
  if (a.results > 0 && !a.frameworks.length) warnings.push("有 results 但没识别到测试框架：结果可能是手写的，不是真跑出来的");
  if (!intent) warnings.push("intent 未声明，按资产推断；在 01-spec/brief.md 写 - intent: greenfield|extend|bugfix|test-only 可指定");
  if (scenario === "S0") warnings.push("既没有 00-docs 真文档也没有可识别源码：先补资产再分类");
  const next = [];
  if (!a.initialized) next.push({ cmd: "autoloop init", why: "还没有 .autoloop/gate.json：先铺骨架" });
  if (missing.length) next.push({ cmd: "autoloop gate G0", why: "缺 " + missing.length + " 件交底产物；G0 会指出第一件" });
  else next.push({ cmd: "autoloop gate G0", why: "交底产物齐，跑门确认" });
  if (a.modules > 0) next.push({ cmd: "autoloop scan --write", why: "生成 code-outline.seed.txt 与 .autoloop/scan.json" });
  if (missing.some((k) => k === "01-spec/requirement.md")) next.push({ cmd: "autoloop gate G1", why: "写完 requirement.md 后跑 G1 冻结需求" });
  const explain = [
    {
      conclusion: "scenario",
      value: scenario,
      basis: [
        "资产：00-docs 真文档 " + a.docsIn00 + " 份；代码 " + a.modules + " 个模块 / " + a.sourceFiles + " 个文件",
        intent ? "意图 " + intent + "（来自 " + (intentFrom === "cli" ? "命令行 --intent" : "01-spec/brief.md 的 intent 行") + "）" : "意图未声明：只按资产推断",
        "规则：intent=bugfix→S6；test-only→S7/S2；extend→S5/S4；greenfield→S1/S4；无意图时 代码+文档→S3，只有代码→S4，只有文档→S1，都没有→S0"
      ]
    },
    {
      conclusion: "suggestedProvenance",
      value: suggestedProvenance,
      basis: [
        hasCode ? "检测到源码（模块 " + a.modules + " / 文件 " + a.sourceFiles + "）" : "没有检测到源码",
        a.docs > 0 ? "检测到 " + a.docs + " 份文档" : "没有检测到文档",
        "规则：有代码无文档→code；两者都有→mixed；无代码→doc"
      ]
    },
    {
      conclusion: "missing",
      value: missing.length,
      basis: missing.length ? missing.map((k) => "缺 " + k) : ["这个场景需要的交底产物都在"]
    }
  ];
  const evidence = [];
  evidence.push("文档 " + a.docs + " 个（00-docs 真文档 " + a.docsIn00 + " 份，一二级标题 " + a.docHeadings + " 个）");
  evidence.push("代码 " + a.modules + " 个模块 / " + a.sourceFiles + " 个文件" + (a.langs.length ? "（" + a.langs.join("+") + "）" : ""));
  evidence.push("测试框架 " + (a.frameworks.length ? a.frameworks.join("/") : "未发现") + "；结果 " + a.results + " 条；用例 " + a.cases + " 个");
  evidence.push("骨架 " + (a.initialized ? "已初始化" : "未初始化") + "；git " + (a.git ? "是仓库" : "不是仓库"));
  return {
    version: 1,
    at: new Date().toISOString(),
    dir: dir,
    scenario: scenario,
    label: LABELS[scenario],
    intent: intent,
    intentFrom: intentFrom,
    suggestedProvenance: suggestedProvenance,
    briefProvenance: briefProvenance,
    target: target,
    assets: a,
    evidence: evidence,
    explain: explain,
    missing: missing,
    advice: ADVICE[scenario] || [],
    warnings: warnings,
    next: next
  };
}

export function renderAdopt(res, opts = {}) {
  const out = [];
  out.push("autoloop adopt：" + String(res.dir).split("\\").join("/"));
  out.push("  资产    " + res.evidence.join("；"));
  out.push("  意图    " + (res.intent ? res.intent + (res.intentFrom === "brief" ? "（01-spec/brief.md 的 intent）" : "（命令行 --intent）") : "未声明（按资产推断）"));
  out.push("  场景    " + res.scenario + " " + res.label);
  out.push("  建议    provenance=" + res.suggestedProvenance + (res.briefProvenance ? "（brief 现为 " + res.briefProvenance + "）" : "（brief 还没有 provenance 行）") + "；target=" + res.target);
  if (res.missing.length) {
    out.push("  缺件    " + res.missing.length + " 项");
    for (const m of res.missing) out.push("          - " + m);
  } else {
    out.push("  缺件    无（这个场景需要的交底产物都在）");
  }
  out.push("  下一步");
  for (let i = 0; i < res.next.length; i++) out.push("          " + (i + 1) + ". " + res.next[i].cmd + "    # " + res.next[i].why);
  if (res.advice.length) {
    out.push("  注意");
    for (const s of res.advice) out.push("          - " + s);
  }
  if (res.warnings.length) {
    out.push("  提醒");
    for (const s of res.warnings) out.push("          - " + s);
  }
  if (opts.explain && Array.isArray(res.explain)) {
    out.push("  依据（--explain：每条结论都带它凭什么）");
    for (const e of res.explain) {
      out.push("          " + e.conclusion + " = " + e.value);
      for (const b of e.basis || []) out.push("            · " + b);
    }
  }
  out.push("");
  out.push("（分类只是建议，不是判定：pass/fail 仍然只来自 bash gates/gate.sh 的退出码。）");
  return out;
}

export function writeAdopt(dir, res) {
  const d = path.join(dir, ".autoloop");
  fs.mkdirSync(d, { recursive: true });
  const f = path.join(d, "adopt.json");
  fs.writeFileSync(f, JSON.stringify(res, null, 2) + "\n", "utf8");
  return f;
}
