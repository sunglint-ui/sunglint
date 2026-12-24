/** @jsxImportSource @sunglint/ui */
import {
  Rect, Row, createContext, createEffect, createFocusHandle, createRovingFocus,
  mergeProps, splitProps, untracked, useContext,
  type Child, type FocusHandle, type PointerInputEvent, type RovingFocusController,
} from "@sunglint/ui"
import { useFieldContext } from "../field"
import { usePressable, useTrack, type TrackBinding } from "../interact-hooks"
import {
  bindHostSemantics,
  renderPolymorphicHost,
  type InteractiveHostComponent,
  type PolymorphicPrimitiveProps,
} from "./host"
import { attachControlRegistration, type ControlHandle } from "./label"

export type PrimitiveCheckboxValue = boolean | "indeterminate"

export interface PrimitiveCheckboxRenderState {
  readonly checked: boolean
  readonly indeterminate: boolean
  readonly state: PrimitiveCheckboxValue
  readonly disabled: boolean
  readonly invalid: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
}

export interface PrimitiveCheckboxOwnProps {
  /** Controlled checked state (`true`, `false`, or `"indeterminate"`). */
  readonly checked: PrimitiveCheckboxValue
  /** Called with the next boolean value on toggle (`"indeterminate"` toggles to `true`). */
  readonly onChange?: (checked: boolean) => void
  readonly ariaLabel?: string
  readonly disabled?: boolean
  readonly invalid?: boolean
  readonly controlRef?: ControlHandle
}

export type PrimitiveCheckboxProps<As extends InteractiveHostComponent = typeof Row> =
  PolymorphicPrimitiveProps<PrimitiveCheckboxOwnProps, As, PrimitiveCheckboxRenderState>

/** Headless semantic checkbox primitive (`role="checkbox"`, supports `"indeterminate"`). */
export function PrimitiveCheckbox<As extends InteractiveHostComponent = typeof Row>(
  props: PrimitiveCheckboxProps<As>,
): Child {
  const field = useFieldContext()
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "checked", "onChange", "ariaLabel", "disabled", "invalid", "controlRef", "children",
  ])

  const focusHandle = (rest.focusRef as FocusHandle | undefined) ?? createFocusHandle()
  const stateVal = (): PrimitiveCheckboxValue => own.checked as PrimitiveCheckboxValue
  const isChecked = () => stateVal() === true
  const isIndeterminate = () => stateVal() === "indeterminate"
  const isDisabled = () => Boolean(own.disabled || field?.disabled())
  const isInvalid = () => Boolean(own.invalid || field?.invalid())

  const toggle = (): void => {
    if (isDisabled()) return
    ;(own.onChange as ((next: boolean) => void) | undefined)?.(stateVal() === true ? false : true)
  }

  const { labelCtx, labelGuard } = attachControlRegistration(
    (own.controlRef as ControlHandle | undefined) ?? field?.controlHandle,
    {
      activate: toggle,
      focus: () => focusHandle.focus(),
    },
  )

  const press = usePressable({
    disabled: isDisabled,
    invalid: isInvalid,
    onPress: toggle,
  })

  const semantics = bindHostSemantics(
    () => ({
      role: "checkbox",
      label: (own.ariaLabel as string | undefined) ?? labelCtx?.label() ?? field?.label() ?? "",
      checked: isIndeterminate() ? "mixed" : isChecked(),
      disabled: isDisabled(),
      onPress: toggle,
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveCheckboxRenderState = {
    get checked() { return isChecked() },
    get indeterminate() { return isIndeterminate() },
    get state() { return stateVal() },
    get disabled() { return isDisabled() },
    get invalid() { return isInvalid() },
    get focused() { return press.focused() },
    get focusVisible() { return press.focusVisible() },
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    [press, semantics, labelGuard],
    () => own.children,
    renderState,
    { focusRef: focusHandle },
  )
}

export interface PrimitiveSwitchRenderState {
  readonly checked: boolean
  readonly pressed: boolean
  readonly dragging: boolean
  readonly progress: number
  readonly disabled: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
  readonly track: TrackBinding
}

export interface PrimitiveSwitchOwnProps {
  /** Controlled on/off state. */
  readonly checked: boolean
  /** Invoked with the next boolean state on toggle or drag release. */
  readonly onChange?: (checked: boolean) => void
  readonly ariaLabel?: string
  readonly disabled?: boolean
  readonly controlRef?: ControlHandle
  /** Optional custom pointer-to-fraction mapper for drag scrubbing. */
  readonly getFraction?: (event: PointerInputEvent) => number
}

export type PrimitiveSwitchProps<As extends InteractiveHostComponent = typeof Rect> =
  PolymorphicPrimitiveProps<PrimitiveSwitchOwnProps, As, PrimitiveSwitchRenderState>

/**
 * Headless semantic switch primitive (`role="switch"`).
 * Supports click, `Enter`/`Space`, and horizontal drag scrubbing via `useTrack`.
 */
export function PrimitiveSwitch<As extends InteractiveHostComponent = typeof Rect>(
  props: PrimitiveSwitchProps<As>,
): Child {
  const field = useFieldContext()
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "checked", "onChange", "ariaLabel", "disabled", "controlRef", "getFraction", "children",
  ])

  const focusHandle = (rest.focusRef as FocusHandle | undefined) ?? createFocusHandle()
  const isChecked = () => Boolean(own.checked)
  const isDisabled = () => Boolean(own.disabled || field?.disabled())

  const emitNext = (next: boolean): void => {
    if (isDisabled()) return
    if (next !== isChecked()) {
      ;(own.onChange as ((v: boolean) => void) | undefined)?.(next)
    }
  }

  const track = useTrack({
    mode: "stops",
    stops: 2,
    value: untracked(() => (isChecked() ? 1 : 0)),
    disabledAccessor: isDisabled,
    getFraction: own.getFraction as ((e: PointerInputEvent) => number) | undefined,
    onChange: (_v, p) => emitNext(p >= 0.5),
  })

  createEffect(() => {
    const target = isChecked() ? 1 : 0
    if (Math.abs(track.progress() - target) > 1e-4 && !track.dragging()) {
      track.setValue(target)
    }
  })

  const toggle = (): void => {
    if (isDisabled()) return
    track.toggle()
  }

  const { labelCtx, labelGuard } = attachControlRegistration(
    (own.controlRef as ControlHandle | undefined) ?? field?.controlHandle,
    {
      activate: toggle,
      focus: () => focusHandle.focus(),
    },
  )

  const semantics = bindHostSemantics(
    () => ({
      role: "switch",
      label: (own.ariaLabel as string | undefined) ?? labelCtx?.label() ?? field?.label() ?? "",
      checked: isChecked(),
      disabled: isDisabled(),
      onPress: toggle,
    }),
    () => (isDisabled() ? "default" : track.dragging() ? "grabbing" : "pointer"),
  )

  const renderState: PrimitiveSwitchRenderState = {
    get checked() { return isChecked() },
    get pressed() { return track.pressed() },
    get dragging() { return track.dragging() },
    get progress() { return track.progress() },
    get disabled() { return isDisabled() },
    get focused() { return track.focused() },
    get focusVisible() { return track.focusVisible() },
    track,
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Rect,
    rest,
    [track, semantics, labelGuard],
    () => own.children,
    renderState,
    { focusRef: focusHandle },
  )
}

