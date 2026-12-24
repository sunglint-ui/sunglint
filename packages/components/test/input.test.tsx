/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Show, createSignal } from "@sunglint/ui"
import { FineTree, type HostNode } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import { Button, Field, Input, InputGroup, inputVariants } from "../src"

describe("Input", () => {
  test("types text, navigates with arrows/Home/End, selects all, undoes/redoes, submits on Enter, and respects maxLength", () => {
    const [val, setVal] = createSignal("")
    const submitted: string[] = []

    const app = render(() => (
      <Col width={260} padding={16}>
        <Field label="Project Name">
          <Input
            placeholder="my-app"
            maxLength={20}
            value={val()}
            onChange={setVal}
            onSubmit={v => submitted.push(v)}
          />
        </Field>
      </Col>
    ))
    try {
      const box = app.getByRole("textbox", { name: "Project Name" })
      expect(box.value).toBe("")
      expect(box.multiline).toBe(false)

      // Click to focus and type text
      expect(app.click(box)).toBe(true)
      expect(app.getByRole("textbox", { name: "Project Name" }).focused).toBe(true)

      expect(app.typeText("hello world")).toBe(true)
      expect(val()).toBe("hello world")

      // Backspace deletes last char
      expect(app.pressKey("Backspace")).toBe(true)
      expect(val()).toBe("hello worl")

      // Home + insert prefix
      expect(app.pressKey("Home")).toBe(true)
      expect(app.typeText("hi ")).toBe(true)
      expect(val()).toBe("hi hello worl")

      // Select all (Cmd+A) + replace
      expect(app.pressKey("a", { metaKey: true })).toBe(true)
      expect(app.typeText("sunglint-app")).toBe(true)
      expect(val()).toBe("sunglint-app")

      // Undo (Cmd+Z) restores previous value, Redo (Cmd+Shift+Z) reapplies
      expect(app.pressKey("z", { metaKey: true })).toBe(true)
      expect(val()).toBe("hi hello worl")
      expect(app.pressKey("z", { metaKey: true, shiftKey: true })).toBe(true)
      expect(val()).toBe("sunglint-app")

      // Max length truncates overflow
      expect(app.typeText("-123456789012345")).toBe(true)
      expect(val().length).toBe(20)

      // Enter triggers onSubmit without adding newline
      expect(app.pressKey("Enter")).toBe(true)
      expect(submitted).toEqual([val()])
    } finally {
      app.unmount()
    }
  })

  test("supports password masking, InputGroup composition, sizes, disabled, and readOnly", () => {
    const [secret, setSecret] = createSignal("s3cr3t")
    const [query, setQuery] = createSignal("gpu")
    const [ro, setRo] = createSignal("locked-text")

    const app = render(() => (
      <Col width={260} padding={16} gap={12}>
        <Input ariaLabel="Password" type="password" size="sm" value={secret()} onChange={setSecret} />
        <InputGroup>
          <Input ariaLabel="Search" type="search" value={query()} onChange={setQuery} />
          <Show when={query().length > 0}>
            <Button variant="ghost" size="icon-sm" ariaLabel="Clear" onPress={() => setQuery("")}>×</Button>
          </Show>
        </InputGroup>
        <Input ariaLabel="Read Only" readOnly value={ro()} onChange={setRo} />
        <Input ariaLabel="Disabled" disabled value="nope" />
      </Col>
    ))
    try {
      // Password masks accessible value
      const pw = app.getByRole("textbox", { name: "Password" })
      expect(pw.value).toBe("••••••")

      // Composed clear button inside InputGroup clears search input
      const clearBtn = app.getByRole("button", { name: "Clear" })
      expect(app.click(clearBtn)).toBe(true)
      expect(query()).toBe("")

      // Read-only focuses but ignores edits
      const roBox = app.getByRole("textbox", { name: "Read Only" })
      expect(app.click(roBox)).toBe(true)
      app.typeText("extra")
      app.pressKey("Backspace")
      expect(ro()).toBe("locked-text")

      // Disabled exposes disabled state and ignores typing
      const dis = app.getByRole("textbox", { name: "Disabled" })
      expect(dis.disabled).toBe(true)
    } finally {
      app.unmount()
    }
  })

  test("respects explicit width and maxWidth constraints inside stretched Col containers", () => {
    const [a, setA] = createSignal("compact")
    const [b, setB] = createSignal("capped")

    const app = render(() => (
      <Col width={520} padding={16} gap={12}>
        <Input ariaLabel="Fixed" width={200} value={a()} onChange={setA} />
        <Input ariaLabel="Capped" maxWidth={260} value={b()} onChange={setB} />
      </Col>
    ))
    try {
      const fixed = app.getByRole("textbox", { name: "Fixed" })
      // Box width 200 minus px-2.5 (20px)
      expect(fixed.bounds.width).toBe(180)

      const capped = app.getByRole("textbox", { name: "Capped" })
      expect(capped.bounds.width).toBeLessThanOrEqual(240)
    } finally {
      app.unmount()
    }
  })

  test("supports compiled class/classList overrides", () => {
    const [accented, setAccented] = createSignal(false)
    const tree = new FineTree(() => {}, () => {})

    tree.mount(() => (
      <Col>
        <Input
          ariaLabel="Styled"
          value="hi"
          class="rounded-full bg-panel border border-border"
          classList={{ "border border-emerald-500": accented() }}
        />
      </Col>
    ))

    const root = tree.root.children[0] as HostNode
    const styled = root.children[0]
    const styledProps = () => styled.spec.props as Record<string, any>
    expect(styledProps().style.radius).toBe(Number.MAX_SAFE_INTEGER)
    expect(styledProps().style.fill).toBe("panel")
    expect(styledProps().style.border).toEqual({ width: 1, color: "border" })
    setAccented(true)
    expect(styledProps().style.border).toEqual({ width: 1, color: "emerald-500" })
    expect(inputVariants({ size: "lg" })).toBeDefined()
  })

  test("supports autoFocus, selectOnFocus, onKeyDown (Escape), and onFocusChange", () => {
    const [val, setVal] = createSignal("old-name.md")
    const focusLog: boolean[] = []
    let escaped = false

    const app = render(() => (
      <Col width={400} padding={16}>
        <Input
          ariaLabel="Inline Rename"
          value={val()}
          onChange={setVal}
          autoFocus
          selectOnFocus
          onFocusChange={focused => focusLog.push(focused)}
          onKeyDown={event => {
            if (event.key === "Escape") {
              event.preventDefault()
              escaped = true
              return true
            }
          }}
        />
      </Col>
    ))
    try {
      expect(focusLog).toEqual([true])
      // Typing immediately replaces the auto-selected initial value
      expect(app.typeText("new-name.md")).toBe(true)
      expect(val()).toBe("new-name.md")
      // Escape is delivered to onKeyDown while focused
      expect(app.pressKey("Escape")).toBe(true)
      expect(escaped).toBe(true)
    } finally {
      app.unmount()
    }
  })
})
