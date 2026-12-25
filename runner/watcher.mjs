// The watcher that runs on a person's own computer while Claude Code is open in the project.
// Everything here is per computer, so it lives in .ai-factory/data, which git ignores:
//   local.json            { watchIssues }: this computer's answer from setup
//   sessions/<pid>.json   the open Claude Code sessions
//   watcher.json          the watcher in charge, and why its last look failed
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { readJson } from "../hooks/lib.mjs";

const dataDir = (root) => join(root, ".ai-factory", "data");
const sessionsDir = (root) => join(dataDir(root), "sessions");
const watcherFile = (root) => join(dataDir(root), "watcher.json");
export const logFile = (root) => join(dataDir(root), "watcher.log");

// A process id is used again after a restart. Together with its start time it is unique.
export function processOf(pid) {
  const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
  });
  return { pid, started: r.stdout?.trim() ?? "" };
}
export const isRunning = (p) =>
  Boolean(p?.pid && p.started) && processOf(p.pid).started === p.started;

export const wantsWatcher = (root) =>
  readJson(join(dataDir(root), "local.json"))?.watchIssues === true;

export function addSession(root, pid) {
  mkdirSync(sessionsDir(root), { recursive: true });
  writeFileSync(
    join(sessionsDir(root), `${pid}.json`),
    JSON.stringify(processOf(pid)),
  );
}

export function anySessionOpen(root) {
  let open = false;
  mkdirSync(sessionsDir(root), { recursive: true });
  for (const name of readdirSync(sessionsDir(root))) {
    const file = join(sessionsDir(root), name);
    if (isRunning(readJson(file))) open = true;
    else rmSync(file, { force: true });
  }
  return open;
}

export const readWatcher = (root) => readJson(watcherFile(root));
export const writeWatcher = (root, watcher) =>
  writeFileSync(watcherFile(root), JSON.stringify(watcher));
