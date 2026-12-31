# Writing the coding standards

Two outputs: `.ai-factory/standards.md`, and a task for each tool that must check it.

## `.ai-factory/standards.md`

At most 40 lines:

```markdown
# Coding standards

ENFORCEMENT: new

<SCOPE>

## Architecture

- `<folder>`: <what belongs there>; may import from <folders>
- Old folders, nothing new goes in: `<folder>`

## Rules

- <one rule>. Example: `<path>`
```

- SCOPE, by the answer:
  - `new` and `guide`: "For new code. Old code keeps its style until a task changes it."
  - `all`: "For all code. Every file a job changes follows all the rules afterwards."
- Every line is a choice of the user, or something the code already does, with a real path as the example. A reviewer can answer it with yes or no.
- Leave out what a formatter, the type checker or a linter reports, and what `CLAUDE.md` or `AGENTS.md` already says. A choice contradicts one of them → ask which holds, and correct the other.
- A library the repo doesn't use yet → one line on where new code meets old code.
- The file exists → change only what the answers change. Keep the user's own lines.

## Standards tasks

`ENFORCEMENT: guide` → none. Otherwise one task per tool or library that is missing, or that is there but doesn't check the rule yet. Skip one that has a task already. Jobs start from GitHub's base branch, so the tool, its config and the check must arrive in one pull request: a task does that, setup doesn't.

| Rule | Tool | Old violations with `new` |
| ---- | ---- | ------------------------- |
| Strict types, TypeScript | `strict` and `noUncheckedIndexedAccess` | No baseline. Run the type check with the flags once: at most 20 errors → the task fixes them; more → leave that flag out and tell the user |
| Strict types, Python | mypy, strict | looser settings for the old modules |
| Strict linting, TypeScript | typescript-eslint `strictTypeChecked`; React: also `eslint-plugin-react-hooks` `recommended` | ESLint's suppressions file |
| Strict linting, other languages | the linter the repo uses, or the usual one (Ruff, golangci-lint, Clippy), with its rules for ignored errors and unsafe calls | its baseline or ignores per folder. golangci-lint reports only new issues; CI then needs the full git history |
| Outside data | the validation library the repo uses, or the usual one (TypeScript: Zod; Python: Pydantic) | none: the reviewer checks it, and strict linting reports untyped data |
| Feature-Sliced Design | Steiger, and the repo's linter for what Steiger skips (below) | no baseline: ignore the old folders |
| Import direction, JavaScript or TypeScript | ESLint's import restrictions when the repo uses ESLint, otherwise dependency-cruiser | the suppressions file, or dependency-cruiser's known violations |
| Import direction, Python | import-linter, a layers contract | its ignored imports |
| Import direction, Go | golangci-lint with depguard | as for linting |
| Effect | the Effect rules for Oxlint in `@effect/tsgo` | looser settings for the old folders |

- No tool can check a rule → no task: the reviewer checks it. With `all`, old code that breaks such a rule today → one task that fixes it.
- Steiger checks only files inside the layers. The same task adds two rules to the linter (ESLint: `no-restricted-imports`, plus `no-restricted-syntax` for `import()`), for every import alias and for relative paths: files outside the layers, such as `src/routes/`, import a slice only through its index; layers below `app` never import a route or the router. Each gets its own acceptance criterion with a bad file.
- Look up the packages, commands and options in the tool's current docs, with a docs tool or WebSearch: they change. You can't → write "check the docs first" next to it in the task.
- A fixed old violation must not fail the check because its baseline entry is now unused. Look up the option for that too.

Write `.ai-factory/tasks/<NNN>-<slug>.md` for each, with NNN = the highest number there plus 1 (three digits), and add `- [ ] <NNN>-<slug>` at the top of the backlog. Strict types and linting first, then architecture, then libraries.

```markdown
# Task NNN: Check <rule> with <tool>

## Objective

Code that breaks <rule> in `.ai-factory/standards.md` fails the checks.

## Requirements

1. Add <package> with `<install command>`.
2. Configure it for <the rules>.
3. `new`: put the violations that exist today in <the baseline, or ignored folders>. `all`: fix them without changing behaviour; for an architecture rule, move the files.
4. Run it from <the existing lint command in commands.checks>, so the factory and CI both run it. No such command: add `<check>` to `commands.checks` in `.ai-factory/config.json` and to the CI workflow.

## Acceptance criteria

1. `<check>` → passes on this branch
2. A new file that breaks <rule> → `<check>` fails and names the file. Remove the file again.

## Restrictions

- `new`: change no source file, except to fix errors the requirements name, and move none. `all`: no change in behaviour.
- No suppression comments, such as `eslint-disable`: the factory's hooks refuse them. A rule that can't hold in one file → an exception for that file in the tool's config, with the reason.
- The spec lists every file this touches under Files to change: `package.json` or its equivalent, configs, baselines, workflows, `.ai-factory/` files.
```
