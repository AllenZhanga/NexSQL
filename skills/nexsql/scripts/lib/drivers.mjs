/**
 * Unified multi-database driver layer for the NexSQL Agent Skill.
 * Supports:
 * - SQLite (zero-install via Node 22.5+ built-in node:sqlite, or sqlite3 CLI fallback)
 * - MySQL / MariaDB (mysql2/promise)
 * - PostgreSQL (pg)
 * - SQL Server / MSSQL (mssql)
 * - Redis (redis)
 */

import { execFileSync } from 'node:child_process'
import { createConnection } from 'node:net'
import { openSshTunnel } from './ssh-tunnel.mjs'
import { quoteSQLIdentifier } from './sql-tools.mjs'

async function requireDriver(pkgName, engineLabel) {
  try {
    return await import(pkgName)
  } catch {
    throw new Error(
      `${engineLabel} requires the "${pkgName}" driver. Run "npm install" once inside the NexSQL skill's scripts/ directory.`
    )
  }
}

/* =========================== SQLite Driver =========================== */

async function createSqliteDriver(config, readOnly) {
  const filePath = config.filePath
  if (!filePath) throw new Error('SQLite connection requires filePath (or --sqlite <path>).')

  // Strategy 1: Node 22.5+ built-in node:sqlite (zero external dependencies)
  let nodeSqlite = null
  try {
    nodeSqlite = await import('node:sqlite')
  } catch {
    nodeSqlite = null
  }

  if (nodeSqlite?.DatabaseSync) {
    const { DatabaseSync } = nodeSqlite
    const db = new DatabaseSync(filePath, { readOnly })
    if (!readOnly) {
      db.exec('PRAGMA foreign_keys = ON')
    }

    const queryRows = (sql, params = []) => {
      const stmt = db.prepare(sql)
      return stmt.all(...params)
    }

    return {
      type: 'sqlite',
      async test() {
        queryRows('SELECT 1 AS ok')
      },
      async getDatabases() {
        return ['main']
      },
      async getTables() {
        return queryRows(
          `SELECT name, type FROM sqlite_master
           WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
           ORDER BY name`
        ).map((r) => ({ name: r.name, type: r.type }))
      },
      async getColumns(table) {
        const quoted = quoteSQLIdentifier('sqlite', table)
        return queryRows(`PRAGMA table_info(${quoted})`).map((r) => ({
          name: r.name,
          type: r.type || 'TEXT',
          nullable: Number(r.notnull) === 0,
          primaryKey: Number(r.pk) > 0,
          defaultValue: r.dflt_value ?? undefined
        }))
      },
      async getTableDDL(table) {
        const rows = queryRows(
          `SELECT sql FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?`,
          [table]
        )
        return rows[0]?.sql || `-- DDL not available for ${table}`
      },
      async execute(sql) {
        const upper = sql.trim().toUpperCase()
        const returnsRows =
          upper.startsWith('SELECT') ||
          upper.startsWith('WITH') ||
          upper.startsWith('PRAGMA') ||
          upper.startsWith('EXPLAIN') ||
          /\bRETURNING\b/i.test(sql)
        const stmt = db.prepare(sql)
        if (returnsRows) {
          const rows = stmt.all()
          const columns = rows.length > 0 ? Object.keys(rows[0]).map((name) => ({ name })) : []
          return { columns, rows, rowCount: rows.length }
        }
        const info = stmt.run()
        return { columns: [], rows: [], rowCount: Number(info.changes || 0), affectedRows: Number(info.changes || 0) }
      },
      async transaction(statements) {
        db.exec('BEGIN')
        try {
          const results = []
          for (const stmt of statements) {
            results.push(await this.execute(stmt))
          }
          db.exec('COMMIT')
          return results
        } catch (err) {
          try {
            db.exec('ROLLBACK')
          } catch {
            // ignore rollback error
          }
          throw err
        }
      },
      async close() {
        db.close()
      }
    }
  }

  // Strategy 2: System sqlite3 CLI fallback (macOS/Linux have sqlite3 preinstalled)
  const runCli = (sql, jsonMode = true) => {
    const args = []
    if (readOnly) args.push('-readonly')
    if (jsonMode) args.push('-json')
    args.push(filePath, sql)
    const stdout = execFileSync('sqlite3', args, { encoding: 'utf8', maxBuffer: 25 * 1024 * 1024 })
    if (!jsonMode) return stdout.trim()
    const trimmed = stdout.trim()
    return trimmed ? JSON.parse(trimmed) : []
  }

  try {
    runCli('SELECT 1 AS ok;', true)
  } catch (cliErr) {
    throw new Error(
      `SQLite failed: Node built-in node:sqlite unavailable and system "sqlite3" CLI failed (${cliErr.message}).`
    )
  }

  return {
    type: 'sqlite',
    async test() {
      runCli('SELECT 1 AS ok;', true)
    },
    async getDatabases() {
      return ['main']
    },
    async getTables() {
      return runCli(
        `SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name;`,
        true
      )
    },
    async getColumns(table) {
      const quoted = quoteSQLIdentifier('sqlite', table)
      return runCli(`PRAGMA table_info(${quoted});`, true).map((r) => ({
        name: r.name,
        type: r.type || 'TEXT',
        nullable: Number(r.notnull) === 0,
        primaryKey: Number(r.pk) > 0,
        defaultValue: r.dflt_value ?? undefined
      }))
    },
    async getTableDDL(table) {
      const escaped = String(table).replace(/'/g, "''")
      const rows = runCli(
        `SELECT sql FROM sqlite_master WHERE type IN ('table', 'view') AND name = '${escaped}';`,
        true
      )
      return rows[0]?.sql || `-- DDL not available for ${table}`
    },
    async execute(sql) {
      const upper = sql.trim().toUpperCase()
      const returnsRows =
        upper.startsWith('SELECT') ||
        upper.startsWith('WITH') ||
        upper.startsWith('PRAGMA') ||
        upper.startsWith('EXPLAIN') ||
        /\bRETURNING\b/i.test(sql)
      if (returnsRows) {
        const rows = runCli(sql, true)
        const columns = rows.length > 0 ? Object.keys(rows[0]).map((name) => ({ name })) : []
        return { columns, rows, rowCount: rows.length }
      }
      runCli(sql, false)
      return { columns: [], rows: [], rowCount: 0, affectedRows: 0 }
    },
    async transaction(statements) {
      const script = `BEGIN;\n${statements.map((s) => (s.endsWith(';') ? s : `${s};`)).join('\n')}\nCOMMIT;`
      runCli(script, false)
      return statements.map(() => ({ columns: [], rows: [], rowCount: 0 }))
    },
    async close() {}
  }
}

/* =========================== MySQL Driver =========================== */

async function createMysqlDriver(config) {
  const mysqlMod = await requireDriver('mysql2/promise', 'MySQL')
  const mysql = mysqlMod.default || mysqlMod
  const pool = mysql.createPool({
    host: config.tlsServerName || config.host || '127.0.0.1',
    port: Number(config.port || 3306),
    ...(config.tlsServerName ? { stream: () => createConnection(Number(config.port), config.host) } : {}),
    database: config.database || undefined,
    user: config.username,
    password: config.password,
    ssl: config.ssl ? { rejectUnauthorized: false } : undefined,
    waitForConnections: true,
    connectionLimit: 3,
    multipleStatements: false
  })

  const withConn = async (fn) => {
    const conn = await pool.getConnection()
    try {
      if (config.database) {
        await conn.query(`USE ${quoteSQLIdentifier('mysql', config.database)}`)
      }
      return await fn(conn)
    } finally {
      conn.release()
    }
  }

  return {
    type: 'mysql',
    async test() {
      const conn = await pool.getConnection()
      try {
        await conn.ping()
      } finally {
        conn.release()
      }
    },
    async getDatabases() {
      const [rows] = await pool.query('SHOW DATABASES')
      return rows.map((r) => r.Database)
    },
    async getTables(database) {
      const db = database || config.database
      if (!db) throw new Error('Specify --db <database> or configure "database" in the connection profile.')
      const [rows] = await pool.query(
        `SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`,
        [db]
      )
      return rows.map((r) => ({
        name: r.TABLE_NAME,
        type: r.TABLE_TYPE === 'VIEW' ? 'view' : 'table'
      }))
    },
    async getColumns(table, database) {
      const db = database || config.database
      const [rows] = await pool.query(
        `SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE, COLUMN_KEY, COLUMN_DEFAULT
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
         ORDER BY ORDINAL_POSITION`,
        [db, table]
      )
      return rows.map((r) => ({
        name: r.COLUMN_NAME,
        type: r.DATA_TYPE,
        nullable: r.IS_NULLABLE === 'YES',
        primaryKey: r.COLUMN_KEY === 'PRI',
        defaultValue: r.COLUMN_DEFAULT ?? undefined
      }))
    },
    async getTableDDL(table, database) {
      const db = database || config.database
      const ref = db
        ? `${quoteSQLIdentifier('mysql', db)}.${quoteSQLIdentifier('mysql', table)}`
        : quoteSQLIdentifier('mysql', table)
      const [rows] = await pool.query(`SHOW CREATE TABLE ${ref}`)
      const row = rows[0] || {}
      return row['Create Table'] || row['Create View'] || `-- DDL not available for ${table}`
    },
    async execute(sql) {
      return withConn(async (conn) => {
        const [result, fields] = await conn.query(sql)
        if (Array.isArray(result)) {
          const columns = (fields || []).map((f) => ({ name: f.name }))
          return { columns, rows: result, rowCount: result.length }
        }
        return {
          columns: [],
          rows: [],
          rowCount: result?.affectedRows ?? 0,
          affectedRows: result?.affectedRows ?? 0
        }
      })
    },
    async transaction(statements) {
      return withConn(async (conn) => {
        await conn.beginTransaction()
        try {
          const results = []
          for (const stmt of statements) {
            const [result, fields] = await conn.query(stmt)
            if (Array.isArray(result)) {
              results.push({ columns: (fields || []).map((f) => ({ name: f.name })), rows: result, rowCount: result.length })
            } else {
              results.push({ columns: [], rows: [], rowCount: result?.affectedRows ?? 0, affectedRows: result?.affectedRows ?? 0 })
            }
          }
          await conn.commit()
          return results
        } catch (err) {
          await conn.rollback().catch(() => {})
          throw err
        }
      })
    },
    async close() {
      await pool.end()
    }
  }
}

/* =========================== PostgreSQL Driver =========================== */

async function createPostgresDriver(config) {
  const pgMod = await requireDriver('pg', 'PostgreSQL')
  const Pool = pgMod.Pool || pgMod.default?.Pool
  const pool = new Pool({
    host: config.host || '127.0.0.1',
    port: Number(config.port || 5432),
    database: config.database || 'postgres',
    user: config.username,
    password: config.password,
    ssl: config.ssl ? { rejectUnauthorized: false, servername: config.tlsServerName } : undefined,
    max: 3,
    connectionTimeoutMillis: 15000
  })

  return {
    type: 'postgresql',
    async test() {
      await pool.query('SELECT 1')
    },
    async getDatabases() {
      const res = await pool.query(`SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname`)
      return res.rows.map((r) => r.datname)
    },
    async getTables(_database, schema = 'public') {
      const res = await pool.query(
        `SELECT table_schema, table_name, table_type
         FROM information_schema.tables
         WHERE table_schema = $1
         ORDER BY table_name`,
        [schema]
      )
      return res.rows.map((r) => ({
        schema: r.table_schema,
        name: r.table_name,
        type: r.table_type === 'VIEW' ? 'view' : 'table'
      }))
    },
    async getColumns(table, _database, schema = 'public') {
      const res = await pool.query(
        `SELECT
           c.column_name, c.data_type, c.is_nullable, c.column_default,
           CASE WHEN pk.column_name IS NOT NULL THEN true ELSE false END AS is_primary_key
         FROM information_schema.columns c
         LEFT JOIN (
           SELECT ku.column_name
           FROM information_schema.table_constraints tc
           JOIN information_schema.key_column_usage ku
             ON tc.constraint_name = ku.constraint_name AND tc.table_schema = ku.table_schema
           WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = $1 AND tc.table_name = $2
         ) pk ON c.column_name = pk.column_name
         WHERE c.table_schema = $1 AND c.table_name = $2
         ORDER BY c.ordinal_position`,
        [schema, table]
      )
      return res.rows.map((r) => ({
        name: r.column_name,
        type: r.data_type,
        nullable: r.is_nullable === 'YES',
        primaryKey: Boolean(r.is_primary_key),
        defaultValue: r.column_default ?? undefined
      }))
    },
    async getTableDDL(table, _database, schema = 'public') {
      const cols = await this.getColumns(table, _database, schema)
      const colLines = cols.map((c) => {
        const parts = [`  ${quoteSQLIdentifier('postgresql', c.name)} ${c.type.toUpperCase()}`]
        if (c.primaryKey) parts.push('PRIMARY KEY')
        if (!c.nullable && !c.primaryKey) parts.push('NOT NULL')
        if (c.defaultValue !== undefined) parts.push(`DEFAULT ${c.defaultValue}`)
        return parts.join(' ')
      })
      return `CREATE TABLE ${quoteSQLIdentifier('postgresql', schema)}.${quoteSQLIdentifier('postgresql', table)} (\n${colLines.join(',\n')}\n);`
    },
    async execute(sql) {
      const res = await pool.query(sql)
      const columns = (res.fields || []).map((f) => ({ name: f.name }))
      return {
        columns,
        rows: res.rows || [],
        rowCount: res.rowCount ?? (res.rows ? res.rows.length : 0),
        affectedRows: res.rowCount ?? 0
      }
    },
    async transaction(statements) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const results = []
        for (const stmt of statements) {
          const res = await client.query(stmt)
          results.push({
            columns: (res.fields || []).map((f) => ({ name: f.name })),
            rows: res.rows || [],
            rowCount: res.rowCount ?? (res.rows ? res.rows.length : 0),
            affectedRows: res.rowCount ?? 0
          })
        }
        await client.query('COMMIT')
        return results
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        throw err
      } finally {
        client.release()
      }
    },
    async close() {
      await pool.end()
    }
  }
}

