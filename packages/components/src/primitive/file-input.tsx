/** @jsxImportSource @sunglint/ui */
import {
  Row, createFocusHandle, createSignal, interact, splitProps,
  type Child, type DragOverEvent, type DropEffect, type DropEvent, type FocusHandle, type InteractSubscriber,
} from "@sunglint/ui"
import { useFieldContext } from "../field"
import type { FileHandle, FileInputItem, FileInputRejected } from "../file-input"
import { usePressable } from "../interact-hooks"
import {
  bindHostSemantics,
  renderPolymorphicHost,
  type InteractiveHostComponent,
  type PolymorphicPrimitiveProps,
} from "./host"
import { attachControlRegistration, type ControlHandle } from "./label"

export function normalizeAccept(accept: string | readonly string[] | undefined): string[] {
  if (!accept) return []
  const raw = typeof accept === "string" ? accept.split(",") : accept
  return raw.map(p => p.trim().toLowerCase()).filter(Boolean)
}

function matchesAccept(file: FileInputItem, patterns: readonly string[]): boolean {
  if (patterns.length === 0) return true
  const name = file.name.toLowerCase()
  const mime = (file.type ?? "").toLowerCase()
  for (let i = 0; i < patterns.length; i++) {
    const p = patterns[i]
    if (p === "*" || p === "*/*") return true
    if (p.startsWith(".")) {
      if (name.endsWith(p)) return true
    } else if (p.endsWith("/*")) {
      const prefix = p.slice(0, -1)
      if (mime.startsWith(prefix)) return true
    } else if (mime === p) {
      return true
    }
  }
  return false
}

export function fileItemKey(item: FileInputItem): string {
  return `${item.path ?? item.name}|${item.size ?? -1}|${item.type ?? ""}`
}

interface BrowserFileInputElement {
  type: string
  accept: string
  multiple: boolean
  style: { cssText: string }
  files: { readonly length: number; [index: number]: FileHandle } | null
  addEventListener(type: string, listener: () => void, options?: { once?: boolean }): void
  click(): void
  remove(): void
}

interface BrowserDocumentLike {
  body: { append(node: BrowserFileInputElement): void }
  createElement(tag: "input"): BrowserFileInputElement
}

function pickBrowserFiles(accept: string | undefined, multiple: boolean): Promise<readonly FileInputItem[] | null> {
  const doc = (globalThis as unknown as { document?: BrowserDocumentLike }).document
  if (!doc) return Promise.resolve(null)
  return new Promise(resolve => {
    const input = doc.createElement("input")
    input.type = "file"
    if (accept) input.accept = accept
    input.multiple = multiple
    input.style.cssText = "position:fixed;left:-9999px;top:-9999px;opacity:0;pointer-events:none"
    let settled = false
    const finish = (items: readonly FileInputItem[] | null) => {
      if (settled) return
      settled = true
      input.remove()
      resolve(items)
    }
    input.addEventListener("change", () => {
      const list = input.files
      if (!list || list.length === 0) {
        finish(null)
        return
      }
      const items: FileInputItem[] = []
      for (let i = 0; i < list.length; i++) {
        const f = list[i]
        items.push({ name: f.name, size: f.size, type: f.type, file: f })
      }
      finish(items)
    }, { once: true })
    input.addEventListener("cancel", () => finish(null), { once: true })
    doc.body.append(input)
    input.click()
  })
}

export interface UseFileInputOptions {
  readonly value: () => readonly FileInputItem[]
  readonly onChange?: (files: readonly FileInputItem[]) => void
  readonly onReject?: (rejected: readonly FileInputRejected[]) => void
  readonly onPick?: () => Promise<readonly FileInputItem[] | null | undefined> | readonly FileInputItem[] | null | undefined
  readonly accept?: () => string | readonly string[] | undefined
  readonly multiple?: () => boolean
  readonly maxFiles?: () => number | undefined
  readonly maxSize?: () => number | undefined
  readonly disabled?: () => boolean
}

export interface FileInputController {
  readonly files: () => readonly FileInputItem[]
  readonly dragging: () => boolean
  readonly disabled: () => boolean
  readonly multiple: () => boolean
  readonly pick: () => void
  readonly applyFiles: (incoming: readonly FileInputItem[] | null | undefined) => void
  readonly removeAt: (index: number) => void
  readonly clear: () => void
  readonly handleDragOver: (event: DragOverEvent) => DropEffect
  readonly handleDrop: (event: DropEvent) => void
  readonly dropInteract: InteractSubscriber
}

