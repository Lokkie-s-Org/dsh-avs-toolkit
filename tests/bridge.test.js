/**
 * Settings bridge tests (host half): the status predicate and URL reporting,
 * capability gating, the allowlist sanitizers, the single-flight TTL cache
 * with forceRefresh semantics, the per-call timeout path (signal abort +
 * late-settlement guard), the Remote marker shape of the gateway, and the
 * install path (registration, duplicate refusal, skip without credentials).
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { apply, inject } from '../src/index.js'
import {
  BRIDGE_CALL_TIMEOUT_MS,
  BRIDGE_REMOTE_NS,
  SESSION_CAPACITY_TOOL,
  SESSION_LIST_TOOL,
  SESSION_PROFILES_TOOL,
  SESSION_STATUS_TOOL,
  ToolkitRemoteGateway,
  createToolkitBridge,
  extractToolPayload,
  installToolkitRemote,
  sanitizeCapacityPayload,
  sanitizeProfilesPayload,
  sanitizeSessionRow,
  sanitizeSessionsPayload,
} from '../src/bridge.js'
import { makeHostCtx, sleep } from './support.mjs'

/** A payload envelope as the MCP server wraps dicts. */
function mcpPayload(structured) {
  return { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured }
}

/**
 * Build a tools-service fake over per-tool payloads.
 * @param payloads - tool name -> payload (an Error to reject with, or a
 *   `function(argsJson)` returning the payload — throwing reads as an error).
 * @param options - behaviour switches.
 * @returns the tools fake plus call records.
 */
function makeTools(payloads, options = {}) {
  const calls = []
  const registered = new Set(options.unregistered ?? [])
  return {
    calls,
    get: (name) => (registered.has(name) ? undefined : { name }),
    execute: async ({ calls: batch, signal }) => {
      const results = []
      for (const call of batch) {
        calls.push({ name: call.name, args: call.arguments, signal })
        let payload = payloads[call.name]
        if (typeof payload === 'function') {
          try {
            payload = payload(call.arguments)
          } catch (error) {
            payload = error
          }
        }
        if (payload instanceof Error) {
          results.push({ callId: call.id, result: { isError: true, error: { message: payload.message } } })
          continue
        }
        results.push({ callId: call.id, result: { isError: false, value: mcpPayload(payload) } })
      }
      return { results }
    },
  }
}

/** Build a credentials fake over configured references. */
function makeCredentialsFake(views) {
  const calls = []
  return {
    calls,
    describe: async (ref) => {
      calls.push(ref)
      const view = views[ref]
      if (view instanceof Error) throw view
      return view ?? { configured: false, writable: true }
    },
  }
}

const BASE_CONFIG = { mcpHost: '127.0.0.1', mcpPort: 8787, mcpTokenEnv: '' }

function makeBridge(overrides = {}) {
  const tools = overrides.tools ?? makeTools({})
  const credentials = overrides.credentials ?? makeCredentialsFake({})
  const config = { ...BASE_CONFIG, ...overrides.config }
  const bridge = createToolkitBridge({
    tools,
    credentials,
    getConfig: () => config,
    getUrl: overrides.getUrl ?? (() => 'http://127.0.0.1:8787/mcp'),
    now: overrides.now,
    cacheTtlMs: overrides.cacheTtlMs,
    callTimeoutMs: overrides.callTimeoutMs,
  })
  return { bridge, tools, credentials, config }
}

// ---------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------

test('status reports a stored token with the configured URL', async () => {
  const { bridge, credentials } = makeBridge({
    credentials: makeCredentialsFake({ AVS_MCP_TOKEN: { configured: true, source: 'file', writable: true } }),
  })
  assert.deepEqual(await bridge.status(), {
    configured: true,
    tokenSource: 'stored',
    url: 'http://127.0.0.1:8787/mcp',
  })
  assert.deepEqual(credentials.calls, ['AVS_MCP_TOKEN'])
})

