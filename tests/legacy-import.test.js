/**
 * Legacy-settings import tests: the preview proposes only non-empty legacy
 * fields, confirm stages draft edits without committing or touching the
 * credentials domain, cancel changes nothing, and a missing legacy scope
 * degrades to an empty review panel instead of failing.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadClientModule, makeCredentials, makeScope } from './support.mjs'

test('preview opens and proposes only non-empty legacy fields', async () => {
  const scope = makeScope({})
  const credentials = makeCredentials()
  const legacyScope = makeScope({
    mcpHost: 'localhost',
    mcpPort: 9000,
    mcpTokenEnv: '',
    execBin: '/opt/bin/vm-session-exec',
    execBinEnv: '',
  })
  const { face, store } = await loadClientModule(scope, credentials, { legacyScope })
  face.beginLegacyImport()
  const snapshot = store.get()
  assert.equal(snapshot.legacyImport.open, true)
  assert.equal(snapshot.legacyImport.found, true)
  assert.deepEqual(
    snapshot.legacyImport.entries.map((entry) => entry.field),
    ['mcpHost', 'mcpPort', 'execBin'],
    'empty legacy fields are not proposed',
  )
  assert.deepEqual(
    snapshot.legacyImport.entries.map((entry) => entry.proposed),
    ['localhost', '9000', '/opt/bin/vm-session-exec'],
    'numeric values are stringified for the form draft',
  )
  // Nothing is committed or written while the preview is open.
  assert.deepEqual(scope._value(), {}, 'the preview stages nothing on its own')
  assert.deepEqual(credentials.calls.set, [], 'no credential literal is written by the preview')
})

test('confirm stages draft edits without committing or writing credentials', async () => {
  const scope = makeScope({ mcpHost: '127.0.0.1' })
  const credentials = makeCredentials()
  const legacyScope = makeScope({
    mcpHost: 'localhost',
    mcpPort: 8888,
    mcpTokenEnv: 'AVS_MCP_TOKEN',
    execBin: '',
    execBinEnv: 'AVS_EXEC_BIN',
  })
  const { face, store } = await loadClientModule(scope, credentials, { legacyScope })
  face.beginLegacyImport()
  face.confirmLegacyImport()
  const snapshot = store.get()
  // Draft edits are staged in the form projection ...
  assert.equal(snapshot.mcpHost.text, 'localhost')
  assert.equal(snapshot.mcpPort.text, '8888')
  assert.equal(snapshot.mcpTokenEnv.text, 'AVS_MCP_TOKEN')
  assert.equal(snapshot.execBinEnv.text, 'AVS_EXEC_BIN')
  // ... the wrapper mode follows the staged exec fields ...
  assert.equal(snapshot.execMode, 'env')
  // ... the preview closes ...
  assert.equal(snapshot.legacyImport.open, false)
  // ... and nothing is committed or credential-written until Save runs.
  assert.deepEqual(scope._value(), { mcpHost: '127.0.0.1' }, 'confirm stages drafts only')
  assert.deepEqual(credentials.calls.set, [], 'the import never writes a token literal')
  assert.deepEqual(credentials.calls.unset, [], 'the import never removes a stored credential')
})

test('confirm derives the path wrapper mode from an explicit legacy execBin', async () => {
  const scope = makeScope({})
  const credentials = makeCredentials()
  const legacyScope = makeScope({ execBin: '/usr/local/bin/vm-session-exec' })
  const { face, store } = await loadClientModule(scope, credentials, { legacyScope })
  face.beginLegacyImport()
  face.confirmLegacyImport()
  const snapshot = store.get()
  assert.equal(snapshot.execBin.text, '/usr/local/bin/vm-session-exec')
  assert.equal(snapshot.execMode, 'path')
})

test('cancel closes the preview and changes nothing', async () => {
  const scope = makeScope({ mcpHost: '127.0.0.1' })
  const credentials = makeCredentials()
  const legacyScope = makeScope({ mcpHost: 'localhost', mcpPort: 9000 })
  const { face, store } = await loadClientModule(scope, credentials, { legacyScope })
  face.beginLegacyImport()
  assert.equal(store.get().legacyImport.open, true)
  face.cancelLegacyImport()
  const snapshot = store.get()
  assert.equal(snapshot.legacyImport.open, false)
  assert.equal(snapshot.mcpHost.text, '127.0.0.1', 'cancel leaves the committed value in place')
  assert.deepEqual(scope._value(), { mcpHost: '127.0.0.1' })
  assert.deepEqual(credentials.calls.set, [])
})

test('a missing legacy scope degrades to an empty review panel', async () => {
  const scope = makeScope({})
  const credentials = makeCredentials()
  const { face, store } = await loadClientModule(scope, credentials)
  face.beginLegacyImport()
  const snapshot = store.get()
  assert.equal(snapshot.legacyImport.open, true)
  assert.equal(snapshot.legacyImport.found, false)
  assert.deepEqual(snapshot.legacyImport.entries, [])
  // Confirming an empty preview commits nothing and touches no credential.
  face.confirmLegacyImport()
  assert.equal(store.get().legacyImport.open, false)
  assert.deepEqual(scope._value(), {})
  assert.deepEqual(credentials.calls.set, [])
})