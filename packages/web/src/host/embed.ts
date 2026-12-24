import type { Child, ReadonlySignal, Size, Theme } from "@sunglint/ui"
import { StateStorage } from "@sunglint/ui/host"
import { mount, type MountedView, type MountOptions } from "./mount"

export interface AutoHeightOptions {
  readonly minHeight?: number
  readonly maxHeight?: number
}

export interface WidgetOptions extends Omit<
  MountOptions,
  "storage" | "titleBarHeight" | "disableSafeArea" | "shortcuts" | "shaders"
> {
  /** Automatically resize canvas height to match measured content height. Defaults to `false`. */
  readonly autoHeight?: boolean | AutoHeightOptions
  /** Reuse a page-level shared WebGPU device across multiple widgets on the same page. Defaults to `true`. */
  readonly sharedDevice?: boolean
  /** Allow overlays (DropdownMenu, Popover, Tooltip) to paint outside the widget canvas bounds. Defaults to `true`. */
  readonly overlayOutpaint?: boolean
  /** Suspend rendering while scrolled off-screen. Defaults to `true`. */
  readonly suspendWhenHidden?: boolean
  readonly theme?: ReadonlySignal<Theme>
}

function createEphemeralStorage(): StateStorage {
  const memory = new Map<string, string>()
  return new StateStorage({
    read: key => memory.get(key) ?? null,
    write: (key, value) => { memory.set(key, value) },
  })
}

/**
 * Lightweight widget mount for Markdown previews and Generative UI embeds.
 * Omits application-shell concerns (`localStorage`, `HashRouter`, `TitleBar`/`SafeArea`) and defaults to a shared
 * WebGPU device with top-layer overlay out-paint and off-screen suspension.
 */
export function mountWidget(
  canvas: HTMLCanvasElement,
  view: () => Child,
  options: WidgetOptions = {},
): Promise<MountedView> {
  const {
    autoHeight = false,
    sharedDevice = true,
    overlayOutpaint = true,
    suspendWhenHidden = true,
    onContentSize,
    ...rest
  } = options

  const minHeight = typeof autoHeight === "object" ? (autoHeight.minHeight ?? 32) : 32
  const maxHeight = typeof autoHeight === "object" ? autoHeight.maxHeight : undefined
  let lastAppliedHeight = -1

  const handleContentSize = autoHeight || onContentSize
    ? (size: Readonly<Size>) => {
        if (autoHeight && size.height > 0) {
          let target = Math.max(minHeight, Math.ceil(size.height))
          if (maxHeight !== undefined) target = Math.min(maxHeight, target)
          if (target !== lastAppliedHeight) {
            lastAppliedHeight = target
            canvas.style.height = `${target}px`
          }
        }
        onContentSize?.(size)
      }
    : undefined

  return mount(canvas, view, {
    ...rest,
    backend: rest.backend ?? (rest.webgl2 ? "auto" : "webgpu"),
    sharedDevice,
    overlayOutpaint,
    suspendWhenHidden,
    disableSafeArea: true,
    storage: createEphemeralStorage(),
    onContentSize: handleContentSize,
  })
}
