import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import {
  addSession,
  isRunning,
  processOf,
  readWatcher,
  writeWatcher,
} from "../runner/watcher.mjs";
import { FAKE_BIN, hook, PLUGIN, tmpDir } from "./helpers.mjs";

const VERSION = JSON.parse(
  readFileSync(join(PLUGIN, ".claude-plugin/plugin.json"), "utf8"),
).version;

function project({ watchIssues = true, headless = {} } = {}) {
  const root = tmpDir();
  mkdirSync(join(root, ".ai-factory/data"), { recursive: true });
  const put = (name, value) =>
    writeFileSync(join(root, ".ai-factory", name), JSON.stringify(value));
  put("config.json", { repo: "o/r", headless });
  if (watchIssues !== null) put("data/local.json", { watchIssues });
  writeFileSync(
    join(root, "gh.json"),
    JSON.stringify({ issues: {}, prs: {}, writers: [] }),
  );
  return root;
}
const envOf = (root) => ({
  PATH: `${FAKE_BIN}:${process.env.PATH}`,
  GH_STATE: join(root, "gh.json"),
  AI_FACTORY_HEADLESS: "",
  CLAUDE_CODE_ENTRYPOINT: "cli",
});
const open = (root, env = {}, source = "startup") => {
  const r = hook("watch", root, { source }, { ...envOf(root), ...env });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout).systemMessage : null;
};
async function until(what, check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await sleep(50);
  }
  assert.fail(`never happened: ${what}`);
}
const stop = async (watcher) => {
  process.kill(watcher.pid);
  await until("the watcher ends", () => !isRunning(watcher));
};
const watchDirect = (root) =>
  spawn(
    "node",
    [join(PLUGIN, "runner/run.mjs"), "watch", "0.002", "--on-host", "--while-open"],
    { cwd: root, stdio: "ignore", env: { ...process.env, ...envOf(root) } },
  );

test("nothing starts unless this computer said yes, or for claude -p", () => {
  for (const [root, env] of [
    [project({ watchIssues: null })],
    [project({ watchIssues: false })],
    [project(), { AI_FACTORY_HEADLESS: "1" }],
    [project(), { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }],
  ]) {
    assert.equal(open(root, env), null);
    assert.ok(!existsSync(join(root, ".ai-factory/data/sessions")));
  }
  const root = project({ headless: null });
  assert.match(open(root), /not watching.*`headless` is missing/);
  assert.equal(readWatcher(root), null);
});

test("a session starts one watcher; a second session uses it; an update replaces it", async () => {
  const root = project();
  assert.match(open(root), /watching GitHub issues of o\/r.*`ai-ready`/);
  await until("a watcher", () => isRunning(readWatcher(root)));
  const first = readWatcher(root);
  assert.equal(first.version, VERSION);
  assert.equal(open(root, {}, "clear"), null, "no message in the middle of a session");
  open(root);
  await sleep(300);
  assert.equal(readWatcher(root).pid, first.pid);

  writeWatcher(root, { ...first, version: "0.0.1" });
  open(root);
  await until("a new watcher", () => readWatcher(root).pid !== first.pid);
  await stop(first);
  await stop(readWatcher(root));
});

test("the watcher ends after the last session, and keeps the last problem for the user", async () => {
  const root = project();
  writeFileSync(join(root, "gh.json"), JSON.stringify({ down: true }));
  const session = spawn("sleep", ["60"]);
  addSession(root, session.pid);
  const watcher = watchDirect(root);
  const ended = new Promise((done) => watcher.on("exit", done));
  await until("a problem", () => readWatcher(root)?.problem);
  assert.equal(watcher.exitCode, null, "a failed look doesn't end it");
  session.kill();
  assert.equal(await ended, 0);
  assert.equal(isRunning(readWatcher(root)), false);

  assert.match(open(root), /The last look failed: .*error connecting/);
  await until("a watcher", () => isRunning(readWatcher(root)));
  await stop(readWatcher(root));
});

test("the newest watcher is in charge", async () => {
  const root = project();
  addSession(root, process.pid);
  const old = watchDirect(root);
  const ended = new Promise((done) => old.on("exit", done));
  await until("the old one", () => readWatcher(root)?.pid === old.pid);
  const next = watchDirect(root);
  assert.equal(await ended, 0);
  assert.equal(readWatcher(root).pid, next.pid);
  next.kill();
});

test("a process id used again by another program doesn't count", () => {
  const me = processOf(process.pid);
  assert.ok(isRunning(me));
  assert.ok(!isRunning({ ...me, started: "Thu Jan  1 00:00:00 1970" }));
  assert.ok(!isRunning({ pid: process.pid }));
});
