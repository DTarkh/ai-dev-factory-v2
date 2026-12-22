import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";

import { buildBoard, serveBoard } from "../dashboard/board.mjs";
import { withDb } from "../hooks/audit-db.mjs";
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

test("a low-risk job has no reviewer; an older one is unknown", () => {
  const root = repoWithJob();
  assert.equal(buildBoard(root).jobs[0].reviewers, null);
  const path = join(root, ".ai-factory", "data", "jobs", "j1", "status.json");
  const status = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...status, route: "low", reviews: {} }));
  const [job] = buildBoard(root).jobs;
  assert.deepEqual([job.reviewers, job.rounds[0].reviews], [{}, {}]);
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

test("cost and audit log come from the database; without one, both are empty", async () => {
  const root = repoWithJob();
  assert.equal(buildBoard(root).jobs[0].costUsd, null);
  const server = serveBoard(root, 0);
  await new Promise((done) => server.once("listening", done));
  const audit = async () =>
    (
      await fetch(
        `http://127.0.0.1:${server.address().port}/jobs/j1/audit.json`,
      )
    ).json();
  try {
    assert.deepEqual(await audit(), { agents: [], timeline: [] });
    withDb(root, (db) =>
      db.exec(`
        insert into jobs (id, stage, started_at) values ('j1', 'review', 't0');
        insert into steps (job_id, session_id, agent, model, messages, cost_usd, started_at)
          values ('j1', 's', 'orchestrator', 'claude-opus-5-6', 3, 1.5, 't0'),
                 ('j1', 's', 'builder', 'claude-opus-5-6', 2, 0.25, 't1'),
                 ('j1', 's', 'reviewer', null, 0, null, 't2');
        insert into events (job_id, step_id, ts, kind, detail_json)
          values ('j1', 2, 't1', 'command', '{"command":"npm test","ok":true}');`),
    );
    const [job] = buildBoard(root).jobs;
    assert.deepEqual([job.costUsd, job.costPartial], [1.75, false]);
    assert.deepEqual(
      job.trail.map((t) => t.title),
      ["builder is working", "reviewer is working"],
    );
    const { agents, timeline } = await audit();
    assert.ok(timeline.some((t) => t.commands?.[0].command === "npm test"));
    assert.deepEqual(
      agents.map((a) => a.agent),
      ["orchestrator", "builder"],
    );
    withDb(root, (db) =>
      db.exec("update steps set cost_usd = null where agent = 'builder'"),
    );
    const [partial] = buildBoard(root).jobs;
    assert.deepEqual([partial.costUsd, partial.costPartial], [1.5, true]);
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

const SERVE = join(PLUGIN, "dashboard", "serve.mjs");
// Async, so a server inside this process can answer while the script runs.
const serve = (cwd, args, env = {}) =>
  new Promise((done) =>
    execFile(
      "node",
      [SERVE, ...args],
      { cwd, env: { ...process.env, ...env } },
      (err, stdout, stderr) =>
        done({ status: err ? err.code : 0, stdout: stdout.trim(), stderr }),
    ),
  );

test("two projects get their own boards; a second start reuses the first", async () => {
  const [a, b] = [repoWithJob(), repoWithJob()];
  try {
    const first = await serve(a, ["start"]);
    const second = await serve(b, ["start"]);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(second.status, 0, second.stderr);
    assert.notEqual(first.stdout, second.stdout);
    assert.equal((await serve(a, ["start"])).stdout, first.stdout);
    assert.equal((await serve(b, ["start"])).stdout, second.stdout);
  } finally {
    await serve(a, ["stop"]);
    await serve(b, ["stop"]);
  }
});

test("start refuses a port another server uses", async () => {
  const other = createServer((_, res) => res.end("my app"));
  await new Promise((done) => other.listen(0, "127.0.0.1", done));
  try {
    const start = await serve(repoWithJob(), [
      "start",
      String(other.address().port),
    ]);
    assert.equal(start.status, 1);
    assert.match(start.stderr, /in use/);
  } finally {
    other.close();
  }
});

test("requests keep the board running; without them it stops and removes its pid file", async () => {
  const root = repoWithJob();
  const pidFile = join(root, ".ai-factory", "data", "board.pid");
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const start = await serve(root, ["start"], {
    AI_FACTORY_BOARD_IDLE_MS: "1500",
  });
  assert.equal(start.status, 0, start.stderr);
  for (let i = 0; i < 8; i++) {
    await wait(300);
    assert.equal((await fetch(start.stdout, { method: "HEAD" })).status, 200);
  }
  for (let i = 0; i < 50 && existsSync(pidFile); i++) await wait(100);
  assert.ok(!existsSync(pidFile));
  await wait(100);
  await assert.rejects(fetch(start.stdout));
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
