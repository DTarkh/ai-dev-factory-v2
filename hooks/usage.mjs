// Tokens and estimated cost, read from a Claude Code transcript (JSONL).
import { existsSync, readFileSync } from "node:fs";

// USD per million tokens: input, output, cache read. Source, checked 2026-12-22:
// https://platform.claude.com/docs/en/about-claude/pricing
const PRICES = {
  "claude-fable-5-2": [8, 40, 0.2],
  "claude-fable-5-1": [10, 50, 0.25],
  "claude-fable-5": [10, 50, 1],
  "claude-opus-5-6": [4, 20, 0.2],
  "claude-opus-5-5": [4, 20, 0.2],
  "claude-opus-5": [5, 25, 0.5],
  "claude-opus-4-8": [5, 25, 0.5],
  "claude-opus-4-7": [5, 25, 0.5],
  "claude-opus-4-6": [5, 25, 0.5],
  "claude-sonnet-5-6": [2, 10, 0.1],
  "claude-sonnet-5-5": [2, 10, 0.1],
  "claude-sonnet-5": [2, 10, 0.2],
  "claude-sonnet-4-6": [3, 15, 0.3],
  "claude-haiku-5-5": [0.1, 0.5, 0.01],
  "claude-haiku-4-5": [1, 5, 0.1],
};

function tokensOf(usage) {
  const write1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  return {
    input: usage.input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    write1h,
    write5m: (usage.cache_creation_input_tokens ?? write1h) - write1h,
  };
}

// List price of one response, or null when the model has no known price.
export function messageCost(model, usage) {
  const name = model.replace(/\[.*\]$/, "").replace(/-\d{8}$/, "");
  const price = PRICES[name];
  if (!price) return null;
  const t = tokensOf(usage);
  const [input, output, cacheRead] = price;
  const prompt = t.input + t.cacheRead + t.write5m + t.write1h;
  let factor = 1;
  if (usage.speed === "fast") factor *= 2;
  if (usage.inference_geo === "us") factor *= 1.1;
  if (name === "claude-haiku-5-5" && prompt > 100_000) factor *= 5;
  return (
    (factor *
      (t.input * input +
        t.output * output +
        t.cacheRead * cacheRead +
        t.write5m * input * 1.25 +
        t.write1h * input * 2)) /
    1e6
  );
}

function lines(file) {
  if (!file || !existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line) => {
      try {
        return line ? [JSON.parse(line)] : [];
      } catch {
        return []; // a line still being written
      }
    });
}

// Claude Code writes the last message of a turn about 50 ms after the stop hooks start.
// Waits until the transcript ends with `text`, for at most `ms`.
export function waitForMessage(file, text, ms = 1000) {
  if (!text) return;
  const until = Date.now() + ms;
  const written = () =>
    lines(file)
      .findLast(({ type }) => type === "assistant")
      ?.message?.content?.some?.((part) => part.text?.trim() === text.trim());
  while (!written() && Date.now() < until)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
}

// Usage of the responses that started at or after `from` (ISO time). One response spans
// several lines with the same message id, so it is counted once. costUsd is null when any
// model has no known price: a partial sum would look like a real one.
export function readUsage(file, from) {
  const responses = new Map();
  for (const { type, timestamp, message } of lines(file)) {
    if (type !== "assistant" || !message?.usage || !message.id) continue;
    if (!message.model || message.model.startsWith("<")) continue; // "<synthetic>"
    const at = responses.get(message.id)?.at ?? timestamp;
    responses.set(message.id, { at, model: message.model, usage: message.usage });
  }
  const total = {
    model: null,
    messages: 0,
    tokensIn: 0,
    tokensOut: 0,
    cacheRead: 0,
    cacheWrite: 0,
    costUsd: 0,
  };
  const start = Date.parse(from);
  for (const { at, model, usage } of responses.values()) {
    if (Date.parse(at) < start) continue;
    const t = tokensOf(usage);
    const cost = messageCost(model, usage);
    total.model = model;
    total.messages += 1;
    total.tokensIn += t.input;
    total.tokensOut += t.output;
    total.cacheRead += t.cacheRead;
    total.cacheWrite += t.write5m + t.write1h;
    total.costUsd =
      cost === null || total.costUsd === null ? null : total.costUsd + cost;
  }
  return total;
}

// When the last /ai-factory:job command at or before `before` was typed, or null. The
// orchestrator's work starts there, a little before the job's first file exists.
export function lastJobCommand(file, before) {
  let found = null;
  for (const { type, timestamp, message } of lines(file)) {
    if (type !== "user" || typeof message?.content !== "string") continue;
    if (!message.content.includes("<command-name>/ai-factory:job</command-name>"))
      continue;
    if (Date.parse(timestamp) <= Date.parse(before)) found = timestamp;
  }
  return found;
}
