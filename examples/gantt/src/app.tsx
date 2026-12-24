/** @jsxImportSource @sunglint/ui */
import {
  Canvas, CanvasLayer, Col, Rect, Row, ScrollView, Show, Spacer, Text, ThemeContext, TitleBar,
  batch, createLayoutWindow, createLinearScale, createMemo, createScrollController, createSignal,
  defineLayoutProtocol, interact, resolveViewportWindow, useContext,
  type AccessibilityProps, type Bounds, type CanvasContext, type Child, type HoverInputEvent,
  type LayoutViewport, type LinearScale, type PointerCursor, type PointerInputEvent,
  type ResolvedViewportWindow, type ScrollAlignment, type Size, type WheelInputEvent,
} from "@sunglint/ui"
import { Button } from "@sunglint/components"
import { defaultFontFamily, defaultMonoFamily } from "@sunglint/tailwind"
import {
  PHASES, SCHEDULE_DAYS, SCHEDULE_MONTHS, TODAY_DAY,
  createInitialTasks, describeTask, formatDayNumber, formatShortDate, isWeekend, phaseColor,
  type GanttTask, type PhaseFilter,
} from "./schedule"

export type GanttZoom = "month" | "week" | "day"

export interface GanttNotification {
  readonly title: string
  readonly body: string
  readonly subtitle?: string
}

export interface GanttController {
  setZoom(zoom: GanttZoom): void
  jumpToToday(): void
  jumpToStart(): void
  jumpToRelease(): void
  toggleDependencies(): void
  toggleCriticalPath(): void
  setPhaseFilter(phase: PhaseFilter): void
  resetSchedule(): void
}

export interface GanttAppProps {
  readonly onNotify?: (notification: GanttNotification) => void
  readonly onController?: (controller: GanttController) => void
}

const ROW_HEIGHT = 32
const HEADER_HEIGHT = 38
const BAR_INSET = 6
const LIST_WIDTH = 224
const RESIZE_EDGE_PX = 8
const DRAG_THRESHOLD_PX = 3

const ZOOM_OPTIONS: readonly { readonly value: GanttZoom; readonly label: string }[] = [
  { value: "month", label: "Months" },
  { value: "week", label: "Weeks" },
  { value: "day", label: "Days" },
]

const DATE_SCALES: Readonly<Record<GanttZoom, LinearScale>> = {
  month: createLinearScale([0, SCHEDULE_DAYS], [0, SCHEDULE_DAYS * 9]),
  week: createLinearScale([0, SCHEDULE_DAYS], [0, SCHEDULE_DAYS * 18]),
  day: createLinearScale([0, SCHEDULE_DAYS], [0, SCHEDULE_DAYS * 36]),
}

const PHASE_FILTERS: readonly { readonly value: PhaseFilter; readonly label: string }[] = [
  { value: "all", label: "All" },
  ...PHASES.map(phase => ({ value: phase.id as PhaseFilter, label: phase.label })),
]

interface PreparedBar {
  readonly task: GanttTask
  readonly lane: number
}

interface TimelineFrame {
  readonly window: ResolvedViewportWindow & { readonly extent: Readonly<Size> }
  readonly firstLane: number
  readonly lastLane: number
  readonly bars: readonly PreparedBar[]
  readonly tasks: readonly GanttTask[]
  readonly scale: LinearScale
  readonly zoom: GanttZoom
  readonly tickStep: number
}

type DragMode = "move" | "resize-start" | "resize-end"

interface DragSession {
  readonly taskId: string
  readonly mode: DragMode
  readonly startAbsX: number
  readonly origStart: number
  readonly origEnd: number
  moved: boolean
}

function GanttIcon(): Child {
  return (
    <Rect
      class="size-4"
      accessibility={false}
      draw={(canvas, { width, height }) => {
        canvas.drawVector(0, 0, width, height, v => {
          v.beginPath()
          v.roundedRect(1.5, 2.5, 7, 2.6, 1.3)
          v.fill("accent")
          v.beginPath()
          v.roundedRect(4.5, 6.7, 9, 2.6, 1.3)
          v.fill("accent/80")
          v.beginPath()
          v.roundedRect(8, 10.9, 6.5, 2.6, 1.3)
          v.fill("accent/55")
        })
      }}
    />
  )
}

function taskRect(task: GanttTask, lane: number, scale: LinearScale): Bounds {
  const x = scale.toRange(task.start)
  const width = task.milestone ? 18 : Math.max(12, scale.spanToRange(task.end - task.start))
  return { x, y: lane * ROW_HEIGHT, width, height: ROW_HEIGHT }
}

