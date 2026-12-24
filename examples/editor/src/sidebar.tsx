/** @jsxImportSource @sunglint/ui */
import { Col, Match, Row, Show, Switch, Text, WindowControlsSpace, WindowDragRegion, type Child } from "@sunglint/ui"
import { Icon, Tabs, TabsList, TabsTrigger, Tooltip, type IconSource } from "@sunglint/components"
import { Files, GitBranch, GitCompare, History } from "lucide"
import { ChangeList } from "./changes"
import { FileTree } from "./file-tree"
import { HistoryList } from "./history-list"
import { stripHeight } from "./parts"
import type { View, Workspace } from "./workspace"

const views: readonly { readonly view: View; readonly label: string; readonly icon: IconSource }[] = [
  { view: "files", label: "Files", icon: Files },
  { view: "changes", label: "Changes", icon: GitCompare },
  { view: "history", label: "History", icon: History },
]

/** Which list the sidebar shows. The tabs beside it stay as they are. */
function ViewButtons(props: { workspace: Workspace }): Child {
  const { workspace } = props
  const count = (view: View) => view === "changes" ? workspace.status().changes.length : 0
  return (
    <Tabs value={workspace.view()} onChange={workspace.setView} size="sm">
      <TabsList ariaLabel="Views" class="bg-transparent border-0 p-1">
        {views.map(({ view, label, icon }) => (
          <Tooltip content={label} side="bottom">
            <TabsTrigger value={view} ariaLabel={count(view) ? `${label}, ${count(view)}` : label} class="h-7">
              <Row class="items-center gap-1">
                <Icon icon={icon} size={16} color={workspace.view() === view ? "text" : "mutedText"} />
                <Show when={count(view) > 0}>
                  <Text text={count(view) > 99 ? "99+" : String(count(view))} class="text-[11px] font-medium text-warning" />
                </Show>
              </Row>
            </TabsTrigger>
          </Tooltip>
        ))}
      </TabsList>
    </Tabs>
  )
}

/** The folder and its branch. */
function Project(props: { workspace: Workspace; onOpenFolder?: () => void }): Child {
  const { workspace } = props
  return (
    <Row width="100%" class="shrink-0 px-2 pb-2 pt-1">
      <Row
        grow={1} minWidth={0} class="h-8 items-center gap-2 px-2 rounded-md"
        classList={{ "cursor-pointer hover:bg-state-hover": Boolean(props.onOpenFolder) }}
        tabIndex={props.onOpenFolder ? 0 : undefined} onClick={() => props.onOpenFolder?.()}
        onKeyDown={event => { if (event.key === "Enter") props.onOpenFolder?.() }}
        accessibility={() => props.onOpenFolder
          ? { role: "button", label: `${workspace.name}, open another folder`, onPress: () => props.onOpenFolder?.() }
          : false}
      >
        <Text text={workspace.name} maxLines={1} overflow="ellipsis" minWidth={0} class="text-xs font-semibold text-text" />
        <Show when={workspace.status().branch}>
          <Icon icon={GitBranch} size={12} color="mutedText" />
          <Text text={workspace.status().branch} grow={1} maxLines={1} overflow="ellipsis" minWidth={0} class="text-xs text-muted-text" />
        </Show>
      </Row>
    </Row>
  )
}

/** The system's material shows through the sidebar, on hosts that have one. */
export function Sidebar(props: { workspace: Workspace; width: number; onOpenFolder?: () => void }): Child {
  const { workspace } = props
  return (
    <Col width={props.width} height="100%" shrink={0} class="bg-s2/75 dark:bg-s0/80">
      <Row width="100%" height={stripHeight} class="shrink-0 items-center pl-1">
        <WindowControlsSpace side="left" spacing={4} height={stripHeight} />
        <ViewButtons workspace={workspace} />
        <WindowDragRegion grow={1} height={stripHeight} />
      </Row>
      <Col grow={1} width="100%">
        <Show when={workspace.ready()}>
          <Switch>
            <Match when={workspace.view() === "files"}><Col grow={1} width="100%" class="px-2"><FileTree workspace={workspace} /></Col></Match>
            <Match when={workspace.view() === "changes"}><ChangeList workspace={workspace} /></Match>
            <Match when={workspace.view() === "history"}><HistoryList workspace={workspace} /></Match>
          </Switch>
        </Show>
      </Col>
      <Project workspace={workspace} onOpenFolder={props.onOpenFolder} />
    </Col>
  )
}
