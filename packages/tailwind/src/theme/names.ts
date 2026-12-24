import type { Step, TailwindFamily } from "./colors"
import type { Role } from "./roles"

/**
 * The colour names of a family: `ScaleNames<"brand">` is `brand-50` to `brand-950`. An app with a custom family adds
 * its names to the paint vocabulary with one line:
 *
 *     declare module "@sunglint/ui" { interface ThemeColorNames extends ScaleNames<"brand"> {} }
 */
export type ScaleNames<Family extends string> = { readonly [Name in `${Family}-${Step}`]: true }

type ThemeNames = ScaleNames<TailwindFamily | "accent" | "base"> & { readonly [Name in Role | "white" | "black"]: true }

declare module "@sunglint/ui" {
  // Every Tailwind family step, the theme's accent and base aliases, the roles, white and black.
  interface ThemeColorNames extends ThemeNames {}
}