function barBounds(task: GanttTask, lane: number, frame: TimelineFrame): Bounds {
  const { coverage } = frame.window
  const y = lane * ROW_HEIGHT - coverage.y + BAR_INSET
  const height = ROW_HEIGHT - BAR_INSET * 2
  if (task.milestone) {
    const cx = frame.scale.toRange(task.start + 0.5) - coverage.x
    return { x: cx - 9, y: y + 1, width: 18, height: height - 2 }
  }
  const x = frame.scale.toRange(task.start) - coverage.x
  const width = Math.max(12, frame.scale.spanToRange(task.end - task.start))
  return { x, y, width, height }
}

function prepareTimeline(
  viewport: LayoutViewport,
  visibleTasks: readonly GanttTask[],
  scale: LinearScale,
  zoom: GanttZoom,
  tickStep: number,
): TimelineFrame {
  const extent: Readonly<Size> = {
    width: Math.max(scale.range[1], 1),
    height: Math.max(visibleTasks.length * ROW_HEIGHT, ROW_HEIGHT),
  }
  const resolved = resolveViewportWindow(viewport, {
    extent,
    overscan: { x: 140, y: ROW_HEIGHT * 2 },
  })
  const window = { ...resolved, extent }
  const { coverage } = window
  const firstLane = Math.max(0, Math.floor(coverage.y / ROW_HEIGHT))
  const lastLane = Math.min(visibleTasks.length, Math.ceil((coverage.y + coverage.height) / ROW_HEIGHT))
  const startDay = scale.toDomain(coverage.x) - 2
  const endDay = scale.toDomain(coverage.x + coverage.width) + 2
  const bars: PreparedBar[] = []
  for (let lane = firstLane; lane < lastLane; lane++) {
    const task = visibleTasks[lane]
    if (task.start < endDay && task.end > startDay) {
      bars.push({ task, lane })
    }
  }
  return { window, firstLane, lastLane, bars, tasks: visibleTasks, scale, zoom, tickStep }
}

function drawDependencyLink(
  canvas: CanvasContext,
  from: GanttTask,
  fromLane: number,
  to: GanttTask,
  toLane: number,
  frame: TimelineFrame,
  highlighted: boolean,
): void {
  const { coverage } = frame.window
  const fromX = (from.milestone
    ? frame.scale.toRange(from.start + 0.5) + 7
    : frame.scale.toRange(from.end)) - coverage.x
  const fromY = fromLane * ROW_HEIGHT + ROW_HEIGHT / 2 - coverage.y
  const toX = (to.milestone
    ? frame.scale.toRange(to.start + 0.5) - 7
    : frame.scale.toRange(to.start)) - coverage.x
  const toY = toLane * ROW_HEIGHT + ROW_HEIGHT / 2 - coverage.y

  if (Math.max(fromX, toX) < -24 || Math.min(fromX, toX) > coverage.width + 24) return

  const color = highlighted ? "accent" : "border"
  const lineWidth = highlighted ? 1.5 : 1
  const stub = 10

  if (toX >= fromX + stub * 1.5) {
    const midX = fromX + Math.min(stub + 6, (toX - fromX) / 2)
    canvas.drawPolyline(
      [[fromX, fromY], [midX, fromY], [midX, toY], [toX - 2, toY]],
      color,
      lineWidth,
      { join: "round" },
    )
  } else {
    const bendY = toY > fromY ? fromY + ROW_HEIGHT * 0.5 : fromY - ROW_HEIGHT * 0.5
    canvas.drawPolyline(
      [[fromX, fromY], [fromX + stub, fromY], [fromX + stub, bendY], [toX - stub, bendY], [toX - stub, toY], [toX - 2, toY]],
      color,
      lineWidth,
      { join: "round" },
    )
  }

  const arrowSize = 4
  canvas.drawLine(toX - arrowSize - 1, toY - arrowSize * 0.75, toX - 1, toY, color, lineWidth, "round")
  canvas.drawLine(toX - arrowSize - 1, toY + arrowSize * 0.75, toX - 1, toY, color, lineWidth, "round")
}

interface DrawTimelineOptions {
  readonly selectedId: string | undefined
  readonly hoveredId: string | undefined
  readonly showDeps: boolean
  readonly highlightCritical: boolean
  readonly light: boolean
  readonly labelFont: string
}

