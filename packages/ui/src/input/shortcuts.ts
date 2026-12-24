import type { ReadonlySignal } from "../runtime/reactive"
import { graphemeEnds } from "../text/editor-layout"
import type { KeyInputEvent } from "./events"

export interface ShortcutContext {
  readonly event: KeyInputEvent
  readonly inTextInput: boolean
  readonly inModal: boolean
}

export interface Shortcut<Context extends ShortcutContext = ShortcutContext> {
  /** A logical key such as "k", "Tab", or "F2". Letter case is ignored. */
  readonly key: string
  /** Command on Apple hosts and Ctrl on other hosts. */
  readonly primary?: boolean
  readonly ctrl?: boolean
  readonly meta?: boolean
  readonly alt?: boolean
  readonly shift?: boolean
  /** Permit command keys while an editor or terminal has focus. Typing stays with the text input. */
  readonly allowInTextInput?: boolean
  readonly allowInModal?: boolean
  /** Invoke the handler on repeat keydowns as well as the initial press. */
  readonly repeat?: boolean
  when?(context: Context): boolean
  onTrigger(context: Context): void | Promise<void>
}

export type ShortcutSource<Context extends ShortcutContext = ShortcutContext> =
  readonly Shortcut<Context>[] | ReadonlySignal<readonly Shortcut<Context>[]>

export function readShortcuts<Context extends ShortcutContext>(source?: ShortcutSource<Context>): readonly Shortcut<Context>[] {
  if (!source) return []
  return "get" in source ? source.get() : source
}

export function dispatchShortcuts<Context extends ShortcutContext>(
  source: ShortcutSource<Context> | undefined, context: Context, primary: "ctrl" | "meta", fail: (error: unknown) => void,
): boolean {
  const { event, inTextInput, inModal } = context
  if (event.defaultPrevented || !source) return false
  const key = event.key.toLowerCase()
  for (const shortcut of readShortcuts(source)) {
    const ctrl = (shortcut.primary === true && primary === "ctrl") || shortcut.ctrl === true
    const meta = (shortcut.primary === true && primary === "meta") || shortcut.meta === true
    if (shortcut.key.toLowerCase() !== key || ctrl !== event.ctrlKey || meta !== event.metaKey ||
        (shortcut.alt === true) !== event.altKey || (shortcut.shift === true) !== event.shiftKey) continue
    if (inTextInput) {
      if (!shortcut.allowInTextInput) continue
      const command = (primary === "meta" && event.metaKey) || (event.ctrlKey && !event.altKey)
      if (!command && graphemeEnds(event.key).length === 2) continue
    }
    if ((inModal && !shortcut.allowInModal) || shortcut.when?.(context) === false) continue
    event.preventDefault()
    if (!event.repeat || shortcut.repeat) void shortcut.onTrigger(context)?.catch(fail)
    return true
  }
  return false
}
