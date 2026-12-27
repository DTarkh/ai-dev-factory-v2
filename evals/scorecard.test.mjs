import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { dbPath, withDb } from "../hooks/audit-db.mjs";
import { makeRepo, PLUGIN, sh } from "../test/helpers.mjs";
import { compareVersions, groups, loadJobs, median, scoreJob } from "./scorecard.mjs";

const at = (minute) => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString();
const job = (extra = {}) => ({
  id: "a", title: "A", plugin_version: "0.9.0", prompts_hash: "h", risk: "low", stage: "merged",
  pr_url: "https://github.com/o/r/pull/7", ended_at: at(60), ...extra,
});
const state = (minute, from, to, waiting = null) => ({
  ts: at(minute), kind: "state",
  detail_json: JSON.stringify({ from: from && { stage: from }, to: { stage: to, waiting } }),
});
const rework = (minute) => ({
  ts: at(minute), kind: "human_decision", detail_json: JSON.stringify({ name: "rework", text: "x" }),
});
const step = (agent, verdict, minute, cost = 1) => ({
  agent, verdict, started_at: at(minute), cost_usd: cost,
});

test("a clean job is a first pass, and waiting isn't working time", () => {
  const s = scoreJob(
    job(),
    [step("orchestrator", null, 0, 0.5), step("builder", "DONE", 5, 1.5)],
    [state(0, null, "spec"), state(4, "spec", "spec", "spec-approval"), state(30, "spec", "build"),
     state(36, "build", "pr", "merge"), state(60, "pr", "merged")],
  );
  assert.equal(s.firstPass, true);
  assert.equal(s.minutes, 10);
  assert.equal(s.cost, 2);
  assert.equal(s.orchestrator, 0.5);
  assert.equal(s.costIncomplete, false);
});

test("each kind of second try ends the first pass", () => {
  const score = (steps, events, reverts) => scoreJob(job(), steps, events, reverts);
  const cases = {
    failedChecks: score([], [state(1, "gate", "build")]),
    reviewChanges: score([step("reviewer", "CHANGES", 1)], []),
    ciFixes: score([step("fixer", "DONE", 1)], []),
    reworks: score([], [rework(1)]),
    reverted: score([], [], ['Revert "feat: a (#7)"\n']),
  };
  for (const [key, s] of Object.entries(cases)) {
    assert.equal(Number(s[key]), 1, key);
    assert.equal(s.firstPass, false, key);
  }
  assert.equal(score([], [], ['Revert "feat: b (#77)"\n']).reverted, false);
});

test("a rework counts against the reviewer only after a pass", () => {
  const overrides = (steps) => scoreJob(job(), steps, [rework(20)]).overrides;
  assert.equal(overrides([step("reviewer", "PASS", 10)]), 1);
  assert.equal(overrides([step("reviewer", "CHANGES", 10)]), 0);
  assert.equal(overrides([step("reviewer", "PASS", 30)]), 0);
  assert.equal(overrides([]), 0);
});

test("stopped jobs and unknown costs stay out of the middle cost", () => {
  const cheap = scoreJob(job(), [step("builder", "DONE", 1, 2)], []);
  const cut = scoreJob(job(), [step("builder", null, 1, null)], []);
  const stopped = scoreJob(job({ stage: "stopped" }), [step("builder", "DONE", 1, 90)], []);
  const [all] = groups([cheap, cut, stopped]).slice(-1);
  assert.equal(all.cost, 2);
  assert.equal(all.priced, 1);
  assert.equal(all.merged, 2);
  assert.equal(all.ended, 3);
});

test("--since splits by version number, not by text, and by risk", () => {
  assert.ok(compareVersions("0.10.0", "0.9.0") > 0);
  const jobs = ["0.8.1", "0.9.0", "0.10.0"].map((v) => scoreJob(job({ plugin_version: v }), [], []));
  const count = Object.fromEntries(groups(jobs, "0.9.0").map((g) => [g.name, g.jobs]));
  assert.deepEqual(count, {
    "before 0.9.0": 1, "0.9.0 on": 2, "low, before 0.9.0": 1, "low, 0.9.0 on": 2, all: 3,
  });
});

test("median", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, null]), 1.5);
  assert.equal(median([]), null);
});

test("reads a project without changing its log, and finds a revert on the base branch", () => {
  const { root } = makeRepo({ config: { baseBranch: "main" } });
  sh(root, "git", ["commit", "-q", "--allow-empty", "-m", 'Revert "feat: a (#7)"']);
  sh(root, "git", ["push", "-q"]);
  withDb(root, (db) => {
    db.prepare(
      `insert into jobs (id, title, plugin_version, risk, stage, pr_url, started_at, ended_at)
       values ('a', 'A', '0.9.0', 'low', 'merged', 'https://github.com/o/r/pull/7', ?, ?)`,
    ).run(at(0), at(9));
    db.prepare(
      `insert into steps (job_id, session_id, agent, verdict, cost_usd, started_at)
       values ('a', 's', 'builder', 'DONE', 1.25, ?)`,
    ).run(at(1));
  });
  const before = readFileSync(dbPath(root));
  const [a] = loadJobs(root);
  assert.equal(a.cost, 1.25);
  assert.equal(a.reverted, true);
  assert.deepEqual(readFileSync(dbPath(root)), before);
  const run = (...args) =>
    spawnSync("node", [join(PLUGIN, "evals/scorecard.mjs"), ...args], { encoding: "utf8" });
  assert.match(run(root, "--since", "0.9.0").stdout, /low, 0\.9\.0 on/);
  assert.equal(JSON.parse(run(root, "--json").stdout).jobs.length, 1);
  assert.equal(run(root, "--since", "new").status, 1);
  assert.match(run("/nowhere").stderr, /no audit log in \/nowhere/);
});
