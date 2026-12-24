/** @jsxImportSource @sunglint/ui */
import {
  Col, Overlay, Row, Show, Text,
  createContext, createFocusHandle, createRenderEffect, createSignal, mergeProps, onCleanup, splitProps, useContext,
  type Child, type ClassValue, type FocusHandle, type OverlayDismissReason, type OverlayPlacement,
  type OverlayProps, type PaintColor, type ViewTransitionProp,
} from "@sunglint/ui"
import { usePressable } from "../interact-hooks"
import {
  bindHostSemantics,
  renderPolymorphicHost,
  type InteractiveHostComponent,
  type PolymorphicPrimitiveProps,
  type PrimitiveHostComponent,
} from "./host"

export interface UseDialogOptions {
  readonly open?: () => boolean
  readonly isOpenControlled?: () => boolean
  readonly defaultOpen?: boolean
  readonly onOpenChange?: (open: boolean) => void
  readonly modal?: () => boolean
}

export interface DialogController {
  readonly open: () => boolean
  readonly modal: () => boolean
  readonly titleText: () => string | undefined
  readonly setTitleText: (title: string | undefined) => void
  readonly triggerFocus: FocusHandle
  readonly openDialog: () => void
  readonly closeDialog: (restoreFocus?: boolean) => void
  readonly toggleDialog: () => void
}

/**
 * Headless WAI-ARIA Dialog controller (`role="dialog"`, modal focus isolation, and focus restoration).
 */
export function useDialog(options: UseDialogOptions = {}): DialogController {
  const triggerFocus = createFocusHandle()
  const [internalOpen, setInternalOpen] = createSignal(Boolean(options.defaultOpen))
  const [titleText, setTitleText] = createSignal<string | undefined>(undefined)

  const isOpen = (): boolean => {
    const controlled = options.isOpenControlled?.() ?? false
    return controlled ? Boolean(options.open?.()) : internalOpen()
  }

  const isModal = () => (options.modal ? options.modal() : true)

  const setOpenState = (next: boolean): void => {
    if (!(options.isOpenControlled?.() ?? false)) setInternalOpen(next)
    options.onOpenChange?.(next)
  }

  const openDialog = (): void => {
    if (!isOpen()) setOpenState(true)
  }

  const closeDialog = (restoreFocus = true): void => {
    if (!isOpen()) return
    setOpenState(false)
    if (restoreFocus) triggerFocus.focus()
  }

  const toggleDialog = (): void => {
    if (isOpen()) closeDialog(true)
    else openDialog()
  }

  return {
    open: isOpen,
    modal: isModal,
    titleText,
    setTitleText,
    triggerFocus,
    openDialog,
    closeDialog,
    toggleDialog,
  }
}

const PrimitiveDialogContext = createContext<DialogController | null>(null)

export interface PrimitiveDialogProps {
  /** Controlled open state. Omit for uncontrolled mode with `defaultOpen`. */
  readonly open?: boolean
  /** Initial open state when uncontrolled. Defaults to `false`. */
  readonly defaultOpen?: boolean
  /** Invoked whenever open state changes. */
  readonly onOpenChange?: (open: boolean) => void
  /** Isolate focus and backdrop interaction while open. Defaults to `true`. */
  readonly modal?: boolean
  readonly children?: Child | ((controller: DialogController) => Child)
}

function PrimitiveDialogRoot(props: PrimitiveDialogProps): Child {
  const ctrl = useDialog({
    open: () => Boolean(props.open),
    isOpenControlled: () => props.open !== undefined,
    defaultOpen: props.defaultOpen,
    onOpenChange: next => props.onOpenChange?.(next),
    modal: () => props.modal ?? true,
  })

  return (
    <PrimitiveDialogContext.Provider value={ctrl}>
      {(() => {
        const raw = props.children
        return typeof raw === "function" ? raw(ctrl) : raw
      })()}
    </PrimitiveDialogContext.Provider>
  )
}

export interface PrimitiveDialogTriggerRenderState {
  readonly open: boolean
  readonly hovered: boolean
  readonly pressed: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
  readonly disabled: boolean
}

export interface PrimitiveDialogTriggerOwnProps {
  readonly ariaLabel?: string
  readonly disabled?: boolean
}

export type PrimitiveDialogTriggerProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveDialogTriggerOwnProps, As, PrimitiveDialogTriggerRenderState>

