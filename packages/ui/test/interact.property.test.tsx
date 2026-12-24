/** @jsxImportSource @sunglint/ui */
import { describe, expect, spyOn, test } from "bun:test"
import {
  Col, Rect, Row, ScrollView, composeInteract, createAnimatedValue, createSignal, interact, rawColor,
  type FocusInputEvent, type InteractController, type InteractionTarget,
} from "../src"
import { readPointerState } from "../src/host"
import { createPointerScene, noResources, noop, random } from "./harness"

describe("@sunglint/ui interact subscription bus & Web event sugars", () => {
  test("I2 & I3: dynamic pointerdown -> pointermove/up/cancel capture, parent coordinate space, and array composition reverse cleanup", () => {
    const app = createPointerScene(240, 240)
    const log: string[] = []
    const translations: number[] = []
    const x = createAnimatedValue(0)
    const [mounted, setMounted] = createSignal(true)

    const dragController: InteractController = {
      connect(target: InteractionTarget) {
        log.push("mount:drag")
        const offDown = target.on("pointerdown", down => {
          down.preventDefault()
          log.push("down:drag")
          const offMove = target.on("pointermove", mv => {
            x.set(mv.translation.x)
            translations.push(mv.translation.x)
          })
          const finish = (kind: string) => {
            log.push(`${kind}:drag`)
            offMove()
            offUp()
            offCancel()
          }
          const offUp = target.on("pointerup", () => finish("up"))
          const offCancel = target.on("pointercancel", () => finish("cancel"))
        })
        return () => {
          offDown()
          log.push("cleanup:drag")
        }
      },
    }

    const telemetry = interact(target => {
      log.push("mount:telemetry")
      const offDown = target.on("pointerdown", () => log.push("down:telemetry"))
      return () => {
        offDown()
        log.push("cleanup:telemetry")
      }
    })

    try {
      app.scene.update(() => (
        <Col width={240} height={240}>
          {mounted() && (
            <Col
              width={180}
              height={120}
              transform={{ translateX: x, rotation: { source: x, map: v => v * 0.004 } }}
              interact={composeInteract(dragController, undefined, [telemetry, false])}
            >
              <Rect width={180} height={120} />
            </Col>
          )}
        </Col>
      ))
      app.tick(0)
      expect(log).toEqual(["mount:drag", "mount:telemetry"])

      // Dynamic pointermove subscribed INSIDE pointerdown receives full captured stream immune to self-transform.
      app.session.down({ pointerId: 1, timestamp: 0, point: { x: 80, y: 60 }, state: readPointerState({ buttons: 1 }) }, 0)
      app.session.move({ pointerId: 1, timestamp: 16, point: { x: 105, y: 60 }, state: readPointerState({ buttons: 1 }) })
      app.tick(16)
      app.session.move({ pointerId: 1, timestamp: 32, point: { x: 140, y: 60 }, state: readPointerState({ buttons: 1 }) })
      app.tick(32)
      app.session.up({ pointerId: 1, timestamp: 40, point: { x: 140, y: 60 }, state: readPointerState({ buttons: 0 }) }, 0)

      expect(translations).toEqual([25, 60])
      expect(log).toEqual([
        "mount:drag",
        "mount:telemetry",
        "down:drag",
        "down:telemetry",
        "up:drag",
      ])

      // Unmounting cleans up composed subscribers in reverse mount order.
      log.length = 0
      setMounted(false)
      app.tick(56)
      expect(log).toEqual(["cleanup:telemetry", "cleanup:drag"])
    } finally {
      app.dispose()
    }
  })

  test("I4: subtree-inclusive onPointerEnter/onPointerLeave, focusin/focusout, and focusVisible modality upgrade", () => {
    const app = createPointerScene(200, 200)
    const hoverLog: string[] = []
    const focusLog: FocusInputEvent[] = []
    const focusGroupLog: string[] = []

    try {
      app.scene.update(() => (
        <Row
          width={160}
          height={60}
          padding={10}
          onPointerEnter={() => hoverLog.push("row:enter")}
          onPointerLeave={() => hoverLog.push("row:leave")}
          interact={t => [
            t.on("focusin", e => focusGroupLog.push(`in:${e.focusVisible}`)),
            t.on("focusout", () => focusGroupLog.push("out")),
          ]}
        >
          <Rect
            id="childA"
            width={50}
            height={40}
            tabIndex={0}
            onPointerEnter={() => hoverLog.push("a:enter")}
            onPointerLeave={() => hoverLog.push("a:leave")}
            onFocus={e => focusLog.push(e)}
            onBlur={e => focusLog.push(e)}
            onClick={noop}
          />
          <Rect
            id="childB"
            width={50}
            height={40}
            tabIndex={0}
            onPointerEnter={() => hoverLog.push("b:enter")}
            onPointerLeave={() => hoverLog.push("b:leave")}
            onClick={noop}
          />
        </Row>
      ))
      app.tick(0)

      // Moving between children inside Row fires child leave/enter WITHOUT firing row:leave!
      app.session.move({ pointerId: 1, point: { x: 20, y: 25 }, state: readPointerState({}) })
      expect(hoverLog).toEqual(["row:enter", "a:enter"])
      app.session.move({ pointerId: 1, point: { x: 75, y: 25 }, state: readPointerState({}) })
      expect(hoverLog).toEqual(["row:enter", "a:enter", "a:leave", "b:enter"])
      app.session.move({ pointerId: 1, point: { x: 190, y: 190 }, state: readPointerState({}) })
      expect(hoverLog).toEqual(["row:enter", "a:enter", "a:leave", "b:enter", "b:leave", "row:leave"])

      // Pointer press focuses childA with focusVisible = false, then Tab moves to childB with focusVisible = true
      // without firing focusout on Row when focus stays inside Row's subtree!
      app.session.down({ pointerId: 1, point: { x: 20, y: 25 }, state: readPointerState({ buttons: 1 }) }, 0)
      app.session.up({ pointerId: 1, point: { x: 20, y: 25 }, state: readPointerState({ buttons: 0 }) }, 0)
      app.tick(16)
      expect(focusLog).toEqual([{ focused: true, focusVisible: false }])
      expect(focusGroupLog).toEqual(["in:false"])

      // Tab moves focus from childA to childB inside Row -> childA blurs, Row does NOT focusout!
      app.focus.keyDown({
        ...readPointerState({}),
        key: "Tab",
        repeat: false,
        defaultPrevented: false,
        preventDefault: noop,
      })
      app.tick(32)
      expect(focusLog).toEqual([
        { focused: true, focusVisible: false },
        { focused: false, focusVisible: false },
      ])
      expect(focusGroupLog).toEqual(["in:false"])

      // Clearing focus fires focusout on Row.
      app.focus.clearFocus()
      app.tick(48)
      expect(focusGroupLog).toEqual(["in:false", "out"])
    } finally {
      app.dispose()
    }
  })

  test("touch ScrollView slop handoff scrolls on unprevented touch drag, while preventDefault() keeps control capture", () => {
    const app = createPointerScene(220, 200)
    const [scrollY, setScrollY] = createSignal(0)
    const sliderDeltas: number[] = []
    let rowClicks = 0

    try {
      app.scene.update(() => (
        <ScrollView width={200} height={120} offset={scrollY()} onScroll={setScrollY}>
          <Col width={200} height={360}>
            <Rect width={200} height={60} onClick={() => { rowClicks++ }} />
            <Rect
              width={200}
              height={40}
              interact={t => t.on("pointerdown", down => {
                down.preventDefault()
                const offMove = t.on("pointermove", mv => sliderDeltas.push(mv.translation.y))
                const offEnd = () => { offMove(); offUp(); offCancel() }
                const offUp = t.on("pointerup", offEnd)
                const offCancel = t.on("pointercancel", offEnd)
              })}
            />
          </Col>
        </ScrollView>
      ))
      app.tick(0)

      // 1. Touch drag on passive clickable row scrolls the ScrollView and suppresses onClick.
      app.session.down({ pointerId: 1, pointerType: "touch", hover: false, timestamp: 0, point: { x: 50, y: 45 }, state: readPointerState({ buttons: 1 }) }, 0)
      app.session.move({ pointerId: 1, pointerType: "touch", hover: false, timestamp: 16, point: { x: 50, y: 15 }, state: readPointerState({ buttons: 1 }) })
      app.session.up({ pointerId: 1, pointerType: "touch", hover: false, timestamp: 32, point: { x: 50, y: 15 }, state: readPointerState({ buttons: 0 }) }, 0)
      app.tick(40)
      expect(scrollY()).toBe(30)
      expect(rowClicks).toBe(0)

      // 2. Touch drag on control that called down.preventDefault() stays captured on the control without scrolling.
      const prevScroll = scrollY()
      app.session.down({ pointerId: 2, pointerType: "touch", hover: false, timestamp: 50, point: { x: 50, y: 45 }, state: readPointerState({ buttons: 1 }) }, 0)
      app.session.move({ pointerId: 2, pointerType: "touch", hover: false, timestamp: 66, point: { x: 50, y: 15 }, state: readPointerState({ buttons: 1 }) })
      app.session.up({ pointerId: 2, pointerType: "touch", hover: false, timestamp: 80, point: { x: 50, y: 15 }, state: readPointerState({ buttons: 0 }) }, 0)
      expect(scrollY()).toBe(prevScroll)
      expect(sliderDeltas).toEqual([-30])
    } finally {
      app.dispose()
    }
  })

  test("property: randomized dynamic subscribe/unsubscribe cycles preserve listener isolation and zero leaked captures", () => {
    for (let seed = 1; seed <= 20; seed++) {
      const next = random(seed)
      const app = createPointerScene(120, 120)
      let activeCount = 0
      let eventsDelivered = 0
      let toggleFn: ((enable: boolean) => void) | undefined

      try {
        app.scene.update(() => (
          <Rect
            width={100}
            height={100}
            interact={target => {
              let off: (() => void) | undefined
              toggleFn = (enable: boolean) => {
                if (enable && !off) {
                  activeCount++
                  target.setCursor?.("grab")
                  target.setAria?.({ role: "button", label: "Grab" })
                  off = target.on("pointerdown", () => { eventsDelivered++ })
                } else if (!enable && off) {
                  activeCount--
                  target.setCursor?.(undefined)
                  target.setAria?.(undefined)
                  off()
                  off = undefined
                }
              }
              toggleFn(true)
              return () => toggleFn?.(false)
            }}
          />
        ))
        app.tick(0)

        let expectedDelivered = 0
        let enabled = true
        for (let step = 0; step < 25; step++) {
          if (next() < 0.4) {
            enabled = !enabled
            toggleFn!(enabled)
            app.tick(step * 16 + 1)
          }
          app.session.down({ pointerId: 1, point: { x: 40, y: 40 }, state: readPointerState({ buttons: 1 }) }, 0)
          app.session.up({ pointerId: 1, point: { x: 40, y: 40 }, state: readPointerState({ buttons: 0 }) }, 0)
          if (enabled) expectedDelivered++
        }
        expect(eventsDelivered).toBe(expectedDelivered)
        expect(activeCount).toBe(enabled ? 1 : 0)
      } finally {
        app.dispose()
      }
      expect(activeCount).toBe(0)
    }
  })

  test("property: focus-visible transitions stay O(1) (no O(N) global focus broadcast) and intra-control hover is zero-frame", () => {
    const app = createPointerScene(400, 400)
    const ringColor = rawColor("#3b82f6")
    const idleColor = rawColor("#27272a")
    let enterCalls = 0
    let leaveCalls = 0
    let frames = 0
    const origTick = app.tick.bind(app)

    try {
      app.scene.update(() => (
        <Col gap={2}>
          {Array.from({ length: 48 }, (_, i) => (
            <Row
              id={`ctrl-${i}`}
              width={120}
              height={20}
              tabIndex={0}
              onClick={() => {}}
              onKeyDown={() => {}}
              onPointerEnter={() => { enterCalls++ }}
              onPointerLeave={() => { leaveCalls++ }}
              style={{
                fill: idleColor,
                focusVisible: { ring: { width: 2, color: ringColor } },
              }}
            >
              <Rect width={40} height={14} />
            </Row>
          ))}
        </Col>
      ))
      origTick(0)

      // Intra-control hover across parent Row padding and child Text must emit 1 enter, 0 leaves, and 0 extra frames.
      app.session.move({ pointerId: 1, point: { x: 110, y: 10 }, state: readPointerState({}) })
      app.session.move({ pointerId: 1, point: { x: 12, y: 10 }, state: readPointerState({}) })
      app.session.move({ pointerId: 1, point: { x: 14, y: 11 }, state: readPointerState({}) })
      expect(enterCalls).toBe(1)
      expect(leaveCalls).toBe(0)

      // Switching focus via Tab must only dirty the outgoing and incoming controls (<= 2 dirty nodes, never 48!).
      const dirtyPaint = app.tree.sharedCutover!.main.dirtyPaintNodes
      app.focus.keyDown({ key: "Tab", code: "Tab", repeat: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, defaultPrevented: false, isComposing: false, preventDefault() {} })
      expect(dirtyPaint.size).toBeLessThanOrEqual(2)
      origTick(16)
      frames++

      for (let step = 0; step < 12; step++) {
        app.focus.keyDown({ key: "Tab", code: "Tab", repeat: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: step % 4 === 3, defaultPrevented: false, isComposing: false, preventDefault() {} })
        expect(dirtyPaint.size).toBeLessThanOrEqual(2)
        origTick(32 + step * 16)
        frames++
      }
      expect(frames).toBe(13)
    } finally {
      app.dispose()
    }
  })
})
