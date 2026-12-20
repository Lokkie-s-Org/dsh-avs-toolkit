/**
 * Client-side tests for the settings-section surface: slot registration
 * shape, the disclosure's expand/collapse on both surfaces, and the
 * bridge-driven info area (visibility rules, load flows, error surfacing)
 * incl. the polished visual contract: cards, session cards, tiles, status
 * icon and icon-only controls.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  findNode,
  loadClientModule,
  makeBridgeFace,
  makeCredentials,
  makeScope,
  mountComponent,
  sleep,
  textOf,
  walkNodes,
} from './support.mjs'

const TOKEN_REF = 'AVS_MCP_TOKEN'
const NS = 'avsToolkit'
const SECTION_ID = 'dsh-avs-toolkit'

async function setup(options = {}, credentialSeed = {}) {
  const scope = makeScope()
  const credentials = makeCredentials(credentialSeed)
  const loaded = await loadClientModule(scope, credentials, options)
  await sleep(10) // let the constructor's initial credential read settle
  return { ...loaded, scope, credentials }
}

/** The recorded registration for one slot name. */
function injection(loaded, slot) {
  const found = loaded.injections.find((entry) => entry.slot === slot)
  assert.ok(found !== undefined, `expected a ${slot} registration`)
  return found
}

/**
 * Renderer-bound props for a registered component: locale binder, the
 * descriptor's injected face with hooks converted to `useXxx` readers (the
 * settings shell's binding convention), and the shell's render props.
 */
function faceProps(loaded, desc) {
  const t = loaded.ctx.locale.bind(NS)
  const face = desc.inject()
  const { hooks, ...actions } = face
  return {
    close: () => {},
    t,
    view: 'detail',
    ...actions,
    useAvsToolkit: (selector) => selector(hooks.avsToolkit.get()),
    useAvsToolkitBridge: (selector) => selector(hooks.avsToolkitBridge.get()),
  }
}

/** The disclosure toggle button of a rendered tree. */
function toggleButton(tree) {
  return findNode(tree, (node) => node.type === 'button' && node.props?.className === 'vst-disclosure-toggle')
}

/** The (mocked) SettingsForm node, present only while the disclosure is open. */
function settingsFormNode(tree) {
  return findNode(tree, (node) => typeof node.type === 'function' && node.type.displayName === 'SettingsForm')
}

/** A configured info-area source line for the status handler. */
const STATUS_CONFIGURED = { ok: true, value: { configured: true, tokenSource: 'stored', url: 'http://127.0.0.1:8787/mcp' } }
const STATUS_UNCONFIGURED = { ok: true, value: { configured: false, tokenSource: 'env', url: 'http://127.0.0.1:8787/mcp' } }

// ---------------------------------------------------------------------------
// Registration shape
// ---------------------------------------------------------------------------

test('registers the settings section and its nav icon under the shared id', async () => {
  const loaded = await setup()
  assert.deepEqual(
    loaded.injections.map((entry) => entry.slot),
    ['plugins.bundle.config', 'settings.section', 'settings.section.icon'],
    'the plugins page keeps working beside the new section',
  )
  const section = injection(loaded, 'settings.section')
  assert.equal(section.desc.name, 'settings.section')
  assert.equal(section.desc.id, SECTION_ID)
  assert.equal(section.desc.order, 50)
  assert.equal(section.desc.locale, NS)
  assert.equal(typeof section.desc.label, 'function', 'the shell resolves nav labels through a thunk')
  assert.equal(section.desc.label(), 'AVS')
  assert.equal(typeof section.desc.inject, 'function')
  assert.equal(typeof section.component, 'function')
  const icon = injection(loaded, 'settings.section.icon')
  assert.equal(icon.desc.name, 'settings.section.icon')
  assert.equal(icon.desc.id, SECTION_ID, 'the shell pairs body and icon by id')
  assert.equal(typeof icon.component, 'function')
  // The bundle.config registration is untouched.
  const page = injection(loaded, 'plugins.bundle.config')
  assert.equal(page.desc.key, '@lokkie-s-org/dsh-avs-toolkit')
  assert.equal(loaded.descriptor.id, '@lokkie-s-org/dsh-avs-toolkit')
})

