import assert from "node:assert/strict";
import { test } from "node:test";

import { page } from "./page.mjs";
import { scoreJob } from "./scorecard.mjs";

const job = (extra = {}, judge = null) => ({
  ...scoreJob(
    { id: "a", title: "A", plugin_version: "0.9.0", risk: "low", stage: "merged", started_at: "2026-01-01T10:00:00.000Z", ...extra },
    [], [],
  ),
  judge,
});
const verdict = (criteria, problems = []) => ({
  criteria: criteria.map((v, i) => ({ number: i + 1, criterion: `c${i + 1}`, verdict: v, evidence: "a.js:1", tested: true })),
  problems, cost: 0.4, model: "m", commit: "abcdef1234", judgedAt: "2026-01-02",
});

test("shows the judge's counts, and jobs without a verdict", () => {
  const html = page([job({}, verdict(["met", "partly", "not met", "can't tell"])), job({ id: "b", title: "B" })]);
  assert.match(html, /<b>1 of 4<\/b><span>2 missed, 1 can&#39;t be settled/);
  assert.match(html, /pill bad">1\/4 met/);
  assert.match(html, /not judged/);
  assert.match(page([job()]), /no job judged yet/);
  assert.match(page([]), /0 of 0/);
});

test("text from jobs and the judge can't become markup or a script link", () => {
  const evil = '<img src=x onerror="x">';
  const html = page([
    job({ title: evil, pr_url: "javascript:alert(1)" },
      verdict(["met"], [{ severity: "high", problem: evil, trigger: evil, place: evil }])),
  ], { projects: [evil] });
  assert.doesNotMatch(html, /<img|javascript:/);
});
