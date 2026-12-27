import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";

import { withDb } from "../hooks/audit-db.mjs";
import { makeRepo, PLUGIN, sh, tmpDir } from "../test/helpers.mjs";

const at = "2026-01-01T10:00:00.000Z";
const answer = {
  subtype: "success", total_cost_usd: 0.2,
  structured_output: {
    criteria: [
      { number: 1, criterion: "adds", verdict: "met", evidence: "a.js:1", tested: true },
      { number: 2, criterion: "looks right", verdict: "can't tell", evidence: "colours", tested: false },
    ],
    problems: [{ severity: "high", problem: "loses text", trigger: "click", place: "a.js:1" }],
  },
};

// A project with one merged job (PR 7, squashed), and a pretend Claude that notes what it sees.
function setup(reply = answer) {
  const { root } = makeRepo({ files: { "a.js": "old\n" }, config: { baseBranch: "main" } });
  for (const [content, title] of [["new\n", "feat: a (#7)"], ["later\n", "feat: b (#77)"]]) {
    writeFileSync(join(root, "a.js"), content);
    sh(root, "git", ["commit", "-qam", title]);
  }
  sh(root, "git", ["push", "-q"]);
  withDb(root, (db) => {
    const add = (id, stage) =>
      db.prepare(
        `insert into jobs (id, stage, risk, pr_url, started_at) values (?, ?, 'low', 'https://github.com/o/r/pull/7', ?)`,
      ).run(id, stage, at);
    add("job-a", "merged");
    add("job-b", "stopped");
    for (const [name, content] of [["spec.md", "the spec"], ["task.md", "the task"], ["round-1/review.md", "PASS"]])
      db.prepare("insert into artifacts values ('job-a', ?, 'x', ?)").run(name, content);
  });
  const dir = tmpDir();
  const claude = join(dir, "claude");
  writeFileSync(join(dir, "reply"), JSON.stringify(reply));
  writeFileSync(claude, `#!/bin/sh\n{ ls; cat code/a.js change.diff; } > ${dir}/seen\ncat ${dir}/reply\n`);
  chmodSync(claude, 0o755);
  const env = { ...process.env, EVALS_CLAUDE: claude, EVALS_RESULTS: join(dir, "results") };
  const run = (script, ...args) =>
    spawnSync("node", [join(PLUGIN, "evals", script), root, ...args], { encoding: "utf8", env });
  return {
    root, dir, run,
    seen: () => readFileSync(join(dir, "seen"), "utf8"),
    result: join(dir, "results", basename(root), "job-a.json"),
  };
}

test("judges the merged code of that pull request once, without the factory's review", () => {
  const { run, seen, result, root } = setup();
  const refs = sh(root, "git", ["for-each-ref"]);
  const first = run("judge.mjs");
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /job-a: 1 of 2 met, 1 other problems, \$0\.20/);
  assert.doesNotMatch(first.stdout, /job-b/);
  assert.match(seen(), /^\+new$/m);
  assert.doesNotMatch(seen(), /later|review/);
  assert.equal(JSON.parse(readFileSync(result, "utf8")).criteria.length, 2);
  assert.match(run("judge.mjs").stdout, /Nothing to judge/);
  assert.match(run("scorecard.mjs").stdout, /1\/2 1\? 1!/);
  assert.equal(sh(root, "git", ["for-each-ref"]), refs);
  assert.equal(sh(root, "git", ["worktree", "list"]).split("\n").length, 1);
});

test("--break judges broken code and saves nothing", () => {
  const { run, seen, result, dir } = setup();
  const patch = join(dir, "p.patch");
  writeFileSync(patch, "--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-new\n+broken\n");
  assert.equal(run("judge.mjs", "job-a", "--break", patch).status, 0);
  assert.match(seen(), /^\+broken$/m);
  assert.equal(existsSync(result), false);
  assert.equal(run("judge.mjs", "--break", patch).status, 1);
});

test("without a folder, every command uses the saved projects", () => {
  const { root, dir, result } = setup();
  const list = join(dir, "projects.json");
  writeFileSync(list, JSON.stringify([root]));
  const env = {
    ...process.env, EVALS_CLAUDE: join(dir, "claude"), EVALS_RESULTS: join(dir, "results"),
    EVALS_PROJECTS: list, EVALS_PAGE: join(dir, "page.html"),
  };
  const run = (script) => spawnSync("node", [join(PLUGIN, "evals", script)], { encoding: "utf8", env });
  assert.match(run("judge.mjs").stdout, /job-a: 1 of 2 met/);
  assert.equal(existsSync(result), true);
  assert.match(run("scorecard.mjs").stdout, /job-a/);
  assert.equal(run("page.mjs").status, 0);
  assert.match(readFileSync(join(dir, "page.html"), "utf8"), /1\/2 met/);
  env.EVALS_PROJECTS = join(dir, "none.json");
  for (const script of ["judge.mjs", "scorecard.mjs", "page.mjs"]) assert.match(run(script).stderr, /usage:/);
});

test("no verdict, or an unknown job, is an error and not a pass", () => {
  const { run, result } = setup({ subtype: "error_max_budget_usd", total_cost_usd: 1 });
  const r = run("judge.mjs");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /not judged, no verdict \(error_max_budget_usd\), \$1\.00 spent/);
  assert.equal(existsSync(result), false);
  assert.match(run("judge.mjs", "nope").stderr, /no merged job starts with: nope/);
});
