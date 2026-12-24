import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { FAKE_BIN, PLUGIN, tmpDir } from "./helpers.mjs";

const SHA = "a".repeat(40);
const run = (workflowName, status, conclusion = null, createdAt = "1") => ({
  databaseId: 5,
  workflowName,
  event: "pull_request",
  status,
  conclusion,
  createdAt,
  url: `https://x/${workflowName}/${createdAt}`,
});

function ci(state, args = ["o/r", SHA]) {
  const file = join(tmpDir(), "gh.json");
  writeFileSync(file, JSON.stringify(state));
  const r = spawnSync("node", [join(PLUGIN, "runner", "ci.mjs"), ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${FAKE_BIN}:${process.env.PATH}`,
      GH_STATE: file,
      AI_FACTORY_CI_POLL_MS: "50",
    },
  });
  return r.status === 0 ? JSON.parse(r.stdout) : r.stderr;
}
const buckets = (checks) => checks.map((c) => `${c.name}=${c.bucket}`);

test("waits until every run is done, also one that starts late", () => {
  const looks = [
    [],
    [run("CI", "in_progress")],
    [run("CI", "completed", "success"), run("Lint", "queued")],
    [run("CI", "completed", "success"), run("Lint", "completed", "skipped")],
  ];
  const statuses = [{ context: "deploy", state: "success", target_url: "u" }];
  assert.deepEqual(buckets(ci({ looks, statuses })), [
    "CI (pull_request)=pass",
    "Lint (pull_request)=skipping",
    "deploy=pass",
  ]);
});

test("only commit statuses: believed after a while", () => {
  const statuses = [{ context: "deploy", state: "failure", target_url: "u" }];
  assert.deepEqual(buckets(ci({ looks: [[]], statuses })), ["deploy=fail"]);
});

test("a failed run names its failed job; a newer run of a workflow wins", () => {
  const looks = [
    [
      run("Lint", "completed", "success", "2"),
      run("Lint", "completed", "failure", "1"),
      run("CI", "completed", "failure"),
    ],
  ];
  const jobs = [
    { name: "build", conclusion: "success", url: "https://x/job/1" },
    { name: "test", conclusion: "failure", url: "https://x/job/2" },
  ];
  assert.deepEqual(
    ci({ looks, jobs }).sort((a, b) => (a.name < b.name ? -1 : 1)),
    [
      { name: "CI (pull_request) / test", bucket: "fail", link: "https://x/job/2" },
      { name: "Lint (pull_request)", bucket: "pass", link: "https://x/Lint/2" },
    ],
  );
});

test("no CI, CI that is still running at the end, and an error", () => {
  assert.deepEqual(ci({ looks: [[]] }), []);
  const slow = ci({ looks: [[run("CI", "in_progress")]] }, ["o/r", SHA, "0.005"]);
  assert.deepEqual(buckets(slow), ["CI (pull_request)=pending"]);
  assert.match(ci({ looks: [[]], down: true }), /error connecting/);
  assert.match(ci({ looks: [[]] }, ["o/r", "abc"]), /usage/);
});
