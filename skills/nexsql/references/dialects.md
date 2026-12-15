# Multi-Engine Dialect & Query Reference

Quick cheat sheet to avoid cross-engine syntax errors when drafting SQL or Redis commands with NexSQL.

## 1. Identifier Quoting & Pagination

| Engine | Identifier Quoting | Row Limit Syntax | String Concat | Current Timestamp |
| --- | --- | --- | --- | --- |
| **MySQL / MariaDB** | `` `table`.`col` `` | `LIMIT 50 OFFSET 0` | `CONCAT(a, b)` | `NOW()` / `UTC_TIMESTAMP()` |
| **PostgreSQL** | `"schema"."table"` | `LIMIT 50 OFFSET 0` | `a \|\| b` | `NOW()` / `CURRENT_TIMESTAMP` |
| **SQL Server (MSSQL)** | `[dbo].[table]` | `SELECT TOP 50 ...` or `ORDER BY ... OFFSET 0 ROWS FETCH NEXT 50 ROWS ONLY` | `CONCAT(a, b)` or `a + b` | `SYSDATETIMEOFFSET()` / `GETUTCDATE()` |
| **SQLite** | `"table"."col"` | `LIMIT 50 OFFSET 0` | `a \|\| b` | `datetime('now')` |

## 2. Dialect Pitfalls to Watch

### MySQL / MariaDB
- `FULL OUTER JOIN` is not supported natively; emulate with `LEFT JOIN ... UNION ALL RIGHT JOIN ... WHERE left.id IS NULL`.
- `LIMIT` with `ORDER BY` is non-deterministic if the sort key has ties — add a primary key tie-breaker.
- Stored procedures and triggers use `DELIMITER $$`; `nexsql.mjs split --dialect mysql` handles `DELIMITER` safely.
- `ONLY_FULL_GROUP_BY` requires all non-aggregated `SELECT` columns to appear in `GROUP BY`.

### PostgreSQL
- Unquoted identifiers fold to **lowercase**; mixed-case column/table names MUST be `"DoubleQuoted"`.
- `EXPLAIN (ANALYZE, BUFFERS)` **actually executes the query**. Never run `EXPLAIN ANALYZE` on an `INSERT`/`UPDATE`/`DELETE` outside an explicit rollback test.
- Use `ILIKE` for case-insensitive matching; use `COALESCE` for null defaults; cast with `::type` (e.g. `created_at::date`).
- Dollar-quoted blocks (`$$ ... $$` or `$func$ ... $func$`) are preserved intact by `nexsql.mjs split --dialect postgresql`.

### SQL Server (MSSQL)
- `LIMIT` does not exist — use `SELECT TOP (50) ...` or `ORDER BY col OFFSET 0 ROWS FETCH NEXT 50 ROWS ONLY`.
- `GO` is a batch separator, not T-SQL; `nexsql.mjs split --dialect mssql` splits on `GO` lines automatically.
- Use `N'unicode text'` for `NVARCHAR` literals to avoid character corruption.
- Default schema is `dbo`; check other schemas with `--schema <name>` or query `sys.schemas`.

### SQLite
- Dynamic typing (type affinity): dates are typically stored as ISO-8601 `TEXT`, Unix epoch `INTEGER`, or Julian `REAL`.
- `ALTER TABLE` has limited support (e.g. older versions cannot drop or alter column types without table rebuild).
- `PRAGMA foreign_keys = ON` is enabled automatically in write mode.

### Redis
- Prefer `SCAN` (`--scan "prefix:*" --count 100`) over `KEYS *` to avoid blocking single-threaded Redis.
- Inspect a key safely before reading it:
  1. `TYPE <key>`
  2. `TTL <key>`
  3. Read with type-appropriate command: `GET` (string), `HGETALL` / `HLEN` (hash), `LRANGE key 0 20` (list), `SCARD` / `SSCAN` (set), `ZRANGE key 0 20 WITHSCORES` (zset).

## 3. Useful Read-Only Diagnostics

- **MySQL**: `SHOW PROCESSLIST`, `SHOW TABLE STATUS LIKE 'orders'`, `EXPLAIN FORMAT=JSON SELECT ...`
- **PostgreSQL**: `SELECT pg_size_pretty(pg_total_relation_size('public.orders'))`, `EXPLAIN (FORMAT JSON) SELECT ...`
- **MSSQL**: `SELECT TOP 20 name, create_date, modify_date FROM sys.tables ORDER BY modify_date DESC`
- **SQLite**: `PRAGMA table_info('orders')`, `PRAGMA index_list('orders')`, `EXPLAIN QUERY PLAN SELECT ...`
- **Redis**: `INFO memory`, `INFO keyspace`, `DBSIZE`, `SLOWLOG GET 10`