export interface RadioGroupContextValue<T extends string = string> {
  readonly value: () => T | undefined
  readonly disabled: () => boolean
  readonly invalid: () => boolean
  readonly roving: RovingFocusController
  select(next: T): void
}

const RadioGroupContext = createContext<RadioGroupContextValue<any> | undefined>(undefined)

/** Read the enclosing `<Primitive.RadioGroup>` controller context (returns `undefined` when standalone). */
export function useRadioGroup<T extends string = string>(): RadioGroupContextValue<T> | undefined {
  return useContext(RadioGroupContext) as RadioGroupContextValue<T> | undefined
}

export type PrimitiveRadioOrientation = "horizontal" | "vertical" | "both"

export interface PrimitiveRadioGroupOwnProps<T extends string = string> {
  /** Controlled selected value. */
  readonly value: T | undefined
  /** Invoked when selection changes via click, keyboard activation, or arrow-key navigation. */
  readonly onChange?: (value: T) => void
  /** Disable all radio items in the group. */
  readonly disabled?: boolean
  /** Mark all radio items in the group invalid. */
  readonly invalid?: boolean
  /** Arrow-key roving orientation (`"both"` by default so Left/Right and Up/Down all step linearly). */
  readonly orientation?: PrimitiveRadioOrientation
  /** Wrap around from last item to first item on arrow keys (default `true`). */
  readonly loop?: boolean
  /** Accessible name for the radio group container (`role="radiogroup"` when `as` is provided). */
  readonly ariaLabel?: string
  /** Optional container component (e.g. `as={Col}` or `as={Row}`). Omit for a zero-node Context Provider. */
  readonly as?: InteractiveHostComponent
  readonly children?: Child
}

export type PrimitiveRadioGroupProps<
  T extends string = string,
  As extends InteractiveHostComponent | undefined = undefined,
> = As extends InteractiveHostComponent
  ? PolymorphicPrimitiveProps<Omit<PrimitiveRadioGroupOwnProps<T>, "as" | "children">, As>
  : PrimitiveRadioGroupOwnProps<T>

/**
 * Headless radio group primitive providing single-choice state and circular arrow-key roving focus.
 * Omit `as` for a zero-node Context Provider, or pass `as={Col}` / `as={Row}` to render a single host container.
 */
export function PrimitiveRadioGroup<
  T extends string = string,
  As extends InteractiveHostComponent | undefined = undefined,
