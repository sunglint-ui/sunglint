import { StateStorage } from "@sunglint/ui/host"

const stores = new WeakMap<Window, Map<string, StateStorage>>()

export function createWebStorage(host: Window | null, id: string): StateStorage {
  const existing = host && stores.get(host)?.get(id)
  if (existing) return existing
  const prefix = `sunglint:${JSON.stringify(id)}:`
  const storage = new StateStorage({
    read(key) {
      try { return host?.localStorage.getItem(prefix + key) ?? null } catch { return null }
    },
    write(key, value) {
      try { host?.localStorage.setItem(prefix + key, value) } catch {
        // Settings still work for the current mount if browser storage is unavailable.
      }
    },
  })
  if (host) {
    let applications = stores.get(host)
    if (!applications) stores.set(host, applications = new Map())
    applications.set(id, storage)
  }
  return storage
}
