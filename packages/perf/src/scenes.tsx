import {
  batch, Canvas, CanvasLayer, Col, createMemo, createSelector, createSignal, For, Grid, GridCell, Index, LazyList, Overlay, Paragraph, rawColor, Rect, Row, ScrollView,
  Layers, Show, Spacer, Text, type Accessor, type BoxShadow, type Child, type RawColor,
} from "@sunglint/ui"
import type { Harness, Viewport } from "./harness"

export interface SceneRun {
  /** Builds the scene's root. It runs once, in the mounted scene. */
  readonly view: () => Child
  /** Change something before frame `frame`. It must schedule a frame, or the run fails. */
  step(frame: number): void
}

export interface Scene {
  readonly name: string
  readonly description: string
  readonly viewport?: Viewport
  setup(harness: Harness): SceneRun
}

export const defaultViewport: Viewport = { width: 1440, height: 900, scale: 2 }

const shadow: BoxShadow = { color: rawColor("#00000040"), offsetY: 4, blur: 12 }
const white = rawColor("#ffffff")
const warm = rawColor("#ffe2c4")

/** A grid of rounded, shadowed cards; `fill` picks each card's paint, a plain colour or an accessor that changes. */
function Cards(props: { count: number; fill: (index: number) => RawColor | Accessor<RawColor>; perRow?: number }) {
  const perRow = props.perRow ?? 30
  const rows = Array.from({ length: Math.ceil(props.count / perRow) }, (_, row) => row)
  return <Col gap={8}>
    {rows.map(row => {
      const cells: number[] = []
      for (let column = 0; column < perRow && row * perRow + column < props.count; column++) cells.push(row * perRow + column)
      return <Row gap={6}>
        {cells.map(index => {
          const fill = props.fill(index)
          return typeof fill === "function"
            ? <Rect width={40} height={30} style={{ fill: fill(), radius: 6, shadow }} />
            : <Rect width={40} height={30} style={{ fill, radius: 6, shadow }} />
        })}
      </Row>
    })}
  </Col>
}

/** Deterministic text so every run lays out the same words. */
function words(seed: number, count: number): string {
  const vocabulary = ["render", "layout", "signal", "batch", "frame", "glyph", "atlas", "scroll", "shadow", "quad",
    "metal", "texture", "anchor", "overlay", "paragraph", "measure", "commit", "present", "clip", "scene"]
  let state = seed * 2654435761 >>> 0
  const out: string[] = []
  for (let index = 0; index < count; index++) {
    state = (state * 1664525 + 1013904223) >>> 0
    out.push(vocabulary[state % vocabulary.length])
  }
  return out.join(" ")
}

/** Scroll back and forth by `step` pixels per frame across `span` frames. */
function sweep(frame: number, step: number, span = 60): number {
  const phase = frame % (span * 2)
  return (phase < span ? phase : span * 2 - phase) * step
}

function StormCell(props: { value: Accessor<number> }) {
  return <Text text={String(props.value())} />
}

const churnRows = Array.from({ length: 300 }, (_, index) => index)
const green = rawColor("#22c55e")
const blue = rawColor("#3b82f6")

function Churn(props: { show: Accessor<boolean> }) {
  return <Show when={props.show()} fallback={<Text text="Empty" />}>
    <Col gap={2}>
      {churnRows.map(index => <Row gap={8}>
        <Rect width={16} height={16} style={{ fill: index % 2 ? blue : green, radius: 4 }} />
        <Text text={`Row ${index}`} />
      </Row>)}
    </Col>
  </Show>
}

const boardRows = Array.from({ length: 300 }, (_, index) => index)
const captionFont = "12px sans-serif"
const swatchSize = 12
const gray = rawColor("#d4d4d4")
const dividerGray = rawColor("#e5e5e5")

function BoardRow(props: { index: number; selected: boolean }) {
  return <Row gap={8} height={20} align="center">
    <Rect width={swatchSize} height={swatchSize} style={{ radius: 3, fill: props.selected ? blue : gray }} />
    <Text text={`Item ${props.index}`} width={80} />
    <Col gap={2}>
      <Text text="Static caption" font={captionFont} lineHeight={14} />
      <Row height={2}><Rect width={40} style={{ fill: dividerGray }} /><Spacer /></Row>
    </Col>
    <Show when={props.selected}><Text text="Selected" /></Show>
  </Row>
}

