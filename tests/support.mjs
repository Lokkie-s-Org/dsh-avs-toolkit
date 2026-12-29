/**
 * Shared test doubles for the dsh-avs-toolkit bundle tests.
 *
 * The bundle's peer dependencies resolve through the dev-only
 * node_modules symlinks; the client module is loaded through a fake
 * window.__ModuleLoader__ and a mocked require, and the settings form
 * model is faked from its observed semantics (field/edit/shell/actions/
 * bind/save/discard/dispose).
 */
import { chmod, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

/** Sleep for the given number of milliseconds. */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Create a fresh temporary directory for stub wrapper scripts. */
export async function makeStubDir() {
  return mkdtemp(path.join(tmpdir(), 'vst-stub-'))
}

/**
 * Write an executable (or not) /bin/sh stub script.
 * @param dir - target directory.
 * @param name - file name.
 * @param body - shell body.
 * @param options - executable flag (default true).
 * @returns the stub's absolute path.
 */
export async function writeStub(dir, name, body, { executable = true } = {}) {
  const file = path.join(dir, name)
  await writeFile(file, `#!/bin/sh\n${body}\n`)
  if (executable) await chmod(file, 0o755)
  return file
}

/** Stub that echoes tagged lines to both streams and exits with STUB_EXIT. */
export const OUTPUT_STUB = 'echo "out:$STUB_TAG"\necho "err:$STUB_TAG" >&2\nexit ${STUB_EXIT:-0}'

/** Stub that records its NUL-separated argv into $STUB_LOG. */
export const RECORDER_STUB = 'printf \'%s\\0\' "$@" > "$STUB_LOG"\nexit 0'

/** Stub that announces readiness then sleeps until signalled. */
export const SLEEPER_STUB = 'echo ready > "$STUB_LOG"\nexec sleep 30'

/** Parse a recorder log into its argv list. */
export function parseArgv(logText) {
  const parts = logText.split('\0')
  if (parts.at(-1) === '') parts.pop()
  return parts
}

// ---------------------------------------------------------------------------
// Host-side plugin mocks (index.js apply/reconcile)
// ---------------------------------------------------------------------------

/**
 * Build a plugin context mock capturing everything the reconciler touches.
 * The mock enforces cordis's read contract: reading a service-style property
 * the plugin does not declare in `inject` throws, exactly like the real
 * context proxy; optional services are resolved through ctx.get().
 * @param options - initial entries list, the optional provided credentials
 *   service, and editor implementation.
 * @returns the mock plus its recorded state.
 */
export function makeHostCtx({ entries = [], credentials: initialCredentials } = {}) {
  const editCalls = []
  const registrations = []
  const logs = { debug: [], info: [], warn: [], error: [] }
  const listeners = new Map()
  const effectDisposers = []
  let editImpl = async () => {}
  // Mutable so tests can simulate a credentials service provided after
  // apply() mounts (the lazy-bridge path), mirroring cordis's late provide.
  let credentials = initialCredentials
  const provide = (name, value) => {
    registrations.push({ name, value })
    return () => {}
  }
  const base = {
    logger: {
      debug: (message) => logs.debug.push(message),
      info: (message) => logs.info.push(message),
      warn: (message) => logs.warn.push(message),
      error: (message) => logs.error.push(message),
    },
    tools: { register: () => {} },
    skills: { registerProvider: () => {} },
    get(name) {
      if (name === 'credentials') return credentials
      if (name === 'configEditor') {
        return {
          edit: async (entry, fn) => {
            editCalls.push({ entry, desired: fn() })
            await editImpl()
          },
        }
      }
      if (name === 'loader') return { entries: () => entries }
      return undefined
    },
    on(event, callback) {
      listeners.set(event, callback)
      return () => listeners.delete(event)
    },
    effect(fn) {
      const dispose = fn()
      effectDisposers.push(dispose)
      return dispose
    },
    provide,
    reflect: { provide, props: {} },
  }
  // Cordis special properties (isSpecialProperty): symbols, reserved words,
  // numeric indices and underscore-prefixed names bypass the inject guard.
  const special = (prop) => typeof prop === 'symbol' || ['prototype', 'then'].includes(prop) || String(prop).startsWith('_') || parseInt(prop).toString() === prop
  // Core context API cordis mixes in without any inject declaration.
  const coreApi = new Set(['get', 'set', 'provide', 'accessor', 'mixin', 'runtime', 'effect', 'inject', 'plugin', 'on', 'once', 'parallel', 'emit', 'serial', 'bail', 'waterfall'])
  // The plugin's declared inject services (src/index.js).
  const injected = new Set(['tools', 'skills'])
  const ctx = new Proxy(base, {
    get(target, prop) {
      if (special(prop) || coreApi.has(prop) || injected.has(prop) || Reflect.has(target, prop)) return Reflect.get(target, prop)
      throw new Error(`cannot get property "${prop}" without inject`)
    },
  })
  return {
    ctx,
    editCalls,
    registrations,
    logs,
    listeners,
    effectDisposers,
    setEditImpl(impl) { editImpl = impl },
    /**
     * Simulate cordis providing (or re-providing) the credentials service
     * after mount: the backing store ctx.get('credentials') reads becomes
     * visible and any internal/service listener is notified with
     * ('credentials', value), as ctx.provide() does in cordis.
     * @param value - the credentials service to provide.
     */
    provideCredentials(value) {
      credentials = value
      listeners.get('internal/service')?.('credentials', value)
    },
  }
}

// ---------------------------------------------------------------------------
// Client-side mocks (client.js controller)
// ---------------------------------------------------------------------------

/** Every SettingsFormModel instance the fake class has constructed. */
export const formModelInstances = []

/**
 * Fake settings form model implementing the observed semantics: staged
 * drafts per field, virtual fields with write callbacks, a shell with
 * available/writable/dirty/invalid/saving/failed, bind/subscribe, and a
 * save() that commits fields, runs virtual writes, and records the first
 * write error while keeping drafts on failure.
 */
export class FakeSettingsFormModel {
  constructor(scope, fieldDefs, virtuals = []) {
    formModelInstances.push(this)
    this.scope = scope
    this.fields = new Map()
    for (const def of fieldDefs) this.fields.set(def.name, def)
    this.virtuals = new Map(virtuals.map((virtual) => [virtual.field, virtual]))
    this.base = new Map()
    for (const name of this.fields.keys()) this.base.set(name, scope.getSnapshot().value?.[name] ?? '')
    this.staged = new Map()
    this.virtualText = new Map()
    this.invalidFields = new Set()
    this.saving = false
    this.failed = false
    this.lastWriteError = null
    this.disposed = false
    this.subs = new Set()
  }

  field(name) {
    if (this.virtuals.has(name)) return { text: this.virtualText.get(name) ?? '' }
    const base = String(this.base.get(name) ?? '')
    const text = this.staged.has(name) ? this.staged.get(name) : base
    return { text, overridden: this.staged.has(name) && text !== base }
  }

  shell() {
    let dirty = false
    for (const name of this.fields.keys()) {
      if (this.staged.has(name) && this.staged.get(name) !== String(this.base.get(name) ?? '')) dirty = true
    }
    for (const text of this.virtualText.values()) if (text !== '') dirty = true
    return {
      available: true,
      writable: true,
      dirty,
      invalid: this.invalidFields.size > 0,
      saving: this.saving,
      failed: this.failed,
    }
  }

  actions() {
    return {
      edit: (name, text) => this.editField(name, text),
      resetField: (name) => {
        this.staged.delete(name)
        this.invalidFields.delete(name)
        this.notify()
      },
      discard: () => {
        this.staged.clear()
        this.virtualText.clear()
        this.invalidFields.clear()
        this.failed = false
        this.notify()
      },
    }
  }

  editField(name, text) {
    if (this.virtuals.has(name)) {
      this.virtualText.set(name, text)
      this.notify()
      return
    }
    this.staged.set(name, text)
    const def = this.fields.get(name)
    if (def.parse) {
      if (def.parse(text) === undefined) this.invalidFields.add(name)
      else this.invalidFields.delete(name)
    }
    this.notify()
  }

  committedValue(name, text) {
    const def = this.fields.get(name)
    if (!def.parse) return text
    const parsed = def.parse(text)
    if (parsed === undefined) return undefined
    if (parsed.kind === 'clear') return undefined
    return parsed.value
  }

  async save() {
    if (this.saving) return
    if (!this.shell().dirty) return
    this.saving = true
    this.failed = false
    this.lastWriteError = null
    this.notify()
    const patch = {}
    for (const name of this.fields.keys()) {
      if (!this.staged.has(name)) continue
      const text = this.staged.get(name)
      if (text === String(this.base.get(name) ?? '')) continue
      patch[name] = this.committedValue(name, text)
    }
    if (Object.keys(patch).length > 0) this.scope.applyPatch(patch)
    for (const [name, value] of Object.entries(patch)) {
      this.base.set(name, value ?? '')
      this.staged.delete(name)
    }
    for (const [field, virtual] of this.virtuals) {
      const text = this.virtualText.get(field) ?? ''
      if (text === '') continue
      try {
        await virtual.write(text)
        this.virtualText.delete(field)
      } catch (error) {
        this.failed = true
        this.lastWriteError = error
        break
      }
    }
    this.saving = false
    this.notify()
  }

  bind() {
    return {
      subscribe: (callback) => {
        this.subs.add(callback)
        return () => this.subs.delete(callback)
      },
    }
  }

  notify() {
    if (this.disposed) return
    for (const callback of [...this.subs]) callback()
  }

  dispose() {
    this.disposed = true
    this.subs.clear()
  }
}

/**
 * Build a settings scope mock over a committed value object.
 * @param initial - initial committed values.
 * @returns the scope mock with _value/applyPatch accessors.
 */
export function makeScope(initial = {}) {
  let value = { ...initial }
  const subs = new Set()
  return {
    getSnapshot: () => ({ value: { ...value } }),
    subscribe(callback) {
      subs.add(callback)
      return () => subs.delete(callback)
    },
    applyPatch(patch) {
      value = { ...value, ...patch }
      for (const callback of [...subs]) callback()
    },
    _value: () => value,
  }
}

/**
 * Build a credentials remote mock with controllable refusal behaviour.
 * @param initial - references pre-configured in the store.
 * @returns the API, the backing store, call records, and behaviour switches.
 */
export function makeCredentials(initial = {}) {
  const store = new Map(Object.entries(initial))
  const calls = { set: [], unset: [], describe: [] }
  const behavior = { setOk: true, unsetOk: true, confirmSet: true, confirmUnset: true }
  const api = {
    describe: async (names) => {
      calls.describe.push([...names])
      const value = {}
      for (const name of names) {
        value[name] = { configured: store.has(name), writable: true }
      }
      return { ok: true, value }
    },
    set: async (ref, value) => {
      calls.set.push([ref, value])
      if (!behavior.setOk) {
        return { ok: false, error: { code: 'credential/rejected', message: 'provider refused: stored document no longer parses' } }
      }
      if (behavior.confirmSet) store.set(ref, value)
      return { ok: true, value: undefined }
    },
    unset: async (ref) => {
      calls.unset.push(ref)
      if (!behavior.unsetOk) {
        return { ok: false, error: { code: 'credential/rejected', message: 'reference not found' } }
      }
      if (behavior.confirmUnset) store.delete(ref)
      return { ok: true, value: undefined }
    },
  }
  return { api, store, calls, behavior }
}

/** Build a snapshot store mock. */
export function makeSnapshotStore(initial) {
  let snapshot = initial
  const subs = new Set()
  return {
    set(next) {
      snapshot = next
      for (const callback of [...subs]) callback(snapshot)
    },
    get() { return snapshot },
    subscribe(callback) {
      subs.add(callback)
      return () => subs.delete(callback)
    },
  }
}

/** Cached client module descriptor (client.js executes once per process). */
let cachedDescriptor = null

/**
 * Bare React double used when a test does not mount components: elements
 * collapse to null and state hooks never move. Existing controller tests
 * predate component rendering and rely on this shape.
 */
const BARE_REACT_DOUBLE = {
  createElement: () => null,
  useState: () => [false, () => {}],
  useEffect: () => {},
  useRef: () => ({ current: null }),
}

/** The React implementation the client module's facade currently delegates to. */
let activeReact = BARE_REACT_DOUBLE

/**
 * Swap the React implementation the loaded client module sees. Tests mount
 * components through `mountComponent` (which installs its own harness); the
 * default restores the bare double afterwards.
 * @param impl - the replacement implementation, or null to restore the bare double.
 */
export function setReactModule(impl) {
  activeReact = impl ?? BARE_REACT_DOUBLE
}

/** Stable primitive-component mocks: inspectable nodes, never expanded. */
const PRIMITIVE_MOCKS = Object.fromEntries([
  'Button',
  'IconChevronDownOutlineRegular',
  'Menu',
  'SettingsForm',
  'SettingsSecretField',
  'SettingsValueField',
].map((name) => {
  const component = () => null
  component.displayName = name
  component.__primitive = true
  return [name, component]
}))

/**
 * Mount a component function against a minimal hook harness and return an
 * inspectable element tree. Function-typed nodes that are not primitive mocks
 * are expanded in document order; primitive mocks stay as nodes. Hook state
 * is keyed by each component's position path, so components keep their own
 * state even when the tree shape changes between renders (e.g. a section
 * appears after an async load) — a flat slot sequence would desynchronise.
 * @param component - the component function to render.
 * @param props - its props.
 * @returns `{tree, rerender}`; `tree` reflects the latest render.
 */
export function mountComponent(component, props) {
  const stateSlots = new Map()
  const refSlots = new Map()
  let currentKey = 'root'
  let cursor = 0
  let committed = false
  let pendingEffects = []
  let tree = null

  function render() {
    cursor = 0
    const previous = activeReact
    activeReact = IMPL
    try {
      tree = expand(component(props), 'root')
    } finally {
      activeReact = previous
    }
  }

  function expand(node, key) {
    if (node === null || node === undefined || typeof node !== 'object') return node
    const children = (node.children ?? []).map((child, index) => expand(child, `${key}/${index}`))
    if (typeof node.type === 'function' && !node.type.__primitive) {
      const outerKey = currentKey
      const outerCursor = cursor
      currentKey = key
      cursor = 0
      try {
        return expand(node.type({ ...node.props, children }), key)
      } finally {
        currentKey = outerKey
        cursor = outerCursor
      }
    }
    return { type: node.type, props: node.props, children }
  }

  const IMPL = {
    createElement(type, p, ...children) {
      return { type, props: p ?? {}, children: children.flat(Infinity) }
    },
    useState(initial) {
      const id = `${currentKey}#${cursor++}`
      if (!stateSlots.has(id)) stateSlots.set(id, { value: typeof initial === 'function' ? initial() : initial })
      const slot = stateSlots.get(id)
      return [slot.value, (next) => {
        slot.value = typeof next === 'function' ? next(slot.value) : next
        render()
      }]
    },
    useEffect(fn) {
      if (!committed) pendingEffects.push(fn)
    },
    useRef(initial) {
      const id = `${currentKey}#${cursor++}`
      if (!refSlots.has(id)) refSlots.set(id, { ref: { current: initial } })
      return refSlots.get(id).ref
    },
  }

  render()
  committed = true
  const effects = pendingEffects
  pendingEffects = []
  for (const fn of effects) fn()
  return {
    get tree() { return tree },
    rerender: render,
  }
}

/**
 * Walk an element tree depth-first, yielding object nodes only.
 * @param node - the tree root.
 * @yields each element node.
 */
export function* walkNodes(node) {
  if (node === null || node === undefined || typeof node !== 'object') return
  yield node
  for (const child of node.children ?? []) yield* walkNodes(child)
}

/**
 * Find the first node matching a predicate.
 * @param tree - the tree root.
 * @param predicate - the matcher.
 * @returns the node, or undefined.
 */
export function findNode(tree, predicate) {
  for (const node of walkNodes(tree)) if (predicate(node)) return node
  return undefined
}

/**
 * Concatenate all descendant text of a node (mock primitives contribute
 * nothing: their subtrees are not expanded). Subtrees marked `hidden` are
 * skipped — they model collapsed disclosures/panels a user cannot read.
 * @param node - any tree node or raw value.
 * @returns the collected text.
 */
export function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node !== 'object') return String(node)
  if (node.props?.hidden === true) return ''
  return (node.children ?? []).map(textOf).join('')
}

