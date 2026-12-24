# AI Factory

A Codex plugin. Read `DESIGN.md` for the design; `PLAN-M*.md` are the milestone plans.

## Responses

Short and straight to the point.

## Commits

One subject line under 60 characters with a type prefix that fits the change (`feat:`,
`fix:`, `docs:`, `test:`, `refactor:`, `chore:`). No body.

## Writing skills and agents

Skills (`skills/*/SKILL.md`) and agents (`agents/*.md`) are read only by agents. Write
them for the agent: imperative steps, explicit conditions, exact commands. No diagrams,
no explanations for humans. Human-facing docs go in `README.md` and `DESIGN.md`.

## Code

Code is limited to hooks (`hooks/`) and the dashboard server (`dashboard/`). Node ≥ 22.13,
ESM `.mjs`, no npm dependencies. `npm test` runs the tests (`node --test`); they never use
the network or real GitHub.
