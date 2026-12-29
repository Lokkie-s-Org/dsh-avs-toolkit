/**
 * AVS Toolkit.
 *
 * Registers the `avs_exec` model tool, which forwards shell commands into
 * an allocated AVS session through the local `avs-exec` SSH wrapper and
 * never executes them on the host, plus the bundled `avs-coordination`
 * and `session-review` skills.
 *
 * Configuration is Web-UI editable: every field is `.volatile()`, so the
 * Plugins page settings form (client half of this bundle) updates them in
 * place without remounting this plugin. The tool resolves its wrapper binary
 * per call, and the plugin reconciles the `mcp-avs` MCP row whenever
 * the MCP settings change: the row's Authorization header is a credential
 * template (`Bearer ${credential:<ref>}`) that the MCP client resolves at
 * runtime against the credentials store, whose lookup order is stored file,
 * then launch environment, then project `.env`, then harness-home `.env`.
 *
 * The plugin also serves the bundle's dedicated Web settings section through
 * the `avsToolkit` Remote namespace (see ./bridge.js): a connection
 * summary plus allowlisted reads of the avs MCP tools (sessions,
 * capacity, profiles), so operators can watch live session state next to the
 * settings that steer it.
 *
 * @module dsh-avs-toolkit
 */

import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { BUNDLED_SKILL_RANK } from '@deepseek-ai/dsh-skill'
import { createToolkitBridge, installToolkitRemote } from './bridge.js'

/** Plugin identity. */
export const name = 'dsh-avs-toolkit'
/**
 * Services required by this plugin: the tool and skill registries. The
 * credentials service is optional — apply() reads it through ctx.get(),
 * which resolves provided services without an inject declaration, and
 * degrades gracefully when it is absent, so compositions that do not
 * provide it still activate the plugin (and its avs_exec tool) instead of
 * silently staying pending. Note: direct property access (ctx.credentials)
 * would throw under cordis unless the service were declared in inject.
 */
export const inject = ['tools', 'skills']

/**
 * Plugin configuration. All fields are volatile: the settings service exposes
 * them to the Web UI and the loader commits UI edits in place (no remount),
 * notifying this plugin through `loader/volatile-update`.
 */
export const Config = z.object({
  /** Loopback host of the avs MCP server. */
  mcpHost: z.string().default('127.0.0.1').volatile()
    .description('Loopback host of the avs MCP server: 127.0.0.1, localhost or ::1. This release supports the loopback deployment only; a remote endpoint is refused because the Authorization header carries a bearer credential.'),
  /** Port of the avs MCP server. */
  mcpPort: z.number().step(1).min(1).max(65535).default(8787).volatile()
    .description('Port of the avs MCP server.'),
  /** Credential reference (environment-variable-shaped name) the MCP Authorization header reads. */
  mcpTokenEnv: z.string().default('').volatile()
    .description('Credential reference the MCP Authorization header resolves, e.g. AVS_MCP_TOKEN. The stored credential wins; the launch environment, project .env and harness-home .env are fallbacks. Empty means AVS_MCP_TOKEN.'),
  /** Absolute path to the avs-exec wrapper; takes precedence over execBinEnv. */
  execBin: z.string().default('').volatile()
    .description('Absolute path to the avs-exec wrapper; a relative path is refused. Empty falls back to the environment variable named by execBinEnv, then to avs-exec resolved from the system PATH.'),
  /** Environment variable name holding the wrapper path when execBin is empty; empty skips the environment hop. */
  execBinEnv: z.string().default('').volatile()
    .description('Environment variable name whose value must be the absolute path to the avs-exec wrapper, used when execBin is empty. An unset variable or a relative value is refused. Empty skips the environment hop. The conventional name is AVS_EXEC_BIN.'),
})

/** Valid AVS session id shape shared with the avs-exec wrapper. */
const SID = /^[a-z2-9]{6}$/