/** Button trigger opening `<Primitive.Dialog>` and receiving restored focus on close. */
export function PrimitiveDialogTrigger<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveDialogTriggerProps<As>,
): Child {
  const ctx = useContext(PrimitiveDialogContext)
  if (!ctx) throw new Error("<Primitive.Dialog.Trigger> must be rendered inside <Primitive.Dialog>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "ariaLabel", "disabled", "children",
  ])

  const isDisabled = () => Boolean(own.disabled)
  const press = usePressable({
    disabled: isDisabled,
    onPress: () => ctx.openDialog(),
  })

  const semantics = bindHostSemantics(
    () => ({
      role: "button",
      label: (own.ariaLabel as string | undefined) ?? "Open dialog",
      expanded: ctx.open(),
      disabled: isDisabled(),
      onPress: () => ctx.openDialog(),
      onExpand: expanded => (expanded ? ctx.openDialog() : ctx.closeDialog(true)),
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveDialogTriggerRenderState = {
    get open() { return ctx.open() },
    get hovered() { return press.hovered() },
    get pressed() { return press.pressed() },
    get focused() { return press.focused() },
    get focusVisible() { return press.focusVisible() },
    get disabled() { return isDisabled() },
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    [press, semantics],
    () => own.children,
    renderState,
    { focusRef: (rest.focusRef as FocusHandle | undefined) ?? ctx.triggerFocus },
  )
}

export interface PrimitiveDialogContentRenderState {
  readonly open: boolean
  readonly close: (restoreFocus?: boolean) => void
}

export interface PrimitiveDialogContentOwnProps {
  readonly placement?: OverlayPlacement | (() => OverlayPlacement)
  readonly width?: number
  readonly maxHeight?: number
  readonly margin?: number
  readonly backdrop?: PaintColor
  readonly backdropClass?: ClassValue
  readonly clipToContent?: boolean
  readonly dismissOnBackdrop?: boolean
  readonly dismissOnEscape?: boolean
  readonly transition?: ViewTransitionProp
  readonly onDismiss?: (reason: OverlayDismissReason) => void
  readonly overlayClass?: ClassValue
  readonly style?: OverlayProps["style"]
  /** Accessible dialog name (`role="dialog"`). Falls back to `<Primitive.Dialog.Title>` text or `"Dialog"`. */
  readonly ariaLabel?: string
}

export type PrimitiveDialogContentProps<As extends InteractiveHostComponent = typeof Col> =
  PolymorphicPrimitiveProps<PrimitiveDialogContentOwnProps, As, PrimitiveDialogContentRenderState>

/**
 * Zero-style modal/non-modal `<Overlay>` dialog surface publishing `role="dialog"`.
 * Automatically owns all descendant accessibility nodes via cross-node `parentId`.
 */
export function PrimitiveDialogContent<As extends InteractiveHostComponent = typeof Col>(
  props: PrimitiveDialogContentProps<As>,
): Child {
  const ctx = useContext(PrimitiveDialogContext)
  if (!ctx) throw new Error("<Primitive.Dialog.Content> must be rendered inside <Primitive.Dialog>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "placement", "width", "maxHeight", "margin", "backdrop", "backdropClass",
    "clipToContent", "dismissOnBackdrop", "dismissOnEscape", "transition",
    "onDismiss", "overlayClass", "style", "ariaLabel", "children",
  ])

  const semantics = bindHostSemantics(() => ({
    role: "dialog",
    label: (own.ariaLabel as string | undefined) ?? ctx.titleText() ?? "Dialog",
  }))

  const renderState: PrimitiveDialogContentRenderState = {
    get open() { return ctx.open() },
    close: ctx.closeDialog,
  }

  return (
    <Overlay
      open={ctx.open()}
      modal={ctx.modal()}
      placement={(own.placement as OverlayPlacement | (() => OverlayPlacement) | undefined) ?? { kind: "center" }}
      width={own.width as number | undefined}
      maxHeight={own.maxHeight as number | undefined}
      margin={own.margin as number | undefined}
      backdrop={own.backdrop as PaintColor | undefined}
      backdropClass={own.backdropClass as ClassValue}
      clipToContent={own.clipToContent as boolean | undefined}
      dismissOnBackdrop={own.dismissOnBackdrop !== false}
      dismissOnEscape={own.dismissOnEscape !== false}
      class={own.overlayClass as ClassValue}
      style={own.style as OverlayProps["style"]}
      transition={own.transition as ViewTransitionProp | undefined}
      onDismiss={(reason) => {
        ctx.closeDialog(true)
        ;(own.onDismiss as ((r: OverlayDismissReason) => void) | undefined)?.(reason)
      }}
    >
      <Show when={ctx.open()}>
        {renderPolymorphicHost(
          own.as as InteractiveHostComponent | undefined,
          Col,
          rest,
          semantics,
          () => own.children,
          renderState,
          { width: "100%" },
        )}
      </Show>
    </Overlay>
  )
}

export interface PrimitiveDialogTitleOwnProps {
  /** Heading text (also published as the owning dialog's default accessible name). */
  readonly text?: string
  /** Heading level (1–6). Defaults to `2`. */
  readonly level?: 1 | 2 | 3 | 4 | 5 | 6
  readonly ariaLabel?: string
}

export type PrimitiveDialogTitleProps<As extends PrimitiveHostComponent = typeof Text> =
  PolymorphicPrimitiveProps<PrimitiveDialogTitleOwnProps, As>

/** Dialog heading (`role="heading"`, default `level={2}`) that auto-labels `<Primitive.Dialog.Content>`. */
export function PrimitiveDialogTitle<As extends PrimitiveHostComponent = typeof Text>(
  props: PrimitiveDialogTitleProps<As>,
): Child {
  const ctx = useContext(PrimitiveDialogContext)
  if (!ctx) throw new Error("<Primitive.Dialog.Title> must be rendered inside <Primitive.Dialog>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "text", "level", "ariaLabel", "children",
  ])

  const labelText = () => (own.ariaLabel as string | undefined) ?? (own.text as string | undefined) ?? ""
  const level = () => (own.level as 1 | 2 | 3 | 4 | 5 | 6 | undefined) ?? 2

  createRenderEffect(() => {
    const next = labelText().trim()
    ctx.setTitleText(next || undefined)
  })
  onCleanup(() => ctx.setTitleText(undefined))

  const asComp = (own.as as PrimitiveHostComponent | undefined) ?? Text
  if (asComp === Text) {
    return Text(
      mergeProps(rest, {
        get text() { return (own.text as string | undefined) ?? "" },
        accessibility: () => ({
          role: "heading" as const,
          level: level(),
          label: labelText(),
        }),
      }) as any,
    )
  }

  const semantics = bindHostSemantics(() => ({
    role: "heading",
    level: level(),
    label: labelText(),
  }))

  return renderPolymorphicHost(
    asComp,
    Row,
    rest,
    semantics,
    () => own.children,
  )
}

