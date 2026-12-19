# Migrating from vm-session-toolkit

AVS Toolkit (`@lokkie-s-org/dsh-avs-toolkit`, DSH bundle id `dsh-avs-toolkit`)
consolidates the older `vm-session-toolkit` plugin and its separate MCP row
into one bundle: the `session_exec` tool, the `vm_session` MCP connection
(`mcp-avs` row), the coordination/review skills, and a dedicated Web settings
entry.

The migration is additive: installing AVS Toolkit does not touch the legacy
plugin or its configuration. You review and stage the imported values before
anything is committed, then retire the legacy install yourself.

## 1. Install and activate the bundle

Install `@lokkie-s-org/dsh-avs-toolkit` from **Plugins → Add plugin** (or with
`npm install` in the profile), then select/enable the `dsh-avs-toolkit` bundle
in the DSH Plugin Manager. Package installation alone does not activate the
bundle. Restart DSH if the manager requests it; activation inserts the
`dsh-avs-toolkit` plugin and the `mcp-avs` MCP row.

## 2. Import legacy settings (optional but recommended)

Open **Settings → AVS Toolkit** and use **Import legacy settings**:

- The preview reads the committed values of the legacy `vm-session-toolkit`
  scope and proposes only the non-empty fields (`mcpHost`, `mcpPort`,
  `mcpTokenEnv`, `execBin`, `execBinEnv`).
- **Only reference names are imported — token literals never travel through
  this action.** If your legacy MCP row carried a literal bearer token, paste
  it into the *Authentication token* field of the AVS form instead; it is
  stored in the DSH credentials store, not in the settings file.
- **Stage import** fills the form drafts for review; **Cancel** leaves the
  committed values untouched. Nothing is written until you save the form.
- The legacy plugin and its MCP row are never disabled, removed or modified
  by the import.

If no legacy settings scope exists, the preview reports that nothing will be
staged — you can simply fill in the form manually.

## 3. Verify the new connection

1. Confirm the *MCP host* is loopback (`127.0.0.1`, `localhost` or `::1`) —
   remote endpoints are refused because the `Authorization` header carries a
   bearer credential.
2. Confirm the *Authentication token* status reads **Set** (stored
   credential) or that the configured credential reference resolves in your
   environment.
3. Save the form, then check the AVS Toolkit settings readout: sessions,
   capacity and profiles should populate from the `vm_session` MCP tools.
4. Run a smoke test with the `session_exec` tool against an allocated
   session (for example `session_exec` with `sid` and `echo ok`).

## 4. Retire the legacy install

Only after the AVS Toolkit settings form is saved and verified:

1. Disable or remove the legacy `vm-session-toolkit` plugin from your DSH
   profile.
2. Remove its MCP row if it was configured separately (AVS Toolkit manages
   its own `mcp-avs` row).
3. Restart DSH.

The legacy plugin's stored configuration is left in place until you remove
it; nothing in AVS Toolkit reads or copies token literals from it after the
import preview step.