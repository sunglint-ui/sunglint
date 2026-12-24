/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Text, createSignal } from "@sunglint/ui"
import { FineTree, type HostNode } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import { Label, Switch, switchTrackVariants } from "../src"

describe("Switch", () => {
  test("toggles via click, composed Label click, Space, and Enter, and blocks input when disabled", () => {
    const [enabled, setEnabled] = createSignal(false)
    const [disabled, setDisabled] = createSignal(false)

    const app = render(() => (
      <Label text="Airplane Mode" disabled={disabled()} class="gap-2.5">
        <Switch checked={enabled()} disabled={disabled()} onChange={setEnabled} />
        <Text text="Airplane Mode" accessibility={false} class="text-sm font-medium text-text" />
      </Label>
    ))
    try {
      const sw = app.getByRole("switch", { name: "Airplane Mode" })
      expect(sw.checked).toBe(false)
      expect(sw.bounds.width).toBe(36)
      expect(sw.bounds.height).toBe(20)

      expect(app.click(sw)).toBe(true)
      expect(enabled()).toBe(true)
      expect(app.getByRole("switch", { name: "Airplane Mode" }).checked).toBe(true)

      expect(app.pressKey(" ")).toBe(true)
      expect(enabled()).toBe(false)

      expect(app.pressKey("Enter")).toBe(true)
      expect(enabled()).toBe(true)

      expect(app.click({ x: sw.bounds.x + 60, y: sw.bounds.y + 8 })).toBe(true)
      expect(enabled()).toBe(false)

      setDisabled(true)
      app.flush()
      expect(app.getByRole("switch", { name: "Airplane Mode" }).disabled).toBe(true)
      app.click(app.getByRole("switch", { name: "Airplane Mode" }))
      app.pressKey(" ")
      expect(enabled()).toBe(false)
    } finally {
      app.unmount()
    }
  })

  test("supports compact sm size and standalone ariaLabel", () => {
    const [active, setActive] = createSignal(true)
    const app = render(() => (
      <Col gap={8}>
        <Switch ariaLabel="Auto save" size="sm" checked={active()} onChange={setActive} />
      </Col>
    ))
    try {
      const sw = app.getByRole("switch", { name: "Auto save" })
      expect(sw.checked).toBe(true)
      expect(sw.bounds.width).toBe(32)
      expect(sw.bounds.height).toBe(18)
      app.click(sw)
      expect(active()).toBe(false)
    } finally {
      app.unmount()
    }
  })

  test("supports compiled class/classList overrides on single Rect track host", () => {
    const [on, setOn] = createSignal(false)
    const tree = new FineTree(() => {}, () => {})

    tree.mount(() => (
      <Col>
        <Switch
          ariaLabel="Custom track"
          checked={on()}
          class="w-11 h-6 rounded-full bg-panel border border-border"
          classList={{ "bg-emerald-500 border border-emerald-500": on() }}
        />
        <Switch ariaLabel="Checked default" checked={true} />
        <Switch ariaLabel="Checked disabled" checked={true} disabled />
      </Col>
    ))

    const root = tree.root.children[0] as HostNode
    const [trackNode, checkedNode, disabledCheckedNode] = root.children
    expect(trackNode.spec.kind).toBe("rect")
    const trackProps = () => trackNode.spec.props as Record<string, any>
    expect(trackProps().width).toBe(44)
    expect(trackProps().height).toBe(24)
    expect(trackProps().style.fill).toBe("panel")

    setOn(true)
    expect(trackProps().style.fill).toBe("emerald-500")

    expect((checkedNode.spec.props as Record<string, any>).style.fill).toBe("accent")
    expect((disabledCheckedNode.spec.props as Record<string, any>).style.disabled?.fill).toBe("accent/45")
    expect(switchTrackVariants({ size: "sm", checked: true })).toBeDefined()
  })

  test("supports horizontal drag scrubbing via @sunglint/components/fsm TrackState", () => {
    const [enabled, setEnabled] = createSignal(false)

    const app = render(() => (
      <Switch ariaLabel="Drag switch" checked={enabled()} onChange={setEnabled} />
    ))
    try {
      const sw = app.getByRole("switch", { name: "Drag switch" })
      const start = { x: sw.bounds.x + 8, y: sw.bounds.y + sw.bounds.height / 2 }
      const end = { x: sw.bounds.x + sw.bounds.width - 6, y: sw.bounds.y + sw.bounds.height / 2 }

      expect(app.drag(start, end)).toBe(true)
      expect(enabled()).toBe(true)
      expect(app.getByRole("switch", { name: "Drag switch" }).checked).toBe(true)

      expect(app.drag(end, start)).toBe(true)
      expect(enabled()).toBe(false)
    } finally {
      app.unmount()
    }
  })
})
