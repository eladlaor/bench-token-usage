#!/usr/bin/env node
// Paired, resumable batch. For each repeat and app, the MongoDB and PostgreSQL cells run
// concurrently, so both lanes of a pair see the same time of day, API load and CLI version.
//
// Usage: node dblayer-bench/harness/batch.mjs --repeats 5 [--tag main] [--apps storefront,taskboard] [--from 1]
import fs from "node:fs";
import path from "node:path";
import { RUNS_ROOT, APPS, LANES } from "./config.mjs";
import { runCell } from "./run-cell.mjs";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
}

const tag = arg("tag", "main");
const repeats = Number(arg("repeats", "5"));
const from = Number(arg("from", "1"));
const apps = arg("apps", APPS.join(",")).split(",");
const log = path.join(RUNS_ROOT, tag, "batch-progress.log");
fs.mkdirSync(path.dirname(log), { recursive: true });

function done(app, lane, repeat) {
  const f = path.join(RUNS_ROOT, tag, app, lane, `r${repeat}`, "run-manifest.json");
  if (!fs.existsSync(f)) return false;
  return JSON.parse(fs.readFileSync(f, "utf8")).status !== "agent-error";
}

function note(line) {
  const l = `${new Date().toISOString()} ${line}`;
  fs.appendFileSync(log, l + "\n");
  console.log(l);
}

for (let r = from; r <= repeats; r++) {
  for (const app of apps) {
    const todo = LANES.filter((lane) => !done(app, lane, r));
    if (!todo.length) continue;
    note(`START ${app} r${r} lanes=${todo.join(",")}`);
    const results = await Promise.allSettled(todo.map((lane) => runCell({ app, lane, repeat: r, tag })));
    results.forEach((res, i) => {
      if (res.status === "fulfilled") {
        const m = res.value;
        note(`DONE ${app}/${todo[i]}/r${r} status=${m.status} tests=${m.tests.pass}/${m.tests.tests} totalTokens=${m.usage?.totalTokens} out=${m.usage?.outputTokens} cost=$${m.usage?.costUsd?.toFixed(2)} wall=${Math.round(m.agent.wallMs / 1000)}s`);
      } else {
        note(`ERROR ${app}/${todo[i]}/r${r} ${res.reason?.stack || res.reason}`);
      }
    });
  }
}
note("BATCH COMPLETE");
