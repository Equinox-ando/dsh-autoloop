// autoloop 项目配置：autoloop.config.json（项目根）或 --config 指定的文件。
// 原则：配置存在的意义是"目录结构是项目事实"，工具不猜个性化布局；缺省值只覆盖行业约定。
import fs from "node:fs";
import path from "node:path";

export const CONFIG_NAME = "autoloop.config.json";

export const DEFAULTS = {
  sourceRoots: [],
  modulesGlobs: [],
  testGlobs: [],
  docsDirs: ["docs", "doc", "documentation", "00-docs"],
  aliases: {},
  exclude: [],
  maxDepth: 8,
};

function strArr(v) { return Array.isArray(v) ? v.filter((x) => typeof x === "string" && x) : []; }

function normalize(raw, warnings) {
  const cfg = {
    sourceRoots: strArr(raw.sourceRoots),
    modulesGlobs: strArr(raw.modulesGlobs || (raw.modules && raw.modules.globs)),
    testGlobs: strArr(raw.testGlobs),
    docsDirs: strArr(raw.docsDirs),
    aliases: {},
    exclude: strArr(raw.exclude),
    maxDepth: Number.isInteger(raw.maxDepth) && raw.maxDepth > 0 ? Math.min(raw.maxDepth, 24) : DEFAULTS.maxDepth,
  };
  if (!cfg.docsDirs.length) cfg.docsDirs = DEFAULTS.docsDirs.slice();
  if (raw.aliases && typeof raw.aliases === "object") {
    for (const k of Object.keys(raw.aliases)) {
      if (typeof raw.aliases[k] === "string") cfg.aliases[k] = raw.aliases[k].replace(/\/$/, "");
    }
  }
  const known = new Set(["sourceRoots", "modules", "modulesGlobs", "testGlobs", "docsDirs", "aliases", "exclude", "maxDepth", "$schema"]);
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
  const cfg = raw && typeof raw === "object" ? normalize(raw, warnings) : { ...DEFAULTS, sourceRoots: [], modulesGlobs: [], testGlobs: [], docsDirs: DEFAULTS.docsDirs.slice(), aliases: {}, exclude: [] };
  if (opts.srcRoots && opts.srcRoots.length) { cfg.sourceRoots = opts.srcRoots.slice(); warnings.push("sourceRoots 由命令行 --src 覆盖"); }
  if (opts.modulesGlobs && opts.modulesGlobs.length) { cfg.modulesGlobs = opts.modulesGlobs.slice(); }
  if (opts.docsDirs && opts.docsDirs.length) { cfg.docsDirs = opts.docsDirs.slice(); }
  if (opts.depth) { cfg.maxDepth = Math.min(opts.depth, 24); }
  return { file, config: cfg, warnings };
}