import type { CustomPassBackend } from "../render/presenter"
import type { GpuDevice } from "../render/gpu-device"
import { fallbackTheme, type Theme } from "../render/theme"
import {
  createKeyedProjection, createReactiveContext, getOwner, useReactiveContext,
  type Accessor, type Owner, type ReactiveContext, type ReadonlySignal, type Signal,
} from "./reactive"

export {
  createReactiveContext as createContext,
  useReactiveContext as useContext,
  type ReactiveContext as Context,
} from "./reactive"

/** Capture the Provider accessor so replacing its signal also moves the subscription. */
export type ScopedSignal<T> = ReadonlySignal<T> | Accessor<ReadonlySignal<T>>

export function scopedSignal<T>(context: ReactiveContext<ReadonlySignal<T>>): ScopedSignal<T> {
  const read = getOwner()?.context?.get(context.id) as Accessor<ReadonlySignal<T>> | undefined
  return read ?? context.defaultValue
}

export function readScoped<T>(source: ScopedSignal<T>): T {
  return (typeof source === "function" ? source() : source).get()
}

/** A resolved context value a host node paints with. Theme scopes are the only ones the paint tree reads. */
export interface ContextScope {
  readonly parent?: ContextScope
  readonly key: symbol
  readonly value: Signal<unknown>
}

/**
 * The theme a subtree renders with. Scenes provide their root theme here, and nested providers override both
 * `ThemeContext` reads and rendered colours (`fill`, `border`, `Text`, `canvas.resolveColor`, overlays) for their
 * subtree.
 */
export const ThemeContext = createReactiveContext<ReadonlySignal<Theme>>({ get: () => fallbackTheme })

const scopes = new WeakMap<object, ContextScope>()

/** The scope a node created under `owner` paints with, or undefined when no provider wraps it. */
export function themeScopeOf(owner: Owner | undefined = getOwner()): ContextScope | undefined {
  const read = owner?.context?.get(ThemeContext.id) as Accessor<ReadonlySignal<Theme>> | undefined
  if (!read) return undefined
  let scope = scopes.get(read)
  if (!scope) {
    scope = { key: ThemeContext.id, value: { get: read } as unknown as Signal<unknown> }
    scopes.set(read, scope)
  }
  return scope
}

/**
 * Scene-scoped GPU custom-pass host exposed to components when the active presenter supports portable
 * storage buffers and runtime-compiled WGSL custom passes (WebGPU, Metal, D3D12).
 */
export interface CustomPassHost extends CustomPassBackend {
  /** Schedule a scene presentation after writing to storage buffers or updating a custom pass config. */
  requestPresent(): void
}

const emptyHost: ReadonlySignal<CustomPassHost | undefined> = { get: () => undefined }

/**
 * Reactive context supplying the scene's `CustomPassHost` (or `undefined` in headless/CPU scenes or before a native
 * window surface attaches). Components should allocate GPU resources in an effect reading this signal and release
 * them via `onCleanup`.
 */
export const CustomPassContext = createReactiveContext<ReadonlySignal<CustomPassHost | undefined>>(emptyHost)

/** Read the scene's reactive GPU custom-pass host signal. */
export function useCustomPassHost(): ReadonlySignal<CustomPassHost | undefined> {
  return useReactiveContext(CustomPassContext)
}

const emptyDevice: ReadonlySignal<GpuDevice | undefined> = { get: () => undefined }
export const GpuDeviceContext = createReactiveContext(emptyDevice)

/** The scene's GPU device, available once a compute-capable presenter attaches. */
export function useGpuDevice(): ReadonlySignal<GpuDevice | undefined> {
  return useReactiveContext(GpuDeviceContext)
}

export const ViewportWidthContext = createReactiveContext<ReadonlySignal<number>>({ get: () => 0 })

/** @internal The logical width of the scene hosting this view. */
export function readViewportWidth(): number {
  return useReactiveContext(ViewportWidthContext).get()
}

/** Each tested boundary is shared by number, even between different compiled arrays.
 * Only the true prefix and its first false comparison can determine the selected interval. */
const atLeast = createKeyedProjection(readScoped<number>, (width, threshold: number) => width >= threshold)

export function readViewportRange(widths: readonly number[]): number {
  const source = scopedSignal(ViewportWidthContext)
  let index = 0
  while (index < widths.length && atLeast(source, widths[index])) index++
  return index
}
