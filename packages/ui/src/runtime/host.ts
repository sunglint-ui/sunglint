import type { FocusConnection, FocusTarget } from "../input/focus"
import type { TextInputHost } from "../input/text-input"
import type { EditorTextServices } from "../text/layout"
import type { Bounds } from "./views"

export interface ViewConnection {
  reposition?(): void
  dispose(): void
}

export interface ViewHost {
  readonly text: EditorTextServices
  readonly textInput?: TextInputHost
  clientBounds(): Bounds
  /** Map a local layout rectangle into host client coordinates, including presentation transforms. */
  toClientBounds?(bounds: Bounds): Bounds
  isFocused(): boolean
  registerFocus(target: FocusTarget): FocusConnection
}
