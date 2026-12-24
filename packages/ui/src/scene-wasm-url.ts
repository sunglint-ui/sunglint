/**
 * URL of the `sunglint-scene-core.wasm` asset shipped by `@sunglint/ui`.
 *
 * Bundlers emit the file only when they see this literal `new URL("…", import.meta.url)` expression.
 * The module sits one level below the package root in both `src/` and the published `dist/`, so one path serves both.
 */
export function packagedSceneWasmUrl(): { readonly href: string } | undefined {
  if (!("URL" in globalThis) || !(import.meta as { readonly url?: string }).url) return undefined
  // @ts-ignore `import.meta.url` is untyped in consumers without DOM or Node globals.
  return new URL("../wasm/sunglint-scene-core.wasm", import.meta.url)
}
