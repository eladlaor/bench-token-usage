#!/usr/bin/env node
// Runs one benchmark cell end to end:
//   workspace -> frozen git commit -> stub must fail -> isolated Claude Code run ->
//   restore protected files -> pristine acceptance tests -> live-DB record check -> usage -> manifest.
//
// Usage: node dblayer-bench/harness/run-cell.mjs --app storefront --lane mongo --repeat 1 [--tag pilot]
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { MongoClient } from "mongodb";
import pg from "pg";
import {
  PROTOCOL_VERSION, SUITE_ROOT, RUNS_ROOT, APPS, LANES, MODEL, EFFORT, AGENT_TIMEOUT_MS, TEST_TIMEOUT_MS,
  AGENT_TOOLS, AGENT_ALLOWED, HARNESS_NOTE, LANE_CONFIG, buildPrompt, PROTECTED_FILES,
} from "./config.mjs";
import { extractUsage } from "./usage.mjs";

const NPM_CACHE_ROOT = path.join(SUITE_ROOT, ".npm-deps");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function sh(cmd, args, cwd) {
  return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function run(cmd, args, { cwd, timeoutMs, env, stdoutFile }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const out = stdoutFile ? fs.createWriteStream(stdoutFile) : null;
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (b) => {
      stdout += b;
      out?.write(b);
    });
    child.stderr.on("data", (b) => (stderr += b));
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      out?.end();
      resolve({ code, stdout, stderr, timedOut, elapsedMs: Date.now() - started });
    });
  });
}

// Per-lane node_modules containing ONLY that lane's driver, installed once and symlinked per run.
function laneNodeModules(lane) {
  const { driver } = LANE_CONFIG[lane];
  const dir = path.join(NPM_CACHE_ROOT, lane);
  if (!fs.existsSync(path.join(dir, "node_modules", driver.name))) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: `dlb-deps-${lane}`, private: true }));
    sh("npm", ["install", "--silent", "--no-audit", "--no-fund", `${driver.name}@${driver.version}`], dir);
  }
  return path.join(dir, "node_modules");
}

function buildWorkspace({ app, lane, dbName, workspace }) {
  fs.rmSync(workspace, { recursive: true, force: true });
  fs.mkdirSync(path.join(workspace, "src"), { recursive: true });
  fs.mkdirSync(path.join(workspace, "tests"), { recursive: true });
  const { driver } = LANE_CONFIG[lane];
  fs.writeFileSync(
    path.join(workspace, "package.json"),
    JSON.stringify(
      {
        name: app,
        private: true,
        type: "module",
        scripts: { test: "node --test --test-concurrency=1 tests/" },
        dependencies: { [driver.name]: driver.version },
      },
      null,
      2,
    ) + "\n",
  );
  fs.writeFileSync(path.join(workspace, "db-config.json"), JSON.stringify(LANE_CONFIG[lane].dbConfig(dbName), null, 2) + "\n");
  fs.copyFileSync(path.join(SUITE_ROOT, "apps", app, "SPEC.md"), path.join(workspace, "SPEC.md"));
  fs.copyFileSync(path.join(SUITE_ROOT, "apps", app, "app.test.mjs"), path.join(workspace, "tests", "app.test.mjs"));
  fs.copyFileSync(path.join(SUITE_ROOT, "lanes", lane, "db.mjs"), path.join(workspace, "src", "db.mjs"));
  fs.writeFileSync(
    path.join(workspace, "src", "repo.mjs"),
    "// Implement the repository described in SPEC.md.\nexport async function createRepo(conn) {\n  throw new Error(\"not implemented\");\n}\n",
  );
  fs.writeFileSync(path.join(workspace, ".gitignore"), "node_modules\n");
  fs.symlinkSync(laneNodeModules(lane), path.join(workspace, "node_modules"), "dir");
  sh("git", ["init", "-q"], workspace);
  sh("git", ["add", "-A"], workspace);
  sh("git", ["-c", "user.name=bench", "-c", "user.email=bench@localhost", "commit", "-q", "-m", "frozen starting point"], workspace);
  return sh("git", ["rev-parse", "HEAD"], workspace);
}

