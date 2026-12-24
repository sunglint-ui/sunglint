/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Layers, Rect, Text, createSignal } from "../src"
import { Composition, Compositor, isComposite } from "../src/render/compositor"
import { render } from "../../testing/src"

describe("3D Perspective Composition & Backface Culling", () => {
  test("Compositor skips capture at 0 deg, reuses cached texture across 3D angles, and culls hidden backfaces", () => {
    const compositor = new Compositor()
    const viewport = { width: 400, height: 300, pixelWidth: 800, pixelHeight: 600 }
    const scope = new Composition(() => ({ x: 40, y: 30, width: 200, height: 120 }))
    const batch = { start: 0, count: 1, composition: scope }

    // 1. Flat 2D (0 deg, opacity 1): zero offscreen composition capture
    scope.configure(undefined, 1, { rotateX: 0, rotateY: 0, perspective: 900, backfaceHidden: true, pivotX: 0.5, pivotY: 0.5 })
    const flatFrame = compositor.plan([batch], viewport)
    expect(flatFrame.commands.some(isComposite)).toBe(false)
    expect(flatFrame.commands.length).toBe(1)
    flatFrame.commit()

    // 2. Tilted 45 deg: captures offscreen texture once
    scope.configure(undefined, 1, { rotateX: 0, rotateY: Math.PI / 4, perspective: 900, backfaceHidden: true, pivotX: 0.5, pivotY: 0.5 })
    const tiltedFrame1 = compositor.plan([batch], viewport)
    expect(tiltedFrame1.commands.length).toBe(1)
    expect(isComposite(tiltedFrame1.commands[0])).toBe(true)
    if (isComposite(tiltedFrame1.commands[0])) {
      expect(tiltedFrame1.commands[0].capture).toBe(true)
      expect(tiltedFrame1.commands[0].scope.rotateY).toBeCloseTo(Math.PI / 4, 5)
      expect(tiltedFrame1.commands[0].scope.perspective).toBe(900)
    }
    tiltedFrame1.commit()

    // 3. Next animation frame (60 deg): reuses cached texture (capture === false)
    scope.configure(undefined, 1, { rotateX: 0, rotateY: Math.PI / 3, perspective: 900, backfaceHidden: true, pivotX: 0.5, pivotY: 0.5 })
    const tiltedFrame2 = compositor.plan([batch], viewport)
    expect(tiltedFrame2.commands.length).toBe(1)
    if (isComposite(tiltedFrame2.commands[0])) {
      expect(tiltedFrame2.commands[0].capture).toBe(false)
      expect(tiltedFrame2.commands[0].scope.rotateY).toBeCloseTo(Math.PI / 3, 5)
    }
    tiltedFrame2.commit()

    // 4. Past 90 deg (135 deg) with backfaceHidden: culled completely (zero draw calls)
    scope.configure(undefined, 1, { rotateX: 0, rotateY: (3 * Math.PI) / 4, perspective: 900, backfaceHidden: true, pivotX: 0.5, pivotY: 0.5 })
    const culledFrame = compositor.plan([batch], viewport)
    expect(culledFrame.commands.length).toBe(0)
    culledFrame.commit()

    // 5. Past 90 deg with backfaceVisibility="visible": still rendered
    scope.configure(undefined, 1, { rotateX: 0, rotateY: Math.PI, perspective: 900, backfaceHidden: false, pivotX: 0.5, pivotY: 0.5 })
    const visibleBackFrame = compositor.plan([batch], viewport)
    expect(visibleBackFrame.commands.length).toBe(1)
    expect(isComposite(visibleBackFrame.commands[0])).toBe(true)
    visibleBackFrame.commit()
  })

  test("double-sided 3D flip card routes pointer clicks to the front-facing side only", () => {
    const [flipped, setFlipped] = createSignal(false)
    let frontClicks = 0
    let backClicks = 0

    const view = render(() => (
      <Layers width={240} height={140}>
        <Rect
          sizing="matchParent"
          style={{ fill: "surface", radius: 16 }}
          transform={{
            rotateY: flipped() ? Math.PI : 0,
            perspective: 900,
            backfaceVisibility: "hidden",
          }}
          transition={{ transform: { durationMs: 200, easing: "ease-out" } }}
          accessibility={{ role: "button", label: "Front Face", onPress: () => { frontClicks++; setFlipped(true) } }}
          onClick={() => { frontClicks++; setFlipped(true) }}
        >
          <Text text="Front" />
        </Rect>
        <Rect
          sizing="matchParent"
          style={{ fill: "panel", radius: 16 }}
          transform={{
            rotateY: flipped() ? 0 : -Math.PI,
            perspective: 900,
            backfaceVisibility: "hidden",
          }}
          transition={{ transform: { durationMs: 200, easing: "ease-out" } }}
          accessibility={{ role: "button", label: "Back Face", onPress: () => { backClicks++; setFlipped(false) } }}
          onClick={() => { backClicks++; setFlipped(false) }}
        >
          <Text text="Back" />
        </Rect>
      </Layers>
    ), { size: { width: 320, height: 200 } })

    try {
      // Initially showing Front: clicking center hits Front only (Back is backface-culled & pointer-blocked)
      view.click({ x: 120, y: 70 })
      expect(frontClicks).toBe(1)
      expect(backClicks).toBe(0)

      // Advance past 200ms flip duration so Back faces forward and Front is culled
      view.advanceTime(100)
      view.advanceTime(150)

      // Clicking center now hits Back only (Front is backface-culled & pointer-blocked)
      view.click({ x: 120, y: 70 })
      expect(frontClicks).toBe(1)
      expect(backClicks).toBe(1)
    } finally {
      view.unmount()
    }
  })
})
