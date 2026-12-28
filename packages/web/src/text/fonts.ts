import type { FontRequest } from "./metrics"

const maxReady = 1024

/**
 * Asks the page to load the faces that text needs. A page gives no event when a face is added or removed, so each task
 * looks at the faces once, and a change forgets which text was ready.
 */
export function createFontRequester(fonts: FontFaceSet): FontRequest {
  const pending = new Set<string>(), ready = new Set<string>()
  let faces: FontFace[] = [], states: FontFaceLoadStatus[] = []
  // No faces, nothing to load.
  let current = false, settled = true

  function look(): void {
    current = true
    queueMicrotask(() => { current = false })
    const next = [...fonts]
    if (next.length === faces.length && next.every((face, i) => face === faces[i] && face.status === states[i])) return
    faces = next
    states = next.map(face => face.status)
    settled = states.every(status => status === "loaded" || status === "error")
    ready.clear()
  }

  return (font, text) => {
    if (!text) return
    if (!current) look()
    if (settled) return
    const key = `${font.length}:${font}${text}`
    if (ready.has(key) || pending.has(key)) return
    if (fonts.check(font, text)) {
      if (ready.size >= maxReady) ready.clear()
      ready.add(key)
      return
    }
    pending.add(key)
    // The browser paints with the fallback stack until the registered faces load.
    void fonts.load(font, text).catch(() => {}).finally(() => pending.delete(key))
  }
}
