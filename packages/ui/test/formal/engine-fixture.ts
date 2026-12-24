// Shared app inputs only. Scroll position, focus, layout and presentation are engine outputs.
export const themes = [
  { background: "#09090b", accent: "#2b7fff", text: "#fafafa", border: "#27272a" },
  { background: "#10141c", accent: "#38bdf8", text: "#e2e8f0", border: "#334155" },
] as const

export interface CardModel {
  readonly key: number
  readonly height: number
  readonly fill: `#${string}`
  readonly border: boolean
  readonly hidden: boolean
  readonly opacity: number
  readonly clickable: boolean
}

export interface Caption {
  readonly text: string
  readonly accent?: string
  readonly lines: 1 | 2 | 3
}

export interface LogicalAppState {
  readonly caption: Caption
  readonly highlighted: boolean
  readonly viewportWidth: number
  readonly viewportHeight: number
  readonly scale: 1 | 2
  readonly dark: boolean
  readonly sidebarWidth: number
  readonly overlay: "closed" | "popover" | "modal" | "nested"
  readonly cards: readonly CardModel[]
}

export type EngineEvent =
  | { readonly kind: "insert"; readonly key: number; readonly height: number; readonly fill: `#${string}`; readonly clickable: boolean; readonly at: "head" | "tail" | "mid" }
  | { readonly kind: "remove"; readonly index: number }
  | { readonly kind: "reverse" }
  | { readonly kind: "mutate"; readonly index: number; readonly height?: number; readonly fill?: `#${string}`; readonly border?: boolean; readonly hidden?: boolean; readonly opacity?: number }
  | { readonly kind: "sidebar"; readonly width: number }
  | { readonly kind: "theme"; readonly dark: boolean }
  | { readonly kind: "resize"; readonly width: number; readonly height: number; readonly scale: 1 | 2 }
  | { readonly kind: "scroll"; readonly offset: number }
  | { readonly kind: "overlay"; readonly mode: LogicalAppState["overlay"] }
  | { readonly kind: "hover"; readonly x: number; readonly y: number }
  | { readonly kind: "click"; readonly x: number; readonly y: number }
  | { readonly kind: "tab"; readonly reverse: boolean }
  | { readonly kind: "caption"; readonly value: Caption }
  | { readonly kind: "highlight" }
  | { readonly kind: "invalidate-text" | "reset-textures" }
  | { readonly kind: "interrupt"; readonly layer: "content" | "overlay" | "both"; readonly after: 0 | 1 | 2 | 3 | 4 | 5; readonly failures: 1 | 2 }
  | { readonly kind: "reject-frame" }
  | { readonly kind: "reentrant-request" }
  | { readonly kind: "dispose" }

export const palette: readonly `#${string}`[] = ["#1e293b", "#334155", "#0f766e", "#7c3aed", "#b45309", "#be123c"]

export function initialAppState(): LogicalAppState {
  return {
    caption: { text: "Panel", lines: 2 },
    highlighted: false,
    viewportWidth: 360,
    viewportHeight: 240,
    scale: 1,
    dark: false,
    sidebarWidth: 88,
    overlay: "closed",
    cards: [
      { key: 1, height: 24, fill: "#1e293b", border: false, hidden: false, opacity: 1, clickable: true },
      { key: 2, height: 32, fill: "#334155", border: true, hidden: false, opacity: 1, clickable: false },
      { key: 3, height: 28, fill: "#0f766e", border: false, hidden: false, opacity: 0.75, clickable: true },
    ],
  }
}

/** The app changes width once before delivery and again inside the first onFrame. */
export function reentrantWidths(side: number): [number, number] {
  return side === 88 ? [92, 88] : [88, 96]
}

