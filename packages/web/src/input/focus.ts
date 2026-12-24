import type { ShortcutSource } from "@sunglint/ui"
import { SceneFocus, dispatchShortcuts, type FocusInteraction } from "@sunglint/ui/host"

interface CanvasSurface {
  textInput?: HTMLTextAreaElement
}

function surfaceIsFocused(canvas: HTMLCanvasElement, surface: CanvasSurface): boolean {
  return canvas.matches(":focus") || surface.textInput?.matches(":focus") === true
}

export class CanvasFocus extends SceneFocus {
  private readonly listeners = new AbortController()
  private readonly addedTabIndex: boolean
  private readonly clearedOutline: boolean
  private readonly canvasSurface: CanvasSurface
  private textListeners?: AbortController
  private previousTabIndex?: string | null
  private movingFocus = false

  constructor(
    private readonly canvas: HTMLCanvasElement,
    interaction: FocusInteraction,
    private readonly fail: (error: unknown) => void,
    shortcuts?: ShortcutSource,
  ) {
    const platform = canvas.ownerDocument.defaultView?.navigator?.platform ?? ""
    const primary = /^(Mac|iPhone|iPad|iPod)/.test(platform) ? "meta" : "ctrl"
    const surface: CanvasSurface = {}
    super({
      isFocused: () => surfaceIsFocused(canvas, surface),
      focus: () => (surface.textInput ?? canvas).focus({ preventScroll: true }),
      blur: () => (surface.textInput ?? canvas).blur(),
    }, interaction,
    shortcuts && (context => { dispatchShortcuts(shortcuts, context, primary, fail) }))
    this.canvasSurface = surface
    this.addedTabIndex = !canvas.hasAttribute("tabindex")
    if (this.addedTabIndex) canvas.tabIndex = 0
    // Sunglint renders keyboard focus rings inside the scene; suppress the browser's default canvas focus outline.
    this.clearedOutline = Boolean(canvas.style && !canvas.style.outline)
    if (this.clearedOutline) canvas.style.outline = "none"
    this.listen(canvas, this.listeners.signal)
    canvas.ownerDocument.addEventListener("copy", this.onCopy, { signal: this.listeners.signal })
  }

  hasSurfaceFocus(): boolean {
    return surfaceIsFocused(this.canvas, this.canvasSurface)
  }

  setTextInput(input?: HTMLTextAreaElement): void {
    const previous = this.canvasSurface.textInput
    const focused = this.hasSurfaceFocus()
    if (previous === input && (!input || input.matches(":focus") || !focused)) return

    this.movingFocus = true
    try {
      if (previous !== input) {
        this.textListeners?.abort()
        this.canvasSurface.textInput = input
        if (input) {
          if (!previous) this.previousTabIndex = this.canvas.getAttribute("tabindex")
          // Keep the native input next to the canvas so Tab can reach the surrounding document.
          this.canvas.after(input)
          this.canvas.tabIndex = -1
          this.textListeners = new AbortController()
          this.listen(input, this.textListeners.signal)
        } else {
          this.textListeners = undefined
          if (this.canvas.getAttribute("tabindex") === "-1") {
            if (this.previousTabIndex == null) this.canvas.removeAttribute("tabindex")
            else this.canvas.setAttribute("tabindex", this.previousTabIndex)
          }
          this.previousTabIndex = undefined
        }
      }
      if (focused) (input ?? this.canvas).focus({ preventScroll: true })
    } finally {
      if (previous !== input) previous?.remove()
      this.movingFocus = false
    }
  }

  clearTextInput(input: HTMLTextAreaElement): void {
    if (this.canvasSurface.textInput === input) this.setTextInput()
  }

  override dispose(): void {
    this.listeners.abort()
    try { super.dispose() } finally { this.setTextInput() }
    if (this.addedTabIndex && this.canvas.getAttribute("tabindex") === "0") this.canvas.removeAttribute("tabindex")
    if (this.clearedOutline && this.canvas.style?.outline === "none") this.canvas.style.outline = ""
  }

  private listen(element: HTMLElement, signal: AbortSignal): void {
    const options = { signal }
    element.addEventListener("focus", this.onFocus, options)
    element.addEventListener("blur", this.onBlur, options)
    element.addEventListener("keydown", this.onKeyDown, options)
    element.addEventListener("keyup", this.onKeyUp, options)
  }

  private readonly onFocus = (event: FocusEvent): void => {
    if (this.movingFocus) return
    const previous = event.relatedTarget
    const reverse = previous instanceof Element &&
      Boolean(this.canvas.compareDocumentPosition(previous) & Node.DOCUMENT_POSITION_FOLLOWING)
    this.surfaceFocused(reverse)
  }

  private readonly onBlur = (event: FocusEvent): void => {
    if (this.movingFocus || event.relatedTarget === this.canvas || event.relatedTarget === this.canvasSurface.textInput) return
    try {
      // Let the browser finish composition before detaching the text input.
      this.surfaceBlur(callback => { setTimeout(callback, 0) })
    } catch (error) {
      this.fail(error)
    }
  }

  private readonly onCopy = (event: ClipboardEvent): void => {
    if (event.defaultPrevented || !event.clipboardData) return
    try {
      const text = this.copyText()
      if (text !== undefined) {
        event.clipboardData.setData("text/plain", text)
        event.preventDefault()
      }
    } catch (error) {
      this.fail(error)
    }
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.keyCode === 229) return
    try {
      this.keyDown(event)
    } catch (error) {
      this.fail(error)
    }
  }

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    if (event.keyCode === 229) return
    try {
      this.keyUp(event)
    } catch (error) {
      this.fail(error)
    }
  }
}