/* =========================== MSSQL Driver =========================== */

async function createMssqlDriver(config) {
  const mssqlMod = await requireDriver('mssql', 'SQL Server (MSSQL)')
  const mssql = mssqlMod.default || mssqlMod
  const pool = await new mssql.ConnectionPool({
    server: config.host || '127.0.0.1',
    port: Number(config.port || 1433),
    database: config.database || undefined,
    user: config.username,
    password: config.password,
    options: {
      encrypt: config.ssl ?? true,
      serverName: config.tlsServerName,
      trustServerCertificate: true,
      enableArithAbort: true
    },
    pool: { max: 3, min: 0, idleTimeoutMillis: 15000 }
  }).connect()

  return {
    type: 'mssql',
    async test() {
      await pool.request().query('SELECT 1 AS ok')
    },
    async getDatabases() {
      const res = await pool.request().query('SELECT name FROM sys.databases ORDER BY name')
      return res.recordset.map((r) => r.name)
    },
    async getTables(database, schema = 'dbo') {
      const prefix = database ? `${quoteSQLIdentifier('mssql', database)}..` : ''
      const req = pool.request()
      req.input('schemaName', mssql.NVarChar, schema)
      const res = await req.query(
        `SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE FROM ${prefix}information_schema.tables WHERE TABLE_SCHEMA = @schemaName ORDER BY TABLE_NAME`
      )
      return res.recordset.map((r) => ({
        schema: r.TABLE_SCHEMA,
        name: r.TABLE_NAME,
        type: r.TABLE_TYPE === 'VIEW' ? 'view' : 'table'
      }))
    },
    async getColumns(table, database, schema = 'dbo') {
      const prefix = database ? `${quoteSQLIdentifier('mssql', database)}..` : ''
      const req = pool.request()
      req.input('tableName', mssql.NVarChar, table)
      req.input('schemaName', mssql.NVarChar, schema)
      const res = await req.query(
        `SELECT c.COLUMN_NAME, c.DATA_TYPE, c.IS_NULLABLE, c.COLUMN_DEFAULT,
                CASE WHEN pk.COLUMN_NAME IS NOT NULL THEN 1 ELSE 0 END AS IS_PRIMARY_KEY
         FROM ${prefix}information_schema.COLUMNS c
         LEFT JOIN (
           SELECT ku.COLUMN_NAME
           FROM ${prefix}information_schema.TABLE_CONSTRAINTS tc
           JOIN ${prefix}information_schema.KEY_COLUMN_USAGE ku
             ON tc.CONSTRAINT_NAME = ku.CONSTRAINT_NAME
           WHERE tc.CONSTRAINT_TYPE = 'PRIMARY KEY' AND tc.TABLE_SCHEMA = @schemaName AND tc.TABLE_NAME = @tableName
         ) pk ON c.COLUMN_NAME = pk.COLUMN_NAME
         WHERE c.TABLE_SCHEMA = @schemaName AND c.TABLE_NAME = @tableName
         ORDER BY c.ORDINAL_POSITION`
      )
      return res.recordset.map((r) => ({
        name: r.COLUMN_NAME,
        type: r.DATA_TYPE,
        nullable: r.IS_NULLABLE === 'YES',
        primaryKey: Number(r.IS_PRIMARY_KEY) === 1,
        defaultValue: r.COLUMN_DEFAULT ?? undefined
      }))
    },
    async getTableDDL(table, database, schema = 'dbo') {
      const cols = await this.getColumns(table, database, schema)
      const colLines = cols.map((c) => {
        const parts = [`  ${quoteSQLIdentifier('mssql', c.name)} ${c.type.toUpperCase()}`]
        if (c.primaryKey) parts.push('PRIMARY KEY')
        if (!c.nullable && !c.primaryKey) parts.push('NOT NULL')
        if (c.defaultValue !== undefined) parts.push(`DEFAULT ${c.defaultValue}`)
        return parts.join(' ')
      })
      return `CREATE TABLE ${quoteSQLIdentifier('mssql', schema)}.${quoteSQLIdentifier('mssql', table)} (\n${colLines.join(',\n')}\n);`
    },
    async execute(sql) {
      const scoped = config.database ? `USE ${quoteSQLIdentifier('mssql', config.database)};\n${sql}` : sql
      const res = await pool.request().query(scoped)
      const rows = res.recordset || []
      const columns = rows.length > 0 ? Object.keys(rows[0]).map((name) => ({ name })) : []
      const affected = (res.rowsAffected || []).reduce((a, b) => a + b, 0)
      return { columns, rows, rowCount: rows.length || affected, affectedRows: affected }
    },
    async transaction(statements) {
      const tx = new mssql.Transaction(pool)
      await tx.begin()
      try {
        if (config.database) {
          await new mssql.Request(tx).query(`USE ${quoteSQLIdentifier('mssql', config.database)}`)
        }
        const results = []
        for (const stmt of statements) {
          const res = await new mssql.Request(tx).query(stmt)
          const rows = res.recordset || []
          const affected = (res.rowsAffected || []).reduce((a, b) => a + b, 0)
          results.push({
            columns: rows.length > 0 ? Object.keys(rows[0]).map((name) => ({ name })) : [],
            rows,
            rowCount: rows.length || affected,
            affectedRows: affected
          })
        }
        await tx.commit()
        return results
      } catch (err) {
        await tx.rollback().catch(() => {})
        throw err
      }
    },
    async close() {
      await pool.close()
    }
  }
}