test('status maps every non-file source layer to env and previews the mode while unconfigured', async () => {
  const stored = makeBridge({ credentials: makeCredentialsFake({ AVS_MCP_TOKEN: { configured: true, source: 'project-env' } }) })
  assert.equal((await stored.bridge.status()).tokenSource, 'env')

  const envRef = makeBridge({ config: { mcpTokenEnv: 'MY_REF' }, credentials: makeCredentialsFake({ MY_REF: { configured: true, source: 'env' } }) })
  assert.deepEqual(await envRef.bridge.status(), { configured: true, tokenSource: 'env', url: 'http://127.0.0.1:8787/mcp' })
  assert.deepEqual(envRef.credentials.calls, ['MY_REF'])

  const unset = makeBridge({ credentials: makeCredentialsFake({}) })
  assert.deepEqual(await unset.bridge.status(), { configured: false, tokenSource: 'stored', url: 'http://127.0.0.1:8787/mcp' })

  const unsetEnv = makeBridge({ config: { mcpTokenEnv: 'MY_REF' }, credentials: makeCredentialsFake({}) })
  assert.equal((await unsetEnv.bridge.status()).tokenSource, 'env')
})

test('status reads the volatile reference form and never caches', async () => {
  const credentials = makeCredentialsFake({})
  const bridge = createToolkitBridge({
    tools: makeTools({}),
    credentials,
    getConfig: () => ({ mcpTokenEnv: { get: () => 'VOLATILE_REF' } }),
    getUrl: () => 'http://localhost:9/mcp',
  })
  await bridge.status()
  await bridge.status()
  assert.deepEqual(credentials.calls, ['VOLATILE_REF', 'VOLATILE_REF'], 'status always reads live')
})

test('status wraps a credential lookup failure and falls back when the URL cannot be built', async () => {
  const failing = makeBridge({ credentials: makeCredentialsFake({ AVS_MCP_TOKEN: new Error('store unreadable') }) })
  await assert.rejects(() => failing.bridge.status(), /credential lookup failed for AVS_MCP_TOKEN: store unreadable/)

  const noUrl = makeBridge({ getUrl: () => { throw new Error('refused') } })
  assert.equal((await noUrl.bridge.status()).url, 'http://127.0.0.1:8787/mcp')
})

// ---------------------------------------------------------------------------
// capability gating
// ---------------------------------------------------------------------------

test('an unregistered MCP tool answers available:false without executing', async () => {
  const tools = makeTools({}, { unregistered: [SESSION_LIST_TOOL, SESSION_CAPACITY_TOOL, SESSION_PROFILES_TOOL] })
  const { bridge } = makeBridge({ tools })
  assert.deepEqual(await bridge.sessions(), { available: false })
  assert.deepEqual(await bridge.capacity(), { available: false })
  assert.deepEqual(await bridge.profiles(), { available: false })
  assert.equal(tools.calls.length, 0)
})

test('the gating answer is cached like data, and a later registration starts flowing', async () => {
  const tools = makeTools({ [SESSION_LIST_TOOL]: { sessions: [] } }, { unregistered: [SESSION_LIST_TOOL] })
  const { bridge } = makeBridge({ tools, cacheTtlMs: 30 })
  assert.deepEqual(await bridge.sessions(), { available: false })
  assert.deepEqual(await bridge.sessions(), { available: false }, 'cached within the TTL')
  assert.equal(tools.calls.length, 0)

  // The MCP row reconnects: the tool appears. Within the TTL the stale gate
  // still answers; after it expires the read goes through.
  tools.get = (name) => (name === SESSION_LIST_TOOL ? { name } : { name })
  assert.deepEqual(await bridge.sessions(), { available: false })
  await sleep(45)
  assert.deepEqual(await bridge.sessions(), { sessions: [] })
})

// ---------------------------------------------------------------------------
// sanitization
// ---------------------------------------------------------------------------

test('session rows are reduced to the published allowlist', () => {
  const row = sanitizeSessionRow({
    sid: 'ab2cd3',
    label: 'worker',
    state: 'ready',
    mount_state: null,
    expires_at: 1765000000,
    expires_at_utc: '2025-12-06 12:26 UTC',
    profile: 's',
    resources: { vcpus: 2, memory_mb: 2048, disk_gb: 22 },
    host_id: 'pve-1',
    vmid: 108,
    guest_ip: '10.11.0.104',
    ledger: { secret: true },
  })
  assert.deepEqual(row, {
    sid: 'ab2cd3',
    label: 'worker',
    state: 'ready',
    mount_state: null,
    expires_at: 1765000000,
    expires_at_utc: '2025-12-06 12:26 UTC',
    profile: 's',
    resources: { vcpus: 2, memory_mb: 2048, disk_gb: 22 },
    mount_path: null,
    mount_transport: null,
  })
})