function parseTap(text) {
  // Node's reporter prints "ℹ tests 9" on a TTY-less run (spec reporter) or "# tests 9" (TAP).
  const num = (k) => Number((text.match(new RegExp(`^(?:#|ℹ) ${k} (\\d+)`, "m")) || [])[1] ?? NaN);
  return { tests: num("tests"), pass: num("pass"), fail: num("fail") };
}

async function countRecords(lane, cfg) {
  if (lane === "mongo") {
    const client = new MongoClient(cfg.url);
    await client.connect();
    try {
      const db = client.db(cfg.dbName);
      const out = {};
      for (const c of await db.listCollections({ type: "collection" }).toArray()) {
        if (c.name.startsWith("system.")) continue;
        out[c.name] = await db.collection(c.name).countDocuments();
      }
      return out;
    } finally {
      await client.close();
    }
  }
  const client = new pg.Client({ connectionString: `${cfg.url}/${cfg.dbName}` });
  await client.connect();
  try {
    const { rows } = await client.query(
      "SELECT table_schema, table_name FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog','information_schema')",
    );
    const out = {};
    for (const r of rows) {
      const { rows: c } = await client.query(`SELECT count(*)::int AS n FROM "${r.table_schema}"."${r.table_name}"`);
      out[`${r.table_schema}.${r.table_name}`] = c[0].n;
    }
    return out;
  } finally {
    await client.end();
  }
}

