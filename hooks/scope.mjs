// Who may write which file during a job. Used for the file tools and for Bash.
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { isInside, realPath, specPaths, TEST_FILE } from "./lib.mjs";

const AGENT_FILES = [
  "spec.md",
  "tests.md",
  "build.md",
  "pr-body.md",
  "ci-fix.md",
];
const isReview = (file) => /^round-\d+\/review\.md$/.test(file ?? "");

// Whether a path is in the project, the job's worktree or the worktree of its base.
const isGuarded = (job, path) =>
  [job.root, job.workspace, job.workspace && `${job.workspace}-base`].some(
    (dir) => dir && isInside(path, dir),
  );

// A scratch file: in a temp folder, and not in a project or worktree that is there too.
export const isScratch = (job, path) =>
  [tmpdir(), "/tmp"].some((dir) => isInside(path, dir)) && !isGuarded(job, path);

// Why `agent` (null: the orchestrator) may not write `target`, or null when it may.
export function scopeProblem(job, agent, target) {
  const path = realPath(target);
  const jobFile = isInside(path, job.dir)
    ? relative(realPath(job.dir), path)
    : null;
  const inWorktree = job.workspace ? isInside(path, job.workspace) : false;
  const wsFile = inWorktree ? relative(realPath(job.workspace), path) : null;
  const lockedTest = (job.status.lockedTests ?? []).includes(wsFile);

  const only = (allowed, description) =>
    allowed
      ? null
      : `${agent ?? "orchestrator"} may only write ${description} during job ${job.id}; refused: ${path}`;

  if (jobFile === "reply.md")
    return "reply.md holds the human's words; only the runner writes it";

  switch (agent) {
    case null: {
      const factoryFile =
        path === realPath(join(job.root, ".ai-factory", "backlog.md")) ||
        isInside(path, join(job.root, ".ai-factory", "tasks"));
      return only(
        (jobFile !== null &&
          !AGENT_FILES.includes(jobFile) &&
          !isReview(jobFile)) ||
          factoryFile,
        "job files that aren't an agent's output, .ai-factory/backlog.md and .ai-factory/tasks/",
      );
    }
    case "spec-writer":
      return only(jobFile === "spec.md", "JOB/spec.md");
    case "test-writer":
      return only(
        jobFile === "tests.md" ||
          (inWorktree &&
            (TEST_FILE.test(wsFile) ||
              specPaths(job.dir, ["Tests to add or update"]).has(wsFile))),
        "test files in the worktree and JOB/tests.md",
      );
    case "builder":
      return only(
        ["build.md", "pr-body.md"].includes(jobFile) ||
          (inWorktree && !lockedTest),
        "files in the worktree that aren't locked acceptance tests, JOB/build.md and JOB/pr-body.md",
      );
    case "fixer":
      return only(
        jobFile === "ci-fix.md" || (inWorktree && !lockedTest),
        "files in the worktree that aren't locked acceptance tests, and JOB/ci-fix.md",
      );
    case "reviewer":
      return only(
        isReview(jobFile) || /^(round-\d+|before)\/[^/]+\.png$/.test(jobFile),
        "JOB/round-N/review.md and its screenshots",
      );
    default:
      return `agent "${agent}" is not part of the factory and may not write files during job ${job.id}`;
  }
}

// The same rule for a path from a Bash command. It guards the project, the worktrees and the
// job files; anything else (a temp folder) is free. A wildcard or a folder stands for every
// guarded file it can reach.
export function shellScopeProblem(job, agent, target) {
  const wildcard = target.search(/[*?[{]/);
  const literal = wildcard < 0 ? target : target.slice(0, wildcard);
  const path = realPath(literal);
  if (!isGuarded(job, path)) return null;

  const prefix = wildcard < 0 ? `${path}/` : `${path}${literal.endsWith("/") ? "/" : ""}`;
  const files = [
    ...(existsSync(job.dir) ? readdirSync(job.dir, { recursive: true }) : []).map(
      (file) => join(realPath(job.dir), file),
    ),
    ...(job.status.lockedTests ?? []).map((file) =>
      join(realPath(job.workspace), file),
    ),
  ].filter((file) => file.startsWith(prefix));
  for (const file of files) {
    const problem = scopeProblem(job, agent, file);
    if (problem) return problem;
  }
  return files.length && wildcard >= 0 ? null : scopeProblem(job, agent, path);
}
