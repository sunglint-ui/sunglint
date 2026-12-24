/** @jsxImportSource @sunglint/ui */
import {
  Col, For, Layers, Rect, Row, ScrollView, Show, Text, WindowControlsSpace, WindowDragRegion, createEffect, createMemo, createScrollController, createSignal,
  type Child, type KeyInputEvent, type NumberSource,
} from "@sunglint/ui"
import { Button, Icon, Tooltip, type CodeDiffViewMode } from "@sunglint/components"
import { Columns2, Eye, File, GitCompare, PanelLeft, Pencil, Rows2, Save, X } from "lucide"
import { ChangeView } from "./changes"
import { FileEditor, isMarkdown } from "./file-editor"
import { IconButton, Message, splitPath, stripHeight } from "./parts"
import type { Tab } from "./tabs"
import type { Workspace } from "./workspace"

/** What tells a tab from others with the same file name. */
export function tabDetail(tab: Tab, all: readonly Tab[]): string {
  if (tab.kind === "change" && tab.commit) return tab.commit.hash.slice(0, 7)
  const { name, folder } = splitPath(tab.path)
  return all.some(other => other.path !== tab.path && splitPath(other.path).name === name) ? folder : ""
}

const tabLabel = (tab: Tab) =>
  tab.kind === "file" ? tab.path : tab.commit ? `${tab.path}, changes in ${tab.commit.hash.slice(0, 7)}` : `${tab.path}, changes`

function TabButton(props: { workspace: Workspace; tab: Tab; focused: boolean; onClose: () => void }): Child {
  const { workspace } = props
  const { id } = props.tab
  const [hovered, setHovered] = createSignal(false)
  const active = () => workspace.tabs().active === id
  const edited = () => props.tab.kind === "file" && workspace.edited().includes(props.tab.path)
  const press = () => workspace.activate(id)
  return (
    <Tooltip content={tabLabel(props.tab)} side="bottom" delayMs={700}>
      <Row
        id={id} height={stripHeight} class="items-center gap-1.5 pl-3 pr-1.5 cursor-pointer"
        classList={{ "region-focal": active(), "hover:bg-state-hover": !active(), "border-2 border-focus-ring": active() && props.focused }}
        onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)} onClick={press}
        accessibility={() => ({
          role: "tab", label: edited() ? `${tabLabel(props.tab)}, not saved` : tabLabel(props.tab), selected: active(), onPress: press,
        })}
      >
        <Icon icon={props.tab.kind === "file" ? File : GitCompare} size={14} color={active() ? "accent" : "mutedText"} />
        <Text
          text={splitPath(props.tab.path).name} maxWidth={180} maxLines={1} overflow="ellipsis" class="text-[13px]"
          classList={{ "text-text": active(), "text-s7": !active(), italic: workspace.tabs().passing === id }}
        />
        <Show when={tabDetail(props.tab, workspace.tabs().list)}>
          {detail => <Text text={detail()} maxWidth={110} maxLines={1} overflow="ellipsis" class="text-[11px] text-muted-text" />}
        </Show>
        <Layers width={20} height={20} alignment="center">
          <Text text={edited() && !hovered() ? "●" : ""} accessibility={false} class="text-xs text-warning" />
          <Button
            variant="ghost" size="icon-sm" width={20} height={20} class="rounded p-0" ariaLabel={`Close ${tabLabel(props.tab)}`}
            classList={{ "opacity-0": edited() ? !hovered() : !hovered() && !active() }} onPress={props.onClose}
          >
            <Icon icon={X} size={12} />
          </Button>
        </Layers>
      </Row>
    </Tooltip>
  )
}

function TabStrip(props: { workspace: Workspace; onClose: (id: string) => void }): Child {
  const { workspace } = props
  const controller = createScrollController()
  const [focused, setFocused] = createSignal(false)
  // The buttons beside the strip come and go with the tab, which changes the room for it.
  const room = createMemo(() => controller.horizontalMetrics.get().viewportWidth)
  const overflows = createMemo(() => controller.horizontalMetrics.get().maxOffset > 0)
  createEffect(() => {
    const { active } = workspace.tabs()
    room()
    if (active !== undefined) controller.scrollTo(active, { align: "nearest" })
  })

  function handleKey(event: KeyInputEvent): void {
    const { list, active } = workspace.tabs()
    const at = list.findIndex(tab => tab.id === active)
    const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0
    if (at < 0) return
    if (event.key === "Delete" || event.key === "Backspace") props.onClose(list[at].id)
    else if (step && list[at + step]) workspace.activate(list[at + step].id)
    else return
    event.preventDefault()
  }

  return (
    <>
      <ScrollView axis="horizontal" controller={controller} height={stripHeight} minWidth={0} shrink={1}>
        <Row
          height={stripHeight} tabIndex={0} onKeyDown={handleKey}
          onFocus={event => setFocused(event.focusVisible)} onBlur={() => setFocused(false)}
          accessibility={{ role: "tablist", label: "Open files" }}
        >
          <For each={workspace.tabs().list}>
            {tab => <TabButton workspace={workspace} tab={tab} focused={focused()} onClose={() => props.onClose(tab.id)} />}
          </For>
        </Row>
      </ScrollView>
      {/* Where tabs run on behind the buttons, a line shows that they do. */}
      <Show when={overflows()}><Rect width={1} height={stripHeight} shrink={0} class="bg-border" /></Show>
    </>
  )
}

