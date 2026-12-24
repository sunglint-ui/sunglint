/** @jsxImportSource @sunglint/ui */
import { Canvas, Col, For, Row, Show, Text, createEffect, createMemo, createSignal, rawColor, type CanvasContext, type Child } from "@sunglint/ui"
import { ChangeRow, changeRowHeight } from "./changes"
import { layoutGraph, type GraphRow } from "./graph"
import type { Commit, FileChange, Ref } from "./repository"
import { SelectList } from "./select-list"
import { Message } from "./parts"
import { changeTab } from "./tabs"
import type { Workspace } from "./workspace"

const rowHeight = 46
const laneWidth = 14
/** A graph wider than this leaves too little room for the text, so its outer lanes are cut off. */
const maxLanes = 8

const palette = {
  light: (["#10708a", "#b07a00", "#c8503a", "#6257c9", "#2c8a57", "#b0468f", "#3a68c4"] as const).map(color => rawColor(color)),
  dark: (["#5cc2d6", "#f2c14e", "#f0907a", "#a5a0f2", "#7fd1a0", "#e79ad0", "#8fb8f0"] as const).map(color => rawColor(color)),
}

const dates = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "numeric" })
const clock = new Intl.DateTimeFormat("en", { timeStyle: "short" })

/** Lines that leave a row at its lower edge, and so run on through whatever is shown below it. */
const leaving = (row: GraphRow) => [...row.through, ...row.below]

const laneX = (lane: number) => 13 + lane * laneWidth

function drawRow(canvas: CanvasContext, height: number, row: GraphRow, merge: boolean): void {
  const colors = palette[canvas.theme.mode === "light" ? "light" : "dark"]
  const color = (index: number) => colors[index % colors.length]
  const x = laneX(row.lane)
  const middle = rowHeight / 2
  const corner = 8

  // A line between the commit and another lane turns once, at the edge of the row.
  const turn = (lane: number, edge: number, index: number) => {
    const to = laneX(lane)
    if (to === x) {
      canvas.drawLine(x, middle, x, edge, color(index), 2)
      return
    }
    const side = Math.sign(to - x)
    canvas.beginPath()
    canvas.moveTo(x, middle)
    canvas.lineTo(to - side * corner, middle)
    canvas.quadTo(to, middle, to, middle + Math.sign(edge - middle) * corner)
    canvas.lineTo(to, edge)
    canvas.stroke(color(index), { width: 2 })
  }

  for (const line of row.through) canvas.drawLine(laneX(line.lane), 0, laneX(line.lane), height, color(line.color), 2)
  for (const line of row.above) turn(line.lane, 0, line.color)
  for (const line of row.below) turn(line.lane, height, line.color)
  canvas.fillCircle(x, middle, 4.5, color(row.color))
  if (merge) canvas.fillCircle(x, middle, 2.25, "background")
}

function RefLabel(props: { label: Ref }): Child {
  return (
    <Row
      shrink={0} class="h-[18px] items-center rounded px-1.5"
      classList={{ "bg-accent": Boolean(props.label.current), "bg-state-active": !props.label.current }}
    >
      <Text
        text={props.label.name} maxWidth={130} maxLines={1} overflow="ellipsis" class="text-[11px] font-medium"
        classList={{
          "text-on-accent": Boolean(props.label.current),
          "text-text": !props.label.current && props.label.kind === "branch",
          "text-muted-text": !props.label.current && props.label.kind !== "branch",
        }}
      />
    </Row>
  )
}

function CommitRow(props: { commit: Commit; row: GraphRow; graphWidth: number; expanded: boolean }): Child {
  return (
    <Row grow={1} minWidth={0} class="items-stretch gap-1.5 pr-2.5">
      <Canvas
        width={props.graphWidth} shrink={0}
        draw={(canvas, { height }) => drawRow(canvas, height, props.row, props.commit.parents.length > 1)}
      />
      <Col grow={1} minWidth={0} class="gap-0.5 py-[3px]">
        <Text text={props.commit.subject} width="100%" maxLines={props.expanded ? 6 : 1} overflow="ellipsis" class="text-sm text-text" />
        <Row width="100%" clip class="h-[18px] items-center gap-1.5">
          <Text
            text={`${props.commit.author}, ${dates.format(props.commit.time)}`} grow={1} minWidth={0}
            maxLines={1} overflow="ellipsis" class="text-xs text-muted-text"
          />
          <For each={props.commit.refs} itemKey={item => item.kind + item.name}>{item => <RefLabel label={item} />}</For>
        </Row>
        <Show when={props.expanded}>
          <Row width="100%" class="h-[18px] items-center gap-2">
            <Text text={props.commit.hash.slice(0, 8)} class="text-xs font-mono text-accent" />
            <Text text={clock.format(props.commit.time)} class="text-xs text-muted-text" />
          </Row>
        </Show>
      </Col>
    </Row>
  )
}

