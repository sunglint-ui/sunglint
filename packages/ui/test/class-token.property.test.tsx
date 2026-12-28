/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import {
  Canvas,
  CanvasLayer,
  Col,
  Collapse,
  Grid,
  GridCell,
  Image,
  Layers,
  Layout,
  LazyList,
  Overlay,
  Paragraph,
  Rect,
  Row,
  ScrollView,
  Svg,
  Text,
  Video,
  createSignal,
  defineLayoutProtocol,
  type Child,
  type ClassValue,
} from "../src"
import { FineTree, type HostNode } from "../src/host"
import {
  composeClassValues, mergeTwHostProps, preFoldStaticClassToken,
  TW_BOX_EXTRA, TW_BOX_GAP, TW_BOX_HEIGHT, TW_BOX_PAD_ALL, TW_BOX_PAD_B, TW_BOX_PAD_L, TW_BOX_PAD_R, TW_BOX_PAD_T,
  TW_BOX_STYLE, TW_BOX_WIDTH, TW_STYLE_BORDER_COLOR, TW_STYLE_BORDER_WIDTH, TW_STYLE_EXTRA, TW_STYLE_FILL,
  TW_STYLE_RADIUS, twBox, twStyle, twTok, unpackClassValue,
} from "../src/runtime/class-token"
import { createTwHost } from "../src/runtime/host-props"

