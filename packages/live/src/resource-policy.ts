import type { ResourcePolicy } from "@sunglint/ui/host"

export interface LiveResourceOptions {
  /** Origins the content may load from, such as `https://images.example.com`. */
  readonly origins?: readonly string[]
  readonly openLink?: (href: string) => void
  /** Called once per refused source. */
  readonly onRefused?: (source: string) => void
}

const local = new Set(["data:", "blob:"])

/**
 * Generated content brings its own bytes or names an origin the host agreed to. A plain path is refused, because it
 * reads a file on the desktop and sends a request with the user's cookies on the web.
 */
export function createLiveResourcePolicy({ origins = [], openLink, onRefused }: LiveResourceOptions): ResourcePolicy {
  const allowed = new Set(origins.map(origin => new URL(origin).origin))
  const refused = new Set<string>()

  function allowsAddress(address: string): boolean {
    let url: URL
    try { url = new URL(address) } catch { return false }
    // Schemes such as `file:` have the opaque origin "null", which no host can have listed.
    return local.has(url.protocol) || (url.origin !== "null" && allowed.has(url.origin))
  }

  return {
    openLink,
    allows(source) {
      const address = typeof source === "string" ? source : source instanceof URL ? source.href : undefined
      if (address === undefined) return source instanceof Blob || source instanceof ArrayBuffer || ArrayBuffer.isView(source)
      if (allowsAddress(address)) return true
      if (!refused.has(address)) {
        refused.add(address)
        onRefused?.(address)
      }
      return false
    },
  }
}