/** A board row as an app draws it: a hover highlight, a faded caption and a clickable swatch. */
function InteractiveBoardRow(props: { index: number; selected: boolean }) {
  return <Row gap={8} height={20} align="center" style={{ radius: 4, hover: { fill: dividerGray } }}>
    <Rect width={swatchSize} height={swatchSize} onClick={() => {}} style={{ radius: 3, fill: props.selected ? blue : gray }} />
    <Text text={`Item ${props.index}`} width={80} />
    <Col gap={2} opacity={0.6}>
      <Text text="Static caption" font={captionFont} lineHeight={14} />
      <Row height={2}><Rect width={40} style={{ fill: dividerGray }} /><Spacer /></Row>
    </Col>
    <Show when={props.selected}><Text text="Selected" /></Show>
  </Row>
}

function listItems() {
  return Array.from({ length: 5000 }, (_, id) => ({ id, title: `Item ${id}`, detail: words(id + 7, 8) }))
}

type ListItem = ReturnType<typeof listItems>[number]

function ListRow(props: { item: ListItem }) {
  return <Row gap={10} padding={6}>
    <Rect width={32} height={32} style={{ fill: rawColor("#64748b"), radius: 16 }} />
    <Col gap={2}>
      <Text text={props.item.title} />
      <Text text={props.item.detail} />
    </Col>
  </Row>
}

const chartInset = { top: 24, right: 24, bottom: 32, left: 48 }
const chartFill = rawColor("#11161f")
const chartGrid = rawColor("#1f2937")
const chartLine = rawColor("#38bdf8")
const chartDot = rawColor("#facc15")
const chartCursor = rawColor("#f43f5e")

function paragraphGrid(unique: boolean): Scene {
  return {
    name: unique ? "paragraph-grid-unique" : "paragraph-grid",
    description: unique ? "600 two-run labels with a new identifier in every cell every frame."
      : "600 live two-run status labels in fixed grid tracks, with changing text widths.",
    viewport: { width: 800, height: 600, scale: 1 },
    setup() {
      const columns = Array<number>(20).fill(40)
      const rows = Array<number>(30).fill(20)
      const cells = Array.from({ length: rows.length * columns.length }, (_, i) => i)
      const states = ["OK", "Wait", "Run", "Idle"]
      const [frame, setFrame] = createSignal(0)
      const identifier = (i: number) => unique ? (frame() * cells.length + i).toString(36).padStart(5, "0") : String(i % 10)
      return {
        view: () => <Grid columns={columns} rows={rows}>
          {cells.map(i => <GridCell align="center">
            <Paragraph font="11px system-ui" lineHeight={14} maxLines={1} selectable={false}
              runs={[{ text: states[(frame() + i) % states.length] }, { text: identifier(i), color: blue }]} />
          </GridCell>)}
        </Grid>,
        step: frame => setFrame(frame + 1),
      }
    },
  }
}

