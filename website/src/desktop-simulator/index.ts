export { createDesktopSimulator } from "./simulator"
export { DesktopSimulatorView, type DesktopSimulatorViewProps } from "./desktop-view"
export {
  DEFAULT_TITLE_BAR_HEIGHT, clampWindowBounds, computeWorkArea, initialWindowBounds, isPointInDragRegions,
  platformChromeMetrics, safeAreaForPlatform,
  type DesktopChromeMetrics,
} from "./safe-area"
export type {
  DesktopPlatform, DesktopSimulatorHandle, DesktopSimulatorOptions, DesktopSimulatorTelemetry,
  SimulatedAppDescriptor, SimulatedAppHost, SimulatedAppTray, SimulatedMenu, SimulatedMenuItem,
  SimulatedNotification, SimulatedTrayAppDescriptor, SimulatedTrayAppHost, SimulatorThemeMode,
} from "./types"
