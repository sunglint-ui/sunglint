/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import {
  Col, Rect, ScrollView, Text,
  createGeometry, createOverlayAnchor, createScrollController,
  type Child, type ViewGeometry,
} from "@sunglint/ui"
import { FineTree, createScene, type FrameStats, type RenderFrame, type ScenePresenter } from "@sunglint/ui/host"
import { mountScene as mountHeadless, type MountOptions } from "./harness"

const mountScene = (factory: () => Child, options: MountOptions = {}) =>
  mountHeadless(factory, { viewport: { width: 320, height: 200, scale: 1 }, ...options })


describe("Scroll Polish: Sticky Headers & Overscroll Rubber-Banding", () => {
  test("sticky='top' headers pin at viewport top, push out when the next header arrives, and receive hits above scrolled rows with zero layout passes", () => {
    const hits: string[] = []
    const headerA = createOverlayAnchor()
    const headerB = createOverlayAnchor()
    const row1 = createOverlayAnchor()
    let geoA!: () => ViewGeometry | undefined
    let geoB!: () => ViewGeometry | undefined
    let geoRow1!: () => ViewGeometry | undefined

    const host = mountScene(() => {
      geoA = createGeometry(headerA)
      geoB = createGeometry(headerB)
      geoRow1 = createGeometry(row1)
      return (
        <ScrollView width={300} height={200}>
          <Rect
            anchorRef={headerA}
            sticky="top"
            width={300}
            height={30}
            onClick={() => hits.push("header-A")}
          />
          <Rect anchorRef={row1} width={300} height={60} onClick={() => hits.push("row-1")} />
          <Rect width={300} height={60} onClick={() => hits.push("row-2")} />
          <Rect
            anchorRef={headerB}
            sticky="top"
            width={300}
            height={30}
            onClick={() => hits.push("header-B")}
          />
          <Rect width={300} height={220} />
        </ScrollView>
      )
    })

    try {
      host.tick(0)
      expect(geoA()?.frame.y).toBeCloseTo(0, 1)
      expect(geoRow1()?.frame.y).toBeCloseTo(30, 1)
      expect(geoB()?.frame.y).toBeCloseTo(150, 1)

      // Scroll down 60px: Header A pins at y=0, Row 1 scrolls to y=-30, Header B moves to y=90.
      host.input.scroll({ x: 100, y: 100 }, 60)
      const s1 = host.tick(16)
      expect(s1?.layoutPasses).toBe(0)
      expect(geoA()?.frame.y).toBeCloseTo(0, 1)
      expect(geoRow1()?.frame.y).toBeCloseTo(-30, 1)
      expect(geoB()?.frame.y).toBeCloseTo(90, 1)

      // Clicking inside the pinned header area hits Header A (paints above scrolled Row 1/Row 2).
      host.input.click({ x: 100, y: 15 })
      expect(hits).toEqual(["header-A"])

      // Scroll down another 75px (total 135px): Header B is at y=15, pushing Header A up to y=-15.
      host.input.scroll({ x: 100, y: 100 }, 75)
      const s2 = host.tick(16)
      expect(s2?.layoutPasses).toBe(0)
      expect(geoA()?.frame.y).toBeCloseTo(-15, 1)
      expect(geoB()?.frame.y).toBeCloseTo(15, 1)

      // Scroll down another 45px (total 180px): Header B is now pinned at y=0, Header A scrolled off (-60).
      host.input.scroll({ x: 100, y: 100 }, 45)
      host.tick(16)
      expect(geoA()?.frame.y).toBeCloseTo(-60, 1)
      expect(geoB()?.frame.y).toBeCloseTo(0, 1)
      host.input.click({ x: 100, y: 15 })
      expect(hits).toEqual(["header-A", "header-B"])
    } finally {
      host.dispose()
    }
  })

  test("sticky='top' with stickyOffset inside a section container and sticky='bottom' clamp to section edges", () => {
    const secHeader = createOverlayAnchor()
    const footer = createOverlayAnchor()
    let geoHeader!: () => ViewGeometry | undefined
    let geoFooter!: () => ViewGeometry | undefined

    const host = mountScene(() => {
      geoHeader = createGeometry(secHeader)
      geoFooter = createGeometry(footer)
      return (
        <ScrollView width={300} height={200}>
          <Col width={300}>
            <Rect anchorRef={secHeader} sticky="top" stickyOffset={10} width={300} height={30} />
            <Rect width={300} height={170} />
          </Col>
          <Rect width={300} height={150} />
          <Rect anchorRef={footer} sticky="bottom" width={300} height={30} />
        </ScrollView>
      )
    })

    try {
      host.tick(0)
      // stickyOffset={10} pins at y=10 even at scrollY=0 (matching CSS `position: sticky; top: 10px`).
      expect(geoHeader()?.frame.y).toBeCloseTo(10, 1)
      // At scrollY=0, footer natural top is 350, viewport bottom - 30 = 170 -> pinned at y=170!
      expect(geoFooter()?.frame.y).toBeCloseTo(170, 1)

      // Scroll 50px: section header pins at stickyOffset = 10; footer stays pinned at y = 170.
      host.input.scroll({ x: 100, y: 100 }, 50)
      host.tick(16)
      expect(geoHeader()?.frame.y).toBeCloseTo(10, 1)
      expect(geoFooter()?.frame.y).toBeCloseTo(170, 1)

      // Scroll to bottom (180px max, total content = 380): section (0..200) pushes header to 170 - 180 = -10; footer rests at natural y = 350 - 180 = 170.
      host.input.scroll({ x: 100, y: 100 }, 130)
      host.tick(16)
      expect(geoHeader()?.frame.y).toBeCloseTo(-10, 1)
      expect(geoFooter()?.frame.y).toBeCloseTo(170, 1)
    } finally {
      host.dispose()
    }
  })

  test("bounces={true} applies rubber-band overscroll past top and bottom bounds and springs back on release", () => {
    const firstItem = createOverlayAnchor()
    const reported: number[] = []
    let geoFirst!: () => ViewGeometry | undefined

    const host = mountScene(() => {
      geoFirst = createGeometry(firstItem)
      return (
        <ScrollView width={300} height={200} bounces onScroll={y => reported.push(y)}>
          <Rect anchorRef={firstItem} width={300} height={40} />
          <Rect width={300} height={360} />
        </ScrollView>
      )
    })

    try {
      host.tick(0)
      expect(geoFirst()?.frame.y).toBeCloseTo(0, 1)

      // Pull past the top edge (negative deltaY pulls content downward).
      host.input.scroll({ x: 100, y: 100 }, -100, undefined, { precise: true, phase: "began" })
      host.input.scroll({ x: 100, y: 100 }, -100, undefined, { precise: true, phase: "changed" })
      const pullStats = host.tick(16)
      expect(pullStats?.layoutPasses).toBe(0)
      const pulledY = geoFirst()!.frame.y
      // Rubber-banded: strictly positive (> 0) and sub-linear (< 200).
      expect(pulledY).toBeGreaterThan(20)
      expect(pulledY).toBeLessThan(120)

      // Reverse slightly while overscrolled: unwinds smoothly.
      host.input.scroll({ x: 100, y: 100 }, 80, undefined, { precise: true, phase: "changed" })
      host.tick(16)
      const unwoundY = geoFirst()!.frame.y
      expect(unwoundY).toBeGreaterThan(0)
      expect(unwoundY).toBeLessThan(pulledY)

      // Release fingers: spring-back animates back to 0 with zero layout passes.
      host.input.scroll({ x: 100, y: 100 }, 0, undefined, { precise: true, phase: "ended" })
      host.tick(16) // latches spring start
      const midStats = host.tick(100)
      expect(midStats?.layoutPasses).toBe(0)
      const midY = geoFirst()!.frame.y
      expect(midY).toBeGreaterThan(0)
      expect(midY).toBeLessThan(unwoundY)

      // Settle spring to 0.
      for (let i = 0; i < 60 && host.hasPendingFrame; i++) host.tick(16)
      expect(geoFirst()?.frame.y).toBeCloseTo(0, 1)
      expect(host.hasPendingFrame).toBe(false)

      // Scroll to bottom (max = 200) and overscroll past bottom edge.
      host.input.scroll({ x: 100, y: 100 }, 200, undefined, { precise: true, phase: "began" })
      host.tick(16)
      expect(geoFirst()?.frame.y).toBeCloseTo(-200, 1)
      host.input.scroll({ x: 100, y: 100 }, 150, undefined, { precise: true, phase: "changed" })
      host.tick(16)
      const bottomPullY = geoFirst()!.frame.y
      expect(bottomPullY).toBeLessThan(-220)
      expect(bottomPullY).toBeGreaterThan(-320)

      host.input.scroll({ x: 100, y: 100 }, 0, undefined, { precise: true, phase: "ended" })
      for (let i = 0; i < 60 && host.hasPendingFrame; i++) host.tick(16)
      expect(geoFirst()?.frame.y).toBeCloseTo(-200, 1)
      expect(host.hasPendingFrame).toBe(false)
    } finally {
      host.dispose()
    }
  })

  test("bounces={false} clamps hard and reduced motion snaps overscroll back immediately on release", () => {
    const firstClamped = createOverlayAnchor()
    let geoClamped!: () => ViewGeometry | undefined

    const clampedHost = mountScene(() => {
      geoClamped = createGeometry(firstClamped)
      return (
        <ScrollView width={300} height={200}>
          <Rect anchorRef={firstClamped} width={300} height={40} />
          <Rect width={300} height={360} />
        </ScrollView>
      )
    })
    try {
      clampedHost.tick(0)
      clampedHost.input.scroll({ x: 100, y: 100 }, -100, undefined, { precise: true, phase: "began" })
      clampedHost.tick(16)
      expect(geoClamped()?.frame.y).toBeCloseTo(0, 1)
    } finally {
      clampedHost.dispose()
    }

    const firstReduced = createOverlayAnchor()
    let geoReduced!: () => ViewGeometry | undefined
    const reducedHost = mountScene(() => {
      geoReduced = createGeometry(firstReduced)
      return (
        <ScrollView width={300} height={200} bounces>
          <Rect anchorRef={firstReduced} width={300} height={40} />
          <Rect width={300} height={360} />
        </ScrollView>
      )
    }, { reduceMotion: true })
    try {
      reducedHost.tick(0)
      reducedHost.input.scroll({ x: 100, y: 100 }, -100, undefined, { precise: true, phase: "began" })
      reducedHost.tick(16)
      expect(geoReduced()!.frame.y).toBeGreaterThan(10)
      reducedHost.input.scroll({ x: 100, y: 100 }, 0, undefined, { precise: true, phase: "ended" })
      reducedHost.tick(16)
      expect(geoReduced()?.frame.y).toBeCloseTo(0, 1)
      expect(reducedHost.hasPendingFrame).toBe(false)
    } finally {
      reducedHost.dispose()
    }
  })

  test("phaseless Web wheel overscroll rebounds back to 0 even when reactive metrics trigger a layout pass mid-overscroll, and scrollToStart clears overscroll", async () => {
    const controller = createScrollController()
    const firstItem = createOverlayAnchor()
    let geoFirst!: () => ViewGeometry | undefined

    const host = mountScene(() => {
      geoFirst = createGeometry(firstItem)
      const offset = () => Math.round(controller.metrics.get().offset)
      return (
        <Col width={300}>
          {/* Reactive Text width change triggers a layout pass during scroll */}
          <Text text={`offset ${offset()} px`} />
          <ScrollView controller={controller} width={300} height={200} bounces>
            <Rect anchorRef={firstItem} width={300} height={40} />
            <Rect id="bottom-sec" width={300} height={360} />
          </ScrollView>
        </Col>
      )
    }, { viewport: { width: 320, height: 260, scale: 1 } })

    try {
      host.tick(0)
      const restY = geoFirst()!.frame.y

      // Jump to bottom section, then scroll past top with phaseless Web wheel events.
      controller.scrollTo("bottom-sec", { align: "start" })
      host.tick(16)
      host.tick(16)

      host.input.scroll({ x: 100, y: 120 }, -500, undefined, { precise: true })
      host.tick(16) // publishing metrics relays out the scroll view while its timer is armed
      host.tick(16)
      expect(geoFirst()!.frame.y).toBeGreaterThan(restY + 10)
      expect(controller.metrics.get().offset).toBeLessThan(0)

      // Wait past synthetic rebound timer (110ms): timer must target the live ScrollOffset and spring back to 0!
      await new Promise(resolve => setTimeout(resolve, 140))
      for (let i = 0; i < 60 && host.hasPendingFrame; i++) host.tick(16)
      expect(geoFirst()?.frame.y).toBeCloseTo(restY, 1)
      expect(Math.round(controller.metrics.get().offset)).toBe(0)

      // Programmatic scrollToStart() while overscrolled immediately clears overscroll.
      host.input.scroll({ x: 100, y: 120 }, -200, undefined, { precise: true })
      host.tick(16)
      expect(geoFirst()!.frame.y).toBeGreaterThan(restY + 10)
      controller.scrollToStart()
      host.tick(16)
      host.tick(16)
      expect(geoFirst()?.frame.y).toBeCloseTo(restY, 1)
      expect(Math.round(controller.metrics.get().offset)).toBe(0)
    } finally {
      host.dispose()
    }
  })
})