function drawTimeline(canvas: CanvasContext, frame: TimelineFrame, opts: DrawTimelineOptions): void {
  const { window: { coverage }, firstLane, lastLane, scale, tickStep, zoom, tasks } = frame
  canvas.fillRect(0, 0, coverage.width, coverage.height, "background")

  for (let lane = firstLane; lane < lastLane; lane++) {
    const task = tasks[lane]
    const y = lane * ROW_HEIGHT - coverage.y
    const top = Math.max(0, y)
    const rowH = Math.min(ROW_HEIGHT + Math.min(0, y), coverage.height - top)
    if (rowH > 0) {
      if (task.id === opts.selectedId) {
        canvas.fillRect(0, top, coverage.width, rowH, "accent/12")
      } else if (task.id === opts.hoveredId) {
        canvas.fillRect(0, top, coverage.width, rowH, "highlight/60")
      } else if (lane % 2 === 0) {
        canvas.fillRect(0, top, coverage.width, rowH, "surface/60")
      }
    }
    if (y > 0) canvas.fillRect(0, y, coverage.width, 1, "border/55")
  }

  const firstDay = Math.max(0, Math.floor(scale.toDomain(coverage.x)))
  const lastDay = Math.min(SCHEDULE_DAYS, Math.ceil(scale.toDomain(coverage.x + coverage.width)))
  if (zoom !== "month") {
    const dayWidth = scale.spanToRange(1)
    for (let day = firstDay; day < lastDay; day++) {
      if (isWeekend(day)) {
        const x = scale.toRange(day) - coverage.x
        canvas.fillRect(x, 0, dayWidth, coverage.height, opts.light ? "black/4" : "white/3")
      }
    }
  }

  const gridStart = Math.ceil(scale.toDomain(coverage.x) / tickStep) * tickStep
  for (let day = Math.max(0, gridStart); day < lastDay; day += tickStep) {
    const x = scale.toRange(day) - coverage.x
    const major = day % 7 === 0 || zoom === "month"
    canvas.fillRect(x, 0, 1, coverage.height, major ? "border/75" : "border/35")
  }

  if (opts.showDeps) {
    const laneById = new Map<string, { task: GanttTask; lane: number }>()
    for (let i = 0; i < tasks.length; i++) {
      laneById.set(tasks[i].id, { task: tasks[i], lane: i })
    }
    for (let lane = 0; lane < tasks.length; lane++) {
      const task = tasks[lane]
      if (!task.dependsOn) continue
      for (const depId of task.dependsOn) {
        const dep = laneById.get(depId)
        if (!dep) continue
        const minLane = Math.min(dep.lane, lane)
        const maxLane = Math.max(dep.lane, lane)
        if (maxLane < firstLane - 2 || minLane > lastLane + 2) continue
        const connectedToSelected = opts.selectedId === task.id || opts.selectedId === dep.task.id
        const criticalEdge = Boolean(opts.highlightCritical && task.critical && dep.task.critical)
        if (opts.highlightCritical && !criticalEdge && !connectedToSelected) continue
        drawDependencyLink(canvas, dep.task, dep.lane, task, lane, frame, connectedToSelected || criticalEdge)
      }
    }
  }

  const todayX = scale.toRange(TODAY_DAY) - coverage.x
  if (todayX >= -2 && todayX <= coverage.width + 2) {
    canvas.fillRect(todayX, 0, 1.5, coverage.height, "accent/85")
  }

  for (const { task, lane } of frame.bars) {
    const box = barBounds(task, lane, frame)
    const baseColor = phaseColor(task.phase, opts.light)
    const isSelected = task.id === opts.selectedId
    const isHovered = task.id === opts.hoveredId
    const dimmed = opts.highlightCritical && !task.critical

    canvas.save()
    if (dimmed) canvas.setAlpha(0.28)

    if (task.milestone) {
      const cx = box.x + box.width / 2
      const cy = box.y + box.height / 2
      const size = isSelected ? 12 : 10
      canvas.fillRect(cx - size / 2, cy - size / 2, size, size, baseColor, 2, Math.PI / 4)
      if (isSelected || isHovered) {
        canvas.strokeRect(cx - (size + 4) / 2, cy - (size + 4) / 2, size + 4, size + 4, "text", 1.25, 3)
      }
      const labelX = cx + 11
      if (labelX < coverage.width - 20) {
        canvas.fillText(task.title, labelX, box.y + 1, {
          font: opts.labelFont,
          lineHeight: box.height - 2,
          color: "text",
          maxWidth: Math.max(0, coverage.width - labelX - 6),
          overflow: "ellipsis",
        })
      }
    } else {
      const x = Math.max(0, box.x)
      const end = Math.min(coverage.width, box.x + box.width)
      const visibleWidth = end - x
      if (visibleWidth > 0) {
        canvas.fillRect(x, box.y, visibleWidth, box.height, baseColor, 5)
        const progressEnd = box.x + box.width * Math.max(0, Math.min(1, task.progress))
        const remStart = Math.max(x, progressEnd)
        if (end > remStart && task.progress < 1) {
          canvas.fillRect(remStart, box.y, end - remStart, box.height, opts.light ? "white/32" : "black/32", 4)
        }
        if (isSelected) {
          canvas.strokeRect(x, box.y, visibleWidth, box.height, "text", 1.5, 5)
        } else if (isHovered || (opts.highlightCritical && task.critical)) {
          canvas.strokeRect(x, box.y, visibleWidth, box.height, opts.light ? "black/45" : "white/55", 1, 5)
        }
        if ((isSelected || isHovered) && box.width >= 28) {
          if (box.x >= 0) {
            canvas.fillRect(box.x + 3, box.y + 5, 2, box.height - 10, "white/75", 1)
          }
          if (box.x + box.width <= coverage.width) {
            canvas.fillRect(box.x + box.width - 5, box.y + 5, 2, box.height - 10, "white/75", 1)
          }
        }
        if (visibleWidth >= 56) {
          canvas.fillText(task.title, x + 8, box.y + 2, {
            font: opts.labelFont,
            lineHeight: box.height - 4,
            color: "white",
            maxWidth: visibleWidth - 16,
            overflow: "ellipsis",
          })
        }
      }
    }

    canvas.restore()
  }
}

