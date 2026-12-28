import type { ClassValue, StyleVars } from "@sunglint/ui"
import {
  composeClassValues, preFoldStaticClassToken, TwClassToken, unpackClassValue,
} from "@sunglint/ui/internal/class-token"
import { readDarkMode, readViewportRange } from "@sunglint/ui/compiler-runtime"

export {
  mergeTwHostProps, twBox, TwBox, TwClassToken, twStyle, TwStyle, twTok,
  type CompiledClassToken, type TwChannel,
} from "@sunglint/ui/internal/class-token"

/** @internal Select the compiled branch for the current scene width and theme. */
export function readTwVariant(widths: readonly number[], dark: boolean): number {
  let branch = widths.length ? readViewportRange(widths) : 0
  if (dark && readDarkMode()) branch += widths.length + 1
  return branch
}

/** Compose ordered patches without reading either channel. Only the consuming view selects a channel. */
export function cn(...inputs: readonly ClassValue[]): ClassValue {
  return composeClassValues(inputs)
}

/**
 * Resolve a compiled Tailwind `ClassValue` (from `class`, `cn()`, or `cva()`) into plain host props
 * for either the container (`"box"`, default) or typography (`"text"`) channel.
 */
export function resolveClassProps(
  value: ClassValue,
  channel: "box" | "text" = "box",
  vars?: StyleVars,
): Record<string, unknown> {
  return unpackClassValue(value, channel === "text", vars)
}

type StringToBoolean<T> = T extends "true" | "false" ? boolean : T

export type ConfigSchema = Record<string, Record<string, ClassValue>>

type ConfigVariants<T extends ConfigSchema> = {
  [Variant in keyof T]?: StringToBoolean<keyof T[Variant]> | null | undefined
}

type ConfigVariantsMulti<T extends ConfigSchema> = {
  [Variant in keyof T]?:
    | StringToBoolean<keyof T[Variant]>
    | readonly StringToBoolean<keyof T[Variant]>[]
    | null
    | undefined
}

export interface CvaConfig<T extends ConfigSchema> {
  variants?: T
  compoundVariants?: readonly (ConfigVariantsMulti<T> & {
    class?: ClassValue
    className?: ClassValue
  })[]
  defaultVariants?: ConfigVariants<T>
}

export type CvaProps<T extends ConfigSchema> = ConfigVariants<T> & {
  class?: ClassValue
  className?: ClassValue
  /** Runtime custom CSS variables (`--*`) driving `var(--*)` utilities inside this `cva` recipe. */
  vars?: StyleVars
}

/** Extract typed variant props from a `cva(...)` function (compatible with `class-variance-authority`). */
export type VariantProps<Component extends (...args: any[]) => any> = Omit<
  NonNullable<Parameters<Component>[0]>,
  "class" | "className" | "vars"
>

function variantKey(value: unknown): string | undefined {
  if (typeof value === "boolean") return value ? "true" : "false"
  if (value === null || value === undefined) return undefined
  return String(value)
}

class CompiledCompoundCheck {
  readonly name: string
  readonly expected: string | undefined
  readonly list: readonly string[] | undefined

  constructor(name: string, expected: string | undefined, list: readonly string[] | undefined) {
    this.name = name
    this.expected = expected
    this.list = list
  }
}

class CompiledCompound {
  readonly checks: readonly CompiledCompoundCheck[]
  readonly classValue: ClassValue | undefined
  readonly classNameValue: ClassValue | undefined

  constructor(
    checks: readonly CompiledCompoundCheck[],
    classValue: ClassValue | undefined,
    classNameValue: ClassValue | undefined,
  ) {
    this.checks = checks
    this.classValue = classValue
    this.classNameValue = classNameValue
  }
}

/**
 * Class Variance Authority (`cva`) for Sunglint.
 * All base, variant, and compoundVariant class strings are compiled at build time into dual-channel
 * `CompiledClassToken` objects (`box` + `text`) and merged with zero runtime CSS parsing.
 */
