# SQL Change Review Request

> **Status:** Awaiting User Approval (not yet executed)

## Target Environment
- **Connection:** `<connection_name>` (`<mysql | postgresql | mssql | sqlite>`)
- **Database / Schema:** `<database>` / `<schema>`
- **Execution Mode:** `--allow-write` + `--transaction` (atomic rollback on error)

## Audit Summary
- **Statements:** `<count>`
- **Max Risk Level:** `<medium | high | critical>`
- **Audit Warnings:**
  - `<warning or "None">`

## Estimated Impact
- **Pre-flight Row Count (`SELECT COUNT(*)`):** `<N> rows`
- **Sample Affected Records:** `<brief summary>`
- **Backup Recommendation:** `<none / exported to backup-*.sql>`

## Proposed SQL
```sql
-- Paste exact audited SQL here
```

## Rollback Plan
```sql
-- Paste inverse SQL or backup restoration command here
```

---
Reply **"approve"** (or **"run it"**) to execute these exact statements, or tell me what to adjust.