test('older rows without profile/resources normalize to em-dash inputs', () => {
  const row = sanitizeSessionRow({ sid: 'zz9zz9', label: 'legacy', state: 'running' })
  assert.deepEqual(row, {
    sid: 'zz9zz9',
    label: 'legacy',
    state: 'running',
    mount_state: null,
    expires_at: null,
    expires_at_utc: null,
    profile: '',
    resources: null,
    mount_path: null,
    mount_transport: null,
  })
})

test('the session_status fields pass the allowlist and nothing else does', () => {
  const row = sanitizeSessionRow({
    sid: 'qq3pp4',
    state: 'running',
    vm_state: 'running',
    ready: true,
    mount_state: 'mounted',
    mount_transport: 'nfs',
    mount_path: '/srv/vms/.workspace/sessions/qq3pp4',
    host_id: 'pve-1',
  })
  assert.equal(row.mount_path, '/srv/vms/.workspace/sessions/qq3pp4')
  assert.equal(row.mount_transport, 'nfs')
  assert.deepEqual(Object.keys(row).sort(), [
    'expires_at', 'expires_at_utc', 'label', 'mount_path', 'mount_state',
    'mount_transport', 'profile', 'resources', 'sid', 'state',
  ], 'no vm_state/ready/host fields leak through')
})

test('unusable rows are dropped and non-finite numbers normalize to null', () => {
  assert.equal(sanitizeSessionRow({ label: 'no sid' }), undefined)
  assert.equal(sanitizeSessionRow(null), undefined)
  assert.equal(sanitizeSessionRow([]), undefined)
  const row = sanitizeSessionRow({ sid: 'aa1bb2', expires_at: Number.NaN, resources: { vcpus: '2', memory_mb: 10 } })
  assert.equal(row.expires_at, null)
  assert.deepEqual(row.resources, { vcpus: null, memory_mb: 10, disk_gb: null })
})

test('the sessions envelope must carry a sessions array', () => {
  assert.throws(() => sanitizeSessionsPayload({ nope: true }), /unexpected payload/)
  assert.throws(() => sanitizeSessionsPayload(null), /unexpected payload/)
  assert.deepEqual(sanitizeSessionsPayload({ sessions: [{ sid: 'aa1bb2' }, { label: 'dropped' }] }), {
    sessions: [{
      sid: 'aa1bb2',
      label: '',
      state: 'unknown',
      mount_state: null,
      expires_at: null,
      expires_at_utc: null,
      profile: '',
      resources: null,
      mount_path: null,
      mount_transport: null,
    }],
  })
})

test('capacity keeps finite quotas and a conservative completeness flag', () => {
  assert.deepEqual(sanitizeCapacityPayload({ available: { s: 3, bad: 'x', m: 0 }, complete: true }), {
    available: { s: 3, m: 0 },
    complete: true,
  })
  assert.deepEqual(sanitizeCapacityPayload({ available: null }), { available: {}, complete: false })
  assert.throws(() => sanitizeCapacityPayload('nope'), /unexpected payload/)
})

test('profiles copy JSON-safe inventory data and keep numeric quotas', () => {
  const profiles = sanitizeProfilesPayload({
    profiles: {
      s: { vcpus: 1, memory_mb: 1536, disk_gb: 20 },
      odd: { vcpus: 2, fn() {}, nested: { ok: true, deep: [1, null] } },
    },
    max_sessions: 12,
    max_memory_mb: null,
  })
  assert.deepEqual(profiles.profiles.s, { vcpus: 1, memory_mb: 1536, disk_gb: 20 })
  assert.deepEqual(profiles.profiles.odd, { vcpus: 2, nested: { ok: true, deep: [1, null] } })
  assert.equal(profiles.max_sessions, 12)
  assert.ok(!('max_memory_mb' in profiles), 'a null quota is absent, not zero')
  assert.throws(() => sanitizeProfilesPayload([]), /unexpected payload/)
})

