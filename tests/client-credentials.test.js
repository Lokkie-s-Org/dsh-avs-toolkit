/**
 * Client-side tests: credential write/delete handling (R3) — refusals must
 * fail the save instead of reading as success, end states must be verified,
 * the reference must stay invariant — and the loopback host validation (R5)
 * in the page's field parsing.
 */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import {
  formModelInstances,
  loadClientModule,
  makeCredentials,
  makeScope,
  sleep,
} from './support.mjs'

const TOKEN_REF = 'VM_SESSION_MCP_TOKEN'
let consoleErrors = []
let originalConsoleError

beforeEach(() => {
  formModelInstances.length = 0
  consoleErrors = []
  originalConsoleError = console.error
  console.error = (...args) => consoleErrors.push(args.map(String).join(' '))
})

afterEach(() => {
  console.error = originalConsoleError
})

async function setup(initialScope = {}, credentialSeed = {}) {
  const scope = makeScope(initialScope)
  const credentials = makeCredentials(credentialSeed)
  const loaded = await loadClientModule(scope, credentials)
  const model = formModelInstances.at(-1)
  await sleep(10) // let the constructor's initial credential read settle
  return { ...loaded, scope, credentials, model }
}

test('token replacement writes the literal under the invariant reference and verifies the end state', async () => {
  const { face, store, credentials, scope } = await setup({}, { [TOKEN_REF]: 'old-secret' })
  assert.equal(store.get().token.configured, true)

  face.edit('token', 'new-secret')
  await face.save()
  await sleep(10)

  assert.deepEqual(credentials.calls.set, [[TOKEN_REF, 'new-secret']])
  assert.equal(credentials.store.get(TOKEN_REF), 'new-secret')
  assert.equal(store.get().failed, false)
  assert.equal(store.get().token.text, '', 'the draft clears after a confirmed write')
  assert.equal(store.get().token.configured, true)

  // Replacing again keeps addressing the same reference.
  face.edit('token', 'second-secret')
  await face.save()
  await sleep(10)
  assert.deepEqual(credentials.calls.set, [
    [TOKEN_REF, 'new-secret'],
    [TOKEN_REF, 'second-secret'],
  ])
  assert.equal(credentials.store.get(TOKEN_REF), 'second-secret')
  assert.equal(scope._value().mcpTokenEnv, undefined, 'the token literal never enters settings')
})

test('a refused set fails the save and keeps the old credential (R3)', async () => {
  const { face, store, credentials, model } = await setup({}, { [TOKEN_REF]: 'old-secret' })
  credentials.behavior.setOk = false

  face.edit('token', 'replacement')
  await face.save()
  await sleep(10)

  assert.equal(store.get().failed, true, 'the save must read as failed, not success')
  assert.equal(store.get().token.text, 'replacement', 'the draft survives for correction')
  assert.equal(credentials.store.get(TOKEN_REF), 'old-secret', 'the old credential is untouched')
  assert.equal(store.get().token.configured, true, 'the page still reports the credential that exists')
  assert.match(
    model.lastWriteError.message,
    /failed storing the token: provider refused: stored document no longer parses/,
    'the store message surfaces verbatim',
  )
})

test('a set the store does not confirm fails the save (R3)', async () => {
  const { face, store, credentials, model } = await setup({}, {})
  credentials.behavior.confirmSet = false

  face.edit('token', 'ghost')
  await face.save()
  await sleep(10)

  assert.equal(store.get().failed, true)
  assert.equal(credentials.store.has(TOKEN_REF), false)
  assert.match(model.lastWriteError.message, /did not confirm VM_SESSION_MCP_TOKEN after the write/)
})

test('removal verifies the end state and the invalidation event refreshes the page', async () => {
  const { face, store, credentials, handlers } = await setup({}, { [TOKEN_REF]: 'old-secret' })

  await face.clearToken()
  await sleep(10)

  assert.deepEqual(credentials.calls.unset, [TOKEN_REF])
  assert.equal(credentials.store.has(TOKEN_REF), false)

  // The Host's invalidation event is what refreshes the credential view.
  handlers.get('credentials/reference-updated')(TOKEN_REF)
  await sleep(10)
  assert.equal(store.get().token.configured, false)
})

test('a refused removal that leaves nothing configured counts as done', async () => {
  const { face, credentials } = await setup({}, {})
  credentials.behavior.unsetOk = false

  await face.clearToken() // must not throw: the end state is the goal
  assert.deepEqual(credentials.calls.unset, [TOKEN_REF])
  assert.equal(consoleErrors.length, 0)
})

test('a refused removal that leaves the credential configured is surfaced', async () => {
  const { face, store, credentials } = await setup({}, { [TOKEN_REF]: 'old-secret' })
  credentials.behavior.unsetOk = false

  await face.clearToken() // the face catches and logs; no false success
  await sleep(10)
  assert.equal(consoleErrors.length, 1)
  assert.match(consoleErrors[0], /token removal failed/)
  assert.equal(credentials.store.get(TOKEN_REF), 'old-secret')
  assert.equal(store.get().token.configured, true)
})

test('a non-loopback host is invalid and never commits (R5)', async () => {
  const { face, store, scope } = await setup({})

  face.edit('mcpHost', 'evil.example.com')
  assert.equal(store.get().invalid, true)
  await face.save()
  await sleep(10)
  assert.equal(scope._value().mcpHost, undefined, 'the remote endpoint is not committed')

  face.edit('mcpHost', 'LOCALHOST')
  await face.save()
  await sleep(10)
  assert.equal(scope._value().mcpHost, 'localhost', 'loopback hosts commit, normalized')
  assert.equal(store.get().invalid, false)

  face.edit('mcpHost', '::1')
  await sleep(5)
  assert.equal(store.get().invalid, false, 'the IPv6 loopback literal is accepted')
})