const MAX_COMMAND_LENGTH = 65536
const MIN_TIMEOUT_SEC = 1
const MAX_TIMEOUT_SEC = 1800
const DEFAULT_TIMEOUT_SEC = 300
/**
 * Outer execution budget added to the guest command timeout. The wrapper runs
 * its own lifecycle around the command: an initial heartbeat (60s per MCP
 * call), VM recovery plus a readiness wait (180s deadline, up to 60s per
 * status call), an SSH readiness probe after a resumed boot (90s deadline,
 * 15s per probe), the command itself, and a final heartbeat (60s). Worst
 * case is roughly timeout + 470s, so this margin covers the full lifecycle
 * and lets the wrapper report its own timeout (exit 124) or readiness errors
 * instead of being killed mid-flight. The guest command timeout semantics
 * are unchanged: the wrapper enforces timeout_sec itself.
 */
const TIMEOUT_MARGIN_SEC = 480
const MAX_BUFFER_BYTES = 128 * 1024

/**
 * Wrapper fallback when neither execBin nor its environment variable
 * resolves: a bare name execFile resolves from the host's PATH. The wrapper
 * ships with the AVS session infrastructure, not with this bundle, so no
 * machine-specific path is baked in here.
 */
const DEFAULT_EXEC_NAME = 'avs-exec'

/** The MCP row this plugin reconciles, by loader entry id. */
const MCP_ENTRY_ID = 'mcp-avs'
/**
 * Hosts the MCP endpoint may use. This release supports the loopback
 * deployment only: the row's Authorization header carries a bearer
 * credential, and it must never be sent to a remote host over plaintext
 * HTTP. A non-loopback configuration is refused instead of written.
 */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])
/** serverName of the reconciled MCP row. */
const MCP_SERVER_NAME = 'avs'
/** Credential reference used when mcpTokenEnv is empty; matches the launch environment variable. */
const DEFAULT_TOKEN_REF = 'AVS_MCP_TOKEN'
/** MCP row tool-call budget, kept identical to the bundled patch config. */
const MCP_TOOL_CALL_TIMEOUT_MS = 900_000
/** Retry budget for config writes rejected while an HMR transaction is open. */
const RECONCILE_RETRY_LIMIT = 20
const RECONCILE_RETRY_DELAY_MS = 250

/**
 * Read one configuration field, tolerating both the volatile reference form
 * (`.get()`) and a plain snapshot value.
 * @param config - the plugin's running configuration object.
 * @param field - the field name.
 * @returns the current plain value.
 */
function readField(config, field) {
  const value = config[field]
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') return value.get()
  return value
}

/**
 * Resolve the wrapper binary for one call, failing closed on a misconfigured
 * explicit source: a configured execBin must be absolute, and a configured
 * execBinEnv must resolve to a non-empty absolute value. Only the fully
 * unconfigured default mode falls back to the bare name (system PATH).
 * @param config - the plugin's running configuration object.
 * @returns the resolved wrapper command: an absolute path, or the bare
 *   PATH name in default mode.
 * @throws when an explicitly configured source is missing or not absolute.
 */
function resolveExecBin(config) {
  const direct = String(readField(config, 'execBin') ?? '').trim()
  if (direct !== '') {
    if (!isAbsolute(direct)) {
      throw new Error(`avs_exec: execBin must be an absolute path, got "${direct}"`)
    }
    return direct
  }
  const envName = String(readField(config, 'execBinEnv') ?? '').trim()
  if (envName !== '') {
    const value = process.env[envName]
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error(`avs_exec: environment variable ${envName} (execBinEnv) is not set; set it to the absolute path of the wrapper or configure execBin instead`)
    }
    const path = value.trim()
    if (!isAbsolute(path)) {
      throw new Error(`avs_exec: environment variable ${envName} must hold an absolute path, got "${path}"`)
    }
    return path
  }
  return DEFAULT_EXEC_NAME
}

