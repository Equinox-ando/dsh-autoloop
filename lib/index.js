/**
 * dsh-autoloop host half (L0).
 *
 * What it does on load: registers the bundled operating skill so the agent sees the
 * phase procedure without the user pasting it. It deliberately registers NO model
 * tools: every verdict comes from gates/gate.sh + gates/judge.mjs, which run as
 * ordinary processes. That keeps the plugin usable on any dsh 0.2.x and makes the
 * verdict reproducible outside the model.
 *
 * Service waiting lives inside apply() on purpose. A top-level inject declaration
 * whose dependency the composition cannot satisfy leaves the entry pending forever
 * and stalls dsh startup; inside apply() the worst case is a missed skill.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

export const name = "dsh-autoloop";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = join(HERE, "..");
const SKILL_DIR = join(PKG_ROOT, "skill");
const SKILL_FILE = join(SKILL_DIR, "SKILL.md");

function readText(path) {
    try {
        return readFileSync(path, "utf8");
    }
    catch {
        return undefined;
    }
}

export function apply(ctx) {
    const content = readText(SKILL_FILE);
    if (content === undefined) {
        console.warn("[autoloop] skill/SKILL.md 读取失败，内嵌 skill 不注册（gates 与 templates 不受影响）");
        return;
    }
    try {
        ctx.inject(["skills"], (services) => {
            const skills = services === undefined ? undefined : services.skills;
            if (skills === undefined || typeof skills.register !== "function") {
                console.warn("[autoloop] skills 服务未就位，内嵌 skill 不注册（gates 与 templates 不受影响）");
                return;
            }
            try {
                skills.register({
                    name: "dsh-autoloop",
                    description: "Full-lifecycle autonomous delivery: turn requirement documents into REQ entries, a plan DAG, evidence-backed verdicts and a release, with machine-checked gates G0-G11. Use when the task is to take a project from documents to a verified, releasable system without per-step human approval.",
                    content,
                    source: "runtime",
                    whenToUse: "任何需要从需求文档一路做到可验收交付的项目；用户给文档并要求全流程自主完成时优先加载。",
                    path: SKILL_FILE,
                    resourceBase: { kind: "directory", path: SKILL_DIR },
                });
                console.log("[autoloop] 已注册内嵌 skill：dsh-autoloop（正文 " + String(content.length) + " 字）");
            }
            catch (error) {
                console.warn("[autoloop] 内嵌 skill 注册失败：" + String(error && error.message ? error.message : error));
            }
        });
    }
    catch (error) {
        console.warn("[autoloop] ctx.inject 不可用，跳过内嵌 skill：" + String(error && error.message ? error.message : error));
    }
}
