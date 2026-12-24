/** @jsxImportSource @sunglint/ui */
import {
  Row, Text, createSignal, untracked,
  type Child, type ClassList, type ClassValue, type ContainerProps, type PaintColor, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cn, cva, resolveClassProps } from "@sunglint/tailwind"
import { IconContext, type IconContextValue } from "./icon"
import { PrimitiveButton } from "./primitive/button"
import type { ControlHandle } from "./primitive/label"

export type ButtonVariant = "default" | "secondary" | "outline" | "ghost" | "destructive" | "link" | "unstyled"
export type ButtonSize = "sm" | "md" | "lg" | "icon" | "icon-sm"

/** Reusable shadcn/ui-compatible button class variants compiled at build time via `cva`. */
export const buttonVariants = cva(
  "group items-center justify-center rounded-md transition-all duration-150 focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 active:scale-[0.98]",
  {
    variants: {
      variant: {
        default: "bg-accent hover:bg-accent-hover active:bg-accent-active disabled:bg-accent/55 disabled:shadow-none text-on-accent group-disabled:text-on-accent/65 shadow-xs",
        destructive: "bg-danger hover:bg-danger-hover active:bg-danger-active disabled:bg-danger/55 disabled:shadow-none text-on-danger group-disabled:text-on-danger/65 shadow-xs",
        outline: "bg-control hover:border-muted-text active:bg-s2 disabled:bg-panel disabled:shadow-none text-text group-disabled:text-disabled-text border border-control-border shadow-xs",
        secondary: "bg-panel hover:bg-s3 active:bg-s4 disabled:bg-panel disabled:shadow-none text-text group-disabled:text-disabled-text",
        ghost: "hover:bg-state-hover active:bg-state-active text-text group-disabled:text-disabled-text",
        link: "underline text-accent group-hover:text-accent/85 group-active:text-accent/75 group-disabled:text-disabled-text",
      },
      size: {
        sm: "h-7 px-2.5 gap-1.5 text-xs font-medium",
        md: "h-8 px-3.5 gap-2 text-sm font-medium",
        lg: "h-10 px-5 gap-2 rounded-lg text-sm font-medium",
        icon: "size-8 text-sm font-medium",
        "icon-sm": "size-7 text-xs font-medium",
      },
      disabled: {
        true: "cursor-default",
        false: "cursor-pointer",
      },
    },
    compoundVariants: [
      { variant: "link", class: "px-1" },
    ],
    defaultVariants: {
      variant: "default",
      size: "md",
      disabled: false,
    },
  },
)

/** Dedicated text-only channel for `<Button>` string children. */
export const buttonLabelVariants = cva("font-medium", {
  variants: {
    variant: {
      default: "text-on-accent group-disabled:text-on-accent/65",
      destructive: "text-on-danger group-disabled:text-on-danger/65",
      outline: "text-text group-disabled:text-disabled-text",
      secondary: "text-text group-disabled:text-disabled-text",
      ghost: "text-text group-disabled:text-disabled-text",
      link: "underline text-accent group-hover:text-accent/85 group-active:text-accent/75 group-disabled:text-disabled-text",
    },
    size: {
      sm: "text-xs",
      md: "text-sm",
      lg: "text-sm",
      icon: "text-sm",
      "icon-sm": "text-xs",
    },
  },
  defaultVariants: {
    variant: "default",
    size: "md",
  },
})

export type ButtonChild = string | number | Child | (() => ButtonChild) | readonly ButtonChild[]

export interface ButtonProps {
  id?: ViewId
  /** Visual button style preset. Defaults to `"default"`. */
  variant?: ButtonVariant
  /** Control height and horizontal padding scale. Defaults to `"md"`. */
  size?: ButtonSize
  disabled?: boolean
  ariaLabel?: string
  controlRef?: ControlHandle
  onPress?: () => void
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  height?: ContainerProps["height"]
  grow?: ContainerProps["grow"]
  shrink?: ContainerProps["shrink"]
  alignSelf?: ContainerProps["alignSelf"]
  children?: ButtonChild
}

export function Button(props: ButtonProps): Child {
  const variant = () => props.variant ?? "default"
  const isUnstyled = () => variant() === "unstyled"
  const size = () => props.size ?? "md"
  const isDisabled = () => Boolean(props.disabled)
  const [inferredLabel, setInferredLabel] = createSignal("")

  const containerClass = (): ClassValue =>
    isUnstyled()
      ? cn(isDisabled() ? "cursor-default" : "cursor-pointer", props.class)
      : buttonVariants({
          variant: variant() as Exclude<ButtonVariant, "unstyled">,
          size: size(),
          disabled: isDisabled(),
          class: props.class,
        })

  const labelClass = (): ClassValue =>
    isUnstyled()
      ? props.class
      : buttonLabelVariants({
          variant: variant() as Exclude<ButtonVariant, "unstyled">,
          size: size(),
          class: props.class,
        })

  const resolveIconColor = (): PaintColor => {
    const tp = resolveClassProps(labelClass(), "text")
    if (isDisabled()) {
      const dc = (tp.groupDisabled as { color?: PaintColor } | undefined)?.color
      if (dc) return dc
    }
    return typeof tp.color === "string" && tp.color.length > 0
      ? (tp.color as PaintColor)
      : (isDisabled() ? "disabledText" : "text")
  }

  const iconCtx: IconContextValue = {
    color: resolveIconColor,
    size: () => (size() === "sm" || size() === "icon-sm" ? "sm" : "md"),
    disabled: isDisabled,
  }

  const renderText = (text: string): Child => (
    <Text
      text={text}
      accessibility={false}
      maxLines={1}
      overflow="ellipsis"
      class={labelClass()}
      vars={props.vars}
    />
  )

  const renderSlot = (part: unknown, parts: string[], idx: number, syncLabel: () => void): Child => {
    if (part === undefined || part === null || typeof part === "boolean") {
      parts[idx] = ""
      syncLabel()
      return undefined
    }
    if (typeof part === "string" || typeof part === "number") {
      const raw = String(part)
      const trimmed = raw.trim()
      parts[idx] = trimmed
      syncLabel()
      return trimmed.length === 0 ? undefined : renderText(raw)
    }
    if (typeof part === "function") {
      return (() => renderSlot((part as () => unknown)(), parts, idx, syncLabel)) as unknown as Child
    }
    if (Array.isArray(part)) {
      const nested: string[] = []
      const syncNested = () => {
        parts[idx] = nested.filter(Boolean).join(" ")
        syncLabel()
      }
      return part.map((item, i) => renderSlot(item, nested, i, syncNested)) as unknown as Child
    }
    parts[idx] = ""
    syncLabel()
    return part as Child
  }

  return (
    <PrimitiveButton
      as={Row}
      id={props.id}
      ariaLabel={props.ariaLabel ?? inferredLabel()}
      disabled={isDisabled()}
      controlRef={props.controlRef}
      onPress={() => props.onPress?.()}
      align="center"
      justify="center"
      class={containerClass()}
      vars={props.vars}
      width={props.width}
      height={props.height}
      grow={props.grow}
      shrink={props.shrink ?? (props.width === undefined && props.grow === undefined ? 0 : undefined)}
      alignSelf={props.alignSelf}
    >
      <IconContext.Provider value={iconCtx}>
        {() => {
          const parts: string[] = []
          const syncLabel = () => {
            const text = parts.filter(Boolean).join(" ")
            if (untracked(inferredLabel) !== text) setInferredLabel(text)
          }
          return renderSlot(props.children, parts, 0, syncLabel)
        }}
      </IconContext.Provider>
    </PrimitiveButton>
  )
}
