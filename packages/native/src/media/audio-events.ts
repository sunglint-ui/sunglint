export interface AudioEventSource<Events> {
  /** Subscribe to future deliveries. The returned function removes the listener. */
  on<Name extends keyof Events>(name: Name, listener: (event: Events[Name]) => void): () => void
}

export function createAudioEvents<Events>() {
  const listeners = new Map<keyof Events, Set<(event: unknown) => void>>()
  let disposed = false

  function on<Name extends keyof Events>(name: Name, listener: (event: Events[Name]) => void): () => void {
    if (disposed) return () => {}
    const handle = (event: unknown) => listener(event as Events[Name])
    let handlers = listeners.get(name)
    if (!handlers) {
      handlers = new Set()
      listeners.set(name, handlers)
    }
    handlers.add(handle)
    return () => {
      if (handlers.delete(handle) && !handlers.size) listeners.delete(name)
    }
  }

  function emit<Name extends keyof Events>(name: Name, event: Events[Name]): void {
    const handlers = listeners.get(name)
    if (!handlers) return
    for (const handle of [...handlers]) {
      if (disposed) break
      if (handlers.has(handle)) {
        try { handle(event) } catch (error) {
          queueMicrotask(() => { throw error })
        }
      }
    }
  }

  function post<Name extends keyof Events>(name: Name, event: Events[Name]): void {
    queueMicrotask(() => emit(name, event))
  }

  function dispose(): void {
    disposed = true
    for (const handlers of listeners.values()) handlers.clear()
    listeners.clear()
  }

  return { on, emit, post, dispose, has: (name: keyof Events) => listeners.has(name) }
}
