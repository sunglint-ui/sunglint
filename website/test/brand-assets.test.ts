import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { vectors } from "../../scripts/brand-assets"
import { drawings, glints, spine } from "../../scripts/sunglint-mark"

const root = resolve(import.meta.dir, "../..")

test("GS-8: every committed drawing of the mark is the one the script computes", () => {
  // Refresh with: bun scripts/brand-assets.ts
  for (const [path, source] of Object.entries(vectors)) {
    expect({ path, same: readFileSync(resolve(root, path), "utf8") === source }).toEqual({ path, same: true })
  }
})

test("GS-8: at every size light falls on each stretch of the S, and little falls beside it", () => {
  for (const drawing of drawings) {
    const line = spine(drawing.path), stretches = Array<number>(14).fill(0)
    let beside = 0
    for (const { x, y, light, distance } of glints(drawing)) {
      if (distance > 0.24) { beside += light; continue }
      const nearest = line.reduce((best, point, index) =>
        Math.hypot(point[0] - x, point[1] - y) < Math.hypot(line[best][0] - x, line[best][1] - y) ? index : best, 0)
      stretches[Math.min(13, Math.floor(nearest / line.length * 14))] += light
    }
    const total = stretches.reduce((sum, light) => sum + light)
    expect({ rows: drawing.rows, darkest: Math.min(...stretches) / (total / 14) > 0.3, beside: beside / total < 0.1 })
      .toEqual({ rows: drawing.rows, darkest: true, beside: true })
  }
})

test("the water of the mark plays in a loop", () => {
  const large = drawings[drawings.length - 1], [first, last] = [0, 1].map(moment => glints({ ...large, moment }))
  expect(last).toHaveLength(first.length)
  first.forEach((dot, index) => expect(last[index].radius).toBeCloseTo(dot.radius, 9))
  expect(glints({ ...large, moment: 0.5 }).map(dot => dot.radius)).not.toEqual(first.map(dot => dot.radius))
})

test("the icons and the social card that the site links exist", () => {
  const pages = ["astro.config.mjs", "src/pages/index.astro", "src/components/SiteHeader.astro"]
  const links = pages.flatMap(page => readFileSync(resolve(root, "website", page), "utf8").match(/\/[a-z0-9-]+\.(?:png|ico|svg)/g) ?? [])
  expect(links.length).toBeGreaterThan(5)
  for (const link of links) expect({ link, exists: existsSync(resolve(root, `website/public${link}`)) }).toEqual({ link, exists: true })
})