/* =========================== Redis Driver =========================== */

async function createRedisDriver(config) {
  const redisMod = await requireDriver('redis', 'Redis')
  const createClient = redisMod.createClient || redisMod.default?.createClient
  const dbIndex = config.database && /^\d+$/.test(String(config.database)) ? Number(config.database) : 0
  const client = createClient({
    socket: {
      host: config.host || '127.0.0.1',
      port: Number(config.port || 6379),
      tls: config.ssl ? true : undefined,
      servername: config.tlsServerName,
      connectTimeout: 15000
    },
    username: config.username || undefined,
    password: config.password || undefined,
    database: dbIndex
  })
  await client.connect()

  return {
    type: 'redis',
    async test() {
      await client.ping()
    },
    async sendCommand(args) {
      return client.sendCommand(args.map(String))
    },
    async scanKeys(pattern = '*', count = 100) {
      const keys = []
      let cursor = '0'
      do {
        const res = await client.sendCommand(['SCAN', cursor, 'MATCH', pattern, 'COUNT', String(Math.min(count, 200))])
        cursor = String(res[0])
        for (const k of res[1] || []) {
          keys.push(k)
          if (keys.length >= count) break
        }
      } while (cursor !== '0' && keys.length < count)
      return keys
    },
    async close() {
      await client.quit().catch(() => client.disconnect())
    }
  }
}

/* =========================== Factory =========================== */

export async function openDriver(rawConfig, { readOnly = true } = {}) {
  const tunnel = await openSshTunnel(rawConfig)
  const config = tunnel.config
  try {
    let driver
    if (config.type === 'sqlite') driver = await createSqliteDriver(config, readOnly)
    else if (config.type === 'mysql') driver = await createMysqlDriver(config)
    else if (config.type === 'postgresql') driver = await createPostgresDriver(config)
    else if (config.type === 'mssql') driver = await createMssqlDriver(config)
    else if (config.type === 'redis') driver = await createRedisDriver(config)
    else throw new Error(`Unsupported database type: ${config.type}`)

    const originalClose = driver.close.bind(driver)
    driver.close = async () => {
      try {
        await originalClose()
      } finally {
        await tunnel.close()
      }
    }
    return driver
  } catch (err) {
    await tunnel.close()
    throw err
  }
}