/** The graph beside the files of a commit, where every line runs straight on. */
function GraphMargin(props: { row: GraphRow; width: number }): Child {
  return (
    <Canvas
      width={props.width} shrink={0}
      draw={(canvas, { height }) => {
        const colors = palette[canvas.theme.mode === "light" ? "light" : "dark"]
        for (const line of leaving(props.row)) canvas.drawLine(laneX(line.lane), 0, laneX(line.lane), height, colors[line.color % colors.length], 2)
      }}
    />
  )
}

/** A commit, or below an expanded one the files that it changed. */
type HistoryRow = { readonly key: string; readonly commit: Commit; readonly graph: GraphRow } & (
  | { readonly kind: "commit" }
  | { readonly kind: "file"; readonly change: FileChange }
)

export function HistoryList(props: { workspace: Workspace }): Child {
  const { workspace } = props
  const [cursor, setCursor] = createSignal<string | undefined>()
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set())
  const [loaded, setLoaded] = createSignal<ReadonlyMap<string, readonly FileChange[]>>(new Map())
  const graph = createMemo(() => layoutGraph(workspace.history().commits, workspace.history().head))
  const graphWidth = () => laneX(Math.min(maxLanes, graph().lanes))
  const commits = createMemo(() => workspace.history().commits.map((commit, index): HistoryRow =>
    ({ kind: "commit", key: commit.hash, commit, graph: graph().rows[index] })))
  const rows = createMemo(() => commits().flatMap((row): HistoryRow[] => {
    const { commit } = row
    const files = expanded().has(commit.hash) ? loaded().get(commit.hash) : undefined
    if (!files) return [row]
    return [
      row,
      ...files.map((change): HistoryRow => ({ ...row, kind: "file", key: changeTab(change, { hash: commit.hash, parent: undefined }).id, change })),
    ]
  }))

  // The list follows the tab on screen.
  createEffect(() => {
    const tab = workspace.active()
    if (tab?.kind === "change" && tab.commit) setCursor(tab.id)
  })

  function toggle(commit: Commit): void {
    const next = new Set(expanded())
    if (!next.delete(commit.hash)) next.add(commit.hash)
    setExpanded(next)
    if (loaded().has(commit.hash)) return
    void workspace.changesIn(commit).catch((): FileChange[] => []).then(files => setLoaded(map => new Map(map).set(commit.hash, files)))
  }

  function select(row: HistoryRow, pressed: boolean): void {
    setCursor(row.key)
    if (row.kind === "file") workspace.openChange(row.change, { hash: row.commit.hash, parent: row.commit.parents[0] })
    else if (pressed) toggle(row.commit)
  }

  const label = (row: HistoryRow) => {
    const { commit } = row
    if (row.kind === "file") return `${row.change.path}, ${row.change.kind}`
    return `${commit.subject}, ${commit.author}, ${dates.format(commit.time)}`
  }

  return (
    <Show when={commits().length > 0} fallback={<Message title="No commits" detail={workspace.withoutHistory} />}>
      <SelectList
        ariaLabel="Commits" items={rows()} itemKey={row => row.key} itemLabel={label} selected={cursor()}
        isExpanded={row => row.kind === "commit" ? expanded().has(row.key) : undefined}
        onSelect={select} rowHeight={row => row.kind === "commit" ? rowHeight : changeRowHeight}
      >
        {row => {
          if (row.kind === "commit") return <CommitRow commit={row.commit} row={row.graph} graphWidth={graphWidth()} expanded={expanded().has(row.key)} />
          return (
            <Row grow={1} minWidth={0} class="items-stretch">
              <GraphMargin row={row.graph} width={graphWidth()} />
              <ChangeRow change={row.change} />
            </Row>
          )
        }}
      </SelectList>
      <Show when={workspace.history().truncated}>
        <Row class="shrink-0 px-4 py-2">
          <Text text={`Showing the latest ${workspace.history().commits.length} commits.`} class="text-xs text-muted-text" />
        </Row>
      </Show>
    </Show>
  )
}
