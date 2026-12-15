/**
 * Zero-dependency connection profile loader & importer for NexSQL Skill.
 * Supports:
 * - NexSQL JSON connection files (.nexsql/connections.json or --config)
 * - Connection URIs (mysql://, postgresql://, mssql://, redis://, sqlite://)
 * - ${ENV_VAR} placeholder interpolation with optional .env file loading
 * - Navicat .ncx XML preview/import (metadata & structure; credentials entered via env vars)
 */

import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve, isAbsolute } from 'node:path'

export const DEFAULT_PORTS = {
  mysql: 3306,
  postgresql: 5432,
  mssql: 1433,
  sqlite: 0,
  redis: 6379
}

const TYPE_ALIASES = {
  mysql: 'mysql',
  mariadb: 'mysql',
  pg: 'postgresql',
  pgsql: 'postgresql',
  postgres: 'postgresql',
  postgresql: 'postgresql',
  mssql: 'mssql',
  sqlserver: 'mssql',
  sqlite: 'sqlite',
  sqlite3: 'sqlite',
  redis: 'redis',
  rediss: 'redis'
}

export function normalizeDbType(raw) {
  if (!raw) return null
  const key = String(raw).trim().toLowerCase().replace(/[\s_-]/g, '')
  return TYPE_ALIASES[key] || null
}

/**
 * Lightweight .env loader (does not overwrite existing process.env values).
 */
export function loadDotEnv(filePath) {
  const candidates = filePath ? [filePath] : [resolve(process.cwd(), '.env')]
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    const content = readFileSync(candidate, 'utf8')
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#')) continue
      const eq = line.indexOf('=')
      if (eq <= 0) continue
      const key = line.slice(0, eq).trim().replace(/^export\s+/, '')
      let val = line.slice(eq + 1).trim()
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1)
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = val
      }
    }
  }
}

/**
 * Resolve ${ENV_VAR} placeholders inside string fields.
 */
export function resolveEnvPlaceholders(value) {
  if (typeof value !== 'string') return value
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => {
    const envVal = process.env[name]
    if (envVal === undefined) {
      throw new Error(`Environment variable "${name}" is referenced in connection config but is not set.`)
    }
    return envVal
  })
}

function interpolateConnection(conn) {
  const out = { ...conn }
  for (const field of ['host', 'database', 'username', 'password', 'filePath']) {
    if (typeof out[field] === 'string') {
      out[field] = resolveEnvPlaceholders(out[field])
    }
  }
  if (out.ssh && typeof out.ssh === 'object') {
    out.ssh = { ...out.ssh }
    for (const field of ['host', 'username', 'password', 'privateKeyPath', 'passphrase']) {
      if (typeof out.ssh[field] === 'string') {
        out.ssh[field] = resolveEnvPlaceholders(out.ssh[field])
      }
    }
  }
  return out
}

/**
 * Parse a standard database URI into a NexSQL connection object.
 */
export function parseConnectionUri(uri, name = 'uri-connection') {
  const trimmed = String(uri).trim()
  if (trimmed.startsWith('sqlite://') || trimmed.startsWith('sqlite:')) {
    const filePath = trimmed.replace(/^sqlite:(\/\/)?/, '')
    return {
      name,
      type: 'sqlite',
      filePath
    }
  }

  const parsed = new URL(trimmed)
  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase()
  const type = normalizeDbType(scheme)
  if (!type) {
    throw new Error(`Unsupported URI scheme "${scheme}". Supported: mysql, postgresql, mssql, sqlite, redis.`)
  }

  const sslParam = parsed.searchParams.get('ssl') || parsed.searchParams.get('sslmode') || parsed.searchParams.get('encrypt')
  const ssl =
    scheme === 'rediss' ||
    (sslParam != null && !/^(false|0|disable|no)$/i.test(sslParam))

  const database = parsed.pathname.replace(/^\//, '')

  return {
    name,
    type,
    host: parsed.hostname || '127.0.0.1',
    port: parsed.port ? Number(parsed.port) : DEFAULT_PORTS[type],
    database: database || undefined,
    username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
    ssl
  }
}

export function findConfigPath(explicitPath) {
  if (explicitPath) return resolve(explicitPath)
  if (process.env.NEXSQL_CONFIG) return resolve(process.env.NEXSQL_CONFIG)
  const local = resolve(process.cwd(), '.nexsql', 'connections.json')
  if (existsSync(local)) return local
  const root = resolve(process.cwd(), 'connections.json')
  if (existsSync(root)) return root
  return local
}

export function loadConnectionsFile(configPath) {
  if (!existsSync(configPath)) {
    return []
  }
  const raw = JSON.parse(readFileSync(configPath, 'utf8'))
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.connections) ? raw.connections : null
  if (!list) {
    throw new Error(`Invalid NexSQL connections file at ${configPath}: expected a JSON array or { "connections": [...] }.`)
  }
  return list.map((item) => ({
    ...item,
    type: normalizeDbType(item.type) || item.type
  }))
}

