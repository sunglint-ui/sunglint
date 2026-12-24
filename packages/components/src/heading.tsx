/** @jsxImportSource @sunglint/ui */
import {
  Text,
  type Child, type ClassList, type ClassValue, type PaintColor, type StyleVars, type TextProps, type ViewId,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6

/** Semantic `h1`–`h6` type-scale variants compiled via `cva`; override cleanly with `class` or `unstyled`. */
export const headingVariants = cva("tracking-tight text-text", {
  variants: {
    level: {
      1: "text-3xl font-bold leading-tight",
      2: "text-2xl font-semibold leading-tight",
      3: "text-xl font-semibold leading-snug",
      4: "text-lg font-semibold leading-snug",
      5: "text-base font-medium leading-normal",
      6: "text-sm font-medium leading-normal text-muted-text",
    },
  },
  defaultVariants: {
    level: 2,
  },
})

export interface HeadingProps {
  id?: ViewId
  /** Heading text content (or pass string/number `children`). */
  text?: string
  /** 1-based semantic heading level (`1`–`6`, corresponding to `h1`–`6`). Defaults to `2`. */
  level?: HeadingLevel
  /** Omit default `headingVariants` typography styles so `class` starts completely unstyled. */
  unstyled?: boolean
  /** Override screen reader label (defaults to `text`). */
  ariaLabel?: string
  font?: TextProps["font"]
  color?: PaintColor
  maxLines?: TextProps["maxLines"]
  overflow?: TextProps["overflow"]
  align?: TextProps["align"]
  width?: TextProps["width"]
  grow?: TextProps["grow"]
  shrink?: TextProps["shrink"]
  alignSelf?: TextProps["alignSelf"]
  class?: ClassValue
  classList?: ClassList
  vars?: StyleVars
  children?: string | number
}

/**
 * Semantic heading primitive (`h1`–`h6`):
 * wraps `<Text>` with `headingVariants` scale (overrideable or `unstyled`) and
 * registers `accessibility({ role: "heading", level, label })`.
 */
export function Heading(props: HeadingProps): Child {
  const level = (): HeadingLevel => props.level ?? 2
  const textContent = (): string =>
    props.text ?? (props.children !== undefined ? String(props.children) : "")

  return (
    <Text
      id={props.id}
      text={textContent()}
      font={props.font}
      color={props.color}
      maxLines={props.maxLines}
      overflow={props.overflow}
      align={props.align}
      width={props.width}
      grow={props.grow}
      shrink={props.shrink}
      alignSelf={props.alignSelf}
      class={props.unstyled ? props.class : headingVariants({ level: level(), class: props.class })}
      vars={props.vars}
      accessibility={() => ({
        role: "heading",
        level: level(),
        label: props.ariaLabel ?? textContent(),
      })}
    />
  )
}
