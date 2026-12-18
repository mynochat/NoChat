#!/usr/bin/env node
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import * as lib from './lib.mjs'

const DEFAULT_CONFIG = fileURLToPath(new URL('./config.json', import.meta.url))

function usage() {
  return `NoChat 用户推送节点

用法:
  node index.mjs announce [--config path]
  node index.mjs run      [--config path]
  node index.mjs list     [--config path]
  node index.mjs help

说明:
  announce  发布 PUSH_NODE_ANNOUNCE(1026)，告诉好友本节点可代为提醒
  run       常驻监听 WAKE_GRANT(1037) 与已授权用户的 PUSH_HINT(1004)
  list      查看本机已保存的授权 owner 与过期时间

这是用户/好友自行运行的服务点，不是官方中心。节点只处理提醒元数据，不读消息正文。`
}

function parseArgs(argv) {
  const out = { command: null, config: DEFAULT_CONFIG }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--config' || arg === '-c') {
      out.config = argv[++i]
      if (!out.config) throw new Error('--config requires a path')
    } else if (arg.startsWith('--config=')) {
      out.config = arg.slice('--config='.length)
    } else if (arg === '--help' || arg === '-h') {
      out.command = 'help'
    } else if (arg.startsWith('-')) {
      throw new Error(`unknown option: ${arg}`)
    } else if (!out.command) {
      out.command = arg
    } else {
      throw new Error(`unexpected argument: ${arg}`)
    }
  }
  return out
}

function log(message) {
  console.log(`[${new Date().toISOString()}] ${message}`)
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.command || args.command === 'help') {
    console.log(usage())
    return
  }
  if (!['announce', 'run', 'list'].includes(args.command)) {
    throw new Error(`unknown command: ${args.command}`)
  }

  const configPath = path.resolve(args.config)
  const config = lib.loadConfig(configPath)
  const identity = await lib.deriveIdentity(config.seedHex)

  if (args.command === 'announce') {
    const vapid = lib.ensureVapid(config.dataDir, config.vapidSubject)
    const event = await lib.createAnnounceEvent({ config, identity, vapid })
    log(`nodePub=${identity.edPubHex} xPub=${identity.xPubHex}`)
    log(`vapidPublicKey=${vapid.publicKey}`)
    log(`announce=${event.id}`)
    const results = await lib.publishEvent(config.relays, event, {
      timeoutMs: config.publishTimeoutMs,
      log: message => log(message),
    })
    for (const row of results) log(`${row.ok ? 'published' : 'publish-failed'} ${row.url} ${row.detail || ''}`)
    if (!results.some(r => r.ok)) process.exitCode = 1
    return
  }

  if (args.command === 'run') {
    const vapid = lib.ensureVapid(config.dataDir, config.vapidSubject)
    const grants = lib.loadGrants(config.dataDir)
    const listener = lib.createRelayListener({ config, identity, vapid, grants, log })
    listener.start()
    log(`nodePub=${identity.edPubHex} xPub=${identity.xPubHex}`)
    log(`vapidPublicKey=${vapid.publicKey}`)
    log(`authorizedOwners=${lib.authorizedOwners(grants).length} relays=${config.relays.length}`)
    const shutdown = () => {
      log('stopping')
      listener.stop()
      process.exit(0)
    }
    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
    return
  }

  const store = lib.loadGrants(config.dataDir)
  const now = Date.now()
  const rows = Object.values(store.grants)
  if (!rows.length) {
    console.log('no grants')
    return
  }
  for (const grant of rows) {
    const state = grant.expiresAt > now ? 'active' : 'expired'
    const expires = new Date(grant.expiresAt).toISOString()
    console.log(`${state}\t${grant.ownerPub}\t${grant.deviceId}\t${new URL(grant.endpoint).host}\t${expires}`)
  }
}

main().catch(err => {
  console.error(`[push-node] ${err?.message || err}`)
  process.exitCode = 1
})