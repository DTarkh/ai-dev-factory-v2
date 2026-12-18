import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export const INACTIVE_STAGES = ["merged", "stopped", "pr"];

export const readInput = () => JSON.parse(readFileSync(0, "utf8"));

export function block(reason) {
  process.stderr.write(`[ai-factory] ${reason}\n`);
  process.exit(2);
}

export const allow = () => process.exit(0);

export function agentName(input) {
  const type = input.agent_type;
  return type ? type.split(":").pop() : null;
}

export function realPath(path) {
  let current = resolve(path);
  const rest = [];
  while (!existsSync(current)) {
    rest.unshift(basename(current));
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return join(realpathSync(current), ...rest);
}

export function isInside(path, dir) {
  const p = realPath(path);
  const d = realPath(dir);
  return p === d || p.startsWith(`${d}/`);
}

export function sessionIds(input) {
  const ids = new Set([input.session_id]);
  const parent = /\/([0-9a-f-]{36})\/subagents\//.exec(
    input.transcript_path ?? "",
  );
  if (parent) ids.add(parent[1]);
  return ids;
}

export function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

export const jobsDir = (root) => join(root, ".ai-factory", "data", "jobs");

export function loadConfig(root) {
  const c = readJson(join(root, ".ai-factory", "config.json")) ?? {};
  return {
    baseBranch: c.baseBranch ?? "main",
    checks: c.commands?.checks ?? [],
    ciRequired: c.ci?.required ?? true,
    autoMerge: c.delivery?.autoMerge ?? false,
  };
}

export function activeJob(input) {
  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd;
  const dir = jobsDir(root);
  if (!existsSync(dir)) return null;
  const ids = sessionIds(input);
  for (const id of readdirSync(dir)) {
    const status = readJson(join(dir, id, "status.json"));
    if (
      !status ||
      !ids.has(status.sessionId) ||
      INACTIVE_STAGES.includes(status.stage)
    )
      continue;
    return {
      id,
      root,
      dir: join(dir, id),
      workspace: status.workspace,
      status,
      config: loadConfig(root),
    };
  }
  return null;
}
