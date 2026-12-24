import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import {
  FineTree, createLayout, type HostNode, type ParagraphSpecProps, type SharedSceneBackend, type TextLayoutEngine,
} from "@sunglint/ui/host"
import { append } from "../../ui/src/runtime/fine-slots"
import { createHost, setHostProp } from "../../ui/src/runtime/host-props"
import { f32Ceil, resolveNodeFitProof, runSharedBackendLayout } from "../../ui/src/runtime/shared-layout-sync"
import { headlessText } from "../../testing/src/text"
import { createPureWebText } from "../../web/src/text/web-text-engine"
import type { CanvasMeasureContext } from "../../web/src/text/metrics"
import { WasmSceneCore } from "../../web/src/scene-wasm"
import { loadWindowAddon, nativePlatform } from "../src/gpu/addon"
import { NativeSceneCore } from "../src/platform/scene-core"
import { createNativeText } from "../src/text/text"

const wasmBytes = readFileSync(resolve(import.meta.dir, "../../ui/wasm/sunglint-scene-core.wasm"))
const nativeAddon = loadWindowAddon(nativePlatform()!)

interface HostHarness {
  readonly name: string
  readonly create: () => Promise<{
    readonly text: TextLayoutEngine
    readonly backend: SharedSceneBackend
    readonly dispose: () => void
  }>
}

const HOSTS: readonly HostHarness[] = [
  {
    name: "Native (sunglint-text-core + NativeSceneCore)",
    async create() {
      let nextTex = 1
      const stubPresenter = {
        maxTextureDimension2D: 4096,
        atlas: undefined,
        uploadTexture: () => nextTex++,
        releaseTexture: () => {},
      }
      const { text, lineTextures } = createNativeText(nativeAddon, stubPresenter)
      const backend = new NativeSceneCore()
      return {
        text,
        backend,
        dispose() {
          text.clearCache()
          lineTextures.dispose?.()
          backend.dispose()
        },
      }
    },
  },
  {
    name: "Web (Pure JS two-tier text + WasmSceneCore)",
    async create() {
      const backend = await WasmSceneCore.instantiate(wasmBytes)
      const font = "13px sans-serif"
      const context: CanvasMeasureContext = {
        font,
        direction: "ltr",
        textAlign: "left",
        textBaseline: "alphabetic",
        measureText(s) {
          const width = s.replace(/[\u00ad\r\n\f\u200e\u200f\u2066-\u2069]/g, "").length * 8
          return {
            width,
            actualBoundingBoxLeft: 0,
            actualBoundingBoxRight: width,
            actualBoundingBoxAscent: 10,
            actualBoundingBoxDescent: 3,
            fontBoundingBoxAscent: 10,
            fontBoundingBoxDescent: 3,
          }
        },
      }
      const text = createPureWebText(() => context)
      return {
        text,
        backend,
        dispose() {
          text.dispose()
          backend.dispose()
        },
      }
    },
  },
  {
    name: "Test (headlessText + WasmSceneCore)",
    async create() {
      const backend = await WasmSceneCore.instantiate(wasmBytes)
      return {
        text: headlessText,
        backend,
        dispose() {
          backend.dispose()
        },
      }
    },
  },
]

const FONT = "13px system-ui, sans-serif"

