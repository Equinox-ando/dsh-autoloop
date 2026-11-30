// 外部读码 runner：stdin 喂任务书（JSON），stdout 收一个 JSON 对象。
// 协议故意最小化：dsh headless / pi -p / claude -p / 自写脚本都能接。
// 失败必须响：runner 挂了、超时、输出不是 JSON、一个模块都没对上，都返回 ok:false，绝不降级成“算读过”。
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { LIMITS } from "./readlist.mjs";

const PROMPT_HEAD = [
  "你是一个只读代码的勘察员。只读，不改任何文件，不跑会写盘的命令。",
  "任务：按下方的模块清单读代码，产出结构化事实。清单里的模块划分是启发式，可能不准；以你读到的代码为准，但 dir 字段必须用清单里的目录名（便于对应）。",
  "要求：",
  "1. 每个模块给出职责、可判真假的行为断言（带触发条件与结果，不要写“正确处理”这类空话）、引用到的其它模块、以及你没读到/读不懂的不确定项。",
  "2. 没读就不许编：不确定的写进 uncertainties 或 open_questions。",
  "3. 只输出一个 JSON 对象，不要 markdown 围栏，不要解释，不要输出任何其它文字。",
].join("\n");

export const OUTPUT_EXAMPLE = {
  summary: "一句话总体判断",
  modules: [
    {
      dir: "<清单里的模块目录>",
      responsibility: "模块职责（一句话）",
      behaviors: ["<触发条件 -> 结果，可判真假>"],
      references: ["<它引用的其它模块目录>"],
      uncertainties: ["<没读到/读不懂/要问人的点>"],
    },
  ],
  open_questions: ["<要问人的问题>"],
};

function compactModules(rl, perModule) {
  return rl.modules.map((m) => ({
    dir: m.dir,
    langs: m.langs,
    entry: m.entry || "",
    fileCount: m.fileCount,
    tests: m.tests || [],
    files: m.files.slice(0, perModule).map((f) => f.path + (f.entry ? " (入口)" : "")),
    filesOmitted: Math.max(0, m.files.length - perModule),
    truncated: m.truncated,
  }));
}

export function buildAgentPrompt(rl) {
  let perModule = 25;
  let body = "";
  for (const n of [25, 8, 0]) {
    perModule = n;
    body = JSON.stringify({
      root: rl.root,
      docsHeadings: (rl.docs.headings || []).slice(0, 30),
      edges: rl.edges,
      modules: compactModules(rl, perModule),
    }, null, 1);
    if (body.length <= LIMITS.charsPerPrompt) break;
  }
  const tail = [
    "",
    "输出 JSON 形状（尖括号换成实际内容；只输出这个对象）：",
    JSON.stringify(OUTPUT_EXAMPLE, null, 1),
    "",
    "（任务书里每模块最多列了 " + perModule + " 个文件；完整清单在 .autoloop/read-list.json，需要时自己读它。）",
  ].join("\n");
  return PROMPT_HEAD + "\n\n任务书：\n" + body + tail;
}

export function parseAgentOutput(text) {
  const raw = String(text == null ? "" : text);
  const s = raw.indexOf("{");
  const e = raw.lastIndexOf("}");
  if (s < 0 || e <= s) return { ok: false, error: "输出里找不到 JSON 对象" };
  try { return { ok: true, data: JSON.parse(raw.slice(s, e + 1)) }; }
  catch (err) { return { ok: false, error: "JSON 解析失败: " + err.message }; }
}

export function validateAgentRead(data, rl) {
  const known = new Set((rl.modules || []).map((m) => m.dir));
  const got = new Set();
  const warnings = [];
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, error: "输出不是 JSON 对象" };
  if (!Array.isArray(data.modules) || !data.modules.length) return { ok: false, error: "输出 modules 为空：没有读码证据" };
  for (const m of data.modules) {
    if (!m || typeof m !== "object") { warnings.push("modules 里有非对象条目，已忽略"); continue; }
    const dir = String(m.dir || "").replace(/\\/g, "/").replace(/\/$/, "");
    if (!known.has(dir)) { warnings.push("输出里的模块目录不在清单里（已保留，S1 应核对）: " + (dir || "(空)")); continue; }
    got.add(dir);
    if (!m.responsibility) warnings.push(dir + " 没写 responsibility");
    if (!Array.isArray(m.behaviors) || !m.behaviors.length) warnings.push(dir + " 没写 behaviors");
  }
  if (!got.size) return { ok: false, error: "输出里没有任何已知模块目录（清单: " + [...known].slice(0, 6).join(", ") + "）：视为没读码" };
  const missing = [...known].filter((d) => !got.has(d));
  if (missing.length) warnings.push("漏读 " + missing.length + " 个模块: " + missing.slice(0, 6).join(", "));
  return { ok: true, covered: got.size, missing, warnings };
}

function tail(s, n) { const t = String(s || ""); return t.length > n ? t.slice(t.length - n) : t; }

