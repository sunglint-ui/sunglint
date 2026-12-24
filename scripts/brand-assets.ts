/**
 * Writes every file made from the Sunglint mark (see sunglint-mark.ts):
 *
 *   bun scripts/brand-assets.ts           (after `bun install` in website/, which brings sharp)
 */
import { createRequire } from "node:module"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { drawingFor, glints, gold, type Dot, type View } from "./sunglint-mark"

const root = fileURLToPath(new URL("..", import.meta.url))
const FULL = 1024 // Pixels, for the drawing with every detail.
const round = (value: number, digits = 1) => +value.toFixed(digits)

/** The dots in units of 1/1000 of the tile. Those of the same light share one path, whose round line ends are the dots. */
function drawn(dots: readonly Dot[], colored = true): string {
  const groups = new Map<string, string[]>()
  for (const { x, y, radius, light, dim } of dots) {
    const level = Math.ceil(light * 20) / 20
    const paint = !colored ? "currentColor" : level > 0 ? gold(level) : `#6096aa" stroke-opacity="${round(0.25 + dim * 2)}`
    // The sizes are steps as well, fine enough not to show.
    const key = `<path stroke="${paint}" stroke-width="${Math.round(radius * 500) * 2}" d="`
    groups.set(key, [...groups.get(key) ?? [], `M${round(500 + x * 500)} ${round(500 + y * 500)}h.1`])
  }
  return `<g fill="none" stroke-linecap="round">${[...groups].map(([key, points]) => `${key}${points.join("")}"/>`).join("")}</g>`
}

const night = '<linearGradient id="sunglint-night" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#12303f"/><stop offset="1" stop-color="#07131d"/></linearGradient>'
const svg = (body: string, width = 1000, height = width) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${body}</svg>\n`

/** The mark for a size in pixels. `inset` leaves the margin that macOS expects around an icon. iOS cuts the corners itself. */
function tile(pixels: number, { inset = 0, radius = 225 } = {}): string {
  const body = `<rect width="1000" height="1000" rx="${radius}" fill="url(#sunglint-night)"/>${drawn(glints(drawingFor(pixels)))}`
  return svg(`<defs>${night}</defs>${inset ? `<g transform="translate(${inset} ${inset}) scale(${(1000 - 2 * inset) / 1000})">${body}</g>` : body}`)
}

function socialCard(): string {
  const width = 1200, height = 630, unit = 330, x = 300, y = 315 // The middle of the S, and half the size of its tile.
  const view: View = { left: -x / unit, right: (width - x) / unit, top: -y / unit, bottom: (height - y) / unit }
  // No dots behind the words.
  const water = glints(drawingFor(FULL), view).filter(dot => Math.abs(dot.x * unit + x - 840) > 310 || Math.abs(dot.y * unit + y - 335) > 115)
  return svg(`<defs>${night}</defs><rect width="${width}" height="${height}" fill="url(#sunglint-night)"/>
  <g transform="translate(${x - unit} ${y - unit}) scale(${unit / 500})">${drawn(water)}</g>
  <g font-family="Inter, Helvetica Neue, Helvetica, Arial, sans-serif"><text x="560" y="318" font-size="112" font-weight="700" letter-spacing="-4" fill="#F7FAFB">Sunglint</text>
  <text x="566" y="384" font-size="31" fill="#A9C0C8">One TSX app, in the browser and on the</text><text x="566" y="428" font-size="31" fill="#A9C0C8">desktop, drawn entirely on the GPU.</text></g>`, width, height)
}

/** The vector files by path. A test compares them with what is committed. */
export const vectors: Readonly<Record<string, string>> = {
  "assets/svg/sunglint.svg": tile(FULL),
  "assets/svg/sunglint-mono.svg": svg(drawn(glints(drawingFor(64)), false)),
  "assets/svg/sunglint-app-icon.svg": tile(FULL, { inset: 97.5 }),
  "website/public/favicon.svg": tile(32),
}

/** An `.ico` file is a table of contents followed by the PNG files. */
function ico(images: readonly { size: number; png: Buffer }[]): Buffer {
  const header = Buffer.alloc(6 + 16 * images.length)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(images.length, 4)
  let offset = header.length
  images.forEach(({ size, png }, index) => {
    const entry = 6 + 16 * index
    header.writeUInt8(size % 256, entry)
    header.writeUInt8(size % 256, entry + 1)
    header.writeUInt16LE(1, entry + 4)
    header.writeUInt16LE(32, entry + 6)
    header.writeUInt32LE(png.length, entry + 8)
    header.writeUInt32LE(offset, entry + 12)
    offset += png.length
  })
  return Buffer.concat([header, ...images.map(image => image.png)])
}

if (import.meta.main) {
  const sharp = createRequire(resolve(root, "website/package.json"))("sharp")
  const png = (source: string, width: number, height = width): Promise<Buffer> =>
    sharp(Buffer.from(source), { density: 144 }).resize(width, height).png({ compressionLevel: 9 }).toBuffer()
  const save = (path: string, data: string | Buffer) => {
    mkdirSync(dirname(resolve(root, path)), { recursive: true })
    writeFileSync(resolve(root, path), data)
  }
  for (const [path, source] of Object.entries(vectors)) save(path, source)
  const icon = vectors["assets/svg/sunglint-app-icon.svg"]
  for (const size of [16, 32, 48, 64, 128, 256, 512, 1024]) save(`assets/png/sunglint-${size}.png`, await png(tile(size), size))
  const appIcon = await png(icon, 1024)
  save("assets/png/sunglint-app-icon.png", appIcon)
  save("packages/cli/src/template-icon.png", appIcon)
  save("website/public/favicon.ico", ico(await Promise.all([16, 32, 48].map(async size => ({ size, png: await png(tile(size), size) })))))
  save("website/public/apple-touch-icon.png", await png(tile(180, { radius: 0 }), 180))
  save("website/public/icon-512.png", await png(icon, 512))
  save("website/public/social-card.png", await png(socialCard(), 1200, 630))
}
