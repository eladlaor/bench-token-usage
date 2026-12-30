# Changelog

All notable changes to this project are documented here. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning: [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- DB-Layer Bench (`dblayer-bench/`): a pre-registered benchmark of the tokens Claude Code on Opus 5.5 uses to build the database layer of two typical apps on MongoDB versus PostgreSQL, with an isolated harness, lane-neutral specs and tests, paired runs, and bootstrap/Mann-Whitney scoring.
- DB-Layer Bench results (`dblayer-bench/RESULTS.md`): 40/40 runs passed; no significant difference in total tokens between MongoDB and PostgreSQL in either app; MongoDB used fewer output tokens (exploratory).