test('extractToolPayload prefers structuredContent and falls back to text blocks', () => {
  const structured = { sessions: [] }
  assert.equal(extractToolPayload(mcpPayload(structured), 't'), structured)
  assert.deepEqual(
    extractToolPayload({ content: [{ type: 'text', text: 'leading noise' }, { type: 'text', text: '{"a":1}' }] }, 't'),
    { a: 1 },
  )
  assert.throws(() => extractToolPayload({ content: [{ type: 'text', text: 'plain words' }] }, 't'), /unreadable payload/)
  assert.throws(() => extractToolPayload('scalar', 't'), /unreadable payload/)
})

// ---------------------------------------------------------------------------
// cache, single-flight, forceRefresh
// ---------------------------------------------------------------------------

test('data reads are cached within the TTL and re-read after it', async () => {
  const tools = makeTools({ [SESSION_LIST_TOOL]: { sessions: [] } })
  const { bridge } = makeBridge({ tools, cacheTtlMs: 30 })
  const first = await bridge.sessions()
  const second = await bridge.sessions()
  assert.equal(tools.calls.length, 1, 'the cached value answers without a tool call')
  assert.equal(first, second, 'the cached object identity is stable')

  await sleep(45)
  await bridge.sessions()
  assert.equal(tools.calls.length, 2, 'the entry expired and was re-read')
})

test('concurrent callers coalesce into one in-flight call', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const tools = makeTools({ [SESSION_LIST_TOOL]: { sessions: [] } })
  const originalExecute = tools.execute
  let inFlight = 0
  tools.execute = async (input) => {
    inFlight += 1
    assert.ok(inFlight <= 1, 'never overlaps')
    const batch = await originalExecute(input)
    await gate
    return batch
  }
  const { bridge } = makeBridge({ tools })
  const pending = [bridge.sessions(), bridge.sessions(), bridge.sessions()]
  release()
  const [a, b, c] = await Promise.all(pending)
  assert.equal(tools.calls.length, 1)
  assert.equal(a, b)
  assert.equal(b, c)
})

test('forceRefresh bypasses the cache but joins an in-flight call', async () => {
  const tools = makeTools({ [SESSION_LIST_TOOL]: { sessions: [{ sid: 'aa1bb2' }] } })
  const { bridge } = makeBridge({ tools })
  // The mount enrichment adds per-sid session_status reads; the cache
  // semantics under test belong to the session_list read alone.
  const listCalls = () => tools.calls.filter((entry) => entry.name === SESSION_LIST_TOOL).length
  await bridge.sessions()
  assert.equal(listCalls(), 1)

  // A forced call with no flight in progress re-reads despite the cache.
  await bridge.sessions({ forceRefresh: true })
  assert.equal(listCalls(), 2)

  // A forced call while a normal one is in flight joins it instead of overlapping.
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const slow = makeTools({ [SESSION_LIST_TOOL]: { sessions: [] } })
  const originalExecute = slow.execute
  slow.execute = async (input) => {
    const batch = await originalExecute(input)
    await gate
    return batch
  }
  const slowBridge = makeBridge({ tools: slow }).bridge
  const normal = slowBridge.sessions()
  const forced = slowBridge.sessions({ forceRefresh: true })
  release()
  await Promise.all([normal, forced])
  assert.equal(slow.calls.length, 1, 'the forced caller joined the in-flight read')
})

test('sessions() merges per-sid mount fields from passive session_status', async () => {
  const statusFor = (sid) => ({
    sid,
    state: 'running',
    vm_state: 'running',
    ready: true,
    mount_state: 'mounted',
    mount_transport: 'nfs',
    mount_path: `/srv/vms/.workspace/sessions/${sid}`,
  })
  const tools = makeTools({
    [SESSION_LIST_TOOL]: { sessions: [{ sid: 'ab2cd3', label: 'worker' }, { sid: 'zz9zz9', label: 'legacy' }] },
    [SESSION_STATUS_TOOL]: (args) => statusFor(JSON.parse(args).sid),
  })
  const { bridge } = makeBridge({ tools })
  const result = await bridge.sessions()
  assert.deepEqual(result.sessions.map((row) => [row.sid, row.mount_path, row.mount_transport]), [
    ['ab2cd3', '/srv/vms/.workspace/sessions/ab2cd3', 'nfs'],
    ['zz9zz9', '/srv/vms/.workspace/sessions/zz9zz9', 'nfs'],
  ])
  assert.equal('vm_state' in result.sessions[0], false, 'status-only fields never reach the row')
  const statusSids = tools.calls
    .filter((entry) => entry.name === SESSION_STATUS_TOOL)
    .map((entry) => JSON.parse(entry.args).sid)
    .sort()
  assert.deepEqual(statusSids, ['ab2cd3', 'zz9zz9'], 'every sid gets exactly one status read')
})

