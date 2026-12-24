/**
 * The Sunglint mark: sunlight on irregular water, sampled on a grid of dots.
 *
 * Nothing draws the S. It is a path of light, as the sun leaves one on the sea: near the path almost every wave sends the
 * sun to the eye, and further away only the steepest do. The waves decide where it breaks and how wide it is, so it is
 * different at every moment. The mark is one of them, and moving `moment` from 0 to 1 plays a loop.
 *
 * The tile is [-1, 1] squared with y down.
 */
const TURN = Math.PI * 2
const clamp = (x: number, low = 0, high = 1) => Math.min(high, Math.max(low, x))
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t) }

interface Wave { x: number; y: number; k: number; slope: number; cycles: number; phase: number }
type Point = readonly [number, number]

export interface Drawing {
  /** Rows of dots. A small icon needs few and large ones. */
  rows: number
  /** Which sea, and when in its loop. */
  seed: number
  moment: number
  /** The length of the shortest wave. */
  shortest: number
  /** Half the width and a quarter of the height of the S. */
  path: Point
  /** Half the width of the path, and how far its light fades out beside it. */
  width: number
  fade: number
  /** How steep a wave must be to flash on the path. Off the path it is always the same. */
  threshold: number
  contrast: number
  /** The largest radius of a dot, in rows. */
  dot: number
  /** How far the slope of the water moves the path, and its height a dot. */
  sway: number
  lift: number
  /** How visible the water is where no light falls. */
  water: number
}
/** `light` is 0 where only the water shows. */
export interface Dot { x: number; y: number; radius: number; light: number; dim: number; distance: number }
export interface View { left: number; right: number; top: number; bottom: number }

const calm = { shortest: 0.3, contrast: 0.9, sway: 0.04, lift: 0.03, water: 0 }
/**
 * One drawing for each range of sizes, by the smallest size in pixels. A large one scaled down is only a blur. The seas and
 * moments are those, out of some hundred, that spread the light most evenly along the S.
 */
export const drawings: readonly (Drawing & { from: number })[] = [
  { from: 0, ...calm, rows: 11, seed: 40, moment: 0.8247, path: [0.5, 0.36], width: 0.08, fade: 0.12, threshold: -2.3, dot: 0.58, contrast: 0.7 },
  { from: 24, ...calm, rows: 16, seed: 35, moment: 0.1772, path: [0.47, 0.35], width: 0.1, fade: 0.14, threshold: -2, dot: 0.54 },
  { from: 64, ...calm, rows: 24, seed: 38, moment: 0.7527, path: [0.44, 0.33], width: 0.11, fade: 0.17, threshold: -1.7, dot: 0.52 },
  { from: 96, rows: 36, seed: 14, moment: 0.92, path: [0.4, 0.31], width: 0.105, fade: 0.17, threshold: -1.25, dot: 0.52,
    shortest: 0.11, contrast: 1.25, sway: 0.07, lift: 0.1, water: 0.16 },
]
export const drawingFor = (pixels: number): Drawing => drawings.findLast(drawing => drawing.from <= pixels) ?? drawings[0]

function randomFrom(seed: number): () => number {
  let state = seed * 2654435761 >>> 0 || 1
  return () => {
    state ^= state << 13; state >>>= 0
    state ^= state >>> 17
    state ^= state << 5; state >>>= 0
    return state / 4294967296
  }
}

/** Waves of every length, mostly towards the viewer. Each runs a whole number of cycles, so that the loop closes. */
function sea(seed: number, shortest: number): Wave[] {
  const count = 40, longest = 1.5, random = randomFrom(seed)
  let variance = 0
  const waves = Array.from({ length: count }, (_, index) => {
    const length = longest * (shortest / longest) ** ((index + random()) / count)
    const k = TURN / length, angle = (random() + random() - 1) * 0.9
    const slope = (length / longest) ** 0.25 * (0.6 + 0.8 * random())
    const cycles = Math.max(1, Math.round(Math.sqrt(k / 5) * 1.3)) * (random() < 0.12 ? -1 : 1)
    variance += (slope * Math.cos(angle)) ** 2 / 2
    return { x: k * Math.sin(angle), y: k * Math.cos(angle), k, slope, cycles, phase: random() * TURN }
  })
  return waves.map(wave => ({ ...wave, slope: wave.slope / Math.sqrt(variance) }))
}

