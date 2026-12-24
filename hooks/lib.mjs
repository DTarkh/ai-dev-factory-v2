import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { recordDenial } from "./audit-db.mjs";

export const INACTIVE_STAGES = ["merged", "stopped", "pr"];

export const readInput = () => JSON.parse(readFileSync(0, "utf8"));

// Set by activeJob, so block() can record what it refused and in which job.
let guarded = null;

export function block(reason) {
  process.stderr.write(`[ai-factory] ${reason}\n`);
  try {
    if (guarded)
      recordDenial(guarded.root, guarded.jobId, guarded.input, reason);
  } catch {
    // the refusal stands even when it can't be recorded
  }
  process.exit(2);
}

export const allow = () => process.exit(0);

// Set by the runner for a session nobody watches.
export const isHeadless = () => process.env.AI_FACTORY_HEADLESS === "1";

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
    guarded = { root, jobId: id, input };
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

// Test integrity: what builder, fixer and test-writer may not slip into a commit.
export const TEST_FILE =
  /(^|\/)(__tests__|tests?|spec|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.(go|py)$|(^|\/)test_[^/]*\.py$/;
export const CHECK_CONFIG =
  /(^|\/)(tsconfig[^/]*\.json|\.eslintrc[^/]*|eslint\.config\.[^/]+|\.prettierrc[^/]*|prettier\.config\.[^/]+|biome\.jsonc?|(jest|vitest|playwright|cypress)\.config\.[^/]+|\.mocharc[^/]*|karma\.conf\.[^/]+|pytest\.ini|tox\.ini|setup\.cfg|\.coveragerc|mypy\.ini|ruff\.toml|\.golangci\.[^/]+|\.rubocop\.yml|\.pre-commit-config\.yaml)$|(^|\/)\.github\//;
export const SKIP_MARKER =
  /\b(it|test|describe|context|suite)\.(skip|only|todo)\b|\b(xit|xdescribe|xtest|fit|fdescribe)\s*\(|@pytest\.mark\.(skip|xfail)|\bpytest\.skip\(|unittest\.skip|\bt\.Skip(Now|f)?\(|#\[ignore\]/;
export const SUPPRESSION =
  /@ts-(ignore|nocheck|expect-error)|eslint-disable|#\s*type:\s*ignore|#\s*noqa|\/\/\s*nolint|#\s*pragma:\s*no cover|istanbul ignore|c8 ignore/;

const readText = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");

// Paths the spec lists in a bullet under the given sections.
export function specPaths(
  jobDir,
  sections = ["Files to change", "Tests to add or update"],
) {
  const spec = readText(join(jobDir, "spec.md"));
  const paths = new Set();
  let inList = false;
  for (const line of spec.split("\n")) {
    if (line.startsWith("## "))
      inList = sections.includes(line.slice(3).trim());
    else if (inList && /^\s*-\s/.test(line)) {
      const path = /`([^`]+)`/.exec(line)?.[1];
      if (path) paths.add(path.replace(/^\.\//, ""));
    }
  }
  return paths;
}

export const humanAllowsTestChanges = (jobDir) =>
  /^##\s+allow-test-changes\b/im.test(readText(join(jobDir, "human-notes.md")));

// Problems in `git diff <range>` run in the worktree. `locked`: paths no one may change.
export function testIntegrity(job, range, locked = []) {
  if (humanAllowsTestChanges(job.dir)) return [];
  const git = (args) =>
    spawnSync("git", args, { cwd: job.workspace, encoding: "utf8" }).stdout ??
    "";
  const allowed = specPaths(job.dir);
  const problems = [];
  for (const line of git(["diff", "--no-renames", "--name-status", ...range])
    .split("\n")
    .filter(Boolean)) {
    const [state, path] = line.split("\t");
    if (locked.includes(path))
      problems.push(`changes locked acceptance test ${path}`);
    else if (state === "D" && TEST_FILE.test(path) && !allowed.has(path))
      problems.push(`deletes test file ${path}`);
    else if (CHECK_CONFIG.test(path) && !allowed.has(path))
      problems.push(
        `changes check or CI config ${path}, which the spec doesn't list`,
      );
  }
  let file = null;
  for (const line of git(["diff", "--no-renames", "-U0", ...range]).split(
    "\n",
  )) {
    if (line.startsWith("+++ ")) file = line.replace(/^\+\+\+ (b\/)?/, "");
    else if (!line.startsWith("+") || !file) continue;
    else if (TEST_FILE.test(file) && SKIP_MARKER.test(line))
      problems.push(
        `adds a skip or focus marker in ${file}: ${line.slice(1).trim()}`,
      );
    else if (SUPPRESSION.test(line))
      problems.push(
        `adds a check suppression in ${file}: ${line.slice(1).trim()}`,
      );
  }
  return problems;
}
