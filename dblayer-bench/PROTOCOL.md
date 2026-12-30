# DB-Layer Bench: pre-registered protocol (v1.0.0)

- [Summary](#summary)
- [What question does this benchmark answer?](#what-question-does-this-benchmark-answer)
- [What is the hypothesis, and what would refute it?](#what-is-the-hypothesis-and-what-would-refute-it)
- [Which parameters can bias the result, and how is each one controlled?](#which-parameters-can-bias-the-result-and-how-is-each-one-controlled)
- [What did the pilot change?](#what-did-the-pilot-change)
- [What exactly is measured?](#what-exactly-is-measured)
- [How is the result analysed?](#how-is-the-result-analysed)
- [What does this benchmark NOT show?](#what-does-this-benchmark-not-show)
- [How do I reproduce it?](#how-do-i-reproduce-it)

## Summary

Claude Code on **Opus 5.5** builds the full database layer of two typical apps, once against
**MongoDB** and once against **PostgreSQL**, from an identical spec, identical tests and an
identical prompt (one line differs: which database). We count every token the model processed.
10 paired repeats per app per database, 40 scored runs. The protocol, hypothesis and analysis below
were committed **before** the scored runs; the git commit that adds this file is the
pre-registration timestamp. A pilot (1 run per cell, tag `pilot`) was run first to check that both
test suites are satisfiable on both databases; pilot runs are excluded from the analysis.

## What question does this benchmark answer?

*When a coding agent builds the persistence layer of an ordinary app, does it spend fewer tokens
doing it on MongoDB than on PostgreSQL?* "Build the database layer" means: design the data model,
create constraints and indexes, and implement a repository module (CRUD, relationships,
multi-record atomic writes, filtered/paged queries, an aggregate report) until a fixed acceptance
suite passes against the live database.

## What is the hypothesis, and what would refute it?

- **H1 (directional, one per app):** median total tokens on MongoDB < median total tokens on
  PostgreSQL.
- **Verdict rule (fixed in `harness/score.mjs`):** "MongoDB used fewer tokens (significant)" only if
  the 95% bootstrap CI of the median ratio MongoDB/PostgreSQL lies entirely below 1 **and** the
  exact two-sided Mann-Whitney p < 0.05. The mirror rule declares PostgreSQL the winner. Anything
  else is reported as "not significant", with its direction.
- n = 10 per lane (raised from 5 after the pilot showed runs cost ~$0.60 each, before any scored
  run). With n = 10 a significant result needs a consistent shift, not one lucky run.
- The result is reported per app and is **not** pooled into a single claim; the geometric mean of
  the two per-app ratios is reported as a descriptive number only.

## Which parameters can bias the result, and how is each one controlled?

| Parameter | Why it matters | Control in this run |
|---|---|---|
| **Model** | Different models write different amounts of code and reasoning. | Pinned: `claude-opus-5-5`, `--effort high`, both lanes. Recorded per run. |
| **Harness** | The agent loop, tool set and system prompt add tokens of their own. User config (CLAUDE.md, MCP servers, skills, hooks) adds ~50k tokens per call in this environment. | Claude Code (version recorded per run) in `--bare` mode, `--setting-sources ""`, `--strict-mcp-config`, slash commands off, no session persistence. Baseline overhead ~1.6k tokens, identical in both lanes. |
| **Tool permissions** | Unequal tools = unequal work. | Same tools and allow-list for both lanes (`harness/config.mjs`): file tools, `npm test`, `node`, read-only shell; anything else auto-denied (`--permission-mode dontAsk`). No `psql` or `mongosh`: both lanes inspect the DB via `node`. |
| **Prompt** | Wording steers effort. | One template; only the database line differs (`harness/config.mjs#buildPrompt`). Saved per run as `prompt.md`. |
| **App use case** | The data shape decides which database fits. A nested, read-whole-aggregate app favours documents; a heavily cross-referenced app favours relations. Picking only one is cherry-picking. | Two apps with opposite tendencies: **storefront** (orders embed line items; document-friendly) and **taskboard** (many-to-many assignees/labels, rename must propagate, cascade delete; relational-friendly). Reported separately. |
| **Spec and tests** | A lane-biased spec or test would decide the result. | One spec and one test file per app, used unchanged by both lanes; they talk only to the repository interface (string ids, plain objects), never to the database. The only lane-specific files are the protected connection helpers (`lanes/*/db.mjs`). |
| **Driver / abstraction level** | ORMs (Prisma, Mongoose) change the work substantially. | Native drivers on both sides: `mongodb@7.3.0`, `pg@8.22.0`. No ORM lane in v1 (stated limitation). |
| **Database versions** | Feature availability (e.g. transactions). | MongoDB 8.3.3 replica set (Atlas Local image), PostgreSQL 16.6. Pinned in `docker-compose.yml`. |
| **Cheating / shortcuts** | An agent can edit tests or fake persistence. | Protected files are hashed, restored before grading and flagged if touched; grading uses pristine tests; a reconnect test and a live-DB record count reject in-memory fakes; importing the other lane's driver is flagged; the stub must fail before the run. |
| **Run-to-run variance** | LLM agents are non-deterministic; Claude Code exposes no temperature/seed. | 10 repeats per cell; medians, IQR and non-parametric tests only. |
| **Time / API load / prompt cache** | Cache hits and service load drift during a day. | MongoDB and PostgreSQL cells of the same app and repeat run **concurrently** (paired). Each run is a fresh process; cache tokens are counted, not excluded. |
| **Failed runs** | Dropping failures hides cost. | Primary analysis includes every completed run (pass or fail); a passing-runs-only comparison and the pass rate are reported alongside. |

## What did the pilot change?

The pilot (`runs/pilot/`, 4 runs, excluded from analysis) passed every test in all four cells. It
exposed two harness defects, fixed before pre-registration, identically for both lanes:

1. `--bare` mode exposes only Bash, Read and Edit. Both agents first tried to create `repo.mjs` with
   a shell heredoc, which the allow-list denies, and then re-emitted the whole file via Edit. That
   wasted output is a harness artefact, so a lane-neutral note is appended to the system prompt
   (`HARNESS_NOTE` in `harness/config.mjs`): create and change files with Edit.
2. The test-summary parser expected TAP `# tests` lines; Node prints `ℹ tests`. Fixed, and an
   unparseable summary now aborts the run instead of recording a silent failure.

## What exactly is measured?

From the final `result` event of Claude Code's `stream-json` output (`modelUsage`, cumulative for
the invocation, all models):

- **totalTokens (primary)** = input + cache-write + cache-read + output tokens.
- outputTokens (what the model generated, incl. thinking), contextTokens (what it read),
  costUsd (as reported by Claude Code for this provider), apiCalls, wall time, lines of code added,
  tests passed.
- The per-API-call sum (de-duplicated by message id) is stored as a cross-check.

## How is the result analysed?

`node dblayer-bench/harness/score.mjs --tag main` writes `runs/main/results.json`: per cell
median / IQR / min / max; per app, the median ratio MongoDB/PostgreSQL, a 10,000-sample
percentile-bootstrap 95% CI (seed 42), the exact Mann-Whitney U and p, and the verdict above.

## What does this benchmark NOT show?

- It measures **one agent (Claude Code) on one model (Opus 5.5)**. Other harnesses and models can
  differ; the repo's earlier runs on Sonnet/Codex did.
- Two apps, native drivers only, greenfield only. Schema evolution of an existing codebase, ORMs,
  and runtime performance are out of scope.
- Token cost is not developer productivity, code quality, or production cost.
- The authors' interest (MongoDB) is a known conflict of interest; the controls above and the
  published transcripts exist so anyone can audit or rerun it.

## How do I reproduce it?

```sh
docker compose -f dblayer-bench/docker-compose.yml up -d
npm install
node --test dblayer-bench/harness/score.test.mjs
node dblayer-bench/harness/batch.mjs --tag main --repeats 10
node dblayer-bench/harness/score.mjs --tag main
```