test('the nav icon renders an inert inline SVG glyph', async () => {
  const loaded = await setup()
  const mounted = mountComponent(injection(loaded, 'settings.section.icon').component, {})
  const span = findNode(mounted.tree, (node) => node.props?.dangerouslySetInnerHTML !== undefined)
  assert.ok(span !== undefined, 'the icon renders through dangerouslySetInnerHTML')
  assert.match(span.props.dangerouslySetInnerHTML.__html, /^<svg width="16" height="16"/)
})

// ---------------------------------------------------------------------------
// Disclosure behaviour on both surfaces
// ---------------------------------------------------------------------------

test('the plugins page disclosure starts collapsed when configured and toggles', async () => {
  const loaded = await setup({}, { [TOKEN_REF]: 'secret' })
  const props = faceProps(loaded, injection(loaded, 'plugins.bundle.config').desc)
  assert.equal(props.settingsInitiallyOpen(), false, 'a configured connection starts collapsed')
  const mounted = mountComponent(injection(loaded, 'plugins.bundle.config').component, props)
  let button = toggleButton(mounted.tree)
  assert.ok(button !== undefined)
  assert.equal(button.props['aria-expanded'], false)
  assert.equal(settingsFormNode(mounted.tree), undefined, 'collapsed hides the form')
  button.props.onClick()
  button = toggleButton(mounted.tree)
  assert.equal(button.props['aria-expanded'], true)
  assert.ok(settingsFormNode(mounted.tree) !== undefined, 'expanding shows the form')
  button.props.onClick()
  assert.equal(toggleButton(mounted.tree).props['aria-expanded'], false)
})

test('the plugins page disclosure starts expanded when nothing is configured', async () => {
  const loaded = await setup()
  const props = faceProps(loaded, injection(loaded, 'plugins.bundle.config').desc)
  assert.equal(props.settingsInitiallyOpen(), true, 'mid-setup operators get the form open')
  const mounted = mountComponent(injection(loaded, 'plugins.bundle.config').component, props)
  assert.equal(toggleButton(mounted.tree).props['aria-expanded'], true)
  assert.ok(settingsFormNode(mounted.tree) !== undefined)
})

test('the settings section wraps the same form in the disclosure', async () => {
  const loaded = await setup({}, { [TOKEN_REF]: 'secret' })
  const props = faceProps(loaded, injection(loaded, 'settings.section').desc)
  const mounted = mountComponent(injection(loaded, 'settings.section').component, props)
  assert.equal(toggleButton(mounted.tree).props['aria-expanded'], false, 'configured collapses on the section too')
  assert.equal(settingsFormNode(mounted.tree), undefined, 'collapsed hides the form')
  toggleButton(mounted.tree).props.onClick()
  assert.equal(toggleButton(mounted.tree).props['aria-expanded'], true)
  assert.ok(settingsFormNode(mounted.tree) !== undefined)
})

// ---------------------------------------------------------------------------
// Info-area visibility and bridge load flows
// ---------------------------------------------------------------------------

test('the info area stays absent while the bridge is not ready or not configured', async () => {
  const calls = []
  const handlers = {
    status: async () => { calls.push('status'); return STATUS_UNCONFIGURED },
    sessions: async () => { calls.push('sessions'); return { ok: true, value: { sessions: [] } } },
    capacity: async () => { calls.push('capacity'); return { ok: true, value: { available: {}, complete: true } } },
    profiles: async () => { calls.push('profiles'); return { ok: true, value: { profiles: {} } } },
  }
  const loaded = await setup({ bridgeFace: makeBridgeFace(handlers).face }, { [TOKEN_REF]: 'secret' })
  const props = faceProps(loaded, injection(loaded, 'settings.section').desc)
  const mounted = mountComponent(injection(loaded, 'settings.section').component, props)
  // The mount effect kicked ensure off; joining it makes the settle deterministic.
  await loaded.face.ensureInfo()
  mounted.rerender()
  assert.equal(findNode(mounted.tree, (node) => node.props?.className === 'vst-info'), undefined,
    'an unconfigured connection hides the info area completely')
  assert.deepEqual(calls, ['status'], 'the data blocks never read while unconfigured')
  const snapshot = loaded.bridgeStore.get()
  assert.equal(snapshot.phase, 'ready')
  assert.equal(snapshot.status.state, 'ready')
  assert.equal(snapshot.sessions.state, 'idle')
})

