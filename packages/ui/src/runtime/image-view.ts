import type { SizeConstraintProps } from "../layout/values"
import { Rect } from "./fine-tree"
import { mergeProps, splitProps } from "./reactive"
import type { HostNode } from "./tree-nodes"
import type { Key, LayerChildProps, RectProps } from "./views"

/** An asset path or an image handle understood by the active renderer. */
export type ImageSource = string | object
export type ImageFit = "contain" | "cover" | "fill"
export type ImageStatus = "loading" | "ready" | "error"

export interface ImageOptions {
  /** Maximum length of the longer raster edge in physical pixels. HTTP(S) images are capped at 4096. */
  maxPixelSize?: number
  /** Change when the bytes at the same source change. Equal versions share a cached image. */
  cacheVersion?: Key
}

interface ImageBox extends Pick<RectProps, "class" | "className" | "classList" | "width" | "height" | "grow" | "shrink" | "basis" | "style" | "id" | "layoutRole" | "layoutData" | "anchorRef" |
  "opacity" | "transform" | "transition" | "layoutTransition" | "layoutId" | "visibility" |
  "groupHover" | "groupFocusWithin" | "groupActive" | "groupDisabled" |
  "zIndex" | "pointerEvents" | "cursor">, LayerChildProps, SizeConstraintProps {
  fit?: ImageFit
  alt?: string
}

export interface ImageProps extends ImageBox, ImageOptions {
  src: ImageSource
}

export function Image(props: ImageProps): HostNode {
  const [, rest] = splitProps(props, ["src", "fit", "alt", "maxPixelSize", "cacheVersion"])
  return Rect(mergeProps(rest, {
    get accessibility() { return props.alt ? { role: "img" as const, label: props.alt } : undefined },
    get draw(): RectProps["draw"] {
      const { src, fit, maxPixelSize, cacheVersion } = props
      const options = maxPixelSize === undefined && cacheVersion === undefined ? undefined : { maxPixelSize, cacheVersion }
      return (canvas, size) => canvas.drawImage(src, 0, 0, size.width, size.height, fit, options)
    },
  }))
}

export interface SvgProps extends ImageBox {
  markup: string
}

export function Svg(props: SvgProps): HostNode {
  const [, rest] = splitProps(props, ["markup", "fit", "alt"])
  return Rect(mergeProps(rest, {
    get accessibility() { return props.alt ? { role: "img" as const, label: props.alt } : undefined },
    get draw(): RectProps["draw"] {
      const { markup, fit } = props
      return (canvas, size) => canvas.drawSvg(markup, 0, 0, size.width, size.height, fit)
    },
  }))
}
