/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Row, createSignal } from "@sunglint/ui"
import { FineTree } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import { Kbd, Skeleton, Spinner } from "../src"

describe("Display & Feedback Primitives", () => {
  test("Skeleton, Spinner, and Kbd render cleanly and clean up GPU animations on unmount", () => {
    const app = render(() => (
      <Col width={420} height={240} padding={16} gap={12}>
        <Row gap={8}>
          <Skeleton circle height={32} />
          <Col grow={1} gap={6}>
            <Skeleton height={14} width={160} />
            <Skeleton height={12} animate={false} />
          </Col>
        </Row>
        <Spinner size="md" label="Compiling shaders…" />
        <Kbd keys={["⌘", "⇧", "P"]} separator="+" />
      </Col>
    ))
    try {
      app.advanceTime(400)
      expect(app.queryByLabel("Compiling shaders…")).not.toBeNull()
      expect(app.queryByLabel("⌘+⇧+P")).not.toBeNull()
    } finally {
      app.unmount()
    }

    const tree = new FineTree(() => {}, () => {})
    tree.mount(() => (
      <Col>
        <Skeleton animate={false} class="h-5 w-40 rounded-xl bg-accent/20" />
        <Skeleton circle animate={false} class="size-10 bg-panel" />
        <Skeleton animate={false} class="h-6 w-24 rounded-lg bg-surface border border-border" />
      </Col>
    ))

    const rootCol = tree.root.children[0]
    const [styledSk, circleSk, customSk] = rootCol.children
    const styledProps = styledSk.spec.props as Record<string, any>
    expect(styledProps.width).toBe(160)
    expect(styledProps.height).toBe(20)
    expect(styledProps.style.fill).toBe("accent/20")
    expect(styledProps.style.radius).toBe(12)

    const circleProps = circleSk.spec.props as Record<string, any>
    expect(circleProps.width).toBe(40)
    expect(circleProps.height).toBe(40)
    expect(circleProps.style.radius).toBeGreaterThanOrEqual(9999)

    const customProps = customSk.spec.props as Record<string, any>
    expect(customProps.width).toBe(96)
    expect(customProps.height).toBe(24)
    expect(customProps.style.fill).toBe("surface")
    expect(customProps.style.border).toEqual({ width: 1, color: "border" })
  })

  test("Kbd and Spinner support modular composition and compiled class/classList overrides", () => {
    const [active, setActive] = createSignal(false)

    const app = render(() => (
      <Row width={420} height={100} padding={16} gap={12}>
        <Row align="center" class="gap-2">
          <Kbd class="bg-highlight border border-accent/40 text-accent">{"⌘K"}</Kbd>
          <Kbd keys="Esc" size="sm" class="px-2 h-6 bg-panel border border-border rounded-lg text-text" />
        </Row>
        <Spinner size="md" ariaLabel="Custom spin" class="size-8 text-success" />
        <Spinner label="Indexing" class="gap-3 px-2 py-1 rounded-lg bg-panel text-accent" />
      </Row>
    ))
    try {
      expect(app.queryByLabel("⌘K")).not.toBeNull()
      expect(app.queryByLabel("Esc")).not.toBeNull()
      expect(app.queryByLabel("Custom spin")?.bounds.width).toBe(32)
      expect(app.queryByLabel("Indexing")).not.toBeNull()
    } finally {
      app.unmount()
    }

    const hostTree = new FineTree(() => {}, () => {})
    hostTree.mount(() => (
      <Col>
        <Kbd
          keys="⌘P"
          class="rounded-lg bg-surface/85 border border-accent/50 text-accent"
          classList={{ "px-3": active() }}
        />
        <Kbd
          class="h-7 px-2.5 rounded-md bg-panel border border-border text-text"
        >
          {"Space"}
        </Kbd>
        <Spinner size="sm" class="size-7 text-warning" />
        <Spinner label="Uploading" class="gap-3 px-3 py-1 bg-panel rounded-full text-accent" />
      </Col>
    ))

    const rootCol = hostTree.root.children[0]
    const [styledKbd, customKbd, ringSpinner, labeledSpinner] = rootCol.children

    const kbdProps = styledKbd.spec.props as Record<string, any>
    expect(kbdProps.style.fill).toBe("surface/85")
    expect(kbdProps.style.radius).toBe(8)
    expect(kbdProps.style.border).toEqual({ width: 1, color: "accent/50" })

    setActive(true)
    expect((styledKbd.spec.props as Record<string, any>).padding).toEqual({ left: 12, right: 12 })

    const customKbdProps = customKbd.spec.props as Record<string, any>
    expect(customKbdProps.height).toBe(28)
    expect(customKbdProps.align).toBe("center")
    expect(customKbdProps.style.fill).toBe("panel")

    const ringProps = ringSpinner.spec.props as Record<string, any>
    expect(ringProps.width).toBe(28)
    expect(ringProps.height).toBe(28)

    const labeledProps = labeledSpinner.spec.props as Record<string, any>
    expect(labeledProps.gap).toBe(12)
    expect(labeledProps.padding).toEqual({ top: 4, right: 12, bottom: 4, left: 12 })
    expect(labeledProps.style.fill).toBe("panel")
  })
})