test('a mounted-but-absent namespace service and a refused mount both mark the bridge unavailable', async () => {
  // No bridgeFace: $mount resolves, but no fiber ever provides the namespace
  // service — the live defect path that property access on ctx.remote used to
  // hit for every namespace. The scoped get lookup must decide availability.
  const quiet = await setup()
  await quiet.face.ensureInfo()
  assert.equal(quiet.mounts.length, 1, 'the contribution was offered once')
  assert.equal(quiet.ctx.get('remote.avsToolkit'), undefined, 'no provider registered the service key')
  assert.equal(quiet.bridgeStore.get().phase, 'unavailable', 'a resolved mount without a service stays unavailable')

  // A refused mount (duplicate package registration) is swallowed as unavailable.
  const refused = await setup({ mountFails: true })
  await refused.face.ensureInfo()
  assert.equal(refused.bridgeStore.get().phase, 'unavailable')
  assert.equal(refused.mounts.length, 1)
})

test('the bridge face is reached through the service key, never a remote property', async () => {
  const loaded = await setup({ bridgeFace: makeBridgeFace({
    status: async () => STATUS_UNCONFIGURED,
    sessions: async () => ({ ok: true, value: { sessions: [] } }),
    capacity: async () => ({ ok: true, value: { available: {}, complete: true } }),
    profiles: async () => ({ ok: true, value: { profiles: {} } }),
  }).face })
  await loaded.face.ensureInfo()
  assert.equal(loaded.bridgeStore.get().phase, 'ready', 'a served namespace reaches ready')
  assert.ok(loaded.services.get('remote.avsToolkit'), 'the mount provided the cordis service key')
  assert.equal(Object.prototype.hasOwnProperty.call(loaded.ctx.remote, 'avsToolkit'), false,
    'namespaces are not own properties of the remote object (the production shape)')
})

/** All nodes matching a predicate, in document order. */
function allNodes(tree, predicate) {
  const found = []
  for (const node of walkNodes(tree)) if (predicate(node)) found.push(node)
  return found
}

/** Whether `root`'s subtree contains the exact node `target`. */
function containsNode(root, target) {
  for (const node of walkNodes(root)) if (node === target) return true
  return false
}

function hasClass(node, name) {
  return String(node.props?.className ?? '').split(' ').includes(name)
}

/** The icon-only refresh button of a rendered tree. */
function refreshButton(tree) {
  return findNode(tree, (node) => node.type === 'button' && hasClass(node, 'vst-icon-button'))
}

const SOURCE_SENTENCE = 'Live state from http://127.0.0.1:8787/mcp, authenticated with the stored credential.'

