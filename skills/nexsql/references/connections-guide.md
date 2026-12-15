# Connections, SSH Tunnels & Navicat Migration Guide

## 1. Connection Lookup Order

`scripts/nexsql.mjs` resolves connections in this priority order:
1. `--sqlite <filePath>` — direct SQLite file path
2. `--uri "<protocol>://..."` — direct connection URI (`mysql://`, `postgresql://`, `mssql://`, `redis://`, `sqlite://`)
3. `--config <path>` or `NEXSQL_CONFIG` environment variable
4. `.nexsql/connections.json` in the current working directory
5. `connections.json` in the current working directory

## 2. Using `${ENV_VAR}` Placeholders (Recommended)

Never store plaintext production passwords in JSON files committed to Git. Reference environment variables instead:

```json
{
  "connections": [
    {
      "name": "prod-pg-ro",
      "type": "postgresql",
      "host": "10.0.1.24",
      "port": 5432,
      "database": "app_prod",
      "username": "readonly_analyst",
      "password": "${PROD_PG_PASSWORD}",
      "ssl": true,
      "ssh": {
        "host": "bastion.example.com",
        "port": 22,
        "username": "ops",
        "authMethod": "privateKey",
        "privateKeyPath": "~/.ssh/id_ed25519"
      }
    }
  ]
}
```

The CLI automatically loads `.env` from the current working directory (or `--env-file <path>`) without overwriting already-exported shell environment variables.

## 3. SSH Jump-Host Tunnels

Supported for `mysql`, `postgresql`, `mssql`, and `redis`:
- **Private key auth** (recommended): set `authMethod: "privateKey"`, `privateKeyPath: "~/.ssh/id_ed25519"`, and optional `passphrase: "${SSH_PASSPHRASE}"`.
- **Password auth**: set `authMethod: "password"` and `password: "${SSH_PASSWORD}"`.
- When both `ssl: true` and `ssh` are enabled, NexSQL preserves the original database hostname as TLS SNI (`tlsServerName`) while routing traffic through `127.0.0.1:<ephemeral-port>`.

## 4. Importing from NexSQL Desktop or Navicat (`.ncx`)

- **From NexSQL Desktop**: Export connections as JSON inside NexSQL Desktop, then inspect or normalize with:
  ```bash
  node scripts/nexsql.mjs import-connections --file nexsql-export.json --write .nexsql/connections.json
  ```
- **From Navicat `.ncx`**: Preview all connections and generate a clean NexSQL config:
  ```bash
  node scripts/nexsql.mjs import-connections --file navicat-backup.ncx --write .nexsql/connections.json
  ```
  Encrypted Navicat password blobs are intentionally NOT decrypted by the CLI; each entry receives a `${<NAME>_PASSWORD}` placeholder so you can supply credentials safely via `.env` or your shell environment.
