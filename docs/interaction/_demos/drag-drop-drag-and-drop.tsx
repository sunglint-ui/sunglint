import { Col, DragOverlay, For, Row, Text, createDragDrop, createSignal, spring } from "@sunglint/ui"

type Lane = "backlog" | "active"

interface Task {
  readonly id: string
  readonly title: string
  readonly lane: Lane
}

export default function DragDropBoardDemo() {
  const [tasks, setTasks] = createSignal<readonly Task[]>([
    { id: "t1", title: "Wire macOS File Drop", lane: "backlog" },
    { id: "t2", title: "Build DragOverlay", lane: "backlog" },
    { id: "t3", title: "Verify WebGPU FLIP", lane: "active" },
  ])

  const dnd = createDragDrop<Task>()

  const moveTask = (task: Task, lane: Lane) => {
    setTasks(prev => prev.map(item => (item.id === task.id ? { ...item, lane } : item)))
  }

  const lanes: readonly { id: Lane; label: string }[] = [
    { id: "backlog", label: "Backlog" },
    { id: "active", label: "In Progress" },
  ]

  return (
    <Row class="gap-3">
      {lanes.map(lane => {
        const drop = dnd.dropTarget({
          id: lane.id,
          accepts: "task",
          onDrop: event => moveTask(event.data, lane.id),
        })
        const laneItems = () => tasks().filter(t => t.lane === lane.id)
        return (
          <Col
            {...drop.props}
            grow={1}
            minHeight={164}
            class="p-3 gap-2 rounded-xl"
            classList={{
              "bg-highlight border border-accent": drop.isOver(),
              "bg-panel border border-border": !drop.isOver(),
            }}
          >
            <Row class="items-center justify-between">
              <Text text={lane.label} class="text-xs font-semibold text-text" />
              <Row class="h-5 px-2 items-center rounded-full bg-surface border border-border">
                <Text text={`${laneItems().length}`} class="text-xs font-medium leading-none text-text" />
              </Row>
            </Row>
            <For each={laneItems()} itemKey={t => t.id}>
              {task => {
                const drag = dnd.draggable({
                  type: "task",
                  data: task,
                  preview: item => (
                    <Row class="px-3 py-2 rounded-lg bg-accent shadow-lg">
                      <Text text={item.title} class="text-xs font-semibold text-on-accent" />
                    </Row>
                  ),
                })
                return (
                  <Row
                    {...drag.props}
                    opacity={drag.isDragging() ? 0.35 : 1}
                    layoutTransition={spring({ responseMs: 260, dampingRatio: 0.82 })}
                    class="px-3 py-2 rounded-lg bg-surface border border-border"
                  >
                    <Text text={task.title} class="text-xs text-text" />
                  </Row>
                )
              }}
            </For>
          </Col>
        )
      })}
      <DragOverlay controller={dnd} />
    </Row>
  )
}