test('a failed per-sid status read leaves that row unmounted without sinking the registry', async () => {
  const tools = makeTools({
    [SESSION_LIST_TOOL]: { sessions: [{ sid: 'ab2cd3' }, { sid: 'zz9zz9' }] },
    [SESSION_STATUS_TOOL]: (args) => {
      if (JSON.parse(args).sid === 'zz9zz9') throw new Error('status unavailable')
      return { sid: 'ab2cd3', mount_transport: 'nfs', mount_path: '/srv/vms/.workspace/sessions/ab2cd3' }
    },
  })
  const { bridge } = makeBridge({ tools })
  const result = await bridge.sessions()
  assert.equal(result.sessions[0].mount_path, '/srv/vms/.workspace/sessions/ab2cd3')
  assert.equal(result.sessions[0].mount_transport, 'nfs')
  assert.equal(result.sessions[1].mount_path, null, 'the failed row keeps empty mount fields')
  assert.equal(result.sessions[1].mount_transport, null)
})

test('an unregistered session_status leaves the registry unmounted', async () => {
  const tools = makeTools(
    { [SESSION_LIST_TOOL]: { sessions: [{ sid: 'ab2cd3' }] } },
    { unregistered: [SESSION_STATUS_TOOL] },
  )
  const { bridge } = makeBridge({ tools })
  const result = await bridge.sessions()
  assert.equal(result.sessions[0].mount_path, null)
  assert.equal(result.sessions[0].mount_transport, null)
  assert.equal(tools.calls.some((entry) => entry.name === SESSION_STATUS_TOOL), false, 'no status calls fire')
})

test('a failed read never pollutes the cache', async () => {
  const failing = new Error('server exploded')
  const tools = makeTools({ [SESSION_LIST_TOOL]: failing })
  const { bridge } = makeBridge({ tools })
  await assert.rejects(() => bridge.sessions(), /session_list failed: server exploded/)

  // Fix the tool: the next call reads again (nothing stale or poisoned cached).
  tools.execute = async ({ calls: batch }) => {
    for (const call of batch) tools.calls.push({ name: call.name, args: call.arguments, signal: undefined })
    return {
      results: batch.map((call) => ({ callId: call.id, result: { isError: false, value: mcpPayload({ sessions: [] }) } })),
    }
  }
  assert.deepEqual(await bridge.sessions(), { sessions: [] })
  assert.equal(tools.calls.length, 2)
})

test('a tool error result surfaces its message and is not cached', async () => {
  const tools = makeTools({ [SESSION_CAPACITY_TOOL]: new Error('capacity probe failed') })
  const { bridge } = makeBridge({ tools })
  await assert.rejects(() => bridge.capacity(), /session_capacity failed: capacity probe failed/)
  tools.execute = async ({ calls: batch }) => ({
    results: batch.map((call) => ({ callId: call.id, result: { isError: false, value: mcpPayload({ available: { s: 1 }, complete: true }) } })),
  })
  assert.deepEqual(await bridge.capacity(), { available: { s: 1 }, complete: true })
})

// ---------------------------------------------------------------------------
// timeout
// ---------------------------------------------------------------------------

test('a wedged tool call rejects on the timeout and aborts the execute signal', async () => {
  const seen = []
  const tools = makeTools({ [SESSION_LIST_TOOL]: { sessions: [] } })
  tools.execute = ({ calls: batch, signal }) => new Promise((resolve, reject) => {
    seen.push(signal)
    // Never settles on its own; a late settlement must not resurrect the call.
    const timer = setTimeout(() => resolve({ results: batch.map((call) => ({ callId: call.id, result: { isError: false, value: mcpPayload({ sessions: [] }) } })) }), 5_000)
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted by bridge')) }, { once: true })
  })
  const { bridge } = makeBridge({ tools, callTimeoutMs: 25 })
  await assert.rejects(() => bridge.sessions(), /session_list timed out after 25ms/)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].aborted, true, 'the timeout aborted the execute signal')

  // The late settlement/rejection stays handled: give it time to land, then
  // prove the bridge is still usable and the timeout did not cache.
  await sleep(20)
  tools.execute = async ({ calls: batch }) => ({
    results: batch.map((call) => ({ callId: call.id, result: { isError: false, value: mcpPayload({ sessions: [] }) } })),
  })
  assert.deepEqual(await bridge.sessions(), { sessions: [] })
})

