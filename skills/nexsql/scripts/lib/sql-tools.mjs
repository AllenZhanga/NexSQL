/**
 * Zero-dependency SQL utilities ported from NexSQL core:
 * - Dialect-aware multi-statement splitter (MySQL DELIMITER, MSSQL GO, PG dollar-quoting, SQLite triggers)
 * - Read-only / write / destructive SQL safety classifier
 * - Dialect-safe identifier quoting, literal escaping, and INSERT statement generation
 */

/**
 * Split a SQL script into individual statements without breaking on separators
 * inside string literals, quoted identifiers, comments, dollar-quoted blocks,
 * MySQL DELIMITER blocks, MSSQL GO batches, or SQLite CREATE TRIGGER blocks.
 */
export function splitSQL(source, dialect = 'sql') {
  const statements = []
  let start = 0
  let i = 0
  let quote = ''
  let dollar = ''
  let commentDepth = 0
  let escapeString = false
  let lineComment = false
  let delimiter = ';'
  let meaningful = false
  let trigger = false
  let triggerDepth = 0
  let token = ''
  let prefix = ''

  const word = () => {
    if (!token) return
    const upper = token.toUpperCase()
    prefix += ` ${upper}`
    if (dialect === 'sqlite' && /^\s*CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/.test(prefix)) {
      trigger = true
    }
    if (trigger && (upper === 'BEGIN' || upper === 'CASE')) triggerDepth++
    if (trigger && upper === 'END') triggerDepth--
    token = ''
  }

  const flush = (end) => {
    word()
    if (meaningful) {
      const stmt = source.slice(start, end).trim()
      if (stmt) statements.push(stmt)
    }
    meaningful = false
    prefix = ''
    trigger = false
    triggerDepth = 0
  }

  while (i < source.length) {
    const ch = source[i]
    const next = source[i + 1]

    if (lineComment) {
      if (ch === '\n') lineComment = false
      i++
      continue
    }

    if (commentDepth) {
      if (ch === '/' && next === '*' && dialect !== 'mysql') {
        commentDepth++
        i += 2
      } else if (ch === '*' && next === '/') {
        commentDepth--
        i += 2
      } else {
        i++
      }
      continue
    }

    if (dollar) {
      if (source.startsWith(dollar, i)) {
        i += dollar.length
        dollar = ''
      } else {
        i++
      }
      continue
    }

    if (quote) {
      if (ch === quote) {
        if (next === quote) {
          i += 2
        } else {
          quote = ''
          i++
        }
      } else if (ch === '\\' && escapeString) {
        i += 2
      } else {
        i++
      }
      continue
    }

    if ((i === 0 || source[i - 1] === '\n') && dialect === 'mysql') {
      const match = source.slice(i).match(/^[ \t]*DELIMITER\s+(\S+)[ \t]*(?:\r?\n|$)/i)
      if (match) {
        if (meaningful) {
          throw new Error('DELIMITER must appear between complete statements.')
        }
        delimiter = match[1]
        i += match[0].length
        start = i
        continue
      }
    }

    if ((i === 0 || source[i - 1] === '\n') && dialect === 'mssql') {
      const match = source.slice(i).match(/^[ \t]*GO[ \t]*(?:--[^\n]*)?(?:\r?\n|$)/i)
      if (match) {
        flush(i)
        i += match[0].length
        start = i
        continue
      }
      if (/^[ \t]*GO\s+\d+\b/i.test(source.slice(i))) {
        throw new Error('Repeated GO count (e.g. GO 5) is not supported; expand into explicit batches.')
      }
    }

    if (
      ch === '-' &&
      next === '-' &&
      (dialect !== 'mysql' || !source[i + 2] || /\s/.test(source[i + 2]))
    ) {
      word()
      lineComment = true
      i += 2
      continue
    }

    if (ch === '#' && dialect === 'mysql') {
      word()
      lineComment = true
      i++
      continue
    }

    if (ch === '/' && next === '*') {
      word()
      if (source[i + 2] === '!') meaningful = true
      commentDepth = 1
      i += 2
      continue
    }

    if (ch === "'" || ch === '"' || ch === '`' || (ch === '[' && dialect !== 'postgresql')) {
      escapeString =
        dialect === 'mysql' ||
        (dialect === 'postgresql' && ch === "'" && /(?:^|[^\w])E$/i.test(source.slice(0, i)))
      word()
      quote = ch === '[' ? ']' : ch
      meaningful = true
      i++
      continue
    }

    if (dialect === 'postgresql' && ch === '$') {
      const match = source.slice(i).match(/^\$(?:[A-Za-z_]\w*)?\$/)
      if (match) {
        word()
        dollar = match[0]
        meaningful = true
        i += dollar.length
        continue
      }
    }

    if (!triggerDepth && source.startsWith(delimiter, i)) {
      flush(i)
      i += delimiter.length
      start = i
      continue
    }

    if (/[A-Za-z0-9_]/.test(ch)) {
      token += ch
      meaningful = true
    } else {
      word()
      if (!/\s/.test(ch)) meaningful = true
    }
    i++
  }

  flush(source.length)
  return statements
}

