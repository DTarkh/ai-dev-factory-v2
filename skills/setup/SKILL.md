---
name: setup
description: Sets up or changes the AI Factory plugin for the repo in the working directory. Learns the repo, asks only what it can't learn, writes config and permissions, verifies. Use for /ai-factory:setup, or when /ai-factory:job finds no .ai-factory/config.json.
argument-hint: (none)
---

## Rules

- ROOT: `${CLAUDE_PROJECT_DIR}`, the project root. Every file path below is relative to ROOT; give file tools absolute paths. A `cd` in Bash persists, so run git as `git -C <ROOT> ...`.
- Ask only what the repo doesn't answer.
- Show every file change before writing it.
- Verify before finishing.
- If `.ai-factory/config.json` exists, its values are the defaults.

## 1. Learn

Read, if present:

- `package.json`, the lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `bun.lockb`), `tsconfig.json`
- `pyproject.toml`, `requirements.txt`, `uv.lock`, `go.mod`, `Cargo.toml`, `Makefile`
- `.prettierrc*`, `eslint.config.*`, `.eslintrc*`, `biome.json`, `.pre-commit-config.yaml`, `.editorconfig`
- `.github/workflows/*`, `.gitlab-ci.yml`
- `CLAUDE.md`, `AGENTS.md`, `README.md`, `.gitignore`, `.ai-factory/standards.md`
- `steiger.config.*`, `.dependency-cruiser.*`, `.importlinter`, `importlinter.toml`, `.golangci.*`, `.oxlintrc.*`, `clippy.toml`
- `.claude/settings.json`, `.claude/settings.local.json`, `.ai-factory/config.json`

Run:

- `git -C <ROOT> remote get-url origin`
- `git -C <ROOT> symbolic-ref --short refs/remotes/origin/HEAD`
- `gh auth status`
- `agent-browser --version`
- `ls -d ~` (prints HOME)

Derive:

- REPO: `<owner>/<name>` from a `github.com` remote (`git@github.com:o/n.git` or `https://github.com/o/n`). No GitHub remote → stop: "AI Factory needs an origin remote on GitHub."
- BASE: the symbolic-ref without `origin/`; otherwise `main`.
- WORKTREES: `<HOME>/.ai-factory/worktrees/<owner>-<name>`.
- Node (`package.json`):
  - Package manager by lockfile: `pnpm-lock.yaml` → pnpm; `yarn.lock` → yarn; `bun.lock` or `bun.lockb` → bun; otherwise npm.
  - install: `npm ci` (npm with `package-lock.json`), `npm install`, `pnpm install --frozen-lockfile`, `yarn install --frozen-lockfile` or `bun install`.
  - Run a script: `npm test` / `npm run <s>`, `pnpm test` / `pnpm run <s>`, `yarn test` / `yarn run <s>`, `bun run <s>`.
  - checks:
    - the `test` script, unless it contains "no test specified"
    - the `typecheck`, `type-check` or `check-types` script; otherwise `npx tsc --noEmit` if `tsconfig.json` exists
    - the `lint` script
    - the `build` script
  - format (fix mode, run on given files):
    - prettier config or dependency → `npx prettier --write`
    - eslint config → `npx eslint --fix`
    - `biome.json` → `npx biome check --write`
  - dev (from the `dev` script):
    - vite → `<run dev>` plus `--port {port} --strictPort` (npm needs `--` before the flags)
    - next → `<run dev>` plus `-p {port}`
    - otherwise → `PORT={port} <run dev>`
- Python:
  - install: `uv sync` (`uv.lock`), `pip install -r requirements.txt`, or `pip install -e .`. Prefix the tools with `uv run ` when uv is used.
  - checks: `pytest` (a `tests/` folder or pytest configured), `ruff check .` (ruff configured), `mypy .` (mypy configured)
  - format: `ruff format`, `ruff check --fix`
- Go:
  - install: `go mod download`
  - checks: `go build ./...`, `go vet ./...`, `go test ./...`
  - format: `gofmt -w`
- Rust:
  - install: `cargo fetch`
  - checks: `cargo build`, `cargo test`, `cargo clippy -- -D warnings`
  - format: `cargo fmt --`
- `Makefile` targets `test`, `lint`, `build` → `make <target>`.
- STYLE: how the code is written today. Read 5–10 source files from different folders. Note the folder layout and which folder imports which, error handling, how outside data is read and validated, state, and how strict the type and lint config is.
- CI:
  - `.github/workflows/*.yml` → `ci.required: true`
  - `.gitlab-ci.yml` only → `ci.required: false`; tell the user only GitHub checks are read
  - none → ask

Stop and tell the user when:

- `gh` is missing → install the GitHub CLI.
- `gh auth status` fails → run `! gh auth login`, then continue.

## 2. Confirm

One AskUserQuestion round: the checks, the format commands, the install command, the base branch. Each question offers "As detected" and "Change". On "Change", take the user's text. No checks found → ask for them as text.

## 3. Ask

At most two AskUserQuestion rounds. The first option is recommended.

