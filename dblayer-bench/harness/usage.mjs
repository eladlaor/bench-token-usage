// Token accounting for a Claude Code `--output-format stream-json` transcript.
//
// Authoritative source: the final `result` event's `modelUsage`, which Claude Code reports as the
// cumulative per-model totals for the whole invocation. Cross-check: the sum of per-API-call usage
// on `assistant` events, de-duplicated by message id (one API response can be streamed as several
// assistant events that repeat the same usage object).

export function extractUsage(transcriptText) {
  let result = null;
  const perMessage = new Map();
  for (const line of String(transcriptText).split(/\r?\n/)) {
    if (!line.startsWith("{")) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.type === "result") result = event;
    if (event.type === "assistant" && event.message?.id && event.message?.usage) {
      perMessage.set(event.message.id, event.message.usage);
    }
  }
  if (!result) throw new Error("extractUsage: transcript has no `result` event (agent crashed or timed out)");
  if (!result.modelUsage || Object.keys(result.modelUsage).length === 0) {
    throw new Error("extractUsage: `result` event has no modelUsage");
  }

  const byModel = {};
  const totals = { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
  for (const [model, u] of Object.entries(result.modelUsage)) {
    const row = {
      inputTokens: u.inputTokens ?? 0,
      cacheCreationTokens: u.cacheCreationInputTokens ?? 0,
      cacheReadTokens: u.cacheReadInputTokens ?? 0,
      outputTokens: u.outputTokens ?? 0,
      costUsd: u.costUSD ?? 0,
    };
    byModel[model] = row;
    for (const k of Object.keys(totals)) totals[k] += row[k];
  }
  totals.totalTokens = totals.inputTokens + totals.cacheCreationTokens + totals.cacheReadTokens + totals.outputTokens;
  // Context tokens = everything the model read (fresh + cache write + cache read).
  totals.contextTokens = totals.inputTokens + totals.cacheCreationTokens + totals.cacheReadTokens;

  const cross = { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
  for (const u of perMessage.values()) {
    cross.inputTokens += u.input_tokens ?? 0;
    cross.cacheCreationTokens += u.cache_creation_input_tokens ?? 0;
    cross.cacheReadTokens += u.cache_read_input_tokens ?? 0;
    cross.outputTokens += u.output_tokens ?? 0;
  }

  return {
    ...totals,
    costUsd: result.total_cost_usd ?? 0,
    apiCalls: perMessage.size,
    numTurns: result.num_turns ?? null,
    durationMs: result.duration_ms ?? null,
    durationApiMs: result.duration_api_ms ?? null,
    isError: Boolean(result.is_error),
    stopReason: result.subtype ?? null,
    byModel,
    perMessageCrossCheck: cross,
  };
}
