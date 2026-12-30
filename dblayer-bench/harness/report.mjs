#!/usr/bin/env node
// Renders runs/<tag>/results.json into dblayer-bench/RESULTS.md. Numbers only come from results.json.
// Usage: node dblayer-bench/harness/report.mjs [--tag main]
import fs from "node:fs";
import path from "node:path";
import { RUNS_ROOT, SUITE_ROOT, MODEL, EFFORT } from "./config.mjs";

const i = process.argv.indexOf("--tag");
const tag = i > -1 ? process.argv[i + 1] : "main";
const r = JSON.parse(fs.readFileSync(path.join(RUNS_ROOT, tag, "results.json"), "utf8"));

const k = (n) => (n == null ? "–" : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n)}`);
const usd = (n) => (n == null ? "–" : `$${n.toFixed(2)}`);
const sec = (n) => (n == null ? "–" : `${Math.round(n / 1000)}s`);
const ok = (c) => c && Number.isFinite(c.pctDiff);
const pct = (c) => (ok(c) ? `${c.pctDiff >= 0 ? "+" : ""}${c.pctDiff.toFixed(1)}%` : "–");
const ci = (c) => (ok(c) ? `${c.ci95[0].toFixed(2)}–${c.ci95[1].toFixed(2)}` : "–");
const pv = (c) => (ok(c) ? (c.p < 0.001 ? "<0.001" : c.p.toFixed(3)) : "–");

const ROWS = [
  ["totalTokens", "Total tokens (primary)", k],
  ["outputTokens", "Output tokens", k],
  ["contextTokens", "Context tokens read", k],
  ["costUsd", "Cost (as reported by Claude Code)", usd],
  ["apiCalls", "Model calls", k],
  ["wallMs", "Wall time", sec],
  ["locAdded", "Lines of code written", k],
  ["deniedToolCalls", "Tool calls refused by allow-list", k],
];

const sampleRun = r.runs[0];
const claudeVersion = (() => {
  const f = path.join(RUNS_ROOT, tag, sampleRun.app, sampleRun.lane, `r${sampleRun.repeat}`, "run-manifest.json");
  return JSON.parse(fs.readFileSync(f, "utf8")).harness.claudeCodeVersion;
})();

let md = `# DB-Layer Bench results: MongoDB vs PostgreSQL on Opus 5.5

