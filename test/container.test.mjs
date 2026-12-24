import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { FAKE_BIN, makeRepo, PLUGIN, sh } from "./helpers.mjs";

const prepare = (env) =>
  spawnSync("node", [join(PLUGIN, "container", "prepare.mjs")], {
    encoding: "utf8",
    env: { PATH: `${FAKE_BIN}:${process.env.PATH}`, ...env },
  });
const json = (path) => JSON.parse(readFileSync(path, "utf8"));

test("prepare: trusts the clone and points Claude at the worktrees, on every start", () => {
  const { root, origin } = makeRepo({ config: { version: 1 } });
  const work = join(dirname(root), "work");
  const HOME = join(dirname(root), "home");
  mkdirSync(work);
  mkdirSync(HOME);
  sh(work, "git", ["clone", "-q", origin, "repo"]);
  writeFileSync(
    join(HOME, ".claude.json"),
    JSON.stringify({ userID: "u", projects: { "/other": { a: 1 } } }),
  );
  const env = {
    HOME,
    FACTORY_WORK: work,
    FACTORY_REPO: "o/r",
    GH_TOKEN: "t",
    CLAUDE_CODE_OAUTH_TOKEN: "t",
  };
  const lock = join(work, "repo", ".ai-factory", "data", "runner.lock");
  mkdirSync(dirname(lock), { recursive: true });
  writeFileSync(lock, String(process.pid));
  for (let start = 0; start < 2; start++) {
    const r = prepare(env);
    assert.equal(r.status, 0, r.stderr);
  }
  const repo = join(work, "repo");
  assert.ok(!existsSync(lock), "a lock from before the restart is gone");
  const claude = json(join(HOME, ".claude.json"));
  assert.equal(claude.projects[repo].hasTrustDialogAccepted, true);
  assert.deepEqual([claude.userID, claude.projects["/other"]], ["u", { a: 1 }]);
  assert.deepEqual(json(join(repo, ".claude/settings.local.json")).permissions, {
    additionalDirectories: [join(work, "worktrees")],
    allow: [`Edit(/${work}/worktrees/**)`, `Edit(/${repo}/.ai-factory/**)`],
  });
});

test("prepare: uses the branch that has the settings", () => {
  const { root, origin } = makeRepo();
  sh(root, "git", ["switch", "-q", "-c", "development"]);
  mkdirSync(join(root, ".ai-factory"));
  writeFileSync(join(root, ".ai-factory", "config.json"), "{}");
  sh(root, "git", ["add", "-A"]);
  sh(root, "git", ["commit", "-qm", "setup"]);
  sh(root, "git", ["push", "-q", "origin", "development"]);
  const work = join(dirname(root), "work");
  mkdirSync(work);
  sh(work, "git", ["clone", "-q", origin, "repo"]);
  const env = {
    HOME: work,
    FACTORY_WORK: work,
    FACTORY_REPO: "o/r",
    GH_TOKEN: "t",
    ANTHROPIC_API_KEY: "t",
  };
  assert.match(prepare(env).stderr, /branch default, has no .*FACTORY_BRANCH/);
  const r = prepare({ ...env, FACTORY_BRANCH: "development" });
  assert.equal(r.status, 0, r.stderr);
});

test("prepare: says which setting is missing", () => {
  const env = { HOME: "/nonexistent", FACTORY_REPO: "o/r" };
  assert.match(prepare({ HOME: "/nonexistent" }).stderr, /FACTORY_REPO/);
  assert.match(prepare(env).stderr, /GH_TOKEN/);
  assert.match(prepare({ ...env, GH_TOKEN: "t" }).stderr, /ANTHROPIC_API_KEY/);
});

test("the image has no secrets and the runner has no rights", () => {
  const read = (path) => readFileSync(join(PLUGIN, path), "utf8");
  assert.match(read(".gitignore"), /^container\/factory\.env$/m);
  // Last, so nothing after it lets a secrets file back in.
  assert.equal(read(".dockerignore").trim().split("\n").at(-1), "**/*.env");
  assert.match(read("container/entrypoint.sh"), /--bounding-set=-all .*--no-new-privs/);
});
