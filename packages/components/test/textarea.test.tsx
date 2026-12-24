/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, createSignal } from "@sunglint/ui"
import { FineTree, type HostNode } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import { Field, Textarea, textareaVariants } from "../src"

describe("Textarea", () => {
  test("inserts newlines on Enter, navigates lines with ArrowUp/ArrowDown, submits on Cmd+Enter, and supports wheel scroll", () => {
    const [text, setText] = createSignal("")
    const submitted: string[] = []

    const app = render(() => (
      <Col width={260} padding={16}>
        <Field label="Notes">
          <Textarea
            rows={3}
            maxLength={200}
            value={text()}
            onChange={setText}
            onSubmit={v => submitted.push(v)}
          />
        </Field>
      </Col>
    ))
    try {
      const box = app.getByRole("textbox", { name: "Notes" })
      expect(box.multiline).toBe(true)
      expect(box.bounds.height).toBe(3 * 20 + 16)

      expect(app.click(box)).toBe(true)
      expect(app.typeText("first line")).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(app.typeText("second line")).toBe(true)
      expect(text()).toBe("first line\nsecond line")

      // ArrowUp moves to line 1, End goes to end of line 1, insert text there
      expect(app.pressKey("ArrowUp")).toBe(true)
      expect(app.pressKey("End")).toBe(true)
      expect(app.typeText("!")).toBe(true)
      expect(text()).toBe("first line!\nsecond line")

      // Cmd+Enter triggers onSubmit
      expect(app.pressKey("Enter", { metaKey: true })).toBe(true)
      expect(submitted).toEqual(["first line!\nsecond line"])
    } finally {
      app.unmount()
    }
  })

  test("grows height dynamically when autoResize is enabled and clamps at maxRows", () => {
    const [bio, setBio] = createSignal("line 1")

    const app = render(() => (
      <Col width={240} padding={16}>
        <Textarea
          ariaLabel="Bio"
          rows={2}
          maxRows={4}
          autoResize
          value={bio()}
          onChange={setBio}
        />
      </Col>
    ))
    try {
      const initial = app.getByRole("textbox", { name: "Bio" }).bounds.height
      expect(initial).toBe(2 * 20 + 16)

      setBio("line 1\nline 2\nline 3")
      app.flush()
      const threeLines = app.getByRole("textbox", { name: "Bio" }).bounds.height
      expect(threeLines).toBe(3 * 20 + 16)

      // Beyond maxRows (4) clamps at 4 * 20 + 16 = 96
      setBio("1\n2\n3\n4\n5\n6\n7")
      app.flush()
      const clamped = app.getByRole("textbox", { name: "Bio" }).bounds.height
      expect(clamped).toBe(4 * 20 + 16)
    } finally {
      app.unmount()
    }
  })

  test("contains wheel scrolling at both ends when scrollable and lets non-scrollable textareas bubble", () => {
    const longLines = Array.from({ length: 12 }, (_, i) => `Line ${i + 1}`).join("\n")
    const [longText, setLongText] = createSignal(longLines)
    const [shortText, setShortText] = createSignal("One short line")

    const app = render(() => (
      <Col width={260} padding={16} gap={12}>
        <Textarea ariaLabel="Scrollable" rows={3} value={longText()} onChange={setLongText} />
        <Textarea ariaLabel="Short" rows={3} value={shortText()} onChange={setShortText} />
      </Col>
    ))
    try {
      const scrollable = app.getByRole("textbox", { name: "Scrollable" })
      const short = app.getByRole("textbox", { name: "Short" })

      // At top (scrollY = 0), upward wheel is still consumed (matching ScrollView)
      expect(app.scroll(scrollable, -60)).toBe(true)
      // Scrolling past the bottom consumes wheel instead of leaking to the page
      expect(app.scroll(scrollable, 500)).toBe(true)
      expect(app.scroll(scrollable, 120)).toBe(true)

      // Non-scrollable textarea does not hijack page wheel scrolling
      expect(app.scroll(short, 60)).toBe(false)
    } finally {
      app.unmount()
    }
  })

  test("supports interactive drag resizing via bottom-right corner grip", () => {
    const [vText, setVText] = createSignal("Vertical resize")
    const [bText, setBText] = createSignal("Both resize")

    const app = render(() => (
      <Col width={460} padding={16} gap={12}>
        <Textarea ariaLabel="Vertical" rows={3} resize="vertical" value={vText()} onChange={setVText} />
        <Textarea ariaLabel="Both" rows={3} width={260} resize="both" value={bText()} onChange={setBText} />
      </Col>
    ))
    try {
      const vBox = app.getByRole("textbox", { name: "Vertical" })
      const vStart = { ...vBox.bounds }
      expect(vStart.height).toBe(3 * 20 + 16)

      // Drag bottom-right corner down by 60px (width stays unchanged for resize="vertical")
      const vGrip = { x: vStart.x + vStart.width - 6, y: vStart.y + vStart.height - 6 }
      expect(app.drag(vGrip, { x: vGrip.x + 40, y: vGrip.y + 60 })).toBe(true)
      const vAfter = app.getByRole("textbox", { name: "Vertical" }).bounds
      expect(vAfter.height).toBe(vStart.height + 60)
      expect(vAfter.width).toBe(vStart.width)

      // Drag bottom-right corner of resize="both" right by 80px and down by 40px
      const bBox = app.getByRole("textbox", { name: "Both" })
      const bStart = { ...bBox.bounds }
      expect(bStart.width).toBe(260)
      const bGrip = { x: bStart.x + bStart.width - 6, y: bStart.y + bStart.height - 6 }
      expect(app.drag(bGrip, { x: bGrip.x + 80, y: bGrip.y + 40 })).toBe(true)
      const bAfter = app.getByRole("textbox", { name: "Both" }).bounds
      expect(bAfter.width).toBe(340)
      expect(bAfter.height).toBe(bStart.height + 40)
    } finally {
      app.unmount()
    }
  })

  test("supports compiled class/classList overrides", () => {
    const [active, setActive] = createSignal(false)
    const tree = new FineTree(() => {}, () => {})

    tree.mount(() => (
      <Col>
        <Textarea
          ariaLabel="Styled area"
          value="hello"
          class="h-40 rounded-2xl bg-panel border border-border"
          classList={{ "border border-sky-500": active() }}
        />
      </Col>
    ))

    const root = tree.root.children[0] as HostNode
    const styled = root.children[0]
    const styledProps = () => styled.spec.props as Record<string, any>
    expect(styledProps().style.radius).toBe(16)
    expect(styledProps().style.fill).toBe("panel")
    expect(styledProps().height).toBe(160)
    expect(styledProps().style.border).toEqual({ width: 1, color: "border" })
    setActive(true)
    expect(styledProps().style.border).toEqual({ width: 1, color: "sky-500" })
    expect(textareaVariants({ focused: true })).toBeDefined()
  })
})