- [Summary](#summary)
- [How many tokens did each database take, per app?](#how-many-tokens-did-each-database-take-per-app)
- [What did the secondary metrics show?](#what-did-the-secondary-metrics-show)\n- [Did every run actually build a working DB layer?](#did-every-run-actually-build-a-working-db-layer)
- [How should these numbers be read?](#how-should-these-numbers-be-read)

_Generated ${r.generatedAt} from \`runs/${tag}/results.json\` by \`harness/report.mjs\`. Protocol: [PROTOCOL.md](PROTOCOL.md) v${r.protocolVersion}._

## Summary

Model \`${MODEL}\` (effort ${EFFORT}), Claude Code ${claudeVersion} in isolated \`--bare\` mode, native drivers, MongoDB 8.3.3 vs PostgreSQL 16.6.
Ratio = median MongoDB ÷ median PostgreSQL (below 1 means MongoDB used fewer tokens).

| App | MongoDB median | PostgreSQL median | Difference | Ratio 95% CI | p (Mann-Whitney) | Pre-registered verdict |
|---|---|---|---|---|---|---|
`;
for (const [app, a] of Object.entries(r.apps)) {
  const c = a.comparisons[r.primaryMetric];
  md += `| ${app} | ${k(a.lanes.mongo.totalTokens.median)} | ${k(a.lanes.postgres.totalTokens.median)} | ${pct(c)} | ${ci(c)} | ${pv(c)} | ${a.verdict} |\n`;
}
md += `\nDescriptive only (not a pre-registered claim): geometric mean of the per-app ratios = **${r.pooledGeoMeanRatio?.toFixed(3)}**.\n`;

md += `\n## How many tokens did each database take, per app?\n`;
for (const [app, a] of Object.entries(r.apps)) {
  md += `\n### ${app}\n\nMedian [IQR] over ${a.lanes.mongo.n} MongoDB and ${a.lanes.postgres.n} PostgreSQL runs.\n\n| Metric | MongoDB | PostgreSQL | MongoDB vs PostgreSQL | 95% CI of ratio | p |\n|---|---|---|---|---|---|\n`;
  for (const [key, label, fmt] of ROWS) {
    const m = a.lanes.mongo[key];
    const p = a.lanes.postgres[key];
    const c = a.comparisons[key];
    md += `| ${label} | ${fmt(m.median)} [${fmt(m.q1)}–${fmt(m.q3)}] | ${fmt(p.median)} [${fmt(p.q1)}–${fmt(p.q3)}] | ${pct(c)} | ${ci(c)} | ${pv(c)} |\n`;
  }
  const po = a.primaryPassingRunsOnly;
  md += `\nPassing runs only, total tokens: ${pct(po)} (CI ${ci(po)}, p ${pv(po)}).\n`;
  md += `\nPer-run total tokens — MongoDB: ${a.lanes.mongo.totalTokens.values.map(k).join(", ")}; PostgreSQL: ${a.lanes.postgres.totalTokens.values.map(k).join(", ")}.\n`;
}

md += `\n## What did the secondary metrics show?\n\nExploratory only: these were not the pre-registered primary metric, and the p-values below are not corrected for testing ${ROWS.length - 1} secondary metrics per app. Secondary metrics with p < 0.05:\n\n`;
for (const [app, a] of Object.entries(r.apps)) {
  for (const [key, label] of ROWS.slice(1)) {
    const c = a.comparisons[key];
    if (ok(c) && c.p < 0.05) md += `- ${app}: ${label} ${pct(c)} for MongoDB (CI ${ci(c)}, p ${pv(c)})\n`;
  }
}
md += `\nWhy can output tokens drop while total tokens do not? Each model call re-reads the whole conversation, so total tokens are dominated by context re-reads (system prompt, spec, tests, earlier turns), which are the same size in both lanes. Output tokens (the code and reasoning the model writes) are a small share of the total but the most expensive per token, which is why cost moves with them.\n`;

md += `\n## Did every run actually build a working DB layer?\n\n| App | Lane | Runs | Passed all tests, clean integrity |\n|---|---|---|---|\n`;
for (const [app, a] of Object.entries(r.apps)) {
  for (const lane of ["mongo", "postgres"]) md += `| ${app} | ${lane} | ${a.lanes[lane].n} | ${a.lanes[lane].passed} |\n`;
}
const notPass = r.runs.filter((x) => x.status !== "pass");
md += notPass.length
  ? `\nRuns that did not pass: ${notPass.map((x) => `${x.app}/${x.lane}/r${x.repeat} (${x.status}, ${x.testsPass}/${x.testsTotal})`).join("; ")}. They are included in the primary analysis.\n`
  : `\nEvery scored run passed the full acceptance suite against the live database with no integrity flags (no protected-file edits, correct driver only, data present in the live DB).\n`;

md += `
## How should these numbers be read?

- **Scope:** one harness (Claude Code), one model (Opus 5.5), two greenfield apps, native drivers. It does not
  generalise to other agents, models, ORMs, or to changing an existing schema. Earlier benchmarks in this
  repository (Sonnet 4.6, Codex) used different tasks and produced different results; see the root README.
- **App shape matters and is reported separately:** storefront is document-leaning, taskboard is
  relational-leaning by design. Read each verdict on its own.
- **Tokens are not quality.** Both lanes had to pass the same acceptance suite; beyond that, the
  code was not judged. Inspect \`runs/${tag}/*/*/r*/diff.patch\` to compare designs.
- **Every number is auditable:** each run directory has the prompt, the full stream-json transcript, the diff,
  the test log and a manifest with the exact CLI flags and versions.
`;
fs.writeFileSync(path.join(SUITE_ROOT, "RESULTS.md"), md);
console.log(`wrote ${path.join(SUITE_ROOT, "RESULTS.md")}`);
