import type { Router } from "@sunglint/ui"

export function connectHashRouter<Path extends string>(router: Router<Path>, host: Window = window): () => void {
  return router.connect({
    read() {
      try {
        return decodeURI(host.location.hash.slice(1))
      } catch {
        return ""
      }
    },
    write(path, replace) {
      const hash = `#${encodeURI(path)}`
      if (host.location.hash === hash) return
      if (replace) host.history.replaceState(host.history.state, "", hash)
      else host.history.pushState(host.history.state, "", hash)
    },
    listen(onChange) {
      host.addEventListener("hashchange", onChange)
      host.addEventListener("popstate", onChange)
      return () => {
        host.removeEventListener("hashchange", onChange)
        host.removeEventListener("popstate", onChange)
      }
    },
  })
}
