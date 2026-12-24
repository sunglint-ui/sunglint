import type { FileChange } from "./repository"

/**
 * What the content area shows. A file and its changes can be open side by side.
 *
 *   closed ──open──▶ passing ──open again, or edit──▶ kept
 *     ▲                 │                               │
 *     └──another opens, or close                 close ─┘
 *
 * At most one tab is passing. The next tab takes its place, so that looking through files leaves no trail of tabs.
 */
export type Tab = FileTab | ChangeTab

export interface FileTab {
  readonly kind: "file"
  readonly id: string
  readonly path: string
}

export interface ChangeTab {
  readonly kind: "change"
  readonly id: string
  readonly path: string
  readonly change: FileChange
  /** The commit that made the change, or `undefined` for changes that are not in a commit yet. */
  readonly commit?: { readonly hash: string; readonly parent: string | undefined }
}

export interface Tabs {
  readonly list: readonly Tab[]
  readonly active: string | undefined
  readonly passing: string | undefined
  /** Tabs that show formatted Markdown instead of its source. */
  readonly formatted: readonly string[]
}

export type TabsEvent =
  | { readonly type: "open"; readonly tab: Tab }
  | { readonly type: "keep"; readonly id: string }
  | { readonly type: "activate"; readonly id: string }
  | { readonly type: "close"; readonly id: string }
  | { readonly type: "format"; readonly id: string; readonly formatted: boolean }

export const noTabs: Tabs = { list: [], active: undefined, passing: undefined, formatted: [] }

export const fileTab = (path: string): FileTab => ({ kind: "file", id: `file:${path}`, path })

export const changeTab = (change: FileChange, commit?: ChangeTab["commit"]): ChangeTab =>
  ({ kind: "change", id: `${commit?.hash ?? "disk"}:${change.path}`, path: change.path, change, commit })

export function reduceTabs(tabs: Tabs, event: TabsEvent): Tabs {
  if (event.type === "open") return open(tabs, event.tab)
  const at = tabs.list.findIndex(tab => tab.id === event.id)
  if (at < 0) return tabs
  switch (event.type) {
    case "keep":
      return tabs.passing === event.id ? { ...tabs, passing: undefined } : tabs
    case "activate":
      return tabs.active === event.id ? tabs : { ...tabs, active: event.id }
    case "close": {
      const list = tabs.list.filter(tab => tab.id !== event.id)
      return {
        list,
        active: tabs.active === event.id ? (list[at] ?? list[at - 1])?.id : tabs.active,
        passing: tabs.passing === event.id ? undefined : tabs.passing,
        formatted: tabs.formatted.filter(id => id !== event.id),
      }
    }
    case "format": {
      const others = tabs.formatted.filter(id => id !== event.id)
      return { ...tabs, formatted: event.formatted ? [...others, event.id] : others }
    }
  }
}

function open(tabs: Tabs, tab: Tab): Tabs {
  if (tabs.list.some(item => item.id === tab.id)) {
    return { ...tabs, active: tab.id, passing: tabs.active === tab.id && tabs.passing === tab.id ? undefined : tabs.passing }
  }
  const replaced = tabs.list.findIndex(item => item.id === tabs.passing)
  const list = [...tabs.list]
  if (replaced < 0) list.splice(tabs.list.findIndex(item => item.id === tabs.active) + 1, 0, tab)
  else list[replaced] = tab
  return { list, active: tab.id, passing: tab.id, formatted: tabs.formatted.filter(id => id !== tabs.passing) }
}
