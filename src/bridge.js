/**
 * AVS Toolkit — settings bridge (host half).
 *
 * Serves the bundle's Web settings UI through the Typert Remote gateway: a
 * `avsToolkit` namespace with four read-only methods (`status`,
 * `sessions`, `capacity`, `profiles`) backed by the vm_session MCP tools.
 * The gateway discovers the service through source-mode claims (a registered
 * `TypertRemoteService` whose prototype carries `Remote` markers), so
 * constructing {@link ToolkitRemoteGateway} inside the plugin is sufficient
 * for host dispatch; the client half mounts its own contribution descriptors
 * through `remote.$mount`.
 *
 * Data reads are capability-gated (the MCP tool must be registered), run
 * through `ctx.tools.execute` with a per-call timeout, and sanitized down to
 * an explicit allowlist before crossing the wire: host ids, VMIDs, guest IPs
 * and any other physical-host fields never leave this module. The session
 * registry is enriched per sid with the passive `session_status` read (only
 * its `mount_path`/`mount_transport` fields survive the allowlist; a failed
 * per-sid read leaves that row's mount fields empty). Results are cached per
 * method with a short TTL; concurrent callers coalesce into one in-flight
 * call, and `forceRefresh` bypasses the cache while still joining an
 * in-flight call instead of overlapping it.
 *
 * @module dsh-avs-toolkit/bridge
 */

import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

/** Wire namespace and Cordis service key of the settings bridge. */
export const BRIDGE_REMOTE_NS = 'avsToolkit'

/** MCP tools the bridge reads; all ship with the vm_session server. */
export const SESSION_LIST_TOOL = 'mcp__vm_session__session_list'
export const SESSION_CAPACITY_TOOL = 'mcp__vm_session__session_capacity'
export const SESSION_PROFILES_TOOL = 'mcp__vm_session__session_profiles'
/** Passive per-session read; supplies the mount point fields session_list lacks. */
export const SESSION_STATUS_TOOL = 'mcp__vm_session__session_status'

/**
 * How many per-sid session_status reads run at once during one enrichment
 * pass. The registry is small, but the bound keeps a burst of stale rows
 * from firing an unbounded batch of MCP calls.
 */
const MOUNT_ENRICHMENT_CONCURRENCY = 4

/**
 * Cache TTL of one sanitized data read. The settings UI re-reads on every
 * section mount; the TTL only collapses bursts (mount + refresh) into one
 * MCP round trip. `status` is deliberately never cached.
 */
export const BRIDGE_CACHE_TTL_MS = 20_000

/**
 * Per-call budget of one MCP-backed read, enforced through the execute
 * signal and a racing guard so a wedged tool can never hold a caller past it.
 */
export const BRIDGE_CALL_TIMEOUT_MS = 12_000

/**
 * Credential reference the status reports when mcpTokenEnv is empty.
 * Keep in sync with index.js and client.js.
 */
const DEFAULT_TOKEN_REF = 'VM_SESSION_MCP_TOKEN'

/** Loopback URL reported when the configured MCP settings cannot be built. */
const FALLBACK_URL = 'http://127.0.0.1:8787/mcp'

/** Remote method names this namespace serves; also the gateway's markers. */
export const BRIDGE_METHODS = Object.freeze(['status', 'sessions', 'capacity', 'profiles'])

/**
 * Read one configuration field, tolerating both the volatile reference form
 * (`.get()`) and a plain snapshot value. Mirrors `readField` in index.js;
 * kept local so this module stays free of circular imports.
 * @param config - the plugin's running configuration object.
 * @param field - the field name.
 * @returns the current plain value.
 */
function readConfigField(config, field) {
  const value = config?.[field]
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') return value.get()
  return value
}

/**
 * Whether one options bag asks for a forced refresh. Anything else (missing,
 * null, non-object, or a non-true flag) reads as a normal cached call.
 * @param options - the wire options bag of a data method.
 * @returns true when the cache must be bypassed.
 */