export function resolveConnection({ connectionName, uri, sqlitePath, configPath, databaseOverride, envFile }) {
  loadDotEnv(envFile)

  if (sqlitePath) {
    return {
      name: connectionName || sqlitePath,
      type: 'sqlite',
      filePath: isAbsolute(sqlitePath) ? sqlitePath : resolve(process.cwd(), sqlitePath)
    }
  }

  if (uri) {
    const conn = parseConnectionUri(resolveEnvPlaceholders(uri), connectionName || 'cli-uri')
    if (databaseOverride) conn.database = databaseOverride
    return conn
  }

  const resolvedPath = findConfigPath(configPath)
  const list = loadConnectionsFile(resolvedPath)
  if (list.length === 0) {
    throw new Error(
      `No connections found. Provide --uri, --sqlite <path>, or create ${resolvedPath} (see templates/connections.example.json).`
    )
  }

  let match
  if (connectionName) {
    match =
      list.find((c) => c.name === connectionName || c.id === connectionName) ||
      list.find((c) => String(c.name || '').toLowerCase() === connectionName.toLowerCase())
    if (!match) {
      const available = list.map((c) => c.name).join(', ')
      throw new Error(`Connection "${connectionName}" not found in ${resolvedPath}. Available: ${available}`)
    }
  } else if (list.length === 1) {
    match = list[0]
  } else {
    const available = list.map((c) => c.name).join(', ')
    throw new Error(`Multiple connections exist (${available}). Specify one with --conn <name>.`)
  }

  const resolved = interpolateConnection(match)
  if (!normalizeDbType(resolved.type)) {
    throw new Error(`Unsupported database type "${resolved.type}" in connection "${resolved.name}".`)
  }
  resolved.type = normalizeDbType(resolved.type)
  if (resolved.type !== 'sqlite' && !resolved.port) {
    resolved.port = DEFAULT_PORTS[resolved.type]
  }
  if (databaseOverride) {
    resolved.database = databaseOverride
  }
  return resolved
}

export function redactConnection(conn) {
  if (!conn) return conn
  const copy = { ...conn }
  if ('password' in copy) {
    copy.password = copy.password ? '***REDACTED***' : ''
  }
  if (copy.ssh && typeof copy.ssh === 'object') {
    copy.ssh = {
      ...copy.ssh,
      ...(copy.ssh.password ? { password: '***REDACTED***' } : {}),
      ...(copy.ssh.passphrase ? { passphrase: '***REDACTED***' } : {})
    }
  }
  return copy
}

/**
 * Decode basic XML entities in attribute values.
 */
