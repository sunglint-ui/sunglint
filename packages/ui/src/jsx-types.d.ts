import type { Child } from "./runtime/views"

export namespace JSX {
  export type Element = Child
  export type ElementType = (props: never) => Child
  export interface IntrinsicAttributes {}
  export interface ElementChildrenAttribute {
    children: unknown
  }
}
