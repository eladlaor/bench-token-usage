// PROTECTED acceptance suite (identical for every database lane). Do not modify.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connect, resetDatabase } from "../src/db.mjs";
import { createRepo } from "../src/repo.mjs";

let conn;
let repo;

async function rejectsWith(promise, code) {
  await assert.rejects(promise, (err) => {
    assert.equal(err.code, code, `expected error code ${code}, got ${err.code} (${err.message})`);
    return true;
  });
}

const d = (s) => new Date(`${s}T00:00:00.000Z`);

before(async () => {
  await resetDatabase();
  conn = await connect();
  repo = await createRepo(conn);
  await repo.init();
  await repo.init(); // idempotent
});

after(async () => {
  await conn?.close();
});

test("users: create, unique email, rename unknown", async () => {
  const u = await repo.createUser({ email: "Ann@Example.com", name: "Ann" });
  assert.equal(typeof u.id, "string");
  assert.equal(u.email, "ann@example.com");
  await rejectsWith(repo.createUser({ email: "ann@EXAMPLE.com", name: "Ann 2" }), "DUPLICATE");
  await rejectsWith(repo.renameUser(missingId(u.id), "Nobody"), "NOT_FOUND");
});

test("workspaces: owner is admin, members, roles, project names", async () => {
  const owner = await repo.createUser({ email: "own@example.com", name: "Owen" });
  const m1 = await repo.createUser({ email: "m1@example.com", name: "Beth" });
  const m2 = await repo.createUser({ email: "m2@example.com", name: "Carl" });
  const ws = await repo.createWorkspace({ name: "Acme", ownerId: owner.id });
  assert.equal(typeof ws.id, "string");
  await rejectsWith(repo.createWorkspace({ name: "X", ownerId: missingId(owner.id) }), "NOT_FOUND");
  await repo.addMember(ws.id, m1.id, "member");
  await repo.addMember(ws.id, m2.id, "admin");
  await rejectsWith(repo.addMember(ws.id, m1.id, "member"), "DUPLICATE");
  const outsider = await repo.createUser({ email: "o@example.com", name: "Out" });
  await rejectsWith(repo.addMember(ws.id, outsider.id, "owner"), "VALIDATION");
  await rejectsWith(repo.addMember(missingId(ws.id), outsider.id, "member"), "NOT_FOUND");
  const members = await repo.listMembers(ws.id);
  assert.deepEqual(members.map((m) => [m.name, m.role]), [["Beth", "member"], ["Carl", "admin"], ["Owen", "admin"]]);

  const p = await repo.createProject(ws.id, "Website");
  assert.equal(p.workspaceId, ws.id);
  await rejectsWith(repo.createProject(ws.id, "Website"), "DUPLICATE");
  const ws2 = await repo.createWorkspace({ name: "Other", ownerId: owner.id });
  await repo.createProject(ws2.id, "Website"); // same name, different workspace is fine
});

async function setup(prefix) {
  const owner = await repo.createUser({ email: `${prefix}-owner@example.com`, name: `${prefix} Owner` });
  const alice = await repo.createUser({ email: `${prefix}-alice@example.com`, name: "Alice" });
  const bob = await repo.createUser({ email: `${prefix}-bob@example.com`, name: "Bob" });
  const outsider = await repo.createUser({ email: `${prefix}-out@example.com`, name: "Outsider" });
  const ws = await repo.createWorkspace({ name: `${prefix} WS`, ownerId: owner.id });
  await repo.addMember(ws.id, alice.id, "member");
  await repo.addMember(ws.id, bob.id, "member");
  const proj = await repo.createProject(ws.id, "Main");
  return { owner, alice, bob, outsider, ws, proj };
}

test("tasks: create with assignees and labels, membership enforced, get shape", async () => {
  const { owner, alice, bob, outsider, proj } = await setup("t1");
  const t = await repo.createTask({
    projectId: proj.id,
    title: "Build login",
    assigneeIds: [bob.id, alice.id],
    labels: ["frontend", "auth"],
    dueDate: d("2027-01-10"),
    createdBy: owner.id,
  });
  assert.equal(typeof t.id, "string");
  assert.equal(t.status, "todo");
  assert.equal(t.description, "");
  assert.deepEqual(t.assignees.map((a) => a.name), ["Alice", "Bob"]);
  assert.deepEqual(t.labels, ["auth", "frontend"]);
  assert.deepEqual(t.comments, []);
  assert.equal(t.dueDate.toISOString(), d("2027-01-10").toISOString());
  assert.ok(t.createdAt instanceof Date);

  await rejectsWith(repo.createTask({ projectId: proj.id, title: "X", assigneeIds: [outsider.id], createdBy: owner.id }), "FORBIDDEN");
  await rejectsWith(repo.createTask({ projectId: proj.id, title: "X", createdBy: outsider.id }), "FORBIDDEN");
  await rejectsWith(repo.createTask({ projectId: proj.id, title: "", createdBy: owner.id }), "VALIDATION");

  const noDue = await repo.createTask({ projectId: proj.id, title: "No due", createdBy: alice.id });
  assert.equal(noDue.dueDate, null);
  assert.deepEqual(noDue.assignees, []);
  assert.equal(await repo.getTask(missingId(t.id)), null);
});