>(props: PrimitiveRadioGroupProps<T, As>): Child {
  const field = useFieldContext()
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "value", "onChange", "disabled", "invalid", "orientation", "loop", "ariaLabel", "children",
  ])

  const isDisabled = () => Boolean(own.disabled || field?.disabled())
  const isInvalid = () => Boolean(own.invalid || field?.invalid())
  const currentValue = () => own.value as T | undefined
  let syncingControlled = false

  const select = (next: T): void => {
    if (isDisabled()) return
    roving.setActiveId(next)
    if (currentValue() !== next) {
      ;(own.onChange as ((v: T) => void) | undefined)?.(next)
    }
  }

  const orient = (own.orientation as PrimitiveRadioOrientation | undefined) ?? "both"
  const roving = createRovingFocus({
    orientation: orient === "both" ? "grid" : orient,
    columns: orient === "both" ? 1 : undefined,
    loop: own.loop !== false,
    initialActiveId: untracked(currentValue),
    onActiveChange: (id) => {
      if (syncingControlled) return
      select(id as T)
    },
  })

  createEffect(() => {
    const v = currentValue()
    if (v !== undefined) {
      syncingControlled = true
      try {
        roving.setActiveId(v)
      } finally {
        syncingControlled = false
      }
    }
  })

  const ctx: RadioGroupContextValue<T> = {
    value: currentValue,
    disabled: isDisabled,
    invalid: isInvalid,
    roving,
    select,
  }

  const asComp = own.as as InteractiveHostComponent | undefined
  if (!asComp) {
    return (
      <RadioGroupContext.Provider value={ctx}>
        {own.children as Child}
      </RadioGroupContext.Provider>
    )
  }

  const semantics = bindHostSemantics(() => ({
    role: "radiogroup",
    label: (own.ariaLabel as string | undefined) ?? field?.label() ?? "Radio group",
    disabled: isDisabled(),
  }))
  return (
    <RadioGroupContext.Provider value={ctx}>
      {renderPolymorphicHost(asComp, asComp, rest, semantics, () => own.children)}
    </RadioGroupContext.Provider>
  )
}

export interface PrimitiveRadioRenderState {
  readonly checked: boolean
  readonly disabled: boolean
  readonly invalid: boolean
  readonly focused: boolean
  readonly focusVisible: boolean
}

export interface PrimitiveRadioOwnProps<T extends string = string> {
  /** Unique value represented by this radio option inside `<Primitive.RadioGroup>`. */
  readonly value: T
  readonly ariaLabel?: string
  readonly disabled?: boolean
  readonly controlRef?: ControlHandle
}

export type PrimitiveRadioProps<
  T extends string = string,
  As extends InteractiveHostComponent = typeof Row,
> = PolymorphicPrimitiveProps<PrimitiveRadioOwnProps<T>, As, PrimitiveRadioRenderState>

/** Headless semantic radio item (`role="radio"`) bound to the enclosing `<Primitive.RadioGroup>`. */
export function PrimitiveRadio<
  T extends string = string,
  As extends InteractiveHostComponent = typeof Row,
>(props: PrimitiveRadioProps<T, As>): Child {
  const group = useContext(RadioGroupContext)
  if (!group) {
    throw new Error("<Primitive.Radio> must be rendered inside <Primitive.RadioGroup>.")
  }
  const [own, rest] = splitProps(props as Record<string, unknown>, [
    "as", "value", "ariaLabel", "disabled", "controlRef", "children",
  ])

  const itemValue = () => own.value as T
  const isDisabled = () => Boolean(own.disabled || group.disabled())
  const isChecked = () => group.value() === itemValue()

  const select = (): void => {
    if (isDisabled()) return
    group.select(itemValue())
  }

  const rovingItem = group.roving.item({
    id: untracked(itemValue),
    disabled: isDisabled,
  })

  const { labelCtx, labelGuard } = attachControlRegistration(own.controlRef as ControlHandle | undefined, {
    activate: select,
    focus: () => rovingItem.focus(),
  })

  const press = usePressable({
    disabled: isDisabled,
    onPress: select,
  })

  const semantics = bindHostSemantics(
    () => ({
      role: "radio",
      label: (own.ariaLabel as string | undefined) ?? labelCtx?.label() ?? String(itemValue()),
      checked: isChecked(),
      disabled: isDisabled(),
      onPress: select,
    }),
    () => (isDisabled() ? "default" : "pointer"),
  )

  const renderState: PrimitiveRadioRenderState = {
    get checked() { return isChecked() },
    get disabled() { return isDisabled() },
    get invalid() { return group.invalid() },
    get focused() { return press.focused() },
    get focusVisible() { return press.focusVisible() },
  }

  return renderPolymorphicHost(
    own.as as InteractiveHostComponent | undefined,
    Row,
    rest,
    [press, rovingItem, semantics, labelGuard],
    () => own.children,
    renderState,
    {
      get tabIndex() { return rovingItem.tabIndex() },
      ...(rest.focusRef === undefined ? { focusRef: rovingItem.focusRef } : {}),
    },
  )
}