/**
 * Headless file picker & OS dropzone controller (`<input type="file">` equivalent),
 * managing `accept`, `maxSize`, `maxFiles` validation, deduplication, and Web/custom pickers.
 */
export function useFileInput(options: UseFileInputOptions): FileInputController {
  const [dragging, setDragging] = createSignal(false)

  const isDisabled = () => Boolean(options.disabled?.())
  const isMultiple = () => Boolean(options.multiple?.())
  const acceptPatterns = () => normalizeAccept(options.accept?.())
  const acceptAttr = () => {
    const list = acceptPatterns()
    return list.length > 0 ? list.join(",") : undefined
  }

  const applyFiles = (incoming: readonly FileInputItem[] | null | undefined): void => {
    if (isDisabled() || !incoming || incoming.length === 0) return
    const patterns = acceptPatterns()
    const maxSize = options.maxSize?.()
    const maxFiles = options.maxFiles?.()
    const rejected: FileInputRejected[] = []
    const accepted: FileInputItem[] = []

    for (let i = 0; i < incoming.length; i++) {
      const item = incoming[i]
      if (!matchesAccept(item, patterns)) {
        rejected.push({ file: item, reason: "type" })
        continue
      }
      if (maxSize !== undefined && item.size !== undefined && item.size > maxSize) {
        rejected.push({ file: item, reason: "size" })
        continue
      }
      accepted.push(item)
    }

    if (accepted.length > 0) {
      if (!isMultiple()) {
        options.onChange?.([accepted[0]])
      } else {
        const existing = options.value()
        const seen = new Set(existing.map(fileItemKey))
        const next = [...existing]
        for (let i = 0; i < accepted.length; i++) {
          const item = accepted[i]
          if (seen.has(fileItemKey(item))) continue
          if (maxFiles !== undefined && next.length >= maxFiles) {
            rejected.push({ file: item, reason: "count" })
            continue
          }
          seen.add(fileItemKey(item))
          next.push(item)
        }
        if (next.length !== existing.length) options.onChange?.(next)
      }
    }

    if (rejected.length > 0) options.onReject?.(rejected)
  }

  const pick = (): void => {
    if (isDisabled()) return
    const result = options.onPick ? options.onPick() : pickBrowserFiles(acceptAttr(), isMultiple())
    if (result && typeof (result as Promise<unknown>).then === "function") {
      void (result as Promise<readonly FileInputItem[] | null | undefined>).then(applyFiles)
    } else {
      applyFiles(result as readonly FileInputItem[] | null | undefined)
    }
  }

  const removeAt = (index: number): void => {
    if (isDisabled()) return
    options.onChange?.(options.value().filter((_, i) => i !== index))
  }

  const clear = (): void => {
    if (isDisabled()) return
    if (options.value().length > 0) options.onChange?.([])
  }

  const handleDragOver = (event: DragOverEvent): DropEffect => {
    if (isDisabled()) {
      setDragging(false)
      event.reject()
      return "none"
    }
    if (event.phase === "leave") {
      setDragging(false)
      return "none"
    }
    setDragging(true)
    event.accept("copy")
    return "copy"
  }

  const handleDrop = (event: DropEvent): void => {
    setDragging(false)
    if (isDisabled() || event.files.length === 0) return
    event.preventDefault()
    const dropped: FileInputItem[] = event.files.map(f => ({
      name: f.name,
      size: f.size,
      type: f.type,
      path: f.path,
      file: f,
    }))
    applyFiles(dropped)
  }

  const dropInteract: InteractSubscriber = interact((target) => [
    target.on("dragover", (ev) => { handleDragOver(ev) }),
    target.on("drop", (ev) => { handleDrop(ev) }),
  ])

  return {
    files: options.value,
    dragging,
    disabled: isDisabled,
    multiple: isMultiple,
    pick,
    applyFiles,
    removeAt,
    clear,
    handleDragOver,
    handleDrop,
    dropInteract,
  }
}