test('a configured bridge renders the head row, session cards and merged profile tiles', async () => {
  const { face: bridgeFace, calls } = makeBridgeFace({
    status: async () => STATUS_CONFIGURED,
    sessions: async () => ({ ok: true, value: { sessions: [
      { sid: 'abc123', label: 'dev box', state: 'running', mount_state: 'mounted', expires_at: 1735689600, expires_at_utc: '2026-01-01 00:00 UTC', profile: 'xs', resources: { vcpus: 2, memory_mb: 4096, disk_gb: 20 } },
      { sid: 'def456', label: '', state: 'stopped', mount_state: null, expires_at: null, expires_at_utc: null, profile: '', resources: null },
    ] } }),
    capacity: async () => ({ ok: true, value: { available: { xs: 3, sm: 0, lg: 1 }, complete: true } }),
    profiles: async () => ({ ok: true, value: { profiles: { xs: { vcpus: 2, memory_mb: 4096, disk_gb: 20 }, sm: { vcpus: 1, memory_mb: 2048 } }, max_sessions: 4 } }),
  })
  const loaded = await setup({ bridgeFace }, { [TOKEN_REF]: 'secret' })
  const props = faceProps(loaded, injection(loaded, 'settings.section').desc)
  const mounted = mountComponent(injection(loaded, 'settings.section').component, props)
  await loaded.face.ensureInfo()
  mounted.rerender()

  const info = findNode(mounted.tree, (node) => node.props?.className === 'vst-info')
  assert.ok(info !== undefined, 'the configured connection shows the info area')

  // Head row: connected status dot, muted short hint, icon-only refresh.
  const statusIcon = findNode(info, (node) => hasClass(node, 'vst-status-icon'))
  assert.ok(statusIcon !== undefined)
  assert.ok(hasClass(statusIcon, 'vst-status-connected'), 'a configured connection reads as connected')
  assert.equal(statusIcon.props.title, SOURCE_SENTENCE)
  assert.equal(statusIcon.props['aria-label'], 'Connected')
  const hint = findNode(info, (node) => node.props?.className === 'vst-info-hint')
  assert.ok(hint !== undefined)
  assert.equal(textOf(hint), 'http://127.0.0.1:8787/mcp · stored credential')
  assert.equal(hint.props.title, SOURCE_SENTENCE, 'the full sentence rides as the tooltip')
  const refresh = refreshButton(info)
  assert.ok(refresh !== undefined, 'the refresh control is an icon button')
  assert.equal(refresh.props['aria-label'], 'Refresh')

  // Sessions: one collapsed card per row showing exactly the four summary fields.
  const cards = allNodes(info, (node) => hasClass(node, 'vst-session-card'))
  assert.equal(cards.length, 2)
  const cardText = textOf(cards[0])
  for (const value of ['abc123', 'dev box', 'xs', 'running']) {
    assert.ok(cardText.includes(value), `the collapsed row shows ${value}`)
  }
  assert.ok(!cardText.includes('mounted'), 'the collapsed row hides the mount state')
  assert.ok(!cardText.includes('2026-01-01'), 'the collapsed row hides the expiry')
  assert.ok(!cardText.includes('4096'), 'the collapsed row hides the resources')
  assert.ok(hasClass(findNode(cards[0], (node) => hasClass(node, 'vst-pill-running')), 'vst-pill-running'))
  assert.ok(findNode(cards[1], (node) => hasClass(node, 'vst-pill-stopped')) !== undefined, 'a stopped row reads as a neutral pill')
  assert.match(textOf(cards[1]), /—/, 'missing fields of a sparse row read as em dashes')

  // Merged profiles block: one tile per profile carrying its figures and free count.
  const grids = allNodes(info, (node) => node.props?.className === 'vst-tiles')
  assert.equal(grids.length, 1, 'capacity and profiles share one merged tile grid')
  const tiles = (grids[0].children ?? []).filter((child) => hasClass(child, 'vst-tile'))
  assert.equal(tiles.length, 3, 'one tile per profile plus the defensive capacity-only entry')
  const pairTexts = (tile) => [...walkNodes(tile)].filter((node) => hasClass(node, 'vst-resource')).map(textOf)
  const xsText = textOf(tiles[0])
  for (const value of ['xs', '4096 MB', '20 GB', '3 free']) {
    assert.ok(xsText.includes(value), `the merged tile lists ${value}`)
  }
  // The CPU pair is a bare number — the vCPU word is gone everywhere.
  assert.deepEqual(pairTexts(tiles[0]), ['2', '4096 MB', '20 GB'], 'the strip reads glyph-bare-number, memory and disk keep units')
  assert.equal(textOf(info).includes('vCPU'), false, 'no tile or strip spells out vCPU')
  const smText = textOf(tiles[1])
  assert.deepEqual(pairTexts(tiles[1]), ['1', '2048 MB', '—'], 'a missing member stays an em dash')
  assert.ok(smText.includes('0 free'))
  assert.ok(hasClass(tiles[1], 'vst-tile-full'), 'a zero-free tile gets the muted/full treatment')
  assert.ok(!hasClass(tiles[1], 'vst-tile-available'), 'a full tile never claims availability')
  assert.ok(hasClass(tiles[0], 'vst-tile-available'), 'a tile with free sessions reads available')
  const lgText = textOf(tiles[2])
  assert.ok(lgText.includes('lg') && lgText.includes('1 free'), 'a capacity entry without a profile still renders')
  assert.ok(hasClass(tiles[2], 'vst-tile-available'), 'the defensive tile follows its free count too')

  assert.deepEqual(calls.map((entry) => [entry.name, entry.args]), [
    ['status', []],
    ['sessions', [undefined]],
    ['capacity', [undefined]],
    ['profiles', [undefined]],
  ], 'the wire shape matches the host contract')
})

