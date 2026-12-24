// Prepares the container's own clone: git login, the clone, and Claude Code's trust and
// permissions for it. Safe to run on every start.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const { HOME, FACTORY_REPO, FACTORY_BRANCH, GH_TOKEN, GIT_NAME, GIT_EMAIL } =
  process.env;
const work = process.env.FACTORY_WORK ?? "/work";
const repo = join(work, "repo");
const worktrees = join(work, "worktrees");

const fail = (text) => {
  console.error(`prepare: ${text}`);
  process.exit(1);
};
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  if (r.status !== 0)
    fail(`${cmd} ${args.join(" ")}: ${(r.stderr || r.error?.message || "").trim()}`);
};
function editJson(file, change) {
  const data = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  change(data);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

if (!/^[\w.-]+\/[\w.-]+$/.test(FACTORY_REPO ?? ""))
  fail("set FACTORY_REPO to owner/name");
if (!GH_TOKEN) fail("set GH_TOKEN");
if (!process.env.CLAUDE_CODE_OAUTH_TOKEN && !process.env.ANTHROPIC_API_KEY)
  fail("set CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY");

run("git", ["config", "--global", "user.name", GIT_NAME || "AI Factory"]);
run("git", [
  "config",
  "--global",
  "user.email",
  GIT_EMAIL || "ai-factory@users.noreply.github.com",
]);
run("gh", ["auth", "setup-git"]);

if (!existsSync(join(repo, ".git")))
  run("gh", ["repo", "clone", FACTORY_REPO, repo]);
// The branch with the factory's settings, which may not be the repo's default branch.
if (FACTORY_BRANCH) {
  run("git", ["-C", repo, "fetch", "--quiet", "origin", FACTORY_BRANCH]);
  run("git", ["-C", repo, "switch", "--quiet", FACTORY_BRANCH]);
}
run("git", ["-C", repo, "pull", "--ff-only", "--quiet"]);
if (!existsSync(join(repo, ".ai-factory", "config.json")))
  fail(
    `${FACTORY_REPO}, branch ${FACTORY_BRANCH || "default"}, has no .ai-factory/config.json: run /ai-factory:setup and push it, or set FACTORY_BRANCH`,
  );

// Claude Code ignores a project's shared permissions until someone trusts the folder.
editJson(join(HOME, ".claude.json"), (data) => {
  data.hasCompletedOnboarding = true;
  data.projects ??= {};
  data.projects[repo] = { ...data.projects[repo], hasTrustDialogAccepted: true };
});
mkdirSync(worktrees, { recursive: true });
editJson(join(repo, ".claude", "settings.local.json"), (data) => {
  data.permissions = {
    ...data.permissions,
    additionalDirectories: [worktrees],
    allow: [`Edit(/${worktrees}/**)`, `Edit(/${repo}/.ai-factory/**)`],
  };
});
// This container is the clone's only runner, so a lock found at the start is left over. Its
// process id may belong to something else by now.
rmSync(join(repo, ".ai-factory", "data", "runner.lock"), { force: true });
console.log(`prepare: ${repo} is ready`);
