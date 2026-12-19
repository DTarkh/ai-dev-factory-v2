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
- `CLAUDE.md`, `AGENTS.md`, `README.md`, `.gitignore`
- `.claude/settings.json`, `.claude/settings.local.json`, `.ai-factory/config.json`

Run:

- `git -C <ROOT> remote get-url origin`
- `git -C <ROOT> symbolic-ref --short refs/remotes/origin/HEAD`
- `gh auth status`
- `agent-browser --version`
- `ls -d ~` (prints HOME)
- `uname -s` (prints the OS)
- Linux only: `bwrap --version` and `socat -V`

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
- Sandbox (offer it only on `Darwin`, or on `Linux` with `bwrap` and `socat` installed; on Linux without them, tell the user `sudo apt-get install bubblewrap socat` makes it available):
  - CACHES: the package manager's cache folders, printed by one command each: `npm config get cache`, `pnpm store path`, `yarn cache dir`, `bun pm cache`, `uv cache dir`, `pip cache dir`, `go env GOMODCACHE`, `go env GOCACHE`; Rust: `<HOME>/.cargo`. Run only the ones for the detected stack.
  - HOSTS: `github.com`, `api.github.com`, `*.githubusercontent.com`, plus the stack's registries:
    - Node: the host of `npm config get registry`, every `registry=` host in `.npmrc`; yarn adds `registry.yarnpkg.com`
    - Python: `pypi.org`, `files.pythonhosted.org`
    - Go: `proxy.golang.org`, `sum.golang.org`
    - Rust: `index.crates.io`, `static.crates.io`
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
| Where do tasks come from?                                           | Local backlog file (recommended). Tell the user GitHub Issues and Jira come later. | `sources: [{"type":"local"}]`                      |
| When should a spec wait for your approval?                          | Always / Only high-risk jobs / Never                                               | `checkpoints.spec`: `always`, `high-risk`, `never` |
| How should finished work land?                                      | PR only, I merge / PR and auto-merge when CI is green                              | `delivery.autoMerge`: `false`, `true`              |
| Does the repo run CI on pull requests? Ask only if no CI was found. | No CI: don't wait / It has CI                                                      | `ci.required`                                      |
| Sandbox and browser review: see below.                              |                                                                                    | `sandbox`, `review.browser`                        |

The sandbox blocks what browser review needs: file watching, a dev server on localhost, and the browser's own files. Ask one of these, by what was found:

- Sandbox offered (§1) and dev found: "The sandbox and browser review don't work together yet. Which one?" Options: "Neither" (recommended: the sandbox is experimental with job worktrees) / "Browser review, no sandbox" (needs `agent-browser`) / "Sandbox, no browser review" (experimental: the OS limits job commands to the worktree, the caches and HOSTS).
- Sandbox offered, no dev: "Run jobs in Claude Code's sandbox?" No (recommended: experimental with job worktrees) / Yes (experimental).
- No sandbox, dev found: "Check UI changes in a real browser?" No (recommended without agent-browser) / Yes (needs `agent-browser`).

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
     "sources": [{ "type": "local" }],
     "checkpoints": { "spec": "always" },
     "delivery": { "autoMerge": false },
     "ci": { "required": true, "waitMinutes": 10 },
     "review": { "browser": false },
     "sandbox": false,
     "limits": {
       "gateFails": 3,
       "reviewRounds": 2,
       "ciFixes": 3,
       "autoReworks": 2,
       "testDisputes": 2
     }
   }
   ```
2. `.claude/settings.json`: keep every existing entry and add the missing ones.
   - `permissions.allow`:
     - `Bash(git *)`, `Bash(gh pr *)`, `Bash(gh run view *)`, `Bash(gh auth status)`
     - `Bash(<cmd>*)` for the install command, each check and each format command
     - `Bash(<dev command up to {port}>*)` if dev is set
     - `Bash(agent-browser *)` if browser review is on
     - `Edit(./.ai-factory/**)` (`Edit` rules cover every file tool; `Write(...)` rules are ignored)
   - `permissions.deny`: `Bash(rm -rf*)`, `Bash(git push --force*)`, `Bash(git push -f*)`, `Read(**/.env)`, `Read(**/.env.*)`
3. `.claude/settings.local.json`: keep existing entries.
   - `permissions.additionalDirectories`: WORKTREES as the first entry
   - `permissions.allow`: `Edit(/<WORKTREES>/**)`. WORKTREES is a resolved absolute path (`realpath`), so the rule begins `//`.
   - `sandbox`, if the sandbox is on. Replace an existing `sandbox` key only after showing both.
     ```json
     {
       "enabled": true,
       "autoAllowBashIfSandboxed": true,
       "allowUnsandboxedCommands": true,
       "excludedCommands": ["gh *"],
       "filesystem": { "allowWrite": ["<WORKTREES>", "<each CACHES entry>"] },
       "network": { "allowedDomains": ["<each HOSTS entry>"] }
     }
     ```
     `gh` runs outside the sandbox: it needs the user's GitHub login. The orchestrator runs git's fetch, push, `worktree add|remove` and `branch -D` outside the sandbox one call at a time, because they need that login or write the checkout's `.git/config` and `.git/worktrees/`, which the sandbox protects. The bash-guard hook refuses every other command outside the sandbox, and every agent's.
4. `.gitignore`: add `.ai-factory/data/` if missing.
5. `CLAUDE.md`: add, or replace, the block between `<!-- ai-factory:start -->` and `<!-- ai-factory:end -->`:
   ```markdown
   <!-- ai-factory:start -->

   ## AI Factory

   Config: `.ai-factory/config.json` (change with `/ai-factory:setup`). Tasks: `.ai-factory/backlog.md`, shaped with `/ai-factory:intent`. Jobs: `/ai-factory:job next`.

   <!-- ai-factory:end -->
   ```
6. `.ai-factory/backlog.md`, if missing: the content of `${CLAUDE_PLUGIN_ROOT}/templates/backlog.md`.

## 5. Verify

Report each item as ✓ or ✗ with a one-line detail. When this session runs in the sandbox, run steps 1, 2 and 6 with `dangerouslyDisableSandbox: true`.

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
8. Branch protection: `gh api repos/<REPO>/branches/<BASE>/protection`. Report ⚠ instead of ✗; it never blocks setup.
   - Succeeds → ✓ "<BASE> is protected on GitHub".
   - "Branch not protected" → ⚠ "Protect <BASE> on GitHub: require a pull request and passing status checks, and block force pushes. Then nothing reaches <BASE> without a PR and green CI, whatever runs on this machine: https://github.com/<REPO>/settings/branches". Don't require approving reviews unless the user merges on GitHub: `/ai-factory:job approve` isn't a GitHub review.
   - Any other error (plan or permission) → ⚠ "Couldn't read branch protection for <BASE>; check https://github.com/<REPO>/settings/branches".

✗ → give the fix in one line and return to the matching question. A failing check on BASE → the user fixes the repo or removes the check.

## 6. Continue

1. Say: the permission and sandbox changes take effect in the next Claude Code session. Sandbox on: setup ran its checks outside the sandbox. If the first job reports a path or domain the sandbox blocked, rerun `/ai-factory:setup` and add it.
2. Ask: "Shape the first tasks now?" Yes → invoke the skill `ai-factory:intent` with `next`.
3. End with the next steps:
   - commit `.ai-factory/config.json`, `.ai-factory/backlog.md`, `.claude/settings.json`, `.gitignore`, `CLAUDE.md`
   - open a new Claude Code session in this repo
   - run `/ai-factory:job next`; `/ai-factory:job board` opens the dashboard
