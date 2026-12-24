import type {
  PrepareTailwindOptions,
  TailwindCompiler,
  TransformTailwindTsxOptions,
} from "@sunglint/tailwind/browser"

type BrowserTailwindModule = typeof import("@sunglint/tailwind/browser")

let loaded: BrowserTailwindModule | undefined
let loading: Promise<BrowserTailwindModule> | undefined

/** Dynamically load `@sunglint/tailwind/browser` on demand so non-Tailwind Live bundles avoid downloading Tailwind CSS. */
export function loadTailwindBrowser(): Promise<BrowserTailwindModule> {
  if (loaded) return Promise.resolve(loaded)
  return loading ??= import("@sunglint/tailwind/browser").then(
    mod => {
      loaded = mod
      return mod
    },
    error => {
      loading = undefined
      throw error
    },
  )
}

export async function prepareTailwindCompiler(options?: PrepareTailwindOptions): Promise<TailwindCompiler> {
  const mod = await loadTailwindBrowser()
  return mod.prepareTailwindCompiler(options)
}

export async function getDefaultTailwindCompiler(): Promise<TailwindCompiler> {
  const mod = await loadTailwindBrowser()
  return mod.getDefaultTailwindCompiler()
}

export function getPreparedDefaultTailwindCompiler(): TailwindCompiler | undefined {
  return loaded?.getPreparedDefaultTailwindCompiler()
}

export function transformTailwindTsxLoaded(code: string, options?: TransformTailwindTsxOptions): string | undefined {
  if (!loaded) {
    throw new Error("Tailwind compiler is not prepared yet. Call await createLiveRegistry() or await prepareTailwindCompiler() first.")
  }
  return loaded.transformTailwindTsx(code, options)
}