function wantsForce(options) {
  return options !== null && typeof options === 'object' && !Array.isArray(options) && options.forceRefresh === true
}

/**
 * Run one promise against a timeout: the guard rejects on expiry (and fires
 * `onTimeout`, which aborts the execute signal), while a late settlement of
 * the underlying promise is swallowed — an already-settled outcome changes
 * nothing and its rejection stays handled, so no unhandled rejection escapes.
 * @param promise - the guarded promise.
 * @param timeoutMs - budget in milliseconds.
 * @param onTimeout - expiry hook (abort the in-flight tool call).
 * @param label - method name for the error message.
 * @returns the value or the first error; expiry rejects with a timeout Error.
 */
function withCallTimeout(promise, timeoutMs, onTimeout, label) {
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { onTimeout() } catch { /* the abort is best effort; the rejection below is the contract */ }
      reject(new Error(`dsh-avs-toolkit: ${label} timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

/**
 * Whether a value is a non-array plain object.
 * @param value - any value.
 * @returns true for `{}`-shaped objects.
 */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Pull the JSON payload out of one MCP tool result value. The server wraps
 * dicts as `{content: [...], structuredContent?: {...}}`: prefer the
 * structured content, else parse the first text block that is a JSON object.
 * @param value - the tool execution value.
 * @param label - tool name for the error message.
 * @returns the payload object.
 * @throws when no readable JSON object payload is present.
 */
export function extractToolPayload(value, label) {
  if (isPlainObject(value)) {
    if (isPlainObject(value.structuredContent)) return value.structuredContent
    if (Array.isArray(value.content)) {
      for (const block of value.content) {
        if (!isPlainObject(block) || block.type !== 'text' || typeof block.text !== 'string') continue
        const text = block.text.trim()
        if (!text.startsWith('{')) continue
        try {
          const parsed = JSON.parse(text)
          if (isPlainObject(parsed)) return parsed
        } catch { /* not this block; keep scanning */ }
      }
    }
  }
  throw new Error(`dsh-avs-toolkit: ${label} returned an unreadable payload`)
}

/**
 * One finite number or null, for allowlisted numeric fields.
 * @param value - the raw field.
 * @returns the number, or null.
 */
function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * One finite number or undefined, for quota fields that may be absent.
 * @param value - the raw field.
 * @returns the number, or undefined when not a finite number.
 */
function finiteOrUndefined(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * Sanitize one session row down to the published allowlist:
 * `sid, label, state, mount_state, expires_at, expires_at_utc, profile,
 * resources {vcpus, memory_mb, disk_gb}, mount_path, mount_transport`.
 * Anything else in the row (host id, VMID, addresses, vm_state, ledger
 * details) is dropped. Older servers may omit `profile`, `resources` and the
 * mount fields; those normalize to `''` and `null` so the UI can render an
 * em dash — or hide the optional row entirely — instead of assuming they
 * exist. `mount_path`/`mount_transport` normally arrive through the
 * session_status enrichment in `sessions()`; a row that never received them
 * keeps nulls, which is exactly how the client hides the mount line. A row
 * without a usable sid cannot be presented or correlated and is dropped.
 * @param row - the raw registry row (session_list or session_status shape).
 * @returns the sanitized row, or undefined when the row is unusable.
 */
export function sanitizeSessionRow(row) {
  if (!isPlainObject(row)) return undefined
  const sid = typeof row.sid === 'string' ? row.sid : ''
  if (sid === '') return undefined
  return {
    sid,
    label: typeof row.label === 'string' ? row.label : '',
    state: typeof row.state === 'string' ? row.state : 'unknown',
    mount_state: typeof row.mount_state === 'string' ? row.mount_state : null,
    expires_at: finiteOrNull(row.expires_at),
    expires_at_utc: typeof row.expires_at_utc === 'string' ? row.expires_at_utc : null,
    profile: typeof row.profile === 'string' ? row.profile : '',
    resources: isPlainObject(row.resources)
      ? {
        vcpus: finiteOrNull(row.resources.vcpus),
        memory_mb: finiteOrNull(row.resources.memory_mb),
        disk_gb: finiteOrNull(row.resources.disk_gb),
      }
      : null,
    mount_path: typeof row.mount_path === 'string' ? row.mount_path : null,
    mount_transport: typeof row.mount_transport === 'string' ? row.mount_transport : null,
  }
}

/**
 * Sanitize the session_list envelope to `{sessions: [...]}`.
 * @param payload - the extracted tool payload.
 * @returns the sanitized envelope.
 * @throws when the payload is not an object carrying a sessions array.
 */
export function sanitizeSessionsPayload(payload) {
  if (!isPlainObject(payload) || !Array.isArray(payload.sessions)) {
    throw new Error('dsh-avs-toolkit: session_list returned an unexpected payload')
  }
  return { sessions: payload.sessions.map(sanitizeSessionRow).filter(row => row !== undefined) }
}

/**
 * Sanitize the session_capacity envelope to `{available: {profile: n},
 * complete: bool}`: only finite numeric quotas survive, and a missing or
 * non-boolean `complete` reads as false (the conservative "not everything
 * could be counted").
 * @param payload - the extracted tool payload.
 * @returns the sanitized envelope.
 * @throws when the payload is not an object.
 */
export function sanitizeCapacityPayload(payload) {
  if (!isPlainObject(payload)) {
    throw new Error('dsh-avs-toolkit: session_capacity returned an unexpected payload')
  }
  const available = {}
  if (isPlainObject(payload.available)) {
    for (const [name, count] of Object.entries(payload.available)) {
      if (typeof count === 'number' && Number.isFinite(count)) available[name] = count
    }
  }
  return { available, complete: payload.complete === true }
}

/**
 * Copy one JSON-representable value, dropping anything that cannot cross the
 * wire as data (functions, class instances, undefined slots). Depth is
 * bounded by the input's own shape; profiles come from an operator-managed
 * inventory file and carry resource sizes only.
 * @param value - any value.
 * @param ancestors - object identity chain guarding against cycles.
 * @returns a JSON-safe copy, or undefined when nothing safe remains.
 */
function jsonSafeCopy(value, ancestors) {
  if (value === null) return null
  const kind = typeof value
  if (kind === 'string' || kind === 'boolean') return value
  if (kind === 'number') return Number.isFinite(value) ? value : undefined
  if (kind !== 'object') return undefined
  if (ancestors.has(value)) return undefined
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      const items = []
      for (const item of value) {
        const copy = jsonSafeCopy(item, ancestors)
        if (copy !== undefined) items.push(copy)
      }
      return items
    }
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return undefined
    const out = {}
    for (const [key, entry] of Object.entries(value)) {
      const copy = jsonSafeCopy(entry, ancestors)
      if (copy !== undefined) out[key] = copy
    }
    return out
  } finally {
    ancestors.delete(value)
  }
}

/**
 * Sanitize the session_profiles envelope to `{profiles, max_sessions,
 * max_memory_mb}`: the inventory profile specs are copied as JSON-safe data
 * and the two quotas stay numbers or disappear.
 * @param payload - the extracted tool payload.
 * @returns the sanitized envelope.
 * @throws when the payload is not an object.
 */
export function sanitizeProfilesPayload(payload) {
  if (!isPlainObject(payload)) {
    throw new Error('dsh-avs-toolkit: session_profiles returned an unexpected payload')
  }
  const out = {}
  if (isPlainObject(payload.profiles)) {
    const profiles = {}
    for (const [name, spec] of Object.entries(payload.profiles)) {
      const copy = jsonSafeCopy(spec, new Set())
      if (copy !== undefined) profiles[name] = copy
    }
    out.profiles = profiles
  }
  const maxSessions = finiteOrUndefined(payload.max_sessions)
  if (maxSessions !== undefined) out.max_sessions = maxSessions
  const maxMemory = finiteOrUndefined(payload.max_memory_mb)
  if (maxMemory !== undefined) out.max_memory_mb = maxMemory
  return out
}

/**
 * Build the settings bridge: the four remote method bodies over the MCP tool
 * registry, with capability gating, per-call timeouts, allowlist sanitizing,
 * and a single-flight TTL cache.
 *
 * `status` is the exception to caching: the UI gates its whole info area on
 * `configured`, so a stale answer could hide a freshly configured connection;
 * it always reads the credentials service live (it accepts the same options
 * bag for signature symmetry, and ignores it).
 *
 * @param deps - injected collaborators.
 * @param deps.tools - the host tool registry (`get`/`execute`).
 * @param deps.credentials - the host credentials service (`describe`).
 * @param deps.getConfig - thunk returning the plugin's live configuration.
 * @param deps.getUrl - thunk returning the MCP endpoint URL to report.
 * @param deps.logger - optional host logger for diagnostics.
 * @param deps.now - clock override (tests).
 * @param deps.cacheTtlMs - cache TTL override (tests).
 * @param deps.callTimeoutMs - per-call timeout override (tests).
 * @returns the four remote method bodies: status, sessions, capacity, profiles.
 */
export function createToolkitBridge(deps) {
  const {
    tools,
    credentials,
    getConfig,
    getUrl,
    now = () => Date.now(),
    cacheTtlMs = BRIDGE_CACHE_TTL_MS,
    callTimeoutMs = BRIDGE_CALL_TIMEOUT_MS,
  } = deps
  /** method key -> {value, expiresAt} of the last successful read. */
  const cache = new Map()
  /** method key -> the one in-flight read every caller joins. */
  const flights = new Map()
  let callSequence = 0

  /**
   * One cached, single-flighted data read. A fresh flight wins over the cache
   * only when forced; any in-flight call is joined even by a forced caller,
   * so at most one MCP round trip per method is ever outstanding.
   * @param key - cache/flights key (the method name).
   * @param force - whether to bypass the cached value.
   * @param produce - thunk performing the uncached read.
   * @returns the sanitized payload promise.
   */
  const cachedData = (key, force, produce) => {
    const inFlight = flights.get(key)
    if (inFlight !== undefined) return inFlight
    if (!force) {
      const hit = cache.get(key)
      if (hit !== undefined && hit.expiresAt > now()) return Promise.resolve(hit.value)
    }
    const flight = produce().then((value) => {
      cache.set(key, { value, expiresAt: now() + cacheTtlMs })
      return value
    }).finally(() => {
      if (flights.get(key) === flight) flights.delete(key)
    })
    flights.set(key, flight)
    return flight
  }

  /**
   * Whether the MCP tool is registered right now (global view; the MCP client
   * registers its tools globally). An unregistered capability is a normal
   * state — the server is down or the row is unreconciled — and answers
   * `{available: false}` instead of an error.
   * @param name - the tool name.
   * @returns true when a call could resolve.
   */
  const toolAvailable = (name) => {
    try {
      return tools.get(name) !== undefined
    } catch {
      return false
    }
  }

  /**
   * One MCP tool call: empty or given JSON arguments, the execute signal
   * armed by a timeout guard, and result-envelope validation down to the
   * payload.
   * @param name - the tool name.
   * @param args - optional plain-object arguments (serialized as JSON).
   * @returns the extracted JSON payload object.
   * @throws on a tool error, a missing outcome, or the call timeout.
   */
  const callTool = async (name, args) => {
    const controller = new AbortController()
    callSequence += 1
    const callId = `dsh-avs-toolkit-bridge-${callSequence}`
    const batchPromise = tools.execute({
      calls: [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(args ?? {}) }],
      signal: controller.signal,
    })
    const batch = await withCallTimeout(batchPromise, callTimeoutMs, () => controller.abort(), name)
    const outcome = Array.isArray(batch?.results)
      ? batch.results.find(entry => entry?.callId === callId)?.result
      : undefined
    if (outcome === undefined || outcome === null) {
      throw new Error(`dsh-avs-toolkit: ${name} returned no result`)
    }
    if (outcome.isError === true) {
      const detail = typeof outcome.error?.message === 'string' && outcome.error.message !== ''
        ? outcome.error.message
        : 'the tool call failed'
      throw new Error(`dsh-avs-toolkit: ${name} failed: ${detail}`)
    }
    return extractToolPayload(outcome.value, name)
  }

  /**
   * The connection summary the UI gates and labels its info area with.
   * @param options - ignored; kept for signature symmetry with the data methods.
   * @returns `{configured, tokenSource, url}`; `tokenSource` is 'stored' or
   *   'env' — a stored credential (source layer `file`) wins over every
   *   environment fallback, and while unconfigured the answer previews the
   *   mode the settings point at.
   */
  const status = async (options) => {
    void options
    const envName = String(readConfigField(getConfig(), 'mcpTokenEnv') ?? '').trim()
    const configuredRef = envName || DEFAULT_TOKEN_REF
    let view
    try {
      view = await credentials.describe(configuredRef)
    } catch (error) {
      throw new Error(`dsh-avs-toolkit: credential lookup failed for ${configuredRef}: ${String(error?.message ?? error)}`, { cause: error })
    }
    const configured = view?.configured === true
    // While unconfigured there is no source layer to report; preview the mode
    // the settings point at instead (empty reference name = stored/paste).
    const tokenSource = configured
      ? (view.source === 'file' ? 'stored' : 'env')
      : (envName === '' ? 'stored' : 'env')
    let url
    try {
      url = getUrl()
    } catch {
      url = FALLBACK_URL
    }
    return { configured, tokenSource, url }
  }

  /**
   * Enrich sanitized session rows with the per-session mount point. For each
   * sid, a passive session_status read supplies `mount_path` and
   * `mount_transport`; both go through the row allowlist, so nothing else the
   * status carries (vm_state, ready, …) can leak into the registry. A failed
   * or unusable per-sid read leaves that row's fields at their sanitized
   * nulls — one unreachable session never sinks the whole registry. Reads run
   * through a bounded worker pool inside the caller's single-flight window.
   * @param envelope - `{sessions: [...]}` from the sanitized session_list.
   * @returns the same envelope with mount fields merged into each row.
   */
  const enrichMountPoints = async (envelope) => {
    if (!toolAvailable(SESSION_STATUS_TOOL)) return envelope
    const queue = [...envelope.sessions]
    const worker = async () => {
      while (queue.length > 0) {
        const row = queue.shift()
        try {
          const statusRow = sanitizeSessionRow(await callTool(SESSION_STATUS_TOOL, { sid: row.sid }))
          if (statusRow !== undefined) {
            row.mount_path = statusRow.mount_path
            row.mount_transport = statusRow.mount_transport
          }
        } catch {
          // Graceful: the row keeps nulls and the client hides the line.
        }
      }
    }
    const workers = Array.from({ length: Math.min(MOUNT_ENRICHMENT_CONCURRENCY, queue.length) }, () => worker())
    await Promise.all(workers)
    return envelope
  }

  /**
   * The session registry table, allowlisted and enriched with the mount point
   * (see `enrichMountPoints`).
   * @param options - `{forceRefresh}` bypasses the cache (still single-flight).
   * @returns `{available: false}` while the tool is unregistered, else
   *   `{sessions: [...]}` sorted as the server returned it.
   */
  const sessions = (options) => cachedData('sessions', wantsForce(options), async () => {
    if (!toolAvailable(SESSION_LIST_TOOL)) return { available: false }
    return enrichMountPoints(sanitizeSessionsPayload(await callTool(SESSION_LIST_TOOL)))
  })

  /**
   * Aggregate free capacity per profile.
   * @param options - `{forceRefresh}` bypasses the cache (still single-flight).
   * @returns `{available: false}` while the tool is unregistered, else
   *   `{available: {profile: n}, complete: bool}`.
   */
  const capacity = (options) => cachedData('capacity', wantsForce(options), async () => {
    if (!toolAvailable(SESSION_CAPACITY_TOOL)) return { available: false }
    return sanitizeCapacityPayload(await callTool(SESSION_CAPACITY_TOOL))
  })

  /**
   * The inventory profile specs and quotas.
   * @param options - `{forceRefresh}` bypasses the cache (still single-flight).
   * @returns `{available: false}` while the tool is unregistered, else
   *   `{profiles: {...}, max_sessions?, max_memory_mb?}`.
   */
  const profiles = (options) => cachedData('profiles', wantsForce(options), async () => {
    if (!toolAvailable(SESSION_PROFILES_TOOL)) return { available: false }
    return sanitizeProfilesPayload(await callTool(SESSION_PROFILES_TOOL))
  })

  return { status, sessions, capacity, profiles }
}

/**
 * The gateway service: a `TypertRemoteService` registered under the bridge
 * namespace whose four methods delegate to the bridge. Parameter lists are
 * plain identifiers on purpose — the host gateway derives the wire contract
 * from this source text (SRC mode), and `methodParameterNames` refuses
 * destructuring, defaults or rest parameters.
 */
export class ToolkitRemoteGateway extends TypertRemoteService {
  /**
   * @param ctx - the plugin context; registers this service under the bridge namespace.
   * @param bridge - the bridge object from {@link createToolkitBridge}.
   */
  constructor(ctx, bridge) {
    super(ctx, BRIDGE_REMOTE_NS)
    this.bridge = bridge
  }

  /** Connection summary for the settings UI. @see createToolkitBridge */
  status() {
    return this.bridge.status()
  }

  /** Session registry table. @see createToolkitBridge */
  sessions(options) {
    return this.bridge.sessions(options)
  }

  /** Aggregate capacity per profile. @see createToolkitBridge */
  capacity(options) {
    return this.bridge.capacity(options)
  }

  /** Inventory profiles and quotas. @see createToolkitBridge */
  profiles(options) {
    return this.bridge.profiles(options)
  }
}

/**
 * Apply the standard method decorator to one prototype method without
 * decorator syntax: build the initializer context the protocol expects, run
 * the decorator, then execute the recorded initializers against a bare
 * receiver (marking only needs the prototype identity). Same technique the
 * compiled ego-browser client uses against this protocol version.
 * @param prototype - the gateway class prototype.
 * @param method - the public instance method name (also its endpoint name).
 */
function markRemoteMethod(prototype, method) {
  const initializers = []
  const context = {
    kind: 'method',
    name: method,
    static: false,
    private: false,
    addInitializer(initializer) { initializers.push(initializer) },
    access: {
      has: (target) => method in target,
      get: (target) => target[method],
    },
  }
  Remote(method)(prototype[method], context)
  const receiver = Object.create(prototype)
  for (const initialize of initializers) initialize.call(receiver)
}

for (const method of BRIDGE_METHODS) markRemoteMethod(ToolkitRemoteGateway.prototype, method)

/**
 * Install the gateway service into the plugin context. The host gateway
 * claims the namespace's endpoints from the registered service (source-mode
 * discovery), so no separate wiring is needed.
 * @param ctx - the plugin context (must carry `credentials` and `tools`).
 * @param bridge - the bridge object from {@link createToolkitBridge}.
 * @param logger - optional host logger.
 * @returns true when the service registered. A duplicate registration (a
 *   remount that outran the previous fiber's teardown) is logged and skipped
 *   instead of breaking plugin load; the previous service still answers.
 */
export function installToolkitRemote(ctx, bridge, logger) {
  try {
    new ToolkitRemoteGateway(ctx, bridge)
    return true
  } catch (error) {
    logger?.warn?.(`dsh-avs-toolkit: settings bridge not installed: ${String(error?.message ?? error)}`)
    return false
  }
}