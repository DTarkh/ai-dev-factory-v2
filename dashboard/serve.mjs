// node serve.mjs start [port] | stop | run <port>. The working directory is the project root.
// Without a port, start uses this project's running board, or the first free port from 4173.
// The server stops by itself after 15 minutes without a request.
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

import { ROOT_HEADER, serveBoard } from "./board.mjs";

const root = process.cwd();
const data = join(root, ".ai-factory", "data");
const pidFile = join(data, "board.pid");
const [action = "start", portArg] = process.argv.slice(2);
const FIRST_PORT = 4173;
const ports = Number(portArg)
  ? [Number(portArg)]
  : Array.from({ length: 10 }, (_, i) => FIRST_PORT + i);
const idleMs = Number(process.env.AI_FACTORY_BOARD_IDLE_MS) || 15 * 60_000;
const urlOf = (port) => `http://127.0.0.1:${port}/`;

// "ours": this project's board. "taken": any other server.
const probe = async (port) => {
  try {
    const res = await fetch(urlOf(port), {
      method: "HEAD",
      signal: AbortSignal.timeout(500),
    });
    return res.headers.get(ROOT_HEADER) === encodeURIComponent(root)
      ? "ours"
      : "taken";
  } catch (err) {
    return err.cause?.code === "ECONNREFUSED" ? "free" : "taken";
  }
};

const removeOwnPidFile = () => {
  if (
    existsSync(pidFile) &&
    readFileSync(pidFile, "utf8").trim() === String(process.pid)
  )
    rmSync(pidFile, { force: true });
};

if (action === "run") {
  const server = serveBoard(root, ports[0]);
  const idle = setTimeout(() => {
    removeOwnPidFile();
    process.exit(0);
  }, idleMs);
  server.on("request", () => idle.refresh());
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
  const states = await Promise.all(ports.map(probe));
  let port = ports[states.indexOf("ours")];
  if (!port) {
    port = ports[states.indexOf("free")];
    if (!port) {
      console.error(
        `no free port for the dashboard: ${ports.join(", ")} in use by other servers`,
      );
      process.exit(1);
    }
    mkdirSync(data, { recursive: true });
    const log = openSync(join(data, "board.log"), "a");
    const child = spawn(
      process.execPath,
      [fileURLToPath(import.meta.url), "run", String(port)],
      { cwd: root, detached: true, stdio: ["ignore", log, log] },
    );
    writeFileSync(pidFile, `${child.pid}\n`);
    child.unref();
    for (let i = 0; i < 50 && (await probe(port)) !== "ours"; i++)
      await new Promise((done) => setTimeout(done, 100));
    if ((await probe(port)) !== "ours") {
      console.error(
        `the dashboard did not start; see ${join(data, "board.log")}`,
      );
      process.exit(1);
    }
  }
  console.log(urlOf(port));
} else {
  console.error("usage: node serve.mjs start [port] | stop");
  process.exit(1);
}
