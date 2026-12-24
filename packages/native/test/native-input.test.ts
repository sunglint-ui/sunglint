import { expect, test } from "bun:test"
import type { Bounds } from "@sunglint/ui"
import type { SceneInteraction } from "@sunglint/ui/host"
import { NativeInput } from "../src/platform/native-input"
import { headlessText } from "../../testing/src/text"

test("the pointer counts in the window and on overlays beyond it", () => {
  const pressed: string[] = []
  const interaction: SceneInteraction = {
    hitTest: () => undefined, containsHitAt: () => false, resolveHover: () => undefined, overlayKeyDown() {}, overlayBlur() {},
    focusAllowed: () => true, focusOrder: () => [], scroll: () => false, contextMenuFor: () => false,
    dragOver: () => undefined, dragLeave() {}, dropAt: () => false,
    outsidePointerDown(point) { pressed.push(`left ${point.x},${point.y}`); return true },
    contextMenuAt(point) { pressed.push(`right ${point.x},${point.y}`); return true },
  }
  let overlays: readonly Bounds[] = []
  let visible = true
  const input = new NativeInput(
    { setWindowTextInput() {}, writeWindowClipboard() {}, setWindowCursor() {}, openWindowURL() {} },
    interaction, () => ({ width: 100, height: 50, scale: 1, visible, dark: true, focused: true }),
    headlessText, error => { throw error }, undefined, undefined, () => overlays,
  )
  const press = (x: number, y: number) => {
    pressed.length = 0
    for (const button of [0, 2]) input.handle({ type: "pointerdown", x, y, button, buttons: 1, timestamp: 0 } as never)
    return pressed.slice()
  }
  const heard = (x: number, y: number) => [`left ${x},${y}`, `right ${x},${y}`]

  expect(press(10, 10)).toEqual(heard(10, 10))
  expect(press(10, 60)).toEqual([])
  overlays = [{ x: 0, y: 50, width: 40, height: 30 }, { x: -20, y: -20, width: 20, height: 20 }]
  expect(press(10, 60)).toEqual(heard(10, 60))
  expect(press(-1, -1)).toEqual(heard(-1, -1))
  expect(press(40, 60)).toEqual([])
  expect(press(10, 80)).toEqual([])
  visible = false
  expect(press(10, 60)).toEqual([])
})
