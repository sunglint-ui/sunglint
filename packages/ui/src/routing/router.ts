import { signal, type Accessor, type ReadonlySignal, type Signal } from "../runtime/reactive"
import { Show } from "../runtime/fine-tree"
import type { BranchTransition, TransitionMode } from "../runtime/transition"
import type { Child } from "../runtime/views"

export interface RouteViewProps<Path extends string> {
  router: Router<Path>
  mode?: TransitionMode
  /** Receives `(fromPath, toPath)` so transitions can vary by navigation direction. */
  transition?: BranchTransition<Path | undefined, Path>
}

export interface RouterOptions<Path extends string> {
  initial: Path
  routes: Readonly<Record<Path, () => Child>>
}

export interface RouteHistory {
  read(): string
  /** Updates the location synchronously. */
  write(path: string, replace: boolean): void
  listen(onChange: () => void): () => void
}

export class Router<Path extends string> {
  readonly path: ReadonlySignal<Path>
  private readonly current: Signal<Path>
  private readonly pages: ReadonlyMap<Path, () => Child>
  private readonly initial: Path
  private binding?: { source: RouteHistory; sync(): void }

  constructor({ initial, routes }: RouterOptions<Path>) {
    this.pages = new Map(Object.entries(routes) as [Path, () => Child][])
    for (const path of this.pages.keys()) {
      if (!path.startsWith("/") || /[?#]/.test(path)) {
        throw new RangeError(`Invalid route path "${path}".`)
      }
    }
    if (!this.pages.has(initial)) throw new RangeError(`Initial route "${initial}" is not registered.`)
    this.initial = initial
    this.path = this.current = signal(initial)
  }

  navigate(path: string): boolean {
    return this.go(path, false)
  }

  replace(path: string): boolean {
    return this.go(path, true)
  }

  connect(source: RouteHistory): () => void {
    if (this.binding) throw new Error("This router already has a history source.")
    const sync = (): void => {
      if (this.binding !== binding) return
      const path = this.resolve(source.read())
      if (path !== undefined) {
        this.current.set(path)
        return
      }
      source.write(this.initial, true)
      if (this.binding === binding) this.current.set(this.resolve(source.read()) ?? this.initial)
    }
    const binding = { source, sync }
    this.binding = binding
    let stop: (() => void) | undefined
    try {
      stop = source.listen(sync)
      sync()
    } catch (error) {
      if (this.binding === binding) this.binding = undefined
      stop?.()
      throw error
    }
    return () => {
      if (this.binding !== binding) return
      this.binding = undefined
      stop()
    }
  }

  /** The page for the current path, mounted once per navigation under its own owner. */
  render(options?: Pick<RouteViewProps<Path>, "mode" | "transition">): Child {
    const pages = this.pages
    const path = this.path
    return Show({
      get when() { return path.get() },
      keyed: true,
      get mode() { return options?.mode },
      get transition() {
        return options?.transition as BranchTransition<Path | undefined | null | false, Path | undefined | null | false> | undefined
      },
      children: (current: Accessor<Path>) => pages.get(current())!(),
    })
  }

  private resolve(path: string): Path | undefined {
    return this.pages.has(path as Path) ? path as Path : undefined
  }

  private go(location: string, replace: boolean): boolean {
    const path = this.resolve(location)
    if (path === undefined) return false
    const binding = this.binding
    if (binding) {
      if (binding.source.read() !== path) binding.source.write(path, replace)
      binding.sync()
    } else {
      this.current.set(path)
    }
    return true
  }
}

export function createRouter<Path extends string>(options: RouterOptions<Path>): Router<Path> {
  return new Router(options)
}

export function RouteView<Path extends string>(props: RouteViewProps<Path>): Child {
  return props.router.render(props)
}
