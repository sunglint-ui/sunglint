import { expect, test } from "bun:test"
import { Col, Overlay, Rect, signal } from "@sunglint/ui"
import { FineTree, SceneFocus, createScene, type FocusConnection } from "@sunglint/ui/host"
import { manualFrames, noResources, noop } from "../../ui/test/harness"
import type { WindowTextSnapshot } from "../src/gpu/addon"
import { NativeTextInput } from "../src/text/native-text-input"

test("a stream caret follows the full host transform and resumes at the latest position after a modal", async () => {
  const clock = manualFrames()
  const snapshots: (WindowTextSnapshot | null)[] = []
  const mirror = signal(1), shift = signal(0), open = signal(false)
  let focus!: SceneFocus, editor!: NativeTextInput, field!: FocusConnection
  const fail = (error: unknown) => { throw error }
  const scene = createScene({
    ...noResources, viewTree: new FineTree(), viewport: () => ({ width: 160, height: 80, scale: 1 }),
    requestFrame: clock.requestFrame, onError: fail,
    connectInput(input) {
      focus = new SceneFocus({ isFocused: () => true, focus: noop, blur: noop }, input)
      editor = new NativeTextInput({
        setWindowTextInput: snapshot => snapshots.push(snapshot), writeWindowClipboard: () => true,
      }, focus, fail)
      return {
        focus, pointer: { reconcile: noop, dispose: noop }, openLink: noop,
        viewHost(node, bounds, transform) {
          return {
            text: noResources.text, textInput: editor.forView(node, bounds, transform),
            clientBounds: bounds, toClientBounds: transform, isFocused: () => true,
            registerFocus: target => focus.register(node, target),
          }
        },
      }
    },
  })
  let now = 0
  async function settle() {
    for (let i = 0; clock.pending; i++) {
      if (i > 12) throw new Error("Unsettled input")
      clock.run(now += 16)
    }
    await Promise.resolve()
    return snapshots.at(-1)
  }
  try {
    scene.update(() => Col({ children: [
      Rect({ width: 36, height: 16, transform: { scaleX: mirror, translateX: shift },
        connect(host) {
          return field = host.textInput!.connect({
            mode: "stream", label: "Editor", onCommit: noop,
            caretBounds: () => ({ x: 2, y: 1, width: 1, height: 5 }),
          })
        },
      }),
      Overlay({ get open() { return open.get() }, modal: true, placement: { kind: "center" },
        width: 36, get children() { return Rect({ tabIndex: 0, height: 12 }) },
      }),
    ] }))
    await settle()
    field.focus()
    const first = await settle()
    const focused = focus.focusedNode()
    expect(focused).toBeDefined()
    expect(first?.selectionBounds?.x).toBe(2)
    mirror.set(-1)
    const reflected = await settle()
    expect(reflected?.controlBounds).toEqual(first?.controlBounds)
    expect(reflected?.selectionBounds?.x).toBe(33)
    for (const x of [7, 13, 0]) {
      open.set(true)
      expect(await settle()).toBeNull()
      expect(focus.focusedNode()).not.toBe(focused)
      shift.set(x)
      expect(await settle()).toBeNull()
      open.set(false)
      expect((await settle())?.selectionBounds?.x).toBe(33 + x)
      expect(focus.focusedNode()).toBe(focused)
    }
  } finally {
    scene.dispose()
    editor.dispose()
  }
})
