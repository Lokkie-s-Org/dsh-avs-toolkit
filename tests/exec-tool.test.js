/**
 * session_exec tool tests: output handling (including the non-zero-exit
 * regression), input validation, fail-closed wrapper resolution, literal
 * argument forwarding, cancellation, and the outer execution budget.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildExecTool } from '../src/index.js'
import {
  OUTPUT_STUB,
  RECORDER_STUB,
  SLEEPER_STUB,
  makeStubDir,
  parseArgv,
  sleep,
  writeStub,
} from './support.mjs'

const VALID = { sid: 'ab2c34', command: 'true' }
const config = (overrides) => ({ execBin: '', execBinEnv: '', ...overrides })

test('successful execution returns exit 0 with both streams', async () => {
  const dir = await makeStubDir()
  const bin = await writeStub(dir, 'wrapper', OUTPUT_STUB)
  process.env.STUB_TAG = 'ok-case'
  delete process.env.STUB_EXIT
  const tool = buildExecTool(config({ execBin: bin }))
  const result = await tool.execute(VALID, {})
  assert.deepEqual(result, { exit_code: 0, stdout: 'out:ok-case\n', stderr: 'err:ok-case\n' })
})

test('non-zero exit preserves both output streams (R1 regression)', async () => {
  const dir = await makeStubDir()
  const bin = await writeStub(dir, 'wrapper', OUTPUT_STUB)
  process.env.STUB_TAG = 'fail-case'
  process.env.STUB_EXIT = '7'
  const tool = buildExecTool(config({ execBin: bin }))
  const result = await tool.execute(VALID, {})
  assert.deepEqual(result, { exit_code: 7, stdout: 'out:fail-case\n', stderr: 'err:fail-case\n' })
  delete process.env.STUB_EXIT
})

test('invalid sid is refused before any spawn', async () => {
  const tool = buildExecTool(config({ execBin: '/nonexistent/wrapper' }))
  // Empty sid reaches the tool's own validation (the schema only types it).
  await assert.rejects(() => tool.execute({ ...VALID, sid: '' }, {}), /invalid sid/)
  // Malformed sids are refused by the registry-level schema validation, or
  // by the tool's own check when it is bypassed; either way: no spawn.
  for (const sid of ['ABCDEF', 'abcde', 'abcde1', 'abcdef0', 123456]) {
    await assert.rejects(() => tool.execute({ ...VALID, sid }, {}))
  }
})

test('invalid command length is refused', async () => {
  const tool = buildExecTool(config({ execBin: '/nonexistent/wrapper' }))
  await assert.rejects(() => tool.execute({ ...VALID, command: '' }, {}), /invalid command length/)
  await assert.rejects(
    () => tool.execute({ ...VALID, command: 'x'.repeat(65537) }, {}),
    /invalid command length/,
  )
  // Exactly at the limit passes validation (resolution then fails closed).
  await assert.rejects(
    () => tool.execute({ ...VALID, command: 'x'.repeat(65536) }, {}),
    /(absolute path|not found|not executable)/,
  )
})

test('invalid timeout_sec is refused', async () => {
  const tool = buildExecTool(config({ execBin: '/nonexistent/wrapper' }))
  // Out-of-range integers reach the tool's own validation (the schema only types it).
  for (const timeout_sec of [0, 1801, -5]) {
    await assert.rejects(
      () => tool.execute({ ...VALID, timeout_sec }, {}),
      /invalid timeout_sec/,
    )
  }
  // Non-integers are refused by the registry-level schema validation.
  for (const timeout_sec of [1.5, 'abc']) {
    await assert.rejects(() => tool.execute({ ...VALID, timeout_sec }, {}))
  }
})

test('execBin must be absolute (R4 fail-closed)', async () => {
  const tool = buildExecTool(config({ execBin: 'bin/wrapper' }))
  await assert.rejects(() => tool.execute(VALID, {}), /execBin must be an absolute path/)
})

test('execBinEnv must resolve to an absolute value (R4 fail-closed)', async () => {
  delete process.env.VST_TEST_MISSING
  delete process.env.VST_TEST_REL
  const unsetTool = buildExecTool(config({ execBinEnv: 'VST_TEST_MISSING' }))
  await assert.rejects(() => unsetTool.execute(VALID, {}), /VST_TEST_MISSING \(execBinEnv\) is not set/)
  process.env.VST_TEST_REL = 'relative/wrapper'
  const relTool = buildExecTool(config({ execBinEnv: 'VST_TEST_REL' }))
  await assert.rejects(() => relTool.execute(VALID, {}), /must hold an absolute path/)
  delete process.env.VST_TEST_REL
})

test('execBinEnv absolute value runs the wrapper', async () => {
  const dir = await makeStubDir()
  const bin = await writeStub(dir, 'wrapper', OUTPUT_STUB)
  process.env.VST_TEST_ABS = bin
  process.env.STUB_TAG = 'env-case'
  delete process.env.STUB_EXIT
  const tool = buildExecTool(config({ execBinEnv: 'VST_TEST_ABS' }))
  const result = await tool.execute(VALID, {})
  assert.equal(result.exit_code, 0)
  assert.equal(result.stdout, 'out:env-case\n')
  delete process.env.VST_TEST_ABS
})

test('default mode resolves the bare wrapper name from PATH', async () => {
  const dir = await makeStubDir()
  await writeStub(dir, 'vm-session-exec', RECORDER_STUB)
  const log = `${dir}/argv.log`
  process.env.STUB_LOG = log
  const savedPath = process.env.PATH
  process.env.PATH = dir
  try {
    const tool = buildExecTool(config({}))
    const result = await tool.execute(VALID, {})
    assert.equal(result.exit_code, 0)
    assert.deepEqual(parseArgv(await (await import('node:fs/promises')).readFile(log, 'utf8')), [
      VALID.sid,
      VALID.command,
      '--timeout',
      '300',
    ])
  } finally {
    process.env.PATH = savedPath
  }
})

test('missing wrapper on PATH surfaces the install hint', async () => {
  const dir = await makeStubDir()
  const savedPath = process.env.PATH
  process.env.PATH = dir // empty dir: vm-session-exec cannot resolve
  try {
    const tool = buildExecTool(config({}))
    await assert.rejects(() => tool.execute(VALID, {}), /wrapper "vm-session-exec" was not found/)
  } finally {
    process.env.PATH = savedPath
  }
})

test('non-executable wrapper surfaces the mode hint', async () => {
  const dir = await makeStubDir()
  const bin = await writeStub(dir, 'wrapper', OUTPUT_STUB, { executable: false })
  const tool = buildExecTool(config({ execBin: bin }))
  await assert.rejects(() => tool.execute(VALID, {}), /not executable/)
})

test('command arguments are forwarded literally without host-shell interpretation', async () => {
  const dir = await makeStubDir()
  const bin = await writeStub(dir, 'wrapper', RECORDER_STUB)
  const log = `${dir}/argv.log`
  const tricky = 'echo a; echo b && echo `date` | grep x "$HOME" \'single\' "double" # comment\nsecond line'
  const cwd = '/tmp/a dir with spaces'
  process.env.STUB_LOG = log
  const tool = buildExecTool(config({ execBin: bin }))
  await tool.execute({ ...VALID, command: tricky, cwd, timeout_sec: 42 }, {})
  const { readFile } = await import('node:fs/promises')
  const argv = parseArgv(await readFile(log, 'utf8'))
  assert.deepEqual(argv, [
    VALID.sid,
    tricky, // byte-identical: no expansion, no splitting, newlines intact
    '--timeout',
    '42',
    '--cwd',
    cwd,
  ])
})

test('cancellation via abort signal rejects as cancelled', async () => {
  const dir = await makeStubDir()
  const bin = await writeStub(dir, 'wrapper', SLEEPER_STUB)
  process.env.STUB_LOG = `${dir}/argv.log`
  const tool = buildExecTool(config({ execBin: bin }), 30)
  const controller = new AbortController()
  const pending = tool.execute(VALID, { signal: controller.signal })
  await sleep(150)
  controller.abort()
  await assert.rejects(pending, /session_exec cancelled/)
})

test('outer execution budget kills a stuck wrapper (R2)', async () => {
  const dir = await makeStubDir()
  const bin = await writeStub(dir, 'wrapper', SLEEPER_STUB)
  process.env.STUB_LOG = `${dir}/argv.log`
  const tool = buildExecTool(config({ execBin: bin }), 1)
  const started = Date.now()
  await assert.rejects(
    () => tool.execute({ ...VALID, timeout_sec: 1 }, {}),
    /exceeded the execution budget \(command timeout 1s \+ 1s lifecycle margin\)/,
  )
  assert.ok(Date.now() - started < 15000, 'the kill must land near the budget, not after 30s')
})

test('tool timeout budget covers guest timeout plus the lifecycle margin (R2)', () => {
  const tool = buildExecTool(config({}))
  assert.equal(tool.timeoutMs, (1800 + 480) * 1000)
  const custom = buildExecTool(config({}), 5)
  assert.equal(custom.timeoutMs, (1800 + 5) * 1000)
})