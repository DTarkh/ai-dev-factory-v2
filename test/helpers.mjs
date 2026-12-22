import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { readDb } from "../hooks/audit-db.mjs";

export const PLUGIN = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const FAKE_BIN = join(PLUGIN, "test", "fixtures", "bin");

export const tmpDir = () => realpathSync(mkdtempSync(join(tmpdir(), "aif-")));

export function sh(cwd, cmd, args) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

// A repo with a bare "origin" beside it and main pushed.
export function makeRepo({ files = {}, config } = {}) {
  const base = tmpDir();
  const origin = join(base, "origin.git");
  const root = join(base, "repo");
  sh(base, "git", ["init", "-q", "--bare", "-b", "main", origin]);
  sh(base, "git", ["init", "-q", "-b", "main", root]);
  sh(root, "git", ["config", "user.name", "Test"]);
  sh(root, "git", ["config", "user.email", "test@example.invalid"]);
  const all = { "README.md": "# test\n", ...files };
  if (config) all[".ai-factory/config.json"] = `${JSON.stringify(config, null, 2)}\n`;
  for (const [path, content] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  sh(root, "git", ["add", "-A"]);
  sh(root, "git", ["commit", "-qm", "init"]);
  sh(root, "git", ["remote", "add", "origin", origin]);
  sh(root, "git", ["push", "-q", "-u", "origin", "main"]);
  return { root, origin };
}

// A job worktree on branch factory/<id>, outside the repo.
export function addWorktree(root, id) {
  const ws = join(dirname(root), "worktrees", id);
  sh(root, "git", ["worktree", "add", "-q", "-b", `factory/${id}`, ws, "origin/main"]);
  return ws;
}

export const SESSION = "11111111-1111-1111-1111-111111111111";

// A repo with config, a worktree for job j1 and its status.json owned by SESSION.
export function project(extra = {}) {
  const repo = makeRepo({
    config: {
      version: 1,
      baseBranch: "main",
      commands: { checks: ['node -e "process.exit(0)"'] },
    },
  });
  const ws = addWorktree(repo.root, "j1");
  const dir = join(repo.root, ".ai-factory", "data", "jobs", "j1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "status.json"),
    JSON.stringify({
      id: "j1",
      sessionId: SESSION,
      stage: "build",
      workspace: ws,
      branch: "factory/j1",
      baseBranch: "main",
      prUrl: null,
      ...extra,
    }),
  );
  return { ...repo, ws, dir };
}

export function hook(name, root, input, env = {}) {
  return spawnSync("node", [join(PLUGIN, "hooks", `${name}.mjs`)], {
    input: JSON.stringify({
      session_id: SESSION,
      cwd: root,
      transcript_path: "/x/t.jsonl",
      ...input,
    }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: root, ...env },
    encoding: "utf8",
  });
}

// One assistant line of a transcript.
export const answer = (id, timestamp, usage, model = "claude-opus-5-6") => ({
  type: "assistant",
  timestamp,
  message: { id, model, usage },
});

// A transcript file with the given lines (objects, or raw text).
export function transcript(lines, file = join(tmpDir(), "t.jsonl")) {
  writeFileSync(
    file,
    lines
      .map((l) => (typeof l === "string" ? l : JSON.stringify(l)))
      .join("\n"),
  );
  return file;
}

// Everything in a project's audit database.
export const auditOf = (root) =>
  readDb(
    root,
    (db) => ({
      jobs: db.prepare("select * from jobs").all(),
      steps: db.prepare("select * from steps order by id").all(),
      events: db
        .prepare("select * from events order by id")
        .all()
        .map((e) => ({ ...e, detail: JSON.parse(e.detail_json) })),
      artifacts: db.prepare("select * from artifacts order by name").all(),
    }),
    null,
  );

// Text meant for humans that skills and agents must not contain: box drawings, arrow diagrams.
export const HUMAN_ONLY = [/[┌┐└┘│─▼►◄]/, /```text\n[^`]*→[^`]*```/];