const CAPTION_FONT = "500 11.5px ui-sans-serif, system-ui, -apple-system, sans-serif"
const LABEL_FONT = "600 12px ui-sans-serif, system-ui, -apple-system, sans-serif"

export function GanttApp(props: GanttAppProps): Child {
  const themeSignal = useContext(ThemeContext)
  const controller = createScrollController()
  const timelineWindow = createLayoutWindow()

  const [tasks, setTasks] = createSignal<readonly GanttTask[]>(createInitialTasks())
  const [zoom, setZoom] = createSignal<GanttZoom>("week")
  const [phaseFilter, setPhaseFilter] = createSignal<PhaseFilter>("all")
  const [showDeps, setShowDeps] = createSignal(true)
  const [highlightCritical, setHighlightCritical] = createSignal(false)
  const [selectedId, setSelectedId] = createSignal<string | undefined>("shell")
  const [hoveredId, setHoveredId] = createSignal<string | undefined>(undefined)
  const [cursor, setCursor] = createSignal<PointerCursor>("default")
  const [plotFocused, setPlotFocused] = createSignal(false)
  const [dirty, setDirty] = createSignal(false)
  const [frame, setFrame] = createSignal<TimelineFrame | undefined>(undefined)

  let drag: DragSession | undefined

  const isLight = () => themeSignal.get().mode === "light"
  const captionFont = () => CAPTION_FONT
  const labelFont = () => LABEL_FONT
  const scale = () => DATE_SCALES[zoom()]
  const tickStep = () => (zoom() === "day" ? 1 : zoom() === "week" ? 7 : 14)

  const visibleTasks = createMemo(() => {
    const filter = phaseFilter()
    const all = tasks()
    return filter === "all" ? all : all.filter(t => t.phase === filter)
  })

  const selectedTask = createMemo(() => {
    const id = selectedId()
    if (!id) return undefined
    return tasks().find(t => t.id === id)
  })

  const selectionReadout = createMemo(() => {
    const task = selectedTask()
    return task
      ? describeTask(task)
      : `${visibleTasks().length} tasks · Drag bars to reschedule · ↑/↓ navigate`
  })

  function changeZoom(next: GanttZoom): void {
    if (zoom() === next) return
    const visible = timelineWindow.visible.get()
    const halfWidth = (visible?.width ?? 0) / 2
    const centerDay = scale().toDomain((visible?.x ?? 0) + halfWidth)
    batch(() => {
      setZoom(next)
      if (visible) {
        const nextScale = DATE_SCALES[next]
        controller.scrollToOffset({ x: Math.max(0, nextScale.toRange(centerDay) - halfWidth) })
      }
    })
  }

  function revealTaskById(taskId: string, align: ScrollAlignment = "nearest"): void {
    let list = visibleTasks()
    let lane = list.findIndex(t => t.id === taskId)
    if (lane < 0) {
      setPhaseFilter("all")
      list = tasks()
      lane = list.findIndex(t => t.id === taskId)
    }
    if (lane < 0) return
    const task = list[lane]
    setSelectedId(task.id)
    controller.scrollToRect(taskRect(task, lane, scale()), { align })
  }

  function jumpToToday(): void {
    const visible = timelineWindow.visible.get()
    const halfWidth = (visible?.width ?? 600) / 2
    controller.scrollToOffset({ x: Math.max(0, scale().toRange(TODAY_DAY) - halfWidth) })
  }

  function jumpToStart(): void {
    controller.scrollToStart()
  }

  function jumpToRelease(): void {
    revealTaskById("release", "center")
    const release = tasks().find(t => t.id === "release")
    if (release) {
      props.onNotify?.({
        title: "Sunglint 1.0 Release Milestone",
        subtitle: formatShortDate(release.start),
        body: `Target launch on ${formatShortDate(release.start)} (Day ${release.start + 1} of ${SCHEDULE_DAYS}).`,
      })
    }
  }

  function resetSchedule(): void {
    setTasks(createInitialTasks())
    setDirty(false)
    props.onNotify?.({
      title: "Schedule Restored",
      subtitle: "Baseline",
      body: "All task dates and durations reset to the Sunglint 1.0 baseline.",
    })
  }

  function updateTaskDates(taskId: string, nextStart: number, nextEnd: number): void {
    setTasks(prev => prev.map(task => {
      if (task.id !== taskId) return task
      if (task.start === nextStart && task.end === nextEnd) return task
      return { ...task, start: nextStart, end: nextEnd }
    }))
    setDirty(true)
  }

  function nudgeSelected(deltaDays: number): void {
    const task = selectedTask()
    if (!task) return
    const span = task.end - task.start
    const clampedStart = Math.max(0, Math.min(SCHEDULE_DAYS - span, task.start + deltaDays))
    if (clampedStart === task.start) return
    updateTaskDates(task.id, clampedStart, clampedStart + span)
  }

  props.onController?.({
    setZoom: changeZoom,
    jumpToToday,
    jumpToStart,
    jumpToRelease,
    toggleDependencies: () => setShowDeps(v => !v),
    toggleCriticalPath: () => setHighlightCritical(v => !v),
    setPhaseFilter,
    resetSchedule,
  })

  function hitTestBar(localX: number, localY: number, current: TimelineFrame): { task: GanttTask; mode: DragMode } | undefined {
    const lane = Math.floor((current.window.coverage.y + localY) / ROW_HEIGHT)
    const task = current.tasks[lane]
    if (!task) return undefined
    const box = barBounds(task, lane, current)
    if (localX < box.x - 2 || localX > box.x + box.width + 2 || localY < box.y - 2 || localY > box.y + box.height + 2) {
      return undefined
    }
    if (task.milestone || box.width < 22) {
      return { task, mode: "move" }
    }
    if (localX <= box.x + RESIZE_EDGE_PX) return { task, mode: "resize-start" }
    if (localX >= box.x + box.width - RESIZE_EDGE_PX) return { task, mode: "resize-end" }
    return { task, mode: "move" }
  }

  function handleTimelinePointer(event: PointerInputEvent): void {
    const current = frame()
    if (!current) return

    if (event.type === "down") {
      const hit = hitTestBar(event.position.x, event.position.y, current)
      if (!hit) {
        const lane = Math.floor((current.window.coverage.y + event.position.y) / ROW_HEIGHT)
        const rowTask = current.tasks[lane]
        if (rowTask) setSelectedId(rowTask.id)
        return
      }
      setSelectedId(hit.task.id)
      drag = {
        taskId: hit.task.id,
        mode: hit.mode,
        startAbsX: current.window.coverage.x + event.position.x,
        origStart: hit.task.start,
        origEnd: hit.task.end,
        moved: false,
      }
      setCursor(hit.mode === "move" ? "grabbing" : "ew-resize")
      return
    }

    if (event.type === "move" && drag) {
      const absX = current.window.coverage.x + event.position.x
      const dxPx = absX - drag.startAbsX
      if (!drag.moved && Math.abs(dxPx) < DRAG_THRESHOLD_PX) return
      drag.moved = true

      const deltaDays = Math.round(current.scale.spanToDomain(dxPx))
      const span = drag.origEnd - drag.origStart
      if (drag.mode === "move") {
        const nextStart = Math.max(0, Math.min(SCHEDULE_DAYS - span, drag.origStart + deltaDays))
        updateTaskDates(drag.taskId, nextStart, nextStart + span)
      } else if (drag.mode === "resize-start") {
        const nextStart = Math.max(0, Math.min(drag.origEnd - 1, drag.origStart + deltaDays))
        updateTaskDates(drag.taskId, nextStart, drag.origEnd)
      } else {
        const nextEnd = Math.max(drag.origStart + 1, Math.min(SCHEDULE_DAYS, drag.origEnd + deltaDays))
        updateTaskDates(drag.taskId, drag.origStart, nextEnd)
      }
      return
    }

    if (event.type === "up" || event.type === "cancel") {
      const finished = drag
      drag = undefined
      setCursor("default")
      if (finished && finished.moved) {
        const updated = tasks().find(t => t.id === finished.taskId)
        if (updated && (updated.start !== finished.origStart || updated.end !== finished.origEnd)) {
          props.onNotify?.({
            title: "Task Rescheduled",
            subtitle: updated.title,
            body: updated.milestone
              ? `Moved to ${formatShortDate(updated.start)}.`
              : `${formatShortDate(updated.start)} – ${formatShortDate(updated.end - 1)} (${updated.end - updated.start}d).`,
          })
        }
      }
    }
  }

  function handleTimelineHover(event: HoverInputEvent): void {
    if (drag) return
    const current = frame()
    if (!current) return
    const hit = hitTestBar(event.position.x, event.position.y, current)
    if (hit) {
      setHoveredId(hit.task.id)
      setCursor(hit.mode === "move" ? "grab" : "ew-resize")
      return
    }
    const lane = Math.floor((current.window.coverage.y + event.position.y) / ROW_HEIGHT)
    setHoveredId(current.tasks[lane]?.id)
    setCursor("default")
  }

  function handleTaskListWheel(event: WheelInputEvent): { x: number; y: number } {
    const metrics = controller.metrics.get()
    if (Math.abs(event.deltaY) < 0.5 || metrics.maxOffset <= 0) return { x: 0, y: 0 }
    const nextY = Math.max(0, Math.min(metrics.maxOffset, metrics.offset + event.deltaY))
    if (nextY === metrics.offset) return { x: 0, y: 0 }
    controller.scrollToOffset({ y: nextY })
    return { x: 0, y: event.deltaY }
  }

  const layout = defineLayoutProtocol({
    viewport: {
      prepare: viewport => prepareTimeline(viewport, visibleTasks(), scale(), zoom(), tickStep()),
    },
    measure(_width, [layer], _viewport, prepared) {
      const next = prepared!
      const { window } = next
      const { coverage } = window
      const drawing = layer.measure(coverage.width)
      return {
        window,
        origin: coverage,
        place(_, placeChild) {
          placeChild(drawing, { x: 0, y: 0, height: coverage.height })
          return next
        },
      }
    },
    publish: setFrame,
  })

  return (
    <Col grow={1} width="100%" align="stretch" class="bg-surface">
      {/* Native TitleBar with automatic SafeArea reservation */}
      <TitleBar
        height={44}
        controlsSpacing={10}
        gap={8}
        align="center"
        style={{ fill: "panel", borderBottom: { width: 1, color: "border" } }}
        leading={
          <Row class="items-center gap-2">
            <Row class="size-6 rounded-md bg-surface border border-border items-center justify-center">
              <GanttIcon />
            </Row>
            <Text text="Project Gantt" class="text-sm font-semibold text-text" />
          </Row>
        }
        center={
          <Row class="items-center gap-1 px-1 py-0.5 rounded-lg bg-surface border border-border">
            {ZOOM_OPTIONS.map(opt => {
              const active = () => zoom() === opt.value
              return (
                <Row
                  class={active()
                    ? "px-2.5 py-1 rounded-md cursor-pointer transition-colors duration-100 bg-accent"
                    : "px-2.5 py-1 rounded-md cursor-pointer transition-colors duration-100 hover:bg-panel"}
                  accessibility={() => ({
                    role: "tab",
                    label: opt.label,
                    selected: active(),
                    onPress: () => changeZoom(opt.value),
                  })}
                  onClick={() => changeZoom(opt.value)}
                >
                  <Text
                    text={opt.label}
                    accessibility={false}
                    class={active() ? "text-xs font-medium text-on-accent" : "text-xs font-medium text-muted-text"}
                  />
                </Row>
              )
            })}
          </Row>
        }
        trailing={
          <Row class="items-center gap-1.5">
            <Button size="sm" variant="ghost" onPress={jumpToToday}>Today</Button>
            <Row
              class={highlightCritical()
                ? "px-2 py-1 rounded-md items-center cursor-pointer transition-colors duration-100 bg-surface border border-accent"
                : "px-2 py-1 rounded-md items-center cursor-pointer transition-colors duration-100 border border-border opacity-70"}
              accessibility={() => ({
                role: "switch",
                label: "Critical Path",
                checked: highlightCritical(),
                onPress: () => setHighlightCritical(v => !v),
              })}
              onClick={() => setHighlightCritical(v => !v)}
            >
              <Text
                text="Critical"
                accessibility={false}
                class={highlightCritical() ? "text-xs font-medium text-accent" : "text-xs font-medium text-muted-text"}
              />
            </Row>
            <Row
              class={showDeps()
                ? "px-2 py-1 rounded-md items-center cursor-pointer transition-colors duration-100 bg-surface border border-accent"
                : "px-2 py-1 rounded-md items-center cursor-pointer transition-colors duration-100 border border-border opacity-70"}
              accessibility={() => ({
                role: "switch",
                label: "Dependencies",
                checked: showDeps(),
                onPress: () => setShowDeps(v => !v),
              })}
              onClick={() => setShowDeps(v => !v)}
            >
              <Text
                text="Deps"
                accessibility={false}
                class={showDeps() ? "text-xs font-medium text-accent" : "text-xs font-medium text-muted-text"}
              />
            </Row>
            <Button size="sm" variant="outline" onPress={jumpToRelease}>Release</Button>
          </Row>
        }
      />

      {/* Phase filter & live selection strip */}
      <Row
        height={36}
        padding={{ left: 12, right: 12 }}
        gap={6}
        align="center"
        style={{ fill: "background", borderBottom: { width: 1, color: "border" } }}
      >
        <Row align="center" gap={4}>
          {PHASE_FILTERS.map(item => {
            const active = () => phaseFilter() === item.value
            return (
              <Row
                class={active()
                  ? "px-2 py-1 rounded-md items-center gap-1.5 cursor-pointer transition-colors duration-100 bg-panel border border-border"
                  : "px-2 py-1 rounded-md items-center gap-1.5 cursor-pointer transition-colors duration-100 border border-transparent hover:bg-panel"}
                accessibility={() => ({
                  role: "button",
                  label: `Filter ${item.label}`,
                  checked: active(),
                  onPress: () => setPhaseFilter(item.value),
                })}
                onClick={() => setPhaseFilter(item.value)}
              >
                {item.value !== "all" ? (
                  <Rect
                    width={6}
                    height={6}
                    accessibility={false}
                    style={{
                      fill: phaseColor(item.value as Exclude<PhaseFilter, "all">, isLight()),
                      radius: 3,
                    }}
                  />
                ) : null}
                <Text
                  text={item.label}
                  accessibility={false}
                  class={active() ? "text-xs font-semibold text-text" : "text-xs font-medium text-muted-text"}
                />
              </Row>
            )
          })}
        </Row>

        <Spacer />

        <Text text={selectionReadout()} maxLines={1} class="text-xs text-muted-text" />

        <Show when={dirty()}>
          <Button size="sm" variant="ghost" onPress={resetSchedule}>Reset</Button>
        </Show>
      </Row>

      {/* Main Split Timeline Surface */}
      <Row grow={1} align="stretch">
        {/* Synchronized Task List Pane */}
        <Col width={LIST_WIDTH} align="stretch" style={{ borderRight: { width: 1, color: "border" } }}>
          <Rect
            height={HEADER_HEIGHT}
            style={{ fill: "panel", borderBottom: { width: 1, color: "border" } }}
            draw={(canvas, { width }) => {
              canvas.fillText("Task", 12, 11, { font: labelFont(), lineHeight: 16, color: "text" })
              canvas.fillText("Dur.", width - 38, 11, { font: captionFont(), lineHeight: 16, color: "mutedText" })
            }}
          />
          <Canvas
            grow={1}
            cursor="pointer"
            onWheel={handleTaskListWheel}
            interact={interact(target => target.on("pointermove", event => {
              if (event.buttons !== 0) return
              const offset = timelineWindow.visible.get()?.y ?? 0
              const lane = Math.floor((offset + event.position.y) / ROW_HEIGHT)
              setHoveredId(visibleTasks()[lane]?.id)
            }))}
            onPointerLeave={() => setHoveredId(undefined)}
            onClick={event => {
              const offset = timelineWindow.visible.get()?.y ?? 0
              const lane = Math.floor((offset + event.position.y) / ROW_HEIGHT)
              const task = visibleTasks()[lane]
              if (task) revealTaskById(task.id, "nearest")
            }}
            draw={(canvas, { width, height }) => {
              const offset = timelineWindow.visible.get()?.y ?? 0
              const list = visibleTasks()
              const first = Math.max(0, Math.floor(offset / ROW_HEIGHT))
              const end = Math.min(list.length, Math.ceil((offset + height) / ROW_HEIGHT))
              const activeId = selectedId()
              const hoverId = hoveredId()
              const light = isLight()

              canvas.fillRect(0, 0, width, height, "background")
              for (let lane = first; lane < end; lane++) {
                const task = list[lane]
                const top = lane * ROW_HEIGHT - offset
                const y = Math.max(0, top)
                const rowEnd = Math.min(height, top + ROW_HEIGHT)
                if (rowEnd <= y) continue

                const isSelected = task.id === activeId
                const isHovered = task.id === hoverId
                canvas.fillRect(
                  0,
                  y,
                  width,
                  rowEnd - y,
                  isSelected ? "accent/12" : isHovered ? "highlight/60" : lane % 2 === 0 ? "surface/60" : "background",
                )
                if (top >= 0) canvas.fillRect(0, top, width, 1, "border/55")

                const color = phaseColor(task.phase, light)
                if (task.milestone) {
                  canvas.fillRect(10, top + 12, 7, 7, color, 1.5, Math.PI / 4)
                } else {
                  canvas.fillRect(10, top + 13, 6, 6, color, 3)
                }

                canvas.fillText(task.title, 24, top + 8, {
                  font: isSelected ? labelFont() : captionFont(),
                  lineHeight: 16,
                  color: "text",
                  maxWidth: width - 66,
                  overflow: "ellipsis",
                })

                const durLabel = task.milestone ? "◆" : `${task.end - task.start}d`
                canvas.fillText(durLabel, width - 36, top + 8, {
                  font: captionFont(),
                  lineHeight: 16,
                  color: "mutedText",
                  maxWidth: 30,
                })
              }
              if (plotFocused()) {
                canvas.fillRect(0, 0, 2, height, "focusRing")
              }
            }}
          />
        </Col>

        {/* Virtualized Timeline Pane */}
        <Col grow={1} align="stretch">
          {/* Two-tier Date Scale Header */}
          <Rect
            height={HEADER_HEIGHT}
            style={{ fill: "panel", borderBottom: { width: 1, color: "border" } }}
            draw={(canvas, { width }) => {
              const offset = timelineWindow.visible.get()?.x ?? 0
              const projection = scale()
              const step = tickStep()
              const currentZoom = zoom()

              canvas.fillRect(0, 18, width, 1, "border/50")
              for (const span of SCHEDULE_MONTHS) {
                const startX = projection.toRange(span.startDay) - offset
                const endX = projection.toRange(span.endDay) - offset
                if (endX <= 0 || startX >= width) continue
                const labelX = Math.max(6, startX + 6)
                const avail = Math.min(width, endX) - labelX - 4
                if (startX > 0 && startX < width) {
                  canvas.fillRect(startX, 0, 1, 18, "border/70")
                }
                if (avail > 28) {
                  canvas.fillText(span.label, labelX, 2, {
                    font: labelFont(),
                    lineHeight: 15,
                    color: "text",
                    maxWidth: avail,
                    overflow: "ellipsis",
                  })
                }
              }

              const startTick = Math.max(0, Math.ceil(projection.toDomain(offset) / step) * step)
              const endDay = Math.min(SCHEDULE_DAYS, projection.toDomain(offset + width))
              for (let day = startTick; day < endDay; day += step) {
                const x = projection.toRange(day) - offset
                canvas.fillRect(x, HEADER_HEIGHT - 6, 1, 6, "border/80")
                if (width - x > 16) {
                  const text = currentZoom === "day" ? formatDayNumber(day) : formatShortDate(day)
                  canvas.fillText(text, x + 4, 20, {
                    font: captionFont(),
                    lineHeight: 16,
                    color: "mutedText",
                    maxWidth: width - x - 6,
                    overflow: "ellipsis",
                  })
                }
              }

              const todayX = projection.toRange(TODAY_DAY) - offset
              if (todayX >= 0 && todayX <= width) {
                canvas.fillRect(todayX - 2, HEADER_HEIGHT - 5, 5, 5, "accent", 2)
              }
            }}
          />

          {/* 2D Virtualized Gantt CanvasLayer */}
          <ScrollView
            axis="both"
            grow={1}
            layout={layout}
            controller={controller}
            windowRef={timelineWindow}
          >
            <CanvasLayer
              cursor={cursor()}
              accessibility={() => {
                const plot: AccessibilityProps = { key: "timeline", role: "img", label: "Gantt timeline" }
                const prepared = frame()
                const activeId = selectedId()
                if (!prepared) return plot
                return [
                  plot,
                  ...prepared.bars.map(({ task, lane }): AccessibilityProps => ({
                    key: task.id,
                    role: "button",
                    label: describeTask(task),
                    checked: task.id === activeId,
                    bounds: barBounds(task, lane, prepared),
                    onPress: () => setSelectedId(task.id),
                  })),
                ]
              }}
              draw={canvas => {
                const prepared = frame()
                if (!prepared) return
                drawTimeline(canvas, prepared, {
                  selectedId: selectedId(),
                  hoveredId: hoveredId(),
                  showDeps: showDeps(),
                  highlightCritical: highlightCritical(),
                  light: isLight(),
                  labelFont: captionFont(),
                })
              }}
              onFocus={() => setPlotFocused(true)}
              onBlur={() => setPlotFocused(false)}
              interact={interact(target => [
                target.on("pointermove", event => {
                  if (event.buttons === 0) handleTimelineHover(event)
                }),
                target.on("pointerdown", down => {
                  handleTimelinePointer(down)
                  const offMove = target.on("pointermove", mv => handleTimelinePointer(mv))
                  const finish = (ev: PointerInputEvent) => { offMove(); offUp(); offCancel(); handleTimelinePointer(ev) }
                  const offUp = target.on("pointerup", finish)
                  const offCancel = target.on("pointercancel", finish)
                }),
              ])}
              onPointerLeave={() => {
                if (!drag) {
                  setHoveredId(undefined)
                  setCursor("default")
                }
              }}
              onClick={event => {
                const prepared = frame()
                if (!prepared) return
                const hit = hitTestBar(event.position.x, event.position.y, prepared)
                if (hit) {
                  setSelectedId(hit.task.id)
                }
              }}
              onKeyDown={event => {
                const list = visibleTasks()
                if (list.length === 0) return
                if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                  event.preventDefault()
                  const currentId = selectedId()
                  const idx = currentId ? list.findIndex(t => t.id === currentId) : -1
                  const base = idx >= 0 ? idx : Math.floor((timelineWindow.visible.get()?.y ?? 0) / ROW_HEIGHT)
                  const nextIdx = Math.max(0, Math.min(list.length - 1, base + (event.key === "ArrowUp" ? -1 : 1)))
                  revealTaskById(list[nextIdx].id, "nearest")
                  return
                }
                if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                  event.preventDefault()
                  nudgeSelected(event.key === "ArrowLeft" ? -1 : 1)
                }
              }}
            />
          </ScrollView>
        </Col>
      </Row>
    </Col>
  )
}