/**
 * Build the desired `mcp-avs` row configuration from the current
 * volatile settings. The Authorization header is a credential template the
 * MCP client resolves at runtime; it never carries a literal token.
 *
 * Only the loopback deployment is supported: a non-loopback host is refused,
 * so a bearer credential can never be sent to a remote endpoint over
 * plaintext HTTP and the row cannot silently diverge from the CLI's own
 * loopback endpoint.
 * @param config - the plugin's running configuration object.
 * @param hostOverride - loopback host to use when the configured one is refused.
 * @returns the raw row configuration.
 * @throws when the configured host is not a loopback address.
 */
function mcpDesiredConfig(config, hostOverride) {
  const host = hostOverride ?? (String(readField(config, 'mcpHost') ?? '').trim() || '127.0.0.1')
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`non-loopback MCP host "${host}" is not supported: the Authorization header carries a bearer credential that must never leave this machine over plaintext HTTP; use 127.0.0.1, localhost or ::1`)
  }
  const port = Number(readField(config, 'mcpPort')) || 8787
  const ref = String(readField(config, 'mcpTokenEnv') ?? '').trim() || DEFAULT_TOKEN_REF
  // The credential template is literal configuration text, not a JS
  // substitution: the MCP client resolves it at runtime. IPv6 literals need
  // brackets inside a URL authority.
  const credentialTemplate = '${credential:' + ref + '}'
  const authority = host.includes(':') ? `[${host}]` : host
  return {
    serverName: MCP_SERVER_NAME,
    transport: 'streamable-http',
    url: `http://${authority}:${port}/mcp`,
    headers: { Authorization: `Bearer ${credentialTemplate}` },
    expandTemplates: true,
    toolCallTimeoutMs: MCP_TOOL_CALL_TIMEOUT_MS,
    failOnStartupError: true,
  }
}

/**
 * Whether a `loader/volatile-update` path list touches the MCP settings.
 * Unknown shapes reconcile unconditionally; the equality check makes that a
 * no-op.
 * @param paths - the event's changed-path payload.
 * @returns true when the MCP fields may have changed.
 */
function touchesMcp(paths) {
  if (!Array.isArray(paths)) return true
  return paths.some((path) => {
    const first = Array.isArray(path) ? path[0] : String(path).split('.')[0]
    return first === 'mcpHost' || first === 'mcpPort' || first === 'mcpTokenEnv'
  })
}

/**
 * Serialize a plain value with object keys sorted, so structural comparison
 * does not depend on document key order.
 * @param value - any JSON-representable value.
 * @returns a canonical string form.
 */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
}

/**
 * Compare two plain configuration objects structurally.
 * @param a - first object.
 * @param b - second object.
 * @returns true when both hold the same JSON-representable content.
 */
function sameConfig(a, b) {
  return stableStringify(a) === stableStringify(b)
}

/**
 * Reconcile the `mcp-avs` row with the current volatile settings.
 * Writes through the config editor only when the row's effective configuration
 * differs from the desired one, so a boot whose patch already matches is a
 * no-op and equal re-runs never restart the MCP connection.
 * @param ctx - plugin context.
 * @param config - the plugin's running configuration object.
 */
async function reconcileMcpRow(ctx, config) {
  const editor = ctx.get('configEditor')
  const loader = ctx.get('loader')
  if (editor === undefined || loader === undefined) return
  const matches = [...loader.entries()].filter(entry => (entry.options?.id ?? entry.id) === MCP_ENTRY_ID)
  if (matches.length === 0) {
    ctx.logger?.debug?.(`dsh-avs-toolkit: no "${MCP_ENTRY_ID}" entry to reconcile`)
    return
  }
  if (matches.length > 1) {
    ctx.logger?.warn?.(`dsh-avs-toolkit: ${matches.length} entries named "${MCP_ENTRY_ID}"; skipping reconciliation`)
    return
  }
  const entry = matches[0]
  let desired
  try {
    desired = mcpDesiredConfig(config)
  } catch (error) {
    // Fail closed: an unsupported endpoint never reaches the row. Fall back
    // to the loopback deployment so a stale remote value cannot persist.
    ctx.logger?.error?.(`dsh-avs-toolkit: ${String(error?.message ?? error)}`)
    desired = mcpDesiredConfig(config, '127.0.0.1')
  }
  const current = entry.options?.config ?? {}
  if (sameConfig(current, desired)) return
  await editor.edit(entry, () => desired)
  ctx.logger?.info?.('dsh-avs-toolkit: updated the mcp-avs row from the plugin settings')
}

