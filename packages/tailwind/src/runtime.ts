import type { ClassValue, StyleVars } from "@sunglint/ui"
import { composeClassValues, unpackClassValue, type CompiledClassToken } from "@sunglint/ui/internal/class-token"
import { readDarkMode, readViewportRange } from "@sunglint/ui/compiler-runtime"

export { mergeTwHostProps, type CompiledClassToken, type TwChannel } from "@sunglint/ui/internal/class-token"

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

/**
 * Class Variance Authority (`cva`) for Sunglint.
 * All base, variant, and compoundVariant class strings are compiled at build time into dual-channel
 * `CompiledClassToken` objects (`box` + `text`) and merged with zero runtime CSS parsing.
 */
export function cva<T extends ConfigSchema = Record<never, never>>(
  base?: ClassValue,
  config?: CvaConfig<T>,
): (props?: CvaProps<T>) => ClassValue {
  return (props?: CvaProps<T>): ClassValue => {
    const parts: ClassValue[] = []
    if (base) parts.push(base)

    const variants = config?.variants
    const defaults = config?.defaultVariants
    const resolved: Record<string, unknown> = {}

    if (variants) {
      for (const name of Object.keys(variants)) {
        const raw = props && name in props ? (props as Record<string, unknown>)[name] : undefined
        const selected = raw === undefined ? defaults?.[name] : raw
        resolved[name] = selected
        const key = variantKey(selected)
        if (key !== undefined) {
          const entry = variants[name][key]
          if (entry) parts.push(entry)
        }
      }
    }

    if (config?.compoundVariants) {
      for (const compound of config.compoundVariants) {
        let matched = true
        let conditionCount = 0
        for (const key of Object.keys(compound)) {
          if (key === "class" || key === "className" || key === "vars") continue
          conditionCount++
          const expected = (compound as Record<string, unknown>)[key]
          const actual = resolved[key]
          if (Array.isArray(expected)) {
            if (!expected.some(item => variantKey(item) === variantKey(actual))) {
              matched = false
              break
            }
          } else if (variantKey(expected) !== variantKey(actual)) {
            matched = false
            break
          }
        }
        if (conditionCount > 0 && matched) {
          if (compound.class) parts.push(compound.class)
          if (compound.className) parts.push(compound.className)
        }
      }
    }

    if (props) {
      const { vars, class: value, className } = props
      if (vars) {
        const channel = { vars }
        const token: CompiledClassToken = { __sunglintTw: true, box: channel, text: channel }
        parts.push(token)
      }
      if (value) parts.push(value)
      if (className) parts.push(className)
    }
    return composeClassValues(parts)
  }
}
