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

describe("Phase C: Primitive.Tabs compound primitives (tab)", () => {
  test("supports automatic horizontal roving focus, disabled skipping, looping, and panel switching", () => {
    const [tab, setTab] = createSignal<"general" | "billing" | "security">("general")
    let renderCalls = 0

    const app = render(() => (
      <Col padding={16} width={300}>
        <Primitive.Tabs as={Col} gap={8} value={tab()} onChange={setTab}>
          <Primitive.Tabs.List as={Row} gap={6}>
            <Primitive.Tabs.Tab as={Row} value="general" ariaLabel="General" class="px-2 py-1">
              {s => {
                renderCalls++
                return <Text text={s.selected ? "[General]" : "General"} accessibility={false} />
              }}
            </Primitive.Tabs.Tab>
            <Primitive.Tabs.Tab as={Row} value="billing" ariaLabel="Billing" disabled class="px-2 py-1">
              <Text text="Billing" accessibility={false} />
            </Primitive.Tabs.Tab>
            <Primitive.Tabs.Tab as={Row} value="security" ariaLabel="Security" class="px-2 py-1">
              <Text text="Security" accessibility={false} />
            </Primitive.Tabs.Tab>
          </Primitive.Tabs.List>

          <Primitive.Tabs.Panel value="general">
            <Text text="General Panel" />
          </Primitive.Tabs.Panel>
          <Primitive.Tabs.Panel value="security">
            <Text text="Security Panel" />
          </Primitive.Tabs.Panel>
        </Primitive.Tabs>
      </Col>
    ))

    try {
      expect(renderCalls).toBe(1)
      const generalTab = app.getByRole("tab", { name: "General" })
      const billingTab = app.getByRole("tab", { name: "Billing" })
      const securityTab = app.getByRole("tab", { name: "Security" })
      expect(generalTab.selected).toBe(true)
      expect(billingTab.disabled).toBe(true)
      expect(securityTab.selected).toBe(false)
      expect(app.getByLabel("General Panel")).toBeDefined()
      expect(app.queryByLabel("Security Panel")).toBeNull()

      // ArrowRight skips disabled Billing and activates Security
      expect(app.click(generalTab)).toBe(true)
      expect(app.pressKey("ArrowRight")).toBe(true)
      expect(tab()).toBe("security")
      expect(app.getByRole("tab", { name: "Security" }).selected).toBe(true)
      expect(app.getByLabel("Security Panel")).toBeDefined()
      expect(app.queryByLabel("General Panel")).toBeNull()
      expect(renderCalls).toBe(1)

      // Loops back to General on ArrowRight
      expect(app.pressKey("ArrowRight")).toBe(true)
      expect(tab()).toBe("general")
    } finally {
      app.unmount()
    }
  })

  test("supports manual vertical activation and pure LLM accessibility press", () => {
    const [tab, setTab] = createSignal<"a" | "b">("a")
    let nodes: readonly AccessibilityNode[] = []
    let pending: ((now: number) => void) | undefined
    const size = { width: 280, height: 200, scale: 1 }

    const app = render(() => (
      <Col padding={12} width={240}>
        <Primitive.Tabs orientation="vertical" activationMode="manual" value={tab()} onChange={setTab}>
          <Primitive.Tabs.List gap={4}>
            <Primitive.Tabs.Tab value="a" ariaLabel="Tab A" width={100} height={24} />
            <Primitive.Tabs.Tab value="b" ariaLabel="Tab B" width={100} height={24} />
          </Primitive.Tabs.List>
        </Primitive.Tabs>
      </Col>
    ))

    try {
      const tabA = app.getByRole("tab", { name: "Tab A" })
      expect(app.click(tabA)).toBe(true)
      // Manual mode: ArrowDown moves focus to Tab B WITHOUT changing selection yet
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(tab()).toBe("a")
      expect(app.getByRole("tab", { name: "Tab B" }).focused).toBe(true)
      // Enter commits selection
      expect(app.pressKey("Enter")).toBe(true)
      expect(tab()).toBe("b")
    } finally {
      app.unmount()
    }

    // Pure LLM accessibility press test
    const [llmTab, setLlmTab] = createSignal("overview")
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
        <Primitive.Tabs value={llmTab()} onChange={setLlmTab}>
          <Primitive.Tabs.List>
            <Primitive.Tabs.Tab value="overview" ariaLabel="Overview" width={80} height={24} />
            <Primitive.Tabs.Tab value="logs" ariaLabel="Logs" width={80} height={24} />
          </Primitive.Tabs.List>
          <Primitive.Tabs.Panel value="logs">
            <Text text="Live Logs" />
          </Primitive.Tabs.Panel>
        </Primitive.Tabs>
      ))
      flush(0)

      const logsTab = nodes.find(n => n.role === "tab" && n.label === "Logs")!
      expect(logsTab.selected).toBe(false)
      expect(scene.performAccessibility({ id: logsTab.id, action: "press" })).toBe(true)
      flush(16)
      expect(llmTab()).toBe("logs")
      expect(nodes.find(n => n.role === "tab" && n.label === "Logs")?.selected).toBe(true)
      expect(nodes.some(n => n.label === "Live Logs")).toBe(true)
    } finally {
      scene.dispose()
    }
  })
})
