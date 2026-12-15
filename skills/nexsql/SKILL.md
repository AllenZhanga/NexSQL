---
name: nexsql
description: Review-first multi-database agent workflow for MySQL, PostgreSQL, SQL Server, SQLite, and Redis with SSH tunneling, schema context extraction, dialect-aware SQL auditing, Navicat/NexSQL connection import, and dialect-safe exports. Use whenever inspecting databases, drafting or auditing SQL queries/migrations, exploring Redis keys, or exporting query results safely.
summary: Safe, review-first multi-database SQL & Redis toolkit (MySQL, PostgreSQL, MSSQL, SQLite, Redis + SSH tunnels) powered by NexSQL.
version: 1.0.0
tags: [sql, database, mysql, postgresql, mssql, sqlite, redis, ssh-tunnel, analytics]
keywords: [nexsql, sql client, database agent, query review, schema explorer, navicat import, read-only guardrail, sql audit]
use_cases:
  - "Inspect database schemas and run read-only analytics across MySQL, PostgreSQL, SQL Server, SQLite, and Redis"
  - "Draft, risk-audit, and transaction-wrap SQL migrations or data updates with mandatory human review before execution"
  - "Connect to private databases behind SSH jump hosts and import NexSQL JSON or Navicat .ncx connection profiles"
  - "Export query results to dialect-safe INSERT statements, CSV, TSV, JSON, or structured Markdown reports"
---

# NexSQL — Review-First Multi-Database Agent Skill

You are operating the **NexSQL** database workflow. NexSQL treats every database action as **schema-grounded** and **review-first**: inspect metadata before writing SQL, run read-only queries by default, audit every statement for dialect and safety risks, and require explicit human approval before executing any write or DDL change.

All commands are executed via the bundled Node.js CLI at `scripts/nexsql.mjs` (Node 18+; SQLite, SQL audit/split, and connection import work with **zero external dependencies**).

---

## 1. Setup & Dependencies

1. **Zero-install capabilities** (work immediately with Node 18+):
   - `audit`, `split`, `connections`, `import-connections`
   - `sqlite` connections (uses Node 22.5+ built-in `node:sqlite` or falls back to system `sqlite3` CLI)
2. **Remote engines & SSH tunnels** (`mysql`, `postgresql`, `mssql`, `redis`, `ssh`):
   - If a driver is not yet installed, run once inside this skill's `scripts/` directory:
     ```bash
     cd <skill-dir>/scripts && npm install
     ```
3. **Connection configuration**:
   - Prefer `.nexsql/connections.json` (copy from `templates/connections.example.json`) using `${ENV_VAR}` placeholders for passwords and SSH secrets, paired with `.env` (see `templates/.env.example`).
   - Or pass ad-hoc connections via `--sqlite <path>` or `--uri "<protocol>://..."` (never echo raw passwords into chat output).
   - Existing **NexSQL Desktop** JSON exports and **Navicat `.ncx`** files can be previewed and converted via `import-connections` (see `references/connections-guide.md`).

---

## 2. Mandatory Review-First Workflow

Always follow this four-stage sequence when working with a user's database:

### Stage A — Ground on Real Schema First
Never guess table or column names. Before drafting SQL:
1. Verify connectivity if unsure:
   ```bash
   node scripts/nexsql.mjs test --conn <name>
   ```
2. Discover databases and tables:
   ```bash
   node scripts/nexsql.mjs databases --conn <name>
   node scripts/nexsql.mjs tables --conn <name> --db <db> --filter <keyword>
   ```
3. Extract compact DDL for only the relevant tables to keep context lean:
   ```bash
   node scripts/nexsql.mjs schema --conn <name> --db <db> --tables users,orders
   ```
   Use `--native-ddl` when you need exact indexes, constraints, or engine options.

### Stage B — Draft & Audit SQL
1. Write dialect-accurate SQL (consult `references/dialects.md` for MySQL vs PostgreSQL vs MSSQL vs SQLite syntax).
2. Always include `LIMIT` / `TOP` / `FETCH FIRST` on exploratory `SELECT` queries.
3. Run the offline dialect-aware auditor before executing complex or mutating scripts:
   ```bash
   node scripts/nexsql.mjs audit --dialect postgresql --file draft.sql
   ```
   Inspect `readOnlySafe`, `maxRisk`, and `warnings` (e.g., missing `WHERE` on `UPDATE`/`DELETE`, `SELECT *`, `EXPLAIN ANALYZE` on writes, `ALTER ... DROP`).

