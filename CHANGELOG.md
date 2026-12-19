# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0]

### Added

- `session_exec` model tool: runs a shell command inside an allocated VM
  session through the local `vm-session-exec` SSH wrapper; never executes on
  the host. Returns `{ exit_code, stdout, stderr }` with per-stream output
  capped at 128 KiB.
- `mcp-avs` MCP client row (`vm_session`, streamable HTTP) with a credential
  template `Authorization` header resolved at runtime (stored credential,
  launch environment, project `.env`, then harness-home `.env`).
- Bundled skills `vm-session-coordination` and `session-review`.
- Web settings surface: volatile configuration fields editable from the
  Plugins page plus a dedicated *AVS Toolkit* settings entry with a live,
  allowlisted session-registry readout served through the `avsToolkit` remote
  namespace.
- Legacy-settings import preview for migrating from the older
  `vm-session-toolkit` plugin (reference names only; token literals never
  travel through the import).
- CI workflow running the `node:test` suite and an `npm pack --dry-run`.

[Unreleased]: https://github.com/Lokkie-s-Org/dsh-avs-toolkit/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/Lokkie-s-Org/dsh-avs-toolkit/releases/tag/v0.1.0