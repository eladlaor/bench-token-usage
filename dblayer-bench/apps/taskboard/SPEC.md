# Taskboard: database layer spec

You are building the persistence layer of a team task tracker (workspaces, projects, tasks). The HTTP
layer is out of scope: implement the repository module `src/repo.mjs`, which the rest of the app (and
`tests/`) calls.

## Contract

`src/repo.mjs` must export `async function createRepo(conn)`, where `conn` is the object returned by
`connect()` in `src/db.mjs`. It returns an object with the async methods below.

- IDs are **strings** (any format you choose). Timestamps are JS `Date` objects.
- Returned objects are plain objects with exactly the documented fields (extra fields are allowed;
  missing fields are not).
- Errors: throw an `Error` whose `code` property is one of
  `NOT_FOUND`, `DUPLICATE`, `FORBIDDEN`, `VALIDATION`.
- Data must be persisted in the database (a fresh connection must see it).
- The app is used concurrently; operations that touch several records must be atomic.

## Methods

| Method | Behaviour |
|---|---|
| `init()` | Create whatever schema, constraints and indexes the app needs. Idempotent. Called once on an empty database. |
| `createUser({ email, name })` | Returns `{ id, email, name }`. Email unique (case-insensitive, stored lower-cased) → `DUPLICATE`. |
| `renameUser(userId, name)` | Changes the user's name. Every read below that shows this user's name must show the new name from now on. Unknown user → `NOT_FOUND`. |
| `createWorkspace({ name, ownerId })` | Returns `{ id, name }`. The owner becomes a member with role `admin`. Unknown owner → `NOT_FOUND`. |
| `addMember(workspaceId, userId, role)` | `role` is `admin` or `member` else `VALIDATION`. Already a member → `DUPLICATE`. Unknown workspace/user → `NOT_FOUND`. |
| `listMembers(workspaceId)` | `[{ userId, name, role }]` sorted by `name`, then `userId`. |
| `createProject(workspaceId, name)` | Returns `{ id, workspaceId, name }`. Project names unique within a workspace → `DUPLICATE`. |
| `createTask({ projectId, title, description = "", assigneeIds = [], labels = [], dueDate = null, createdBy })` | `createdBy` and every assignee must be members of the project's workspace → else `FORBIDDEN`. `title` non-empty else `VALIDATION`. `labels` are label names; labels are per workspace and created on first use (same name ⇒ same label). New tasks have `status: "todo"`. Returns the task (see `getTask`). |
| `getTask(taskId)` | `{ id, projectId, title, description, status, dueDate, assignees: [{ userId, name }], labels: [string], comments: [{ id, authorId, authorName, body, createdAt }], createdAt }` or `null`. `assignees` sorted by name, `labels` sorted alphabetically, `comments` oldest first. |
| `updateTask(taskId, { title, description, dueDate, status, assigneeIds, labels })` | Any subset of fields. `status` ∈ `todo`, `in_progress`, `done` else `VALIDATION`. Same membership rule for assignees. Replaces assignee/label sets when given. Returns the task. |
| `addComment(taskId, authorId, body)` | Author must be a workspace member → `FORBIDDEN`. Returns the comment `{ id, authorId, authorName, body, createdAt }`. |
| `searchTasks({ workspaceId, assigneeId, label, status, dueBefore, limit = 50 })` | Tasks of all projects in the workspace matching every given filter (`dueBefore`: dueDate strictly before; tasks with no due date never match it). Sorted by `dueDate` ascending with nulls last, then `id`. Full task shape. |
| `workloadReport(workspaceId)` | One row per member: `[{ userId, name, open, done }]` — `open` = assigned tasks with status `todo` or `in_progress`, `done` = assigned tasks with status `done`. Members with no tasks have zeros. Sorted by `open` desc, then `name`. |
| `deleteProject(projectId)` | Deletes the project and all its tasks and their comments. Unknown → `NOT_FOUND`. |