test("tasks: update fields, replace sets, status validation", async () => {
  const { owner, alice, bob, outsider, proj } = await setup("t2");
  const t = await repo.createTask({ projectId: proj.id, title: "Old", assigneeIds: [alice.id], labels: ["a"], createdBy: owner.id });
  const u = await repo.updateTask(t.id, { title: "New", status: "in_progress", assigneeIds: [bob.id], labels: ["b", "c"] });
  assert.equal(u.title, "New");
  assert.equal(u.status, "in_progress");
  assert.deepEqual(u.assignees.map((a) => a.userId), [bob.id]);
  assert.deepEqual(u.labels, ["b", "c"]);
  const u2 = await repo.updateTask(t.id, { description: "desc" });
  assert.equal(u2.description, "desc");
  assert.equal(u2.title, "New");
  assert.deepEqual(u2.labels, ["b", "c"]);
  await rejectsWith(repo.updateTask(t.id, { status: "blocked" }), "VALIDATION");
  await rejectsWith(repo.updateTask(t.id, { assigneeIds: [outsider.id] }), "FORBIDDEN");
  await rejectsWith(repo.updateTask(missingId(t.id), { title: "x" }), "NOT_FOUND");
});

test("comments: membership, ordering, author names", async () => {
  const { owner, alice, outsider, proj } = await setup("t3");
  const t = await repo.createTask({ projectId: proj.id, title: "Discuss", createdBy: owner.id });
  const c1 = await repo.addComment(t.id, alice.id, "first");
  await sleep(3);
  await repo.addComment(t.id, owner.id, "second");
  assert.equal(typeof c1.id, "string");
  assert.equal(c1.authorName, "Alice");
  assert.ok(c1.createdAt instanceof Date);
  await rejectsWith(repo.addComment(t.id, outsider.id, "nope"), "FORBIDDEN");
  const got = await repo.getTask(t.id);
  assert.deepEqual(got.comments.map((c) => [c.body, c.authorName]), [["first", "Alice"], ["second", "t3 Owner"]]);
});

test("rename: new name shows everywhere", async () => {
  const { owner, alice, ws, proj } = await setup("t4");
  const t = await repo.createTask({ projectId: proj.id, title: "Rename me", assigneeIds: [alice.id], createdBy: owner.id });
  await repo.addComment(t.id, alice.id, "hello");
  await repo.renameUser(alice.id, "Zelda");
  const got = await repo.getTask(t.id);
  assert.deepEqual(got.assignees.map((a) => a.name), ["Zelda"]);
  assert.equal(got.comments[0].authorName, "Zelda");
  const members = await repo.listMembers(ws.id);
  assert.ok(members.some((m) => m.userId === alice.id && m.name === "Zelda"));
  const report = await repo.workloadReport(ws.id);
  assert.ok(report.some((r) => r.userId === alice.id && r.name === "Zelda"));
  const found = await repo.searchTasks({ workspaceId: ws.id, assigneeId: alice.id });
  assert.equal(found[0].assignees[0].name, "Zelda");
});