export function cva<T extends ConfigSchema = Record<never, never>>(
  base?: ClassValue,
  config?: CvaConfig<T>,
): (props?: CvaProps<T>) => ClassValue {
  const variants = config?.variants
  const defaults = config?.defaultVariants
  const variantNames = variants ? Object.keys(variants) : undefined
  const variantTables = variantNames && variants ? variantNames.map(name => variants[name]) : undefined
  const defaultValues = variantNames && defaults ? variantNames.map(name => defaults[name]) : undefined

  let compounds: CompiledCompound[] | undefined
  if (config?.compoundVariants && config.compoundVariants.length > 0) {
    compounds = []
    for (let i = 0; i < config.compoundVariants.length; i++) {
      const raw = config.compoundVariants[i]
      const checks: CompiledCompoundCheck[] = []
      const keys = Object.keys(raw)
      for (let j = 0; j < keys.length; j++) {
        const key = keys[j]
        if (key === "class" || key === "className" || key === "vars") continue
        const expected = (raw as Record<string, unknown>)[key]
        if (Array.isArray(expected)) {
          const list: string[] = []
          for (let k = 0; k < expected.length; k++) {
            const vk = variantKey(expected[k])
            if (vk !== undefined) list.push(vk)
          }
          checks.push(new CompiledCompoundCheck(key, undefined, list))
        } else {
          checks.push(new CompiledCompoundCheck(key, variantKey(expected), undefined))
        }
      }
      if (checks.length > 0) {
        compounds.push(new CompiledCompound(checks, raw.class, raw.className))
      }
    }
    if (compounds.length === 0) compounds = undefined
  }

  // Bounded cache of canonical variant-combination tokens (no per-call vars/class/className overrides).
  const variantCache = new Map<string, ClassValue>()
  const variantCount = variantNames ? variantNames.length : 0

  function resolveVariantToken(props: CvaProps<T> | undefined): ClassValue {
    const record = props as Record<string, unknown> | undefined
    if (variantCount === 0) return base
    let cacheKey = ""
    let resolved: Record<string, string | undefined> | undefined
    let parts: ClassValue[] | undefined

    if (variantCount === 1) {
      const raw = record !== undefined ? record[variantNames![0]] : undefined
      const key = variantKey(raw === undefined ? defaultValues?.[0] : raw)
      cacheKey = key ?? "\x01"
      const cached = variantCache.get(cacheKey)
      if (cached !== undefined || variantCache.has(cacheKey)) return cached
      parts = []
      if (base) parts.push(base)
      if (compounds) resolved = { [variantNames![0]]: key }
      if (key !== undefined) {
        const entry = variantTables![0][key]
        if (entry) parts.push(entry)
      }
    } else {
      const selectedKeys: (string | undefined)[] = new Array(variantCount)
      for (let i = 0; i < variantCount; i++) {
        const name = variantNames![i]
        const raw = record !== undefined ? record[name] : undefined
        const key = variantKey(raw === undefined ? defaultValues?.[i] : raw)
        selectedKeys[i] = key
        cacheKey += (i > 0 ? "\x00" : "") + (key ?? "\x01")
      }
      const cached = variantCache.get(cacheKey)
      if (cached !== undefined || variantCache.has(cacheKey)) return cached
      parts = []
      if (base) parts.push(base)
      if (compounds) resolved = {}
      for (let i = 0; i < variantCount; i++) {
        const key = selectedKeys[i]
        if (resolved !== undefined) resolved[variantNames![i]] = key
        if (key !== undefined) {
          const entry = variantTables![i][key]
          if (entry) parts.push(entry)
        }
      }
    }

    if (compounds && resolved) {
      for (let i = 0; i < compounds.length; i++) {
        const compound = compounds[i]
        let matched = true
        for (let j = 0; j < compound.checks.length; j++) {
          const check = compound.checks[j]
          const actual = resolved[check.name]
          if (check.list !== undefined) {
            if (actual === undefined || !check.list.includes(actual)) {
              matched = false
              break
            }
          } else if (check.expected !== actual) {
            matched = false
            break
          }
        }
        if (matched) {
          if (compound.classValue) parts.push(compound.classValue)
          if (compound.classNameValue) parts.push(compound.classNameValue)
        }
      }
    }

    const token = preFoldStaticClassToken(composeClassValues(parts))
    if (variantCache.size < 512) variantCache.set(cacheKey, token)
    return token
  }

  return (props?: CvaProps<T>): ClassValue => {
    const baseToken = resolveVariantToken(props)
    if (!props) return baseToken
    const { vars, class: value, className } = props
    if (!vars && !value && !className) return baseToken
    const parts: ClassValue[] = []
    if (baseToken) parts.push(baseToken)
    if (vars) {
      const channel = { vars }
      parts.push(new TwClassToken(channel, channel, undefined))
    }
    if (value) parts.push(value)
    if (className) parts.push(className)
    return composeClassValues(parts)
  }
}
