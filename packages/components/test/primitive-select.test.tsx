/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { createScene, type AccessibilityNode } from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { render } from "../../testing/src"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"
import { Primitive } from "../src"

describe("Phase B: Primitive.Select compound primitives (combobox + option)", () => {
  test("opens via click/keyboard, skips disabled items, supports typeahead, and restores focus on Escape", () => {
    const [plan, setPlan] = createSignal<"free" | "pro" | "enterprise">("free")
    let triggerRenderCalls = 0

    const app = render(() => (
      <Col padding={16} width={280}>
        <Primitive.Select value={plan()} onChange={setPlan} ariaLabel="Plan">
          <Primitive.Select.Trigger as={Row} class="px-3 py-1.5" width={180} height={32}>
            {state => {
              triggerRenderCalls++
              return (
                <Text
                  text={`${state.selectedLabel ?? state.value ?? ""} (${state.open ? "open" : "closed"})`}
                  accessibility={false}
                />
              )
            }}
          </Primitive.Select.Trigger>
          <Primitive.Select.Content as={Col} width={180}>
            <Primitive.Select.Item as={Row} value="free" label="Free" height={28}>
              {s => <Text text={s.selected ? "* Free" : "Free"} accessibility={false} />}
            </Primitive.Select.Item>
            <Primitive.Select.Item as={Row} value="pro" label="Pro" disabled height={28}>
              <Text text="Pro" accessibility={false} />
            </Primitive.Select.Item>
            <Primitive.Select.Item as={Row} value="enterprise" label="Enterprise" height={28}>
              {s => <Text text={s.highlighted ? "> Enterprise" : "Enterprise"} accessibility={false} />}
            </Primitive.Select.Item>
          </Primitive.Select.Content>
        </Primitive.Select>
      </Col>
    ))

    try {
      expect(triggerRenderCalls).toBe(1)
      const trigger = app.getByRole("combobox", { name: "Plan" })
      expect(trigger.expanded).toBe(false)
      expect(trigger.value).toBe("free")

      // Click opens popup
      expect(app.click(trigger)).toBe(true)
      expect(app.getByRole("combobox", { name: "Plan" }).expanded).toBe(true)
      const freeOpt = app.getByRole("option", { name: "Free" })
      const proOpt = app.getByRole("option", { name: "Pro" })
      const entOpt = app.getByRole("option", { name: "Enterprise" })
      expect(freeOpt.selected).toBe(true)
      expect(proOpt.disabled).toBe(true)
      expect(entOpt.selected).toBe(false)

      // Clicking disabled option does not select or close
      app.click(proOpt)
      expect(plan()).toBe("free")
      expect(app.getByRole("combobox", { name: "Plan" }).expanded).toBe(true)

      // Clicking enabled option selects it and closes popup
      expect(app.click(entOpt)).toBe(true)
      expect(plan()).toBe("enterprise")
      expect(app.getByRole("combobox", { name: "Plan" }).expanded).toBe(false)
      expect(app.getByRole("combobox", { name: "Plan" }).value).toBe("Enterprise")
      expect(triggerRenderCalls).toBe(1)

      // ArrowDown opens, ArrowDown skips disabled Pro and wraps back to Free, Enter selects Free
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.getByRole("combobox", { name: "Plan" }).expanded).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(plan()).toBe("free")
      expect(app.getByRole("combobox", { name: "Plan" }).expanded).toBe(false)

      // Re-open with ArrowUp (highlights last enabled: Enterprise) then Escape closes and keeps focus on trigger
      expect(app.pressKey("ArrowUp")).toBe(true)
      expect(app.getByRole("combobox", { name: "Plan" }).expanded).toBe(true)
      expect(app.pressKey("Escape")).toBe(true)
      expect(app.getByRole("combobox", { name: "Plan" }).expanded).toBe(false)
      expect(app.getByRole("combobox", { name: "Plan" }).focused).toBe(true)

      // Closed typeahead jumps straight to Enterprise
      expect(app.pressKey("e")).toBe(true)
      expect(plan()).toBe("enterprise")
    } finally {
      app.unmount()
    }
  })

  test("LLM / assistive technology can expand, pick an option, and collapse using pure accessibility actions", () => {
    const [model, setModel] = createSignal<string | undefined>(undefined)
    let nodes: readonly AccessibilityNode[] = []
    let pending: ((now: number) => void) | undefined
    const size = { width: 320, height: 240, scale: 1 }

    const scene = createScene({
      ...headlessResources(),
      text: headlessText,
      theme: { get: () => darkTheme },
      viewport: () => size,
      requestFrame(cb) {
        pending = cb
        return () => { if (pending === cb) pending = undefined }
      },
      connectInput: interaction => new HeadlessInput(interaction, () => size, headlessText, () => {}),
      onAccessibility: next => { nodes = next },
      onError: err => { throw err },
    })

    const flush = (t: number) => {
      const cb = pending
      pending = undefined
      cb?.(t)
    }

    try {
      scene.update(() => (
        <Col padding={12} width={260}>
          <Primitive.Select value={model()} onChange={setModel} placeholder="Pick model" ariaLabel="AI Model">
            <Primitive.Select.Trigger as={Row} width={200} height={32}>
              <Primitive.Select.Value />
            </Primitive.Select.Trigger>
            <Primitive.Select.Content as={Col} width={200}>
              <Primitive.Select.Item as={Row} value="flash" label="Gemini Flash" height={28} />
              <Primitive.Select.Item as={Row} value="pro" label="Gemini Pro" height={28} />
            </Primitive.Select.Content>
          </Primitive.Select>
        </Col>
      ))
      flush(0)

      const trigger = nodes.find(n => n.role === "combobox" && n.label === "AI Model")!
      expect(trigger).toBeDefined()
      expect(trigger.expanded).toBe(false)
      expect(nodes.some(n => n.role === "option")).toBe(false)

      // LLM calls expand on combobox (zero pointer coordinates!)
      expect(scene.performAccessibility({ id: trigger.id, action: "expand" })).toBe(true)
      flush(16)
      expect(nodes.find(n => n.role === "combobox" && n.label === "AI Model")?.expanded).toBe(true)

      const proOpt = nodes.find(n => n.role === "option" && n.label === "Gemini Pro")!
      expect(proOpt).toBeDefined()
      expect(proOpt.selected).toBe(false)

      // LLM calls press on option -> selects value and closes popup
      expect(scene.performAccessibility({ id: proOpt.id, action: "press" })).toBe(true)
      flush(32)
      expect(model()).toBe("pro")
      const updatedTrigger = nodes.find(n => n.role === "combobox" && n.label === "AI Model")!
      expect(updatedTrigger.expanded).toBe(false)
      expect(updatedTrigger.value).toBe("Gemini Pro")

      // LLM expands again then explicitly collapses
      expect(scene.performAccessibility({ id: updatedTrigger.id, action: "expand" })).toBe(true)
      flush(48)
      expect(nodes.find(n => n.role === "combobox")?.expanded).toBe(true)
      expect(scene.performAccessibility({ id: updatedTrigger.id, action: "collapse" })).toBe(true)
      flush(64)
      expect(nodes.find(n => n.role === "combobox")?.expanded).toBe(false)
    } finally {
      scene.dispose()
    }
  })
})
