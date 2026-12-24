/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Overlay, Rect, Row, Text, createSignal, type DragOverEvent, type DropEvent, type DroppedFile } from "@sunglint/ui"
import { render } from "@sunglint/testing"

function mockFile(name: string, content: string, type = "text/markdown"): DroppedFile {
  const bytes = new TextEncoder().encode(content)
  return {
    name,
    size: bytes.byteLength,
    type,
    async text() { return content },
    async arrayBuffer() { return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) },
  }
}

describe("external drag & drop", () => {
  test("dispatches enter, over, leave, and drop with local coordinates and file payload", async () => {
    const phases: DragOverEvent["phase"][] = []
    let dropped: DropEvent | undefined

    const view = render(() => (
      <Col padding={20}>
        <Col
          width={240}
          height={120}
          onDragOver={event => {
            phases.push(event.phase)
            if (event.phase !== "leave") event.accept("copy")
          }}
          onDrop={event => {
            dropped = event
          }}
        >
          <Text text="Drop zone" />
        </Col>
      </Col>
    ), { size: { width: 400, height: 300 } })

    try {
      expect(view.dragOver({ x: 80, y: 60 }, { types: ["Files"], items: [{ kind: "file", type: "text/markdown" }] })).toBe("copy")
      expect(view.dragOver({ x: 100, y: 70 }, { types: ["Files"], items: [{ kind: "file", type: "text/markdown" }] })).toBe("copy")
      expect(phases).toEqual(["enter", "over"])

      const md = mockFile("notes.md", "# Hello\n")
      expect(view.drop({ x: 100, y: 70 }, { files: [md], text: "fallback" })).toBe(true)
      expect(phases).toEqual(["enter", "over", "leave"])
      expect(dropped).toBeDefined()
      expect(dropped!.position).toEqual({ x: 80, y: 50 })
      expect(dropped!.canvasPosition).toEqual({ x: 100, y: 70 })
      expect(dropped!.files).toHaveLength(1)
      expect(dropped!.files[0].name).toBe("notes.md")
      expect(await dropped!.files[0].text()).toBe("# Hello\n")
      expect(dropped!.text).toBe("fallback")
      expect(dropped!.getData("text/plain")).toBe("fallback")
    } finally {
      view.unmount()
    }
  })

  test("switches drop targets cleanly and respects accept/reject and default onDrop acceptance", () => {
    const log: string[] = []

    const view = render(() => (
      <Row>
        <Rect
          width={100}
          height={100}
          onDragOver={event => {
            log.push(`left:${event.phase}`)
            if (event.phase !== "leave" && event.types.includes("text/plain")) event.accept("move")
            else event.reject()
          }}
          onDrop={() => { log.push("left:drop") }}
        />
        <Rect
          width={100}
          height={100}
          onDrop={() => { log.push("right:drop") }}
        />
      </Row>
    ), { size: { width: 240, height: 120 } })

    try {
      expect(view.dragOver({ x: 50, y: 50 }, { types: ["Files"] })).toBe("none")
      expect(view.dragOver({ x: 50, y: 50 }, { types: ["text/plain"] })).toBe("move")
      expect(view.dragOver({ x: 150, y: 50 }, { types: ["Files"] })).toBe("copy")
      view.dragLeave()
      expect(log).toEqual(["left:enter", "left:over", "left:leave"])
      expect(view.drop({ x: 150, y: 50 }, { text: "hello" })).toBe(true)
      expect(log.at(-1)).toBe("right:drop")
    } finally {
      view.unmount()
    }
  })

  test("overlay drop target intercepts drops over underlying targets", () => {
    const [open, setOpen] = createSignal(true)
    const hits: string[] = []

    const view = render(() => (
      <Col width={300} height={200} onDrop={() => { hits.push("base") }}>
        <Overlay open={open()} modal placement={{ kind: "viewport", x: 0, y: 0 }}>
          <Rect width={200} height={120} onDrop={() => { hits.push("overlay") }} />
        </Overlay>
      </Col>
    ), { size: { width: 300, height: 200 } })

    try {
      expect(view.drop({ x: 50, y: 50 }, { text: "a" })).toBe(true)
      expect(hits).toEqual(["overlay"])
      setOpen(false)
      expect(view.drop({ x: 50, y: 50 }, { text: "b" })).toBe(true)
      expect(hits).toEqual(["overlay", "base"])
    } finally {
      view.unmount()
    }
  })
})
