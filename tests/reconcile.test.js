/**
 * MCP row reconciliation tests: the loopback guard (R5) and the
 * single-flight/coalescing/disposal lifecycle (R6).
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply } from '../src/index.js'
import { makeHostCtx, sleep } from './support.mjs'

const DEFAULT_ROW = {
  serverName: 'vm_session',
  transport: 'streamable-http',
  url: 'http://127.0.0.1:8787/mcp',
  headers: { Authorization: 'Bearer ${credential:VM_SESSION_MCP_TOKEN}' },
  expandTemplates: true,
  toolCallTimeoutMs: 900_000,
  failOnStartupError: true,
}

function entryWith(config) {
  return { options: { id: 'mcp-avs', config } }
}

test('boot reconciles a differing row to the default loopback config', async () => {
  const entry = entryWith({ url: 'http://127.0.0.1:9999/mcp' })
  const host = makeHostCtx({ entries: [entry] })
  apply(host.ctx, {})
  await sleep(30)
  assert.equal(host.editCalls.length, 1)
  assert.equal(host.editCalls[0].entry, entry)
  assert.deepEqual(host.editCalls[0].desired, DEFAULT_ROW)
})

test('an already-conforming row is left untouched', async () => {
  const host = makeHostCtx({ entries: [entryWith(structuredClone(DEFAULT_ROW))] })
  apply(host.ctx, {})
  await sleep(30)
  assert.equal(host.editCalls.length, 0)
})

test('a missing row is a logged no-op, not a crash', async () => {
  const host = makeHostCtx({ entries: [] })
  apply(host.ctx, {})
  await sleep(30)
  assert.equal(host.editCalls.length, 0)
  assert.equal(host.logs.debug.some((m) => m.includes('no "mcp-avs" entry')), true)
})

test('duplicate rows skip reconciliation with a warning', async () => {
  const host = makeHostCtx({ entries: [entryWith({}), entryWith({})] })
  apply(host.ctx, {})
  await sleep(30)
  assert.equal(host.editCalls.length, 0)
  assert.equal(host.logs.warn.some((m) => m.includes('skipping reconciliation')), true)
})

test('a non-loopback host is refused and the row falls back to loopback (R5)', async () => {
  const host = makeHostCtx({ entries: [entryWith({ url: 'http://evil.example.com:1/mcp' })] })
  apply(host.ctx, { mcpHost: 'evil.example.com' })
  await sleep(30)
  assert.equal(host.editCalls.length, 1)
  assert.equal(host.editCalls[0].desired.url, 'http://127.0.0.1:8787/mcp')
  assert.equal(host.logs.error.some((m) => m.includes('non-loopback MCP host "evil.example.com"')), true)
})

test('loopback hosts are accepted, IPv6 bracketed in the URL (R5)', async () => {
  const v6 = makeHostCtx({ entries: [entryWith({})] })
  apply(v6.ctx, { mcpHost: '::1', mcpPort: 9000 })
  await sleep(30)
  assert.equal(v6.editCalls[0].desired.url, 'http://[::1]:9000/mcp')

  const local = makeHostCtx({ entries: [entryWith({})] })
  apply(local.ctx, { mcpHost: 'localhost' })
  await sleep(30)
  assert.equal(local.editCalls[0].desired.url, 'http://localhost:8787/mcp')
})

test('volatile MCP updates reconcile; unrelated fields do not (R6)', async () => {
  const host = makeHostCtx({ entries: [entryWith({ url: 'http://127.0.0.1:9999/mcp' })] })
  apply(host.ctx, { mcpPort: 8787 })
  await sleep(30)
  const afterBoot = host.editCalls.length

  host.listeners.get('loader/volatile-update')([['execBin']])
  await sleep(30)
  assert.equal(host.editCalls.length, afterBoot, 'unrelated field must not trigger a write')

  host.listeners.get('loader/volatile-update')([['mcpPort']])
  await sleep(30)
  assert.equal(host.editCalls.length, afterBoot + 1, 'MCP field change reconciles')
})

test('reconciles are single-flight and coalesce into one re-run (R6)', async () => {
  const host = makeHostCtx({ entries: [entryWith({ url: 'http://127.0.0.1:9999/mcp' })] })
  let inFlight = 0
  let maxInFlight = 0
  const pending = []
  host.setEditImpl(() => {
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    return new Promise((resolve) => pending.push(() => { inFlight -= 1; resolve() }))
  })
  const drain = () => { for (const release of pending.splice(0)) release() }

  apply(host.ctx, {})
  await sleep(30)
  assert.equal(host.editCalls.length, 1, 'boot run in flight')

  // Updates during the in-flight run collapse into one coalesced re-run.
  const fire = host.listeners.get('loader/volatile-update')
  fire([['mcpHost']])
  fire([['mcpPort']])
  fire([['mcpTokenEnv']])
  await sleep(30)
  assert.equal(host.editCalls.length, 1, 'no overlap while the run is in flight')

  drain()
  await sleep(30)
  assert.equal(host.editCalls.length, 2, 'exactly one coalesced re-run')
  drain()
  await sleep(30)
  assert.equal(host.editCalls.length, 2, 'no further runs without new requests')
  assert.equal(maxInFlight, 1, 'reconciliations never overlap')
})

test('disposal cancels pending retries and blocks later updates (R6)', async () => {
  const host = makeHostCtx({ entries: [entryWith({ url: 'http://127.0.0.1:9999/mcp' })] })
  host.setEditImpl(async () => { throw new Error('HMR transactions cannot be nested') })
  apply(host.ctx, {})
  await sleep(30)
  assert.equal(host.editCalls.length, 1)
  assert.equal(host.logs.warn.length, 1)

  // Dispose while the first retry (250ms) is pending.
  for (const dispose of host.effectDisposers) dispose?.()
  await sleep(400)
  assert.equal(host.editCalls.length, 1, 'the pending retry was cancelled')
  assert.equal(host.logs.warn.length, 1)

  host.listeners.get('loader/volatile-update')([['mcpHost']])
  await sleep(30)
  assert.equal(host.editCalls.length, 1, 'disposed reconciler ignores updates')
})