/** Deterministic PRNG (Mulberry32). */
function rng(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function pick<T>(next: () => number, items: readonly T[]): T {
  return items[Math.floor(next() * items.length)]!
}

const dummyLayout = defineLayoutProtocol({
  measure: () => ({ width: 40, height: 20 }),
  arrange: () => {},
})

interface ViewDescriptor {
  readonly name: string
  readonly channel: "box" | "text"
  readonly supportsBoxStyle: boolean
  readonly mountClass: (props: {
    class?: ClassValue
    explicitWidth?: number
    explicitColor?: string
  }) => Child
  readonly mountClassName: (props: {
    className?: ClassValue
  }) => Child
  readonly extractTarget: (tree: FineTree) => {
    layoutProps: Record<string, any>
    styleProps: Record<string, any>
  }
}

const defaultExtract = (tree: FineTree) => {
  const node = tree.root.children[0] as HostNode
  const props = node.spec.props as Record<string, any>
  return { layoutProps: props, styleProps: props }
}

/** Exhaustive catalog of all 18 `@sunglint/ui` host and composite views. */
const all18Views: readonly ViewDescriptor[] = [
  {
    name: "Rect", channel: "box", supportsBoxStyle: true,
    mountClass: p => <Rect class={p.class} width={p.explicitWidth} />,
    mountClassName: p => <Rect className={p.className} />,
    extractTarget: defaultExtract,
  },
  {
    name: "Row", channel: "box", supportsBoxStyle: true,
    mountClass: p => <Row class={p.class} width={p.explicitWidth} />,
    mountClassName: p => <Row className={p.className} />,
    extractTarget: defaultExtract,
  },
  {
    name: "Col", channel: "box", supportsBoxStyle: true,
    mountClass: p => <Col class={p.class} width={p.explicitWidth} />,
    mountClassName: p => <Col className={p.className} />,
    extractTarget: defaultExtract,
  },
  {
    name: "Grid", channel: "box", supportsBoxStyle: true,
    mountClass: p => <Grid columns={[100]} class={p.class} width={p.explicitWidth} />,
    mountClassName: p => <Grid columns={[100]} className={p.className} />,
    extractTarget: defaultExtract,
  },
  {
    name: "GridCell", channel: "box", supportsBoxStyle: true,
    mountClass: p => <GridCell class={p.class} width={p.explicitWidth} />,
    mountClassName: p => <GridCell className={p.className} />,
    extractTarget: defaultExtract,
  },
  {
    name: "Layers", channel: "box", supportsBoxStyle: true,
    mountClass: p => <Layers class={p.class} width={p.explicitWidth} />,
    mountClassName: p => <Layers className={p.className} />,
    extractTarget: defaultExtract,
  },
  {
    name: "Layout", channel: "box", supportsBoxStyle: true,
    mountClass: p => <Layout layout={dummyLayout} class={p.class} width={p.explicitWidth} />,
    mountClassName: p => <Layout layout={dummyLayout} className={p.className} />,
    extractTarget: defaultExtract,
  },
  {
    name: "ScrollView", channel: "box", supportsBoxStyle: true,
    mountClass: p => <ScrollView class={p.class} width={p.explicitWidth} />,
    mountClassName: p => <ScrollView className={p.className} />,
    extractTarget: defaultExtract,
  },
  {
    name: "Text", channel: "text", supportsBoxStyle: false,
    mountClass: p => <Text text="hello" class={p.class} color={p.explicitColor as any} />,
    mountClassName: p => <Text text="hello" className={p.className} />,
    extractTarget: defaultExtract,
  },
  {
    name: "Paragraph", channel: "text", supportsBoxStyle: false,
    mountClass: p => <Paragraph text="hello" class={p.class} color={p.explicitColor as any} />,
    mountClassName: p => <Paragraph text="hello" className={p.className} />,
    extractTarget: defaultExtract,
  },
  {
    name: "Image", channel: "box", supportsBoxStyle: true,
    mountClass: p => <Image src="a.png" class={p.class} width={p.explicitWidth} />,
    mountClassName: p => <Image src="a.png" className={p.className} />,
    extractTarget: defaultExtract,
  },
  {
    name: "Svg", channel: "box", supportsBoxStyle: true,
    mountClass: p => <Svg markup="<svg/>" class={p.class} width={p.explicitWidth} />,
    mountClassName: p => <Svg markup="<svg/>" className={p.className} />,
    extractTarget: defaultExtract,
  },
  {
    name: "Video", channel: "box", supportsBoxStyle: true,
    mountClass: p => <Video src="v.mp4" class={p.class} width={p.explicitWidth} />,
    mountClassName: p => <Video src="v.mp4" className={p.className} />,
    extractTarget: defaultExtract,
  },
  {
    name: "Canvas", channel: "box", supportsBoxStyle: true,
    mountClass: p => <Canvas class={p.class} width={p.explicitWidth} />,
    mountClassName: p => <Canvas className={p.className} />,
    extractTarget: defaultExtract,
  },
  {
    name: "CanvasLayer", channel: "box", supportsBoxStyle: true,
    mountClass: p => <CanvasLayer class={p.class} width={p.explicitWidth} />,
    mountClassName: p => <CanvasLayer className={p.className} />,
    extractTarget: tree => {
      const root = tree.root.children[0] as HostNode
      const target = root.spec.kind === "col" ? (root.children[0] as HostNode) : root
      const props = target.spec.props as Record<string, any>
      return { layoutProps: props, styleProps: props }
    },
  },
  {
    name: "LazyList", channel: "box", supportsBoxStyle: true,
    mountClass: p => <LazyList items={[0]} itemHeight={20} renderItem={() => null} class={p.class} width={p.explicitWidth} />,
    mountClassName: p => <LazyList items={[0]} itemHeight={20} renderItem={() => null} className={p.className} />,
    extractTarget: defaultExtract,
  },
  {
    name: "Collapse", channel: "box", supportsBoxStyle: true,
    mountClass: p => <Collapse expanded class={p.class} width={p.explicitWidth}><Text text="in" /></Collapse>,
    mountClassName: p => <Collapse expanded className={p.className}><Text text="in" /></Collapse>,
    extractTarget: defaultExtract,
  },
  {
    name: "Overlay", channel: "box", supportsBoxStyle: true,
    mountClass: p => <Overlay open class={p.class} width={p.explicitWidth}><Text text="modal" /></Overlay>,
    mountClassName: p => <Overlay open className={p.className}><Text text="modal" /></Overlay>,
    extractTarget: tree => {
      const overlay = [...tree.overlays][0]!
      return {
        layoutProps: overlay.root.spec.props as Record<string, any>,
        styleProps: overlay.panel.spec.props as Record<string, any>,
      }
    },
  },
]

function makeRandomDualToken(next: () => number): {
  token: ClassValue
  box: Record<string, any>
  text: Record<string, any>
} {
  const widths = [48, 96, 160, 240] as const
  const heights = [24, 40, 80] as const
  const opacities = [0.5, 0.85, 1] as const
  const fills = ["surface", "panel", "accent", "s1", "s2"] as const
  const radii = [4, 8, 12, 16] as const
  const colors = ["text", "mutedText", "accent", "onAccent", "danger"] as const
  const fonts = ["400 12px sans-serif", "500 14px sans-serif", "600 16px monospace"] as const

  const box: Record<string, any> = {
    width: pick(next, widths),
    height: pick(next, heights),
    opacity: pick(next, opacities),
    style: {
      fill: pick(next, fills),
      radius: pick(next, radii),
      ...(next() > 0.5 ? { border: { width: 1, color: "border" } } : {}),
    },
  }
  const text: Record<string, any> = {
    color: pick(next, colors),
    font: pick(next, fonts),
  }
  const token = { __sunglintTw: true, box, text } as unknown as ClassValue
  return { token, box, text }
}

describe("Property tests: universal CompiledClassToken parity across all 18 @sunglint/ui views", () => {
  test("covers all 18 @sunglint/ui host and composite views", () => {
    expect(all18Views.length).toBe(18)
  })

  test("Property 1 (class / className parity & dual-channel isolation): every view unpacks its own channel identically via class and className", () => {
    const next = rng(0xc1a55001)
    for (const view of all18Views) {
      for (let trial = 0; trial < 8; trial++) {
        const { token, box, text } = makeRandomDualToken(next)

        const viaClass = new FineTree(() => {}, () => {})
        viaClass.mount(() => view.mountClass({ class: token }))
        const t1 = view.extractTarget(viaClass)

        const viaClassName = new FineTree(() => {}, () => {})
        viaClassName.mount(() => view.mountClassName({ className: token }))
        const t2 = view.extractTarget(viaClassName)

        if (view.channel === "box") {
          for (const t of [t1, t2]) {
            expect(t.layoutProps.width).toBe(box.width)
            expect(t.layoutProps.height).toBe(box.height)
            expect(t.layoutProps.opacity).toBe(box.opacity)
            if (view.supportsBoxStyle) {
              expect(t.styleProps.style?.fill).toBe(box.style.fill)
              expect(t.styleProps.style?.radius).toBe(box.style.radius)
              expect(t.styleProps.style?.border).toEqual(box.style.border)
            }
            // Dual-channel isolation: text channel MUST NOT leak onto box views
            expect(t.layoutProps.color).toBeUndefined()
            expect(t.layoutProps.font).toBeUndefined()
          }
        } else {
          for (const t of [t1, t2]) {
            expect(t.layoutProps.color).toBe(text.color)
            expect(t.layoutProps.font).toBe(text.font)
            // Dual-channel isolation: box channel MUST NOT leak onto text views
            expect(t.layoutProps.style?.fill).toBeUndefined()
            expect(t.layoutProps.width).toBeUndefined()
          }
        }
      }
    }
  })

  test("Property 2 (Reactive transitions & stale-field erasure): state cycle S0 -> S1 -> S2 -> S0 leaves zero stale fields on every view", () => {
    const next = rng(0xc1a55002)
    for (const view of all18Views) {
      const s0 = makeRandomDualToken(next)
      // S1 deliberately removes border (on box) or switches to a different token
      const s1Box = { width: 72, opacity: 0.75, style: { fill: "s3", radius: 6 } }
      const s1Text = { color: "danger", font: "700 18px sans-serif" }
      const s1Token = { __sunglintTw: true, box: s1Box, text: s1Text } as unknown as ClassValue
      const s2 = makeRandomDualToken(next)

      const [step, setStep] = createSignal<0 | 1 | 2>(0)
      const currentToken = () => (step() === 0 ? s0.token : step() === 1 ? s1Token : s2.token)

      const tree = new FineTree(() => {}, () => {})
      tree.mount(() => view.mountClass({ get class() { return currentToken() } }))

      const assertState = (expectedBox: Record<string, any>, expectedText: Record<string, any>) => {
        const t = view.extractTarget(tree)
        if (view.channel === "box") {
          expect(t.layoutProps.width).toBe(expectedBox.width)
          expect(t.layoutProps.height).toBe(expectedBox.height)
          expect(t.layoutProps.opacity).toBe(expectedBox.opacity)
          expect(t.styleProps.style?.fill).toBe(expectedBox.style.fill)
          expect(t.styleProps.style?.radius).toBe(expectedBox.style.radius)
          expect(t.styleProps.style?.border).toEqual(expectedBox.style.border)
        } else {
          expect(t.layoutProps.color).toBe(expectedText.color)
          expect(t.layoutProps.font).toBe(expectedText.font)
        }
      }

      assertState(s0.box, s0.text)
      setStep(1)
      assertState(s1Box, s1Text)
      setStep(2)
      assertState(s2.box, s2.text)
      setStep(0)
      assertState(s0.box, s0.text)
    }
  })

  test("Property 3 (Explicit prop precedence): explicit JSX prop overrides colliding token field while preserving siblings on every view", () => {
    const next = rng(0xc1a55003)
    for (const view of all18Views) {
      const { token, box, text } = makeRandomDualToken(next)
      const tree = new FineTree(() => {}, () => {})
      tree.mount(() => view.mountClass({
        class: token,
        explicitWidth: 333,
        explicitColor: "success",
      }))
      const t = view.extractTarget(tree)
      if (view.channel === "box") {
        expect(t.layoutProps.width).toBe(333)
        expect(t.layoutProps.height).toBe(box.height)
        expect(t.styleProps.style?.fill).toBe(box.style.fill)
      } else {
        expect(t.layoutProps.color).toBe("success")
        expect(t.layoutProps.font).toBe(text.font)
      }
    }
  })

  test("Property 4 (Structured TwClassToken/TwBox/TwStyle equivalence): scalar fast fold, pre-fold, mixed extra/paintEffect/plain tokens, and createTwHost key removal match plain-object semantics", () => {
    const next = rng(0xc1a55004)
    const fills = ["accent", "s1", "s2", "surface", "danger"] as const
    const colors = ["border", "accent", "text"] as const
    const pads = [0, 4, 8, 12, 16] as const

    for (let trial = 0; trial < 80; trial++) {
      const len = 1 + Math.floor(next() * 7)
      const structuredParts: ClassValue[] = []
      const plainParts: ClassValue[] = []

      for (let i = 0; i < len; i++) {
        const mode = Math.floor(next() * 5)
        if (mode === 0) {
          // Pure hot TwBox (style + scalar padding + gap/width/height)
          const fill = next() < 0.6 ? fills[Math.floor(next() * fills.length)] : undefined
          const radius = next() < 0.5 ? Math.floor(next() * 12) : undefined
          const bw = next() < 0.5 ? 1 + Math.floor(next() * 3) : undefined
          const bc = next() < 0.5 ? colors[Math.floor(next() * colors.length)] : undefined
          let sMask = 0
          const plainStyle: Record<string, unknown> = {}
          if (fill !== undefined) { sMask |= TW_STYLE_FILL; plainStyle.fill = fill }
          if (radius !== undefined) { sMask |= TW_STYLE_RADIUS; plainStyle.radius = radius }
          if (bw !== undefined || bc !== undefined) {
            const b: Record<string, unknown> = {}
            if (bw !== undefined) { sMask |= TW_STYLE_BORDER_WIDTH; b.width = bw }
            if (bc !== undefined) { sMask |= TW_STYLE_BORDER_COLOR; b.color = bc }
            plainStyle.border = b
          }
          let bMask = 0
          const plainBox: Record<string, unknown> = {}
          const st = sMask !== 0 ? twStyle(sMask, fill, radius, bw, bc) : null
          if (st) { bMask |= TW_BOX_STYLE; plainBox.style = plainStyle }
          const pAll = next() < 0.5 ? pads[Math.floor(next() * pads.length)] : undefined
          if (pAll !== undefined) { bMask |= TW_BOX_PAD_ALL; plainBox.padding = pAll }
          const gap = next() < 0.4 ? pads[Math.floor(next() * pads.length)] : undefined
          if (gap !== undefined) { bMask |= TW_BOX_GAP; plainBox.gap = gap }
          const w = next() < 0.4 ? 40 + Math.floor(next() * 80) : undefined
          if (w !== undefined) { bMask |= TW_BOX_WIDTH; plainBox.width = w }
          const h = next() < 0.4 ? 20 + Math.floor(next() * 60) : undefined
          if (h !== undefined) { bMask |= TW_BOX_HEIGHT; plainBox.height = h }
          structuredParts.push(twTok(bMask !== 0 ? twBox(bMask, st, pAll ?? 0, 0, 0, 0, gap, w, h) : undefined))
          plainParts.push({ __sunglintTw: true, box: bMask !== 0 ? plainBox : undefined } as ClassValue)
        } else if (mode === 1) {
          // Edge padding TwBox (partial or full edges)
          let bMask = 0
          const pe: Record<string, number> = {}
          const t = next() < 0.5 ? pads[Math.floor(next() * pads.length)] : undefined
          const r = next() < 0.5 ? pads[Math.floor(next() * pads.length)] : undefined
          const b = next() < 0.5 ? pads[Math.floor(next() * pads.length)] : undefined
          const l = next() < 0.5 ? pads[Math.floor(next() * pads.length)] : undefined
          if (t !== undefined) { bMask |= TW_BOX_PAD_T; pe.top = t }
          if (r !== undefined) { bMask |= TW_BOX_PAD_R; pe.right = r }
          if (b !== undefined) { bMask |= TW_BOX_PAD_B; pe.bottom = b }
          if (l !== undefined) { bMask |= TW_BOX_PAD_L; pe.left = l }
          if (bMask === 0) { bMask = TW_BOX_PAD_L | TW_BOX_PAD_R; pe.right = 12; pe.left = 12 }
          structuredParts.push(twTok(twBox(bMask, null, pe.top ?? 0, pe.right ?? 0, pe.bottom ?? 0, pe.left ?? 0)))
          plainParts.push({ __sunglintTw: true, box: { padding: pe } } as ClassValue)
        } else if (mode === 2) {
          // Mixed TwBox + extra (hover / paintEffect / opacity)
          const usePaintEffect = next() < 0.5
          const sExtra: Record<string, unknown> = usePaintEffect
            ? { paintEffect: { name: "glass", params: { blur: 4 } } }
            : { hover: { fill: "s2" } }
          const st = twStyle(TW_STYLE_RADIUS | TW_STYLE_EXTRA, undefined, 8, undefined, undefined, sExtra)
          const bExtra = { opacity: 0.9, align: "center" }
          structuredParts.push(twTok(twBox(TW_BOX_STYLE | TW_BOX_EXTRA, st, 0, 0, 0, 0, undefined, undefined, undefined, bExtra)))
          plainParts.push({
            __sunglintTw: true,
            box: { style: { radius: 8, ...sExtra }, ...bExtra },
          } as ClassValue)
        } else if (mode === 3) {
          // Text-only token (box === undefined)
          structuredParts.push(twTok(undefined, { color: "text", __font: { size: 12 } }))
          plainParts.push({ __sunglintTw: true, text: { color: "text", __font: { size: 12 } } } as ClassValue)
        } else {
          // Plain record token mixed in
          const fill = fills[Math.floor(next() * fills.length)]
          structuredParts.push({ __sunglintTw: true, box: { style: { fill }, grow: 1 } } as ClassValue)
          plainParts.push({ __sunglintTw: true, box: { style: { fill }, grow: 1 } } as ClassValue)
        }
      }

      const composedStructured = composeClassValues(structuredParts)
      const composedPlain = composeClassValues(plainParts)
      const expectedBox = unpackClassValue(composedPlain, false)
      expect(unpackClassValue(composedStructured, false)).toEqual(expectedBox)
      expect(unpackClassValue(preFoldStaticClassToken(composedStructured), false)).toEqual(expectedBox)
      expect(mergeTwHostProps([composedStructured], false)).toEqual(expectedBox)
      expect(mergeTwHostProps([composedStructured], false, true)).toEqual(expectedBox)
    }

    // Verify createTwHost matchedPrev key-removal optimization removes keys when switching to a smaller keyset
    const [wide, setWide] = createSignal(true)
    const wideTok = twTok(twBox(TW_BOX_STYLE | TW_BOX_GAP | TW_BOX_WIDTH, twStyle(TW_STYLE_FILL, "accent"), 0, 0, 0, 0, 8, 120))
    const narrowTok = twTok(twBox(TW_BOX_STYLE, twStyle(TW_STYLE_FILL, "s1")))
    const tree = new FineTree(() => {}, () => {})
    try {
      tree.mount(() => createTwHost("col", () => mergeTwHostProps([wide() ? wideTok : narrowTok], false)))
      const node = tree.root.children[0]
      const props = () => node.spec.props as Record<string, unknown>
      expect(props().gap).toBe(8)
      expect(props().width).toBe(120)
      expect((props().style as { fill?: string }).fill).toBe("accent")
      setWide(false)
      expect(props().gap).toBeUndefined()
      expect(props().width).toBeUndefined()
      expect((props().style as { fill?: string }).fill).toBe("s1")
      setWide(true)
      expect(props().gap).toBe(8)
      expect(props().width).toBe(120)
      expect((props().style as { fill?: string }).fill).toBe("accent")
    } finally {
      tree.dispose()
    }
  })
})
