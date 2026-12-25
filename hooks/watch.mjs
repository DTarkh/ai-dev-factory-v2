// Session start: watches the project's GitHub issues while Claude Code is open, if this
// computer said yes in setup. The watcher ends by itself after the last session closes.
import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  addSession,
  isRunning,
  logFile,
  readWatcher,
  wantsWatcher,
} from "../runner/watcher.mjs";
import { isHeadless, readInput, readJson } from "./lib.mjs";

const PLUGIN = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// What belongs to this session only. Login and provider settings stay.
const SESSION_ENV =
  /^(CLAUDECODE|CLAUDE_(PID|EFFORT|ENV_FILE|PROJECT_DIR|PLUGIN_\w+)|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|SSE_PORT|(CHILD|MESSAGING|SESSION|STARTER)_\w+))$/;

function watch() {
  const input = readInput();
  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd;
  // `claude -p` has no one to watch for: it is a script, or the watcher's own run.
  if (isHeadless() || process.env.CLAUDE_CODE_ENTRYPOINT?.startsWith("sdk"))
    return null;
  if (!wantsWatcher(root)) return null;
  const config = readJson(join(root, ".ai-factory", "config.json"));
  const say = ["startup", "resume"].includes(input.source)
    ? (text) => `AI Factory: ${text}`
    : () => null;
  if (!config?.headless)
    return say(
      "not watching GitHub issues, because `headless` is missing in this branch's .ai-factory/config.json.",
    );

  // The hook runs without a shell, so its parent is Claude Code.
  addSession(root, process.ppid);
  const version = readJson(join(PLUGIN, ".claude-plugin", "plugin.json")).version;
  const watcher = readWatcher(root);
  // After an update a new watcher takes over, and the old one ends after its current run.
  if (!isRunning(watcher) || watcher.version !== version) {
    const log = openSync(logFile(root), "w");
    spawn(
      process.execPath,
      [join(PLUGIN, "runner", "run.mjs"), "watch", "1", "--on-host", "--while-open"],
      {
        cwd: root,
        detached: true,
        stdio: ["ignore", log, log],
        env: Object.fromEntries(
          Object.entries(process.env).filter(([key]) => !SESSION_ENV.test(key)),
        ),
      },
    ).unref();
    closeSync(log);
  }
  return say(
    `watching GitHub issues of ${config.repo} while Claude Code is open. Label one \`ai-ready\` to start a job.${
      watcher?.problem ? ` The last look failed: ${watcher.problem}` : ""
    }`,
  );
}

try {
  const systemMessage = watch();
  if (systemMessage) console.log(JSON.stringify({ systemMessage }));
} catch (error) {
  console.log(
    JSON.stringify({
      systemMessage: `AI Factory: couldn't start watching GitHub issues: ${error.message}`,
    }),
  );
}
