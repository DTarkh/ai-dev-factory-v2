import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { lastJobCommand, messageCost, readUsage } from "../hooks/usage.mjs";
import { answer, tmpDir, transcript } from "./helpers.mjs";

const usage = (extra = {}) => ({
  input_tokens: 1000,
  output_tokens: 1000,
  cache_read_input_tokens: 10_000,
  cache_creation_input_tokens: 3000,
  cache_creation: {
    ephemeral_5m_input_tokens: 1000,
    ephemeral_1h_input_tokens: 2000,
  },
  ...extra,
});
const near = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);

test("messageCost: list price, cache writes, modifiers, unknown model", () => {
  // Opus 5.6: 1000×4 + 1000×20 + 10000×0.2 + 1000×5 + 2000×8, per million
  near(messageCost("claude-opus-5-6", usage()), 0.047);
  near(messageCost("claude-opus-5-6[1m]", usage()), 0.047);
  near(messageCost("claude-opus-5-6-20261201", usage()), 0.047);
  near(messageCost("claude-opus-5-6", usage({ speed: "fast" })), 0.094);
  near(messageCost("claude-opus-5-6", usage({ inference_geo: "us" })), 0.0517);
  const short = messageCost("claude-haiku-5-5", {
    input_tokens: 1000,
    output_tokens: 1000,
  });
  near(short, 0.0006);
  near(
    messageCost("claude-haiku-5-5", {
      input_tokens: 200_000,
      output_tokens: 0,
    }),
    0.1,
  );
  assert.equal(messageCost("some-new-model", usage()), null);
});

test("readUsage counts each response once, from the given time", () => {
  const file = transcript([
    answer("m1", "2026-01-01T00:00:01.000Z", { output_tokens: 10 }),
    answer("m2", "2026-01-01T00:00:05.000Z", { output_tokens: 20 }),
    answer("m2", "2026-01-01T00:00:06.000Z", { output_tokens: 20 }),
    answer("m3", "2026-01-01T00:00:07.000Z", {}, "<synthetic>"),
    "{ half a line",
  ]);
  const all = readUsage(file, "2026-01-01T00:00:00.000Z");
  assert.deepEqual(
    [all.messages, all.tokensOut, all.model],
    [2, 30, "claude-opus-5-6"],
  );
  const later = readUsage(file, "2026-01-01T00:00:02.000Z");
  assert.deepEqual([later.messages, later.tokensOut], [1, 20]);
  near(later.costUsd, (20 * 20) / 1e6);
});

test("readUsage: one unknown model makes the cost unknown; no file means no usage", () => {
  const file = transcript([
    answer("m1", "2026-01-01T00:00:01.000Z", { output_tokens: 10 }),
    answer("m2", "2026-01-01T00:00:02.000Z", { output_tokens: 5 }, "new-model"),
  ]);
  const mixed = readUsage(file, "2026-01-01T00:00:00.000Z");
  assert.equal(mixed.costUsd, null);
  assert.equal(mixed.tokensOut, 15);
  assert.equal(readUsage("/nope.jsonl", "2026-01-01T00:00:00Z").messages, 0);
});

test("lastJobCommand finds the latest /ai-factory:job before a time", () => {
  const typed = (at, name) => ({
    type: "user",
    timestamp: at,
    message: { content: `<command-name>/${name}</command-name>` },
  });
  const file = join(tmpDir(), "t.jsonl");
  writeFileSync(
    file,
    [
      typed("2026-01-01T00:00:01.000Z", "ai-factory:job"),
      typed("2026-01-01T00:00:02.000Z", "clear"),
      typed("2026-01-01T00:00:09.000Z", "ai-factory:job"),
    ]
      .map((line) => JSON.stringify(line))
      .join("\n"),
  );
  assert.equal(
    lastJobCommand(file, "2026-01-01T00:00:05.000Z"),
    "2026-01-01T00:00:01.000Z",
  );
  assert.equal(lastJobCommand(file, "2025-01-01T00:00:00.000Z"), null);
});