export interface PrimitiveDialogDescriptionOwnProps {
  readonly text?: string
  readonly ariaLabel?: string
}

export type PrimitiveDialogDescriptionProps<As extends PrimitiveHostComponent = typeof Text> =
  PolymorphicPrimitiveProps<PrimitiveDialogDescriptionOwnProps, As>

/** Dialog description text (`role="text"`). */
export function PrimitiveDialogDescription<As extends PrimitiveHostComponent = typeof Text>(
  props: PrimitiveDialogDescriptionProps<As>,
): Child {
  const ctx = useContext(PrimitiveDialogContext)
  if (!ctx) throw new Error("<Primitive.Dialog.Description> must be rendered inside <Primitive.Dialog>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "text", "ariaLabel", "children",
  ])

  const asComp = (own.as as PrimitiveHostComponent | undefined) ?? Text
  if (asComp === Text) {
    return Text(
      mergeProps(rest, {
        get text() { return (own.text as string | undefined) ?? "" },
        accessibility: () => ({
          role: "text" as const,
          label: (own.ariaLabel as string | undefined) ?? (own.text as string | undefined) ?? "",
        }),
      }) as any,
    )
  }

  const semantics = bindHostSemantics(() => ({
    role: "text",
    label: (own.ariaLabel as string | undefined) ?? (own.text as string | undefined) ?? "",
  }))

  return renderPolymorphicHost(
    asComp,
    Row,
    rest,
    semantics,
    () => own.children,
  )
}

export interface PrimitiveDialogCloseRenderState {
  readonly hovered: boolean
  readonly pressed: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
  readonly disabled: boolean
}

export interface PrimitiveDialogCloseOwnProps {
  readonly ariaLabel?: string
  readonly disabled?: boolean
  readonly onPress?: () => void
}

export type PrimitiveDialogCloseProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveDialogCloseOwnProps, As, PrimitiveDialogCloseRenderState>

/** Button closing `<Primitive.Dialog>` and restoring focus to `<Primitive.Dialog.Trigger>`. */
export function PrimitiveDialogClose<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveDialogCloseProps<As>,
): Child {
  const ctx = useContext(PrimitiveDialogContext)
  if (!ctx) throw new Error("<Primitive.Dialog.Close> must be rendered inside <Primitive.Dialog>.")

  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "ariaLabel", "disabled", "onPress", "children",
  ])

  const isDisabled = () => Boolean(own.disabled)
  const activate = (): void => {
    if (isDisabled()) return
    ;(own.onPress as (() => void) | undefined)?.()
    ctx.closeDialog(true)
  }

  const press = usePressable({
    disabled: isDisabled,
    onPress: activate,
  })

  const semantics = bindHostSemantics(
    () => ({
      role: "button",
      label: (own.ariaLabel as string | undefined) ?? "Close",
      disabled: isDisabled(),
      onPress: activate,
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveDialogCloseRenderState = {
    get hovered() { return press.hovered() },
    get pressed() { return press.pressed() },
    get focused() { return press.focused() },
    get focusVisible() { return press.focusVisible() },
    get disabled() { return isDisabled() },
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    [press, semantics],
    () => own.children,
    renderState,
  )
}

export const PrimitiveDialog = Object.assign(PrimitiveDialogRoot, {
  Trigger: PrimitiveDialogTrigger,
  Content: PrimitiveDialogContent,
  Title: PrimitiveDialogTitle,
  Description: PrimitiveDialogDescription,
  Close: PrimitiveDialogClose,
})
