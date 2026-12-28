/**
 * Internal runtime helpers imported by the Sunglint TSX transform.
 * Application code should author TSX and import public APIs from `@sunglint/ui`.
 */
import { inlineTextFields } from "./host-primitives"
import { readPropsSnapshot } from "./runtime/reactive"
import { textFromChildren, type TextRun } from "./runtime/views"

export { textFromChildren }
export type { HostKind as FineHostKind } from "./host-primitives"
export { append, appendBefore, createComponent, insert } from "./runtime/fine-slots"
export {
  bindEffect, bindProp, bindSlot, bindStyle, createHost, createSpreadHost, createTwHost, instantiateTemplate as instantiate,
  setBorderEdge, setCornerRadius, setHostProp, setHostStyle, setPaddingEdges, setSlot, setStateStyle, textContentKeys,
} from "./runtime/host-props"
export { compileSubtreeTemplate as template, type CompiledSubtreeTemplate, type SubtreeTemplateNodeSpec } from "./runtime/soa-store"
export { enterUntracked, exitUntracked, mergeProps, selectKey } from "./runtime/reactive"
export { readViewportRange, readViewportWidth } from "./runtime/context"
export { readDarkMode } from "./runtime/theme-fields"

const keyOnly = new Set(["key"])
const overriddenContent = new Set(["key", "text", "children", "runs"])

/** Resolve each spread once without evaluating shadowed fields. The result belongs to this run. */
export function inlineTextRun(props: object, body?: string): TextRun {
  const run = readPropsSnapshot(props, body === undefined ? keyOnly : overriddenContent)
  const text = body ?? textFromChildren(run.text ?? run.children)
  delete run.children
  for (const key in run) {
    if (key !== "text" && !inlineTextFields.has(key)) {
      throw new TypeError(`Inline Text does not support "${key}". Put paragraph-wide properties on Paragraph.`)
    }
  }
  return Object.assign(run, { text })
}

type InlinePart = TextRun | string | number | boolean | null | undefined | InlinePart[]

/** Conditional spans, fragments and mapped spans can produce nested arrays or empty values. */
export function paragraphRuns(...parts: InlinePart[]): TextRun[] {
  const runs: TextRun[] = []
  function append(part: InlinePart): void {
    if (Array.isArray(part)) { for (const item of part) append(item) }
    else if (part != null && typeof part !== "boolean") {
      if (typeof part === "object" && typeof part.text === "string") runs.push(part)
      else runs.push({ text: textFromChildren(part) })
    }
  }
  for (const part of parts) append(part)
  return runs
}
