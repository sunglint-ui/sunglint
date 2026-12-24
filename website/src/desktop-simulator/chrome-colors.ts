import { rawColor, type RawColor } from "@sunglint/ui"
import type { DesktopPlatform, SimulatorThemeMode } from "./types"

export interface ChromePalette {
  readonly barFill: RawColor
  readonly barBorder: RawColor
  readonly barFg: RawColor
  readonly barMuted: RawColor
  readonly dockFill: RawColor
  readonly dockBorder: RawColor
  readonly dockHighlight: RawColor
  readonly panelFill: RawColor
  readonly panelBorder: RawColor
  readonly panelFg: RawColor
  readonly panelMuted: RawColor
  readonly hoverFill: RawColor
  readonly accent: RawColor
  readonly accentSoft: RawColor
  readonly windowFill: RawColor
  readonly windowBorderActive: RawColor
  readonly windowBorderInactive: RawColor
  readonly windowSpecular: RawColor
  readonly shadowActive: RawColor
  readonly shadowInactive: RawColor
  readonly macDotInactive: RawColor
  readonly linuxBtnFill: RawColor
  readonly linuxBtnHover: RawColor
}

export function chromePalette(platform: DesktopPlatform, mode: SimulatorThemeMode): ChromePalette {
  const dark = mode === "dark"
  if (platform === "macos") {
    return dark
      ? {
          barFill: rawColor("#18181c78"),
          barBorder: rawColor("#ffffff24"),
          barFg: rawColor("#ffffffef"),
          barMuted: rawColor("#ffffff9e"),
          dockFill: rawColor("#22242c78"),
          dockBorder: rawColor("#ffffff36"),
          dockHighlight: rawColor("#ffffff52"),
          panelFill: rawColor("#202128d4"),
          panelBorder: rawColor("#ffffff2b"),
          panelFg: rawColor("#ffffffef"),
          panelMuted: rawColor("#ffffff9e"),
          hoverFill: rawColor("#ffffff26"),
          accent: rawColor("#0a84ff"),
          accentSoft: rawColor("#0a84ff2e"),
          windowFill: rawColor("#121216"),
          windowBorderActive: rawColor("#ffffff3a"),
          windowBorderInactive: rawColor("#ffffff1c"),
          windowSpecular: rawColor("#ffffff28"),
          shadowActive: rawColor("#000000b8"),
          shadowInactive: rawColor("#00000080"),
          macDotInactive: rawColor("#ffffff36"),
          linuxBtnFill: rawColor("#80808c38"),
          linuxBtnHover: rawColor("#80808c60"),
        }
      : {
          barFill: rawColor("#ffffff8c"),
          barBorder: rawColor("#00000018"),
          barFg: rawColor("#121216eb"),
          barMuted: rawColor("#1212168e"),
          dockFill: rawColor("#ffffff75"),
          dockBorder: rawColor("#ffffff9e"),
          dockHighlight: rawColor("#ffffffcc"),
          panelFill: rawColor("#f6f6fad9"),
          panelBorder: rawColor("#0000001c"),
          panelFg: rawColor("#121216eb"),
          panelMuted: rawColor("#1212168e"),
          hoverFill: rawColor("#00000014"),
          accent: rawColor("#007aff"),
          accentSoft: rawColor("#007aff24"),
          windowFill: rawColor("#ffffff"),
          windowBorderActive: rawColor("#0f172a28"),
          windowBorderInactive: rawColor("#0f172a18"),
          windowSpecular: rawColor("#ffffffb8"),
          shadowActive: rawColor("#0f172a4d"),
          shadowInactive: rawColor("#0f172a2c"),
          macDotInactive: rawColor("#00000022"),
          linuxBtnFill: rawColor("#18181b1a"),
          linuxBtnHover: rawColor("#18181b30"),
        }
  }

  if (platform === "windows") {
    return dark
      ? {
          barFill: rawColor("#181a20d8"),
          barBorder: rawColor("#ffffff1a"),
          barFg: rawColor("#f4f4f5"),
          barMuted: rawColor("#f4f4f5ad"),
          dockFill: rawColor("#181a20d8"),
          dockBorder: rawColor("#ffffff1a"),
          dockHighlight: rawColor("#ffffff1a"),
          panelFill: rawColor("#1e2028eb"),
          panelBorder: rawColor("#ffffff20"),
          panelFg: rawColor("#f4f4f5"),
          panelMuted: rawColor("#f4f4f5a8"),
          hoverFill: rawColor("#ffffff1a"),
          accent: rawColor("#60a5fa"),
          accentSoft: rawColor("#60a5fa2b"),
          windowFill: rawColor("#121216"),
          windowBorderActive: rawColor("#ffffff24"),
          windowBorderInactive: rawColor("#ffffff14"),
          windowSpecular: rawColor("#ffffff14"),
          shadowActive: rawColor("#000000b8"),
          shadowInactive: rawColor("#0000007a"),
          macDotInactive: rawColor("#ffffff36"),
          linuxBtnFill: rawColor("#80808c38"),
          linuxBtnHover: rawColor("#80808c60"),
        }
      : {
          barFill: rawColor("#f5f7fad8"),
          barBorder: rawColor("#18181b1a"),
          barFg: rawColor("#18181b"),
          barMuted: rawColor("#18181b9e"),
          dockFill: rawColor("#f5f7fad8"),
          dockBorder: rawColor("#18181b1a"),
          dockHighlight: rawColor("#ffffff99"),
          panelFill: rawColor("#fcfdffef"),
          panelBorder: rawColor("#18181b1f"),
          panelFg: rawColor("#18181b"),
          panelMuted: rawColor("#18181b9e"),
          hoverFill: rawColor("#18181b12"),
          accent: rawColor("#2563eb"),
          accentSoft: rawColor("#2563eb22"),
          windowFill: rawColor("#ffffff"),
          windowBorderActive: rawColor("#0f172a20"),
          windowBorderInactive: rawColor("#0f172a14"),
          windowSpecular: rawColor("#ffffff88"),
          shadowActive: rawColor("#0f172a4a"),
          shadowInactive: rawColor("#0f172a2b"),
          macDotInactive: rawColor("#00000022"),
          linuxBtnFill: rawColor("#18181b1a"),
          linuxBtnHover: rawColor("#18181b30"),
        }
  }

  // Linux GNOME
  return {
    barFill: dark ? rawColor("#101014eb") : rawColor("#18181ce6"),
    barBorder: rawColor("#ffffff1a"),
    barFg: rawColor("#f4f4f5"),
    barMuted: rawColor("#f4f4f5b0"),
    dockFill: dark ? rawColor("#16161cd6") : rawColor("#18181cd6"),
    dockBorder: rawColor("#ffffff22"),
    dockHighlight: rawColor("#ffffff22"),
    panelFill: dark ? rawColor("#1c1c22f2") : rawColor("#fffffff2"),
    panelBorder: dark ? rawColor("#ffffff20") : rawColor("#18181b1f"),
    panelFg: dark ? rawColor("#f4f4f5") : rawColor("#18181b"),
    panelMuted: dark ? rawColor("#f4f4f5a8") : rawColor("#18181b9e"),
    hoverFill: rawColor("#ffffff1f"),
    accent: rawColor("#e95420"),
    accentSoft: rawColor("#e954202b"),
    windowFill: dark ? rawColor("#121216") : rawColor("#ffffff"),
    windowBorderActive: dark ? rawColor("#ffffff22") : rawColor("#0f172a24"),
    windowBorderInactive: dark ? rawColor("#ffffff12") : rawColor("#0f172a14"),
    windowSpecular: dark ? rawColor("#ffffff12") : rawColor("#ffffff66"),
    shadowActive: dark ? rawColor("#000000be") : rawColor("#0f172a4d"),
    shadowInactive: dark ? rawColor("#00000082") : rawColor("#0f172a2b"),
    macDotInactive: rawColor("#ffffff36"),
    linuxBtnFill: dark ? rawColor("#80808c38") : rawColor("#18181b1a"),
    linuxBtnHover: dark ? rawColor("#80808c60") : rawColor("#18181b30"),
  }
}

export function formatOsClock(platform: DesktopPlatform, now = new Date()): string {
  const h24 = now.getHours()
  const mins = String(now.getMinutes()).padStart(2, "0")
  if (platform === "windows") return `${String(h24).padStart(2, "0")}:${mins}`
  const weekday = now.toLocaleDateString("en-US", { weekday: "short" })
  const month = now.toLocaleDateString("en-US", { month: "short" })
  const day = now.getDate()
  if (platform === "macos") {
    const suffix = h24 >= 12 ? "PM" : "AM"
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12
    return `${weekday} ${month} ${day}  ${h12}:${mins} ${suffix}`
  }
  return `${month} ${day}  ${String(h24).padStart(2, "0")}:${mins}`
}
