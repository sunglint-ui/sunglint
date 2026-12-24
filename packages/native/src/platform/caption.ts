import { Col, Overlay, Rect, Row, Show, Text, rawColor, type Child, type DrawCanvas, type PaintColor } from "@sunglint/ui"
import { createComponent } from "@sunglint/ui/host"
import type { WindowCaptionState } from "../gpu/addon"
import type { WindowTitleBarMetrics } from "./desktop"

const allButtons = ["minimize", "maximize", "close"] as const
const closeHover = rawColor("#c42b1c")
const closeText = rawColor("#ffffff")

function square(canvas: DrawCanvas, x: number, y: number, size: number, color: PaintColor): void {
  canvas.fillRect(x, y, size, 1, color)
  canvas.fillRect(x, y + size - 1, size, 1, color)
  canvas.fillRect(x, y + 1, 1, size - 2, color)
  canvas.fillRect(x + size - 1, y + 1, 1, size - 2, color)
}

/**
 * A window whose desktop may draw no title bar, as on GNOME. The host moves the window by the bar and reports its height,
 * which is zero where the desktop draws one. The content fills the rest, below the menus, as it would fill the window.
 */
export function withTitleBar(
  titleBar: () => WindowTitleBarMetrics, title: () => string, menus: (() => Child) | undefined, content: () => Child,
): Child {
  const bar = createComponent(Show, {
    get when() { return titleBar().height > 0 },
    get children() {
      return createComponent(Row, {
        get height() { return titleBar().height },
        // Equal room on both sides keeps the title in the middle of the window.
        get paddingX() { return titleBar().left + titleBar().right + 8 },
        shrink: 0, align: "center", justify: "center", accessibility: false,
        style: { fill: "text/6", borderBottom: { width: 1 } },
        get children() {
          return createComponent(Text, { get children() { return title() }, fontSize: 13, fontWeight: 600, maxLines: 1 })
        },
      })
    },
  })
  return [bar, menus?.(), createComponent(Col, { grow: 1, basis: 0, minHeight: 0, align: "stretch", get children() { return content() } })]
}

/**
 * The caption buttons. The host hit-tests and handles them. On Windows this paints over the ones DWM draws, because an
 * opaque swapchain can cover them. On Linux there are no others.
 */
export function paintCaption(
  titleBar: () => WindowTitleBarMetrics,
  state: () => WindowCaptionState,
  visible: () => boolean = () => true,
): Child {
  return createComponent(Overlay, {
    get open() { return visible() && titleBar().controls !== undefined },
    interactive: false,
    margin: 0,
    get width() { return titleBar().controls?.width },
    placement() {
      const controls = titleBar().controls
      return { kind: "absolute", x: controls?.x ?? 0, y: controls?.y ?? 0 }
    },
    get children() {
      return Rect({
        get width() { return titleBar().controls?.width },
        get height() { return titleBar().controls?.height },
        accessibility: false,
        draw(canvas, { width, height }) {
          const { hovered, maximized, buttons = allButtons } = state()
          const buttonWidth = width / buttons.length
          const size = Math.min(10, buttonWidth - 4, height - 4)
          if (size < 4) return
          const inset = Math.min(3, size / 3)
          const y = Math.floor((height - size) / 2)
          const leading = titleBar().left > 0

          buttons.forEach((button, index) => {
            const slot = leading ? buttons.length - 1 - index : index
            const left = slot * buttonWidth
            const x = Math.floor(left + (buttonWidth - size) / 2)
            const closeHighlighted = button === "close" && hovered === button
            const color = closeHighlighted ? closeText : "text"
            if (hovered === button) {
              canvas.fillRect(left, 0, buttonWidth, height, closeHighlighted ? closeHover : "text/12")
            }
            switch (button) {
              case "minimize":
                canvas.fillRect(x, y + Math.floor(size / 2), size, 1, color)
                break
              case "maximize":
                if (maximized) {
                  canvas.fillRect(x + inset, y, size - inset, 1, color)
                  canvas.fillRect(x + size - 1, y + 1, 1, size - inset - 1, color)
                  canvas.fillRect(x + size - inset, y + size - inset - 1, inset, 1, color)
                  square(canvas, x, y + inset, size - inset, color)
                } else {
                  square(canvas, x, y, size, color)
                }
                break
              case "close": {
                const diagonal = size * Math.SQRT2
                const lineX = x + (size - diagonal) / 2
                const lineY = y + (size - 1) / 2
                canvas.fillRect(lineX, lineY, diagonal, 1, color, 0, Math.PI / 4)
                canvas.fillRect(lineX, lineY, diagonal, 1, color, 0, -Math.PI / 4)
                break
              }
            }
          })
        },
      })
    },
  })
}
