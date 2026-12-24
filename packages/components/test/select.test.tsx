/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, For, Text, createOverlayAnchor, createSignal } from "@sunglint/ui"
import { FineTree, type HostNode, type OverlayNode } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import {
  Field, OverlayPanel,
  Select, SelectGroup, SelectItem, SelectLabel, SelectOverlay, SelectSeparator, SelectTrigger, SelectValue,
  type SelectItem as SelectItemData,
} from "../src"

const FRAMEWORKS: readonly SelectItemData[] = [
  { value: "vue", label: "Vue" },
  { value: "solid", label: "Solid" },
  { value: "svelte", label: "Svelte", disabled: true },
  { value: "react", label: "React" },
]

const GROUPED: readonly SelectItemData[] = [
  {
    label: "Graphics Backends",
    options: [
      { value: "webgpu", label: "WebGPU", description: "Next-gen GPU compute and render pipeline." },
      { value: "metal", label: "Metal", description: "Native Apple Silicon renderer." },
    ],
  },
  {
    label: "Fallbacks",
    options: [
      { value: "webgl2", label: "WebGL 2" },
      { value: "software", label: "Software", disabled: true },
    ],
  },
]

describe("Select", () => {
  test("opens on click, selects an option, and dismisses on outside click or trigger re-click", () => {
    const [value, setValue] = createSignal<string | undefined>(undefined)

    const app = render(() => (
      <Col width={260} height={320} padding={16}>
        <Field label="Framework">
          <Select
            placeholder="Choose a framework…"
            options={FRAMEWORKS}
            value={value()}
            onChange={setValue}
          />
        </Field>
      </Col>
    ))
    try {
      const trigger = app.getByRole("combobox", { name: "Framework" })
      expect(trigger.expanded).toBe(false)
      expect(trigger.value).toBe("")
      expect(trigger.bounds.height).toBe(32)

      // Open via pointer click
      expect(app.click(trigger)).toBe(true)
      expect(app.getByRole("combobox", { name: "Framework" }).expanded).toBe(true)

      const reactOpt = app.getByRole("option", { name: "React" })
      expect(reactOpt.selected).toBe(false)
      expect(app.getByRole("option", { name: "Svelte" }).disabled).toBe(true)

      // Clicking a disabled option does not select or close
      app.click(app.getByRole("option", { name: "Svelte" }))
      expect(value()).toBeUndefined()
      expect(app.getByRole("combobox", { name: "Framework" }).expanded).toBe(true)

      // Clicking an enabled option updates value and closes
      expect(app.click(reactOpt)).toBe(true)
      expect(value()).toBe("react")
      expect(app.getByRole("combobox", { name: "Framework" }).expanded).toBe(false)
      expect(app.getByRole("combobox", { name: "Framework" }).value).toBe("React")

      // Re-open then toggle closed by clicking trigger again
      expect(app.click(app.getByRole("combobox", { name: "Framework" }))).toBe(true)
      expect(app.getByRole("combobox", { name: "Framework" }).expanded).toBe(true)
      expect(app.click(app.getByRole("combobox", { name: "Framework" }))).toBe(true)
      expect(app.getByRole("combobox", { name: "Framework" }).expanded).toBe(false)

      // Re-open then dismiss by clicking outside the popup
      expect(app.click(app.getByRole("combobox", { name: "Framework" }))).toBe(true)
      expect(app.getByRole("combobox", { name: "Framework" }).expanded).toBe(true)
      app.click({ x: 250, y: 310 })
      expect(app.getByRole("combobox", { name: "Framework" }).expanded).toBe(false)
    } finally {
      app.unmount()
    }
  })

  test("supports Arrow/Home/End/Enter/Escape keyboard navigation, skips disabled options, and supports typeahead", () => {
    const [value, setValue] = createSignal<string>("vue")

    const app = render(() => (
      <Col width={240} height={320} padding={16}>
        <Select
          ariaLabel="Framework"
          options={FRAMEWORKS}
          value={value()}
          onChange={setValue}
        />
      </Col>
    ))
    try {
      // Focus trigger via Tab
      expect(app.pressKey("Tab")).toBe(true)
      const trigger = app.getByRole("combobox", { name: "Framework" })
      expect(trigger.focused).toBe(true)
      expect(trigger.expanded).toBe(false)

      // Open with ArrowDown -> highlights current value ("vue")
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.getByRole("combobox", { name: "Framework" }).expanded).toBe(true)

      // ArrowDown -> Solid, ArrowDown -> skips disabled Svelte -> React
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(value()).toBe("react")
      expect(app.getByRole("combobox", { name: "Framework" }).expanded).toBe(false)

      // Open with Space, jump to first with Home, cancel with Escape (preserves value)
      expect(app.pressKey(" ")).toBe(true)
      expect(app.getByRole("combobox", { name: "Framework" }).expanded).toBe(true)
      expect(app.pressKey("Home")).toBe(true)
      expect(app.pressKey("Escape")).toBe(true)
      expect(app.getByRole("combobox", { name: "Framework" }).expanded).toBe(false)
      expect(value()).toBe("react")

      // Typeahead while closed selects matching enabled option ("s" -> Solid, skipping disabled Svelte)
      expect(app.pressKey("s")).toBe(true)
      expect(value()).toBe("solid")
    } finally {
      app.unmount()
    }
  })

  test("supports grouped options, descriptions, compact sm size, and disabled state", () => {
    const [backend, setBackend] = createSignal<string>("webgpu")
    const app = render(() => (
      <Col width={260} height={360} padding={16} gap={12}>
        <Field label="Renderer">
          <Select
            size="sm"
            options={GROUPED}
            value={backend()}
            onChange={setBackend}
          />
        </Field>
        <Select
          ariaLabel="Locked"
          options={FRAMEWORKS}
          value="vue"
          disabled
        />
      </Col>
    ))
    try {
      const renderer = app.getByRole("combobox", { name: "Renderer" })
      expect(renderer.bounds.height).toBe(28)
      expect(renderer.value).toBe("WebGPU")

      expect(app.click(renderer)).toBe(true)
      const metal = app.getByRole("option", { name: "Metal" })
      expect(app.click(metal)).toBe(true)
      expect(backend()).toBe("metal")

      const locked = app.getByRole("combobox", { name: "Locked" })
      expect(locked.disabled).toBe(true)
      app.click(locked)
      expect(app.getByRole("combobox", { name: "Locked" }).expanded).toBe(false)
    } finally {
      app.unmount()
    }
  })

  test("scrolls long option lists with keyboard and draggable vertical scrollbar", () => {
    const many: SelectItemData[] = Array.from({ length: 16 }, (_, i) => ({
      value: `item-${i}`,
      label: `Option ${i + 1}`,
    }))
    const [val, setVal] = createSignal<string>("item-0")

    const app = render(() => (
      <Col width={260} height={320} padding={16}>
        <Select
          ariaLabel="Long list"
          maxHeight={140}
          options={many}
          value={val()}
          onChange={setVal}
        />
      </Col>
    ))
    try {
      const trigger = app.getByRole("combobox", { name: "Long list" })
      expect(app.click(trigger)).toBe(true)
      const opt1Before = app.getByRole("option", { name: "Option 1" })

      // Click near bottom of the scrollbar rail on the right edge of the popup to jump down
      const railX = trigger.bounds.x + trigger.bounds.width - 4
      const railBottomY = trigger.bounds.y + trigger.bounds.height + 4 + 125
      app.click({ x: railX, y: railBottomY })
      app.flush()

      const opt16 = app.getByRole("option", { name: "Option 16" })
      expect(opt16.bounds.y).toBeLessThan(trigger.bounds.y + trigger.bounds.height + 150)
      expect(app.click(opt16)).toBe(true)
      expect(val()).toBe("item-15")
      expect(opt1Before).toBeDefined()
    } finally {
      app.unmount()
    }
  })

  test("supports compound SelectTrigger/SelectOverlay/<For>/SelectItem composition with keyboard navigation", () => {
    const types = [
      { value: "solid", label: "Solid" },
      { value: "glass", label: "Liquid Glass" },
      { value: "shader", label: "WGSL Shader", disabled: true },
      { value: "metal", label: "Metal" },
    ] as const
    const [picked, setPicked] = createSignal<string | undefined>(undefined)

    const app = render(() => (
      <Col width={280} height={320} padding={16}>
        <Select value={picked()} onChange={setPicked} ariaLabel="Surface Type">
          <SelectTrigger>
            <SelectValue placeholder="Which Type you like?" />
          </SelectTrigger>
          <SelectOverlay>
            <SelectGroup>
              <SelectLabel>Materials</SelectLabel>
              <For each={types} itemKey={t => t.value}>
                {t => (
                  <SelectItem
                    value={t.value}
                    disabled={"disabled" in t ? t.disabled : undefined}
                  >
                    {t.label}
                  </SelectItem>
                )}
              </For>
            </SelectGroup>
            <SelectSeparator />
            <SelectItem value="custom">Custom</SelectItem>
          </SelectOverlay>
        </Select>
      </Col>
    ))
    try {
      const trigger = app.getByRole("combobox", { name: "Surface Type" })
      expect(trigger.expanded).toBe(false)
      expect(trigger.value).toBe("")

      // Focus and open via ArrowDown -> highlights first enabled item ("Solid"), ArrowDown -> "Liquid Glass"
      expect(app.pressKey("Tab")).toBe(true)
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.getByRole("combobox", { name: "Surface Type" }).expanded).toBe(true)
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)

      expect(picked()).toBe("glass")
      expect(app.getByRole("combobox", { name: "Surface Type" }).expanded).toBe(false)
      expect(app.getByRole("combobox", { name: "Surface Type" }).value).toBe("Liquid Glass")

      // Allow exit transition (100ms) to finish before re-opening
      app.advanceTime(80)
      app.advanceTime(80)

      // Re-open via click, skip disabled "WGSL Shader", select "Custom"
      expect(app.click(app.getByRole("combobox", { name: "Surface Type" }))).toBe(true)
      expect(app.getByRole("option", { name: "WGSL Shader" }).disabled).toBe(true)
      expect(app.click(app.getByRole("option", { name: "Custom" }))).toBe(true)
      expect(picked()).toBe("custom")
    } finally {
      app.unmount()
    }
  })

  test("OverlayPanel supports translucent bg-*/alpha, surface-floating, backdropClass, and class overrides on SelectOverlay", () => {
    const [floating, setFloating] = createSignal(false)
    const [open, setOpen] = createSignal(true)

    const tree = new FineTree(() => {}, () => {})
    const anchor = createOverlayAnchor()
    tree.mount(() => (
      <Col width={320} height={320}>
        <Select open={open()} onOpenChange={setOpen} ariaLabel="Material">
          <SelectTrigger class="rounded-full bg-panel border border-accent/40 text-accent">
            {"Which Type you like?"}
          </SelectTrigger>
          <SelectOverlay
            class={floating()
              ? "surface-floating rounded-2xl"
              : "bg-surface/80 border border-border/60 rounded-2xl"}
          >
            <SelectItem value="a">Alpha</SelectItem>
          </SelectOverlay>
        </Select>

        <Text text="Trigger" anchorRef={anchor} />
        <OverlayPanel
          open={true}
          anchor={anchor}
          width={280}
          class="bg-panel/75 rounded-2xl"
          backdropClass="bg-backdrop backdrop-blur-[6px]"
        >
          <Text text="Popover Body" />
        </OverlayPanel>
      </Col>
    ))

    const col = tree.root.children[0] as HostNode
    const triggerNode = col.children[0]
    expect((triggerNode.spec.props as Record<string, any>).style.fill).toBe("panel")
    expect((triggerNode.spec.props as Record<string, any>).style.radius).toBe(Number.MAX_SAFE_INTEGER)
    expect((triggerNode.children[0].spec.props as Record<string, any>).runs[0].text).toBe("Which Type you like?")

    const selectOverlay = [...tree.overlays].find(o => o.spec.props.width === 180) as OverlayNode
    expect(selectOverlay).toBeDefined()
    expect((selectOverlay.panel.spec.props as Record<string, any>).style.fill).toBe("surface/80")
    expect((selectOverlay.panel.spec.props as Record<string, any>).style.radius).toBe(16)
    expect((selectOverlay.panel.spec.props as Record<string, any>).style.border).toEqual({ width: 1, color: "border/60" })

    // Switch SelectOverlay to surface-floating -> updates fill and shadow
    setFloating(true)
    expect((selectOverlay.panel.spec.props as Record<string, any>).style.fill).toBe("s3")
    expect((selectOverlay.panel.spec.props as Record<string, any>).style.shadow).toBeDefined()

    // Standalone OverlayPanel applies class overrides and routes backdropClass onto its internal backdrop rect
    const panelOverlay = [...tree.overlays].find(o => o.spec.props.width === 280) as OverlayNode
    expect(panelOverlay).toBeDefined()
    expect((panelOverlay.panel.spec.props as Record<string, any>).style.fill).toBe("panel/75")
    expect((panelOverlay.panel.spec.props as Record<string, any>).style.radius).toBe(16)
    expect(panelOverlay.backdrop.spec.kind).toBe("rect")
    expect((panelOverlay.backdrop.spec.props as Record<string, any>).style.backdropEffect).toEqual({
      name: "blur",
      params: { blur: 6 },
    })
  })

  test("SelectTrigger keeps its opaque fill on hover and emphasises the border", () => {
    const tree = new FineTree(() => {}, () => {})
    tree.mount(() => (
      <Select value="a" ariaLabel="Theme" options={[{ value: "a", label: "Alpha" }]} />
    ))
    const triggerNode = tree.root.children[0] as HostNode
    const style = (triggerNode.spec.props as Record<string, any>).style
    expect(style.fill).toBe("control")
    expect(style.hover?.fill).toBeUndefined()
    expect(style.hover?.borderColor).toBe("mutedText")
  })
})