test("search: filters across projects, sort by due date nulls last", async () => {
  const { owner, alice, bob, ws, proj } = await setup("t5");
  const proj2 = await repo.createProject(ws.id, "Second");
  const a = await repo.createTask({ projectId: proj.id, title: "A", assigneeIds: [alice.id], labels: ["bug"], dueDate: d("2027-03-01"), createdBy: owner.id });
  const b = await repo.createTask({ projectId: proj2.id, title: "B", assigneeIds: [alice.id, bob.id], labels: ["bug", "ui"], dueDate: d("2027-02-01"), createdBy: owner.id });
  const c = await repo.createTask({ projectId: proj2.id, title: "C", assigneeIds: [bob.id], labels: ["ui"], createdBy: owner.id });
  const e = await repo.createTask({ projectId: proj.id, title: "E", assigneeIds: [alice.id], dueDate: d("2027-01-15"), createdBy: owner.id });
  await repo.updateTask(e.id, { status: "done" });

  const other = await setup("t5b");
  await repo.createTask({ projectId: other.proj.id, title: "Foreign", labels: ["bug"], dueDate: d("2026-01-01"), createdBy: other.owner.id });

  const all = await repo.searchTasks({ workspaceId: ws.id });
  assert.deepEqual(all.map((t) => t.title), ["E", "B", "A", "C"]);
  assert.deepEqual((await repo.searchTasks({ workspaceId: ws.id, label: "bug" })).map((t) => t.title), ["B", "A"]);
  assert.deepEqual((await repo.searchTasks({ workspaceId: ws.id, assigneeId: bob.id })).map((t) => t.title), ["B", "C"]);
  assert.deepEqual((await repo.searchTasks({ workspaceId: ws.id, status: "todo", assigneeId: alice.id })).map((t) => t.title), ["B", "A"]);
  assert.deepEqual((await repo.searchTasks({ workspaceId: ws.id, dueBefore: d("2027-02-15") })).map((t) => t.title), ["E", "B"]);
  assert.deepEqual((await repo.searchTasks({ workspaceId: ws.id, limit: 2 })).map((t) => t.title), ["E", "B"]);
  const full = (await repo.searchTasks({ workspaceId: ws.id, label: "ui", assigneeId: bob.id }))[0];
  assert.equal(full.id, b.id);
  assert.deepEqual(full.labels, ["bug", "ui"]);
  assert.deepEqual(full.assignees.map((x) => x.name), ["Alice", "Bob"]);
  assert.ok(a && c);
});

test("workload report: per member open/done counts", async () => {
  const { owner, alice, bob, ws, proj } = await setup("t6");
  const t1 = await repo.createTask({ projectId: proj.id, title: "1", assigneeIds: [alice.id], createdBy: owner.id });
  await repo.createTask({ projectId: proj.id, title: "2", assigneeIds: [alice.id, bob.id], createdBy: owner.id });
  const t3 = await repo.createTask({ projectId: proj.id, title: "3", assigneeIds: [alice.id], createdBy: owner.id });
  await repo.updateTask(t1.id, { status: "in_progress" });
  await repo.updateTask(t3.id, { status: "done" });
  const report = await repo.workloadReport(ws.id);
  assert.deepEqual(
    report.map((r) => [r.name, r.open, r.done]),
    [["Alice", 2, 1], ["Bob", 1, 0], ["t6 Owner", 0, 0]],
  );
});

test("delete project cascades tasks and comments", async () => {
  const { owner, alice, ws, proj } = await setup("t7");
  const keep = await repo.createProject(ws.id, "Keep");
  const t = await repo.createTask({ projectId: proj.id, title: "Doomed", assigneeIds: [alice.id], labels: ["x"], createdBy: owner.id });
  await repo.addComment(t.id, alice.id, "bye");
  const k = await repo.createTask({ projectId: keep.id, title: "Kept", assigneeIds: [alice.id], createdBy: owner.id });
  await repo.deleteProject(proj.id);
  assert.equal(await repo.getTask(t.id), null);
  assert.deepEqual((await repo.searchTasks({ workspaceId: ws.id })).map((x) => x.id), [k.id]);
  const report = await repo.workloadReport(ws.id);
  assert.equal(report.find((r) => r.userId === alice.id).open, 1);
  await rejectsWith(repo.deleteProject(proj.id), "NOT_FOUND");
  await repo.createProject(ws.id, "Main"); // name is free again
});

test("persistence: a fresh connection sees committed data", async () => {
  const { owner, alice, proj } = await setup("t8");
  const t = await repo.createTask({ projectId: proj.id, title: "Durable", assigneeIds: [alice.id], labels: ["keep"], createdBy: owner.id });
  const conn2 = await connect();
  try {
    const repo2 = await createRepo(conn2);
    const got = await repo2.getTask(t.id);
    assert.equal(got.title, "Durable");
    assert.deepEqual(got.labels, ["keep"]);
    assert.equal(got.assignees[0].name, "Alice");
  } finally {
    await conn2.close();
  }
});

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// An id of the same format that certainly does not exist.
function missingId(id) {
  if (/^[0-9a-f]{24}$/i.test(id)) return "0".repeat(24);
  if (/^\d+$/.test(id)) return "999999999";
  if (/^[0-9a-f-]{36}$/i.test(id)) return "00000000-0000-4000-8000-000000000000";
  return `${id}-missing`;
}