function decodeXmlEntities(str) {
  return String(str)
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

/**
 * Parse Navicat .ncx XML or NexSQL JSON into normalized NexSQL connection configs.
 * Security-first: never decrypts third-party binary/encrypted password blobs; marks them
 * as requiring environment variable placeholders so no secrets are exposed in plaintext.
 */
export function parseImportFile(filePath) {
  const resolved = resolve(filePath)
  const content = readFileSync(resolved, 'utf8')
  const trimmed = content.trim()

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const raw = JSON.parse(trimmed)
    const rows = Array.isArray(raw) ? raw : Array.isArray(raw.connections) ? raw.connections : []
    const entries = rows.map((row) => {
      const type = normalizeDbType(row.type)
      const warnings = []
      if (!type) warnings.push(`Unsupported database type: ${row.type}`)
      if (!row.password && type !== 'sqlite') {
        warnings.push('No password included; set password to "${YOUR_DB_PASSWORD}" before connecting.')
      }
      return {
        status: type ? 'ready' : 'unsupported',
        warnings,
        connection: {
          name: row.name || 'Unnamed Connection',
          type: type || row.type,
          host: row.host,
          port: row.port || (type ? DEFAULT_PORTS[type] : undefined),
          database: row.database,
          username: row.username,
          password: row.password ? '${REPLACE_WITH_ENV_VAR}' : undefined,
          ssl: Boolean(row.ssl),
          filePath: row.filePath,
          group: row.group,
          tags: Array.isArray(row.tags) ? row.tags : undefined,
          ssh: row.ssh
            ? {
                host: row.ssh.host,
                port: Number(row.ssh.port || 22),
                username: row.ssh.username,
                authMethod: row.ssh.authMethod || (row.ssh.privateKeyPath ? 'privateKey' : 'password'),
                privateKeyPath: row.ssh.privateKeyPath
              }
            : undefined
        }
      }
    })
    return { format: 'nexsql-json', count: entries.length, entries }
  }

  // Navicat .ncx XML parser (zero external dependencies)
  const connTagRegex = /<Connection\b([^>]*)(?:\/>|>([\s\S]*?)<\/Connection>)/gi
  const attrRegex = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g
  const entries = []
  let match

  while ((match = connTagRegex.exec(content)) !== null) {
    const attrs = {}
    let attrMatch
    while ((attrMatch = attrRegex.exec(match[1])) !== null) {
      attrs[attrMatch[1]] = decodeXmlEntities(attrMatch[2])
    }

    const rawType = attrs.ConnType || attrs.Type || ''
    const type = normalizeDbType(rawType)
    const warnings = []
    if (!type) {
      warnings.push(`Unsupported Navicat ConnType "${rawType}".`)
    }

    const enabled = (v) => /^(true|1|yes)$/i.test(String(v || ''))
    const name = attrs.ConnectionName || attrs.Host || 'Navicat Connection'
    const envPrefix = name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '') || 'DB'

    const conn = {
      name,
      type: type || rawType,
      ...(type === 'sqlite'
        ? { filePath: attrs.DatabaseFileName || '' }
        : {
            host: attrs.Host || '127.0.0.1',
            port: attrs.Port ? Number(attrs.Port) : type ? DEFAULT_PORTS[type] : undefined,
            database: attrs.Database || undefined,
            username: attrs.UserName || undefined,
            password: attrs.Password ? `\${${envPrefix}_PASSWORD}` : undefined,
            ssl: enabled(attrs.SSL)
          }),
      ...(attrs.GroupName || attrs.Group ? { group: attrs.GroupName || attrs.Group } : {})
    }

    if (attrs.Password) {
      warnings.push(
        `Encrypted Navicat password omitted for safety; set env var ${envPrefix}_PASSWORD (or import via NexSQL Desktop).`
      )
    }

    if (enabled(attrs.SSH)) {
      const authMethod = /KEY/i.test(attrs.SSH_AuthenMethod || '') || attrs.SSH_PrivateKey
        ? 'privateKey'
        : 'password'
      conn.ssh = {
        host: attrs.SSH_Host || '',
        port: attrs.SSH_Port ? Number(attrs.SSH_Port) : 22,
        username: attrs.SSH_UserName || '',
        authMethod,
        ...(authMethod === 'privateKey'
          ? { privateKeyPath: attrs.SSH_PrivateKey || '~/.ssh/id_ed25519' }
          : { password: `\${${envPrefix}_SSH_PASSWORD}` })
      }
      if (authMethod === 'password') {
        warnings.push(`SSH tunnel password omitted; set env var ${envPrefix}_SSH_PASSWORD.`)
      } else {
        warnings.push('Verify SSH privateKeyPath exists on this machine.')
      }
    }

    if (enabled(attrs.HTTP)) warnings.push('HTTP tunnel is not supported.')
    if (enabled(attrs.SQLiteEncrypt)) warnings.push('Encrypted SQLite databases are not supported.')

    entries.push({
      status: type && !enabled(attrs.HTTP) && !enabled(attrs.SQLiteEncrypt) ? 'ready' : 'unsupported',
      warnings,
      connection: conn
    })
  }

  if (entries.length === 0) {
    throw new Error(`No <Connection> entries found in ${resolved}. Ensure it is a valid NexSQL JSON or Navicat .ncx file.`)
  }

  return { format: 'navicat-ncx', count: entries.length, entries }
}

export function writeConnectionsFile(targetPath, connections) {
  const resolved = resolve(targetPath)
  mkdirSync(dirname(resolved), { recursive: true })
  writeFileSync(resolved, JSON.stringify({ connections }, null, 2) + '\n', { mode: 0o600 })
  return resolved
}
