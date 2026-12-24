import { mergeProps, type OverlayAnchor, type ReadonlySignal, type Shortcut, type ShortcutSource } from "@sunglint/ui"
import type { HostNode, OverlayNode } from "@sunglint/ui/host"
import type { AppMenuContext } from "./declarations"
import type { NativeWindow } from "./desktop"
import type { NativeShortcutContext } from "./window"

export type CommandHandler = (context: AppMenuContext) => void | Promise<void>

export interface CommandOptions {
  /** Prefer this handler when focus is inside the anchored view. */
  focusWithin?: OverlayAnchor
  when?(context: AppMenuContext): boolean
}

interface CommandSubscription {
  readonly window: NativeWindow | undefined
  readonly handler: CommandHandler
  readonly options?: CommandOptions
}

export function createCommands() {
  const subscriptions = new Map<string, Set<CommandSubscription>>()

  return {
    subscribe(command: string, subscription: CommandSubscription): () => void {
      let entries = subscriptions.get(command)
      if (!entries) subscriptions.set(command, entries = new Set())
      entries.add(subscription)
      return () => {
        entries.delete(subscription)
        if (!entries.size && subscriptions.get(command) === entries) subscriptions.delete(command)
      }
    },
    dispatch(command: string, context: AppMenuContext, focused?: HostNode): void | Promise<void> {
      const entries = subscriptions.get(command)
      if (!entries) return

      for (let node: HostNode | OverlayNode | undefined = focused; node; node = node.owner) {
        const anchor = node.kind === "host" ? node.registeredAnchor : undefined
        if (!anchor) continue
        for (const entry of entries) {
          if (entry.window === context.window && entry.options?.focusWithin === anchor &&
              entry.options.when?.(context) !== false) return entry.handler(context)
        }
      }

      if (context.window) {
        for (const entry of entries) {
          if (entry.window === context.window && !entry.options?.focusWithin &&
              entry.options?.when?.(context) !== false) return entry.handler(context)
        }
      }
      for (const entry of entries) {
        if (!entry.window && !entry.options?.focusWithin && entry.options?.when?.(context) !== false) return entry.handler(context)
      }
    },
  }
}

type CallbackShortcut = Shortcut<NativeShortcutContext>
export type NativeShortcut = (CallbackShortcut & { command?: never }) |
  (Omit<CallbackShortcut, "onTrigger"> & { command: string; onTrigger?: never })
export type NativeShortcutSource = readonly NativeShortcut[] | ReadonlySignal<readonly NativeShortcut[]>

/** Match command shortcuts using the same input rules as callback shortcuts. */
export function bindCommandShortcuts(source?: NativeShortcutSource): ShortcutSource<NativeShortcutContext> | undefined {
  if (!source) return
  const bind = (items: readonly NativeShortcut[]): readonly CallbackShortcut[] => items.map(item => {
    if (item.command === undefined) return item
    return mergeProps(item, { onTrigger: ({ app, window }: NativeShortcutContext) => app.dispatchCommand(item.command, window) })
  })
  if (!("get" in source)) return bind(source)

  let previous: readonly NativeShortcut[] | undefined
  let bound: readonly CallbackShortcut[] = []
  return { get() {
    const items = source.get()
    if (items !== previous) {
      bound = bind(items)
      previous = items
    }
    return bound
  } }
}
