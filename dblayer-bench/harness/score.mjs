#!/usr/bin/env node
// Scores a batch: per-cell descriptive stats + pre-registered MongoDB-vs-PostgreSQL comparison.
// Usage: node dblayer-bench/harness/score.mjs [--tag main]
import fs from "node:fs";
import path from "node:path";
import { RUNS_ROOT, APPS, LANES, PROTOCOL_VERSION } from "./config.mjs";

const METRICS = ["totalTokens", "outputTokens", "contextTokens", "costUsd", "apiCalls", "wallMs", "locAdded", "deniedToolCalls"];

// Tool calls the allow-list refused (same policy for both lanes); reported so the effect stays visible.
function countDenied(file) {
  if (!fs.existsSync(file)) return null;
  let n = 0;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.includes('"tool_result"')) continue;
    const e = JSON.parse(line);
    for (const c of e.message?.content ?? []) {
      if (c.type === "tool_result" && /denied because Claude Code is running in don't ask mode/.test(JSON.stringify(c.content))) n++;
    }
  }
  return n;
}
export const PRIMARY = "totalTokens";

export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
const sortNum = (xs) => [...xs].sort((a, b) => a - b);
export const median = (xs) => quantile(sortNum(xs), 0.5);

// Deterministic PRNG so the bootstrap CI is reproducible.
function mulberry32(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 95% percentile-bootstrap CI for median(a) / median(b). */
export function bootstrapRatioCI(a, b, iterations = 10000, seed = 42) {
  const rand = mulberry32(seed);
  const pick = (xs) => Array.from(xs, () => xs[Math.floor(rand() * xs.length)]);
  const ratios = [];
  for (let i = 0; i < iterations; i++) ratios.push(median(pick(a)) / median(pick(b)));
  const s = sortNum(ratios);
  return [quantile(s, 0.025), quantile(s, 0.975)];
}

/** Exact two-sided Mann-Whitney U p-value (no ties assumed; ties get mid-rank U). */
export function mannWhitney(a, b) {
  let u = 0;
  for (const x of a) for (const y of b) u += x < y ? 1 : x === y ? 0.5 : 0;
  const m = a.length;
  const n = b.length;
  // Count rank-sum arrangements: f[k][s] number of ways to choose k of the first i items with U contribution s.
  const total = m * n;
  // dp over number of permutations giving each U value (standard recurrence).
  const memo = new Map();
  const count = (mm, nn, uu) => {
    if (uu < 0) return 0;
    if (mm === 0 || nn === 0) return uu === 0 ? 1 : 0;
    const key = `${mm},${nn},${uu}`;
    if (memo.has(key)) return memo.get(key);
    const v = count(mm - 1, nn, uu - nn) + count(mm, nn - 1, uu);
    memo.set(key, v);
    return v;
  };
  let all = 0;
  const dist = [];
  for (let k = 0; k <= total; k++) {
    dist[k] = count(m, n, k);
    all += dist[k];
  }
  const lo = Math.min(u, total - u);
  let tail = 0;
  for (let k = 0; k <= Math.floor(lo); k++) tail += dist[k];
  return { u, p: Math.min(1, (2 * tail) / all) };
}

/** Pre-registered verdict on the primary metric for one app. */
export function verdict(ratio, ci, p) {
  if (ci[1] < 1 && p < 0.05) return "MongoDB used fewer tokens (significant)";
  if (ci[0] > 1 && p < 0.05) return "PostgreSQL used fewer tokens (significant)";
  if (ratio < 1) return "MongoDB lower, not significant";
  if (ratio > 1) return "PostgreSQL lower, not significant";
  return "no difference";
}

function loadRuns(tag) {
  const runs = [];
  for (const app of APPS) {
    for (const lane of LANES) {
      const dir = path.join(RUNS_ROOT, tag, app, lane);
      if (!fs.existsSync(dir)) continue;
      for (const r of fs.readdirSync(dir).filter((d) => /^r\d+$/.test(d))) {
        const f = path.join(dir, r, "run-manifest.json");
        if (!fs.existsSync(f)) continue;
        const m = JSON.parse(fs.readFileSync(f, "utf8"));
        runs.push({
          app, lane, repeat: m.repeat, status: m.status,
          totalTokens: m.usage?.totalTokens, outputTokens: m.usage?.outputTokens, contextTokens: m.usage?.contextTokens,
          costUsd: m.usage?.costUsd, apiCalls: m.usage?.apiCalls, wallMs: m.agent.wallMs, locAdded: m.code.locAdded,
          testsPass: m.tests.pass, testsTotal: m.tests.tests,
          deniedToolCalls: countDenied(path.join(dir, r, "transcript.jsonl")),
        });
      }
    }
  }
  return runs;
}

function describe(runs) {
  const out = { n: runs.length, passed: runs.filter((r) => r.status === "pass").length };
  for (const k of METRICS) {
    const xs = sortNum(runs.map((r) => r[k]).filter((x) => typeof x === "number"));
    out[k] = { median: quantile(xs, 0.5), q1: quantile(xs, 0.25), q3: quantile(xs, 0.75), min: xs[0] ?? null, max: xs.at(-1) ?? null, values: xs };
  }
  return out;
}

function compare(mongo, postgres, metric) {
  const a = mongo.map((r) => r[metric]).filter((x) => typeof x === "number");
  const b = postgres.map((r) => r[metric]).filter((x) => typeof x === "number");
  if (a.length < 2 || b.length < 2) return null;
  const ratio = median(a) / median(b);
  const ci = bootstrapRatioCI(a, b);
  const { u, p } = mannWhitney(a, b);
  return { mongoOverPostgres: ratio, pctDiff: (ratio - 1) * 100, ci95: ci, mannWhitneyU: u, p };
}

export function score(tag) {
  const runs = loadRuns(tag).filter((r) => r.status !== "agent-error");
  const apps = {};
  for (const app of APPS) {
    const cell = (lane) => runs.filter((r) => r.app === app && r.lane === lane);
    const mongo = cell("mongo");
    const postgres = cell("postgres");
    if (!mongo.length && !postgres.length) continue;
    const comparisons = {};
    for (const metric of METRICS) comparisons[metric] = compare(mongo, postgres, metric);
    const passOnly = compare(mongo.filter((r) => r.status === "pass"), postgres.filter((r) => r.status === "pass"), PRIMARY);
    const primary = comparisons[PRIMARY];
    apps[app] = {
      lanes: { mongo: describe(mongo), postgres: describe(postgres) },
      comparisons,
      primaryPassingRunsOnly: passOnly,
      verdict: primary ? verdict(primary.mongoOverPostgres, primary.ci95, primary.p) : "insufficient data",
    };
  }
  const ratios = Object.values(apps).map((a) => a.comparisons[PRIMARY]?.mongoOverPostgres).filter(Boolean);
  const pooled = ratios.length ? Math.exp(ratios.reduce((s, r) => s + Math.log(r), 0) / ratios.length) : null;
  return { protocolVersion: PROTOCOL_VERSION, tag, generatedAt: new Date().toISOString(), primaryMetric: PRIMARY, apps, pooledGeoMeanRatio: pooled, runs };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const i = process.argv.indexOf("--tag");
  const tag = i > -1 ? process.argv[i + 1] : "main";
  const result = score(tag);
  const file = path.join(RUNS_ROOT, tag, "results.json");
  fs.writeFileSync(file, JSON.stringify(result, null, 2) + "\n");
  for (const [app, a] of Object.entries(result.apps)) {
    const c = a.comparisons[PRIMARY];
    console.log(`${app}: mongo ${a.lanes.mongo.passed}/${a.lanes.mongo.n} pass, median ${a.lanes.mongo[PRIMARY].median} | postgres ${a.lanes.postgres.passed}/${a.lanes.postgres.n} pass, median ${a.lanes.postgres[PRIMARY].median} | ratio ${c?.mongoOverPostgres?.toFixed(3)} CI [${c?.ci95?.map((x) => x.toFixed(3)).join(", ")}] p=${c?.p?.toFixed(4)} → ${a.verdict}`);
  }
  console.log(`pooled geo-mean mongo/postgres ratio: ${result.pooledGeoMeanRatio?.toFixed(3)}  (wrote ${file})`);
}
