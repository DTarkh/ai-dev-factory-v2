// node serve.mjs start [port] | stop | run <port>. The working directory is the project root.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { serveBoard } from "./board.mjs";

const root = process.cwd();
const data = join(root, ".ai-factory", "data");
const pidFile = join(data, "board.pid");
const [action = "start", portArg] = process.argv.slice(2);
const port = Number(portArg) || 4173;
const url = `http://127.0.0.1:${port}/`;

const answers = async () => {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(500) })).ok;
  } catch {
    return false;
  }
};

if (action === "run") {
  serveBoard(root, port);
} else if (action === "stop") {
  if (existsSync(pidFile)) {
    try {
      process.kill(Number(readFileSync(pidFile, "utf8").trim()), "SIGTERM");
    } catch {
      // already stopped
    }
    rmSync(pidFile, { force: true });
    console.log("stopped");
  } else {
    console.log("not running");
  }
} else if (action === "start") {
  if (!(await answers())) {
    mkdirSync(data, { recursive: true });
    const log = openSync(join(data, "board.log"), "a");
    const child = spawn(
      process.execPath,
      [fileURLToPath(import.meta.url), "run", String(port)],
      { cwd: root, detached: true, stdio: ["ignore", log, log] },
    );
    writeFileSync(pidFile, `${child.pid}\n`);
    child.unref();
    for (let i = 0; i < 50 && !(await answers()); i++)
      await new Promise((done) => setTimeout(done, 100));
    if (!(await answers())) {
      console.error(
        `the dashboard did not start; see ${join(data, "board.log")}`,
      );
      process.exit(1);
    }
  }
  console.log(url);
} else {
  console.error("usage: node serve.mjs start [port] | stop");
  process.exit(1);
}
