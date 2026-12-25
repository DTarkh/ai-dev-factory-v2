import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { test } from "node:test";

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