export const scenes: readonly Scene[] = [
  {
    name: "cards-one-card",
    description: "600 shadowed cards. One card changes colour each frame.",
    setup() {
      const [tint, setTint] = createSignal<RawColor>(white)
      return {
        view: () => <Col padding={12} style={{ fill: rawColor("#f4f4f4") }}>
          <Cards count={600} fill={index => index === 95 ? tint : white} />
        </Col>,
        step: frame => setTint(frame % 2 ? white : warm),
      }
    },
  },
  {
    name: "cards-background",
    description: "600 shadowed cards; the background changes each frame, so every pixel repaints.",
    setup() {
      const [background, setBackground] = createSignal<RawColor>(rawColor("#f4f4f4"))
      return {
        view: () => <Layers grow={1}>
          <Rect sizing="matchParent" style={{ fill: background() }} />
          <Col padding={12}><Cards count={600} fill={() => white} /></Col>
        </Layers>,
        step: frame => setBackground(frame % 2 ? rawColor("#f4f4f4") : rawColor("#ececec")),
      }
    },
  },
  paragraphGrid(false),
  paragraphGrid(true),
  {
    name: "text-counter",
    description: "40 wrapped paragraphs of native text; a counter label re-renders each frame.",
    setup() {
      const [count, setCount] = createSignal(0)
      const paragraphs = Array.from({ length: 40 }, (_, index) => words(index + 1, 40))
      return {
        view: () => <Col padding={16} gap={6} grow={1}>
          <Text text={`Frame ${count()}`} />
          {paragraphs.map(text => <Text text={text} />)}
        </Col>,
        step: frame => setCount(frame + 1),
      }
    },
  },
  {
    name: "list-scroll",
    description: "A 5,000-item LazyList scrolled 40 px per frame.",
    setup() {
      const [offset, setOffset] = createSignal(0)
      const items = listItems()
      return {
        view: () => <LazyList grow={1} offset={offset()} items={items} itemKey={item => item.id} estimatedItemHeight={44}
          renderItem={item => <ListRow item={item} />} />,
        step: frame => setOffset(400 + sweep(frame, 40)),
      }
    },
  },
  {
    name: "list-scroll-fast",
    description: "A 5,000-item LazyList scrubbed back and forth 4 round-trips/sec (15-frame period at 60 Hz).",
    setup() {
      const [offset, setOffset] = createSignal(0)
      const items = listItems()
      return {
        view: () => <LazyList grow={1} offset={offset()} items={items} itemKey={item => item.id} estimatedItemHeight={44}
          renderItem={item => <ListRow item={item} />} />,
        // 4 round-trips/s at 60 Hz = 15 frames/cycle; oscillates 400..5200 px (~100 items per swipe).
        step: frame => setOffset(400 + Math.round(2400 * (1 + Math.sin((2 * Math.PI * frame) / 15)))),
      }
    },
  },
  {
    name: "sticky-siblings",
    description: "A scroll view with 4,096 rows and 512 alternating sticky headers and footers. One header changes its inset each frame.",
    viewport: { width: 320, height: 240, scale: 1 },
    setup() {
      const rows = Array.from({ length: 4096 }, (_, i) => i)
      const [inset, setInset] = createSignal(0)
      // At scroll offset 1200, row 96 is pinned and row 112 has yet to push it away.
      return {
        view: () => <ScrollView width={320} height={240} offset={1200}>
          {rows.map(i => <Rect width={300} height={12}
            sticky={i % 8 === 0 ? (i % 16 === 0 ? "top" : "bottom") : undefined}
            stickyOffset={i === 96 ? inset() : undefined} style={{ fill: i % 8 ? white : warm }} />)}
        </ScrollView>,
        step: frame => setInset(1 + frame % 2),
      }
    },
  },
  {
    name: "cards-layout-resize",
    description: "600 flex-growing rects (20x30) in nested Col/Row containers resizing width every frame (100% sunglint-scene-core eligible).",
    setup() {
      const rows = Array.from({ length: 20 }, (_, row) => row)
      const cols = Array.from({ length: 30 }, (_, col) => col)
      const [width, setWidth] = createSignal(1400)
      return {
        view: () => <Col width={width()} padding={12} gap={6} style={{ fill: rawColor("#f4f4f4") }}>
          {rows.map(row => <Row gap={4}>
            {cols.map(col => <Rect grow={1} height={28}
              style={{ fill: (row + col) % 2 ? rawColor("#cbd5e1") : rawColor("#94a3b8"), radius: 4 }} />)}
          </Row>)}
        </Col>,
        step: frame => setWidth(1000 + ((frame * 37) % 420)),
      }
    },
  },
  {
    name: "layout-resize",
    description: "40 rows of growing cells and labels; the viewport width alternates each frame.",
    setup(harness) {
      const rows = Array.from({ length: 40 }, (_, row) => row)
      const cells = Array.from({ length: 8 }, (_, cell) => cell)
      return {
        view: () => <Col padding={12} gap={4} grow={1}>
          {rows.map(row => <Row gap={6}>
            <Text text={`Row ${row}`} />
            {cells.map(cell => <Rect grow={1} height={14}
              style={{ fill: cell % 2 ? rawColor("#cbd5e1") : rawColor("#94a3b8"), radius: 3 }} />)}
          </Row>)}
        </Col>,
        step: frame => harness.resize({ ...defaultViewport, width: frame % 2 ? 1440 : 1200 }),
      }
    },
  },
  {
    name: "signal-storm",
    description: "1,000 components each read their own signal; all of them change in one batch each frame.",
    setup() {
      const cells = Array.from({ length: 1000 }, () => createSignal(0))
      const groups = Array.from({ length: 40 }, (_, row) => cells.slice(row * 25, row * 25 + 25))
      return {
        view: () => <Col padding={12} gap={2}>
          {groups.map(group => <Row gap={4}>{group.map(([value]) => <StormCell value={value} />)}</Row>)}
        </Col>,
        step: frame => batch(() => { for (const [, set] of cells) set(frame + 1) }),
      }
    },
  },
  {
    name: "overlay-blur",
    description: "An overlay with backdrop blur over 600 cards; one card behind it changes each frame.",
    setup() {
      const [tint, setTint] = createSignal<RawColor>(white)
      return {
        view: () => <Col padding={12} style={{ fill: rawColor("#f4f4f4") }}>
          <Cards count={600} fill={index => index === 95 ? tint : white} />
          <Overlay open placement={{ kind: "center" }} width={480} backdropClass="backdrop-blur-[12px]" style={{ fill: rawColor("#ffffffcc"), radius: 12 }}>
            <Col padding={16}><Text text={words(3, 12)} /></Col>
          </Overlay>
        </Col>,
        step: frame => setTint(frame % 2 ? white : warm),
      }
    },
  },
  {
    name: "mount-churn",
    description: "A 300-row subtree of rects and labels mounts and unmounts on alternate frames.",
    setup() {
      const [show, setShow] = createSignal(false)
      return {
        view: () => <Col padding={12} grow={1}><Churn show={show} /></Col>,
        step: frame => setShow(frame % 2 === 0),
      }
    },
  },
  {
    name: "rows-rerender",
    description: "300 TSX rows follow a shared selection; the selected swatch and badge move each frame.",
    setup() {
      const [selected, setSelected] = createSignal(0)
      return {
        view: () => {
          const isSelected = createSelector(selected)
          return <Col padding={12} grow={1}>
            <Col gap={2}>
              <For each={boardRows}>{index => <BoardRow index={index} selected={isSelected(index)} />}</For>
            </Col>
          </Col>
        },
        step: frame => setSelected((frame + 1) % boardRows.length),
      }
    },
  },
  {
    name: "rows-rerender-interactive",
    description: "rows-rerender with hover highlights, faded captions and click targets inside a clipped column.",
    setup() {
      const [selected, setSelected] = createSignal(0)
      return {
        view: () => {
          const isSelected = createSelector(selected)
          return <Col padding={12} grow={1}>
            <Col gap={2} clip>
              <For each={boardRows}>{index => <InteractiveBoardRow index={index} selected={isSelected(index)} />}</For>
            </Col>
          </Col>
        },
        step: frame => setSelected((frame + 1) % boardRows.length),
      }
    },
  },
  {
    name: "canvas-chart-crosshair",
    description: "2000-point polyline + 500 scatter dots on static CanvasLayers while a crosshair moves every frame.",
    setup() {
      const [cursor, setCursor] = createSignal(0)
      const count = 2000
      const values = new Float32Array(count)
      for (let i = 0; i < count; i++) values[i] = Math.sin(i * 0.03) * 0.35 + Math.cos(i * 0.011) * 0.12 + 0.5
      const points = new Float32Array(count * 2)
      return {
        view: () => <Col padding={24} grow={1}>
          <Canvas grow={1} style={{ fill: chartFill, radius: 8 }}>
            <CanvasLayer inset={chartInset} draw={(ctx, size) => {
              for (let i = 0; i <= 8; i++) {
                const y = (size.height * i) / 8
                ctx.drawLine(0, y, size.width, y, chartGrid, 1)
              }
              for (let i = 0; i <= 10; i++) {
                const x = (size.width * i) / 10
                ctx.drawLine(x, 0, x, size.height, chartGrid, 1)
              }
            }} />
            <CanvasLayer inset={chartInset} clip draw={(ctx, size) => {
              const step = size.width / (count - 1)
              for (let i = 0; i < count; i++) {
                points[i * 2] = i * step
                points[i * 2 + 1] = size.height * (1 - values[i])
              }
              ctx.drawPolyline(points, chartLine, 1.5)
              for (let i = 0; i < count; i += 4) ctx.fillCircle(points[i * 2], points[i * 2 + 1], 2.5, chartDot)
            }} />
            <CanvasLayer inset={chartInset} clip draw={(ctx, size) => {
              const t = cursor()
              const x = size.width * t
              const index = Math.min(count - 1, Math.max(0, Math.round(t * (count - 1))))
              const y = size.height * (1 - values[index])
              ctx.drawLine(x, 0, x, size.height, chartCursor, 1)
              ctx.fillCircle(x, y, 5, chartCursor)
            }} />
          </Canvas>
        </Col>,
        step: frame => setCursor((((frame + 1) * 17) % 100) / 100),
      }
    },
  },
  {
    name: "canvas-chart-pan",
    description: "2000-point Float32Array polyline pans and redraws every frame on the fast GPU quad path.",
    setup() {
      const [phase, setPhase] = createSignal(0)
      const count = 2000
      const points = new Float32Array(count * 2)
      return {
        view: () => <Col padding={24} grow={1}>
          <Canvas grow={1} style={{ fill: chartFill, radius: 8 }}>
            <CanvasLayer inset={chartInset} clip draw={(ctx, size) => {
              const shift = phase()
              const step = size.width / (count - 1)
              for (let i = 0; i < count; i++) {
                points[i * 2] = i * step
                points[i * 2 + 1] = size.height * (0.5 - Math.sin(i * 0.03 + shift) * 0.38)
              }
              ctx.drawPolyline(points, chartLine, 1.5)
            }} />
          </Canvas>
        </Col>,
        step: frame => setPhase((frame + 1) * 0.08),
      }
    },
  },
  {
    name: "text-column-reflow",
    description: "40x70-word Setup-once paragraphs in an 800x600 ScrollView reflowing across distinct sine column widths (450..750pt).",
    viewport: { width: 800, height: 600, scale: 2 },
    setup() {
      const vocab = [
        "window", "button", "layout", "render", "scroll", "update", "shadow", "cursor",
        "memory", "thread", "signal", "bitmap", "stroke", "column", "editor", "kernel",
        "packet", "vector", "syntax", "buffer", "format", "cipher", "socket", "module",
        "branch", "commit", "server", "client", "screen", "pointer", "display", "palette",
      ] as const
      const paragraphs: string[] = []
      for (let p = 1; p <= 40; p++) {
        let seed = p >>> 0
        const tokens: string[] = []
        for (let w = 0; w < 70; w++) {
          seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
          tokens.push(vocab[(seed >>> 16) % 32]!)
        }
        paragraphs.push(tokens.join(" "))
      }
      const widthFor = (f: number) => Math.round(600 + 150 * Math.sin(f / 30))
      const [frameNumber, setFrameNumber] = createSignal(0)
      const columnWidth = createMemo(() => widthFor(frameNumber()))
      const black = rawColor("#000000")
      const reflowFont = '13px -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif'
      let cursor = 0
      return {
        view: () => (
          <ScrollView grow={1} width="100%" align="start" style={{ fill: white }}>
            <Col width={columnWidth()} padding={12} gap={8} align="stretch">
              <Index each={paragraphs}>
                {text => <Text text={text()} font={reflowFont} lineHeight={16} color={black} />}
              </Index>
            </Col>
          </ScrollView>
        ),
        step() {
          const curW = widthFor(cursor)
          let next = cursor + 1
          while (widthFor(next) === curW) next++
          cursor = next
          setFrameNumber(next)
        },
      }
    },
  },
]
