import { dimension, type ContainerProps } from "../runtime/views"

export interface ContentPadding {
  readonly left: number
  readonly top: number
  readonly horizontal: number
  readonly vertical: number
}

export const zeroPadding: ContentPadding = { left: 0, top: 0, horizontal: 0, vertical: 0 }

export function resolvePadding({ padding, paddingX, paddingY }: Pick<ContainerProps, "padding" | "paddingX" | "paddingY">): ContentPadding {
  if (padding === undefined && paddingX === undefined && paddingY === undefined) return zeroPadding
  const uniform = typeof padding === "number" ? padding : 0
  const edges = typeof padding === "object" ? padding : undefined
  const x = paddingX ?? uniform
  const y = paddingY ?? uniform
  const left = dimension(edges?.left ?? x)
  const top = dimension(edges?.top ?? y)
  return { left, top, horizontal: left + dimension(edges?.right ?? x), vertical: top + dimension(edges?.bottom ?? y) }
}
