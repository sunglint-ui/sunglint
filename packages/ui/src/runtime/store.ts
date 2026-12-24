import { batch, createMemo, KeyedSources, observe, signal, untracked, type Accessor } from "./reactive"

export type StoreUpdate<State> = Partial<State> | ((state: State) => Partial<State>)

export interface Store<State extends object> {
  getState(): State
  setState(update: StoreUpdate<State>): void
  subscribe(listener: (state: State, previous: State) => void): () => void
}

type Initializer<State extends object> = (set: Store<State>["setState"], get: Store<State>["getState"]) => State

type Field = string | symbol
const fieldReaders = new WeakMap<object, { snapshot: () => object; field: (key: Field) => unknown }>()

/** Observe an entire snapshot, a single top-level field, or a projection of the real snapshot. */
export function useStore<State extends object>(store: Store<State>): Accessor<State>
export function useStore<State extends object, Key extends keyof State>(store: Store<State>, key: Key): Accessor<State[Key]>
export function useStore<State extends object, Selected>(store: Store<State>, select: (state: State) => Selected): Accessor<Selected>
export function useStore<State extends object, Selected>(store: Store<State>, select?: keyof State | ((state: State) => Selected)): Accessor<unknown> {
  if (select == null) return createMemo(() => store.getState())
  if (typeof select === "function") return createMemo(() => select(store.getState()))
  const key = typeof select === "symbol" ? select : String(select)
  const readers = fieldReaders.get(store)
  if (!readers) return createMemo(() => store.getState()[select])
  return createMemo(() => {
    const get = store.getState
    return get === readers.snapshot ? readers.field(key) : get.call(store)[select]
  })
}

function assignOwn(target: Record<PropertyKey, unknown>, source: Record<PropertyKey, unknown>): void {
  if (Object.hasOwn(source, "__proto__")) {
    for (const key of Reflect.ownKeys(source)) {
      Object.defineProperty(target, key, { value: source[key], writable: true, enumerable: true, configurable: true })
    }
  } else {
    Object.assign(target, source)
  }
}

/** An external store with shallow updates and reactive reads. */
export function createStore<State extends object>(initial: State | Initializer<State>): Store<State> {
  let state: State | undefined
  let shared = true
  let fromStore = false
  let writing: State | undefined
  let revision = 0
  const snapshots = signal(revision)
  const fields = new KeyedSources<Field, unknown>()

  function current(): State {
    if (!state) throw new Error("Read the store after initialization.")
    // A getter or nested write can request the current state while an outer write is staging its patch.
    // Keep the outer write's private base isolated before handing out or updating that snapshot.
    if (state === writing) state = { ...state }
    return state
  }

  function getState(): State {
    snapshots.get()
    const value = current()
    shared = true
    return value
  }

  function setState(update: StoreUpdate<State>): void {
    const previous = typeof update === "function" ? untracked(getState) : current()
    const reuse = !shared
    const plainBase = fromStore
    const parent = writing
    const before = revision
    let writtenKeys: Field[] | undefined
    if (reuse) writing = previous
    try {
      const patch = typeof update === "function" ? update(previous) : update
      if (Object.is(patch, previous)) return
      const keys = Reflect.ownKeys(patch)
      const changed = keys.some(key => {
        const value = Object.getOwnPropertyDescriptor(patch, key)
        if (!value?.enumerable) return false
        const old = Object.getOwnPropertyDescriptor(previous, key)
        return !old?.enumerable || !Object.hasOwn(old, "value") || !Object.hasOwn(value, "value") || !Object.is(value.value, old.value)
      })
      if (!changed) return
      if (plainBase) {
        // Stage all patch getters once; store-owned snapshots are plain own-data objects so only written keys can change.
        const written = { ...patch } as Record<PropertyKey, unknown>
        if (keys.length < fields.size) {
          const own = Reflect.ownKeys(written)
          if (own.length < fields.size) writtenKeys = own
        }
        if (reuse) {
          assignOwn(previous as Record<PropertyKey, unknown>, written)
          state = previous
        } else {
          state = { ...previous, ...written } as State
        }
      } else {
        // First write from an external initial object preserves spread evaluation order and drops inherited/non-enumerable keys.
        state = { ...previous, ...patch }
        fromStore = true
      }
      shared = false
    } finally {
      writing = parent
    }
    if (!fields.size) { snapshots.set(++revision); return }
    batch(() => {
      const reentered = revision !== before
      snapshots.set(++revision)
      // A re-entrant write or the initial external spread may have changed keys outside the patch.
      if (writtenKeys && !reentered) {
        for (const key of writtenKeys) fields.update(key, readField, revision)
        fields.flushPending(readField, revision)
      } else fields.updateAll(readField, revision)
    })
  }

  state = typeof initial === "function" ? (initial as Initializer<State>)(setState, getState) : initial
  const store: Store<State> = {
    getState, setState,
    subscribe(listener) {
      let previous = untracked(getState)
      return observe(() => {
        const next = getState()
        if (Object.is(next, previous)) return
        const before = previous
        previous = next
        untracked(() => listener(next, before))
      })
    },
  }
  function readField(key: Field): unknown { return state![key as keyof State] }
  fieldReaders.set(store, {
    snapshot: getState,
    field(key) {
      // Inherited accessors can derive their result from any property on their receiver.
      if (key in Object.prototype) return getState()[key as keyof State]
      // Spreading a getter converts it to a data property, even when its value compares equal.
      return fields.read(key, readField, revision, shared ? snapshots.get : undefined)
    },
  })
  return store
}