test('a session card expands to its details and collapses again, per card', async () => {
  const loaded = await setup({ bridgeFace: makeBridgeFace({
    status: async () => STATUS_CONFIGURED,
    sessions: async () => ({ ok: true, value: { sessions: [
      { sid: 'abc123', label: 'dev box', state: 'running', mount_state: 'mounted', expires_at: 1735689600, expires_at_utc: '2026-01-01 00:00 UTC', profile: 'xs', resources: { vcpus: 2, memory_mb: 4096, disk_gb: 20 }, mount_path: '/srv/vms/.workspace/sessions/abc123', mount_transport: 'nfs' },
      { sid: 'def456', label: 'other', state: 'stopped', mount_state: null, expires_at: null, expires_at_utc: null, profile: 'sm', resources: null },
    ] } }),
    capacity: async () => ({ ok: true, value: { available: {}, complete: true } }),
    profiles: async () => ({ ok: true, value: { profiles: {} } }),
  }).face }, { [TOKEN_REF]: 'secret' })
  const props = faceProps(loaded, injection(loaded, 'settings.section').desc)
  const mounted = mountComponent(injection(loaded, 'settings.section').component, props)
  await loaded.face.ensureInfo()
  mounted.rerender()

  const cards = allNodes(mounted.tree, (node) => hasClass(node, 'vst-session-card'))
  assert.equal(cards.length, 2)
  let row = findNode(cards[0], (node) => hasClass(node, 'vst-session-row'))
  assert.equal(row.props['aria-expanded'], false)
  const detailsId = row.props['aria-controls']
  assert.ok(typeof detailsId === 'string' && detailsId !== '', 'the row controls a detail container')

  // Visibility regression (the live defect): a collapsed card must not carry
  // its detail subtree at all — no hidden-but-rendered rows leaking into the
  // layout, innerText or screen readers.
  const cardsNow = () => allNodes(mounted.tree, (node) => hasClass(node, 'vst-session-card'))
  const labelsOf = (card) => [...walkNodes(card)].filter((node) => hasClass(node, 'vst-detail-label')).map(textOf)
  assert.equal(findNode(cards[0], (node) => node.props?.id === detailsId), undefined,
    'the collapsed card does not render its detail container')
  assert.equal(labelsOf(cards[0]).length, 0, 'the collapsed card exposes no detail labels')
  assert.equal(textOf(cards[0]).includes('2026-01-01'), false, 'the collapsed card shows no expiry text')

  row.props.onClick()
  let open = findNode(cardsNow()[0], (node) => hasClass(node, 'vst-session-row'))
  assert.equal(open.props['aria-expanded'], true)
  const details = findNode(cardsNow()[0], (node) => node.props?.id === detailsId)
  assert.ok(details !== undefined, 'the aria-controls target exists once expanded')
  const text = textOf(cardsNow()[0])
  assert.ok(text.includes('mounted'), 'the mount pill appears when expanded')
  assert.ok(text.includes('2026-01-01 00:00 UTC'), 'the expiry appears when expanded')
  assert.ok(text.includes('4096 MB'), 'the resource figures appear when expanded')
  assert.deepEqual(labelsOf(cardsNow()[0]), ['Mounted', 'Mount', 'Resources', 'Expires (UTC)'])

  // The enriched mount fields render as path + transport pill.
  assert.ok(text.includes('/srv/vms/.workspace/sessions/abc123'), 'the mount point path renders')
  const transport = findNode(cardsNow()[0], (node) => hasClass(node, 'vst-pill-transport'))
  assert.ok(transport !== undefined, 'the transport reads as a pill')
  assert.equal(textOf(transport), 'nfs')

  // The sibling card keeps its own state and hides the mount line without data.
  const sibling = findNode(cardsNow()[1], (node) => hasClass(node, 'vst-session-row'))
  assert.equal(sibling.props['aria-expanded'], false, 'expanding one card never touches another')
  sibling.props.onClick()
  const siblingCard = cardsNow()[1]
  assert.deepEqual(labelsOf(siblingCard), ['Mounted', 'Resources', 'Expires (UTC)'], 'without mount fields the line hides entirely')

  open.props.onClick()
  const closed = findNode(cardsNow()[0], (node) => hasClass(node, 'vst-session-row'))
  assert.equal(closed.props['aria-expanded'], false)
  assert.equal(findNode(cardsNow()[0], (node) => node.props?.id === detailsId), undefined,
    'collapsing unmounts the detail subtree again')
  assert.equal(textOf(cardsNow()[0]).includes('2026-01-01'), false,
    'collapsing hides the details again')
})