/**
 * Strip leading/inline comments and string literals to safely inspect SQL keywords
 * without false positives from text inside strings or comments.
 */
export function stripCommentsAndLiterals(sql, dialect = 'sql') {
  let out = ''
  let i = 0
  let quote = ''
  let dollar = ''
  let commentDepth = 0
  let lineComment = false
  let escapeString = false

  while (i < sql.length) {
    const ch = sql[i]
    const next = sql[i + 1]

    if (lineComment) {
      if (ch === '\n') {
        lineComment = false
        out += '\n'
      }
      i++
      continue
    }

    if (commentDepth) {
      if (ch === '/' && next === '*' && dialect !== 'mysql') {
        commentDepth++
        i += 2
      } else if (ch === '*' && next === '/') {
        commentDepth--
        i += 2
        out += ' '
      } else {
        i++
      }
      continue
    }

    if (dollar) {
      if (sql.startsWith(dollar, i)) {
        i += dollar.length
        dollar = ''
        out += " '' "
      } else {
        i++
      }
      continue
    }

    if (quote) {
      if (ch === quote) {
        if (next === quote) {
          i += 2
        } else {
          quote = ''
          i++
          out += " '' "
        }
      } else if (ch === '\\' && escapeString) {
        i += 2
      } else {
        i++
      }
      continue
    }

    if (
      ch === '-' &&
      next === '-' &&
      (dialect !== 'mysql' || !sql[i + 2] || /\s/.test(sql[i + 2]))
    ) {
      lineComment = true
      i += 2
      continue
    }
    if (ch === '#' && dialect === 'mysql') {
      lineComment = true
      i++
      continue
    }
    if (ch === '/' && next === '*') {
      commentDepth = 1
      i += 2
      continue
    }
    if (ch === "'") {
      escapeString =
        dialect === 'mysql' ||
        (dialect === 'postgresql' && /(?:^|[^\w])E$/i.test(sql.slice(0, i)))
      quote = "'"
      i++
      continue
    }
    if (dialect === 'postgresql' && ch === '$') {
      const match = sql.slice(i).match(/^\$(?:[A-Za-z_]\w*)?\$/)
      if (match) {
        dollar = match[0]
        i += dollar.length
        continue
      }
    }

    out += ch
    i++
  }

  return out
}

const READONLY_PREFIXES = new Set([
  'SELECT',
  'SHOW',
  'DESCRIBE',
  'DESC',
  'EXPLAIN',
  'VALUES',
  'TABLE'
])

const DESTRUCTIVE_KEYWORDS = [
  'DROP',
  'TRUNCATE',
  'ALTER',
  'GRANT',
  'REVOKE',
  'FLUSH',
  'RESET',
  'SHUTDOWN'
]

const WRITE_KEYWORDS = [
  'INSERT',
  'UPDATE',
  'DELETE',
  'MERGE',
  'REPLACE',
  'UPSERT',
  'CREATE',
  'DROP',
  'ALTER',
  'TRUNCATE',
  'RENAME',
  'GRANT',
  'REVOKE',
  'COPY',
  'LOAD',
  'IMPORT',
  'VACUUM',
  'ANALYZE',
  'REINDEX',
  'CALL',
  'EXEC',
  'EXECUTE',
  'DO',
  'LOCK',
  'UNLOCK',
  'SET',
  'ATTACH',
  'DETACH'
]

/**
 * Audit a single SQL statement for safety classification and risk warnings.
 */
