# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.5]

### Fixed

- Install the settings bridge lazily when the optional `credentials` service appears. `apply()` previously read `ctx.get('credentials')` once at mount; if the toolkit fiber mounted before the credentials service was provided, the bridge silently never installed for the fiber's lifetime and the Settings UI reported `/api/avsToolkit/status: HTTP 404` until the plugin row was toggled. Installation is now attempted immediately and retried on the fiber-scoped `internal/service` event for `credentials`, guarded to at most once per mount.

## [0.2.4]

### Fixed

- Read the optional `credentials` service through `ctx.get('credentials')` in `apply()` instead of direct property access. Cordis rejects undeclared service reads (`cannot get property "credentials" without inject`), so the 0.2.3 inject simplification broke plugin loading in every composition; the settings bridge now installs when credentials are provided and degrades gracefully when they are not. The test-host context mock enforces the same cordis read contract.

## [0.2.3]

### Fixed

- Make the `credentials` service optional in the plugin inject contract (`['tools', 'skills']`). Compositions that do not provide credentials — such as subagent child realms — now activate the plugin and register `avs_exec` instead of silently staying pending; `apply()` already degraded gracefully without it.

## [0.2.2]

### Fixed

- Pin the published package ID in the client regression test and expose the module descriptor from the shared test loader, keeping DSH Web synchronization coverage explicit.

## [0.2.1]

### Fixed

- Register the Web UI client module under the published package name `@lokkie-s-org/dsh-avs-toolkit`, allowing DSH Web to sync the plugin and render its settings surfaces.

## [0.2.0]

### Changed

- Complete public AVS rename: credential reference `AVS_MCP_TOKEN`, wrapper `avs-exec`, wrapper environment variable `AVS_EXEC_BIN`, and bundled coordination skill `avs-coordination`.
- Removed the former VM Session naming and compatibility aliases from the public package.

## [0.1.1]

### Fixed

- Inject the `credentials` provider into the `mcp-avs` MCP client row so DSH 0.3.0-rc.4 can resolve the `AVS_MCP_TOKEN` credential template during clean startup.

## [0.1.0]

### Added

- `avs_exec` model tool: runs a shell command inside an allocated AVS
  session through the local `avs-exec` SSH wrapper; never executes on
  the host. Returns `{ exit_code, stdout, stderr }` with per-stream output
  capped at 128 KiB.
- `mcp-avs` MCP client row (`avs`, streamable HTTP) with a credential
  template `Authorization` header resolved at runtime (stored credential,
  launch environment, project `.env`, then harness-home `.env`).
- Bundled skills `avs-coordination` and `session-review`.
- Web settings surface: volatile configuration fields editable from the
  Plugins page plus a dedicated *AVS Toolkit* settings entry with a live,
  allowlisted session-registry readout served through the `avsToolkit` remote
  namespace.
- CI workflow running the `node:test` suite and an `npm pack --dry-run`.

[Unreleased]: https://github.com/Lokkie-s-Org/dsh-avs-toolkit/compare/v0.2.3...HEAD
[0.2.3]: https://github.com/Lokkie-s-Org/dsh-avs-toolkit/releases/tag/v0.2.3
[0.2.2]: https://github.com/Lokkie-s-Org/dsh-avs-toolkit/releases/tag/v0.2.2
[0.2.1]: https://github.com/Lokkie-s-Org/dsh-avs-toolkit/releases/tag/v0.2.1
[0.2.0]: https://github.com/Lokkie-s-Org/dsh-avs-toolkit/releases/tag/v0.2.0
[0.1.1]: https://github.com/Lokkie-s-Org/dsh-avs-toolkit/releases/tag/v0.1.1
[0.1.0]: https://github.com/Lokkie-s-Org/dsh-avs-toolkit/releases/tag/v0.1.0