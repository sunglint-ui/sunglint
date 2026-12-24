import { expect, test } from "bun:test"
import {
  FrameWork, Surface, joinWork, needsFullDamage, needsGeometry, requiredSurfaces,
} from "../../src/runtime/invalidation"
import { verifySemilattice } from "./laws"

// The oracle keeps the entire input set. Specify each consumer independently of
// the runtime's encoding, including the case where an overlay disappears on retry.
const producers = { ...FrameWork, ContentRetained: Surface.Content, OverlayRetained: Surface.Overlay }
type Source = Exclude<keyof typeof producers, "None">
const sources = (Object.keys(producers) as (keyof typeof producers)[]).filter(name => name !== "None")
function anyOf(...names: Source[]) {
  return names.reduce((bits, name) => bits | (1 << sources.indexOf(name)), 0)
}
const content = anyOf("Scale", "Viewport", "Background", "ForcedPresent", "Layout", "SyncRoot",
  "ContentAnchors", "ContentPlacements", "ContentSelection", "ContentPaint", "ContentPresentation", "ContentRetained")
const overlay = anyOf("Scale", "OverlayViewport", "ForcedPresent", "OverlayAnchors", "OverlayPlacements",
  "OverlaySync", "OverlaySelection", "OverlayPaint", "OverlayPresentation", "OverlaySurface", "OverlayRetained")
const viewport = anyOf("Viewport")
const geometry = anyOf("Layout", "SyncRoot", "ContentAnchors", "OverlayAnchors", "ContentPlacements",
  "OverlayPlacements", "OverlaySync", "OverlayViewport", "ContentSelection", "OverlaySelection")
const full = anyOf("Scale", "ForcedPresent", "Background", "ContentSelection")

function agrees(inputs: number, work: FrameWork, active: boolean) {
  const targets = requiredSurfaces(work, active)
  return Boolean(targets & Surface.Content) === Boolean(inputs & content) &&
    Boolean(targets & Surface.Overlay) === Boolean(inputs & (active ? overlay | viewport : overlay)) &&
    needsGeometry(work) === Boolean(inputs & geometry) && needsFullDamage(work) === Boolean(inputs & full) &&
    requiredSurfaces(targets, !active) === targets && !needsGeometry(targets) && !needsFullDamage(targets)
}

test("every source subset publishes exactly the required consumers and a stable retry", () => {
  expect(sources.length).toBe(21)
  const reachable = new Set<FrameWork>()
  function visit(index: number, inputs: number, work: FrameWork) {
    if (index < sources.length) {
      visit(index + 1, inputs, work)
      visit(index + 1, inputs | (1 << index), joinWork(work, producers[sources[index]]))
      return
    }
    const shared = requiredSurfaces(work, "shared")
    if (shared !== (inputs ? Surface.Content : FrameWork.None) || requiredSurfaces(shared, "shared") !== shared ||
        !agrees(inputs, work, false) || !agrees(inputs, work, true)) {
      throw new Error("Incorrect publication for " + sources.filter((_, i) => inputs & (1 << i)).join(", "))
    }
    reachable.add(work)
  }
  visit(0, 0, FrameWork.None)
  verifySemilattice("FrameWork", [...reachable], joinWork, Object.is, FrameWork.None)
})
