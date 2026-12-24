/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import {
  Col, DragOverlay, DropSlot, For, Rect, Resizer, Row, Seam, Show, Text,
  createDragDrop, createSignal,
} from "@sunglint/ui"
import { render } from "../../testing/src"

describe("Zero-footprint seam overlays (Seam, DropSlot, gap-neutral stacks)", () => {
  test("Seam and Resizer occupy 0px without doubling gap in Col and Row stacks", () => {
    const app = render(() => (
      <Col width={320} gap={16}>
        <Col gap={16}>
          <Rect height={30} accessibility={{ role: "button", label: "Row A" }} />
          <Seam axis="vertical" hitSize={12}>
            <Rect grow={1} accessibility={{ role: "text", label: "Mid Seam" }} />
          </Seam>
          <Rect height={30} accessibility={{ role: "button", label: "Row B" }} />
          <Seam axis="vertical" hitSize={12} align="end">
            <Rect grow={1} accessibility={{ role: "text", label: "Trail Seam" }} />
          </Seam>
        </Col>

        <Row height={40} gap={16} align="center">
          <Rect width={60} height={24} accessibility={{ role: "button", label: "Col A" }} />
          <Resizer
            axis="horizontal"
            value={60}
            onChange={() => {}}
            hitSize={10}
            ariaLabel="Col seam resizer"
          />
          <Rect width={60} height={24} accessibility={{ role: "button", label: "Col B" }} />
        </Row>
      </Col>
    ), { size: { width: 320, height: 240 } })

    try {
      // Col gap stays exact 16px (NOT 32px)
      const rowA = app.getByRole("button", { name: "Row A" })
      const rowB = app.getByRole("button", { name: "Row B" })
      expect(rowB.bounds.y - (rowA.bounds.y + rowA.bounds.height)).toBeCloseTo(16, 1)

      // Mid Seam is centered dead-middle in the 16px gap (center = 30 + 8 = 38; hitSize=12 => y = 32..44)
      const midSeam = app.getByRole("text", { name: "Mid Seam" })
      expect(midSeam.bounds.y + midSeam.bounds.height / 2).toBeCloseTo(rowA.bounds.y + rowA.bounds.height + 8, 1)

      // Trail Seam starts at the bottom of Row B without extending parent height
      const trailSeam = app.getByRole("text", { name: "Trail Seam" })
      expect(trailSeam.bounds.y).toBeCloseTo(rowB.bounds.y + rowB.bounds.height, 1)

      // Row gap stays exact 16px and Resizer straddles center of the 16px gap (x = 60 + 8 = 68)
      const colA = app.getByRole("button", { name: "Col A" })
      const colB = app.getByRole("button", { name: "Col B" })
      const resizer = app.getByRole("slider", { name: "Col seam resizer" })
      expect(colB.bounds.x - (colA.bounds.x + colA.bounds.width)).toBeCloseTo(16, 1)
      expect(resizer.bounds.x + resizer.bounds.width / 2).toBeCloseTo(colA.bounds.x + colA.bounds.width + 8, 1)
      // Horizontal seam inside align="center" Row stretches to full Row height (40px)
      expect(resizer.bounds.height).toBeCloseTo(40, 1)
    } finally {
      app.unmount()
    }
  })

  test("Seam supports partial-length hover-revealed block inserters with zero footprint at rest", () => {
    let inserted = 0
    const app = render(() => (
      <Col width={300} gap={12}>
        <Rect height={40} accessibility={{ role: "button", label: "Block 1" }} />
        <Seam axis="vertical" hitSize={14} length={100}>
          {({ hovered }) => (
            <Show when={hovered.get()}>
              <Row grow={1} align="center" justify="center">
                <Rect
                  width={80}
                  height={20}
                  accessibility={{ role: "button", label: "Insert Block", onPress: () => { inserted++ } }}
                  onClick={() => { inserted++ }}
                />
              </Row>
            </Show>
          )}
        </Seam>
        <Rect height={40} accessibility={{ role: "button", label: "Block 2" }} />
      </Col>
    ), { size: { width: 300, height: 160 } })

    try {
      const b1 = app.getByRole("button", { name: "Block 1" })
      const b2 = app.getByRole("button", { name: "Block 2" })
      // Gap remains exact 12px
      expect(b2.bounds.y - (b1.bounds.y + b1.bounds.height)).toBeCloseTo(12, 1)

      // Nothing mounted at rest
      expect(app.queryByRole("button", { name: "Insert Block" })).toBeNull()

      const seamMidY = b1.bounds.y + b1.bounds.height + 6

      // Hover outside the centered 100px span (x = 20, outside [100..200]) does NOT reveal
      app.hover({ x: 20, y: seamMidY })
      expect(app.queryByRole("button", { name: "Insert Block" })).toBeNull()

      // Hover inside the centered 100px span (x = 150) reveals the inserter button
      app.hover({ x: 150, y: seamMidY })
      const btn = app.getByRole("button", { name: "Insert Block" })
      expect(btn).not.toBeNull()
      expect(app.click(btn)).toBe(true)
      expect(inserted).toBe(1)

      // Leaving hides it again
      app.hover(undefined)
      expect(app.queryByRole("button", { name: "Insert Block" })).toBeNull()
    } finally {
      app.unmount()
    }
  })

  test("DropSlot provides zero-footprint DnD insertion slots that beat container targets and reorder lists cleanly", () => {
    const dnd = createDragDrop<string>()
    const [items, setItems] = createSignal<readonly string[]>(["Alpha", "Beta", "Gamma"])
    const drops: string[] = []
    let clickedBeta = 0

    const moveToSlot = (id: string, targetIndex: number) => {
      drops.push(`${id}->${targetIndex}`)
      setItems(prev => {
        const from = prev.indexOf(id)
        if (from < 0) return prev
        const next = prev.filter(item => item !== id)
        const adjusted = from < targetIndex ? targetIndex - 1 : targetIndex
        next.splice(Math.max(0, Math.min(next.length, adjusted)), 0, id)
        return next
      })
    }

    const app = render(() => {
      const containerDrop = dnd.dropTarget({
        id: "column",
        accepts: "card",
        priority: 0,
        onDrop: e => drops.push(`column:${e.data}`),
      })

      return (
        <Col {...containerDrop.props} width={260} height={240} gap={12}>
          <DropSlot
            controller={dnd}
            id="slot-0"
            accepts="card"
            hitSize={16}
            onDrop={e => moveToSlot(e.data, 0)}
          />
          <For each={items()} itemKey={id => id}>
            {(id, idx) => {
              const drag = dnd.draggable({
                type: "card",
                data: id,
                threshold: 4,
              })
              return (
                <>
                  <Rect
                    {...drag.props}
                    height={36}
                    accessibility={{ role: "button", label: id }}
                    onClick={() => { if (id === "Beta") clickedBeta++ }}
                  >
                    <Text text={id} accessibility={false} />
                  </Rect>
                  <DropSlot
                    controller={dnd}
                    id={`slot-${idx() + 1}`}
                    accepts="card"
                    hitSize={16}
                    onDrop={e => moveToSlot(e.data, idx() + 1)}
                  />
                </>
              )
            }}
          </For>
          <DragOverlay controller={dnd} />
        </Col>
      )
    }, { size: { width: 260, height: 240 } })

    try {
      const alpha = app.getByRole("button", { name: "Alpha" })
      const beta = app.getByRole("button", { name: "Beta" })
      const gamma = app.getByRole("button", { name: "Gamma" })

      // Exact 12px gaps preserved despite DropSlots before, between, and after every card
      expect(beta.bounds.y - (alpha.bounds.y + alpha.bounds.height)).toBeCloseTo(12, 1)
      expect(gamma.bounds.y - (beta.bounds.y + beta.bounds.height)).toBeCloseTo(12, 1)

      // DropSlots are pointerEvents="none" so clicking cards is never obstructed
      expect(app.click(beta)).toBe(true)
      expect(clickedBeta).toBe(1)

      // Drag Alpha onto the seam between Beta and Gamma (slot-2, centered at beta.bottom + 6)
      const alphaCenter = { x: alpha.bounds.x + alpha.bounds.width / 2, y: alpha.bounds.y + alpha.bounds.height / 2 }
      const betweenBetaGamma = { x: beta.bounds.x + beta.bounds.width / 2, y: beta.bounds.y + beta.bounds.height + 6 }
      app.drag(alphaCenter, betweenBetaGamma)

      expect(drops).toEqual(["Alpha->2"])
      expect(items()).toEqual(["Beta", "Alpha", "Gamma"])
    } finally {
      app.unmount()
    }
  })

  test("DropSlot supports horizontal axis inside Row with gap", () => {
    const dnd = createDragDrop<string>()
    const dropped: string[] = []

    const app = render(() => {
      const dragA = dnd.draggable({ type: "chip", data: "A", threshold: 4 })
      return (
        <Row width={300} height={48} gap={14} align="center">
          <Rect {...dragA.props} width={60} height={32} accessibility={{ role: "button", label: "Chip A" }} />
          <DropSlot
            controller={dnd}
            axis="horizontal"
            id="after-a"
            accepts="chip"
            hitSize={16}
            onDrop={e => dropped.push(`${e.data}@${e.targetId}`)}
          />
          <Rect width={60} height={32} accessibility={{ role: "button", label: "Chip B" }} />
          <DragOverlay controller={dnd} />
        </Row>
      )
    }, { size: { width: 300, height: 48 } })

    try {
      const chipA = app.getByRole("button", { name: "Chip A" })
      const chipB = app.getByRole("button", { name: "Chip B" })
      expect(chipB.bounds.x - (chipA.bounds.x + chipA.bounds.width)).toBeCloseTo(14, 1)

      app.drag(
        { x: chipA.bounds.x + chipA.bounds.width / 2, y: chipA.bounds.y + chipA.bounds.height / 2 },
        { x: chipA.bounds.x + chipA.bounds.width + 7, y: 24 },
      )
      expect(dropped).toEqual(["A@after-a"])
    } finally {
      app.unmount()
    }
  })
})
