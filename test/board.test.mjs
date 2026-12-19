import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { buildBoard, serveBoard } from "../dashboard/board.mjs";
import { makeRepo, PLUGIN } from "./helpers.mjs";

function repoWithJob() {
  const { root } = makeRepo();
  const dir = join(root, ".ai-factory", "data", "jobs", "j1");
  mkdirSync(join(dir, "round-1"), { recursive: true });
  writeFileSync(
    join(dir, "status.json"),
    JSON.stringify({
      id: "j1",
      stage: "review",
      round: 1,
      reviews: { reviewer: "pending" },
      roundReasons: { 1: "first build" },
      task: { title: "Add dark mode" },
      createdAt: "2026-01-01T00:00:00Z",
    }),
  );
  writeFileSync(join(dir, "task.md"), "# Add dark mode\n");
  writeFileSync(join(dir, "round-1", "checks.md"), "GATE: PASS\n");
  return root;
}

test("buildBoard reads jobs, rounds and files", () => {
  const [job] = buildBoard(repoWithJob()).jobs;
  assert.equal(job.title, "Add dark mode");
  assert.deepEqual(job.rounds, [
    {
      round: 1,
      gate: "PASS",
      reviews: { reviewer: "pending" },
      reason: "first build",
    },
  ]);
  assert.ok(job.files.some((f) => f.path === "task.md"));
});

test("a written review shows its verdict", () => {
  const root = repoWithJob();
  writeFileSync(
    join(root, ".ai-factory", "data", "jobs", "j1", "round-1", "review.md"),
    "VERDICT: CHANGES\n",
  );
  assert.deepEqual(buildBoard(root).jobs[0].rounds[0].reviews, {
    reviewer: "CHANGES",
  });
});

test("server answers the page, board.json and job files, nothing outside", async () => {
  const server = serveBoard(repoWithJob(), 0);
  await new Promise((done) => server.once("listening", done));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.match(await (await fetch(`${base}/`)).text(), /<html/i);
    assert.equal(
      (await (await fetch(`${base}/board.json`)).json()).jobs[0].id,
      "j1",
    );
    assert.equal(
      await (await fetch(`${base}/jobs/j1/task.md`)).text(),
      "# Add dark mode\n",
    );
    assert.equal(
      (await fetch(`${base}/jobs/j1/..%2F..%2F..%2Fconfig.json`)).status,
      404,
    );
  } finally {
    server.close();
  }
});

test("serve.mjs start prints the URL; stop stops it", async () => {
  const root = repoWithJob();
  const script = join(PLUGIN, "dashboard", "serve.mjs");
  const start = spawnSync("node", [script, "start", "4198"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(start.status, 0, start.stderr);
  assert.equal(start.stdout.trim(), "http://127.0.0.1:4198/");
  assert.equal((await fetch("http://127.0.0.1:4198/board.json")).status, 200);
  assert.equal(
    spawnSync("node", [script, "stop"], {
      cwd: root,
      encoding: "utf8",
    }).stdout.trim(),
    "stopped",
  );
});

test("the board has a column for every stage the job skill writes", () => {
  const skill = readFileSync(join(PLUGIN, "skills", "job", "SKILL.md"), "utf8");
  const line = skill.split("\n").find((l) => l.startsWith("- `stage`:"));
  const stages = [...line.matchAll(/`([a-z-]+)`/g)].map((m) => m[1]).slice(1);
  const html = readFileSync(join(PLUGIN, "dashboard", "index.html"), "utf8");
  const columns = [...html.matchAll(/\{ stage: '([a-z-]+)'/g)].map((m) => m[1]);
  assert.ok(stages.length > 5);
  assert.deepEqual(stages.filter((s) => !columns.includes(s)), []);
});
