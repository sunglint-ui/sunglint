/// <reference path="./raw-css.d.ts" />
import defaultCss from "tailwindcss/theme.css?raw"
import { createCompiler, type TailwindCompiler } from "./compiler.ts"
import { transformTailwind, type TransformTailwindOptions } from "./transform.ts"

export type { TailwindCompiler }

export interface PrepareTailwindOptions {
  /** The contents of the same app theme stylesheet used by the Vite plugin. */
  themeCss?: string
  rootFontSize?: number
}

let defaultCompiler: TailwindCompiler | undefined
let preparingDefault: Promise<TailwindCompiler> | undefined

/** Prepare the stock compiler once, on demand. A failed load can be retried. */
export function getDefaultTailwindCompiler(): Promise<TailwindCompiler> {
  return preparingDefault ??= createCompiler(defaultCss, "", 16).then(compiler => {
    defaultCompiler = compiler
    return compiler
  }).catch(error => {
    preparingDefault = undefined
    throw error
  })
}

/** @internal Read the stock compiler without starting preparation. */
export function getPreparedDefaultTailwindCompiler(): TailwindCompiler | undefined {
  return defaultCompiler
}

export function prepareTailwindCompiler({ themeCss = "", rootFontSize = 16 }: PrepareTailwindOptions = {}): Promise<TailwindCompiler> {
  return themeCss === "" && rootFontSize === 16
    ? getDefaultTailwindCompiler() : createCompiler(defaultCss, themeCss, rootFontSize)
}

export interface TransformTailwindTsxOptions extends TransformTailwindOptions {
  compiler?: TailwindCompiler
}

/** Lower Tailwind templates synchronously once the compiler for the current theme is ready. */
export function transformTailwindTsx(code: string, { compiler = defaultCompiler, ...options }: TransformTailwindTsxOptions = {}) {
  if (!compiler) throw new Error("Prepare Tailwind with await getDefaultTailwindCompiler(), or pass a compiler from await prepareTailwindCompiler().")
  return transformTailwind(code, compiler, options)?.source.toString()
}
