# AVS Toolkit

One bundle for working with VM sessions: a model tool that runs shell
commands inside an allocated VM, the MCP connection that manages the session
lifecycle, two workflow skills for coordinating and reviewing work in those
sessions, and a settings surface (plugins page plus a dedicated *AVS* entry
in the settings shell) that carries the configuration form and a live state
readout of the session registry.

## Tools

### session_exec

Runs a command inside an existing VM session through the local
`vm-session-exec` SSH wrapper. The command never executes on the host. It
returns `{ exit_code, stdout, stderr }`.

| Parameter | Required | Notes |
|---|---|---|
| `sid` | yes | Six characters from `[a-z2-9]`, as returned by `session_create`. |
| `command` | yes | Shell command, 1–65536 characters. |
| `cwd` | no | Guest working directory. |
| `timeout_sec` | no | 1–1800 seconds; defaults to 300. |

Guest Git, build, and test commands belong here. File reads and edits on a
mounted guest workspace use the native file tools at the mount path instead.

A non-zero guest exit is a normal result: both output streams come back with
the exit code. The outer execution budget is the guest timeout plus a fixed
lifecycle margin (480s) covering the wrapper's readiness wait, SSH probing,
and heartbeat phases around the guest command; exceeding the budget kills the
wrapper process and rejects the call. Aborting the tool call cancels the
running command the same way.

## MCP connection

The bundle inserts the `vm_session` MCP client (streamable-HTTP), which
provides the session lifecycle tools: `session_create`, `session_status`,
`session_mount`, `session_destroy`, and the rest. The row's `Authorization`
header is a credential template — `Bearer ${credential:<ref>}` — that the MCP
client resolves at runtime (`expandTemplates: true`), so no token literal is
ever written into configuration. The reference defaults to
`VM_SESSION_MCP_TOKEN`; the credentials store lookup order is stored file,
launch environment, project `.env`, harness-home `.env`. The endpoint is
loopback-only (`127.0.0.1`, `localhost`, `::1`): a non-loopback host is
refused and the reconciled row falls back to `127.0.0.1`, so the bearer
credential is never transmitted to a remote host.

## Configuration (Web UI)

The same form appears on two surfaces: **Plugins → AVS Toolkit**, and a
dedicated *AVS* entry in the settings shell. On the settings-shell
surface the form sits inside a collapsible **Settings** disclosure that starts
collapsed when the connection looks configured and expanded otherwise (the
toggle then always wins; the initial state is evaluated once per mount). All
fields are volatile settings: edits commit in place (no plugin remount), and
the bundle reconciles the `mcp-avs` row whenever the MCP fields change —
writing an override into the profile patch through the config editor only when
the effective configuration actually differs, so equal values never restart the
connection. Reconciliation is single-flight: changes arriving during a run
coalesce into one re-run, and disposal cancels pending retries.

The two source-configured settings each present a mode select; only the active
mode's input and describing hint are shown, so the page never exposes
configuration paths that are not in use.

### MCP auth token

| Mode | Input | Effect |
|---|---|---|
| Paste token (stored) | token value (write-only) | Save writes the literal to the credentials store under reference `VM_SESSION_MCP_TOKEN`; the settings document never carries it. **Remove stored token** unsets it, falling back to the launch environment. |
| Environment variable | reference name (`mcpTokenEnv`) | The header resolves that name: stored credential first, then the environment variable of the same name, then project `.env`, then harness-home `.env`. |

Switching to *Paste token* clears the reference name (the header then resolves
the default reference); switching to *Environment variable* seeds the
conventional name, which stays editable.

### Exec wrapper

| Mode | Input | Effect |
|---|---|---|
| Default (from PATH) | none | Resolves `vm-session-exec` from the host's PATH. |
| Custom path | `execBin` | The absolute path, resolved per `session_exec` call. |
| Environment variable | `execBinEnv` | The named variable holds the wrapper path, read at call time. |