export interface PrimitiveFileInputRenderState {
  readonly files: readonly FileInputItem[]
  readonly count: number
  readonly dragging: boolean
  readonly disabled: boolean
  readonly invalid: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
  readonly pick: () => void
  readonly removeAt: (index: number) => void
  readonly clear: () => void
}

export interface PrimitiveFileInputOwnProps {
  /** Controlled list of selected files. */
  readonly value: readonly FileInputItem[]
  readonly onChange?: (files: readonly FileInputItem[]) => void
  readonly onReject?: (rejected: readonly FileInputRejected[]) => void
  readonly onPick?: () => Promise<readonly FileInputItem[] | null | undefined> | readonly FileInputItem[] | null | undefined
  readonly accept?: string | readonly string[]
  readonly multiple?: boolean
  readonly maxFiles?: number
  readonly maxSize?: number
  readonly disabled?: boolean
  readonly invalid?: boolean
  readonly ariaLabel?: string
  readonly controlRef?: ControlHandle
  /** Optional external controller returned by `useFileInput()`. */
  readonly controller?: FileInputController
}

export type PrimitiveFileInputProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveFileInputOwnProps, As, PrimitiveFileInputRenderState>

/**
 * Zero-style polymorphic file picker & OS dropzone primitive (`role="button"`, `<input type="file">` equivalent).
 * Renders directly onto `as={Row | Col | Rect | Layers}` with click/keyboard picking, OS file drag-and-drop,
 * and automatic `accept` / `maxSize` / `maxFiles` validation.
 */
export function PrimitiveFileInput<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveFileInputProps<As>,
): Child {
  const field = useFieldContext()
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "value", "onChange", "onReject", "onPick", "accept", "multiple", "maxFiles", "maxSize",
    "disabled", "invalid", "ariaLabel", "controlRef", "controller", "children",
  ])

  const focusHandle = (rest.focusRef as FocusHandle | undefined) ?? createFocusHandle()
  const isDisabled = () => Boolean(own.disabled || field?.disabled())
  const isInvalid = () => Boolean(own.invalid || field?.invalid())
  const isMultiple = () => Boolean(own.multiple)

  const ctrl = (own.controller as FileInputController | undefined) ?? useFileInput({
    value: () => (own.value as readonly FileInputItem[] | undefined) ?? [],
    onChange: next => (own.onChange as ((f: readonly FileInputItem[]) => void) | undefined)?.(next),
    onReject: rej => (own.onReject as ((r: readonly FileInputRejected[]) => void) | undefined)?.(rej),
    onPick: own.onPick as UseFileInputOptions["onPick"],
    accept: () => own.accept as string | readonly string[] | undefined,
    multiple: isMultiple,
    maxFiles: () => own.maxFiles as number | undefined,
    maxSize: () => own.maxSize as number | undefined,
    disabled: isDisabled,
  })

  const { labelCtx, labelGuard } = attachControlRegistration(
    (own.controlRef as ControlHandle | undefined) ?? field?.controlHandle,
    {
      activate: ctrl.pick,
      focus: () => focusHandle.focus(),
    },
  )

  const press = usePressable({
    disabled: isDisabled,
    invalid: isInvalid,
    onPress: ctrl.pick,
    onKeyDown: (event) => {
      if ((event.key === "Backspace" || event.key === "Delete") && ctrl.files().length > 0) {
        event.preventDefault()
        ctrl.clear()
        return true
      }
      return undefined
    },
  })

  const semantics = bindHostSemantics(
    () => ({
      role: "button",
      label: (own.ariaLabel as string | undefined) ?? labelCtx?.label() ?? field?.label() ?? (isMultiple() ? "Choose files" : "Choose file"),
      value: ctrl.files().map(f => f.name).join(", "),
      disabled: isDisabled(),
      onPress: ctrl.pick,
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveFileInputRenderState = {
    get files() { return ctrl.files() },
    get count() { return ctrl.files().length },
    get dragging() { return ctrl.dragging() },
    get disabled() { return isDisabled() },
    get invalid() { return isInvalid() },
    get focused() { return press.focused() },
    get focusVisible() { return press.focusVisible() },
    pick: ctrl.pick,
    removeAt: ctrl.removeAt,
    clear: ctrl.clear,
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    [press, ctrl.dropInteract, semantics, labelGuard],
    () => own.children,
    renderState,
    { focusRef: focusHandle },
  )
}
