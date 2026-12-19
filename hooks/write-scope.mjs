import { join, relative, resolve } from "node:path";

import {
  activeJob,
  agentName,
  allow,
  block,
  isInside,
  readInput,
  realPath,
  specPaths,
  TEST_FILE,
} from "./lib.mjs";

const input = readInput();
const job = activeJob(input);
if (!job) allow();

const target = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
if (!target) allow();

const path = realPath(resolve(input.cwd ?? job.root, target));
const jobFile = isInside(path, job.dir)
  ? relative(realPath(job.dir), path)
  : null;
const inWorktree = job.workspace ? isInside(path, job.workspace) : false;
const wsFile = inWorktree ? relative(realPath(job.workspace), path) : null;
const lockedTest = (job.status.lockedTests ?? []).includes(wsFile);
const agent = agentName(input);
const AGENT_FILES = [
  "spec.md",
  "tests.md",
  "build.md",
  "ci-fix.md",
  "decision.md",
];
const isReview = (file) => /^round-\d+\/review\.md$/.test(file ?? "");

function only(allowed, description) {
  if (allowed) allow();
  block(
    `${agent ?? "orchestrator"} may only write ${description} during job ${job.id}; refused: ${path}`,
  );
}

switch (agent) {
  case null: {
    const factoryFile =
      path === realPath(join(job.root, ".ai-factory", "backlog.md")) ||
      isInside(path, join(job.root, ".ai-factory", "tasks"));
    only(
      (jobFile !== null &&
        !AGENT_FILES.includes(jobFile) &&
        !isReview(jobFile)) ||
        factoryFile,
      "job files that aren't an agent's output, .ai-factory/backlog.md and .ai-factory/tasks/",
    );
    break;
  }
  case "spec-writer":
    only(jobFile === "spec.md", "JOB/spec.md");
    break;
  case "test-writer":
    only(
      jobFile === "tests.md" ||
        (inWorktree &&
          (TEST_FILE.test(wsFile) ||
            specPaths(job.dir, ["Tests to add or update"]).has(wsFile))),
      "test files in the worktree and JOB/tests.md",
    );
    break;
  case "builder":
    only(
      jobFile === "build.md" || (inWorktree && !lockedTest),
      "files in the worktree that aren't locked acceptance tests, and JOB/build.md",
    );
    break;
  case "fixer":
    only(
      jobFile === "ci-fix.md" || (inWorktree && !lockedTest),
      "files in the worktree that aren't locked acceptance tests, and JOB/ci-fix.md",
    );
    break;
  case "reviewer":
    only(isReview(jobFile), "JOB/round-N/review.md");
    break;
  case "approver":
    only(jobFile === "decision.md", "JOB/decision.md");
    break;
  default:
    block(
      `agent "${agent}" is not part of the factory and may not write files during job ${job.id}`,
    );
}
