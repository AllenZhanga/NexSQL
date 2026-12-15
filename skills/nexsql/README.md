# NexSQL Agent Skill

A review-first, multi-database agent skill for **Claude Code**, **Codex**, **Cursor**, and any `SKILL.md`-compatible AI agent. Built around the core philosophy of [NexSQL Desktop](https://github.com/AllenZhanga/NexSQL): **ground queries on real schema, run read-only by default, and require human review before writes.**

## Supported Engines

- **MySQL / MariaDB**
- **PostgreSQL**
- **SQL Server (MSSQL)**
- **SQLite** (zero-dependency via Node 22.5+ `node:sqlite` or system `sqlite3` CLI)
- **Redis** (safe cursor `SCAN` + read-only command guardrail)
- **SSH Jump-Host Tunneling** (password or private key authentication)

## Included Files

- `SKILL.md` — Agent instructions, review-first workflow, and command reference.
- `scripts/nexsql.mjs` — Unified CLI for testing connections, inspecting schemas, auditing/splitting SQL, running guarded queries, inspecting Redis, exporting dialect-safe SQL/CSV/JSON, and importing NexSQL JSON or Navicat `.ncx` profiles.
- `references/dialects.md` — Syntax & introspection cheat sheet across all 5 engines.
- `references/safety-checklist.md` — Production DDL/DML risk checklist and rollback patterns.
- `references/connections-guide.md` — Setup guide for `.nexsql/connections.json`, URIs, SSH tunnels, and Navicat migration.
- `templates/` — Connection config, `.env.example`, query review report, and data analysis report templates.

## Quick Start

1. **Zero-dependency test** (works immediately with Node 18+):
   ```bash
   node scripts/nexsql.mjs audit --dialect postgresql --sql "DELETE FROM orders;"
   ```
2. **Install remote database drivers** (one-time, only needed for MySQL/PostgreSQL/MSSQL/Redis/SSH):
   ```bash
   cd scripts && npm install
   ```
3. **Configure connections**:
   Copy `templates/connections.example.json` to `.nexsql/connections.json` and `templates/.env.example` to `.env`, then run:
   ```bash
   node scripts/nexsql.mjs test --conn local-pg
   ```
