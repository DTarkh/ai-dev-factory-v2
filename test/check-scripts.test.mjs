import assert from "node:assert/strict";
import { test } from "node:test";

import { checkChanges, checkFiles, isSharedFile } from "../hooks/check-scripts.mjs";

const pkg = (scripts, rest = {}) => JSON.stringify({ name: "a", scripts, ...rest }, null, 2);

test("package.json: only what the checks run counts", () => {
  const scripts = {
    lint: "npm run lint:js && steiger ./src",
    "lint:js": "eslint .",
    test: "vitest run",
    all: "run-s check:*",
    "check:a": "a",
    dev: "vite",
  };
  const checks = ["npm run lint", "npm test", "npm run all"];
  const diff = (after, rest) => checkChanges("package.json", pkg(scripts), pkg(after, rest), checks);

  assert.deepEqual(diff({ ...scripts, dev: "vite --host", extra: "x" }), []);
  assert.deepEqual(diff(scripts, { dependencies: { zod: "4" } }), []);
  assert.deepEqual(diff({ ...scripts, lint: "npm run lint:js" }), ["script lint"]);
  assert.deepEqual(diff({ ...scripts, "lint:js": "true" }), ["script lint:js"]);
  assert.deepEqual(diff({ ...scripts, "check:a": "true" }), ["script check:a"]);
  assert.deepEqual(diff({ ...scripts, pretest: "rm -r src/x" }), ["script pretest"]);
  assert.deepEqual(diff(scripts, { jest: { bail: 0 } }), ["jest"]);
  const { test: _, ...without } = scripts;
  assert.deepEqual(diff(without), ["script test"]);
});

test("package.json: a new file is fine, an unreadable one is not", () => {
  assert.deepEqual(checkChanges("packages/b/package.json", "", pkg({ lint: "x" }), ["npm run lint"]), []);
  assert.deepEqual(checkChanges("package.json", pkg({}), "{", []), ["unreadable"]);
});

test("package.json: a tool's own words are not script names", () => {
  const diff = (lint, name, checks = ["npm run lint"]) =>
    checkChanges("package.json", pkg({ lint, [name]: "a" }), pkg({ lint, [name]: "b" }), checks);
  assert.deepEqual(diff("eslint *", "dev"), []);
  assert.deepEqual(diff("vite build", "build"), []);
  assert.deepEqual(diff("npx vite build", "build"), []);
  assert.deepEqual(diff("pnpm exec vite build", "build"), []);
  for (const call of [
    "npm run build",
    "CI=1 yarn build",
    "eslint . && pnpm -r build",
    "turbo run build",
    "node --run build",
    'concurrently "npm:build"',
  ])
    assert.deepEqual(diff(call, "build"), ["script build"], call);
  assert.deepEqual(diff("x", "test", ["npm t"]), ["script test"]);
});

test("Makefile: the variables those targets use", () => {
  const make = (lint, other = "1") =>
    `TOOL := golangci-lint\nLINT ?= $(TOOL) run\nOTHER = ${other}\n\nlint:\n\t$(LINT)\n`.replace(
      "golangci-lint",
      lint,
    );
  const diff = (after) => checkChanges("Makefile", make("golangci-lint"), after, ["make lint"]);
  assert.deepEqual(diff(make("true")), ["variable TOOL"]);
  assert.deepEqual(diff(make("golangci-lint", "2")), []);
});

test("the files the checks run", () => {
  const files = {
    "package.json": pkg({ lint: "eslint src/a.js && node --no-warnings scripts/fsd.mjs", dev: "node dev.mjs" }),
    Makefile: "check:\n\t@./scripts/check.sh fast\n",
  };
  const found = checkFiles(
    ["npm run lint", "make check", "bash ci/run.sh", "npx tsc -p tsconfig.app.json"],
    (f) => files[f] ?? "",
  );
  assert.deepEqual([...found].sort(), ["ci/run.sh", "scripts/check.sh", "scripts/fsd.mjs"]);
});

test("Makefile: the targets the checks run, with their prerequisites", () => {
  const make = (lint, run = "go run .") =>
    `GO := go\n.PHONY: lint vet run\n\nlint: vet\n\tgolangci-lint run\n\nvet:\n\t${lint}\n\nrun:\n\t${run}\n`;
  const diff = (after, checks = ["make lint"]) =>
    checkChanges("Makefile", make("go vet ./..."), after, checks);
  assert.deepEqual(diff(make("go vet ./...", "go run ./cmd")), []);
  assert.deepEqual(diff(make("true")), ["target vet"]);
  assert.deepEqual(diff(make("true"), ["go test ./..."]), []);
  const nested = (vet) => `lint:\n\t$(MAKE) vet\n\nvet:\n\t${vet}\n`;
  assert.deepEqual(checkChanges("Makefile", nested("go vet"), nested("true"), ["make lint"]), [
    "target vet",
  ]);
});

test("pyproject.toml and Cargo.toml: only the tool sections", () => {
  const py = (deps, rules) =>
    `[project]\ndependencies = [\n  "${deps}",\n]\n\n[tool.ruff.lint]\nselect = ["${rules}"]\n\n[tool.other]\nx = 1\n`;
  const diff = (after) => checkChanges("pyproject.toml", py("a", "E"), after, []);
  assert.deepEqual(diff(py("b", "E")), []);
  assert.deepEqual(diff(py("a", "F")), ["section tool.ruff.lint"]);
  assert.deepEqual(
    diff(`${py("a", "E")}\n[[tool.importlinter.contracts]]\nname = "x"\n`),
    ["section tool.importlinter.contracts"],
  );
  const dotted = (rules, x) => `[tool]\nother.x = ${x}\nruff.lint.select = [\n  "${rules}",\n]\n`;
  const dottedDiff = (after) => checkChanges("pyproject.toml", dotted("E", 1), after, []);
  assert.deepEqual(dottedDiff(dotted("F", 1)), ["section tool.ruff.lint.select"]);
  assert.deepEqual(dottedDiff(dotted("E", 2)), []);
  assert.deepEqual(
    checkChanges("Cargo.toml", '[lints.clippy]\nall = "deny"\n', "[package]\n", []),
    ["section lints.clippy"],
  );
});

test("only these files are shared", () => {
  for (const f of ["package.json", "a/b/package.json", "Makefile", "pyproject.toml", "Cargo.toml"])
    assert.ok(isSharedFile(f), f);
  for (const f of ["src/a.js", "package-lock.json", "toString"]) assert.ok(!isSharedFile(f), f);
});