test('merged tiles dim zero-free entries and keep hints outside the grid', async () => {
  const loaded = await setup({ bridgeFace: makeBridgeFace({
    status: async () => STATUS_CONFIGURED,
    sessions: async () => ({ ok: true, value: { sessions: [] } }),
    capacity: async () => ({ ok: true, value: { available: { xs: 0, ghost: 2 }, complete: false } }),
    profiles: async () => ({ ok: true, value: { profiles: { xs: { vcpus: 2, memory_mb: 4096, disk_gb: 20 } } } }),
  }).face }, { [TOKEN_REF]: 'secret' })
  const props = faceProps(loaded, injection(loaded, 'settings.section').desc)
  const mounted = mountComponent(injection(loaded, 'settings.section').component, props)
  await loaded.face.ensureInfo()
  mounted.rerender()

  const info = findNode(mounted.tree, (node) => node.props?.className === 'vst-info')
  assert.ok(textOf(info).includes('partial'), 'the incomplete hint is visible')
  const grid = findNode(info, (node) => node.props?.className === 'vst-tiles')
  const tiles = (grid.children ?? []).filter((child) => hasClass(child, 'vst-tile'))
  assert.equal(tiles.length, 2, 'the profile tile plus the defensive capacity-only tile')
  assert.ok(hasClass(tiles[0], 'vst-tile-full'), 'the zero-free tile is dimmed')
  assert.ok(!hasClass(tiles[1], 'vst-tile-full'), 'a tile with free sessions stays normal')
  const hintInsideGrid = findNode(grid, (node) => textOf(node).includes('partial'))
  assert.equal(hintInsideGrid, undefined, 'the hint line sits outside the tile grid')
})

test('empty profiles and capacity surface both hints without a grid', async () => {
  const loaded = await setup({ bridgeFace: makeBridgeFace({
    status: async () => STATUS_CONFIGURED,
    sessions: async () => ({ ok: true, value: { sessions: [] } }),
    capacity: async () => ({ ok: true, value: { available: {}, complete: true } }),
    profiles: async () => ({ ok: true, value: { profiles: {} } }),
  }).face }, { [TOKEN_REF]: 'secret' })
  const props = faceProps(loaded, injection(loaded, 'settings.section').desc)
  const mounted = mountComponent(injection(loaded, 'settings.section').component, props)
  await loaded.face.ensureInfo()
  mounted.rerender()

  const info = findNode(mounted.tree, (node) => node.props?.className === 'vst-info')
  const text = textOf(info)
  assert.ok(text.includes('No profiles report a session quota.'), 'the capacity-empty hint is visible')
  assert.ok(text.includes('No resource profiles are configured.'), 'the profiles-empty hint is visible')
  assert.equal(findNode(info, (node) => node.props?.className === 'vst-tiles'), undefined, 'nothing renders as a tile')
})

