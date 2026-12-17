import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
