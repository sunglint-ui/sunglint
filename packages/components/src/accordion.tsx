/** @jsxImportSource @sunglint/ui */
import {
  Col, Collapse, Layers, Rect, Row, Text,
  createContext, createSignal, onCleanup, untracked, useContext,
  type AnimationOptions, type Child, type ClassList, type ClassValue, type ContainerProps,
  type PaintColor, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { renderMenuChildren, type MenuChild } from "./dropdown-menu"
import { IconContext, type IconContextValue } from "./icon"
import { usePressable } from "./interact-hooks"
import { motionPresets, resolveMotion, useReducedMotion } from "./motion"
import { useAccordion, type AccordionController } from "./primitive/disclosure"

export type AccordionVariant = "default" | "bordered" | "separated"

/** Reusable `<Accordion>` container variants compiled at build time via `cva`. */
export const accordionVariants = cva("", {
  variants: {
    variant: {
      default: "",
      bordered: "surface-card rounded-lg",
      separated: "gap-2",
    },
  },
  defaultVariants: {
    variant: "default",
  },
})

/** Reusable `<AccordionItem>` container variants compiled at build time via `cva`. */
export const accordionItemVariants = cva("", {
  variants: {
    variant: {
      default: "border-b border-border",
      bordered: "border-t border-border",
      separated: "surface-card rounded-lg",
    },
    first: {
      true: "",
      false: "",
    },
  },
  compoundVariants: [
    { variant: "bordered", first: true, class: "border-t-0" },
  ],
  defaultVariants: {
    variant: "default",
    first: false,
  },
})

/** Reusable `<AccordionTrigger>` hit & surface host variants compiled at build time via `cva`. */
export const accordionTriggerVariants = cva(
  "transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-focus-ring",
  {
    variants: {
      variant: {
        default: "",
        bordered: "",
        separated: "rounded-md",
      },
      disabled: {
        true: "cursor-default",
        false: "cursor-pointer hover:bg-state-hover active:bg-state-active",
      },
    },
    defaultVariants: {
      variant: "default",
      disabled: false,
    },
  },
)

/** Reusable `<AccordionTrigger>` inner row spacing variants compiled via `cva`. */
export const accordionTriggerRowVariants = cva("items-center gap-2", {
  variants: {
    variant: {
      default: "py-3 px-1",
      bordered: "py-3 px-3.5",
      separated: "py-3 px-3.5",
    },
  },
  defaultVariants: {
    variant: "default",
  },
})

/** Reusable `<AccordionTrigger>` heading typography variants (isolated text channel) compiled via `cva`. */
export const accordionTriggerLabelVariants = cva("text-sm font-medium leading-tight", {
  variants: {
    disabled: {
      true: "text-disabled-text",
      false: "text-text",
    },
  },
  defaultVariants: {
    disabled: false,
  },
})

/** Reusable `<AccordionContent>` body spacing variants compiled via `cva`. */
export const accordionContentVariants = cva("", {
  variants: {
    variant: {
      default: "pb-3 px-1",
      bordered: "pb-3.5 px-3.5",
      separated: "pb-3.5 px-3.5",
    },
  },
  defaultVariants: {
    variant: "default",
  },
})

interface StyledAccordionContextValue {
  readonly ctrl: AccordionController
  readonly variant: () => AccordionVariant
  readonly animation: () => AnimationOptions
}

interface StyledAccordionItemContextValue {
  readonly value: () => string
  readonly open: () => boolean
  readonly disabled: () => boolean
  readonly toggle: () => void
  readonly setOpen: (wantOpen: boolean) => void
}

const StyledAccordionContext = createContext<StyledAccordionContextValue | undefined>(undefined)
const StyledAccordionItemContext = createContext<StyledAccordionItemContextValue | undefined>(undefined)

interface AccordionBaseProps {
  id?: ViewId
  /** Visual framing: `"default"` (flush dividers), `"bordered"` (grouped card), or `"separated"` (spaced cards). */
  variant?: AccordionVariant
  /** Disable every item in the accordion. */
  disabled?: boolean
  /** Height animation options forwarded to `@sunglint/ui` `<Collapse>`. */
  animation?: AnimationOptions
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  minWidth?: ContainerProps["minWidth"]
  maxWidth?: ContainerProps["maxWidth"]
  grow?: ContainerProps["grow"]
  alignSelf?: ContainerProps["alignSelf"]
  children: Child
}

export interface SingleAccordionProps extends AccordionBaseProps {
  type?: "single"
  /** Controlled expanded item value, or `undefined` when all items are collapsed. */
  value?: string | undefined
  /** Uncontrolled initial expanded item value. */
  defaultValue?: string
  /** Invoked when the expanded item changes. */
  onChange?: (value: string | undefined) => void
  /** Allow collapsing the currently open item by clicking it again. Defaults to `true`. */
  collapsible?: boolean
}

export interface MultipleAccordionProps extends AccordionBaseProps {
  type: "multiple"
  /** Controlled list of expanded item values. */
  value?: readonly string[]
  /** Uncontrolled initial list of expanded item values. */
  defaultValue?: readonly string[]
  /** Invoked when items are expanded or collapsed. */
  onChange?: (value: readonly string[]) => void
}

export type AccordionProps = SingleAccordionProps | MultipleAccordionProps

export interface AccordionItemProps {
  id?: ViewId
  /** Unique identifier for this accordion section. */
  value: string
  /** Disable this section independently. */
  disabled?: boolean
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children: Child
}

export interface AccordionTriggerProps {
  id?: ViewId
  /** Accessible name when `children` contains non-text elements. */
  ariaLabel?: string
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children?: MenuChild
}

export interface AccordionContentProps {
  id?: ViewId
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children: Child
}

/** Accessible collapsible accordion backed by `useAccordion()`, `surface-card` elevation, and `<Collapse>` motion. */
export function Accordion(props: AccordionProps): Child {
  const reduced = useReducedMotion()
  const variant = (): AccordionVariant => props.variant ?? "default"

  const ctrl = useAccordion({
    type: () => (props.type === "multiple" ? "multiple" : "single"),
    value: () => props.value,
    isValueControlled: () => "value" in props,
    defaultValue: props.defaultValue,
    onChange: next => (props.onChange as ((v: unknown) => void) | undefined)?.(next),
    collapsible: () => (props.type === "multiple" ? true : props.collapsible !== false),
    disabled: () => Boolean(props.disabled),
  })

  const animation = (): AnimationOptions =>
    props.animation ?? resolveMotion(motionPresets.collapse, reduced())

  const contextValue: StyledAccordionContextValue = {
    ctrl,
    variant,
    animation,
  }

  return (
    <StyledAccordionContext.Provider value={contextValue}>
      <Col
        id={props.id}
        width={props.width}
        minWidth={props.minWidth}
        maxWidth={props.maxWidth}
        grow={props.grow}
        alignSelf={props.alignSelf}
        clip={variant() === "bordered"}
        padding={variant() === "bordered" && !props.class ? 1 : undefined}
        class={accordionVariants({ variant: variant(), class: props.class })}
        vars={props.vars}
      >
        {props.children}
      </Col>
    </StyledAccordionContext.Provider>
  )
}

export function AccordionItem(props: AccordionItemProps): Child {
  const accordion = useContext(StyledAccordionContext)
  if (!accordion) throw new Error("AccordionItem must be rendered inside Accordion.")

  const getValue = () => props.value
  onCleanup(accordion.ctrl.registerItem(getValue))

  const isDisabled = () => Boolean(props.disabled || accordion.ctrl.disabled())
  const isOpen = () => accordion.ctrl.isOpen(props.value)
  const isFirst = () => accordion.ctrl.isFirst(props.value)
  const variant = () => accordion.variant()

  const itemContext: StyledAccordionItemContextValue = {
    value: getValue,
    open: isOpen,
    disabled: isDisabled,
    toggle: () => { if (!isDisabled()) accordion.ctrl.toggle(props.value) },
    setOpen: want => { if (!isDisabled()) accordion.ctrl.setItemOpen(props.value, want) },
  }

  return (
    <StyledAccordionItemContext.Provider value={itemContext}>
      <Col
        id={props.id}
        clip={variant() === "separated"}
        padding={variant() === "separated" && !props.class ? 1 : undefined}
        class={accordionItemVariants({
          variant: variant(),
          first: isFirst(),
          class: props.class,
        })}
        vars={props.vars}
      >
        {props.children}
      </Col>
    </StyledAccordionItemContext.Provider>
  )
}

export function AccordionTrigger(props: AccordionTriggerProps): Child {
  const accordion = useContext(StyledAccordionContext)
  const item = useContext(StyledAccordionItemContext)
  if (!accordion || !item) throw new Error("AccordionTrigger must be rendered inside AccordionItem.")

  const reduced = useReducedMotion()
  const [inferredLabel, setInferredLabel] = createSignal("")

  const isOpen = () => item.open()
  const isDisabled = () => item.disabled()
  const variant = () => accordion.variant()
  const accessibleLabel = () => props.ariaLabel ?? (inferredLabel() || item.value())

  const rovingItem = accordion.ctrl.roving.item({
    id: untracked(item.value),
    disabled: isDisabled,
  })
  const press = usePressable({
    disabled: isDisabled,
    onPress: () => item.toggle(),
  })

  const iconColor = (): PaintColor => (isDisabled() ? "disabledText" : "mutedText")
  const iconCtx: IconContextValue = {
    color: iconColor,
    size: () => "sm",
    disabled: isDisabled,
  }

  return (
    <Layers id={props.id}>
      <Rect
        sizing="matchParent"
        class={accordionTriggerVariants({
          variant: variant(),
          disabled: isDisabled(),
        })}
        accessibility={() => ({
          role: "button",
          label: accessibleLabel(),
          expanded: isOpen(),
          disabled: isDisabled(),
          onPress: () => item.toggle(),
          onExpand: want => item.setOpen(want),
        })}
        focusRef={rovingItem.focusRef}
        tabIndex={rovingItem.tabIndex()}
        interact={[press, rovingItem]}
      />

      <Row
        width="100%"
        pointerEvents="none"
        class={accordionTriggerRowVariants({
          variant: variant(),
          class: props.class,
        })}
        vars={props.vars}
      >
        <IconContext.Provider value={iconCtx}>
          <Row grow={1} minWidth={0} class="items-center gap-2">
            {() =>
              "children" in props
                ? renderMenuChildren(
                    () => props.children,
                    text => (
                      <Text
                        text={text}
                        accessibility={false}
                        class={accordionTriggerLabelVariants({
                          disabled: isDisabled(),
                          class: props.class,
                        })}
                        vars={props.vars}
                      />
                    ),
                    next => { if (untracked(inferredLabel) !== next) setInferredLabel(next) },
                  )
                : (
                  <Text
                    text={item.value()}
                    accessibility={false}
                    class={accordionTriggerLabelVariants({
                      disabled: isDisabled(),
                      class: props.class,
                    })}
                    vars={props.vars}
                  />
                )
            }
          </Row>
        </IconContext.Provider>
        <Rect
          class="size-4"
          shrink={0}
          accessibility={false}
          draw={(canvas, { width, height }) => {
            const progress = canvas.animated(
              "chev",
              isOpen() ? 1 : 0,
              resolveMotion(motionPresets.tactile, reduced()),
            )
            const angle = progress * Math.PI
            const cx = width / 2
            const cy = height / 2
            const color = isDisabled() ? "disabledText" : "mutedText"
            canvas.drawVector(0, 0, width, height, vector => {
              vector.save()
              vector.translate(cx, cy)
              vector.rotate(angle)
              vector.beginPath()
              vector.moveTo(-3.5, -1.6)
              vector.lineTo(0, 2)
              vector.lineTo(3.5, -1.6)
              vector.stroke(color, { width: 1.4, cap: "round", join: "round" })
              vector.restore()
            })
          }}
        />
      </Row>
    </Layers>
  )
}

export function AccordionContent(props: AccordionContentProps): Child {
  const accordion = useContext(StyledAccordionContext)
  const item = useContext(StyledAccordionItemContext)
  if (!accordion || !item) throw new Error("AccordionContent must be rendered inside AccordionItem.")

  return (
    <Collapse id={props.id} expanded={item.open()} animation={accordion.animation()}>
      <Col
        class={accordionContentVariants({
          variant: accordion.variant(),
          class: props.class,
        })}
        vars={props.vars}
      >
        {props.children}
      </Col>
    </Collapse>
  )
}
