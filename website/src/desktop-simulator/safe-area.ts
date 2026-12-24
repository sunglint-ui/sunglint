import type { Bounds, SafeAreaInsets, Size } from "@sunglint/ui"
import type { DesktopPlatform } from "./types"

export interface DesktopChromeMetrics {
  readonly topBarHeight: number
  readonly bottomBarHeight: number
  readonly leftBarWidth: number
  readonly titleBarHeight: number
  readonly controlsLeft: number
  readonly controlsRight: number
}

export const DEFAULT_TITLE_BAR_HEIGHT = 44

/** OS panel, dock/taskbar, and title-bar control reservation metrics for each platform. */
export function platformChromeMetrics(
  platform: DesktopPlatform,
  titleBarHeight = DEFAULT_TITLE_BAR_HEIGHT,
): DesktopChromeMetrics {
  switch (platform) {
    case "macos":
      return {
        topBarHeight: 28,
        bottomBarHeight: 62,
        leftBarWidth: 0,
        titleBarHeight,
        controlsLeft: 74,
        controlsRight: 0,
      }
    case "windows":
      return {
        topBarHeight: 0,
        bottomBarHeight: 46,
        leftBarWidth: 0,
        titleBarHeight,
        controlsLeft: 0,
        controlsRight: 138,
      }
    case "linux":
      return {
        topBarHeight: 30,
        bottomBarHeight: 58,
        leftBarWidth: 0,
        titleBarHeight,
        controlsLeft: 0,
        controlsRight: 108,
      }
  }
}

/** Build authentic `SafeAreaInsets` consumed by Sunglint's `<TitleBar>` and `useSafeArea()`. */
export function safeAreaForPlatform(
  platform: DesktopPlatform,
  titleBarHeight = DEFAULT_TITLE_BAR_HEIGHT,
): SafeAreaInsets {
  const m = platformChromeMetrics(platform, titleBarHeight)
  if (platform === "macos") {
    return {
      top: m.titleBarHeight,
      right: 0,
      bottom: 0,
      left: 0,
      titleBar: { height: m.titleBarHeight, left: m.controlsLeft, right: 0 },
      controls: { x: 14, y: Math.round((m.titleBarHeight - 12) / 2), width: 52, height: 12 },
    }
  }
  if (platform === "windows") {
    return {
      top: m.titleBarHeight,
      right: 0,
      bottom: 0,
      left: 0,
      titleBar: { height: m.titleBarHeight, left: 0, right: m.controlsRight },
      controls: { x: 0, y: 0, width: m.controlsRight, height: m.titleBarHeight },
    }
  }
  // Linux (GNOME / Wayland CSD right-aligned circular buttons)
  return {
    top: m.titleBarHeight,
    right: 0,
    bottom: 0,
    left: 0,
    titleBar: { height: m.titleBarHeight, left: 0, right: m.controlsRight },
    controls: { x: 0, y: Math.round((m.titleBarHeight - 24) / 2), width: m.controlsRight, height: 24 },
  }
}

/** Compute the usable desktop work area inside the container (excluding OS panels and dock/taskbar). */
export function computeWorkArea(containerSize: Readonly<Size>, platform: DesktopPlatform): Bounds {
  const m = platformChromeMetrics(platform)
  const x = m.leftBarWidth
  const y = m.topBarHeight
  const width = Math.max(320, containerSize.width - m.leftBarWidth)
  const height = Math.max(240, containerSize.height - m.topBarHeight - m.bottomBarHeight)
  return { x, y, width, height }
}

/** Clamp a floating window rectangle so its title bar stays reachable inside the desktop work area. */
export function clampWindowBounds(
  bounds: Readonly<Bounds>,
  workArea: Readonly<Bounds>,
  minSize: Readonly<Size> = { width: 560, height: 380 },
): Bounds {
  const maxW = Math.max(minSize.width, workArea.width)
  const maxH = Math.max(minSize.height, workArea.height)
  const width = Math.min(Math.max(minSize.width, Math.round(bounds.width)), maxW)
  const height = Math.min(Math.max(minSize.height, Math.round(bounds.height)), maxH)
  const minX = workArea.x - width + 160
  const maxX = workArea.x + workArea.width - 160
  const minY = workArea.y
  const maxY = Math.max(minY, workArea.y + workArea.height - 48)
  const x = Math.round(Math.min(Math.max(bounds.x, minX), maxX))
  const y = Math.round(Math.min(Math.max(bounds.y, minY), maxY))
  return { x, y, width, height }
}

/** Center an initial floating window nicely inside the desktop work area with comfortable breathing room. */
export function initialWindowBounds(
  desired: Readonly<Size>,
  workArea: Readonly<Bounds>,
  offsetIndex = 0,
  minSize: Readonly<Size> = { width: 560, height: 380 },
): Bounds {
  const padX = Math.min(48, Math.round(workArea.width * 0.04))
  const padY = Math.min(28, Math.round(workArea.height * 0.04))
  const width = Math.min(desired.width, Math.max(minSize.width, workArea.width - padX * 2))
  const height = Math.min(desired.height, Math.max(minSize.height, workArea.height - padY * 2))
  const staggerX = offsetIndex === 0 ? 0 : 28 * offsetIndex
  const staggerY = offsetIndex === 0 ? 0 : 22 * offsetIndex
  const baseX = workArea.x + Math.round((workArea.width - width) / 2) + staggerX
  const baseY = workArea.y + Math.round((workArea.height - height) / 2) + staggerY
  return clampWindowBounds({ x: baseX, y: baseY, width, height }, workArea, minSize)
}

/** Check whether a canvas-local point lies inside any reported `WindowDragRegion`. */
export function isPointInDragRegions(
  point: Readonly<{ x: number; y: number }>,
  regions: readonly Bounds[],
): boolean {
  for (let i = 0; i < regions.length; i++) {
    const r = regions[i]
    if (point.x >= r.x && point.x <= r.x + r.width && point.y >= r.y && point.y <= r.y + r.height) {
      return true
    }
  }
  return false
}
