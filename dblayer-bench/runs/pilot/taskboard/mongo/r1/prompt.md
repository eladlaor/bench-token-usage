Build the database layer for this app.

- Database: MongoDB 8.3 (replica set, transactions available), using the official `mongodb` Node.js driver. The driver is already installed and the database is running.
- Read SPEC.md for the required behaviour. Implement it in src/repo.mjs (you may add more files under src/).
- src/db.mjs provides the connection: read it, do not modify it. Do not modify tests/, package.json or db-config.json, and do not install packages.
- Use an idiomatic, production-quality design for this database: data model, constraints, indexes, and atomicity where the spec requires it.
- You are done when `npm test` passes.