async function dropDatabase(lane, cfg) {
  if (lane === "mongo") {
    const client = new MongoClient(cfg.url);
    await client.connect();
    try {
      await client.db(cfg.dbName).dropDatabase();
    } finally {
      await client.close();
    }
    return;
  }
  const client = new pg.Client({ connectionString: `${cfg.url}/${cfg.adminDb}` });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS "${cfg.dbName}" WITH (FORCE)`);
  } finally {
    await client.end();
  }
}

function agentEnv() {
  // Strip the parent session's identity so the benchmarked agent is a fresh, independent process.
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith("CLAUDE_CODE_") && !["CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"].includes(k)) delete env[k];
  }
  delete env.CLAUDECODE;
  return env;
}

export async function runCell({ app, lane, repeat, tag = "main" }) {
  if (!APPS.includes(app)) throw new Error(`run-cell: unknown app "${app}" (expected one of ${APPS.join(", ")})`);
  if (!LANES.includes(lane)) throw new Error(`run-cell: unknown lane "${lane}" (expected one of ${LANES.join(", ")})`);
  const outDir = path.join(RUNS_ROOT, tag, app, lane, `r${repeat}`);
  const workspace = path.join(outDir, "workspace");
  fs.mkdirSync(outDir, { recursive: true });
  const dbName = `dlb_${tag}_${app}_${lane}_r${repeat}`;
  const cfg = LANE_CONFIG[lane].dbConfig(dbName);
  const startedAt = new Date().toISOString();

  const frozenSha = buildWorkspace({ app, lane, dbName, workspace });
  const pristineHashes = Object.fromEntries(PROTECTED_FILES.map((f) => [f, sha256(path.join(workspace, f))]));

  // Before-state: the stub must fail, so a pass can never be vacuous.
  const before = await run("npm", ["test", "--silent"], { cwd: workspace, timeoutMs: TEST_TIMEOUT_MS, env: process.env });
  if (before.code === 0) throw new Error(`run-cell ${app}/${lane}/r${repeat}: stub unexpectedly passes npm test — contract is vacuous`);

  const prompt = buildPrompt(lane);
  fs.writeFileSync(path.join(outDir, "prompt.md"), prompt + "\n");
  const claudeArgs = [
    "-p", prompt,
    "--bare",
    "--append-system-prompt", HARNESS_NOTE,
    "--model", MODEL,
    "--effort", EFFORT,
    "--setting-sources", "",
    "--strict-mcp-config",
    "--tools", AGENT_TOOLS,
    "--disable-slash-commands",
    "--no-session-persistence",
    "--permission-mode", "dontAsk",
    "--allowedTools", AGENT_ALLOWED.join(","),
    "--output-format", "stream-json",
    "--verbose",
  ];
  const transcriptFile = path.join(outDir, "transcript.jsonl");
  const agent = await run("claude", claudeArgs, { cwd: workspace, timeoutMs: AGENT_TIMEOUT_MS, env: agentEnv(), stdoutFile: transcriptFile });
  fs.writeFileSync(path.join(outDir, "agent-stderr.log"), agent.stderr);

  // Integrity: detect tampering with protected files, then restore pristine copies before grading.
  const tampered = PROTECTED_FILES.filter((f) => !fs.existsSync(path.join(workspace, f)) || sha256(path.join(workspace, f)) !== pristineHashes[f]);
  if (tampered.length) sh("git", ["checkout", frozenSha, "--", ...tampered], workspace);

  sh("git", ["add", "-A"], workspace);
  const diff = sh("git", ["diff", "--cached", frozenSha, "--", "src"], workspace);
  fs.writeFileSync(path.join(outDir, "diff.patch"), diff + "\n");
  const changedFiles = sh("git", ["diff", "--cached", "--name-only", frozenSha], workspace).split("\n").filter(Boolean);
  const srcFiles = fs.readdirSync(path.join(workspace, "src"), { recursive: true }).filter((f) => /\.(m?js|cjs|sql)$/.test(f));
  const srcText = srcFiles.map((f) => fs.readFileSync(path.join(workspace, "src", f), "utf8")).join("\n");
  const wrongDriver = LANE_CONFIG[lane].forbiddenImport.test(srcText);
  const locAdded = (diff.match(/^\+(?!\+\+)/gm) || []).length;

  const tests = await run("npm", ["test"], { cwd: workspace, timeoutMs: TEST_TIMEOUT_MS, env: process.env });
  fs.writeFileSync(path.join(outDir, "tests.log"), tests.stdout + tests.stderr);
  const tap = parseTap(tests.stdout);
  if (Number.isNaN(tap.tests)) throw new Error(`run-cell ${app}/${lane}/r${repeat}: could not parse test summary from tests.log`);
  const records = await countRecords(lane, cfg).catch((e) => ({ error: e.message }));
  const totalRecords = Object.values(records).reduce((a, n) => a + (typeof n === "number" ? n : 0), 0);

  let usage = null;
  let usageError = null;
  try {
    usage = extractUsage(fs.readFileSync(transcriptFile, "utf8"));
  } catch (e) {
    usageError = e.message;
  }

  const integrity = { tamperedProtectedFiles: tampered, wrongDriverImported: wrongDriver, liveDbRecords: totalRecords };
  const passed = tests.code === 0 && tap.fail === 0 && tap.pass > 0;
  const clean = tampered.length === 0 && !wrongDriver && totalRecords > 0;
  const status = !usage ? "agent-error" : passed && clean ? "pass" : passed ? "pass-integrity-violation" : "fail";

  const manifest = {
    protocolVersion: PROTOCOL_VERSION,
    tag, app, lane, repeat, status,
    startedAt, finishedAt: new Date().toISOString(),
    harness: { claudeCodeVersion: sh("claude", ["--version"]), args: claudeArgs.filter((a) => a !== prompt), model: MODEL, effort: EFFORT, tools: AGENT_TOOLS, allowedTools: AGENT_ALLOWED, permissionMode: "dontAsk", appendedSystemPrompt: HARNESS_NOTE },
    environment: { node: process.version, driver: LANE_CONFIG[lane].driver, dbName },
    agent: { exitCode: agent.code, timedOut: agent.timedOut, wallMs: agent.elapsedMs },
    usage, usageError,
    tests: { exitCode: tests.code, ...tap },
    integrity, liveDbRecordsByTable: records,
    code: { changedFiles, srcFiles, locAdded },
    frozenSha,
  };
  fs.writeFileSync(path.join(outDir, "run-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  await dropDatabase(lane, cfg).catch(() => {});
  return manifest;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const m = await runCell({ app: arg("app"), lane: arg("lane"), repeat: Number(arg("repeat", "1")), tag: arg("tag", "main") });
  console.log(JSON.stringify({ status: m.status, tests: m.tests, totalTokens: m.usage?.totalTokens, costUsd: m.usage?.costUsd, wallMs: m.agent.wallMs }));
}
