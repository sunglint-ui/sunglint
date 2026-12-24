/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Rect, Row, Show, Text, createSignal } from "@sunglint/ui"
import { FineTree, type HostNode } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import { Button, buttonVariants, type ButtonSize, type ButtonVariant } from "../src"

describe("Button", () => {
  test("activates via click, Enter, and Space while ignoring presses when disabled", () => {
    const [disabled, setDisabled] = createSignal(false)
    let presses = 0

    const app = render(() => (
      <Button disabled={disabled()} onPress={() => { presses++ }}>
        Save changes
      </Button>
    ))
    try {
      const btn = app.getByRole("button", { name: "Save changes" })
      expect(btn.disabled).toBeFalsy()
      expect(btn.bounds.height).toBe(32)

      expect(app.click(btn)).toBe(true)
      expect(presses).toBe(1)

      expect(app.pressKey("Enter")).toBe(true)
      expect(presses).toBe(2)

      expect(app.pressKey(" ")).toBe(true)
      expect(presses).toBe(3)

      setDisabled(true)
      app.flush()
      expect(app.getByRole("button", { name: "Save changes" }).disabled).toBe(true)
      app.click(app.getByRole("button", { name: "Save changes" }))
      app.pressKey("Enter")
      expect(presses).toBe(3)

      setDisabled(false)
      app.flush()
      app.click(app.getByRole("button", { name: "Save changes" }))
      expect(presses).toBe(4)
    } finally {
      app.unmount()
    }
  })

  test("renders all shadcn variants and sizes reactively", () => {
    const [variant, setVariant] = createSignal<ButtonVariant>("default")
    const [size, setSize] = createSignal<ButtonSize>("md")

    const app = render(() => (
      <Col gap={8}>
        <Button variant={variant()} size={size()}>Action</Button>
        <Button size="icon" variant="outline" ariaLabel="Add item">
          <Text text="+" accessibility={false} />
        </Button>
      </Col>
    ))
    try {
      expect(app.getByRole("button", { name: "Action" }).bounds.height).toBe(32)
      const iconBtn = app.getByRole("button", { name: "Add item" })
      expect(iconBtn.bounds.width).toBe(32)
      expect(iconBtn.bounds.height).toBe(32)

      setSize("sm")
      app.flush()
      expect(app.getByRole("button", { name: "Action" }).bounds.height).toBe(28)

      setSize("lg")
      app.flush()
      expect(app.getByRole("button", { name: "Action" }).bounds.height).toBe(40)

      for (const next of ["secondary", "outline", "ghost", "destructive", "link", "default"] as const) {
        setVariant(next)
        app.flush()
        expect(app.getByRole("button", { name: "Action" })).toBeDefined()
      }
    } finally {
      app.unmount()
    }
  })

  test("preserves intrinsic button width in overflowing rows by default (shrink=0) and keeps label single-line", () => {
    const app = render(
      () => (
        <Row width={220} gap={8} align="center">
          <Text text="Very long status message that should ellipsize instead of crushing the button" grow={1} minWidth={0} maxLines={1} overflow="ellipsis" />
          <Button size="sm">Pause</Button>
        </Row>
      ),
      { size: { width: 220, height: 60 } },
    )
    try {
      const btn = app.getByRole("button", { name: "Pause" })
      const text = app.snapshot().find(n => n.label.startsWith("Very long status"))!
      expect(btn.bounds.height).toBe(28)
      expect(btn.bounds.width).toBeGreaterThanOrEqual(45)
      expect(text.bounds.x + text.bounds.width).toBeLessThanOrEqual(btn.bounds.x)
    } finally {
      app.unmount()
    }
  })

  test("supports Solid-compatible class, classList, surface-raised overrides, and unstyled headless mode", () => {
    const [active, setActive] = createSignal(false)
    let clicks = 0

    const tree = new FineTree(() => {}, () => {})
    tree.mount(() => (
      <Col>
        <Button class="rounded-full surface-raised px-6 text-xs font-mono text-accent">
          Raised Pill
        </Button>
        <Button
          variant="unstyled"
          class="bg-emerald-500 rounded-xl px-4 h-9 text-sm font-bold"
          classList={{ "rounded-full": active() }}
          onPress={() => { clicks++ }}
        >
          Headless
        </Button>
      </Col>
    ))

    const col = tree.root.children[0] as HostNode
    const [raisedBtn, headlessBtn] = col.children

    expect(raisedBtn.spec.kind).toBe("row")
    const raisedProps = raisedBtn.spec.props as Record<string, any>
    expect(raisedProps.padding).toEqual({ left: 24, right: 24 })
    expect(raisedProps.style.radius).toBe(Number.MAX_SAFE_INTEGER)
    expect(raisedProps.style.fill).toBe("s2")
    expect(raisedProps.style.shadow).toBeDefined()
    const raisedText = raisedBtn.children[0].spec.props as Record<string, any>
    expect(raisedText.color).toBe("accent")
    expect(raisedText.font).toContain("12px")

    const headlessProps = () => headlessBtn.spec.props as Record<string, any>
    expect(headlessProps().style.fill).toBe("emerald-500")
    expect(headlessProps().style.radius).toBe(12)
    expect(headlessProps().height).toBe(36)
    setActive(true)
    expect(headlessProps().style.radius).toBe(Number.MAX_SAFE_INTEGER)
    expect(clicks).toBe(0)

    const linkTree = new FineTree(() => {}, () => {})
    linkTree.mount(() => (
      <Row class={buttonVariants({ variant: "outline", size: "sm", class: "rounded-full" })}>
        <Text text="Link" class={buttonVariants({ variant: "outline", size: "sm" })} />
      </Row>
    ))
    const linkRow = linkTree.root.children[0]
    expect((linkRow.spec.props as Record<string, any>).height).toBe(28)
    expect((linkRow.spec.props as Record<string, any>).style.radius).toBe(Number.MAX_SAFE_INTEGER)
    expect((linkRow.spec.props as Record<string, any>).style.border).toEqual({ width: 1, color: "controlBorder" })
    expect((linkRow.children[0].spec.props as Record<string, any>).color).toBe("text")

    const app = render(() => (
      <Col gap={8}>
        <Button variant="unstyled" class="bg-emerald-500 rounded-xl px-4 h-9" onPress={() => { clicks++ }}>
          Headless Click
        </Button>
        <Button class="bg-sky-600 text-white" onPress={() => { clicks++ }}>
          {"String Child"}
        </Button>
      </Col>
    ))
    try {
      const btn = app.getByRole("button", { name: "Headless Click" })
      expect(btn.bounds.height).toBe(36)
      expect(app.click(btn)).toBe(true)
      expect(clicks).toBe(1)

      const childBtn = app.getByRole("button", { name: "String Child" })
      expect(app.click(childBtn)).toBe(true)
      expect(clicks).toBe(2)
    } finally {
      app.unmount()
    }
  })

  test("drives hover, active, disabled, and label group-disabled natively without JS phase recomputation", () => {
    const tree = new FineTree(() => {}, () => {})
    tree.mount(() => <Button variant="default">Submit</Button>)
    const row = tree.root.children[0] as HostNode
    const rowProps = row.spec.props as Record<string, any>
    const labelProps = row.children[0].spec.props as Record<string, any>

    expect(rowProps.hoverGroup).toBe(true)
    expect(rowProps.style.fill).toBe("accent")
    expect(rowProps.style.hover?.fill).toBe("accentHover")
    expect(rowProps.style.pressed?.fill).toBe("accentActive")
    expect(rowProps.style.pressed?.transform).toEqual({ scale: 0.98 })
    expect(rowProps.style.disabled?.fill).toBe("accent/55")
    expect(labelProps.color).toBe("onAccent")
    expect(labelProps.groupDisabled).toEqual({ color: "onAccent/65" })
  })

  test("composes mixed host elements and reactive text children while keeping ariaLabel in sync", () => {
    const [saving, setSaving] = createSignal(false)
    const app = render(() => (
      <Button disabled={saving()} onPress={() => setSaving(true)}>
        <Show when={saving()}><Rect width={12} height={12} /></Show>
        {saving() ? "Deploying" : "Deploy Release"}
      </Button>
    ))
    try {
      const btn = app.getByRole("button", { name: "Deploy Release" })
      expect(app.click(btn)).toBe(true)
      expect(app.getByRole("button", { name: "Deploying" }).disabled).toBe(true)
    } finally {
      app.unmount()
    }
  })
})
