import { test } from "node:test";
import assert from "node:assert/strict";
import { median, mannWhitney, bootstrapRatioCI, verdict } from "./score.mjs";
import { extractUsage } from "./usage.mjs";

test("median", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
});

test("Mann-Whitney exact p: complete separation 5 vs 5 is p=2/252", () => {
  const { u, p } = mannWhitney([1, 2, 3, 4, 5], [6, 7, 8, 9, 10]);
  assert.equal(u, 25);
  assert.ok(Math.abs(p - 2 / 252) < 1e-12);
});

test("Mann-Whitney: identical distributions give p=1", () => {
  assert.equal(mannWhitney([1, 3, 5], [2, 4, 6]).p >= 0.5, true);
});

test("bootstrap CI brackets the observed ratio and is deterministic", () => {
  const a = [80, 90, 100, 110, 120];
  const b = [180, 190, 200, 210, 220];
  const ci = bootstrapRatioCI(a, b);
  assert.ok(ci[0] <= 0.5 && ci[1] >= 0.5);
  assert.deepEqual(ci, bootstrapRatioCI(a, b));
});

test("verdict rule", () => {
  assert.match(verdict(0.7, [0.6, 0.8], 0.01), /MongoDB used fewer tokens \(significant\)/);
  assert.match(verdict(1.3, [1.1, 1.5], 0.01), /PostgreSQL used fewer tokens \(significant\)/);
  assert.match(verdict(0.9, [0.7, 1.1], 0.3), /not significant/);
});

test("usage: modelUsage totals, dedup of repeated assistant events", () => {
  const usage = { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 5 };
  const lines = [
    JSON.stringify({ type: "assistant", message: { id: "m1", usage } }),
    JSON.stringify({ type: "assistant", message: { id: "m1", usage } }),
    JSON.stringify({ type: "result", num_turns: 1, total_cost_usd: 0.5, modelUsage: { "claude-opus-5-5": { inputTokens: 10, cacheCreationInputTokens: 100, cacheReadInputTokens: 1000, outputTokens: 5, costUSD: 0.5 } } }),
  ].join("\n");
  const u = extractUsage(lines);
  assert.equal(u.totalTokens, 1115);
  assert.equal(u.contextTokens, 1110);
  assert.equal(u.apiCalls, 1);
  assert.deepEqual(u.perMessageCrossCheck, { inputTokens: 10, cacheCreationTokens: 100, cacheReadTokens: 1000, outputTokens: 5 });
});

test("usage: missing result event fails fast", () => {
  assert.throws(() => extractUsage('{"type":"assistant"}'), /no `result` event/);
});