for (const host of HOSTS) {
  test(`[${host.name}] T9 cross-host differential: fitWidth soundness across Text & Paragraph edge cases`, async () => {
    const env = await host.create()
    try {
      const { text } = env

      // 1. Plain <Text> cases
      const textCases: readonly { readonly text: string; readonly maxLines?: number }[] = [
        { text: "" },
        { text: "Hello world" },
        { text: "One\nTwo" },
        { text: "Alpha\r\nBeta\fGamma" },
        { text: "A very long sentence that definitely wraps when constrained narrowly", maxLines: 1 },
        { text: "Short label", maxLines: 2 },
      ]

      for (const tc of textCases) {
        const props = { text: tc.text, font: FONT, lineHeight: 20, maxLines: tc.maxLines }
        const coldIdeal = text.prepareText(undefined, props, 1).idealWidth
        const probeWidths = [0, 20, Math.max(1, coldIdeal - 10), coldIdeal, coldIdeal + 120]
        for (const w of probeWidths) {
          const cache = text.prepareText(undefined, props, 1)
          cache.wrap(w, 20, tc.maxLines)
          const fitW = cache.fitWidth
          if (fitW !== undefined) {
            expect(Number.isFinite(fitW)).toBe(true)
            expect(fitW).toBeGreaterThanOrEqual(0)
            const minF32 = f32Ceil(fitW)
            for (const w2 of [minF32, minF32 + 1, minF32 + 240]) {
              const oracle = text.prepareText(undefined, props, 1)
              oracle.wrap(w2, 20, tc.maxLines)
              expect(oracle.wrapped?.height).toBe(cache.wrapped?.height)
              expect(oracle.wrapped?.lines.length).toBe(cache.wrapped?.lines.length)
            }
          }
        }
      }

      // 2. Rich <Paragraph> cases (empty, single-line, multi-run, pre-wrap hard breaks, maxLines, ellipsis, soft hyphen)
      const paraCases: readonly ParagraphSpecProps[] = [
        { runs: [{ text: "" }], font: FONT, lineHeight: 20 },
        { runs: [{ text: "Hello world" }], font: FONT, lineHeight: 20 },
        { runs: [{ text: "Bold " }, { text: "and regular", font: "600 13px system-ui, sans-serif" }], font: FONT, lineHeight: 20 },
        { runs: [{ text: "Line one\nLine two" }], font: FONT, lineHeight: 20, whiteSpace: "pre-wrap" },
        { runs: [{ text: "Line one\nLine two" }], font: FONT, lineHeight: 20, whiteSpace: "pre-wrap", maxLines: 1, overflow: "clip" },
        { runs: [{ text: "Hello world again" }], font: FONT, lineHeight: 20, maxLines: 1, overflow: "ellipsis" },
        { runs: [{ text: "Hello world" }], font: FONT, lineHeight: 20, maxLines: 0 },
        { runs: [{ text: "hy\u00ADphen" }], font: FONT, lineHeight: 20 },
      ]

      for (const pc of paraCases) {
        const probeWidths = [0, 30, 80, 260, 600]
        for (const w of probeWidths) {
          const cache = text.prepareParagraph(undefined, pc, 1)
          cache.wrap(w, pc)
          const fitW = cache.fitWidth
          if (fitW !== undefined) {
            expect(Number.isFinite(fitW)).toBe(true)
            expect(fitW).toBeGreaterThanOrEqual(0)
            const minF32 = f32Ceil(fitW)
            for (const w2 of [minF32, minF32 + 1, minF32 + 300]) {
              const oracle = text.prepareParagraph(undefined, pc, 1)
              oracle.wrap(w2, pc)
              expect(oracle.wrapped?.height).toBe(cache.wrapped?.height)
              expect(oracle.wrapped?.lines.length).toBe(cache.wrapped?.lines.length)
            }
          }
        }
        // Ellipsis truncation at narrow width MUST NOT certify fitWidth
        if (pc.overflow === "ellipsis" && pc.maxLines === 1) {
          const narrow = text.prepareParagraph(undefined, pc, 1)
          narrow.wrap(40, pc)
          expect(narrow.fitWidth).toBeUndefined()
        }
      }
    } finally {
      env.dispose()
    }
  })

  test(`[${host.name}] T9 cross-host differential: end-to-end 1-pass fit_height, measureInsetLeft, align dirtyPaint, & 0-walk isolation`, async () => {
    const env = await host.create()
    const treeShared = new FineTree()
    const treeJs = new FineTree()
    treeShared.attachSharedBackend(env.backend)

    try {
      const build = () => {
        const root = createHost("col", { padding: 10, gap: 8, align: "stretch" })
        const unrelated = createHost("col", { width: 120, gap: 4 })
        for (let i = 0; i < 4; i++) append(unrelated, createHost("rect", { width: 40, height: 10 }))
        const para = createHost("paragraph", {
          runs: [{ text: "Short title" }],
          font: FONT,
          lineHeight: 20,
          align: "right",
          measureInsetLeft: () => 24,
        })
        append(root, unrelated, para)
        return { root, unrelated, para }
      }

      let s!: ReturnType<typeof build>
      let j!: ReturnType<typeof build>
      treeShared.mount(() => (s = build()).root)
      treeJs.mount(() => (j = build()).root)

      const tick = (vw: number) => {
        treeShared.dirtyPaint.clear()
        const jsForShared = createLayout(1, treeShared.dirtyPaint, env.text, treeShared.layoutValues, treeShared.layoutCache)
        const res = runSharedBackendLayout(
          treeShared.root, vw, 400, env.backend, treeShared.dirtyPaint, treeShared.sharedCutover!,
          env.text, 1, jsForShared,
        )
        const jsPass = createLayout(1, treeJs.dirtyPaint, env.text, treeJs.layoutValues, treeJs.layoutCache)
        jsPass.measureRoot(treeJs.root, vw)
        jsPass.placeRoot(treeJs.root, 400)
        expect(Math.abs(s.para.bounds.width - j.para.bounds.width)).toBeLessThanOrEqual(1e-2)
        expect(Math.abs(s.para.bounds.height - j.para.bounds.height)).toBeLessThanOrEqual(1e-2)
        expect(s.para.paragraphInset?.left).toBe(j.para.paragraphInset?.left)
        return { res, jsTextLayouts: jsForShared.textLayouts, paintDirty: treeShared.dirtyPaint.has(s.para) }
      }

      // Cold wide frame -> Pass 2 measures & certifies [fitMinW, fitH] with inset P = 24
      const f0 = tick(420)
      expect(f0.res.passes).toBe(2)
      const [fitMinW, fitH] = resolveNodeFitProof(s.para)
      expect(Number.isFinite(fitMinW)).toBe(true)
      expect(fitMinW).toBeGreaterThanOrEqual(25) // >= P + 1
      expect(fitH).toBeGreaterThanOrEqual(20)

      // Warm wide resize -> 1 pass, 0 JS wraps, AND marks dirtyPaint for align="right"!
      const f1 = tick(520)
      expect(f1.res.passes).toBe(1)
      expect(f1.jsTextLayouts).toBe(0)
      expect(f1.paintDirty).toBe(true)

      // Unrelated subtree mutation -> 0 hint walks, 1 pass, 0 wraps!
      setHostProp(s.unrelated, "width", 180, treeShared)
      setHostProp(j.unrelated, "width", 180, treeJs)
      const fUnrelated = tick(520)
      expect(fUnrelated.res.hintWalkNodes).toBe(0)
      expect(fUnrelated.res.passes).toBe(1)
      expect(fUnrelated.jsTextLayouts).toBe(0)

      // Strictly below fitMinW (including inside old 1e-4 hole!) -> MUST remeasure (2 passes)!
      // inner width = vw - 20 -> pick vw = fitMinW + 20 - 5e-5 (safe f32 strictly below fitMinW)
      const belowVw = fitMinW + 20 - 0.001
      const fBelow = tick(belowVw)
      expect(fBelow.res.passes).toBe(2)

      // Narrow into clamped-inset region (inner = 15 < P + 1 = 25) -> inset clamps to 14 & disarms fit proof
      const fClamped = tick(35)
      expect(fClamped.res.passes).toBe(2)
      expect(s.para.paragraphInset?.left).toBe(14)
      expect(Number.isNaN(resolveNodeFitProof(s.para)[0])).toBe(true)

      // Widen back to 420 -> restores inset = 24 & re-arms proof, then 480 hits 1 pass again!
      const fRestore = tick(420)
      expect(fRestore.res.passes).toBe(2)
      expect(s.para.paragraphInset?.left).toBe(24)
      expect(Number.isFinite(resolveNodeFitProof(s.para)[0])).toBe(true)

      const fWideAgain = tick(480)
      expect(fWideAgain.res.passes).toBe(1)
      expect(fWideAgain.jsTextLayouts).toBe(0)
    } finally {
      treeShared.dispose()
      treeJs.dispose()
      expect(env.backend.nodeCount).toBe(0)
      env.dispose()
    }
  })
}