/** The middle of the path: two arcs of an ellipse that meet in the center of the tile. */
export function spine([width, height]: Point): Point[] {
  const steps = 48, end = 0.3
  const upper = Array.from({ length: steps + 1 }, (_, step): Point => {
    const angle = -end + (end - 0.75 * TURN) * step / steps
    return [width * Math.cos(angle), height * (Math.sin(angle) - 1)]
  })
  return [...upper, ...upper.slice(0, -1).reverse().map(([x, y]): Point => [-x, -y])]
}

function distanceTo(line: readonly Point[], x: number, y: number): number {
  let nearest = Infinity
  for (let index = 1; index < line.length; index++) {
    const [ax, ay] = line[index - 1], [bx, by] = line[index]
    const dx = bx - ax, dy = by - ay
    const along = clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))
    nearest = Math.min(nearest, (x - ax - along * dx) ** 2 + (y - ay - along * dy) ** 2)
  }
  return Math.sqrt(nearest)
}

/** The dots of a drawing. Without a `view` they fade out towards the corners of the tile. */
export function glints(drawing: Drawing, view?: View): Dot[] {
  const { rows, moment, width, fade, threshold, contrast, sway, lift, water } = drawing
  const waves = sea(drawing.seed, drawing.shortest), line = spine(drawing.path)
  const rowHeight = 2 / rows, columnWidth = rowHeight / 0.866
  const { left, right, top, bottom } = view ?? { left: -1, right: 1, top: -1, bottom: 1 }
  const dots: Dot[] = []
  for (let row = Math.floor((top + 1) / rowHeight); row * rowHeight - 1 < bottom + rowHeight; row++) {
    for (let column = Math.floor((left + 1) / columnWidth) - 1; column * columnWidth - 1 < right + columnWidth; column++) {
      const x = -1 + (column + Math.abs(row % 2) / 2) * columnWidth, y = -1 + (row + 0.5) * rowHeight
      let height = 0, slopeX = 0, slopeY = 0
      for (const wave of waves) {
        const angle = wave.x * x + wave.y * y - TURN * wave.cycles * moment + wave.phase
        const slope = wave.slope * Math.cos(angle)
        height += wave.slope / wave.k * Math.sin(angle)
        slopeX += slope * wave.x / wave.k
        slopeY += slope * wave.y / wave.k
      }
      const distance = distanceTo(line, x + slopeX * sway, y + slopeY * sway * 0.6)
      const needed = mix(threshold, 2.4, smooth(width - fade / 2, width + fade, distance))
      const px = x + slopeX * lift * rowHeight, py = y - height * lift
      const corner = Math.hypot(Math.max(0, Math.abs(px) - 0.54), Math.max(0, Math.abs(py) - 0.54))
      const visible = view ? 1 : smooth(0.42, 0.2, corner)
      const light = smooth(needed - 0.875, needed + 2.5, slopeY) ** contrast * visible
      const dim = water * visible * clamp(0.5 + slopeY * 0.35)
      const radius = rowHeight * drawing.dot * Math.max(Math.sqrt(light), dim)
      if (radius >= rowHeight * 0.04) dots.push({ x: px, y: py, radius, light: light > 0.03 ? light : 0, dim, distance })
    }
  }
  return dots
}

const GOLD: readonly (readonly [number, readonly number[]])[] = [
  [0, [104, 74, 34]], [0.3, [186, 128, 44]], [0.6, [238, 184, 82]], [0.85, [255, 224, 146]], [1, [255, 248, 226]],
]

/** The color of a dot by its light, from a dull gold to almost white. */
export function gold(light: number): `#${string}` {
  const upper = Math.max(1, GOLD.findIndex(([at]) => light <= at))
  const [from, dark] = GOLD[upper - 1], [to, bright] = GOLD[upper]
  return `#${dark.map((value, channel) => Math.round(value + (bright[channel] - value) * (light - from) / (to - from))
    .toString(16).padStart(2, "0")).join("")}`
}
