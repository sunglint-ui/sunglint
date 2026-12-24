import { expect, test } from "bun:test"
import { Rect } from "../src"
import { SceneFocus, FineTree, layoutChildren, type HostNode, type TextInputTarget } from "../src/host"
import { NativeTextInput } from "../../native/src/text/native-text-input"
import { createEditContextHost } from "../../web/src/input/edit-context"

const noop = () => {}

for (const platform of ["native", "web"] as const) {
  test(`${platform} text input targets can handle Tab while preserving focus traversal and composition`, () => {
    const tree = new FineTree(noop, noop)
    tree.mount(() => [Rect({}), Rect({})])
    const nodes = layoutChildren(tree.root)
    let overlayHandlesTab = false
    const focus = new SceneFocus({ isFocused: () => true, focus: noop, blur: noop }, {
      focusOrder: () => nodes, focusAllowed: () => true, overlayBlur: noop, contextMenuFor: () => false,
      overlayKeyDown: event => { if (overlayHandlesTab) event.preventDefault() },
    })
    const native = platform === "native" ? new NativeTextInput({ setWindowTextInput: noop, writeWindowClipboard: noop },
      focus, error => { throw error }) : undefined
    const canvas = Object.assign(new EventTarget(), {
      editContext: null,
      ownerDocument: Object.assign(new EventTarget(), {
        defaultView: Object.assign(new EventTarget(), { EditContext: EventTarget }),
      }),
      getAttribute: () => null, setAttribute: noop, removeAttribute: noop,
    }) as unknown as HTMLCanvasElement
    const clientBounds = () => ({ x: 0, y: 0, width: 100, height: 30 })
    const bind = (node: HostNode, target: TextInputTarget) => {
      const input = native?.forView(node, clientBounds) ??
        createEditContextHost(canvas, focusTarget => focus.register(node, focusTarget), { clientBounds })!
      return input.connect(target)!
    }

    const target: TextInputTarget = {
      label: "Text", setFocused: noop, keyDown: noop, isComposing: () => false,
      textUpdate: noop, compositionStart: noop, compositionEnd: noop, characterBounds: noop,
      command: () => false, copy: noop, cut: noop, paste: noop, reposition: noop,
    }
    const tabs: boolean[] = []
    let composing = false
    let handlesTab = true
    const terminal = bind(nodes[0], { ...target, label: "Terminal", isComposing: () => composing, onTab(reverse) {
      tabs.push(reverse)
      return handlesTab
    } })
    const field = bind(nodes[1], target)
    const key = (shiftKey = false) => {
      const event = Object.assign(new Event("keydown", { cancelable: true }), {
        key: "Tab", shiftKey, altKey: false, ctrlKey: false, metaKey: false, repeat: false,
      })
      focus.keyDown(event)
      return event.defaultPrevented
    }
    try {
      terminal.focus()
      expect(key()).toBe(true)
      expect(key(true)).toBe(true)
      expect(tabs).toEqual([false, true])
      expect(focus.focusedNode()).toBe(nodes[0])

      composing = true
      expect(key()).toBe(false)
      composing = false
      overlayHandlesTab = true
      expect(key()).toBe(true)
      overlayHandlesTab = false
      expect(tabs).toEqual([false, true])
      expect(focus.focusedNode()).toBe(nodes[0])

      handlesTab = false
      expect(key()).toBe(true)
      expect(tabs).toEqual([false, true, false])
      expect(focus.focusedNode()).toBe(nodes[1])
      expect(key(true)).toBe(true)
      expect(focus.focusedNode()).toBe(nodes[0])
    } finally {
      terminal.dispose()
      field.dispose()
      native?.dispose()
      focus.dispose()
      tree.dispose()
    }
  })
}
