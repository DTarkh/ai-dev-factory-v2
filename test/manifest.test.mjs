import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { PLUGIN } from "./helpers.mjs";

const json = (path) => JSON.parse(readFileSync(join(PLUGIN, path), "utf8"));

test("plugin and marketplace manifests agree", () => {
  const plugin = json(".claude-plugin/plugin.json");
  assert.equal(plugin.name, "ai-factory");
  assert.match(plugin.version, /^\d+\.\d+\.\d+$/);
  assert.equal(json("package.json").version, plugin.version);
  const [entry] = json(".claude-plugin/marketplace.json").plugins;
  assert.deepEqual([entry.name, entry.source], ["ai-factory", "./"]);
});