Call-time resolution order: `execBin`, then `env[execBinEnv]`, then
`vm-session-exec` from PATH. Switching modes stages the chosen field and
clears the others, so exactly one source is configured at a time. Resolution
is fail-closed: a configured `execBin` or `execBinEnv` must hold an absolute
path — a relative value, or an unset environment variable, fails the call
with a naming error instead of silently falling back to PATH.

### Other settings

| Setting | Field | Default | Notes |
|---|---|---|---|
| MCP host | `mcpHost` | `127.0.0.1` | row URL `http://<host>:<port>/mcp`; loopback only (`127.0.0.1`, `localhost`, `::1`) — remote endpoints are refused |
| MCP port | `mcpPort` | `8787` | as above, 1–65535 |

The wrapper handles VM heartbeat renewal and readiness waiting around each
command.

### Legacy settings import

An explicit **Import legacy settings** action seeds this form from the legacy
`vm-session-toolkit` plugin's committed settings, in three steps:

1. **Preview** — *Import legacy settings* reads the legacy plugin's served
   settings (host, port, credential reference name, wrapper path/env) and
   lists the proposed values next to the current ones. Only non-empty legacy
   fields are proposed, so confirming never blanks a field you already set; a
   profile without the legacy plugin shows an empty review panel instead of
   failing.
2. **Confirm** — *Stage import* writes the proposals into the form as draft
   edits (the wrapper mode select follows them). Nothing is committed until
   you press **Save**; **Discard** still rolls the drafts back.
3. **Cancel** — closes the preview and leaves every committed and staged
   value exactly as it was.

Safety guarantees of the action:

- **No token literal copy.** The import moves configuration text only — the
  credential *reference name* (`mcpTokenEnv`), never a token value. It reads
  nothing from and writes nothing to the credentials domain, so a stored or
  environmental token keeps working through the reference names it already
  answers to.
- **The legacy installation is untouched.** The action never writes to,
  disables, or removes the legacy `vm-session-toolkit` plugin or its
  `mcp-vm-session` MCP row; both keep running beside this bundle until you
  retire them yourself. Only this bundle's own volatile fields (and through
  them its reconciled `mcp-avs` row) change.

## Settings section and live state

The settings-shell entry (slot `settings.section`, id `dsh-avs-toolkit`,
order 50, with a matching `settings.section.icon` registration) renders a live
state info area above the settings form — but only while the MCP token is
configured, per the Host-side status read; otherwise the area is absent
entirely. It shows:

- a source line naming the endpoint URL and whether the bearer credential is
  stored or environmental (never the token itself);
- the **session registry** table (`sid`, label, profile, occupied capacity,
  state, mount state, expiry) — rows older than the current server schema
  render em dashes for fields they do not publish;
- per-profile **free capacity**, with an explicit hint when one or more hosts
  could not be counted;
- the configured **resource profiles** inventory.

### Host bridge (`src/bridge.js`)

The data comes from a host-side Remote service in the `avsToolkit`
namespace, installed by the plugin apply when the credentials service is
available. It executes the `vm_session` MCP tools (`session_list`,
`session_capacity`, `session_profiles`) behind four methods:

| Method | Arguments | Returns |
|---|---|---|
| `status()` | none | `{ configured, tokenSource: 'stored' \| 'env', url }`; never cached — it gates the info area. |
| `sessions(options)` | optional `{ forceRefresh }` | `{ sessions: [...] }` or `{ available: false }` when the MCP tool is not registered. |
| `capacity(options)` | optional `{ forceRefresh }` | `{ available: { <profile>: <free> }, complete }` or `{ available: false }`. |
| `profiles(options)` | optional `{ forceRefresh }` | the profile inventory (`profiles`, `max_sessions?`, `max_memory_mb?`) or `{ available: false }`. |