/** Buttons for the tab on screen. */
function Tools(props: { workspace: Workspace; layout: CodeDiffViewMode; onLayout: (layout: CodeDiffViewMode) => void }): Child {
  const { workspace } = props
  const file = () => {
    const tab = workspace.active()
    return tab?.kind === "file" ? tab : undefined
  }
  const formatted = () => workspace.tabs().formatted.includes(workspace.tabs().active ?? "")
  return (
    <Row class="items-center gap-0.5 pl-2 pr-2.5">
      <Show when={file()}>
        {tab => (
          <>
            <Show when={workspace.edited().includes(tab().path)}>
              <IconButton icon={Save} label="Save" onPress={() => { void workspace.save(tab().path) }} />
            </Show>
            <Show when={isMarkdown(tab().path)}>
              <IconButton
                icon={formatted() ? Pencil : Eye} label={formatted() ? "Edit" : "Preview"}
                onPress={() => workspace.format(tab().id, !formatted())}
              />
            </Show>
          </>
        )}
      </Show>
      <Show when={workspace.active()?.kind === "change"}>
        <IconButton
          icon={props.layout === "split" ? Rows2 : Columns2} label={props.layout === "split" ? "Show in one column" : "Show side by side"}
          onPress={() => props.onLayout(props.layout === "split" ? "unified" : "split")}
        />
      </Show>
    </Row>
  )
}

export interface ContentProps {
  workspace: Workspace
  sidebarOpen: boolean
  onToggleSidebar: () => void
  /** Room for the window buttons, which end up over the tabs once the sidebar is gone. */
  leading: NumberSource
  /** The tab with the search bar, and the number of the latest request to search. */
  finding: { readonly id: string; readonly request: number } | undefined
  onFindClose: () => void
  onClose: (id: string) => void
}

export function Content(props: ContentProps): Child {
  const { workspace } = props
  const [layout, setLayout] = createSignal<CodeDiffViewMode>("unified")
  return (
    <Col grow={1} minWidth={0} height="100%" class="region-chrome">
      {/* A step darker than the sidebar, so that tabs scroll out below an edge that can be seen. */}
      <Row width="100%" height={stripHeight} class="shrink-0 items-center bg-s3 dark:bg-black/30">
        <Row width={props.leading} height={stripHeight} shrink={0}><WindowDragRegion grow={1} /></Row>
        <Row shrink={0} class="items-center px-1.5">
          <IconButton icon={PanelLeft} label={props.sidebarOpen ? "Hide sidebar" : "Show sidebar"} onPress={props.onToggleSidebar} />
        </Row>
        <TabStrip workspace={workspace} onClose={props.onClose} />
        <WindowDragRegion grow={1} height={stripHeight} />
        <Row height={stripHeight} shrink={0} class="items-center">
          <Tools workspace={workspace} layout={layout()} onLayout={setLayout} />
          <WindowControlsSpace side="right" spacing={4} height={stripHeight} />
        </Row>
      </Row>
      <Layers grow={1} width="100%" clip class="region-focal">
        <Show when={workspace.ready() && workspace.tabs().list.length === 0}>
          <Col sizing="matchParent"><Message title="Nothing open" detail="Choose a file, a change or a commit on the left." /></Col>
        </Show>
        {/* Every tab stays mounted, so that its cursor, undo history and scroll position are still there on return. */}
        <For each={workspace.tabs().list}>
          {tab => (
            <Col sizing="matchParent" visibility={workspace.tabs().active === tab.id ? "visible" : "hidden"}>
              <TabContent {...props} tab={tab} layout={layout()} />
            </Col>
          )}
        </For>
      </Layers>
    </Col>
  )
}

function TabContent(props: ContentProps & { tab: Tab; layout: CodeDiffViewMode }): Child {
  const { tab } = props
  if (tab.kind === "change") return <ChangeView workspace={props.workspace} tab={tab} layout={props.layout} />
  return (
    <FileEditor
      workspace={props.workspace} tab={tab} formatted={props.workspace.tabs().formatted.includes(tab.id)} onFindClose={props.onFindClose}
      finding={props.finding?.id === tab.id ? props.finding.request : undefined}
    />
  )
}
