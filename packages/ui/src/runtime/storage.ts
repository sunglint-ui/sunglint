import { createContext, useContext } from "./context"
import { signal, untracked, type Signal, type SignalTuple } from "./reactive"

export type StorageValue = null | boolean | number | string | readonly StorageValue[] |
  { readonly [key: string]: StorageValue }

export interface StorageOptions<T> {
  validate?(value: unknown): value is T
}

export interface SceneStorageOptions<T> extends StorageOptions<T> {
  /** Defaults to the current window or canvas. */
  sceneId?: string
}

export interface StorageBackend {
  read(key: string): string | null
  write(key: string, value: string): void
}

function serialize(value: StorageValue): string {
  return JSON.stringify(value, (_, part: unknown) => {
    if (part === null || typeof part === "boolean" || typeof part === "string" ||
        typeof part === "number" && Number.isFinite(part) || Array.isArray(part)) return part
    if (typeof part === "object") {
      const prototype = Object.getPrototypeOf(part)
      if (prototype === Object.prototype || prototype === null) return part
    }
    throw new TypeError("Storage values must be JSON data with finite numbers.")
  })
}

function matchesDefault<T extends StorageValue>(value: unknown, initial: T): value is T {
  if (initial === null || value === null) return value === initial
  return typeof value === typeof initial && Array.isArray(value) === Array.isArray(initial)
}

export class StateStorage {
  private readonly entries = new Map<string, Signal<StorageValue>>()

  constructor(private readonly backend: StorageBackend) {}

  app<T extends StorageValue>(key: string, initial: T, options?: StorageOptions<T>): Signal<T> {
    return this.entry(null, key, initial, options)
  }

  scene<T extends StorageValue>(id: string, key: string, initial: T, options?: StorageOptions<T>): Signal<T> {
    if (!id) throw new Error("Scene storage requires a stable scene ID.")
    return this.entry(id, key, initial, options)
  }

  private entry<T extends StorageValue>(
    scene: string | null, key: string, initial: T, options?: StorageOptions<T>,
  ): Signal<T> {
    if (!key) throw new Error("Storage requires a non-empty key.")
    const address = JSON.stringify([scene, key])
    const existing = this.entries.get(address)
    if (existing) {
      const current = untracked(existing.get)
      if (!(options?.validate ? options.validate(current) : matchesDefault(current, initial))) {
        throw new TypeError(`Incompatible declarations for storage key "${key}".`)
      }
      return existing as Signal<T>
    }

    const accepts = (value: unknown): value is T =>
      options?.validate ? options.validate(value) : matchesDefault(value, initial)
    if (!accepts(initial)) throw new TypeError(`Invalid default for storage key "${key}".`)
    serialize(initial)
    const raw = this.backend.read(address)
    let current = initial
    let stored: string | undefined
    if (raw !== null) {
      try {
        const value: unknown = JSON.parse(raw)
        if (accepts(value)) {
          current = value
          stored = serialize(value)
        }
      } catch {
        // An unreadable value uses the caller's default until the key is written.
      }
    }
    const state = signal(current)
    const entry: Signal<T> = {
      get: state.get,
      set: value => {
        if (!accepts(value)) throw new TypeError(`Invalid value for storage key "${key}".`)
        const encoded = serialize(value)
        if (encoded !== stored) {
          this.backend.write(address, encoded)
          stored = encoded
        }
        state.set(value)
      },
    }
    this.entries.set(address, entry)
    return entry
  }
}

export const StorageContext = createContext<{ storage: StateStorage; sceneId?: string } | undefined>(undefined)

/** Expose a storage-backed signal as a `[get, set]` pair that reads and writes like `createSignal`. */
function tupleOf<T>(state: Signal<T>): SignalTuple<T> {
  const set = (next: T | ((prev: T) => T)): T => {
    const value = typeof next === "function" ? (next as (prev: T) => T)(untracked(state.get)) : next
    state.set(value)
    return value
  }
  return [() => state.get(), set as SignalTuple<T>[1]]
}

/** Share a persistent setting across the application's windows and views. */
export function useAppStorage(key: string, initial: string): SignalTuple<string>
export function useAppStorage(key: string, initial: number): SignalTuple<number>
export function useAppStorage(key: string, initial: boolean): SignalTuple<boolean>
export function useAppStorage<T extends StorageValue>(key: string, initial: T, options?: StorageOptions<T>): SignalTuple<T>
export function useAppStorage<T extends StorageValue>(key: string, initial: T, options?: StorageOptions<T>): SignalTuple<T> {
  const { storage } = useStorage()
  return tupleOf(storage.app(key, initial, options))
}

type SceneScope = { sceneId?: string; validate?: undefined }

/** Restore UI state for the current scene, or for an explicitly named scene. */
export function useSceneStorage(key: string, initial: string, options?: SceneScope): SignalTuple<string>
export function useSceneStorage(key: string, initial: number, options?: SceneScope): SignalTuple<number>
export function useSceneStorage(key: string, initial: boolean, options?: SceneScope): SignalTuple<boolean>
export function useSceneStorage<T extends StorageValue>(key: string, initial: T, options?: SceneStorageOptions<T>): SignalTuple<T>
export function useSceneStorage<T extends StorageValue>(key: string, initial: T, options?: SceneStorageOptions<T>): SignalTuple<T> {
  const { storage, sceneId } = useStorage()
  const id = options?.sceneId ?? sceneId ?? ""
  return tupleOf(storage.scene(id, key, initial, options))
}

function useStorage() {
  const context = useContext(StorageContext)
  if (!context) throw new Error("Use storage hooks inside a Sunglint application or mounted canvas.")
  return context
}