test('the timeout guard swallows a late rejection without an unhandled failure', async () => {
  const tools = makeTools({ [SESSION_PROFILES_TOOL]: { profiles: {} } })
  tools.execute = () => new Promise((_resolve, reject) => {
    setTimeout(() => reject(new Error('late transport failure')), 60)
  })
  const { bridge } = makeBridge({ tools, callTimeoutMs: 20 })
  await assert.rejects(() => bridge.profiles(), /session_profiles timed out after 20ms/)
  // If the late rejection escaped its handler, node --test would fail the run.
  await sleep(80)
})

test('the default timeout budget is the documented 12 seconds', () => {
  assert.equal(BRIDGE_CALL_TIMEOUT_MS, 12_000)
  assert.equal(BRIDGE_REMOTE_NS, 'avsToolkit')
})

// ---------------------------------------------------------------------------
// gateway shape and installation
// ---------------------------------------------------------------------------

/** A minimal context satisfying the cordis Service constructor's needs. */
function makeFakeServiceCtx() {
  const provided = []
  return {
    provided,
    reflect: {
      provide(name, value) {
        if (provided.some(([existing]) => existing === name)) throw new Error(`service "${name}" has been registered`)
        provided.push([name, value])
      },
    },
  }
}

test('the gateway prototype carries the four direct Remote markers', () => {
  const markers = remoteMethods(Object.create(ToolkitRemoteGateway.prototype))
  assert.deepEqual(markers.map(marker => marker.method), ['status', 'sessions', 'capacity', 'profiles'])
  for (const marker of markers) {
    assert.equal(marker.invocation.kind, 'direct')
    assert.equal(marker.exportName ?? marker.method, marker.method)
  }
})

test('install registers the service under the namespace and delegates to the bridge', async () => {
  const logs = []
  const logger = { warn: (message) => logs.push(message), debug: () => {} }
  const seen = []
  const stubBridge = {
    status: (options) => { seen.push(['status', options]); return Promise.resolve({ configured: false }) },
    sessions: (options) => { seen.push(['sessions', options]); return Promise.resolve({ sessions: [] }) },
    capacity: (options) => { seen.push(['capacity', options]); return Promise.resolve({ available: {} }) },
    profiles: (options) => { seen.push(['profiles', options]); return Promise.resolve({}) },
  }
  const ctx = makeFakeServiceCtx()
  assert.equal(installToolkitRemote(ctx, stubBridge, logger), true)
  assert.deepEqual(ctx.provided.map(([name]) => name), [BRIDGE_REMOTE_NS])

  const gateway = ctx.provided[0][1]
  assert.equal(gateway.typertRemote.namespace, BRIDGE_REMOTE_NS)
  await gateway.status()
  await gateway.sessions({ forceRefresh: true })
  await gateway.capacity(undefined)
  await gateway.profiles({})
  assert.deepEqual(seen, [
    ['status', undefined],
    ['sessions', { forceRefresh: true }],
    ['capacity', undefined],
    ['profiles', {}],
  ])
  assert.equal(logs.length, 0)
})

test('a duplicate registration is logged and skipped without breaking the plugin', () => {
  const logs = []
  const ctx = makeFakeServiceCtx()
  ctx.reflect.provide = () => { throw new Error('service "avsToolkit" has been registered') }
  assert.equal(installToolkitRemote(ctx, {}, { warn: (m) => logs.push(m), debug: () => {} }), false)
  assert.equal(logs.length, 1)
  assert.match(logs[0], /settings bridge not installed/)
})

test('apply skips the bridge when the credentials service is unavailable', async () => {
  const host = makeHostCtx({ entries: [] })
  apply(host.ctx, {})
  await sleep(20)
  assert.equal(
    host.logs.debug.some((message) => message.includes('settings bridge not installed')),
    true,
    'a deployment without credentials keeps the tool and reconciler but skips the bridge',
  )
})

