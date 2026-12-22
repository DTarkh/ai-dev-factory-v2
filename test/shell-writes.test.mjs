import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { shellWrites } from "../hooks/shell-writes.mjs";
import { tmpDir } from "./helpers.mjs";

const writes = (command) => shellWrites(command, "/w", { HOME: "/h" });

test("shellWrites finds what a command writes", () => {
  const cases = {
    "echo hi > a.txt": ["/w/a.txt"],
    "echo hi >> /x/a.txt 2>&1": ["/x/a.txt"],
    'cd /x && npm test > "my log.txt" 2> err.txt': ["/x/my log.txt", "/x/err.txt"],
    "J=/jobs/j1; cat a > $J/review.md": ["/jobs/j1/review.md"],
    'J=/jobs/j1\nR="$J/round-1"\necho x > "${R}/review.md"': [
      "/jobs/j1/round-1/review.md",
    ],
    "cat > b.md <<'EOF'\nx > y.txt\nrm z\nEOF\ntouch c": ["/w/b.md", "/w/c"],
    "sed -i '' -e 's/a/b/' -e 's/c/d/' s.json": ["/w/s.json"],
    "sed -i.bak 's/a > b/c/' s.json": ["/w/s.json"],
    "perl -pi -e 's/a/b/' x.js y.js": ["/w/x.js", "/w/y.js"],
    "echo x | tee -a t.txt": ["/w/t.txt"],
    "cp a.js src/b.js": ["/w/src/b.js"],
    "mv a.js b.js": ["/w/a.js", "/w/b.js"],
    "rm -f a b": ["/w/a", "/w/b"],
    "touch ~/x": ["/h/x"],
    "bash -c 'echo 1 > in.txt'": ["/w/in.txt"],
    'echo "$(rm gone.txt)"': ["/w/gone.txt"],
    "if true; then rm a; fi": ["/w/a"],
    "node -e \"fs.writeFileSync('/j/review.md', 'x')\"": ["/j/review.md"],
    "python3 - <<'EOF'\nopen('out.md', 'w').write('x')\nEOF": ["/w/out.md"],
  };
  for (const [command, files] of Object.entries(cases))
    assert.deepEqual(writes(command), files, command);
});

test("shellWrites ignores commands that only read", () => {
  for (const command of [
    "npm test 2>&1 | tail -5",
    "ls 2>/dev/null >&2",
    "sed -n 1,20p a.js",
    'agent-browser eval "[1].filter((x) => x > 0)"',
    "agent-browser eval --stdin <<'EOF'\nlocalStorage.setItem('a', 1 > 0)\nEOF",
    "git -C /w commit -m 'fix: a > b; rm c' -m \"Co-Authored-By: C <c@example.invalid>\"",
    "find . -name '*.md'",
    "grep -rn 'cp a b' src # > x",
    "python3 -c \"print(open('a.md').read())\"",
    'ab() { agent-browser --session s "$@"; }; ab open http://localhost:1/',
  ])
    assert.deepEqual(writes(command), [], command);
});

test("shellWrites reports a target it can't work out as null", () => {
  for (const command of [
    "echo x > $UNSET/a",
    "rm $(cat list)",
    "cat list | xargs rm",
    "find . -name '*.md' -delete",
    "find . -exec sed -i 's/a/b/' {} +",
  ])
    assert.ok(writes(command).includes(null), command);
});

test("shellWrites: copying into a folder writes the file inside it", () => {
  const dir = tmpDir();
  mkdirSync(join(dir, "test"));
  assert.deepEqual(shellWrites("cp x/a.js test", dir), [join(dir, "test", "a.js")]);
});
