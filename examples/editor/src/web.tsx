/** @jsxImportSource @sunglint/ui */
import { createEffect, onCleanup, rawColor, type Bounds, type CanvasContext } from "@sunglint/ui"
import type { SimulatedAppDescriptor, SimulatedAppHost } from "../../../website/src/desktop-simulator"
import { EditorApp, type EditorController } from "./app"
import { createSampleRepository } from "./sample"

const iconSvg = `<svg width="38" height="38" viewBox="0 0 38 38" fill="none">
  <rect x="2" y="2" width="34" height="34" rx="8.5" fill="#0c4a5c"/>
  <path d="M13 11V27M13 23C13 18.5 25 20.5 25 15" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round"/>
  <circle cx="13" cy="11" r="3" fill="#ffffff"/>
  <circle cx="13" cy="27" r="3" fill="#ffffff"/>
  <circle cx="25" cy="13" r="3" fill="#f2c14e"/>
</svg>`

function drawIcon(canvas: CanvasContext, { x, y, width, height }: Readonly<Bounds>): void {
  const radius = Math.max(6, width * 0.235)
  canvas.beginPath()
  canvas.roundedRect(x, y, width, height, radius)
  canvas.fill({ from: [x, y], to: [x, y + height], stops: [[0, rawColor("#2a8fa8")], [1, rawColor("#0c4a5c")]] })
  canvas.save()
  canvas.translate(x, y)
  canvas.scale(width / 38, height / 38)
  canvas.drawLine(13, 11, 13, 27, rawColor("#ffffff"), 2.4)
  canvas.beginPath()
  canvas.moveTo(13, 23)
  canvas.bezierTo(13, 18.5, 25, 20.5, 25, 14)
  canvas.stroke(rawColor("#ffffff"), { width: 2.4 })
  canvas.fillCircle(13, 11, 3, rawColor("#ffffff"))
  canvas.fillCircle(13, 27, 3, rawColor("#ffffff"))
  canvas.fillCircle(25, 13, 3, rawColor("#f2c14e"))
  canvas.restore()
}

/** The editor as a window of the website's simulated desktop. */
export function createEditorDesktopApp(): SimulatedAppDescriptor {
  return {
    id: "editor",
    name: "Editor",
    iconSvg,
    drawIcon,
    defaultSize: { width: 980, height: 580 },
    minSize: { width: 560, height: 400 },
    titleBarHeight: 44,
    translucent: true,
    render(host: SimulatedAppHost) {
      let controller: EditorController | undefined

      const save = { label: "Save", key: "s", onSelect: () => controller?.save() }
      const find = { label: "Find", key: "f", onSelect: () => controller?.find() }
      const sidebar = { label: "Show or Hide Sidebar", key: "b", onSelect: () => controller?.toggleSidebar() }
      const views = [
        { label: "Files", key: "1", onSelect: () => controller?.show("files") },
        { label: "Changes", key: "2", onSelect: () => controller?.show("changes") },
        { label: "History", key: "3", onSelect: () => controller?.show("history") },
      ]

      createEffect(() => {
        const mac = host.platform.get() === "macos"
        const item = ({ label, key, onSelect }: typeof save) =>
          ({ label, shortcut: `${mac ? "⌘" : "Ctrl+"}${key.toUpperCase()}`, onSelect })
        host.setMenus([
          { label: "File", items: [item(save), item(find), { type: "separator" }, { label: "Close Tab", onSelect: () => controller?.closeTab() }, { label: "Close Window", onSelect: () => host.closeWindow() }] },
          { label: "View", items: [...views.map(item), { type: "separator" }, item(sidebar)] },
        ])
      })

      // The simulated menus only show their shortcuts, so the page has to listen for them.
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.isComposing || !host.visible.get() || !host.focused.get()) return
        if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
        const command = [save, find, sidebar, ...views].find(item => item.key === event.key.toLowerCase())
        if (!command) return
        event.preventDefault()
        command.onSelect()
      }
      window.addEventListener("keydown", onKeyDown)
      onCleanup(() => window.removeEventListener("keydown", onKeyDown))

      return <EditorApp repository={createSampleRepository()} onController={next => { controller = next }} />
    },
  }
}