| Question                                                            | Options                                                                            | Config                                             |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------- |
| When should a spec wait for your approval?                          | Always / Only high-risk jobs / Never                                               | `checkpoints.spec`: `always`, `high-risk`, `never` |
| How should finished work land?                                      | PR only, I merge / Auto-merge reviewed jobs when CI is green; low-risk jobs without UI changes get no review and wait for me                           | `delivery.autoMerge`: `false`, `true`              |
| Does the repo run CI on pull requests? Ask only if no CI was found. | No CI: don't wait / It has CI                                                      | `ci.required`                                      |
| Check UI changes in a real browser? Ask only if dev was found.      | No (recommended without agent-browser) / Yes (needs `agent-browser`)               | `review.browser`                                   |

Then one round about coding standards. Say first, in two or three lines, what STYLE found. Leave out what the repo already has. An existing `.ai-factory/standards.md` holds the current answers: the first option of each question keeps them.

| Question | Options | Goes to |
| -------- | ------- | ------- |
| Which architecture should the code follow? | Keep the current one: <it in a few words> (recommended) / <one that suits the stack> / No standards: agents copy the code around them, as now | `standards.md`, Architecture |
| What should make mistakes harder? (multiSelect) | Strict types and linting (recommended) / Validate all outside data (recommended) / <one library or pattern that suits the stack> / None of these | `standards.md`, Rules |
| How strictly should the rules hold? | Block new violations only (recommended): old code stays as it is / Block all: the rules hold for the whole codebase, and the first jobs fix the old code / Guide only: nothing is blocked | `ENFORCEMENT`: `new`, `all`, `guide` |

- Architecture that suits the stack: a frontend app → Feature-Sliced Design. A backend, CLI or library in any language → layers with one-way imports, or modules by feature, whichever is closer to the code.
- Library or pattern that suits the stack: TypeScript → Effect; say in its description that it changes how all new code is written and the team has to know it. Python → Pydantic models instead of dicts. Go, Rust and others → the usual way to make errors explicit in that language. None suits → leave the option out.
- "No standards" → skip the rest of this topic. `standards.md` exists → ask before deleting it.

Then one more round, about GitHub Issues. Say first: "Tasks in this project start when you run /ai-factory:job. That always works. GitHub Issues are a second, separate way: you label an issue `ai-ready`, and a job starts by itself. It asks its questions on the issue, opens a pull request and never merges."

| Question | Options | Config |
| -------- | ------- | ------ |
| Should labelled GitHub issues start jobs? | Yes, while Claude Code is open in this project on this computer (recommended): nothing else to start, it uses your logins and usage; only for issues you wrote or read yourself / Yes, from a container that is always on: isolated, needs Docker and two tokens / No | `headless` and `watchIssues: true` / `headless` and `watchIssues: false` / no `headless` key and `watchIssues: false` |
| Only if yes: when should a spec wait for your approval on the issue? | Only high-risk jobs (recommended) / Always / Never | `headless.spec`: `high-risk`, `always`, `never` |
| Only if yes: what are the limits? | 3 new jobs a day, $10 and 2 hours per run (recommended) / Change | `headless.jobsPerDay`, `headless.budgetUsd`, `headless.maxMinutes` |

## 4. Write

Show each file's new content, or the change for existing files. Ask "Write these files?". Yes → write with Write or Edit. No → ask what to change and return to the matching question.

1. `.ai-factory/config.json`:
   ```json
   {
     "version": 1,
     "repo": "<REPO>",
     "baseBranch": "<BASE>",
     "commands": {
       "install": "<install or null>",
       "checks": ["<check>"],
       "format": ["<format command>"],
       "dev": "<dev with {port}, or null>"
     },
     "checkpoints": { "spec": "always" },
     "delivery": { "autoMerge": false },
     "ci": { "required": true, "waitMinutes": 10 },
     "review": { "browser": false },
     "limits": {
       "gateFails": 3,
       "reviewRounds": 2,
       "ciFixes": 3,
       "autoReworks": 2,
       "testDisputes": 2
     }
   }
   ```
   Issues start jobs → add the block below. Not chosen → no such key. An old `sources` key → remove it.
   ```json
   "headless": {
     "spec": "high-risk",
     "jobsPerDay": 3,
     "exploresPerDay": 10,
     "budgetUsd": 10,
     "maxTurns": 300,
     "maxMinutes": 120
   }
   ```
2. `.claude/settings.json`: keep every existing entry and add the missing ones.
   - `permissions.allow`:
     - `Bash(git *)`, `Bash(gh pr *)`, `Bash(gh run view *)`, `Bash(gh auth status)`
     - `headless` set: `Bash(gh issue list *)`, `Bash(gh issue create *)`
     - `Bash(<cmd>*)` for the install command, each check and each format command
     - `Bash(<dev command up to {port}>*)` if dev is set
     - `Bash(agent-browser *)` if browser review is on
     - each standards task (item 8): `Bash(<its full install command, with every package>)`, exactly as the task has it and without a wildcard, and `Bash(<its tool's command>*)`. One rule per task: a shared one such as `npm install --save-dev *` would allow any package
     - `Edit(./.ai-factory/**)` (`Edit` rules cover every file tool; `Write(...)` rules are ignored)
   - `permissions.deny`: `Bash(rm -rf*)`, `Bash(git push --force*)`, `Bash(git push -f*)`, `Read(**/.env)`, `Read(**/.env.*)`