export function reduceInput(state: LogicalAppState, ev: EngineEvent): LogicalAppState {
  switch (ev.kind) {
    case "insert": {
      const card: CardModel = {
        key: ev.key, height: ev.height, fill: ev.fill, border: false, hidden: false, opacity: 1, clickable: ev.clickable,
      }
      const next = [...state.cards]
      if (ev.at === "head") next.unshift(card)
      else if (ev.at === "tail") next.push(card)
      else next.splice(Math.floor(next.length / 2), 0, card)
      return { ...state, cards: next }
    }
    case "remove": {
      if (state.cards.length <= 1) return state
      const idx = ev.index % state.cards.length
      return { ...state, cards: state.cards.filter((_, i) => i !== idx) }
    }
    case "reverse":
      return { ...state, cards: [...state.cards].reverse() }
    case "mutate": {
      if (state.cards.length === 0) return state
      const idx = ev.index % state.cards.length
      const next = state.cards.map((c, i) => i !== idx ? c : {
        ...c,
        height: ev.height ?? c.height,
        fill: ev.fill ?? c.fill,
        border: ev.border ?? c.border,
        hidden: ev.hidden ?? c.hidden,
        opacity: ev.opacity ?? c.opacity,
      })
      return { ...state, cards: next }
    }
    case "sidebar":
      return { ...state, sidebarWidth: ev.width }
    case "theme":
      return { ...state, dark: ev.dark }
    case "resize":
      return { ...state, viewportWidth: ev.width, viewportHeight: ev.height, scale: ev.scale }
    case "caption":
      return { ...state, caption: ev.value }
    case "highlight":
      return { ...state, highlighted: !state.highlighted }
    case "interrupt": {
      const label = state.caption.text === "Alpha" ? "Bravo" : "Alpha"
      return {
        ...state,
        caption: ev.layer === "overlay" ? state.caption : { text: label, lines: 2 },
        overlay: state.overlay === "closed" && ev.layer !== "content" ? "popover" : state.overlay,
        highlighted: ev.layer === "content" ? state.highlighted : !state.highlighted,
      }
    }
    case "reject-frame":
      return { ...state, sidebarWidth: state.sidebarWidth === 88 ? 94 : 88 }
    case "reentrant-request":
      return { ...state, sidebarWidth: reentrantWidths(state.sidebarWidth)[1] }
    case "overlay":
      return { ...state, overlay: ev.mode }
    default:
      return state
  }
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function generateHistory(seed: number, length: number): EngineEvent[] {
  const rand = mulberry32(seed)
  let nextKey = 100
  const history: EngineEvent[] = []
  for (let i = 0; i < length; i++) {
    const r = rand()
    if (r < 0.14) {
      history.push({
        kind: "insert",
        key: nextKey++,
        height: 16 + Math.floor(rand() * 24),
        fill: palette[Math.floor(rand() * palette.length)],
        clickable: rand() < 0.6,
        at: rand() < 0.34 ? "head" : rand() < 0.67 ? "tail" : "mid",
      })
    } else if (r < 0.24) {
      history.push({ kind: "remove", index: Math.floor(rand() * 10) })
    } else if (r < 0.30) {
      history.push({ kind: "reverse" })
    } else if (r < 0.48) {
      history.push({
        kind: "mutate",
        index: Math.floor(rand() * 10),
        height: rand() < 0.4 ? 18 + Math.floor(rand() * 22) : undefined,
        fill: rand() < 0.5 ? palette[Math.floor(rand() * palette.length)] : undefined,
        border: rand() < 0.4 ? rand() < 0.5 : undefined,
        hidden: rand() < 0.25 ? rand() < 0.3 : undefined,
        opacity: rand() < 0.3 ? (rand() < 0.5 ? 0.5 : 1) : undefined,
      })
    } else if (r < 0.56) {
      history.push({ kind: "sidebar", width: 60 + Math.floor(rand() * 60) })
    } else if (r < 0.63) {
      history.push({ kind: "theme", dark: rand() < 0.5 })
    } else if (r < 0.69) {
      history.push({
        kind: "resize",
        width: 280 + Math.floor(rand() * 180),
        height: 180 + Math.floor(rand() * 140),
        scale: rand() < 0.5 ? 1 : 2,
      })
    } else if (r < 0.76) {
      history.push({ kind: "scroll", offset: Math.floor(rand() * 120) })
    } else if (r < 0.80) {
      const open = rand() < 0.5
      history.push({ kind: "overlay", mode: !open ? "closed" : rand() < 0.5 ? "modal" : "popover" })
    } else if (r < 0.86) {
      history.push({ kind: "hover", x: Math.floor(rand() * 360), y: Math.floor(rand() * 240) })
    } else if (r < 0.91) {
      history.push({ kind: "click", x: Math.floor(rand() * 360), y: Math.floor(rand() * 240) })
    } else if (r < 0.95) {
      history.push({ kind: "tab", reverse: rand() < 0.5 })
    } else if (r < 0.98) {
      history.push({ kind: "reject-frame" })
    } else {
      history.push({ kind: "reentrant-request" })
    }
  }
  return history
}

// Keep the original seeds reproducible. Mix the extended inputs into a separate suite.
export function mixedHistory(seed: number, length: number): EngineEvent[] {
  const random = mulberry32(seed ^ 0x72b71e11)
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]
  const titles = ["Panel", "Other", "A\nA", "一二三四五六七八九", "go👩‍💻é", "rows\r\nnext", "  ", "123456789012345", ""]
  return generateHistory(seed, length).map((event): EngineEvent => {
    switch (Math.floor(random() * 12)) {
      case 0: case 1: return { kind: "caption", value: {
        text: pick(titles), lines: pick([1, 2, 3] as const), accent: pick([undefined, undefined, "docs", "条目", "A\nA"]),
      } }
      case 2: case 3: return { kind: "overlay", mode: pick(["closed", "modal", "nested"] as const) }
      case 4: return { kind: "interrupt", layer: pick(["content", "overlay", "both"] as const),
        after: pick([0, 1, 2, 3, 4, 5] as const), failures: random() < 0.5 ? 1 : 2 }
      case 5: return { kind: random() < 0.5 ? "invalidate-text" : "reset-textures" }
      default: return event
    }
  })
}