test('the inject contract keeps credentials optional so child compositions still activate the plugin', () => {
  assert.ok(inject.includes('tools'), 'the tool registry is a hard requirement')
  assert.ok(inject.includes('skills'), 'the skill registry is a hard requirement')
  assert.equal(
    inject.includes('credentials'),
    false,
    'credentials must stay optional; apply() degrades gracefully without it, so compositions lacking the service still activate avs_exec',
  )
})

test('apply installs the settings bridge when the credentials service is provided', async () => {
  const host = makeHostCtx({ entries: [], credentials: { describe: async () => ({ source: 'test' }) } })
  apply(host.ctx, {})
  await sleep(20)
  assert.ok(
    host.registrations.some((entry) => entry.name === BRIDGE_REMOTE_NS),
    'the gateway service registers under the avsToolkit namespace',
  )
  assert.equal(
    host.logs.warn.some((message) => message.includes('settings bridge not installed')),
    false,
    'a composition with credentials installs the bridge without warnings',
  )
})

test('apply installs the bridge immediately when credentials is present at apply()', async () => {
  const host = makeHostCtx({ entries: [], credentials: { describe: async () => ({ source: 'test' }) } })
  apply(host.ctx, {})
  await sleep(20)
  assert.equal(
    host.registrations.filter((entry) => entry.name === BRIDGE_REMOTE_NS).length,
    1,
    'the gateway registers exactly once at mount time',
  )
  assert.equal(
    host.listeners.has('internal/service'),
    false,
    'no late-provision subscription is needed when the immediate attempt succeeds',
  )
})

test('apply installs the bridge when credentials is provided after apply()', async () => {
  const host = makeHostCtx({ entries: [] })
  apply(host.ctx, {})
  await sleep(20)
  assert.equal(
    host.registrations.filter((entry) => entry.name === BRIDGE_REMOTE_NS).length,
    0,
    'the bridge is not installed while credentials is absent',
  )
  assert.equal(
    typeof host.listeners.get('internal/service'),
    'function',
    'apply subscribes to internal/service for a late credentials provision',
  )
  // Unrelated service appearances must not install the bridge.
  host.listeners.get('internal/service')('loader', {})
  assert.equal(
    host.registrations.filter((entry) => entry.name === BRIDGE_REMOTE_NS).length,
    0,
    'only a credentials appearance triggers installation',
  )
  host.provideCredentials({ describe: async () => ({ source: 'late' }) })
  await sleep(20)
  assert.equal(
    host.registrations.filter((entry) => entry.name === BRIDGE_REMOTE_NS).length,
    1,
    'the gateway registers once credentials appears after mount',
  )
})

test('apply does not install the bridge (and does not throw) when credentials never appears', async () => {
  const host = makeHostCtx({ entries: [] })
  assert.doesNotThrow(() => apply(host.ctx, {}))
  await sleep(20)
  assert.equal(
    host.registrations.filter((entry) => entry.name === BRIDGE_REMOTE_NS).length,
    0,
    'graceful degradation: no gateway registration without credentials',
  )
  assert.equal(
    host.logs.warn.some((message) => message.includes('settings bridge not installed')),
    false,
    'a never-provided credentials service degrades quietly',
  )
})

test('apply installs the bridge at most once even if credentials is provided repeatedly', async () => {
  const host = makeHostCtx({ entries: [] })
  apply(host.ctx, {})
  await sleep(20)
  host.provideCredentials({ describe: async () => ({ source: 'first' }) })
  host.provideCredentials({ describe: async () => ({ source: 'second' }) })
  host.listeners.get('internal/service')('credentials', { describe: async () => ({ source: 'third' }) })
  await sleep(20)
  assert.equal(
    host.registrations.filter((entry) => entry.name === BRIDGE_REMOTE_NS).length,
    1,
    'repeated internal/service appearances install the bridge at most once per apply()',
  )
})

test('the host ctx mock enforces cordis inject semantics for undeclared services', () => {
  const host = makeHostCtx({ entries: [] })
  assert.throws(
    () => host.ctx.credentials,
    /cannot get property "credentials" without inject/,
    'undeclared service reads throw, mirroring the real context proxy',
  )
  assert.ok(host.ctx.tools, 'declared inject services read fine')
  assert.equal(typeof host.ctx.get, 'function', 'core context API reads fine')
})