/** @jsxImportSource @sunglint/ui */
import { createEffect, onCleanup, rawColor, type Bounds, type CanvasContext, type DroppedFile } from "@sunglint/ui"
import {
  createDesktopSimulator,
  type DesktopPlatform,
  type DesktopSimulatorHandle,
  type SimulatedAppDescriptor,
  type SimulatedAppHost,
  type SimulatorThemeMode,
} from "../../../website/src/desktop-simulator"
import {
  MarkdownApp,
  type MarkdownAppController,
  type MarkdownSaveRequest,
  type MarkdownSaveResult,
} from "./app"
import { createWebMarkdownParserClient } from "./worker-web"

export type { DesktopPlatform, DesktopSimulatorHandle, SimulatorThemeMode }

export interface MountDesktopShowcaseOptions {
  readonly platform?: DesktopPlatform
  readonly onPlatformChange?: (platform: DesktopPlatform) => void
  readonly onError?: (error: unknown) => void
}

const MARKDOWN_ICON_SVG = `<svg width="38" height="38" viewBox="0 0 38 38" fill="none">
  <rect x="2" y="2" width="34" height="34" rx="8.5" fill="#2563eb"/>
  <path d="M9.5 24.5V13.5L14.2 19L18.9 13.5V24.5" stroke="#ffffff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M25.5 13.5V24.5M22.2 21.2L25.5 24.5L28.8 21.2" stroke="#dbeafe" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`

function drawMarkdownAppIcon(canvas: CanvasContext, rect: Readonly<Bounds>): void {
  const { x, y, width: w, height: h } = rect
  const r = Math.max(6, w * 0.235)
  canvas.beginPath()
  canvas.roundedRect(x, y, w, h, r)
  canvas.fill({
    from: [x, y],
    to: [x, y + h],
    stops: [
      [0, rawColor("#4f93ff")],
      [1, rawColor("#1d4ed8")],
    ],
  })
  canvas.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1, rawColor("#ffffff55"), 0.85, r)

  const sx = w / 38
  const sy = h / 38
  canvas.save()
  canvas.translate(x, y)
  canvas.scale(sx, sy)
  canvas.drawPolyline([[9.5, 24.5], [9.5, 13.5], [14.2, 19.2], [18.9, 13.5], [18.9, 24.5]], rawColor("#ffffff"), 2.4, {
    cap: "round",
    join: "round",
  })
  canvas.drawLine(25.8, 13.5, 25.8, 24.2, rawColor("#dbeafe"), 2.4, "round")
  canvas.drawPolyline([[22.4, 20.9], [25.8, 24.4], [29.2, 20.9]], rawColor("#dbeafe"), 2.4, {
    cap: "round",
    join: "round",
  })
  canvas.restore()
}

function readPageThemeMode(): SimulatorThemeMode {
  const mode = document.documentElement.dataset.theme
  if (mode === "light" || mode === "dark") return mode
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark"
}

function detectInitialPlatform(): DesktopPlatform {
  if (typeof navigator === "undefined") return "macos"
  const ua = navigator.userAgent.toLowerCase()
  if (ua.includes("win")) return "windows"
  if (ua.includes("linux") && !ua.includes("android")) return "linux"
  return "macos"
}

function pickLocalMarkdown(): Promise<DroppedFile | null> {
  return new Promise(resolve => {
    const input = document.createElement("input")
    input.type = "file"
    input.accept = ".md,.markdown,.mdown,.mkd,.mdx,.txt,text/markdown,text/plain"
    input.style.cssText = "position:fixed;left:-9999px;top:-9999px;opacity:0;pointer-events:none"
    let settled = false
    const finish = (file: DroppedFile | null) => {
      if (settled) return
      settled = true
      input.remove()
      resolve(file)
    }
    input.addEventListener("change", () => {
      finish(input.files?.[0] ?? null)
    }, { once: true })
    input.addEventListener("cancel", () => finish(null), { once: true })
    document.body.append(input)
    input.click()
  })
}

interface FileSystemWritableLike {
  write(data: string | Blob): Promise<void>
  close(): Promise<void>
}

interface FileSystemFileHandleLike {
  readonly name: string
  createWritable(): Promise<FileSystemWritableLike>
}

type ShowSaveFilePicker = (options?: {
  suggestedName?: string
  types?: readonly { description?: string; accept: Record<string, readonly string[]> }[]
}) => Promise<FileSystemFileHandleLike>

