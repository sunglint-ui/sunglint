/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import {
  Col, DragOverlay, Rect, Row, Text, createDragDrop, createSignal,
} from "@sunglint/ui"
import { render } from "../../testing/src/index"

describe("In-app Drag & Drop protocol (createDragDrop & DragOverlay)", () => {
  test("drags a card across drop targets with threshold, hover state, preview overlay, and drop delivery", () => {
    const events: string[] = []
    let clicks = 0
    const dnd = createDragDrop<{ id: string; title: string }>()
    let cardDrag!: ReturnType<typeof dnd.draggable>
    let todoDrop!: ReturnType<typeof dnd.dropTarget>
    let doneDrop!: ReturnType<typeof dnd.dropTarget>
    let archiveDrop!: ReturnType<typeof dnd.dropTarget>

    const view = render(() => {
      cardDrag = dnd.draggable({
        type: "card",
        data: { id: "c1", title: "Ship DnD" },
        threshold: 6,
        preview: item => (
          <Rect width={120} height={36} accessibility={{ role: "region", label: `Ghost:${item.title}` }}>
            <Text text={item.title} />
          </Rect>
        ),
        onDragStart: drag => events.push(`start:${drag.data.id}`),
        onDragEnd: res => events.push(`end:${res.dropped ? res.targetId : "none"}`),
      })

      todoDrop = dnd.dropTarget({
        id: "todo",
        accepts: "card",
        onDragEnter: e => events.push(`enter:todo:${e.data.id}`),
        onDragLeave: e => events.push(`leave:todo:${e.data.id}`),
        onDrop: e => events.push(`drop:todo:${e.data.id}`),
      })

      doneDrop = dnd.dropTarget({
        id: "done",
        accepts: ["card", "task"],
        onDragEnter: e => events.push(`enter:done:${e.data.id}`),
        onDragOver: e => {
          expect(e.localPoint.x).toBeGreaterThanOrEqual(0)
          expect(e.localPoint.y).toBeGreaterThanOrEqual(0)
        },
        onDragLeave: e => events.push(`leave:done:${e.data.id}`),
        onDrop: e => events.push(`drop:done:${e.data.id}`),
      })

      archiveDrop = dnd.dropTarget({
        id: "archive",
        accepts: "other-type",
        onDrop: () => events.push("drop:archive"),
      })

      return (
        <Row width={600} height={200} gap={20}>
          <Col {...todoDrop.props} width={180} height={180}>
            <Rect
              {...cardDrag.props}
              width={160}
              height={40}
              accessibility={{ role: "button", label: "Card c1" }}
              onClick={() => { clicks++ }}
            />
          </Col>
          <Col {...doneDrop.props} width={180} height={180} />
          <Col {...archiveDrop.props} width={180} height={180} />
          <DragOverlay controller={dnd} />
        </Row>
      )
    }, { size: { width: 600, height: 200 } })

    try {
      // Plain click below threshold does not start drag.
      view.click({ x: 80, y: 20 })
      expect(clicks).toBe(1)
      expect(events).toEqual([])
      expect(dnd.active()).toBeUndefined()
      expect(view.queryByLabel("Ghost:Ship DnD")).toBeNull()

      // Drag from todo (80, 20) into done (290, 90).
      view.drag({ x: 80, y: 20 }, { x: 290, y: 90 })
      expect(events).toEqual([
        "start:c1",
        "enter:done:c1",
        "drop:done:c1",
        "end:done",
      ])
      expect(dnd.active()).toBeUndefined()
      expect(cardDrag.isDragging()).toBe(false)
      expect(doneDrop.isOver()).toBe(false)
      expect(view.queryByLabel("Ghost:Ship DnD")).toBeNull()

      // Drag onto rejecting target ("archive" only accepts "other-type").
      events.length = 0
      view.drag({ x: 80, y: 20 }, { x: 480, y: 90 })
      expect(events).toEqual([
        "start:c1",
        "end:none",
      ])
    } finally {
      view.unmount()
    }
  })

  test("overlapping drop targets prefer higher priority and smaller nested target on tie", () => {
    const droppedOn: string[] = []
    const dnd = createDragDrop<string>()

    const view = render(() => {
      const source = dnd.draggable({ type: "item", data: "x", threshold: 4 })
      const outer = dnd.dropTarget({
        id: "outer",
        accepts: "item",
        onDrop: e => droppedOn.push(e.targetId!),
      })
      const inner = dnd.dropTarget({
        id: "inner",
        accepts: "item",
        onDrop: e => droppedOn.push(e.targetId!),
      })
      const highPriority = dnd.dropTarget({
        id: "high",
        accepts: "item",
        priority: 10,
        onDrop: e => droppedOn.push(e.targetId!),
      })

      return (
        <Row width={600} height={200} gap={20}>
          <Rect {...source.props} width={80} height={40} />
          <Col {...outer.props} width={200} height={180} padding={20}>
            <Rect {...inner.props} width={100} height={60} />
          </Col>
          <Col {...highPriority.props} width={200} height={180} padding={20}>
            <Rect {...dnd.dropTarget({ id: "low", accepts: "item", onDrop: e => droppedOn.push(e.targetId!) }).props} width={100} height={60} />
          </Col>
        </Row>
      )
    }, { size: { width: 600, height: 200 } })

    try {
      // Drop inside inner (nested inside outer, equal priority -> smaller area "inner" wins).
      view.drag({ x: 40, y: 20 }, { x: 150, y: 50 })
      expect(droppedOn).toEqual(["inner"])

      // Drop inside outer outside inner -> "outer" wins.
      view.drag({ x: 40, y: 20 }, { x: 150, y: 150 })
      expect(droppedOn).toEqual(["inner", "outer"])

      // Drop inside "low" nested inside "high" (priority 10 > 0 -> "high" wins).
      view.drag({ x: 40, y: 20 }, { x: 360, y: 50 })
      expect(droppedOn).toEqual(["inner", "outer", "high"])
    } finally {
      view.unmount()
    }
  })

  test("cancel() aborts an active drag without firing onDrop", () => {
    const events: string[] = []
    const [disabled, setDisabled] = createSignal(false)
    const dnd = createDragDrop<string>()

    const view = render(() => {
      const source = dnd.draggable({
        type: "chip",
        data: "alpha",
        disabled,
        threshold: 4,
        onDragStart: () => {
          events.push("start")
          dnd.cancel()
        },
        onDragEnd: res => events.push(`end:${res.dropped}`),
      })
      const target = dnd.dropTarget({
        id: "zone",
        accepts: "chip",
        onDrop: () => events.push("drop"),
      })
      return (
        <Row width={400} height={100} gap={20}>
          <Rect {...source.props} width={80} height={40} />
          <Rect {...target.props} width={160} height={80} />
        </Row>
      )
    }, { size: { width: 400, height: 100 } })

    try {
      view.drag({ x: 40, y: 20 }, { x: 160, y: 40 })
      expect(events).toEqual(["start", "end:false"])

      // Disabled draggable ignores drag gestures.
      events.length = 0
      setDisabled(true)
      view.drag({ x: 40, y: 20 }, { x: 160, y: 40 })
      expect(events).toEqual([])
    } finally {
      view.unmount()
    }
  })
})
