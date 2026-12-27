## Command rules

- A `cd` in Bash persists to later calls. Never rely on the working directory: use absolute paths under WS and JOB.
- git: `git -C <WS> <args>`. Never `cd <WS> && git`.
- Other commands in WS: `cd <WS> && <command>`. Run a check: `cd <WS> && <check>`.
- One test file: the test command from CHECKS with the path added, such as `cd <WS> && npm test -- <path>` or `cd <WS> && pytest <path>`. Calling the test runner another way, such as `npx vitest`, is refused.
- One command per call. No pipes, `;`, redirects, `$(...)` or shell variables.
- Read and search with Read, Grep, Glob, using absolute paths under WS. No `cat`, `grep`, `rg` or `find` in Bash.
- Change code only in WS. Write your output file only in JOB. The Write tool creates folders; never `mkdir`.
- A denied command: do the same with another tool and continue. Always write your output file.
