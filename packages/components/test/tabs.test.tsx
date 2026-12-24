/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Text, createSignal } from "@sunglint/ui"
import { FineTree } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../src"

describe("Tabs", () => {
  test("switches active tab on pointer click and mounts only active content", () => {
    const [tab, setTab] = createSignal("overview")

    const app = render(() => (
      <Col width={420} height={240} padding={16}>
        <Tabs value={tab()} onChange={setTab}>
          <TabsList>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="metrics">Metrics</TabsTrigger>
            <TabsTrigger value="billing" disabled>Billing</TabsTrigger>
          </TabsList>
          <TabsContent value="overview">
            <Text text="Overview panel body" />
          </TabsContent>
          <TabsContent value="metrics">
            <Text text="Metrics panel body" />
          </TabsContent>
          <TabsContent value="billing">
            <Text text="Billing panel body" />
          </TabsContent>
        </Tabs>
      </Col>
    ))
    try {
      const overviewTab = app.getByRole("tab", { name: "Overview" })
      const metricsTab = app.getByRole("tab", { name: "Metrics" })
      const billingTab = app.getByRole("tab", { name: "Billing" })

      expect(overviewTab.selected).toBe(true)
      expect(metricsTab.selected).toBe(false)
      expect(billingTab.disabled).toBe(true)
      expect(app.queryByLabel("Overview panel body")).not.toBeNull()
      expect(app.queryByLabel("Metrics panel body")).toBeNull()

      // Clicking a disabled tab does nothing
      app.click(billingTab)
      expect(tab()).toBe("overview")

      // Clicking an enabled tab activates it and swaps content
      expect(app.click(metricsTab)).toBe(true)
      expect(tab()).toBe("metrics")
      expect(app.getByRole("tab", { name: "Metrics" }).selected).toBe(true)
      expect(app.getByRole("tab", { name: "Overview" }).selected).toBe(false)
      expect(app.queryByLabel("Metrics panel body")).not.toBeNull()
      expect(app.queryByLabel("Overview panel body")).toBeNull()
    } finally {
      app.unmount()
    }
  })

  test("supports horizontal Arrow/Home/End navigation skipping disabled tabs (automatic mode)", () => {
    const [tab, setTab] = createSignal("first")

    const app = render(() => (
      <Col width={420} height={200} padding={16}>
        <Tabs value={tab()} onChange={setTab} variant="underline">
          <TabsList fullWidth>
            <TabsTrigger value="first">First</TabsTrigger>
            <TabsTrigger value="second" disabled>Second</TabsTrigger>
            <TabsTrigger value="third">Third</TabsTrigger>
            <TabsTrigger value="fourth">Fourth</TabsTrigger>
          </TabsList>
          <TabsContent value="first"><Text text="Panel 1" /></TabsContent>
          <TabsContent value="third"><Text text="Panel 3" /></TabsContent>
          <TabsContent value="fourth"><Text text="Panel 4" /></TabsContent>
        </Tabs>
      </Col>
    ))
    try {
      // Focus first tab
      expect(app.click(app.getByRole("tab", { name: "First" }))).toBe(true)
      expect(tab()).toBe("first")

      // ArrowRight skips disabled Second -> Third
      expect(app.pressKey("ArrowRight")).toBe(true)
      expect(tab()).toBe("third")
      expect(app.getByRole("tab", { name: "Third" }).focused).toBe(true)

      // End -> Fourth
      expect(app.pressKey("End")).toBe(true)
      expect(tab()).toBe("fourth")
      expect(app.getByRole("tab", { name: "Fourth" }).focused).toBe(true)

      // ArrowRight wraps -> First
      expect(app.pressKey("ArrowRight")).toBe(true)
      expect(tab()).toBe("first")

      // ArrowLeft wraps backward -> Fourth
      expect(app.pressKey("ArrowLeft")).toBe(true)
      expect(tab()).toBe("fourth")

      // Home -> First
      expect(app.pressKey("Home")).toBe(true)
      expect(tab()).toBe("first")
    } finally {
      app.unmount()
    }
  })

  test("supports manual activation mode and vertical orientation", () => {
    const [tab, setTab] = createSignal("general")

    const app = render(() => (
      <Col width={480} height={260} padding={16}>
        <Tabs
          value={tab()}
          onChange={setTab}
          orientation="vertical"
          activationMode="manual"
          size="sm"
        >
          <TabsList width={140}>
            <TabsTrigger value="general">General</TabsTrigger>
            <TabsTrigger value="security">Security</TabsTrigger>
            <TabsTrigger value="tokens">Tokens</TabsTrigger>
          </TabsList>
          <TabsContent value="general"><Text text="General settings" /></TabsContent>
          <TabsContent value="security"><Text text="Security settings" /></TabsContent>
          <TabsContent value="tokens"><Text text="Token settings" /></TabsContent>
        </Tabs>
      </Col>
    ))
    try {
      const general = app.getByRole("tab", { name: "General" })
      expect(general.bounds.height).toBe(28)

      expect(app.click(general)).toBe(true)
      expect(tab()).toBe("general")

      // ArrowDown moves focus without switching active tab in manual mode
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.getByRole("tab", { name: "Security" }).focused).toBe(true)
      expect(tab()).toBe("general")

      // Space activates the focused tab
      expect(app.pressKey(" ")).toBe(true)
      expect(tab()).toBe("security")
      expect(app.queryByLabel("Security settings")).not.toBeNull()

      // ArrowDown + Enter activates Tokens
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(tab()).toBe("tokens")
      expect(app.queryByLabel("Token settings")).not.toBeNull()
    } finally {
      app.unmount()
    }
  })

  test("supports compiled class and classList overrides on Tabs parts", () => {
    const [active, setActive] = createSignal(false)
    const tree = new FineTree(() => {}, () => {})
    tree.mount(() => (
      <Tabs value="one" onChange={() => {}} class="gap-4 p-2">
        <TabsList class="rounded-xl p-1.5" classList={{ "border border-accent/50": active() }}>
          <TabsTrigger value="one" class="px-4 text-accent">One</TabsTrigger>
        </TabsList>
        <TabsContent value="one" class="p-3 bg-panel rounded-lg">
          <Text text="Panel" />
        </TabsContent>
      </Tabs>
    ))

    const rootTabs = tree.root.children[0]
    expect((rootTabs.spec.props as Record<string, any>).gap).toBe(16)
    expect((rootTabs.spec.props as Record<string, any>).padding).toBe(8)

    const listNode = rootTabs.children[0]
    expect((listNode.spec.props as Record<string, any>).padding).toBe(6)
    expect((listNode.spec.props as Record<string, any>).style.radius).toBe(12)

    setActive(true)
    expect((listNode.spec.props as Record<string, any>).style.border).toEqual({ width: 1, color: "accent/50" })

    const contentNode = rootTabs.children[1]
    expect((contentNode.spec.props as Record<string, any>).padding).toBe(12)
    expect((contentNode.spec.props as Record<string, any>).style.fill).toBe("panel")
  })
})
