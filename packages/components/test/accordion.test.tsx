/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Text, createSignal } from "@sunglint/ui"
import { FineTree } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "../src"

describe("Accordion", () => {
  test("single mode expands one item at a time and respects collapsible option", () => {
    const [val, setVal] = createSignal<string | undefined>("shipping")
    const [lockedVal, setLockedVal] = createSignal<string | undefined>("a")

    const app = render(() => (
      <Col width={400} height={420} padding={16} gap={16}>
        <Accordion value={val()} onChange={setVal}>
          <AccordionItem value="shipping">
            <AccordionTrigger>Shipping</AccordionTrigger>
            <AccordionContent><Text text="Ships within 24 hours." /></AccordionContent>
          </AccordionItem>
          <AccordionItem value="returns">
            <AccordionTrigger>Returns</AccordionTrigger>
            <AccordionContent><Text text="30-day free returns." /></AccordionContent>
          </AccordionItem>
        </Accordion>

        <Accordion value={lockedVal()} onChange={setLockedVal} collapsible={false} variant="bordered">
          <AccordionItem value="a">
            <AccordionTrigger>Plan A</AccordionTrigger>
            <AccordionContent><Text text="Plan A details" /></AccordionContent>
          </AccordionItem>
          <AccordionItem value="b">
            <AccordionTrigger>Plan B</AccordionTrigger>
            <AccordionContent><Text text="Plan B details" /></AccordionContent>
          </AccordionItem>
        </Accordion>
      </Col>
    ))
    try {
      expect(app.getByRole("button", { name: "Shipping" }).expanded).toBe(true)
      expect(app.queryByLabel("Ships within 24 hours.")).not.toBeNull()
      expect(app.queryByLabel("30-day free returns.")).toBeNull()

      // Clicking another item switches active item
      expect(app.click(app.getByRole("button", { name: "Returns" }))).toBe(true)
      app.advanceTime(250)
      expect(val()).toBe("returns")
      expect(app.getByRole("button", { name: "Returns" }).expanded).toBe(true)
      expect(app.getByRole("button", { name: "Shipping" }).expanded).toBe(false)
      expect(app.queryByLabel("30-day free returns.")).not.toBeNull()
      expect(app.queryByLabel("Ships within 24 hours.")).toBeNull()

      // Clicking the currently open item collapses it when collapsible defaults to true
      expect(app.click(app.getByRole("button", { name: "Returns" }))).toBe(true)
      expect(val()).toBeUndefined()
      expect(app.getByRole("button", { name: "Returns" }).expanded).toBe(false)

      // When collapsible={false}, clicking the open item keeps it open
      expect(app.click(app.getByRole("button", { name: "Plan A" }))).toBe(true)
      expect(lockedVal()).toBe("a")
      expect(app.click(app.getByRole("button", { name: "Plan B" }))).toBe(true)
      expect(lockedVal()).toBe("b")
    } finally {
      app.unmount()
    }
  })

  test("multiple mode allows several items open simultaneously and supports separated variant", () => {
    const [open, setOpen] = createSignal<readonly string[]>(["perf"])

    const app = render(() => (
      <Col width={400} height={360} padding={16}>
        <Accordion type="multiple" variant="separated" value={open()} onChange={setOpen}>
          <AccordionItem value="perf">
            <AccordionTrigger>Performance</AccordionTrigger>
            <AccordionContent><Text text="120 FPS GPU rendering." /></AccordionContent>
          </AccordionItem>
          <AccordionItem value="a11y">
            <AccordionTrigger>Accessibility</AccordionTrigger>
            <AccordionContent><Text text="Native semantic mirrors." /></AccordionContent>
          </AccordionItem>
          <AccordionItem value="locked" disabled>
            <AccordionTrigger>Enterprise</AccordionTrigger>
            <AccordionContent><Text text="Enterprise options." /></AccordionContent>
          </AccordionItem>
        </Accordion>
      </Col>
    ))
    try {
      expect(app.getByRole("button", { name: "Performance" }).expanded).toBe(true)
      expect(app.getByRole("button", { name: "Accessibility" }).expanded).toBe(false)
      expect(app.getByRole("button", { name: "Enterprise" }).disabled).toBe(true)

      // Open second item while keeping first open
      expect(app.click(app.getByRole("button", { name: "Accessibility" }))).toBe(true)
      app.advanceTime(250)
      expect(open()).toEqual(["perf", "a11y"])
      expect(app.queryByLabel("120 FPS GPU rendering.")).not.toBeNull()
      expect(app.queryByLabel("Native semantic mirrors.")).not.toBeNull()

      // Disabled item ignores clicks
      app.click(app.getByRole("button", { name: "Enterprise" }))
      expect(open()).toEqual(["perf", "a11y"])

      // Collapse first item while second remains open
      expect(app.click(app.getByRole("button", { name: "Performance" }))).toBe(true)
      expect(open()).toEqual(["a11y"])
    } finally {
      app.unmount()
    }
  })

  test("supports ArrowDown/ArrowUp/Home/End keyboard navigation skipping disabled triggers", () => {
    const [val, setVal] = createSignal<string | undefined>(undefined)

    const app = render(() => (
      <Col width={400} height={300} padding={16}>
        <Accordion value={val()} onChange={setVal}>
          <AccordionItem value="one">
            <AccordionTrigger>Item One</AccordionTrigger>
            <AccordionContent><Text text="Body One" /></AccordionContent>
          </AccordionItem>
          <AccordionItem value="two" disabled>
            <AccordionTrigger>Item Two</AccordionTrigger>
            <AccordionContent><Text text="Body Two" /></AccordionContent>
          </AccordionItem>
          <AccordionItem value="three">
            <AccordionTrigger>Item Three</AccordionTrigger>
            <AccordionContent><Text text="Body Three" /></AccordionContent>
          </AccordionItem>
          <AccordionItem value="four">
            <AccordionTrigger>Item Four</AccordionTrigger>
            <AccordionContent><Text text="Body Four" /></AccordionContent>
          </AccordionItem>
        </Accordion>
      </Col>
    ))
    try {
      // Focus Item One via click (opens it)
      expect(app.click(app.getByRole("button", { name: "Item One" }))).toBe(true)
      expect(val()).toBe("one")

      // ArrowDown skips disabled Item Two -> focuses Item Three without toggling yet
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.getByRole("button", { name: "Item Three" }).focused).toBe(true)
      expect(val()).toBe("one")

      // Space toggles Item Three open
      expect(app.pressKey(" ")).toBe(true)
      expect(val()).toBe("three")

      // End focuses Item Four, Enter opens it
      expect(app.pressKey("End")).toBe(true)
      expect(app.getByRole("button", { name: "Item Four" }).focused).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(val()).toBe("four")

      // Home focuses Item One
      expect(app.pressKey("Home")).toBe(true)
      expect(app.getByRole("button", { name: "Item One" }).focused).toBe(true)

      // ArrowUp wraps to Item Four
      expect(app.pressKey("ArrowUp")).toBe(true)
      expect(app.getByRole("button", { name: "Item Four" }).focused).toBe(true)
    } finally {
      app.unmount()
    }
  })

  test("supports compiled class and classList overrides on Accordion parts", () => {
    const [active, setActive] = createSignal(false)
    const tree = new FineTree(() => {}, () => {})
    tree.mount(() => (
      <Accordion
        value="one"
        variant="separated"
        class="gap-4 p-2"
        classList={{ "bg-panel rounded-xl": active() }}
      >
        <AccordionItem value="one" class="rounded-2xl bg-surface/85 border border-accent/50">
          <AccordionTrigger class="px-5 py-4">Section</AccordionTrigger>
          <AccordionContent class="px-5 pb-4">
            <Text text="Details" />
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    ))

    const rootAcc = tree.root.children[0]
    const accProps = rootAcc.spec.props as Record<string, any>
    expect(accProps.gap).toBe(16)
    expect(accProps.padding).toBe(8)

    setActive(true)
    expect((rootAcc.spec.props as Record<string, any>).style.fill).toBe("panel")

    const itemProps = rootAcc.children[0].spec.props as Record<string, any>
    expect(itemProps.style.fill).toBe("surface/85")
    expect(itemProps.style.radius).toBe(16)
    expect(itemProps.style.border).toEqual({ width: 1, color: "accent/50" })

    const triggerLayers = rootAcc.children[0].children[0]
    const triggerRow = triggerLayers.children[1]
    const triggerProps = triggerRow.spec.props as Record<string, any>
    expect(triggerProps.padding).toEqual({ top: 16, right: 20, bottom: 16, left: 20 })
  })
})
