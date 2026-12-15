#!/usr/bin/env node
/**
 * NexSQL Agent Skill CLI
 * Review-first multi-database tool for MySQL, PostgreSQL, SQL Server, SQLite, and Redis
 * with SSH tunneling, dialect-aware SQL auditing, schema inspection, and safe exports.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import {
  splitSQL,
  auditScript,
  isRedisReadOnlyCommand,
  buildExportInsert
} from './lib/sql-tools.mjs'
import {
  findConfigPath,
  loadConnectionsFile,
  resolveConnection,
  redactConnection,
  parseImportFile,
  writeConnectionsFile
} from './lib/connections.mjs'
import { openDriver } from './lib/drivers.mjs'

function parseArgs(argv) {
  const positionals = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1))
      break
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=')
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1)
      } else {
        const key = arg.slice(2)
        const next = argv[i + 1]
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next
          i++
        } else {
          flags[key] = true
        }
      }
    } else {
      positionals.push(arg)
    }
  }
  return { command: positionals[0] || 'help', positionals: positionals.slice(1), flags }
}

function readSqlInput(flags) {
  if (flags.sql && typeof flags.sql === 'string') return flags.sql
  if (flags.file && typeof flags.file === 'string') return readFileSync(resolve(flags.file), 'utf8')
  throw new Error('Provide SQL via --sql "<query>" or --file <path.sql>.')
}

function formatCell(value) {
  if (value === null || value === undefined) return 'NULL'
  if (value instanceof Date) return value.toISOString()
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return `0x${Buffer.from(value).toString('hex')}`
  }
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function toMarkdownTable(columns, rows) {
  if (!columns.length && !rows.length) return '(0 rows)'
  const colNames = columns.length ? columns.map((c) => c.name) : Object.keys(rows[0] || {})
  const escapeMd = (v) => formatCell(v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
  const header = `| ${colNames.map(escapeMd).join(' | ')} |`
  const sep = `| ${colNames.map(() => '---').join(' | ')} |`
  const body = rows.map((row) => `| ${colNames.map((c) => escapeMd(row[c])).join(' | ')} |`)
  return [header, sep, ...body].join('\n')
}

function toDelimited(columns, rows, delimiter) {
  const colNames = columns.length ? columns.map((c) => c.name) : Object.keys(rows[0] || {})
  const esc = (v) => {
    const s = formatCell(v)
    if (s.includes(delimiter) || s.includes('"') || s.includes('\n') || s.includes('\r')) {
      return `"${s.replace(/"/g, '""')}"`
    }
    return s
  }
  const lines = [colNames.map(esc).join(delimiter)]
  for (const row of rows) {
    lines.push(colNames.map((c) => esc(row[c])).join(delimiter))
  }
  return lines.join('\n')
}

function buildCompactDDL(tableName, schemaName, columns) {
  const ref = schemaName ? `${schemaName}.${tableName}` : tableName
  const lines = columns.map((col) => {
    const parts = [`  ${col.name} ${String(col.type || 'TEXT').toUpperCase()}`]
    if (col.primaryKey) parts.push('PRIMARY KEY')
    if (!col.nullable && !col.primaryKey) parts.push('NOT NULL')
    if (col.defaultValue !== undefined) parts.push(`DEFAULT ${col.defaultValue}`)
    return parts.join(' ')
  })
  return `CREATE TABLE ${ref} (\n${lines.join(',\n')}\n);`
}

function emitOutput(text, outPath) {
  if (outPath && typeof outPath === 'string') {
    const resolved = resolve(outPath)
    mkdirSync(dirname(resolved), { recursive: true })
    writeFileSync(resolved, text.endsWith('\n') ? text : `${text}\n`, 'utf8')
    console.log(JSON.stringify({ ok: true, writtenTo: resolved, bytes: Buffer.byteLength(text, 'utf8') }, null, 2))
    return
  }
  console.log(text)
}

function printHelp() {
  console.log(`NexSQL Agent Skill CLI — Review-First Multi-Database Toolkit

USAGE:
  node scripts/nexsql.mjs <command> [options]

COMMANDS:
  connections                List connections from .nexsql/connections.json (redacted)
  test                       Test a database connection and measure latency
  databases                  List databases on the target server
  tables                     List tables and views (--db, --schema, --filter)
  schema                     Inspect compact DDL schema context (--tables t1,t2 --native-ddl)
  audit                      Audit SQL script for read-only safety & risks (zero-dependency)
  split                      Split a multi-statement SQL script by dialect (zero-dependency)
  query                      Execute SQL (READ-ONLY by default; requires --allow-write for writes)
  redis                      Inspect or run Redis commands (READ-ONLY by default)
  import-connections         Preview/convert NexSQL JSON or Navicat .ncx into NexSQL JSON

CONNECTION OPTIONS:
  --conn <name>              Connection name from .nexsql/connections.json
  --config <path>            Custom connections JSON path (or NEXSQL_CONFIG env var)
  --uri <uri>                Direct URI (mysql://, postgresql://, mssql://, redis://, sqlite://)
  --sqlite <filePath>        Direct path to a SQLite database file
  --db <database>            Override target database
  --schema <schema>          Target schema (PostgreSQL default: public; MSSQL default: dbo)
  --env-file <path>          Optional .env file for \${ENV_VAR} placeholders

QUERY & AUDIT OPTIONS:
  --sql "<query>"            Inline SQL statement(s)
  --file <path.sql>          SQL script file
  --dialect <type>           Dialect for offline audit/split (mysql|postgresql|mssql|sqlite|sql)
  --allow-write              Explicitly permit write/DDL operations (use ONLY after user review)
  --transaction              Wrap multiple statements in a single BEGIN/COMMIT transaction
  --format <fmt>             Output format: table | json | csv | tsv | sql-insert (default: table)
  --table <name>             Target table name when using --format sql-insert
  --target-dialect <type>    Target SQL dialect for --format sql-insert (defaults to connection type)
  --max-rows <n>             Max rows displayed per result set (default: 200)
  --out <path>               Write output to a file instead of stdout

REDIS OPTIONS:
  --scan <pattern>           Safely iterate keys with SCAN (default pattern: *)
  --count <n>                Max keys to return for --scan (default: 100)
  --cmd "<args...>"          Redis command (e.g. --cmd "GET user:1" or pass positional args after --)

IMPORT OPTIONS:
  --file <path>              Path to Navicat .ncx or NexSQL JSON file
  --write <path>             Write normalized connections JSON (mode 0600, credentials as env vars)
`)
}

async function main() {
  const { command, positionals, flags } = parseArgs(process.argv.slice(2))

  if (command === 'help' || command === '--help' || flags.help) {
    printHelp()
    return
  }

  /* ---- Offline / zero-dependency commands ---- */
  if (command === 'connections') {
    const configPath = findConfigPath(typeof flags.config === 'string' ? flags.config : undefined)
    const list = loadConnectionsFile(configPath).map(redactConnection)
    emitOutput(JSON.stringify({ configPath, count: list.length, connections: list }, null, 2), flags.out)
    return
  }

  if (command === 'audit') {
    const sql = readSqlInput(flags)
    const dialect = typeof flags.dialect === 'string' ? flags.dialect : 'sql'
    const report = auditScript(sql, dialect)
    emitOutput(JSON.stringify(report, null, 2), flags.out)
    return
  }

  if (command === 'split') {
    const sql = readSqlInput(flags)
    const dialect = typeof flags.dialect === 'string' ? flags.dialect : 'sql'
    const statements = splitSQL(sql, dialect)
    emitOutput(JSON.stringify({ dialect, count: statements.length, statements }, null, 2), flags.out)
    return
  }

  if (command === 'import-connections') {
    const file = typeof flags.file === 'string' ? flags.file : positionals[0]
    if (!file) throw new Error('Provide --file <path.ncx|path.json> to import.')
    const parsed = parseImportFile(file)
    let writtenTo = null
    if (typeof flags.write === 'string') {
      const ready = parsed.entries.filter((e) => e.status === 'ready').map((e) => e.connection)
      writtenTo = writeConnectionsFile(flags.write, ready)
    }
    emitOutput(JSON.stringify({ ...parsed, ...(writtenTo ? { writtenTo } : {}) }, null, 2), flags.out)
    return
  }

  /* ---- Live database commands ---- */
  const conn = resolveConnection({
    connectionName: typeof flags.conn === 'string' ? flags.conn : undefined,
    uri: typeof flags.uri === 'string' ? flags.uri : undefined,
    sqlitePath: typeof flags.sqlite === 'string' ? flags.sqlite : undefined,
    configPath: typeof flags.config === 'string' ? flags.config : undefined,
    databaseOverride: typeof flags.db === 'string' ? flags.db : undefined,
    envFile: typeof flags['env-file'] === 'string' ? flags['env-file'] : undefined
  })

  const allowWrite = Boolean(flags['allow-write'])

  // Pre-flight guardrail BEFORE opening any live connection or SSH tunnel
  let preflightAudit = null
  if (command === 'query') {
    const sql = readSqlInput(flags)
    preflightAudit = auditScript(sql, conn.type)
    if (preflightAudit.statementCount === 0) {
      throw new Error('No executable SQL statements found.')
    }
    if (!allowWrite && !preflightAudit.readOnlySafe) {
      const blocked = preflightAudit.statements.filter((s) => !s.readOnlySafe)
      const details = blocked
        .map((b) => `  #${b.index} [${b.category}/${b.risk}] ${b.firstToken}: ${b.warnings.join(' ') || 'Write operation requires explicit approval.'}`)
        .join('\n')
      throw new Error(
        `Blocked by NexSQL read-only guardrail (default mode).\n${details}\n\nDraft the SQL for user review first. Re-run with --allow-write (and --transaction if multi-statement) ONLY after explicit user confirmation.`
      )
    }
  }

  const driver = await openDriver(conn, { readOnly: !allowWrite })

  try {
    if (command === 'test') {
      const start = Date.now()
      await driver.test()
      emitOutput(
        JSON.stringify(
          {
            ok: true,
            connection: redactConnection(conn),
            latencyMs: Date.now() - start
          },
          null,
          2
        ),
        flags.out
      )
      return
    }

    if (command === 'redis') {
      if (conn.type !== 'redis') {
        throw new Error(`Command "redis" requires a Redis connection, got "${conn.type}".`)
      }
      if (flags.scan) {
        const pattern = typeof flags.scan === 'string' ? flags.scan : '*'
        const count = flags.count ? Number(flags.count) : 100
        const keys = await driver.scanKeys(pattern, count)
        emitOutput(JSON.stringify({ pattern, count: keys.length, keys }, null, 2), flags.out)
        return
      }
      let cmdArgs = positionals
      if (typeof flags.cmd === 'string') {
        cmdArgs = flags.cmd.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((s) => s.replace(/^["']|["']$/g, '')) || []
      }
      if (!cmdArgs.length) {
        throw new Error('Provide --scan <pattern> or --cmd "<REDIS COMMAND>" (e.g. --cmd "INFO server").')
      }
      if (!allowWrite && !isRedisReadOnlyCommand(cmdArgs)) {
        throw new Error(
          `Blocked Redis command "${cmdArgs[0]}" in read-only mode. Present the command to the user for review and re-run with --allow-write if approved.`
        )
      }
      const result = await driver.sendCommand(cmdArgs)
      emitOutput(JSON.stringify({ command: cmdArgs, result }, null, 2), flags.out)
      return
    }

    if (conn.type === 'redis') {
      throw new Error(`Use "redis" or "test" subcommands for Redis connections (got "${command}").`)
    }

    if (command === 'databases') {
      const databases = await driver.getDatabases()
      emitOutput(JSON.stringify({ connection: conn.name, type: conn.type, databases }, null, 2), flags.out)
      return
    }

    if (command === 'tables') {
      const schemaName = typeof flags.schema === 'string' ? flags.schema : undefined
      let tables = await driver.getTables(conn.database, schemaName)
      if (typeof flags.filter === 'string') {
        const needle = flags.filter.toLowerCase()
        tables = tables.filter((t) => t.name.toLowerCase().includes(needle))
      }
      emitOutput(JSON.stringify({ connection: conn.name, database: conn.database || 'main', count: tables.length, tables }, null, 2), flags.out)
      return
    }

    if (command === 'schema') {
      const schemaName = typeof flags.schema === 'string' ? flags.schema : undefined
      let tables = await driver.getTables(conn.database, schemaName)
      if (typeof flags.tables === 'string') {
        const wanted = new Set(
          flags.tables
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean)
        )
        tables = tables.filter((t) => wanted.has(t.name.toLowerCase()))
      }
      const nativeDdl = Boolean(flags['native-ddl'])
      const chunks = [`-- Connection: ${conn.name} (${conn.type}) | Database: ${conn.database || 'main'}`]
      for (const t of tables) {
        if (nativeDdl && driver.getTableDDL) {
          chunks.push(await driver.getTableDDL(t.name, conn.database, t.schema || schemaName))
        } else {
          const cols = await driver.getColumns(t.name, conn.database, t.schema || schemaName)
          chunks.push(buildCompactDDL(t.name, t.schema, cols))
        }
      }
      emitOutput(chunks.join('\n\n'), flags.out)
      return
    }

    if (command === 'query') {
      const audit = preflightAudit
      const statements = audit.statements.map((s) => s.statement)
      const useTx = Boolean(flags.transaction)
      const start = Date.now()
      const results = useTx
        ? await driver.transaction(statements)
        : await (async () => {
            const out = []
            for (const stmt of statements) {
              out.push(await driver.execute(stmt))
            }
            return out
          })()
      const durationMs = Date.now() - start

      const format = typeof flags.format === 'string' ? flags.format.toLowerCase() : 'table'
      const maxRows = flags['max-rows'] ? Number(flags['max-rows']) : 200

      if (format === 'json') {
        const payload = {
          connection: conn.name,
          type: conn.type,
          mode: allowWrite ? 'read-write' : 'read-only',
          transaction: useTx,
          durationMs,
          auditWarnings: audit.statements.flatMap((s) => s.warnings),
          results: results.map((r, idx) => ({
            statementIndex: idx + 1,
            rowCount: r.rowCount,
            affectedRows: r.affectedRows,
            truncated: r.rows.length > maxRows,
            columns: r.columns,
            rows: r.rows.slice(0, maxRows)
          }))
        }
        emitOutput(JSON.stringify(payload, null, 2), flags.out)
        return
      }

      const last = results[results.length - 1]
      const limitedRows = last.rows.slice(0, maxRows)

      if (format === 'csv') {
        emitOutput(toDelimited(last.columns, limitedRows, ','), flags.out)
        return
      }
      if (format === 'tsv') {
        emitOutput(toDelimited(last.columns, limitedRows, '\t'), flags.out)
        return
      }
      if (format === 'sql-insert') {
        const targetTable = typeof flags.table === 'string' ? flags.table : ''
        if (!targetTable) throw new Error('--format sql-insert requires --table <table_name>.')
        const targetDialect = typeof flags['target-dialect'] === 'string' ? flags['target-dialect'] : conn.type
        const colNames = last.columns.length ? last.columns.map((c) => c.name) : Object.keys(limitedRows[0] || {})
        const lines = limitedRows.map((row) => buildExportInsert(targetDialect, targetTable, colNames, row))
        emitOutput(lines.join('\n'), flags.out)
        return
      }

      // Default: human-friendly Markdown table with summary footer
      const sections = results.map((res, idx) => {
        const prefix = results.length > 1 ? `### Statement ${idx + 1}\n\n` : ''
        if (res.rows.length > 0 || res.columns.length > 0) {
          const shown = res.rows.slice(0, maxRows)
          const note =
            res.rows.length > maxRows
              ? `\n\n_Showing ${maxRows} of ${res.rows.length} rows (use --max-rows or --out to export more)._`
              : `\n\n_${res.rows.length} row(s) returned in ${durationMs} ms._`
          return `${prefix}${toMarkdownTable(res.columns, shown)}${note}`
        }
        return `${prefix}_Statement executed successfully (affectedRows: ${res.affectedRows ?? res.rowCount}, ${durationMs} ms)._`
      })
      emitOutput(sections.join('\n\n'), flags.out)
      return
    }

    throw new Error(`Unknown command "${command}". Run "node scripts/nexsql.mjs help" for usage.`)
  } finally {
    await driver.close()
  }
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
