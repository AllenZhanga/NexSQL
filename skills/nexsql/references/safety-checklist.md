# Production SQL & Redis Safety Checklist

Review every write or schema change against this checklist before asking the user for execution approval.

## 1. Risk Classification

| Risk Level | Examples | Required Safeguards |
| --- | --- | --- |
| **Low (Read-Only)** | `SELECT ... LIMIT`, `EXPLAIN`, `SHOW`, `PRAGMA table_info`, Redis `SCAN`/`GET`/`INFO` | Run directly in default read-only mode. Add `LIMIT` on large tables. |
| **Medium (Bounded Write)** | `INSERT`, `UPDATE ... WHERE pk = ?`, `DELETE ... WHERE pk IN (...)`, `CREATE TABLE` | Run `audit`, preview target rows with `SELECT COUNT(*)`, require user confirmation, run with `--allow-write --transaction`. |
| **High (Bulk Mutation / Schema Change)** | Bulk `UPDATE`/`DELETE` (>1,000 rows), `ALTER TABLE ADD COLUMN`, `CREATE INDEX`, Redis `DEL` batch | Confirm lock behavior, batch in chunks if large, document rollback SQL, require explicit approval. |
| **Critical (Destructive / Irreversible)** | `DROP TABLE`, `TRUNCATE`, `ALTER ... DROP COLUMN`, `UPDATE`/`DELETE` without `WHERE`, Redis `FLUSHDB`/`FLUSHALL` | Highlight irreversible data loss prominently; recommend backup/export (`--format sql-insert` or `csv`) before approval. |

## 2. Pre-Write Verification Steps

1. **Confirm target environment**: Verify `--conn` and `--db` (never mistake staging for production).
2. **Dry-run row count**: Convert every `UPDATE` / `DELETE` filter into a `SELECT COUNT(*)` and sample 5–10 matching rows first.
3. **Export backup slice (when modifying critical rows)**:
   ```bash
   node scripts/nexsql.mjs query --conn prod-db \
     --sql "SELECT * FROM orders WHERE status = 'pending' AND created_at < '2025-01-01'" \
     --format sql-insert --table orders --out backup-orders.sql
   ```
4. **Wrap multi-statement writes in `--transaction`**: Ensures all-or-nothing atomicity on SQL engines that support transactional DDL/DML.
5. **Check lock risks on large tables**:
   - PostgreSQL: Use `CREATE INDEX CONCURRENTLY` (cannot run inside a transaction block) and set `lock_timeout` / `statement_timeout`.
   - MySQL: Check if `ALGORITHM=INPLACE, LOCK=NONE` is supported for `ALTER TABLE`.
   - MSSQL: Avoid holding long transactions across large table scans; consider batched `DELETE TOP (1000)` loops.

## 3. Post-Write Verification

After executing an approved write:
1. Check `affectedRows` matches the pre-flight `SELECT COUNT(*)` estimate.
2. Run a read-only `SELECT` to verify expected state.
3. Clean up any temporary `.sql` files that might contain sensitive customer data.
