// autoloop 项目配置：autoloop.config.json（项目根）或 --config 指定的文件。
// 原则：配置存在的意义是"目录结构是项目事实"，工具不猜个性化布局；缺省值只覆盖行业约定。
import fs from "node:fs";
import path from "node:path";

export const CONFIG_NAME = "autoloop.config.json";

const DEFAULT_SCAN = () => ({ codeReading: "brief", agent: { command: [], timeoutMs: 600000 } });

export const DEFAULTS = {
  sourceRoots: [],
  modulesGlobs: [],
  testGlobs: [],
  docsDirs: ["docs", "doc", "documentation", "00-docs"],
  aliases: {},
  exclude: [],
  maxDepth: 8,
  scan: DEFAULT_SCAN(),
};

function strArr(v) { return Array.isArray(v) ? v.filter((x) => typeof x === "string" && x) : []; }

// 把 "dsh --profile headless -" 拆成数组；支持单双引号，不做反斜杠转义（Windows 路径原样保留）。
export function splitCommand(s) {
  const out = [];
  let cur = "";
  let quote = "";
  for (const ch of String(s == null ? "" : s)) {
    if (quote) { if (ch === quote) quote = ""; else cur += ch; continue; }
    if (ch === "\"" || ch === "'") { quote = ch; continue; }
    if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = ""; } continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function normalizeScan(raw, warnings) {
  const out = DEFAULT_SCAN();
  if (raw === undefined) return out;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) { warnings.push("scan 应为对象，已用默认值（brief）"); return out; }
  if (raw.codeReading !== undefined) {
    if (raw.codeReading === "brief" || raw.codeReading === "agent" || raw.codeReading === "native") out.codeReading = raw.codeReading;
    else warnings.push("scan.codeReading 只能是 brief、agent 或 native，收到 " + JSON.stringify(raw.codeReading) + "，已用 brief");
  }
  const a = raw.agent;
  if (a !== undefined) {
    if (!a || typeof a !== "object" || Array.isArray(a)) warnings.push("scan.agent 应为对象，已用默认值");
    else {
      if (Array.isArray(a.command)) out.agent.command = a.command.filter((x) => typeof x === "string" && x);
      else if (typeof a.command === "string") out.agent.command = splitCommand(a.command);
      else if (a.command !== undefined) warnings.push("scan.agent.command 必须是字符串或字符串数组");
      if (a.timeoutMs !== undefined) {
        const t = Number(a.timeoutMs);
        if (Number.isFinite(t) && t >= 30000) out.agent.timeoutMs = Math.min(Math.floor(t), 3600000);
        else warnings.push("scan.agent.timeoutMs 至少 30000ms，收到 " + a.timeoutMs + "，已用 600000");
      }
      const knownAgent = new Set(["command", "timeoutMs"]);
      for (const k of Object.keys(a)) if (!knownAgent.has(k)) warnings.push("未知配置项已忽略：scan.agent." + k);
    }
  }
  const known = new Set(["codeReading", "agent"]);
  for (const k of Object.keys(raw)) if (!known.has(k)) warnings.push("未知配置项已忽略：scan." + k);
  if (out.codeReading === "agent" && !out.agent.command.length) {
    warnings.push("scan.codeReading=agent 但没有配置 scan.agent.command：scan 会以退出码 2 报「无法判定」，不会静默降级");
  }
  return out;
}

function normalize(raw, warnings) {
  const cfg = {
    sourceRoots: strArr(raw.sourceRoots),
    modulesGlobs: strArr(raw.modulesGlobs || (raw.modules && raw.modules.globs)),
    testGlobs: strArr(raw.testGlobs),
    docsDirs: strArr(raw.docsDirs),
    aliases: {},
    exclude: strArr(raw.exclude),
    maxDepth: Number.isInteger(raw.maxDepth) && raw.maxDepth > 0 ? Math.min(raw.maxDepth, 24) : DEFAULTS.maxDepth,
    scan: normalizeScan(raw.scan, warnings),
  };
  if (!cfg.docsDirs.length) cfg.docsDirs = DEFAULTS.docsDirs.slice();
  if (raw.aliases && typeof raw.aliases === "object") {
    for (const k of Object.keys(raw.aliases)) {
      if (typeof raw.aliases[k] === "string") cfg.aliases[k] = raw.aliases[k].replace(/\/$/, "");
    }
  }
  const known = new Set(["sourceRoots", "modules", "modulesGlobs", "testGlobs", "docsDirs", "aliases", "exclude", "maxDepth", "scan", "$schema"]);
  for (const k of Object.keys(raw)) if (!known.has(k)) warnings.push("未知配置项已忽略：" + k);
  return cfg;
}

export function loadConfig(dir, opts = {}) {
  const warnings = [];
  let file = null;
  let raw = null;
  const explicit = opts.configPath ? path.resolve(opts.configPath) : "";
  const candidate = explicit || path.join(dir, CONFIG_NAME);
  if (fs.existsSync(candidate)) {
    try { raw = JSON.parse(fs.readFileSync(candidate, "utf8")); file = candidate; }
    catch (e) { warnings.push("配置解析失败，已用默认值：" + candidate + "（" + e.message + "）"); }
  } else if (explicit) {
    warnings.push("--config 指定的文件不存在：" + explicit);
  }
  const base = { sourceRoots: [], modulesGlobs: [], testGlobs: [], docsDirs: DEFAULTS.docsDirs.slice(), aliases: {}, exclude: [], maxDepth: 8, scan: DEFAULT_SCAN() };
  const cfg = raw && typeof raw === "object" ? normalize(raw, warnings) : base;
  if (opts.srcRoots && opts.srcRoots.length) { cfg.sourceRoots = opts.srcRoots.slice(); warnings.push("sourceRoots 由命令行 --src 覆盖"); }
  if (opts.modulesGlobs && opts.modulesGlobs.length) { cfg.modulesGlobs = opts.modulesGlobs.slice(); }
  if (opts.docsDirs && opts.docsDirs.length) { cfg.docsDirs = opts.docsDirs.slice(); }
  if (opts.depth) { cfg.maxDepth = Math.min(opts.depth, 24); }
  if (opts.codeReading === "brief" || opts.codeReading === "agent" || opts.codeReading === "native") { cfg.scan.codeReading = opts.codeReading; warnings.push("读码模式由命令行 --" + opts.codeReading + " 覆盖"); }
  if (opts.agentCommand !== null && opts.agentCommand !== undefined) {
    const cmd = Array.isArray(opts.agentCommand) ? opts.agentCommand.slice() : splitCommand(opts.agentCommand);
    cfg.scan.agent.command = cmd.filter(Boolean);
    warnings.push(cmd.filter(Boolean).length ? "scan.agent.command 由命令行 --agent-command 覆盖" : "scan.agent.command 由命令行 --agent-command 清空（agent 模式会以退出码 2 报无法判定）");
  }
  if (opts.agentTimeout) { cfg.scan.agent.timeoutMs = Math.min(Math.floor(opts.agentTimeout), 3600000); warnings.push("scan.agent.timeoutMs 由命令行 --agent-timeout 覆盖"); }
  return { file, config: cfg, warnings };
}
