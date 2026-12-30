// What a change to a shared file (package.json, Makefile, pyproject.toml, Cargo.toml) does to
// the checks. Other changes to these files, such as a new dependency or script, are normal.
import { basename, normalize } from "node:path";

// Tools that may keep their config inside package.json.
const PACKAGE_CONFIG = ["eslintConfig", "prettier", "jest", "mocha", "ava", "nyc", "c8"];
const TOML_SECTIONS = {
  "pyproject.toml":
    /^tool\.(ruff|mypy|pyright|basedpyright|pytest|coverage|importlinter|pylint|flake8|black|isort)\b/,
  "Cargo.toml": /^(workspace\.)?lints\b/,
};
const MAKEFILE = /^(GNUm|M|m)akefile$/;

const words = (text) => text.match(/[\w:.@/*-]+/g) ?? [];
const segments = (text) => text.split(/&&|\|\||[;|\n]/).map((s) => s.trim());

// The scripts the checks run, and the scripts those run in turn. `calls` gives the names a
// text can run.
function reached(checks, scripts, calls) {
  const found = new Set();
  const visit = (text) => {
    for (const word of calls(text))
      for (const name of Object.keys(scripts)) {
        const hit =
          name === word || (word.endsWith("*") && name.startsWith(word.slice(0, -1)));
        if (!hit || found.has(name)) continue;
        found.add(name);
        visit(scripts[name]);
      }
  };
  checks.forEach(visit);
  return found;
}

const changed = (names, before, after) =>
  [...names].filter((name) => before[name] !== after[name]);

// --- package.json ---

// `vite build` runs a tool, `npm run build` a script: only these commands run scripts.
const RUNNER =
  /(^|[\s"'])(npm|pnpm|yarn|bun|npm-run-all2?|run-[sp]|turbo|nx|lerna|concurrently)\s(?!\s*(exec|dlx|x)\s)|\bnode\s+--run\b/;
const npmCalls = (text) =>
  segments(text)
    .filter((s) => RUNNER.test(s))
    .flatMap(words)
    .map((w) => w.replace(/^npm:/, "").replace(/^(t|tst)$/, "test"));

function packageChanges(before, after, checks) {
  const [old, now] = [before, after].map((text) => JSON.parse(text || "{}"));
  const [was, is] = [old, now].map((p) => p.scripts ?? {});
  const names = [...reached(checks, was, npmCalls)].flatMap((n) => [n, `pre${n}`, `post${n}`]);
  return [
    ...changed(new Set(names), was, is).map((n) => `script ${n}`),
    ...PACKAGE_CONFIG.filter((k) => JSON.stringify(old[k]) !== JSON.stringify(now[k])),
  ];
}

// --- Makefile ---

// Each target with its prerequisites and recipe, and each variable.
function parseMake(text) {
  const targets = {};
  const variables = {};
  let current = [];
  for (const line of text.replace(/\\\n\s*/g, " ").split("\n")) {
    const variable = /^(?:(?:export|override)\s+)*([\w.-]+)\s*(?:::?|[+?!])?=(.*)/.exec(line);
    const rule = /^([^\s#:=][^:=]*):(?!=)/.exec(line);
    if (variable) {
      variables[variable[1]] = `${variables[variable[1]] ?? ""}${line}\n`;
      current = [];
    } else if (rule) {
      current = rule[1].trim().split(/\s+/);
      for (const name of current)
        targets[name] = `${targets[name] ?? ""}${line.slice(rule[0].length)}\n`;
    } else if (/^\s/.test(line)) for (const name of current) targets[name] += `${line}\n`;
    else if (line.trim() && !line.startsWith("#")) current = [];
  }
  for (const name of Object.keys(targets)) targets[name] = targets[name].trimEnd();
  return { targets, variables };
}

// A target's first line holds its prerequisites; a recipe runs other targets through make.
const makeCalls = (text) =>
  words(
    [text.split("\n")[0], ...(text.match(/(\bmake\b|\$[({]MAKE[)}]).*/g) ?? [])].join(" "),
  );
const variableCalls = (text) =>
  [...text.matchAll(/\$[({]([\w.-]+)[)}]/g)].map(([, name]) => name);
const makeChecks = (checks) => checks.filter((c) => /\bmake\b/.test(c));

function makeChanges(before, after, checks) {
  const [was, is] = [before, after].map(parseMake);
  const used = reached(makeChecks(checks), was.targets, makeCalls);
  const variables = reached(
    [...used].map((name) => was.targets[name]),
    was.variables,
    variableCalls,
  );
  return [
    ...changed(used, was.targets, is.targets).map((n) => `target ${n}`),
    ...changed(variables, was.variables, is.variables).map((n) => `variable ${n}`),
  ];
}

// --- TOML ---

// The wanted sections, also when they are written as dotted keys of another one.
function sections(text, wanted) {
  const found = {};
  let header = "";
  let name = null;
  for (const line of text.split("\n")) {
    const opened = /^\s*\[\[?\s*([A-Za-z][^\]]*?)\s*\]/.exec(line)?.[1];
    const key = /^\s*([\w-]+(?:\.[\w"'-]+)*)\s*=/.exec(line)?.[1];
    if (opened) name = wanted.test((header = opened)) ? header : null;
    else if (key && !wanted.test(header)) {
      const full = header ? `${header}.${key}` : key;
      name = wanted.test(full) ? full : null;
    }
    if (name && line.trim()) found[name] = `${found[name] ?? ""}${line.trim()}\n`;
  }
  return found;
}

function tomlChanges(before, after, wanted) {
  const [was, is] = [before, after].map((text) => sections(text, wanted));
  return changed(new Set([...Object.keys(was), ...Object.keys(is)]), was, is).map(
    (n) => `section ${n}`,
  );
}

// --- what the guard uses ---

export const isSharedFile = (path) => {
  const file = basename(path);
  return file === "package.json" || Object.hasOwn(TOML_SECTIONS, file) || MAKEFILE.test(file);
};

// The parts of a shared file that decide what the checks do and that differ.
export function checkChanges(path, before, after, checks) {
  const file = basename(path);
  try {
    if (file === "package.json") return packageChanges(before, after, checks);
    if (MAKEFILE.test(file)) return makeChanges(before, after, checks);
    return tomlChanges(before, after, TOML_SECTIONS[file]);
  } catch {
    return ["unreadable"]; // a human decides
  }
}

// The files the checks run as a script, such as scripts/check.sh. `read` gives a file of the
// worktree's root, or "".
export function checkFiles(checks, read) {
  let scripts = {};
  try {
    scripts = JSON.parse(read("package.json") || "{}").scripts ?? {};
  } catch {
    // the checks fail on it
  }
  const { targets } = parseMake(read("Makefile"));
  const texts = [
    ...checks,
    ...[...reached(checks, scripts, npmCalls)].map((n) => scripts[n]),
    ...[...reached(makeChecks(checks), targets, makeCalls)].map((n) =>
      targets[n].split("\n").slice(1).join("\n"),
    ),
  ];
  const run =
    /^[@-]?(?:\w+=\S+\s+)*(?:(?:npx|uv run|poetry run)\s+)?(?:(?:bash|sh|zsh|node|tsx|ts-node|bun|python3?|ruby|perl)\s+(?:-\S+\s+)*)?["']?((?:\.\/)?[\w@-][\w@./-]*\.\w+|\.\/[\w@./-]+)/;
  return new Set(
    texts
      .flatMap(segments)
      .map((s) => run.exec(s)?.[1])
      .filter(Boolean)
      .map(normalize),
  );
}
