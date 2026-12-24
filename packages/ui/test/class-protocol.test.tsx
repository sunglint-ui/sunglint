/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import {
  Canvas,
  CanvasLayer,
  Col,
  Collapse,
  Image,
  LazyList,
  Overlay,
  Rect,
  Row,
  Svg,
  Text,
  Video,
  createSignal,
  rawColor,
  type ClassValue,
} from "../src"
import {
  FineTree,
  createScene,
  quadRecordWords,
  type HostNode,
} from "../src/host"
import { NativeInput } from "../../native/src/platform/native-input"
import { lightTheme } from "../../tailwind/src"
import { noResources, noText, noop } from "./harness"

const token = (
  box?: Record<string, unknown>,
  text?: Record<string, unknown>,
): ClassValue => ({ __sunglintTw: true, ...(box ? { box } : {}), ...(text ? { text } : {}) } as unknown as ClassValue)

function mountTree(factory: () => any) {
  const tree = new FineTree(() => {}, () => {})
  tree.mount(factory)
  return { tree, root: tree.root.children[0] }
}

const propsOf = (node: HostNode) => node.spec.props as Record<string, any>

describe("Universal host class / className / classList protocol (Phase 3)", () => {
  test("createHost / setHostProp natively unpacks CompiledClassToken on box and text hosts with explicit prop precedence", () => {
    const [active, setActive] = createSignal(false)

    const { root: node } = mountTree(() => (
      <Row
        class={active()
          ? token({ padding: 16, style: { fill: "accent", radius: 12 } })
          : token({ padding: 8, gap: 6, style: { fill: "s1", border: { width: 1, color: "border" } } })}
        gap={10}
      >
        <Text
          text="Label"
          class={active()
            ? token(undefined, { color: "onAccent", font: "600 14px sans-serif" })
            : token(undefined, { color: "mutedText", font: "400 12px sans-serif" })}
        />
      </Row>
    ))

    expect(propsOf(node).padding).toBe(8)
    // Explicit gap={10} takes precedence over class token gap: 6
    expect(propsOf(node).gap).toBe(10)
    expect(propsOf(node).style.fill).toBe("s1")
    expect(propsOf(node).style.border).toEqual({ width: 1, color: "border" })
    expect(propsOf(node.children[0]).color).toBe("mutedText")
    expect(propsOf(node.children[0]).font).toBe("400 12px sans-serif")

    setActive(true)
    expect(propsOf(node).padding).toBe(16)
    expect(propsOf(node).gap).toBe(10)
    expect(propsOf(node).style.fill).toBe("accent")
    expect(propsOf(node).style.radius).toBe(12)
    // Stale border from previous token is cleared on reactive update
    expect(propsOf(node).style.border).toBeUndefined()
    expect(propsOf(node.children[0]).color).toBe("onAccent")
    expect(propsOf(node.children[0]).font).toBe("600 14px sans-serif")
  })

  test("Image, Svg, Video, Canvas, CanvasLayer, LazyList, Collapse, and Overlay accept compiled class tokens", () => {
    const [open, setOpen] = createSignal(true)
    const [accent, setAccent] = createSignal(false)

    const { tree, root: node } = mountTree(() => (
      <Col>
        <Image src="demo.png" class={token({ width: 120, height: 80, opacity: 0.9 })} />
        <Svg markup="<svg/>" class={token({ width: 24, height: 24, alignSelf: "center" })} />
        <Video src="clip.mp4" class={token({ width: 320, height: 180, grow: 1 })} />
        <Canvas class={token({ width: 200, height: 100, style: { fill: "s1", radius: 8 } })} />
        <CanvasLayer class={token({ style: { fill: "s2", radius: 6 } })} />
        <LazyList
          items={[0, 1, 2]}
          itemHeight={28}
          class={token({ height: 140, padding: 8, style: { fill: "surface" } })}
          renderItem={i => <Text text={`Row ${i}`} />}
        />
        <Collapse expanded={open()} class={token({ width: 240, alignSelf: "stretch" })}>
          <Text text="Collapsible" />
        </Collapse>
        <Overlay
          open={open()}
          class={accent()
            ? token({ padding: 20, style: { fill: "accent", radius: 16 } })
            : token({ padding: 12, style: { fill: "surface", radius: 12, border: { width: 1, color: "border" } } })}
        >
          <Text text="Modal body" />
        </Overlay>
      </Col>
    ))

    const [img, svg, video, canvas, canvasLayer, lazyList, collapse] = node.children
    expect(propsOf(img).width).toBe(120)
    expect(propsOf(img).height).toBe(80)
    expect(propsOf(img).opacity).toBe(0.9)

    expect(propsOf(svg).width).toBe(24)
    expect(propsOf(svg).height).toBe(24)
    expect(propsOf(svg).alignSelf).toBe("center")

    expect(propsOf(video).width).toBe(320)
    expect(propsOf(video).height).toBe(180)
    expect(propsOf(video).grow).toBe(1)

    expect(propsOf(canvas).width).toBe(200)
    expect(propsOf(canvas).height).toBe(100)
    expect(propsOf(canvas).style.fill).toBe("s1")
    expect(propsOf(canvas).style.radius).toBe(8)

    expect(propsOf(canvasLayer).style.fill).toBe("s2")
    expect(propsOf(canvasLayer).style.radius).toBe(6)

    expect(propsOf(lazyList).height).toBe(140)
    expect(propsOf(lazyList).padding).toBe(8)
    expect(propsOf(lazyList).style.fill).toBe("surface")

    expect(propsOf(collapse).width).toBe(240)
    expect(propsOf(collapse).alignSelf).toBe("stretch")

    // Overlay mounts into tree.overlays and unpacks box style reactively onto root & panel
    expect(tree.overlays.size).toBe(1)
    const overlay = [...tree.overlays][0]
    expect(propsOf(overlay.root).padding).toBe(12)
    expect(propsOf(overlay.panel).style.fill).toBe("surface")
    expect(propsOf(overlay.panel).style.radius).toBe(12)
    expect(propsOf(overlay.panel).style.border).toEqual({ width: 1, color: "border" })

    setAccent(true)
    expect(propsOf(overlay.root).padding).toBe(20)
    expect(propsOf(overlay.panel).style.fill).toBe("accent")
    expect(propsOf(overlay.panel).style.radius).toBe(16)
    expect(propsOf(overlay.panel).style.border).toBeUndefined()

    setOpen(false)
    expect(tree.overlays.size).toBe(0)
  })

  test("groupActive and groupDisabled style descendants and disabled masks hover/active states", () => {
    const [disabled, setDisabled] = createSignal(false)
    let pending: ((now: number) => void) | undefined
    let input!: NativeInput
    const colors = new Map<number, number[]>()
    const emptyUploads = { orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: 0 }

    const scene = createScene({
      theme: { get: () => lightTheme },
      viewport: () => ({ width: 200, height: 80, scale: 1 }),
      requestFrame(cb) {
        pending = cb
        return () => { if (pending === cb) pending = undefined }
      },
      ...noResources,
      text: noText,
      onError: error => { throw error },
      presenter: {
        render({ tables }) {
          tables.instances.flush((data, offset, length) => {
            const words = quadRecordWords.instances
            const floats = new Float32Array(data, offset, length / 4)
            for (let start = 0; start < floats.length; start += words) {
              const idx = offset / (4 * words) + start / words
              colors.set(idx, [...floats.subarray(start + 4, start + 8)])
            }
            return 0
          })
          return emptyUploads
        },
        dispose() {},
      },
      connectInput(interaction) {
        input = new NativeInput(
          { setWindowTextInput: noop, writeWindowClipboard: noop, setWindowCursor: noop, openWindowURL: noop },
          interaction,
          () => ({ width: 200, height: 80, scale: 1, visible: true, focused: true, dark: false }),
          noText,
          error => { throw error },
        )
        return input
      },
    })

    const IDLE_ROW = rawColor("#ff0000")
    const HOVER_ROW = rawColor("#00ff00")
    const ACTIVE_ROW = rawColor("#0000ff")
    const DISABLED_ROW = rawColor("#808080")
    const IDLE_CHILD = rawColor("#112233")
    const ACTIVE_CHILD = rawColor("#00ffff")
    const DISABLED_CHILD = rawColor("#aaaaaa")

    const frame = (now: number) => {
      const cb = pending
      pending = undefined
      cb?.(now)
    }

    const paintedRgba = () => [...colors.values()].map(c => c.map(v => Math.round(v * 255)))
    const hasRgb = (r: number, g: number, b: number) =>
      paintedRgba().some(([cr, cg, cb]) => cr === r && cg === g && cb === b)

    try {
      scene.update(() => (
        <Row
          hoverGroup
          width={140}
          height={40}
          padding={8}
          accessibility={() => ({ role: "button", label: "Group Action", disabled: disabled() })}
          style={{
            fill: IDLE_ROW,
            hover: { fill: HOVER_ROW },
            active: { fill: ACTIVE_ROW, transform: { scale: 0.96 } },
            disabled: { fill: DISABLED_ROW },
          }}
        >
          <Rect
            width={16}
            height={16}
            style={{ fill: IDLE_CHILD }}
            groupActive={{ fill: ACTIVE_CHILD }}
            groupDisabled={{ fill: DISABLED_CHILD }}
          />
        </Row>
      ))
      frame(0)
      expect(hasRgb(255, 0, 0)).toBe(true)
      expect(hasRgb(0x11, 0x22, 0x33)).toBe(true)

      // Hover over Row -> row paints HOVER_ROW
      input.handle({ type: "pointermove", x: 30, y: 20, button: 0 })
      frame(16)
      expect(hasRgb(0, 255, 0)).toBe(true)

      // Pointer down on Row -> row paints ACTIVE_ROW AND child paints groupActive (ACTIVE_CHILD)
      input.handle({ type: "pointerdown", x: 30, y: 20, button: 0 })
      frame(32)
      expect(hasRgb(0, 0, 255)).toBe(true)
      expect(hasRgb(0, 255, 255)).toBe(true)

      input.handle({ type: "pointerup", x: 30, y: 20, button: 0 })
      frame(48)

      // Disable the Row -> row paints DISABLED_ROW and child paints groupDisabled (DISABLED_CHILD)
      setDisabled(true)
      frame(64)
      expect(hasRgb(0x80, 0x80, 0x80)).toBe(true)
      expect(hasRgb(0xaa, 0xaa, 0xaa)).toBe(true)

      // Hovering & pressing while disabled MUST stay on DISABLED_ROW / DISABLED_CHILD (never hover/active)
      input.handle({ type: "pointermove", x: 30, y: 20, button: 0 })
      input.handle({ type: "pointerdown", x: 30, y: 20, button: 0 })
      frame(80)
      expect(hasRgb(0x80, 0x80, 0x80)).toBe(true)
      expect(hasRgb(0xaa, 0xaa, 0xaa)).toBe(true)
      expect(hasRgb(0, 255, 0)).toBe(false)
      expect(hasRgb(0, 0, 255)).toBe(false)
      expect(hasRgb(0, 255, 255)).toBe(false)
    } finally {
      scene.dispose()
    }
  })

  test("dormant transition-all + active:scale stays allocation-free at rest/hover and lazily promotes on press and initial disabled opacity", () => {
    const [dimmed, setDimmed] = createSignal(false)
    let pending: ((now: number) => void) | undefined
    let input!: NativeInput
    const emptyUploads = { orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: 0 }
    const viewTree = new FineTree()

    const scene = createScene({
      theme: { get: () => lightTheme },
      viewTree,
      viewport: () => ({ width: 200, height: 120, scale: 1 }),
      requestFrame(cb) {
        pending = cb
        return () => { if (pending === cb) pending = undefined }
      },
      ...noResources,
      text: noText,
      onError: error => { throw error },
      presenter: {
        render() { return emptyUploads },
        dispose() {},
      },
      connectInput(interaction) {
        input = new NativeInput(
          { setWindowTextInput: noop, writeWindowClipboard: noop, setWindowCursor: noop, openWindowURL: noop },
          interaction,
          () => ({ width: 200, height: 120, scale: 1, visible: true, focused: true, dark: false }),
          noText,
          error => { throw error },
        )
        return input
      },
    })

    const frame = (now: number) => {
      const cb = pending
      pending = undefined
      cb?.(now)
    }

    try {
      scene.update(() => (
        <Col gap={4}>
          <Row
            width={100}
            height={32}
            transition={{ all: { durationMs: 150, easing: "ease-out" } }}
            style={{
              fill: "accent",
              hover: { fill: "s2" },
              active: { fill: "s3", transform: { scale: 0.96 } },
            }}
          />
          <Row
            width={100}
            height={32}
            transition={{ all: { durationMs: 150, easing: "ease-out" } }}
            accessibility={{ role: "button", label: "Initially Disabled", disabled: true }}
            style={{ fill: "accent", disabled: { opacity: 0.5 } }}
          />
          <Rect
            width={100}
            height={20}
            transition={{ opacity: { durationMs: 200, easing: "linear" } }}
            opacity={dimmed() ? 0.5 : undefined}
            style={{ fill: "surface" }}
          />
        </Col>
      ))
      frame(0)

      const col = viewTree.root.children[0] as HostNode
      const [idleBtn, disabledBtn, opacityRect] = col.children

      // At rest: idle button and idle opacity rect allocate ZERO ViewTransition
      expect(idleBtn.transition).toBeUndefined()
      expect(opacityRect.transition).toBeUndefined()
      // Initially disabled button with disabled:opacity-50 promotes on frame 1
      expect(disabledBtn.transition).toBeDefined()

      // Hovering idle button (color-only hover) keeps ViewTransition dormant
      input.handle({ type: "pointermove", x: 30, y: 16, button: 0 })
      frame(16)
      expect(idleBtn.transition).toBeUndefined()

      // Pressing idle button lazily promotes ViewTransition and snaps scale to 0.96
      input.handle({ type: "pointerdown", x: 30, y: 16, button: 0 })
      frame(32)
      expect(idleBtn.transition).toBeDefined()
      expect(idleBtn.transition!.scaleX).toBeCloseTo(0.96, 3)

      // Releasing animates scale smoothly back from 0.96 -> 1.0
      input.handle({ type: "pointerup", x: 30, y: 16, button: 0 })
      frame(48)
      frame(100)
      expect(idleBtn.transition!.scaleX).toBeGreaterThan(0.96)
      expect(idleBtn.transition!.scaleX).toBeLessThan(1)
      frame(260)
      expect(idleBtn.transition!.scaleX).toBeCloseTo(1, 3)

      // Changing opacity from idle undefined -> 0.5 animates smoothly from 1.0 -> 0.5
      setDimmed(true)
      frame(300)
      expect(opacityRect.transition).toBeDefined()
      expect(opacityRect.transition!.opacity).toBeCloseTo(1, 2)
      frame(400)
      expect(opacityRect.transition!.opacity).toBeCloseTo(0.75, 2)
      frame(520)
      expect(opacityRect.transition!.opacity).toBeCloseTo(0.5, 2)
    } finally {
      scene.dispose()
    }
  })
})