test('a status read failure shows the red icon, the verbatim error and an icon retry button', async () => {
  const loaded = await setup({ bridgeFace: makeBridgeFace({
    status: async () => ({ ok: false, error: { code: 'dsh-avs-toolkit/failed', message: 'the credentials store refused the operation' } }),
    sessions: async () => ({ ok: true, value: { sessions: [] } }),
    capacity: async () => ({ ok: true, value: { available: {}, complete: true } }),
    profiles: async () => ({ ok: true, value: { profiles: {} } }),
  }).face }, { [TOKEN_REF]: 'secret' })
  const props = faceProps(loaded, injection(loaded, 'settings.section').desc)
  const mounted = mountComponent(injection(loaded, 'settings.section').component, props)
  await loaded.face.ensureInfo()
  mounted.rerender()

  const info = findNode(mounted.tree, (node) => node.props?.className === 'vst-info')
  assert.ok(info !== undefined, 'a read failure keeps the panel for retrying')
  const statusIcon = findNode(info, (node) => hasClass(node, 'vst-status-icon'))
  assert.ok(hasClass(statusIcon, 'vst-status-error'), 'the dot reads red on failure')
  assert.ok(textOf(info).includes('the credentials store refused the operation'), 'the host text reaches the panel verbatim')
  const retry = refreshButton(info)
  assert.ok(retry !== undefined, 'the retry control is the same icon button')
  assert.equal(findNode(info, (node) => node.props?.className === 'vst-info-hint'), undefined, 'no source hint without a status')
})

test('the settings form body rides in a card under the gear-headed disclosure', async () => {
  const loaded = await setup() // unconfigured: the disclosure starts expanded
  const props = faceProps(loaded, injection(loaded, 'settings.section').desc)
  const mounted = mountComponent(injection(loaded, 'settings.section').component, props)

  const toggle = findNode(mounted.tree, (node) => node.type === 'button' && hasClass(node, 'vst-disclosure-toggle'))
  assert.ok(toggle !== undefined)
  const gear = findNode(toggle, (node) => node.props?.dangerouslySetInnerHTML !== undefined)
  assert.ok(gear !== undefined, 'the disclosure heading carries the gear glyph')
  assert.match(gear.props.dangerouslySetInnerHTML.__html, /^<svg/)

  const card = findNode(mounted.tree, (node) => hasClass(node, 'vst-settings-card'))
  assert.ok(card !== undefined, 'the form body sits in a shared card container')
  const form = findNode(mounted.tree, (node) => typeof node.type === 'function' && node.type.displayName === 'SettingsForm')
  assert.ok(form !== undefined)
  assert.ok(containsNode(card, form), 'the settings form renders inside the card')
  assert.ok(hasClass(card, 'vst-card'), 'the container uses the shared card style')
})

test('refresh re-reads every block with forceRefresh', async () => {
  const { face: bridgeFace, calls } = makeBridgeFace({
    status: async () => STATUS_CONFIGURED,
    sessions: async () => ({ ok: true, value: { sessions: [] } }),
    capacity: async () => ({ ok: true, value: { available: {}, complete: true } }),
    profiles: async () => ({ ok: true, value: { profiles: {} } }),
  })
  const loaded = await setup({ bridgeFace }, { [TOKEN_REF]: 'secret' })
  const props = faceProps(loaded, injection(loaded, 'settings.section').desc)
  const mounted = mountComponent(injection(loaded, 'settings.section').component, props)
  await loaded.face.ensureInfo()
  mounted.rerender()
  calls.length = 0

  const refresh = refreshButton(mounted.tree)
  assert.ok(refresh !== undefined, 'the info head offers the icon refresh control')
  assert.equal(typeof refresh.props.onClick, 'function')
  await refresh.props.onClick()
  mounted.rerender()
  assert.deepEqual(calls.map((entry) => [entry.name, entry.args]), [
    ['status', []],
    ['sessions', [{ forceRefresh: true }]],
    ['capacity', [{ forceRefresh: true }]],
    ['profiles', [{ forceRefresh: true }]],
  ])
  assert.equal(loaded.bridgeStore.get().refreshing, false)
})