Each data read is single-flight cached host-side for ~20 s (concurrent
callers coalesce; `forceRefresh` bypasses the cache but joins an in-flight
read) with a ~12 s per-call timeout. Payloads pass a strict allowlist: session
rows keep only `sid`, `label`, `state`, `mount_state`, `expires_at`,
`expires_at_utc`, `profile`, `resources` — host identifiers, VM ids and guest
IPs never leave the host process. A failing read is reported per block (the
Host's error text verbatim) and never poisons the cache; the client shows a
retry control instead of a stale figure.

## Installation and portability

The bundle is self-contained and carries no machine-specific data: copy the
directory (or an `npm pack` tarball of it) onto any machine and install it
through the Plugin Manager, or `plugin_manager install_bundle <path>`.
Requirements on the target DSH instance:

- A DSH runtime matching the manifest's peer ranges (`@deepseek-ai/dsh-tools`,
  `@deepseek-ai/dsh-skill`, `@deepseek-ai/dsh-typert-protocol`,
  `@deepseek-ai/schemastery`; written against the 0.3.0-rc.4 train). Linked
  bundles resolve bare core imports only through a peer declaration that the
  runtime resolution intercepts to the DSH installation's copies; without the
  peer entries the plugin fails to import with `ERR_MODULE_NOT_FOUND`. Keep
  the peer ranges in step with the installed DSH version.
- The `vm-session-exec` wrapper available on the host (PATH, or configured
  explicitly above). The wrapper is part of the VM session infrastructure —
  it imports the host's `vm_session` Python package and reads the VM session
  state and token files from the user's configuration directories — so it is
  deliberately not bundled here and no local path is baked into the plugin.
- A reachable vm_session MCP server (host/port above) and an auth token in the
  credentials store or the environment.

The profile must not also insert an `mcp-avs` row: two entries with the
same id compose into two MCP clients.

The browser half (`src/client.js`) is a plain-JS `window.__ModuleLoader__` module
(no build step): it requires the seeded `react`,
`@deepseek-ai/dsh-client-ui-primitives`, and `@deepseek-ai/dsh-client-store`
modules, which the prebuilt web frontend embeds. `package.json` declares
`dsh.client` (platform `web`, `immediately: true`, inject list of the client
packages it loads after) plus the `./client` export the client-module scanner
requires. The form registers into `plugins.bundle.config` keyed by this
bundle's package name; the config-ledger shows the bundle as configured only
while that registration exists. The settings-section registration adds the
`settings.section`/`settings.section.icon` entries, and the client half
self-mounts the `avsToolkit` remote namespace (descriptors under this
bundle's package name) to reach the host bridge; when the namespace cannot be
mounted, the info area simply stays hidden and the form keeps working.

## Bundled skills

- `vm-session-coordination` — coordinator workflow for allocating, preparing,
  resizing, and retiring VMs and delegating work to subagents.
- `session-review` — independent code review inside a review VM.

These are bundled at rank 600. A same-named skill in `~/.dsh/skills` or a
project directory ranks lower and wins, so the bundled copies act as the
portable baseline.

## Tests

The bundle carries a `node:test` suite under `tests/` (run `node --test
'tests/*.test.js'` from the bundle directory): exec-tool behaviour — both
output streams preserved on non-zero exits, input validation, fail-closed
wrapper resolution, literal argument forwarding, cancellation, and the outer
execution budget — MCP row reconciliation (loopback guard, single-flight,
coalescing, disposal) — client credential handling (write and removal success
and refusal, post-write verification, reference invariance) — the settings
bridge (status derivation, capability gating, payload allowlisting, TTL cache
identity and expiry, concurrency coalescing, forced re-reads, timeouts,
gateway registration) — the settings-section surface (registration shape,
disclosure expand/collapse on both surfaces, info-area visibility rules, load
flows and error surfacing) — and the legacy-settings import (preview
filtering, draft-only confirm, cancel, and the missing-legacy degradation).
Tests use stub wrapper scripts and mocked
host/client objects; no VM or network access is needed.

## Limitations

- Requires the VM session MCP service on the host and the SSH wrapper
  (on PATH or configured); a missing wrapper surfaces as a per-call spawn
  error naming the wrapper and pointing at the plugin settings.
- Command output is capped at 128 KiB (stdout and stderr each).
- Skills reference guest-side conventions (task branches ending in the VM
  SID, GitLab protections) specific to the deployment.