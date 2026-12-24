/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Image, Layers, Rect, Row, Text, createAnimatedValue, createSignal, type ClassValue } from "@sunglint/ui"
import { FineTree, type HostNode } from "@sunglint/ui/host"
import { cn, cva, resolveClassProps, type VariantProps } from "../src"
import { transformTailwindTsx } from "../src/browser"

function mount(factory: () => any): HostNode {
  const tree = new FineTree(() => {}, () => {})
  tree.mount(factory)
  return tree.root.children[0]
}

const propsOf = (node: HostNode) => node.spec.props as Record<string, any>
const styleOf = (node: HostNode) => propsOf(node).style as Record<string, any>

describe("Solid-compatible class, classList, and cn()", () => {
  test("static class on host views compiles on the zero-overhead fast path without importing tw or runtime helpers", () => {
    const compiled = transformTailwindTsx(`
import { Col, Text } from "@sunglint/ui"
export function CardBox() {
  return (
    <Col class="p-4 gap-2 surface-card rounded-2xl">
      <Text text="Hi" class="text-sm font-semibold text-accent" />
    </Col>
  )
}
`)
    expect(compiled).toBeDefined()
    expect(compiled!).not.toContain("mergeTwHostProps")
    expect(compiled!).not.toContain("@sunglint/tailwind/runtime")
    expect(compiled!).toContain("padding={16}")
    expect(compiled!).toContain("gap={8}")

    const node = mount(() => (
      <Col class="p-4 gap-2 surface-card rounded-2xl">
        <Text text="Hi" class="text-sm font-semibold text-accent" />
      </Col>
    ))
    expect(propsOf(node).padding).toBe(16)
    expect(propsOf(node).gap).toBe(8)
    expect(styleOf(node).fill).toBe("s1")
    expect(styleOf(node).radius).toBe(16)
    expect(styleOf(node).border).toEqual({ width: 1, color: "border" })
    const textNode = node.children[0]
    expect(propsOf(textNode).color).toBe("accent")
    expect(propsOf(textNode).font).toContain("600 14px")
  })

  test("classList and template literal class update host views reactively and merge style fields", () => {
    const [active, setActive] = createSignal(false)
    const [rounded, setRounded] = createSignal(false)

    const node = mount(() => (
      <Col
        class={`p-3 ${active() ? "bg-accent" : "bg-s1"}`}
        classList={{
          "border border-accent": active(),
          "rounded-2xl": rounded(),
        }}
      />
    ))

    expect(propsOf(node).padding).toBe(12)
    expect(styleOf(node).fill).toBe("s1")
    expect(styleOf(node).border).toBeUndefined()
    expect(styleOf(node).radius).toBeUndefined()

    setActive(true)
    expect(styleOf(node).fill).toBe("accent")
    expect(styleOf(node).border).toEqual({ width: 1, color: "accent" })

    setRounded(true)
    expect(styleOf(node).fill).toBe("accent")
    expect(styleOf(node).border).toEqual({ width: 1, color: "accent" })
    expect(styleOf(node).radius).toBe(16)
  })

  test("dual-channel class on custom components splits box and text utilities and supports backdrop-glass presets on box hosts", () => {
    function DemoButton(props: { label: string; class?: ClassValue }) {
      return (
        <Row
          style={{ fill: "accent", radius: 6 }}
          class={cn("h-8 px-3 items-center justify-center", props.class)}
        >
          <Text text={props.label} class={cn("text-xs font-medium text-on-accent", props.class)} />
        </Row>
      )
    }

    const [raised, setRaised] = createSignal(false)
    const node = mount(() => (
      <DemoButton
        label="Deploy"
        class={raised()
          ? "rounded-full surface-raised px-6 text-sm font-mono text-accent"
          : "rounded-full bg-emerald-500 px-5 text-sm font-bold"}
      />
    ))

    // Solid override replaces fill & radius while keeping height=32 and overriding padding & text font
    expect(propsOf(node).height).toBe(32)
    expect(propsOf(node).padding).toEqual({ left: 20, right: 20 })
    expect(styleOf(node).fill).toBe("emerald-500")
    expect(styleOf(node).radius).toBe(Number.MAX_SAFE_INTEGER)
    expect(propsOf(node.children[0]).font).toContain("700 14px")

    // Switching to surface-raised replaces fill & border and routes text-accent to <Text>
    setRaised(true)
    expect(propsOf(node).padding).toEqual({ left: 24, right: 24 })
    expect(styleOf(node).fill).toBe("s2")
    expect(styleOf(node).border).toEqual({ width: 1, color: "border" })
    expect(propsOf(node.children[0]).color).toBe("accent")
    expect(propsOf(node.children[0]).font).toContain("500 14px")
    expect(propsOf(node.children[0]).font).toContain("monospace")

    // Box host binds backdropEffect + var(--*) AnimatedValue directly without touching container fill
    const spotX = createAnimatedValue(0.25)
    const layer = mount(() => (
      <Layers>
        <Rect
          sizing="matchParent"
          pointerEvents="none"
          class={cn("backdrop-glass border border-glass-border rounded-2xl", "backdrop-blur-[8px] backdrop-spot-x-[var(--sx)]")}
          vars={{ "--sx": spotX }}
        />
      </Layers>
    ))
    const fx = layer.children[0] as HostNode
    expect(fx.spec.kind).toBe("rect")
    expect(propsOf(fx).sizing).toBe("matchParent")
    expect(propsOf(fx).pointerEvents).toBe("none")
    expect(styleOf(fx).backdropEffect).toEqual({
      name: "glass",
      params: {
        blur: 8,
        refraction: 18,
        vibrancy: 1.38,
        rim: 0.95,
        tint: "glassTint",
        spotX,
      },
    })
  })

  test("leaves lowercase HTML/DOM JSX untouched and rejects invalid utilities at compile time", () => {
    const html = `export const Dom = () => <div class="foo bar" />`
    expect(transformTailwindTsx(html)).toBeUndefined()

    expect(() => transformTailwindTsx(`
import { Col } from "@sunglint/ui"
export const Bad = () => <Col class="not-a-real-utility" />
`)).toThrow(/unknown utility/i)

    expect(() => transformTailwindTsx(`
import { Col } from "@sunglint/ui"
export const BadList = ({ k }: { k: string }) => <Col classList={{ [k]: true }} />
`)).toThrow(/static Tailwind class strings/i)
    expect(() => transformTailwindTsx(`
import { Image } from "@sunglint/ui"
export const BadGlass = () => <Image src="a.png" class="backdrop-glass" />
`)).toThrow(/<Image>/)
  })

  test("cva compiles base, variants, boolean variants, compoundVariants, and VariantProps at build time", () => {
    const badgeVariants = cva("rounded-full px-2.5 h-6 items-center text-xs font-medium", {
      variants: {
        tone: {
          neutral: "bg-panel text-text border border-border",
          accent: "bg-accent text-on-accent",
          raised: "surface-raised text-text",
        },
        compact: {
          true: "h-5 px-2",
          false: "",
        },
      },
      compoundVariants: [
        { tone: ["accent", "raised"], compact: true, class: "font-bold tracking-wide" },
      ],
      defaultVariants: {
        tone: "neutral",
        compact: false,
      },
    })

    type BadgeVariants = VariantProps<typeof badgeVariants>
    const [tone, setTone] = createSignal<BadgeVariants["tone"]>(undefined)
    const [compact, setCompact] = createSignal(false)

    const node = mount(() => (
      <Row class={badgeVariants({ tone: tone(), compact: compact(), class: "gap-1" })}>
        <Text text="Tag" class={badgeVariants({ tone: tone(), compact: compact() })} />
      </Row>
    ))

    // Defaults: tone="neutral", compact=false + inline class="gap-1"
    expect(propsOf(node).height).toBe(24)
    expect(propsOf(node).gap).toBe(4)
    expect(styleOf(node).fill).toBe("panel")
    expect(styleOf(node).border).toEqual({ width: 1, color: "border" })
    expect(propsOf(node.children[0]).color).toBe("text")

    // Switch to accent + compact=true -> matches compoundVariant ("font-bold tracking-wide")
    setTone("accent")
    setCompact(true)
    expect(propsOf(node).height).toBe(20)
    expect(propsOf(node).padding).toEqual({ left: 8, right: 8 })
    expect(styleOf(node).fill).toBe("accent")
    expect(propsOf(node.children[0]).color).toBe("onAccent")
    expect(propsOf(node.children[0]).font).toContain("700 12px")

    // Switch to raised -> updates surface fill & shadow
    setTone("raised")
    expect(styleOf(node).fill).toBe("s2")
    expect(styleOf(node).shadow).toBeDefined()
    expect(propsOf(node.children[0]).font).toContain("700 12px")
  })

  test("partial border, shadow, transition, size-full, and className patches merge associatively", () => {
    const [active, setActive] = createSignal(false)
    const tree = new FineTree(() => {}, () => {})
    tree.mount(() => (
      <Row
        class={cn("size-full border shadow-md transition-colors duration-150", "w-64 border-accent shadow-accent/30 duration-300 ease-linear")}
        classList={{ "border-2": active() }}
      >
        <Rect className="shrink-0 self-stretch bg-[#1e293b]" />
      </Row>
    ))
    const row = tree.root.children[0] as HostNode
    expect(propsOf(row).width).toBe(256)
    expect(propsOf(row).height).toBe("100%")
    expect(propsOf(row).sizing).toBeUndefined()
    expect(styleOf(row).border).toEqual({ width: 1, color: "accent" })
    expect((styleOf(row).shadow as Array<{ color: string }>).every(layer => layer.color === "accent/30")).toBe(true)
    expect(propsOf(row).transition).toEqual({
      colors: { durationMs: 300, easing: "linear" },
    })

    // Toggling partial width patch preserves border color
    setActive(true)
    expect(styleOf(row).border).toEqual({ width: 2, color: "accent" })

    // Reversed order: partial patches before base utilities merge identically
    const reversedTree = new FineTree(() => {}, () => {})
    reversedTree.mount(() => (
      <Rect class={cn("border-accent shadow-accent/30 duration-300", "border shadow-md transition-colors")} />
    ))
    const rect = reversedTree.root.children[0] as HostNode
    expect(styleOf(rect).border).toEqual({ width: 1, color: "accent" })
    expect((styleOf(rect).shadow as Array<{ color: string }>).every(layer => layer.color === "accent/30")).toBe(true)
    expect(propsOf(rect).transition).toEqual({
      colors: { durationMs: 300, easing: [0.4, 0, 0.2, 1] },
    })

    // JSX className alias + shrink-0 + self-stretch + arbitrary hex color
    const child = row.children[0] as HostNode
    expect(propsOf(child).shrink).toBe(0)
    expect(propsOf(child).alignSelf).toBe("stretch")
    expect(styleOf(child).fill).toBe("#1e293b")
  })

  test("public resolveClassProps, group-active:/group-disabled:, and extended host static lowering work end-to-end", () => {
    const sampleVariants = cva("p-4 rounded-xl bg-accent text-sm font-semibold text-on-accent", {
      variants: {},
    })
    const token = sampleVariants()
    const box = resolveClassProps(token, "box")
    const text = resolveClassProps(token, "text")
    expect(box.padding).toBe(16)
    expect((box.style as Record<string, unknown>).fill).toBe("accent")
    expect((box.style as Record<string, unknown>).radius).toBe(12)
    expect(text.color).toBe("onAccent")
    expect(text.font).toContain("600 14px")

    // Static lowering on Video, Canvas, CanvasLayer, Collapse, LazyList
    const compiled = transformTailwindTsx(`
import { Video, Canvas, CanvasLayer, Collapse, LazyList, Row, Text } from "@sunglint/ui"
export function ExtendedViews() {
  return (
    <Row class="group gap-2">
      <Video src="demo.mp4" class="w-40 h-24 shrink-0" />
      <Canvas class="w-32 h-20 bg-s1 rounded-lg">
        <CanvasLayer class="bg-s2 rounded-md" />
      </Canvas>
      <Collapse expanded class="w-48">
        <Text text="Hi" class="text-text group-active:text-accent group-disabled:text-disabled-text" />
      </Collapse>
      <LazyList items={[1]} itemHeight={24} class="h-32 p-2 bg-surface" renderItem={() => null} />
    </Row>
  )
}
`)
    expect(compiled).toBeDefined()
    expect(compiled!).not.toContain("mergeTwHostProps")
    expect(compiled!).toContain("width={160}")
    expect(compiled!).toContain("groupActive")
    expect(compiled!).toContain("groupDisabled")

    // Mount group-active: and group-disabled: on a real host tree
    const node = mount(() => (
      <Row class="group bg-accent hover:bg-accent/90 active:bg-accent/80 disabled:bg-s1">
        <Text text="Click" class="text-on-accent group-active:text-accent group-disabled:text-disabled-text" />
      </Row>
    ))
    expect(propsOf(node).hoverGroup).toBe(true)
    expect(styleOf(node).pressed?.fill).toBe("accent/80")
    expect(styleOf(node).disabled?.fill).toBe("s1")
    expect(propsOf(node.children[0]).groupActive).toEqual({ color: "accent" })
    expect(propsOf(node.children[0]).groupDisabled).toEqual({ color: "disabledText" })
  })
})
