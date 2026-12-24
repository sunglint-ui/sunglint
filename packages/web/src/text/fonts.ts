import type { FontRequest } from "./metrics"

export function createFontRequester(fonts: FontFaceSet): FontRequest {
  const pending = new Set<string>()
  return (font, text) => {
    if (!text) return
    const key = JSON.stringify([font, text])
    if (pending.has(key) || fonts.check(font, text)) return
    pending.add(key)
    // The browser paints with the fallback stack until the registered faces load.
    void fonts.load(font, text).catch(() => {}).finally(() => pending.delete(key))
  }
}
