/** @jsxImportSource @sunglint/ui */
import {
  Rect, Row, Seam, Show, Text,
  type Child, type ClassList, type ClassValue, type ContainerProps, type SeamInset, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"

export type SeparatorOrientation = "horizontal" | "vertical"

/** Reusable `<Separator>` hairline variants compiled at build time via `cva`. */
export const separatorVariants = cva("bg-border")

/** Reusable labeled `<Separator>` row container variants compiled via `cva`. */
export const separatorLabelRowVariants = cva("items-center gap-3")

/** Reusable labeled `<Separator>` label typography variants (isolated text channel) compiled via `cva`. */
export const separatorLabelVariants = cva("text-xs font-medium text-muted-text")

export interface SeparatorProps {
  id?: ViewId
  /** Axis of the divider rule. Defaults to `"horizontal"`. */
  orientation?: SeparatorOrientation
  /** Optional centered label rendered inline with a horizontal separator (e.g. `"or continue with"`). */
  label?: string
  /**
   * Zero-footprint seam mode: occupies `0px` in parent `<Col>` / `<Row>` flow and never doubles
   * surrounding `gap` spacing, painting its `1px` hairline centered on the seam/gap.
   */
  seam?: boolean
  /** Trim the hairline from the start/end edges along the seam (used when `seam` is `true`). */
  inset?: number | SeamInset
  /** Restrict the hairline to a centered length along the seam (used when `seam` is `true`). */
  length?: number
  /** Hide the separator from assistive technologies when purely visual. Defaults to `true`. */
  decorative?: boolean
  /** Accessible name when `decorative` is `false`. */
  ariaLabel?: string
  /** Compile-time Tailwind classes overriding divider fill, thickness, spacing, or label typography. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  height?: ContainerProps["height"]
  grow?: ContainerProps["grow"]
  alignSelf?: ContainerProps["alignSelf"]
}

export function Separator(props: SeparatorProps): Child {
  const isVertical = () => props.orientation === "vertical"
  const hasLabel = () => !isVertical() && props.label !== undefined && props.label.length > 0
  const isSeam = () => Boolean(props.seam) && !hasLabel()
  const isDecorative = () => props.decorative !== false

  const resolvedRuleClass = (): ClassValue => separatorVariants({ class: props.class })

  const resolvedRowClass = (): ClassValue => separatorLabelRowVariants({ class: props.class })

  const accessibility = () => {
    if (isDecorative()) return false as const
    return {
      role: "text" as const,
      label: props.ariaLabel ?? props.label ?? "Separator",
    }
  }

  return (
    <Show
      when={isSeam()}
      fallback={
        <Show
          when={hasLabel()}
          fallback={
            <Rect
              id={props.id}
              width={isVertical() ? (props.width ?? 1) : props.width}
              height={isVertical() ? props.height : (props.height ?? 1)}
              minHeight={isVertical() && props.height === undefined ? 16 : undefined}
              grow={props.grow}
              alignSelf={props.alignSelf}
              class={resolvedRuleClass()}
              vars={props.vars}
              accessibility={accessibility}
            />
          }
        >
          <Row
            id={props.id}
            width={props.width}
            height={props.height}
            grow={props.grow}
            alignSelf={props.alignSelf}
            class={resolvedRowClass()}
            vars={props.vars}
          >
            <Rect height={1} grow={1} class={separatorVariants()} accessibility={false} />
            <Text
              text={props.label ?? ""}
              accessibility={isDecorative() ? false : accessibility}
              class={separatorLabelVariants({ class: props.class })}
              vars={props.vars}
            />
            <Rect height={1} grow={1} class={separatorVariants()} accessibility={false} />
          </Row>
        </Show>
      }
    >
      <Seam
        axis={isVertical() ? "horizontal" : "vertical"}
        hitSize={1}
        inset={props.inset}
        length={props.length}
        interactive={false}
      >
        <Rect
          id={props.id}
          grow={1}
          pointerEvents="none"
          class={resolvedRuleClass()}
          vars={props.vars}
          accessibility={accessibility}
        />
      </Seam>
    </Show>
  )
}