test('a successful save forces an info re-read; a failed one does not', async () => {
  const { face: bridgeFace, calls } = makeBridgeFace({
    status: async () => STATUS_CONFIGURED,
    sessions: async () => ({ ok: true, value: { sessions: [] } }),
    capacity: async () => ({ ok: true, value: { available: {}, complete: true } }),
    profiles: async () => ({ ok: true, value: { profiles: {} } }),
  })
  const loaded = await setup({ bridgeFace }, { [TOKEN_REF]: 'old' })
  await loaded.face.ensureInfo()
  calls.length = 0

  loaded.face.edit('token', 'new-secret')
  await loaded.face.save()
  await sleep(10)
  assert.deepEqual(loaded.credentials.calls.set, [[TOKEN_REF, 'new-secret']])
  assert.ok(calls.some((entry) => entry.name === 'status'), 'the confirmed save re-read status')

  // A refused write fails the save and must not trigger a re-read.
  calls.length = 0
  loaded.credentials.behavior.setOk = false
  loaded.face.edit('token', 'rejected')
  await loaded.face.save()
  await sleep(10)
  assert.equal(loaded.store.get().failed, true)
  assert.deepEqual(calls, [], 'the failed save leaves the last good read standing')
})

test('envelope failures surface their host text; gated reads say the tool is unavailable', async () => {
  const loaded = await setup({
    bridgeFace: makeBridgeFace({
      status: async () => ({ ok: false, error: { code: 'dsh-avs-toolkit/failed', message: 'the credentials store refused the operation' } }),
      sessions: async () => ({ ok: true, value: { available: false } }),
      capacity: async () => ({ ok: true, value: { available: {} } }),
      profiles: async () => ({ ok: true, value: { profiles: {} } }),
    }).face,
  }, { [TOKEN_REF]: 'secret' })
  await loaded.face.ensureInfo()
  const snapshot = loaded.bridgeStore.get()
  assert.equal(snapshot.status.state, 'error')
  assert.equal(snapshot.status.error, 'the credentials store refused the operation')
  assert.equal(snapshot.sessions.state, 'idle', 'a status failure retires the data blocks to idle')

  // With a healthy status but a gated sessions read, the block says so.
  const gated = await setup({
    bridgeFace: makeBridgeFace({
      status: async () => STATUS_CONFIGURED,
      sessions: async () => ({ ok: true, value: { available: false } }),
      capacity: async () => ({ ok: true, value: { available: { xs: 1 }, complete: false } }),
      profiles: async () => ({ ok: false, error: 'profiles blew up' }),
    }).face,
  }, { [TOKEN_REF]: 'secret' })
  await gated.face.ensureInfo()
  const second = gated.bridgeStore.get()
  assert.equal(second.sessions.state, 'unavailable')
  assert.equal(second.capacity.state, 'ready')
  assert.equal(second.profiles.state, 'error')
  assert.equal(second.profiles.error, 'profiles blew up', 'the envelope error text reaches the block verbatim')
})

test('concurrent ensure calls mount the contribution exactly once', async () => {
  const loaded = await setup({ bridgeFace: makeBridgeFace({
    status: async () => STATUS_UNCONFIGURED,
    sessions: async () => ({ ok: true, value: { sessions: [] } }),
    capacity: async () => ({ ok: true, value: { available: {}, complete: true } }),
    profiles: async () => ({ ok: true, value: { profiles: {} } }),
  }).face })
  await Promise.all([loaded.face.ensureInfo(), loaded.face.ensureInfo(), loaded.face.ensureInfo()])
  assert.equal(loaded.mounts.length, 1)
  assert.equal(loaded.bridgeStore.get().phase, 'ready')
})

test('dispose stops late bridge answers from publishing', async () => {
  let releaseStatus
  const gate = new Promise((resolve) => { releaseStatus = resolve })
  const loaded = await setup({ bridgeFace: makeBridgeFace({
    status: async () => { await gate; return STATUS_CONFIGURED },
    sessions: async () => ({ ok: true, value: { sessions: [] } }),
    capacity: async () => ({ ok: true, value: { available: {}, complete: true } }),
    profiles: async () => ({ ok: true, value: { profiles: {} } }),
  }).face })
  const pending = loaded.face.ensureInfo()
  // Some effect setups return non-disposers (the dictionary registration);
  // only the real disposer functions run.
  for (const dispose of loaded.effectDisposers) {
    if (typeof dispose === 'function') dispose()
  }
  releaseStatus()
  await pending
  // The disposal effect ran the controller's disposer; the bridge publish
  // after the gate must not resurrect a snapshot subscription.
  assert.equal(loaded.bridgeStore.get().status.state, 'idle', 'the gated answer never landed')
})