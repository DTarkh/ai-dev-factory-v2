import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { test } from "node:test";

import { compareVersions } from "../evals/scorecard.mjs";
import { PLUGIN, sh } from "./helpers.mjs";

const json = (path) => JSON.parse(readFileSync(join(PLUGIN, path), "utf8"));

test("plugin and marketplace manifests agree", () => {
  const plugin = json(".claude-plugin/plugin.json");
  assert.equal(plugin.name, "ai-factory");
  assert.match(plugin.version, /^\d+\.\d+\.\d+$/);
  assert.equal(json("package.json").version, plugin.version);
  const [entry] = json(".claude-plugin/marketplace.json").plugins;
  assert.deepEqual([entry.name, entry.source], ["ai-factory", "./"]);
});

// Claude Code installs an update only when the version is new.
test("plugin files that aren't on GitHub yet come with a new version", (t) => {
  const git = (...args) => spawnSync("git", args, { cwd: PLUGIN, encoding: "utf8" });
  const published = git("show", "origin/main:.claude-plugin/plugin.json");
  if (published.status !== 0) return t.skip("origin/main isn't here");
  const shipped = [
    ...["agents", "container", "dashboard", "hooks", "runner", "skills", "templates"],
    ".claude-plugin",
  ];
  const changed = [
    ...git("diff", "--name-only", "origin/main", "--", ...shipped).stdout.split("\n"),
    ...git("ls-files", "-o", "--exclude-standard", "--", ...shipped).stdout.split("\n"),
  ].filter(Boolean);
  if (!changed.length) return;
  const [now, before] = [json(".claude-plugin/plugin.json"), JSON.parse(published.stdout)].map(
    (p) => p.version,
  );
  assert.ok(
    compareVersions(now, before) > 0,
    `raise the version in plugin.json and package.json: ${before} is on GitHub, and these differ: ${changed.join(", ")}`,
  );
});

// Files a maintainer keeps out of git with .git/info/exclude. A fresh clone lists none.
test("no public file names a local-only file", (t) => {
  if (!existsSync(join(PLUGIN, ".git"))) return t.skip("not a git checkout");
  const git = (...args) => sh(PLUGIN, "git", args);
  const exclude = join(PLUGIN, git("rev-parse", "--git-path", "info/exclude"));
  const secret = (existsSync(exclude) ? readFileSync(exclude, "utf8") : "")
    .split("\n")
    // Setup writes a CLAUDE.md in the user's repo, so that name is public.
    .filter((line) => line && !line.startsWith("#") && line !== "CLAUDE.md");
  if (!secret.length) return t.skip("no local-only files here");
  const found = [];
  for (const file of git("ls-files", "-co", "--exclude-standard").split("\n")) {
    if (!existsSync(join(PLUGIN, file))) continue;
    const words = readFileSync(join(PLUGIN, file), "utf8").match(/[\w./*-]+/g) ?? [];
    for (const word of new Set(words)) {
      const name = word.replace(/^\.\/|\.$/g, "");
      if (secret.some((p) => matchesGlob(name, p) || matchesGlob(name, `**/${p}`)))
        found.push(`${file}: ${name}`);
    }
  }
  assert.deepEqual(found, []);
});