/**
 * Wrap raw bridge-namespace handlers with call recording: each entry records
 * `{name, args}` before delegating.
 * @param handlers - name-to-handler map (`status`, `sessions`, ...).
 * @returns `{face, calls}`.
 */
export function makeBridgeFace(handlers) {
  const calls = []
  const face = {}
  for (const [name, handler] of Object.entries(handlers)) {
    face[name] = async (...args) => {
      calls.push({ name, args })
      return handler(...args)
    }
  }
  return { face, calls }
}

/**
 * Load the bundle's client module through a fake module loader and mocked
 * require, returning the module (inject/apply) and the mocks it captured.
 * @param scope - settings scope the controller binds.
 * @param credentials - credentials remote mock.
 * @param options - `{bridgeFace}` serves it as the cordis service
 *   `remote.avsToolkit` (resolved through `ctx.get`) when `$mount`
 *   runs; `{mountFails: true}` makes `$mount` reject. Remote namespaces are
 *   never own properties of the remote object — the registry mirrors that.
 * @returns the module plus recorded registrations and handles.
 */
export async function loadClientModule(scope, credentials, options = {}) {
  if (cachedDescriptor === null) {
    globalThis.window = {
      __ModuleLoader__: {
        load: (candidate) => { cachedDescriptor = candidate },
      },
    }
    await import('../src/client.js')
  }
  const descriptor = cachedDescriptor
  const stores = []
  const registered = []
  const injections = []
  const components = new Map()
  const mounts = []
  const handlers = new Map()
  const dictionaries = new Map()
  const effectDisposers = []
  const fakeRequire = (id) => {
    if (id === 'react') {
      // A stable facade: the module captured it once, so hook calls delegate
      // to whichever implementation is active when they run.
      return {
        createElement: (...args) => activeReact.createElement(...args),
        useState: (...args) => activeReact.useState(...args),
        useEffect: (...args) => activeReact.useEffect(...args),
        useRef: (...args) => activeReact.useRef(...args),
      }
    }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') {
      return {
        ...PRIMITIVE_MOCKS,
        SettingsFormModel: FakeSettingsFormModel,
        settingsNumberField: (name) => ({ name, kind: 'number' }),
        settingsTextField: (name) => ({ name, kind: 'text' }),
      }
    }
    if (id === '@deepseek-ai/dsh-client-store') {
      return {
        createSnapshotStore: (initial) => {
          const store = makeSnapshotStore(initial)
          stores.push(store)
          return store
        },
      }
    }
    throw new Error(`unexpected require: ${id}`)
  }
  const module = descriptor.factory(fakeRequire)
  // Cordis-style service registry: namespaces are services keyed
  // `remote.<ns>`, resolved through ctx.get, never own properties of remote.
  const services = new Map()
  const remote = {
    credentials: credentials.api,
    $on: (event, callback) => {
      handlers.set(event, callback)
      return () => handlers.delete(event)
    },
  }
  remote.$mount = async (contribution) => {
    mounts.push(contribution)
    if (options.mountFails === true) throw new Error('remotes: package already registered')
    if (options.bridgeFace !== undefined) services.set('remote.avsToolkit', options.bridgeFace)
  }
  const ctx = {
    locale: {
      register: (ns, dicts) => { dictionaries.set(ns, dicts) },
      bind: (ns) => (key, params) => {
        // Registered payloads are locale-keyed (`{ en: {...} }`); tests bind
        // against the English table, falling back to the raw key.
        const table = dictionaries.get(ns)?.en ?? {}
        let text = table[key] ?? key
        if (params !== null && typeof params === 'object') {
          for (const [name, value] of Object.entries(params)) text = text.split(`{${name}}`).join(String(value))
        }
        return text
      },
    },
    configForms: {
      get: () => scope,
      whileServed: (_names, fn) => fn(),
    },
    slots: {
      inject: (slot, fn) => {
        const before = registered.length
        const result = fn()
        for (const desc of registered.slice(before)) injections.push({ slot, desc, component: components.get(desc) })
        return result
      },
      register: (desc, component) => {
        registered.push(desc)
        components.set(desc, component)
        return {}
      },
    },
    remote,
    /** Cordis-style scoped service lookup: undefined while no fiber provides the key. */
    get: (name) => services.get(name),
    effect(fn) {
      const dispose = fn()
      effectDisposers.push(dispose)
      return dispose
    },
    on: () => {},
  }
  module.apply(ctx)
  const desc = registered.find((entry) => entry.key === '@lokkie-s-org/dsh-avs-toolkit')
  return {
    module,
    descriptor,
    ctx,
    face: desc.inject(),
    store: stores.at(-1),
    /** The bridge controller's store: apply() creates it before the form controller. */
    bridgeStore: stores[0],
    stores,
    injections,
    mounts,
    /** The cordis-style service registry backing ctx.get (namespaces live here). */
    services,
    dictionaries,
    handlers,
    effectDisposers,
  }
}