export function runAgentRead(dir, agentCfg, rl) {
  const command = (agentCfg && agentCfg.command) || [];
  const timeoutMs = (agentCfg && agentCfg.timeoutMs) || 600000;
  if (!command.length) {
    return { ok: false, code: "no-command", command, ms: 0, message: "未配置 scan.agent.command：模式 agent 需要一个能读码的命令（stdin 收任务书、stdout 回 JSON）。要么配置它，要么改用 --brief。" };
  }
  const prompt = buildAgentPrompt(rl);
  const t0 = Date.now();
  const res = spawnSync(command[0], command.slice(1), {
    cwd: dir,
    input: prompt,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    env: Object.assign({}, process.env, { AUTOLOOP_AGENT_ROLE: "code-read", AUTOLOOP_READ_LIST: path.join(dir, ".autoloop", "read-list.json") }),
  });
  const ms = Date.now() - t0;
  const base = { command, ms, status: res.status, signal: res.signal || null, stdout: res.stdout || "", stderr: res.stderr || "", promptChars: prompt.length };
  if (res.error) {
    const c = res.error.code;
    const code = c === "ETIMEDOUT" ? "timeout" : c === "ENOENT" ? "not-found" : "spawn-error";
    const msg = code === "timeout" ? "runner 超过 " + timeoutMs + "ms 未返回（已终止）" : code === "not-found" ? "找不到命令 " + command[0] : "启动 runner 失败: " + res.error.message;
    return Object.assign({ ok: false, code, message: msg }, base);
  }
  if (res.signal) return Object.assign({ ok: false, code: "killed", message: "runner 被信号终止: " + res.signal }, base);
  if (res.status !== 0) return Object.assign({ ok: false, code: "exit-code", message: "runner 退出码 " + res.status + "（不是 0）" }, base);
  const parsed = parseAgentOutput(res.stdout);
  if (!parsed.ok) return Object.assign({ ok: false, code: "bad-json", message: parsed.error + "（stdout 前 200 字: " + String(res.stdout).slice(0, 200).replace(/\s+/g, " ") + "）" }, base);
  const v = validateAgentRead(parsed.data, rl);
  if (!v.ok) return Object.assign({ ok: false, code: "bad-shape", message: v.error }, base);
  return Object.assign({ ok: true, data: parsed.data, covered: v.covered, missing: v.missing, warnings: v.warnings }, base);
}

export function writeAgentFailure(dir, res) {
  const d = path.join(dir, ".autoloop");
  try { fs.mkdirSync(d, { recursive: true }); } catch { return null; }
  const out = [];
  out.push("time: " + new Date().toISOString());
  out.push("code: " + res.code);
  out.push("message: " + res.message);
  out.push("command: " + JSON.stringify(res.command || []));
  out.push("exit: " + (res.status === null || res.status === undefined ? "?" : res.status) + "  signal: " + (res.signal || "-") + "  ms: " + (res.ms || 0));
  out.push("");
  out.push("== stderr (tail 8000) ==");
  out.push(tail(res.stderr, 8000));
  out.push("");
  out.push("== stdout (head 8000) ==");
  out.push(String(res.stdout || "").slice(0, 8000));
  // 失败即作废上一轮的初稿：不许让旧产物冒充这次读码的结果
  for (const stale of [path.join(d, "agent-read.json"), path.join(dir, "01-spec", "code-read.draft.md")]) {
    try { if (fs.existsSync(stale)) { fs.unlinkSync(stale); out.push("stale-removed: " + stale.slice(dir.length + 1)); } } catch {}
  }
  const f = path.join(d, "agent-read.last.log");
  try { fs.writeFileSync(f, out.join("\n") + "\n", "utf8"); } catch { return null; }
  return f;
}

function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }

export function writeAgentArtifacts(dir, rl, res) {
  const d = path.join(dir, ".autoloop");
  fs.mkdirSync(d, { recursive: true });
  const payload = {
    version: 1,
    at: new Date().toISOString(),
    mode: "agent",
    reviewed: false,
    command: res.command,
    durationMs: res.ms,
    exitCode: res.status,
    summary: res.data.summary || "",
    modules: res.data.modules || [],
    open_questions: res.data.open_questions || [],
    warnings: res.warnings || [],
    missing: res.missing || [],
    readListAt: rl.at,
  };
  const jsonFile = path.join(d, "agent-read.json");
  fs.writeFileSync(jsonFile, JSON.stringify(payload, null, 2) + "\n", "utf8");
  let md = null;
  const spec = path.join(dir, "01-spec");
  if (isDir(spec)) {
    const out = [];
    out.push("# 读码初稿（scan 阶段由外部 runner 生成，未复核）");
    out.push("");
    out.push("- 生成时间: " + payload.at);
    out.push("- runner: " + JSON.stringify(res.command) + "，耗时 " + res.ms + "ms，退出码 " + res.status);
    out.push("- 状态: **未复核**。S1 必须逐条核对后写 01-spec/code-read.md；本文件不是结论，不能直接当证据。");
    out.push("- 总体: " + (payload.summary || "（runner 未给 summary）"));
    if (payload.missing.length) out.push("- 漏读模块（runner 没覆盖，S1 必须补）: " + payload.missing.join(", "));
    out.push("");
    for (const m of payload.modules) {
      const dirName = String(m.dir || "(未命名)");
      out.push("## " + dirName);
      out.push("");
      out.push("- 职责: " + (m.responsibility || "（未写）"));
      if (Array.isArray(m.behaviors) && m.behaviors.length) { out.push("- 行为断言:"); for (const b of m.behaviors) out.push("  - " + b); }
      if (Array.isArray(m.references) && m.references.length) out.push("- 引用: " + m.references.join(", "));
      if (Array.isArray(m.uncertainties) && m.uncertainties.length) { out.push("- 不确定:"); for (const u of m.uncertainties) out.push("  - " + u); }
      out.push("");
    }
    if (payload.open_questions.length) { out.push("## 待问人"); out.push(""); for (const q of payload.open_questions) out.push("- " + q); out.push(""); }
    md = path.join(spec, "code-read.draft.md");
    fs.writeFileSync(md, out.join("\n") + "\n", "utf8");
  }
  return { jsonFile, md };
}