/**
 * Build the `avs_exec` tool definition reading its wrapper path per call.
 * Exported for the bundle's test suite; the runtime surface is apply/Config.
 * @param config - the plugin's running configuration object.
 * @param marginSec - outer execution budget added to the guest timeout
 *   (defaults to TIMEOUT_MARGIN_SEC; overridable for tests).
 * @returns the registry-ready tool definition.
 */
export function buildExecTool(config, marginSec = TIMEOUT_MARGIN_SEC) {
  return defineTool({
    name: 'avs_exec',
    description:
      'Execute a command inside an allocated AVS session via direct SSH. Never executes the command on the Mac. '
      + 'The session must already exist; allocate, inspect and retire sessions through the avs MCP tools.',
    parameters: {
      sid: {
        type: 'string',
        required: true,
        description: 'AVS session id: exactly six characters from [a-z2-9].',
      },
      command: {
        type: 'string',
        required: true,
        description: `Shell command to run inside the guest. 1-${MAX_COMMAND_LENGTH} characters.`,
      },
      cwd: {
        type: 'string',
        description: 'Working directory inside the guest. Omit to use the session default.',
      },
      timeout_sec: {
        type: 'integer',
        description: `Command timeout in seconds, ${MIN_TIMEOUT_SEC}-${MAX_TIMEOUT_SEC}. Defaults to ${DEFAULT_TIMEOUT_SEC}.`,
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          exit_code: { type: 'integer', required: true },
          stdout: { type: 'string', required: true },
          stderr: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    timeoutMs: (MAX_TIMEOUT_SEC + marginSec) * 1000,
    async execute(args, exec) {
      if (!SID.test(args.sid)) {
        throw new Error('invalid sid: expected exactly six characters from [a-z2-9]')
      }
      if (args.command.length < 1 || args.command.length > MAX_COMMAND_LENGTH) {
        throw new Error(`invalid command length: expected 1-${MAX_COMMAND_LENGTH} characters`)
      }
      const timeoutSec = args.timeout_sec ?? DEFAULT_TIMEOUT_SEC
      if (!Number.isInteger(timeoutSec) || timeoutSec < MIN_TIMEOUT_SEC || timeoutSec > MAX_TIMEOUT_SEC) {
        throw new Error(`invalid timeout_sec: expected an integer in ${MIN_TIMEOUT_SEC}-${MAX_TIMEOUT_SEC}`)
      }
      // resolveExecBin fails closed: an explicitly configured source that is
      // missing or not absolute throws instead of silently falling back.
      const bin = resolveExecBin(config)
      const argv = [args.sid, args.command, '--timeout', String(timeoutSec)]
      if (args.cwd !== undefined) argv.push('--cwd', args.cwd)
      return await new Promise((resolve, reject) => {
        let settled = false
        const child = execFile(bin, argv, {
          shell: false,
          encoding: 'utf8',
          timeout: (timeoutSec + marginSec) * 1000,
          maxBuffer: MAX_BUFFER_BYTES,
        }, (error, stdout, stderr) => {
          settled = true
          exec.signal?.removeEventListener('abort', onAbort)
          if (!error) {
            resolve({ exit_code: 0, stdout: stdout ?? '', stderr: stderr ?? '' })
            return
          }
          if (exec.signal?.aborted) {
            reject(new Error('avs_exec cancelled'))
            return
          }
          if (typeof error.code !== 'number') {
            // Spawn failure, local timeout kill, or buffer overflow: surface as a tool error.
            if (error.code === 'ENOENT') {
              reject(new Error(`avs_exec: wrapper "${bin}" was not found; install avs-exec on the host PATH or configure the wrapper in the dsh-avs-toolkit settings`))
            } else if (error.code === 'EACCES') {
              reject(new Error(`avs_exec: wrapper "${bin}" is not executable; check its file mode or configure the wrapper in the dsh-avs-toolkit settings`))
            } else if (error.killed || error.signal != null) {
              // execFile's own timeout fired: the wrapper outlived the outer
              // budget (guest timeout plus lifecycle margin).
              reject(new Error(`avs_exec: the wrapper exceeded the execution budget (command timeout ${timeoutSec}s + ${marginSec}s lifecycle margin) and was terminated; the guest command timeout is enforced by the wrapper itself`))
            } else {
              reject(error)
            }
            return
          }
          // A non-zero exit still carries the command's output: the callback
          // arguments hold it; the error object does not.
          resolve({ exit_code: error.code, stdout: stdout ?? '', stderr: stderr ?? '' })
        })
        function onAbort() {
          if (!settled) child.kill('SIGTERM')
        }
        if (exec.signal) {
          if (exec.signal.aborted) onAbort()
          else exec.signal.addEventListener('abort', onAbort, { once: true })
        }
      })
    },
  })
}

/** Bundled skill names mapped to their body assets. */
const SKILL_BODIES = {
  'avs-coordination': new URL('./assets/avs-coordination.md', import.meta.url),
  'session-review': new URL('./assets/session-review.md', import.meta.url),
}

/** Bundled skill routing metadata. */
const SKILL_META = {
  'avs-coordination': {
    description:
      'Coordinate AVS session MCP lifecycle, guest Git SSH preparation, resource capacity and allocation, '
      + 'leases and recovery, and delegation of native avs_exec work. Use when allocating, preparing, '
      + 'resizing or retiring an agent VM.',
  },
  'session-review': {
    description:
      "Review code changes or a published branch independently inside a AVS session. Use for peer review, "
      + "coordinator acceptance, regression checking or reviewing another agent's work; available to every role.",
  },
}

const PROVIDER_NAME = 'dsh-avs-toolkit'
const INVOCATION = { modelInvocable: true, userInvocable: true }

/** Skill provider serving the two bundled AVS session workflow skills. */
const skillProvider = {
  name: PROVIDER_NAME,
  list() {
    return Promise.resolve(Object.entries(SKILL_META).map(([skillName, meta]) => ({
      name: skillName,
      description: meta.description,
      invocation: INVOCATION,
      provider: PROVIDER_NAME,
      source: 'bundled',
      rank: BUNDLED_SKILL_RANK,
      locator: SKILL_BODIES[skillName],
    })))
  },
  async get(candidate) {
    const url = SKILL_BODIES[candidate.name]
    const meta = SKILL_META[candidate.name]
    if (!url || !meta) throw new Error(`dsh-avs-toolkit: unknown skill ${candidate.name}`)
    return {
      name: candidate.name,
      description: meta.description,
      invocation: INVOCATION,
      provider: PROVIDER_NAME,
      source: 'bundled',
      content: await readFile(url, 'utf8'),
    }
  },
}

/**
 * Register the avs_exec tool, the bundled skill provider, and the MCP row
 * reconciler that keeps the mcp-avs connection pointed at the configured
 * host, port and credential reference.
 * @param ctx - plugin context carrying the tool and skill registries.
 * @param config - validated plugin configuration; volatile fields are live references.
 */
export function apply(ctx, config) {
  ctx.tools.register(buildExecTool(config))
  ctx.skills.registerProvider(() => skillProvider)

  // Settings bridge: the `avsToolkit` Remote namespace serving the
  // bundle's Web settings section (status/sessions/capacity/profiles over the
  // avs MCP tools). The host gateway claims the namespace from this
  // registered service; the client half mounts its own contribution.
  // credentials is optional and deliberately not declared in inject: read
  // it through ctx.get(), which returns undefined when no composition
  // provides it, instead of a property access cordis would reject. The
  // fiber may mount before the credentials service is provided, so install
  // lazily: attempt immediately, and if it is still absent subscribe (fiber-
  // scoped, so unload disposes it) to internal/service and retry when the
  // 'credentials' service appears. A guard keeps installation at most once
  // per apply() even if the event fires repeatedly.
  let bridgeInstalled = false
  const installBridge = () => {
    if (bridgeInstalled) return
    const credentials = ctx.get('credentials')
    if (credentials === undefined) return
    bridgeInstalled = true
    const bridge = createToolkitBridge({
      tools: ctx.tools,
      credentials,
      getConfig: () => config,
      getUrl: () => {
        // Report the accepted configured loopback endpoint. Invalid values
        // fall back to the same safe endpoint used during reconciliation.
        try {
          return mcpDesiredConfig(config).url
        } catch {
          return mcpDesiredConfig(config, '127.0.0.1').url
        }
      },
      logger: ctx.logger,
    })
    installToolkitRemote(ctx, bridge, ctx.logger)
  }
  installBridge()
  if (!bridgeInstalled) {
    ctx.logger?.debug?.('dsh-avs-toolkit: credentials service unavailable; settings bridge not installed')
    ctx.on('internal/service', (name) => {
      if (name === 'credentials') installBridge()
    })
  }

  // Single-flight reconciliation: a run in flight is never overlapped,
  // updates arriving during it collapse into exactly one coalesced re-run,
  // and disposal cancels pending retries.
  //
  // A volatile commit (and plugin boot) can run inside the HMR recomposition
  // transaction, and config writes reject while such a transaction is open
  // ("HMR transactions cannot be nested"). Timer callbacks inherit the
  // capturing AsyncLocalStorage context, so a retry scheduled from inside the
  // transaction would stay trapped in it forever; schedule through the HMR
  // service's own exit() escape — the same one its config watchers use — so
  // the write is queued behind the open transaction instead. A bounded retry
  // remains as a safety net for other transient rejections.
  const hmr = ctx.get('hmr')
  let disposed = false
  let running = false
  let requested = false
  let retryHandle = null
  let retries = 0

  // Schedule through the HMR exit() escape when one is open, and track the
  // pending timer so disposal can cancel it. The timer callback re-checks
  // `disposed` because disposal can happen between the deferral and the arm.
  const scheduleOutside = (fn, delay) => {
    const arm = () => {
      retryHandle = setTimeout(() => {
        retryHandle = null
        if (!disposed) fn()
      }, delay)
    }
    const storage = hmr?.executing
    if (storage != null && typeof storage.exit === 'function') storage.exit(arm)
    else arm()
  }

  const pump = () => {
    if (disposed || running) return
    running = true
    requested = false
    reconcileMcpRow(ctx, config).then(
      () => {
        retries = 0
        finished()
      },
      (error) => {
        if (disposed) {
          finished()
          return
        }
        const message = String(error?.message ?? error)
        ctx.logger?.warn?.(`dsh-avs-toolkit: MCP row reconciliation failed: ${message}`)
        if (retries < RECONCILE_RETRY_LIMIT) {
          retries += 1
          scheduleOutside(pump, RECONCILE_RETRY_DELAY_MS * retries)
        } else {
          retries = 0
        }
        finished()
      },
    )
  }

  const finished = () => {
    running = false
    // An update that arrived mid-run gets exactly one coalesced re-run.
    if (!disposed && requested) pump()
  }

  const requestReconcile = () => {
    if (disposed) return
    if (running || retryHandle !== null) {
      // A run is in flight or already scheduled; it will pick up the new state.
      requested = true
      return
    }
    scheduleOutside(pump, 0)
  }

  ctx.effect(() => () => {
    disposed = true
    if (retryHandle !== null) {
      clearTimeout(retryHandle)
      retryHandle = null
    }
  }, 'dsh-avs-toolkit: reconcile lifecycle')

  ctx.on('loader/volatile-update', (paths) => {
    if (touchesMcp(paths)) requestReconcile()
  })
  // Best effort at boot: a no-op when the bundled patch already matches the
  // effective settings, which is the normal first-run state.
  requestReconcile()
}