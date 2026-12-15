/**
 * SSH jump-host local port forwarding for NexSQL Skill.
 * Mirrors NexSQL Desktop's SSHTunnel architecture using ssh2.
 */

import { createServer } from 'node:net'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_PORTS } from './connections.mjs'

function expandHome(filePath) {
  if (!filePath) return filePath
  return filePath.startsWith('~/') ? join(homedir(), filePath.slice(2)) : filePath
}

export async function openSshTunnel(config) {
  if (!config.ssh) {
    return {
      config,
      close: async () => {}
    }
  }
  if (config.type === 'sqlite') {
    throw new Error('SQLite connections do not support SSH tunnels.')
  }

  let ssh2
  try {
    ssh2 = await import('ssh2')
  } catch {
    throw new Error(
      'SSH tunnel requires the "ssh2" package. Install dependencies once inside the skill scripts/ folder: npm install'
    )
  }

  const { Client } = ssh2
  const ssh = config.ssh
  const targetHost = (config.host || '127.0.0.1').trim()
  const targetPort = Number(config.port || DEFAULT_PORTS[config.type])
  if (!ssh.host || !ssh.username) {
    throw new Error('SSH tunnel config requires ssh.host and ssh.username.')
  }

  const authMethod = ssh.authMethod || (ssh.privateKeyPath ? 'privateKey' : 'password')
  const connectOpts = {
    host: ssh.host.trim(),
    port: Number(ssh.port || 22),
    username: ssh.username,
    readyTimeout: 20000,
    keepaliveInterval: 10000
  }

  if (authMethod === 'privateKey') {
    if (!ssh.privateKeyPath) {
      throw new Error('SSH privateKey auth requires ssh.privateKeyPath.')
    }
    connectOpts.privateKey = await readFile(expandHome(ssh.privateKeyPath.trim()))
    if (ssh.passphrase) {
      connectOpts.passphrase = ssh.passphrase
    }
  } else {
    if (!ssh.password) {
      throw new Error('SSH password auth requires ssh.password (use "${SSH_PASSWORD}" env placeholder).')
    }
    connectOpts.password = ssh.password
  }

  return new Promise((resolvePromise, rejectPromise) => {
    const client = new Client()
    const sockets = new Set()
    const channels = new Set()
    let closed = false
    let settled = false

    const server = createServer((socket) => {
      if (closed) {
        socket.destroy()
        return
      }
      sockets.add(socket)
      socket.on('error', () => {})
      socket.once('close', () => sockets.delete(socket))

      client.forwardOut('127.0.0.1', socket.remotePort || 0, targetHost, targetPort, (err, channel) => {
        if (err) {
          socket.destroy()
          return
        }
        if (closed || socket.destroyed) {
          channel.destroy()
          return
        }
        channels.add(channel)
        channel.on('error', () => socket.destroy())
        channel.once('close', () => {
          channels.delete(channel)
          socket.end()
        })
        socket.once('close', () => channel.destroy())
        socket.pipe(channel).pipe(socket)
      })
    })

    const close = async () => {
      if (closed) return
      closed = true
      for (const s of sockets) s.destroy()
      for (const c of channels) c.destroy()
      await new Promise((r) => server.close(() => r()))
      client.end()
      client.destroy()
    }

    const fail = (err) => {
      close().finally(() => {
        if (!settled) {
          settled = true
          rejectPromise(err)
        }
      })
    }

    client.on('error', (err) => fail(new Error(`SSH connection failed: ${err.message}`)))
    server.on('error', (err) => fail(new Error(`SSH local forward failed: ${err.message}`)))

    client.once('ready', () => {
      if (closed) return
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address()
        if (!addr || typeof addr === 'string') {
          fail(new Error('Could not allocate local port for SSH tunnel.'))
          return
        }
        settled = true
        resolvePromise({
          config: {
            ...config,
            host: '127.0.0.1',
            port: addr.port,
            tlsServerName: config.ssl ? targetHost : undefined
          },
          close
        })
      })
    })

    client.connect(connectOpts)
  })
}
