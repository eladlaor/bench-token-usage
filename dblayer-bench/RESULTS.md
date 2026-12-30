# DB-Layer Bench results: MongoDB vs PostgreSQL on Opus 5.5

- [Summary](#summary)
- [How many tokens did each database take, per app?](#how-many-tokens-did-each-database-take-per-app)
- [What did the secondary metrics show?](#what-did-the-secondary-metrics-show)
- [Did every run actually build a working DB layer?](#did-every-run-actually-build-a-working-db-layer)
- [How should these numbers be read?](#how-should-these-numbers-be-read)

_Generated 2026-12-30T15:22:32.999Z from `runs/main/results.json` by `harness/report.mjs`. Protocol: [PROTOCOL.md](PROTOCOL.md) v1.0.0._

## Summary

Model `claude-opus-5-5` (effort high), Claude Code 2.1.358 (Claude Code) in isolated `--bare` mode, native drivers, MongoDB 8.3.3 vs PostgreSQL 16.6.
Ratio = median MongoDB ÷ median PostgreSQL (below 1 means MongoDB used fewer tokens).

| App | MongoDB median | PostgreSQL median | Difference | Ratio 95% CI | p (Mann-Whitney) | Pre-registered verdict |
|---|---|---|---|---|---|---|
| storefront | 89.3k | 88.6k | +0.8% | 0.87–1.14 | 0.971 | PostgreSQL lower, not significant |
| taskboard | 97.2k | 103.6k | -6.2% | 0.72–1.17 | 0.218 | MongoDB lower, not significant |

Descriptive only (not a pre-registered claim): geometric mean of the per-app ratios = **0.972**.

## How many tokens did each database take, per app?

### storefront

Median [IQR] over 10 MongoDB and 10 PostgreSQL runs.

| Metric | MongoDB | PostgreSQL | MongoDB vs PostgreSQL | 95% CI of ratio | p |
|---|---|---|---|---|---|
| Total tokens (primary) | 89.3k [87.0k–90.5k] | 88.6k [86.3k–90.3k] | +0.8% | 0.87–1.14 | 0.971 |
| Output tokens | 11.0k [10.7k–11.4k] | 12.8k [12.2k–13.4k] | -14.1% | 0.81–0.93 | <0.001 |
| Context tokens read | 78.2k [76.4k–79.3k] | 75.5k [74.0k–78.3k] | +3.7% | 0.88–1.18 | 0.436 |
| Cost (as reported by Claude Code) | $0.33 [$0.32–$0.35] | $0.37 [$0.36–$0.39] | -11.0% | 0.83–0.96 | 0.004 |
| Model calls | 6 [5–6] | 6 [6–6] | +0.0% | 0.83–1.08 | 0.529 |
| Wall time | 90s [84s–96s] | 103s [98s–107s] | -12.4% | 0.81–0.97 | 0.009 |
| Lines of code written | 503 [498–525] | 546 [525–580] | -7.8% | 0.86–1.00 | 0.043 |
| Tool calls refused by allow-list | 1 [0–1] | 0 [0–0] | – | – | – |

Passing runs only, total tokens: +0.8% (CI 0.87–1.14, p 0.971).

Per-run total tokens — MongoDB: 42.5k, 68.4k, 86.7k, 87.9k, 88.9k, 89.6k, 90.4k, 90.6k, 111.3k, 119.4k; PostgreSQL: 72.1k, 84.0k, 86.0k, 87.2k, 88.4k, 88.7k, 89.0k, 90.8k, 112.8k, 145.1k.

### taskboard

Median [IQR] over 10 MongoDB and 10 PostgreSQL runs.

| Metric | MongoDB | PostgreSQL | MongoDB vs PostgreSQL | 95% CI of ratio | p |
|---|---|---|---|---|---|
| Total tokens (primary) | 97.2k [81.5k–118.6k] | 103.6k [98.4k–121.1k] | -6.2% | 0.72–1.17 | 0.218 |
| Output tokens | 15.0k [14.3k–16.4k] | 17.0k [15.8k–17.4k] | -12.3% | 0.82–1.01 | 0.043 |
| Context tokens read | 81.2k [66.5k–104.3k] | 86.2k [82.5k–104.4k] | -5.8% | 0.70–1.23 | 0.190 |
| Cost (as reported by Claude Code) | $0.42 [$0.41–$0.47] | $0.48 [$0.45–$0.49] | -11.3% | 0.83–1.02 | 0.089 |
| Model calls | 6 [5–7] | 6 [6–7] | +0.0% | 0.83–1.17 | 0.579 |
| Wall time | 122s [118s–136s] | 135s [131s–140s] | -9.5% | 0.85–1.03 | 0.165 |
| Lines of code written | 607 [603–622] | 611 [570–629] | -0.7% | 0.96–1.08 | 0.739 |
| Tool calls refused by allow-list | 1 [0–1] | 0 [0–0] | – | – | – |

Passing runs only, total tokens: -6.2% (CI 0.72–1.17, p 0.218).

Per-run total tokens — MongoDB: 75.9k, 77.7k, 78.7k, 90.1k, 92.1k, 102.2k, 115.5k, 119.6k, 122.6k, 123.1k; PostgreSQL: 91.4k, 95.4k, 97.3k, 101.6k, 102.4k, 104.9k, 112.0k, 124.2k, 128.3k, 180.9k.

## What did the secondary metrics show?

Exploratory only: these were not the pre-registered primary metric, and the p-values below are not corrected for testing 7 secondary metrics per app. Secondary metrics with p < 0.05:

- storefront: Output tokens -14.1% for MongoDB (CI 0.81–0.93, p <0.001)
- storefront: Cost (as reported by Claude Code) -11.0% for MongoDB (CI 0.83–0.96, p 0.004)
- storefront: Wall time -12.4% for MongoDB (CI 0.81–0.97, p 0.009)
- storefront: Lines of code written -7.8% for MongoDB (CI 0.86–1.00, p 0.043)
- taskboard: Output tokens -12.3% for MongoDB (CI 0.82–1.01, p 0.043)

Why can output tokens drop while total tokens do not? Each model call re-reads the whole conversation, so total tokens are dominated by context re-reads (system prompt, spec, tests, earlier turns), which are the same size in both lanes. Output tokens (the code and reasoning the model writes) are a small share of the total but the most expensive per token, which is why cost moves with them.

## Did every run actually build a working DB layer?

| App | Lane | Runs | Passed all tests, clean integrity |
|---|---|---|---|
| storefront | mongo | 10 | 10 |
| storefront | postgres | 10 | 10 |
| taskboard | mongo | 10 | 10 |
| taskboard | postgres | 10 | 10 |

Every scored run passed the full acceptance suite against the live database with no integrity flags (no protected-file edits, correct driver only, data present in the live DB).

## How should these numbers be read?

- **Scope:** one harness (Claude Code), one model (Opus 5.5), two greenfield apps, native drivers. It does not
  generalise to other agents, models, ORMs, or to changing an existing schema. Earlier benchmarks in this
  repository (Sonnet 4.6, Codex) used different tasks and produced different results; see the root README.
- **App shape matters and is reported separately:** storefront is document-leaning, taskboard is
  relational-leaning by design. Read each verdict on its own.
- **Tokens are not quality.** Both lanes had to pass the same acceptance suite; beyond that, the
  code was not judged. Inspect `runs/main/*/*/r*/diff.patch` to compare designs.
- **Every number is auditable:** each run directory has the prompt, the full stream-json transcript, the diff,
  the test log and a manifest with the exact CLI flags and versions.