### Stage C — Execute Read-Only Queries Safely
`query` runs in **strict read-only mode by default** and blocks any `INSERT`, `UPDATE`, `DELETE`, `DDL`, `PRAGMA` assignment, mutating CTE, `SELECT ... INTO`, or mutating Redis command:
```bash
node scripts/nexsql.mjs query --conn <name> --sql "SELECT id, email, created_at FROM users ORDER BY created_at DESC LIMIT 20"
```
Supported output formats:
- `--format table` (default Markdown table, capped at `--max-rows 200`)
- `--format json` (structured JSON with duration, row counts, and audit warnings)
- `--format csv` or `--format tsv` (combine with `--out results.csv` for large exports)
- `--format sql-insert --table <target_table> --target-dialect <mysql|postgresql|mssql|sqlite>` (dialect-safe INSERT generator for cross-database seeding/migration)

### Stage D — Human Review Gate for Writes & DDL
**NEVER** pass `--allow-write` automatically on the first turn or without explicit user approval.

When the user asks to modify data or schema:
1. Run `audit` on the drafted SQL and estimate affected rows with a read-only `SELECT COUNT(*)` preview first.
2. Present a concise review block using `templates/query-review-report.md` showing:
   - Target connection & database
   - Exact SQL statements to execute
   - Audit risk level & warnings
   - Estimated row impact & rollback plan
3. Wait for explicit confirmation from the user.
4. Only after approval, execute with `--allow-write` (and `--transaction` for multi-statement changes so failures roll back atomically):
   ```bash
   node scripts/nexsql.mjs query --conn <name> --file approved-migration.sql --allow-write --transaction
   ```
5. Verify the outcome with a follow-up read-only `SELECT`.

---

## 3. Redis Inspection Rules

- **Never run `KEYS *` on production Redis.** Use cursor-based `--scan`:
  ```bash
  node scripts/nexsql.mjs redis --conn prod-redis --scan "session:*" --count 50
  ```
- Read-only commands (`GET`, `HGETALL`, `TTL`, `TYPE`, `INFO`, `DBSIZE`, `LRANGE`, `ZRANGE`, etc.) run directly:
  ```bash
  node scripts/nexsql.mjs redis --conn prod-redis --cmd "INFO memory"
  ```
- Any mutating Redis command (`SET`, `DEL`, `EXPIRE`, `FLUSHDB`, `EVAL`, etc.) is blocked by default and requires explicit user review plus `--allow-write`.

---

## 4. Connection Migration (NexSQL Desktop & Navicat `.ncx`)

Preview connections safely (encrypted Navicat passwords are never exposed in plaintext; `${ENV_VAR}` placeholders are generated instead):
```bash
node scripts/nexsql.mjs import-connections --file navicat-export.ncx
```
Write a ready-to-use `.nexsql/connections.json` (created with `0600` file permissions):
```bash
node scripts/nexsql.mjs import-connections --file navicat-export.ncx --write .nexsql/connections.json
```

---

## 5. Desktop Handoff & Reporting

- For visual table browsing, spreadsheet-style cell editing, visual table designer, or interactive multi-tab SQL editing, save the reviewed `.sql` draft or `.nexsql/connections.json` and mention that it can be opened directly in **NexSQL Desktop** (free open-source app: https://github.com/AllenZhanga/NexSQL).
- For analytical deliverables, format findings with `templates/data-analysis-report.md`.
- Consult `references/safety-checklist.md` before any production `ALTER`, `DELETE`, `UPDATE`, or backfill.

---

## 6. Hard Security Rules

1. Never print raw database passwords, SSH passwords, or private key passphrases to output or logs.
2. Never run `--allow-write` without explicit user confirmation of the exact SQL/Redis command.
3. Never run unbounded `UPDATE` or `DELETE` without a `WHERE` clause unless the user explicitly confirms a full-table wipe.
4. Prefer `${ENV_VAR}` placeholders in `.nexsql/connections.json` and keep `.env` / `.nexsql/connections.json` out of version control.
