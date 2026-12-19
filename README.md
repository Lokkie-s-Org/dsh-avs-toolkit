# AVS Toolkit

A [DeepSeek Harness](https://github.com/deepseek-ai/dsh) (DSH) bundle that
brings VM-session workflows to DSH in one install:

- **`session_exec` model tool** — runs a shell command inside an allocated VM
  session through the local `vm-session-exec` SSH wrapper. Commands never
  execute on the host; results come back as `{ exit_code, stdout, stderr }`.
- **`vm_session` MCP connection** — an `mcp-avs` MCP client row (streamable
  HTTP) that provides the session lifecycle tools (`session_create`,
  `session_status`, `session_mount`, `session_destroy`, and friends).
- **Bundled skills** — `vm-session-coordination` (coordinator workflow for
  allocating, mounting, keeping and retiring VM sessions) and
  `session-review` (independent code review inside a VM session).
- **Settings surface** — a dedicated *AVS Toolkit* entry in the DSH Web
  settings shell: configuration forms plus a live, allowlisted readout of the
  session registry via the `avsToolkit` remote namespace.

## Package identity

| Identifier | Value |
|---|---|
| npm package | `@lokkie-s-org/dsh-avs-toolkit` |
| DSH bundle / host id | `dsh-avs-toolkit` |
| MCP row id | `mcp-avs` |
| Remote namespace | `avsToolkit` |
| Display name | AVS Toolkit |
| Model tool | `session_exec` |
| Skills | `vm-session-coordination`, `session-review` |

## Requirements

- DeepSeek Harness 0.3.0-rc.4 or compatible (peer dependencies:
  `@deepseek-ai/dsh-skill`, `@deepseek-ai/dsh-tools`,
  `@deepseek-ai/dsh-typert-protocol`, `@deepseek-ai/schemastery`).
- A `vm_session` MCP server reachable on loopback (default
  `http://127.0.0.1:8787/mcp`). This release supports the loopback deployment
  only; the `Authorization` header carries a bearer credential, so remote
  endpoints are refused by the settings form.
- The `vm-session-exec` SSH wrapper on the host (resolved from an absolute
  configured path, an environment variable, or the system `PATH`).

## Installation

1. In DSH **Plugins → Add plugin**, install the package directory or published
   package `@lokkie-s-org/dsh-avs-toolkit`. If using the profile package
   manager, install it with:

   ```sh
   npm install @lokkie-s-org/dsh-avs-toolkit
   ```

2. Select/enable the `dsh-avs-toolkit` bundle in the DSH Plugin Manager. Package
   installation alone does not activate a bundle. The bundle then inserts the
   plugin row and `mcp-avs` MCP client row; restart DSH if requested by the
   manager.

3. Open **Settings → AVS Toolkit** (or Plugins → AVS Toolkit) and set:

   | Field | Default | Notes |
   |---|---|---|
   | MCP host | `127.0.0.1` | Loopback only: `127.0.0.1`, `localhost` or `::1`. |
   | MCP port | `8787` | Port of the vm_session MCP server. |
   | Credential reference | empty → `VM_SESSION_MCP_TOKEN` | Environment-variable-shaped name the MCP `Authorization` header resolves. Stored credential wins; launch environment, project `.env` and harness-home `.env` are fallbacks. |
   | Wrapper path | empty | Absolute path to `vm-session-exec`; falls back to `execBinEnv`, then to `PATH`. |
   | Wrapper env variable | empty | Name of the environment variable holding the wrapper path. |

   All fields are volatile and editable from the Web UI without remounting
   the plugin. The token value itself is written to the DSH credentials
   store, never to the settings file.

Migrating from an older `vm-session-toolkit` install? See
[docs/migration-from-vm-session-toolkit.md](docs/migration-from-vm-session-toolkit.md).

## Development

```sh
npm test          # node:test suite (tests/*.test.js) — no VM or network needed
npm run pack:dry  # npm pack --dry-run
```

The test suite uses stub wrapper scripts and mocked host/client objects and
covers the exec tool, MCP row reconciliation, client credential handling, the
settings bridge, the settings-section surface, and legacy-settings import.

More detail in [docs/DETAIL.md](docs/DETAIL.md).

## License

MIT — see [LICENSE](LICENSE).