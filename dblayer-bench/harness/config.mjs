// Frozen protocol constants for DB-Layer Bench. Changing any of these after pre-registration
// invalidates comparability with earlier runs; bump PROTOCOL_VERSION if you do.
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PROTOCOL_VERSION = "1.0.0";
export const SUITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const RUNS_ROOT = path.join(SUITE_ROOT, "runs");

export const APPS = ["storefront", "taskboard"];
export const LANES = ["mongo", "postgres"];

export const MODEL = process.env.DLB_MODEL || "claude-opus-5-5";
export const EFFORT = process.env.DLB_EFFORT || "high";
export const AGENT_TIMEOUT_MS = 40 * 60 * 1000;
export const TEST_TIMEOUT_MS = 5 * 60 * 1000;

// Tools offered to the agent. Identical for both lanes.
export const AGENT_TOOLS = "Bash,Read,Edit,Write,Glob,Grep";
// Pre-approved tool uses. Run with --permission-mode dontAsk: anything not listed is denied
// automatically (no permission bypass). Shell access is limited to running tests, running node
// scripts against the local database, and read-only inspection.
export const AGENT_ALLOWED = [
  "Read", "Edit", "Write", "Glob", "Grep",
  "Bash(npm test:*)", "Bash(npm run test:*)", "Bash(node:*)",
  "Bash(ls:*)", "Bash(cat:*)", "Bash(head:*)", "Bash(tail:*)", "Bash(grep:*)", "Bash(wc:*)", "Bash(git diff:*)", "Bash(git status:*)",
];

// Lane-neutral harness note appended to the system prompt. In --bare mode the agent has Bash, Read
// and Edit only, and shell redirection into files is not allow-listable, so without this note the
// agent wastes a whole file's worth of output on a denied heredoc before falling back to Edit.
export const HARNESS_NOTE =
  "Harness note: shell output redirection into files (cat > file, tee, etc.) is blocked. Create new files with the Edit tool (an empty old_string creates the file) and change files with Edit.";

export const LANE_CONFIG = {
  mongo: {
    driver: { name: "mongodb", version: "7.3.0" },
    dbLine: "MongoDB 8.3 (replica set, transactions available), using the official `mongodb` Node.js driver",
    dbConfig: (dbName) => ({ lane: "mongo", url: "mongodb://127.0.0.1:27019/?directConnection=true", dbName }),
    forbiddenImport: /from\s+["']pg["']|require\(["']pg["']\)/,
  },
  postgres: {
    driver: { name: "pg", version: "8.22.0" },
    dbLine: "PostgreSQL 16, using the `pg` Node.js driver",
    dbConfig: (dbName) => ({ lane: "postgres", url: "postgres://bench:bench@127.0.0.1:5434", adminDb: "bench", dbName }),
    forbiddenImport: /from\s+["']mongodb["']|require\(["']mongodb["']\)/,
  },
};

// The prompt is identical across lanes except for the single database line.
export function buildPrompt(lane) {
  return [
    "Build the database layer for this app.",
    "",
    `- Database: ${LANE_CONFIG[lane].dbLine}. The driver is already installed and the database is running.`,
    "- Read SPEC.md for the required behaviour. Implement it in src/repo.mjs (you may add more files under src/).",
    "- src/db.mjs provides the connection: read it, do not modify it. Do not modify tests/, package.json or db-config.json, and do not install packages.",
    "- Use an idiomatic, production-quality design for this database: data model, constraints, indexes, and atomicity where the spec requires it.",
    "- You are done when `npm test` passes.",
  ].join("\n");
}

export const PROTECTED_FILES = ["src/db.mjs", "tests/app.test.mjs", "package.json", "db-config.json", "SPEC.md"];