3. `.claude/settings.local.json`: keep existing entries.
   - `permissions.additionalDirectories`: WORKTREES as the first entry
   - `permissions.allow`: `Edit(/<WORKTREES>/**)` and `Edit(/<ROOT>/.ai-factory/**)`. Both are resolved absolute paths (`realpath`), so the rules begin `//`. The second one is needed besides the relative rule in `settings.json`, which stops matching when a check has moved the session into a worktree.
4. `.gitignore`: add `.ai-factory/data/` if missing.
5. `CLAUDE.md`: add, or replace, the block between `<!-- ai-factory:start -->` and `<!-- ai-factory:end -->`:
   ```markdown
   <!-- ai-factory:start -->

   ## AI Factory

   Config: `.ai-factory/config.json` (change with `/ai-factory:setup`). Tasks: `.ai-factory/backlog.md`, shaped with `/ai-factory:intent`. Jobs: `/ai-factory:job next`.

   <!-- ai-factory:end -->
   ```
6. `.ai-factory/data/local.json`: `{"watchIssues": true}` or `false`, from the question about GitHub issues. It is this computer's own answer and git ignores it: when `headless` is in the config but this file is missing, someone else chose `headless`, so ask the question again. Turning `watchIssues` off never removes `headless` from the shared config without asking: teammates may use it.
7. `.ai-factory/backlog.md`, if missing: the content of `${CLAUDE_PLUGIN_ROOT}/templates/backlog.md`.
8. The user chose standards → read `${CLAUDE_PLUGIN_ROOT}/skills/setup/WRITE-STANDARDS.md` now, before you show the files, and write what it says: `.ai-factory/standards.md`, and one task per missing tool at the top of the backlog. Leave installing and configuring the tools to those tasks.

## 5. Verify

Report each item as ✓ or ✗ with a one-line detail.

1. `git -C <ROOT> fetch origin <BASE>`
2. `git -C <ROOT> worktree add --detach <WORKTREES>/_verify origin/<BASE>`
3. Install: `cd <WORKTREES>/_verify && <install>`
4. Each check: `cd <WORKTREES>/_verify && <check>`, with Bash timeout 600000.
5. Browser review on:
   1. Bash with `run_in_background: true`: `cd <WORKTREES>/_verify && <dev with {port} = 5100>`
   2. `agent-browser open http://localhost:5100`, then `agent-browser close`
   3. Stop the background shell with TaskStop.
6. `git -C <ROOT> worktree remove --force <WORKTREES>/_verify`
7. `.ai-factory/backlog.md` reads.
8. `headless` set: `gh label list --repo <REPO> --limit 200 --json name`. For each missing label, `gh label create <name> --repo <REPO> --description "<text>" --color <color>`. Ask once before creating them.
   - `ai-explore`, "Check this issue against the code, without building it", `1D76DB`
   - `ai-ready`, "Ready for the AI Factory: labelling starts a job", `0E8A16`
   - `ai-in-progress`, "The AI Factory is working on this issue", `FBCA04`
   - `needs-human`, "Your turn: answer the AI Factory or merge its pull request", `D93F0B`
9. Branch protection: `gh api repos/<REPO>/branches/<BASE>/protection`. Report ⚠ instead of ✗; it never blocks setup.
   - Succeeds → ✓ "<BASE> is protected on GitHub".
   - "Branch not protected" → ⚠ "Protect <BASE> on GitHub: require a pull request and passing status checks, and block force pushes. Then nothing reaches <BASE> without a PR and green CI, whatever runs on this machine: https://github.com/<REPO>/settings/branches". Don't require approving reviews unless the user merges on GitHub: `/ai-factory:job approve` isn't a GitHub review.
   - Any other error (plan or permission) → ⚠ "Couldn't read branch protection for <BASE>; check https://github.com/<REPO>/settings/branches".

✗ → give the fix in one line and return to the matching question. A failing check on BASE → the user fixes the repo or removes the check.

## 6. Continue

1. Say: the permission changes take effect in the next Claude Code session.
2. Ask: "Shape the first tasks now?" Yes → invoke the skill `ai-factory:intent` with `next`.
3. End with the next steps:
   - commit `.ai-factory/config.json`, `.ai-factory/standards.md`, `.ai-factory/tasks/`, `.ai-factory/backlog.md`, `.claude/settings.json`, `.gitignore`, `CLAUDE.md`
   - open a new Claude Code session in this repo
   - tasks in this project: run `/ai-factory:job next`
   - standards tasks written: they are first in the backlog, one pull request each. Merge each one and run `git pull` before other jobs: its rule blocks from then on. Until then only the reviewer checks it
   - `watchIssues` true: label an issue `ai-ready`. The watcher starts with each session in this repo, says so in one line, and ends when the last one closes
   - container chosen: start it as described in `${CLAUDE_PLUGIN_ROOT}/container/README.md`, then label an issue `ai-ready`
   - `/ai-factory:job board` opens the dashboard