export function auditStatement(statement, dialect = 'sql') {
  const cleaned = stripCommentsAndLiterals(statement, dialect).trim()
  const upper = cleaned.toUpperCase()
  const firstTokenMatch = upper.match(/^([A-Z_]+)/)
  const firstToken = firstTokenMatch ? firstTokenMatch[1] : 'UNKNOWN'

  const warnings = []
  let category = 'write'
  let risk = 'medium'
  let readOnlySafe = false

  if (!cleaned) {
    return {
      statement,
      firstToken: 'EMPTY',
      category: 'noop',
      risk: 'none',
      readOnlySafe: true,
      warnings: []
    }
  }

  // PRAGMA in SQLite: read-only unless it assigns a value (PRAGMA foo = bar)
  if (firstToken === 'PRAGMA') {
    if (/^PRAGMA\s+[A-Z0-9_."`[\]]+\s*=/i.test(upper)) {
      category = 'write'
      risk = 'medium'
      readOnlySafe = false
      warnings.push('PRAGMA assignment modifies SQLite session or database settings.')
    } else {
      category = 'read'
      risk = 'low'
      readOnlySafe = true
    }
  } else if (firstToken === 'WITH') {
    // CTEs can wrap INSERT/UPDATE/DELETE/MERGE in Postgres/MSSQL/SQLite
    const hasMutatingKeyword = new RegExp(`\\b(${WRITE_KEYWORDS.join('|')})\\b`).test(upper)
    if (hasMutatingKeyword) {
      category = 'write'
      risk = 'high'
      readOnlySafe = false
      warnings.push('CTE (WITH ...) contains a data-modifying statement.')
    } else {
      category = 'read'
      risk = 'low'
      readOnlySafe = true
    }
  } else if (firstToken === 'EXPLAIN') {
    // EXPLAIN ANALYZE actually executes the query (and mutations if present!)
    if (/\bANALYZE\b/.test(upper) && new RegExp(`\\b(${WRITE_KEYWORDS.join('|')})\\b`).test(upper.replace(/\bANALYZE\b/g, ''))) {
      category = 'write'
      risk = 'high'
      readOnlySafe = false
      warnings.push('EXPLAIN ANALYZE on a mutating query executes the mutation!')
    } else {
      category = 'read'
      risk = 'low'
      readOnlySafe = true
    }
  } else if (READONLY_PREFIXES.has(firstToken)) {
    // Guard against SELECT ... INTO (creates tables / writes files in MySQL/PG/MSSQL)
    if (firstToken === 'SELECT' && /\bINTO\s+(OUTFILE|DUMPFILE|TEMP|TEMPORARY|TABLE|[A-Z0-9_."`[\]]+)\b/.test(upper)) {
      category = 'write'
      risk = 'high'
      readOnlySafe = false
      warnings.push('SELECT ... INTO writes to a table or file and is blocked in read-only mode.')
    } else {
      category = 'read'
      risk = 'low'
      readOnlySafe = true
    }
  } else if (DESTRUCTIVE_KEYWORDS.includes(firstToken)) {
    category = 'destructive'
    risk = 'critical'
    readOnlySafe = false
    warnings.push(`Destructive DDL/admin statement (${firstToken}) can permanently alter or destroy data/schema.`)
  } else if (WRITE_KEYWORDS.includes(firstToken)) {
    category = 'write'
    risk = 'medium'
    readOnlySafe = false
  } else {
    category = 'unknown'
    risk = 'high'
    readOnlySafe = false
    warnings.push(`Unrecognized statement prefix "${firstToken}"; blocked in read-only mode by default.`)
  }

  // Additional high-value operational warnings
  if ((firstToken === 'UPDATE' || firstToken === 'DELETE') && !/\bWHERE\b/.test(upper)) {
    risk = 'critical'
    category = 'destructive'
    warnings.push(`${firstToken} statement has NO WHERE clause — it will affect EVERY row in the table!`)
  }

  if (firstToken === 'SELECT' && !/\bLIMIT\b|\bTOP\b|\bFETCH\s+FIRST\b|\bFETCH\s+NEXT\b/.test(upper) && !/\bCOUNT\s*\(/.test(upper)) {
    warnings.push('SELECT has no LIMIT / TOP / FETCH clause; consider adding a row limit on large tables.')
  }

  if (/\bSELECT\s+\*/.test(upper)) {
    warnings.push('Uses SELECT *; specify explicit columns for production queries to reduce payload and schema drift risk.')
  }

  if (firstToken === 'ALTER' && /\bDROP\s+(COLUMN|TABLE|INDEX|CONSTRAINT)\b/.test(upper)) {
    risk = 'critical'
    warnings.push('ALTER ... DROP permanently removes schema objects and/or column data.')
  }

  return {
    statement,
    firstToken,
    category,
    risk,
    readOnlySafe,
    warnings
  }
}

export function auditScript(source, dialect = 'sql') {
  const statements = splitSQL(source, dialect)
  const items = statements.map((stmt, index) => ({
    index: index + 1,
    ...auditStatement(stmt, dialect)
  }))
  const readOnlySafe = items.every((item) => item.readOnlySafe)
  const riskRank = { none: 0, low: 1, medium: 2, high: 3, critical: 4 }
  const maxRisk = items.reduce(
    (highest, item) => (riskRank[item.risk] > riskRank[highest] ? item.risk : highest),
    'none'
  )

  return {
    dialect,
    statementCount: items.length,
    readOnlySafe,
    maxRisk,
    statements: items
  }
}

/**
 * Redis command read-only guardrail.
 */
const REDIS_READONLY_COMMANDS = new Set([
  'PING', 'ECHO', 'INFO', 'DBSIZE', 'TIME', 'CLIENT', 'CONFIG', 'SLOWLOG',
  'SCAN', 'KEYS', 'TYPE', 'TTL', 'PTTL', 'EXPIRETIME', 'PEXPIRETIME', 'EXISTS', 'OBJECT', 'MEMORY',
  'GET', 'MGET', 'STRLEN', 'GETRANGE', 'SUBSTR', 'GETBIT', 'BITCOUNT', 'BITPOS',
  'HGET', 'HMGET', 'HGETALL', 'HKEYS', 'HVALS', 'HLEN', 'HEXISTS', 'HSCAN', 'HSTRLEN',
  'LLEN', 'LRANGE', 'LINDEX', 'LPOS',
  'SMEMBERS', 'SCARD', 'SISMEMBER', 'SMISMEMBER', 'SRANDMEMBER', 'SSCAN', 'SINTER', 'SUNION', 'SDIFF',
  'ZCARD', 'ZCOUNT', 'ZRANGE', 'ZREVRANGE', 'ZRANGEBYSCORE', 'ZREVRANGEBYSCORE', 'ZRANK', 'ZREVRANK', 'ZSCORE', 'ZMSCORE', 'ZSCAN',
  'XLEN', 'XRANGE', 'XREVRANGE', 'XINFO', 'XPENDING',
  'PFCOUNT', 'GEOPOS', 'GEODIST', 'GEOHASH', 'GEOSEARCH',
  'JSON.GET', 'JSON.MGET', 'JSON.TYPE', 'JSON.STRLEN', 'JSON.ARRLEN', 'JSON.OBJKEYS', 'JSON.OBJLEN'
])

export function isRedisReadOnlyCommand(args) {
  if (!args || args.length === 0) return false
  const cmd = String(args[0]).toUpperCase()
  if (cmd === 'CONFIG') {
    return String(args[1] || '').toUpperCase() === 'GET'
  }
  if (cmd === 'CLIENT') {
    return ['LIST', 'INFO', 'ID', 'GETNAME'].includes(String(args[1] || '').toUpperCase())
  }
  if (cmd === 'SLOWLOG') {
    return ['GET', 'LEN'].includes(String(args[1] || '').toUpperCase())
  }
  return REDIS_READONLY_COMMANDS.has(cmd)
}

/**
 * Dialect-safe SQL identifier quoting and literal formatting (ported from NexSQL sqlExport.ts).
 */
export function quoteSQLIdentifier(type, name) {
  if (type === 'mysql') return '`' + String(name).replace(/`/g, '``') + '`'
  if (type === 'mssql') return '[' + String(name).replace(/\]/g, ']]') + ']'
  return '"' + String(name).replace(/"/g, '""') + '"'
}

function formatDateTimeLocal(date) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function exportLiteral(value, type) {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'boolean') {
    return type === 'postgresql' ? String(value).toUpperCase() : value ? '1' : '0'
  }
  if (typeof value === 'bigint') return String(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
      throw new Error('Unsafe integer or non-finite number cannot be reliably exported.')
    }
    return String(value)
  }
  const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    const data = hex(value)
    return type === 'postgresql'
      ? `decode('${data}', 'hex')`
      : type === 'mssql'
        ? `0x${data}`
        : `X'${data}'`
  }
  const text =
    value instanceof Date
      ? formatDateTimeLocal(value)
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value)
  if (type === 'mysql' && /[\\\x00-\x1f]/.test(text)) {
    return `CONVERT(X'${hex(new TextEncoder().encode(text))}' USING utf8mb4)`
  }
  if (text.includes('\0')) {
    throw new Error('Text containing NUL byte cannot be safely exported as SQL literal.')
  }
  const escaped = text.replace(/'/g, "''")
  if (type === 'postgresql') return "E'" + escaped.replace(/\\/g, '\\\\') + "'"
  if (type === 'mssql') return "N'" + escaped + "'"
  return `'${escaped}'`
}

export function buildExportInsert(type, table, columns, row) {
  const cols = columns.map((c) => quoteSQLIdentifier(type, c)).join(', ')
  const vals = columns.map((c) => exportLiteral(row[c], type)).join(', ')
  return `INSERT INTO ${quoteSQLIdentifier(type, table)} (${cols}) VALUES (${vals});`
}
