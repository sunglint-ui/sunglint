/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Row, Text, createSignal, onCleanup } from "@sunglint/ui"
import { render } from "../../testing/src"
import { Button, Tooltip, resetTooltipWarmup } from "../src"

describe("Tooltip", () => {
  test("shows on pointer hover and keyboard focus-within, and hides on leave or click", () => {
    const events: boolean[] = []
    const disabledEvents: boolean[] = []
    let mounted = false

    function TrackedTip() {
      mounted = true
      onCleanup(() => { mounted = false })
      return <Text text="Save document" />
    }

    const app = render(() => (
      <Col width={480} height={240} padding={48} gap={16}>
        <Row gap={12}>
          <Tooltip
            content={[
              <TrackedTip />,
              <Text text="⌘S" accessibility={false} class="text-xs font-mono text-surface" />,
            ]}
            delayMs={0}
            onOpenChange={open => events.push(open)}
          >
            <Button>Save</Button>
          </Tooltip>
          <Tooltip content="Disabled tip" delayMs={0} disabled onOpenChange={open => disabledEvents.push(open)}>
            <Button>Quiet</Button>
          </Tooltip>
        </Row>
      </Col>
    ))
    try {
      const saveBtn = app.getByRole("button", { name: "Save" })
      expect(mounted).toBe(false)

      // Hovering wrapped Button triggers onHoverWithinChange -> mounts tooltip overlay
      app.hover(saveBtn)
      expect(events).toEqual([true])
      expect(mounted).toBe(true)

      // Moving pointer away hides and unmounts tooltip after exit transition
      app.hover({ x: 4, y: 4 })
      expect(events).toEqual([true, false])
      app.advanceTime(200)
      expect(mounted).toBe(false)

      // Tab focuses wrapped Button -> triggers onFocusWithinChange -> mounts tooltip overlay
      expect(app.pressKey("Tab")).toBe(true)
      expect(app.getByRole("button", { name: "Save" }).focused).toBe(true)
      expect(events).toEqual([true, false, true])
      expect(mounted).toBe(true)

      // Clicking trigger dismisses tooltip
      expect(app.click(saveBtn)).toBe(true)
      expect(events).toEqual([true, false, true, false])
      app.advanceTime(200)
      expect(mounted).toBe(false)

      // Disabled tooltip never opens on hover
      app.hover(app.getByRole("button", { name: "Quiet" }))
      expect(disabledEvents).toEqual([])
    } finally {
      app.unmount()
    }
  })

  test("supports open delay and controlled open prop", async () => {
    resetTooltipWarmup()
    const [controlledOpen, setControlledOpen] = createSignal(false)
    let delayedMounted = false
    let controlledMounted = false

    function DelayedTip() {
      delayedMounted = true
      onCleanup(() => { delayedMounted = false })
      return <Text text="Delayed hint" />
    }

    function ControlledTip() {
      controlledMounted = true
      onCleanup(() => { controlledMounted = false })
      return <Text text="Forced hint" />
    }

    const app = render(() => (
      <Col width={480} height={240} padding={48} gap={16}>
        <Tooltip content={<DelayedTip />} delayMs={25}>
          <Button>Delayed</Button>
        </Tooltip>
        <Tooltip content={<ControlledTip />} open={controlledOpen()}>
          <Button>Controlled</Button>
        </Tooltip>
      </Col>
    ))
    try {
      const delayedBtn = app.getByRole("button", { name: "Delayed" })
      app.hover(delayedBtn)
      expect(delayedMounted).toBe(false)

      await Bun.sleep(45)
      app.flush()
      expect(delayedMounted).toBe(true)

      // Controlled open
      expect(controlledMounted).toBe(false)
      setControlledOpen(true)
      app.flush()
      expect(controlledMounted).toBe(true)

      setControlledOpen(false)
      app.flush()
      app.advanceTime(200)
      expect(controlledMounted).toBe(false)
    } finally {
      app.unmount()
    }
  })
})