function triggerBrowserDownload(filename: string, source: string): void {
  const blob = new Blob([source], { type: "text/markdown;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  link.style.display = "none"
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function saveWebMarkdown(request: MarkdownSaveRequest): Promise<MarkdownSaveResult | null> {
  // On Web, normal Save (⌘S / Save button) persists directly into browser storage via the document store.
  if (!request.saveAs) {
    return { filename: request.filename }
  }
  const picker = (window as unknown as { showSaveFilePicker?: ShowSaveFilePicker }).showSaveFilePicker
  if (typeof picker === "function") {
    try {
      const handle = await picker({
        suggestedName: request.filename,
        types: [
          {
            description: "Markdown Document",
            accept: { "text/markdown": [".md", ".markdown", ".txt"] },
          },
        ],
      })
      const writable = await handle.createWritable()
      await writable.write(request.source)
      await writable.close()
      return { filename: handle.name }
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") {
        return null
      }
      // Fall through to standard browser download if File System Access is blocked in this context.
    }
  }
  triggerBrowserDownload(request.filename, request.source)
  return { filename: request.filename }
}

/** Package `examples/markdown` as a floating desktop app for `@sunglint/desktop-simulator`. */
export function createMarkdownDesktopApp(): SimulatedAppDescriptor {
  return {
    id: "markdown",
    name: "Markdown Studio",
    iconSvg: MARKDOWN_ICON_SVG,
    drawIcon: drawMarkdownAppIcon,
    defaultSize: { width: 980, height: 560 },
    minSize: { width: 640, height: 400 },
    titleBarHeight: 44,
    translucent: true,
    render(host: SimulatedAppHost) {
      const parser = createWebMarkdownParserClient()
      onCleanup(() => {
        parser.dispose()
      })

      let controller: MarkdownAppController | undefined

      const onWindowKeyDown = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.isComposing) return
        if (!host.visible.get() || !host.focused.get()) return
        const active = document.activeElement as HTMLElement | null
        if (
          active &&
          !("sunglintTextInput" in active.dataset) &&
          (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable)
        ) {
          return
        }
        const primary = event.metaKey || event.ctrlKey
        if (!primary || event.altKey) return
        const key = event.key.toLowerCase()
        if (key === "s") {
          event.preventDefault()
          controller?.saveDocument(event.shiftKey)
        } else if (key === "n" && !event.shiftKey) {
          event.preventDefault()
          controller?.newDocument()
        } else if (key === "o" && !event.shiftKey) {
          event.preventDefault()
          controller?.openFile()
        } else if (key === "l" && event.shiftKey) {
          event.preventDefault()
          controller?.toggleSidebar()
        } else if (!event.shiftKey && key === "1") {
          event.preventDefault()
          controller?.setMode("reader")
        } else if (!event.shiftKey && key === "2") {
          event.preventDefault()
          controller?.setMode("split")
        } else if (!event.shiftKey && key === "3") {
          event.preventDefault()
          controller?.setMode("source")
        }
      }
      window.addEventListener("keydown", onWindowKeyDown)
      onCleanup(() => {
        window.removeEventListener("keydown", onWindowKeyDown)
      })

      const publishHostChrome = () => {
        const mac = host.platform.get() === "macos"
        const mod = (key: string) => (mac ? `⌘${key}` : `Ctrl+${key}`)
        const shiftMod = (key: string) => (mac ? `⇧⌘${key}` : `Ctrl+Shift+${key}`)
        host.setMenus([
          {
            label: "File",
            items: [
              { label: "New", shortcut: mod("N"), onSelect: () => controller?.newDocument() },
              { label: "Open…", shortcut: mod("O"), onSelect: () => controller?.openFile() },
              { label: "Save", shortcut: mod("S"), onSelect: () => controller?.saveDocument(false) },
              { label: "Save As…", shortcut: shiftMod("S"), onSelect: () => controller?.saveDocument(true) },
              { label: "Rename…", onSelect: () => controller?.startRename() },
              { type: "separator" },
              { label: "Close Window", shortcut: mod("W"), onSelect: () => host.closeWindow() },
            ],
          },
          {
            label: "View",
            items: [
              { label: "Toggle Sidebar", shortcut: shiftMod("L"), onSelect: () => controller?.toggleSidebar() },
              { type: "separator" },
              { label: "Reader", shortcut: mod("1"), onSelect: () => controller?.setMode("reader") },
              { label: "Split", shortcut: mod("2"), onSelect: () => controller?.setMode("split") },
              { label: "Editor", shortcut: mod("3"), onSelect: () => controller?.setMode("source") },
            ],
          },
        ])
      }

      createEffect(() => {
        // Re-publish platform-specific menu shortcut labels whenever the simulator OS switches.
        host.platform.get()
        publishHostChrome()
      })

      return (
        <MarkdownApp
          parser={parser}
          translucent
          onPickFile={pickLocalMarkdown}
          onSaveFile={saveWebMarkdown}
          onActiveDocumentChange={record => {
            host.setTitle(record ? `${record.filename}${record.dirty ? " •" : ""}` : "Markdown Studio")
          }}
          onController={next => {
            controller = next
            publishHostChrome()
          }}
          onNotify={notification => {
            host.notify({
              ...notification,
              onClick: () => host.focusWindow(),
            })
          }}
          onOpenLink={href => {
            try {
              const url = new URL(href, document.baseURI)
              if (url.origin === window.location.origin) {
                window.location.href = url.href
              } else if (["https:", "http:", "mailto:", "tel:"].includes(url.protocol)) {
                window.open(url.href, "_blank", "noopener,noreferrer")
              }
            } catch {
              // Ignore malformed URLs.
            }
          }}
        />
      )
    },
  }
}

/** Boot the full simulated desktop environment inside a page `<div>` container. */
export function mountDesktopShowcase(
  container: HTMLElement,
  options: MountDesktopShowcaseOptions = {},
): DesktopSimulatorHandle {
  const simulator = createDesktopSimulator(container, {
    platform: options.platform ?? detectInitialPlatform(),
    theme: readPageThemeMode(),
    apps: [createMarkdownDesktopApp()],
    onPlatformChange: options.onPlatformChange,
    onError: (_appId, error) => options.onError?.(error),
  })

  const observer = new MutationObserver(() => {
    simulator.setTheme(readPageThemeMode())
  })
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  })

  return {
    ...simulator,
    dispose() {
      observer.disconnect()
      simulator.dispose()
    },
  }
}
