/** @jsxImportSource @sunglint/ui */
import {
  Col, For, Layers, Rect, Row, Show, Text,
  type Child, type ClassList, type ClassValue, type ContainerProps, type StyleVars, type ViewId,
} from "@sunglint/ui"
import { cva } from "@sunglint/tailwind"
import { useFieldContext } from "./field"
import { motionPresets, resolveMotion, useReducedMotion } from "./motion"
import { PrimitiveButton } from "./primitive/button"
import {
  PrimitiveFileInput, fileItemKey, normalizeAccept, useFileInput,
  type PrimitiveFileInputRenderState,
} from "./primitive/file-input"
import type { ControlHandle } from "./primitive/label"

export type FileInputSize = "sm" | "md" | "lg"
export type FileInputVariant = "input" | "dropzone"

/** Reusable `<FileInput variant="input">` compact control container variants compiled at build time via `cva`. */
export const fileInputVariants = cva(
  "items-center rounded-md transition-all duration-150 focus-visible:ring-2 focus-visible:ring-offset-2",
  {
    variants: {
      size: {
        sm: "h-7",
        md: "h-8",
        lg: "h-10 rounded-lg",
      },
      disabled: {
        true: "bg-panel border border-border cursor-default",
        false: "cursor-pointer",
      },
      state: {
        invalid: "",
        dragging: "",
        default: "",
      },
    },
    compoundVariants: [
      { disabled: false, state: "invalid", class: "bg-control dark:bg-s0 border border-danger shadow-xs hover:border-danger-hover focus-visible:ring-danger" },
      { disabled: false, state: "dragging", class: "bg-highlight border border-accent shadow-xs focus-visible:ring-focus-ring" },
      { disabled: false, state: "default", class: "bg-control dark:bg-s0 border border-control-border shadow-xs hover:border-muted-text focus-visible:ring-focus-ring" },
    ],
    defaultVariants: {
      size: "md",
      disabled: false,
      state: "default",
    },
  },
)

/** Reusable `<FileInput>` leading browse pill variants compiled at build time via `cva`. */
export const fileInputBrowseVariants = cva("items-center bg-panel border-r border-control-border", {
  variants: {
    size: {
      sm: "px-2",
      md: "px-2.5",
      lg: "px-3",
    },
  },
  defaultVariants: {
    size: "md",
  },
})

/** Reusable `<FileInput>` summary filename typography variants compiled at build time via `cva`. */
export const fileInputSummaryVariants = cva("", {
  variants: {
    size: {
      sm: "text-xs",
      md: "text-sm",
      lg: "text-sm",
    },
    disabled: {
      true: "text-disabled-text",
      false: "",
    },
    hasFiles: {
      true: "",
      false: "",
    },
  },
  compoundVariants: [
    { disabled: false, hasFiles: true, class: "text-text" },
    { disabled: false, hasFiles: false, class: "text-muted-text" },
  ],
  defaultVariants: {
    size: "md",
    disabled: false,
    hasFiles: false,
  },
})

/** Reusable `<FileInput variant="dropzone">` recessed drop surface variants compiled at build time via `cva`. */
export const fileDropzoneVariants = cva(
  "px-4 py-5 gap-2 items-center rounded-lg transition-all duration-150 focus-visible:ring-2 focus-visible:ring-offset-2",
  {
    variants: {
      disabled: {
        true: "cursor-default bg-panel",
        false: "",
      },
      dragging: {
        true: "",
        false: "",
      },
      invalid: {
        true: "focus-visible:ring-danger",
        false: "focus-visible:ring-focus-ring",
      },
    },
    compoundVariants: [
      { disabled: false, dragging: true, class: "cursor-pointer bg-highlight" },
      { disabled: false, dragging: false, class: "cursor-pointer bg-s2 dark:bg-s0 hover:bg-s3 dark:hover:bg-s1" },
    ],
    defaultVariants: {
      disabled: false,
      dragging: false,
      invalid: false,
    },
  },
)

/** Reusable `<FileInput>` dropzone selected file item row variants compiled at build time via `cva`. */
export const fileDropzoneItemVariants = cva(
  "items-center gap-2 px-2.5 py-1.5 rounded-md bg-surface border border-border",
)

/** Minimal platform-agnostic handle matching a browser `File` object. */
export interface FileHandle {
  readonly name: string
  readonly size: number
  readonly type: string
  arrayBuffer(): Promise<ArrayBuffer>
  text(): Promise<string>
}

export interface FileInputItem {
  /** Display filename (for example `"report.pdf"`). */
  readonly name: string
  /** File size in bytes when available. */
  readonly size?: number
  /** MIME type when available (for example `"image/png"`). */
  readonly type?: string
  /** Native filesystem path on desktop hosts when available. */
  readonly path?: string
  /** Underlying browser `File` instance when selected via a Web file dialog. */
  readonly file?: FileHandle
}

export interface FileInputRejected {
  readonly file: FileInputItem
  readonly reason: "type" | "size" | "count"
}

export interface FileInputProps {
  id?: ViewId
  /** Controlled list of selected files. */
  value: readonly FileInputItem[]
  /** Invoked whenever files are selected, replaced, or removed. */
  onChange?: (files: readonly FileInputItem[]) => void
  /** Invoked when one or more picked files fail `accept`, `maxSize`, or `maxFiles` checks. */
  onReject?: (rejected: readonly FileInputRejected[]) => void
  /** Custom sync or async file picker (for desktop `openFileDialog` or testing). Defaults to browser file dialog. */
  onPick?: () => Promise<readonly FileInputItem[] | null | undefined> | readonly FileInputItem[] | null | undefined
  /** Accepted file extensions or MIME patterns (for example `".png,.jpg,application/pdf"` or `["image/*", ".pdf"]`). */
  accept?: string | readonly string[]
  /** Allow selecting multiple files. Defaults to `false`. */
  multiple?: boolean
  /** Maximum number of selected files when `multiple` is `true`. */
  maxFiles?: number
  /** Maximum allowed size per file in bytes. */
  maxSize?: number
  /** Compact single-line `"input"` (default) or recessed `"dropzone"` surface. */
  variant?: FileInputVariant
  /** Control height for `variant="input"` (`sm`: 28 px, `md`: 32 px, `lg`: 40 px). Defaults to `"md"`. */
  size?: FileInputSize
  /** Action label shown on the default browse button or dropzone title. */
  buttonLabel?: string
  /** Placeholder text when no file is selected. */
  placeholder?: string
  /** Disable pointer and keyboard interaction. */
  disabled?: boolean
  /** Highlight the control in the theme's danger state. */
  invalid?: boolean
  /** Accessible name when not inside a `<Field>` or `<Label>`. */
  ariaLabel?: string
  /** Optional handle for `<Label for={handle}>` or `<Primitive.Label for={handle}>` linking. */
  controlRef?: ControlHandle
  /** Optional custom content inside the trigger/dropzone surface (replaces default inner UI). */
  children?: Child | ((state: PrimitiveFileInputRenderState) => Child)
  /** Compile-time Tailwind classes overriding the input trigger or dropzone area surface and typography. */
  class?: ClassValue
  /** SolidJS-style conditional Tailwind class map. */
  classList?: ClassList
  vars?: StyleVars
  width?: ContainerProps["width"]
  minWidth?: ContainerProps["minWidth"]
  maxWidth?: ContainerProps["maxWidth"]
  grow?: ContainerProps["grow"]
  alignSelf?: ContainerProps["alignSelf"]
}

/** Format a byte count into a compact human-readable label (for example `"12.4 KB"`). */
export function formatFileSize(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return ""
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function FileInput(props: FileInputProps): Child {
  const field = useFieldContext()
  const reduced = useReducedMotion()

  const size = () => props.size ?? "md"
  const variant = (): FileInputVariant => props.variant ?? "input"
  const isMultiple = () => Boolean(props.multiple)
  const isDisabled = () => Boolean(props.disabled || field?.disabled())
  const isInvalid = () => Boolean(props.invalid || field?.invalid())
  const accessibleLabel = () => props.ariaLabel ?? field?.label() ?? (isMultiple() ? "Choose files" : "Choose file")
  const actionLabel = () => props.buttonLabel ?? (isMultiple() ? "Choose files" : "Choose file")
  const emptyText = () => props.placeholder ?? (isMultiple() ? "No files selected" : "No file selected")
  const hasCustomChildren = () => "children" in props
  const renderCustom = (state: PrimitiveFileInputRenderState): Child => {
    const ch = props.children
    return typeof ch === "function" ? ch(state) : ch
  }

  const ctrl = useFileInput({
    value: () => props.value,
    onChange: next => props.onChange?.(next),
    onReject: rej => props.onReject?.(rej),
    onPick: props.onPick,
    accept: () => props.accept,
    multiple: isMultiple,
    maxFiles: () => props.maxFiles,
    maxSize: () => props.maxSize,
    disabled: isDisabled,
  })

  const constraintSummary = () => {
    const parts: string[] = []
    const pats = normalizeAccept(props.accept)
    if (pats.length > 0) parts.push(pats.join(", "))
    if (props.maxSize !== undefined && props.maxSize > 0) parts.push(`Max ${formatFileSize(props.maxSize)}`)
    if (isMultiple() && props.maxFiles !== undefined && props.maxFiles > 0) parts.push(`Up to ${props.maxFiles} files`)
    return parts.join(" • ")
  }

  const summaryText = () => {
    const files = props.value
    if (files.length === 0) return emptyText()
    if (files.length === 1) return files[0].name
    return `${files.length} files selected`
  }

  const singleSizeText = () => {
    const files = props.value
    if (files.length === 1 && files[0].size !== undefined) return formatFileSize(files[0].size)
    if (files.length > 1) {
      const total = files.reduce((sum, f) => sum + (f.size ?? 0), 0)
      return total > 0 ? formatFileSize(total) : ""
    }
    return ""
  }

  const renderRemoveX = (label: string, onRemove: () => void): Child => (
    <PrimitiveButton
      as={Rect}
      preserveFocus
      stopPropagation
      ariaLabel={label}
      onPress={onRemove}
      class="size-4 rounded-full cursor-pointer hover:bg-state-hover active:bg-state-active transition-colors duration-100"
      draw={(canvas, { width, height }) => {
        canvas.drawVector(0, 0, width, height, vector => {
          vector.beginPath()
          vector.moveTo(4.75, 4.75)
          vector.lineTo(11.25, 11.25)
          vector.moveTo(11.25, 4.75)
          vector.lineTo(4.75, 11.25)
          vector.stroke("mutedText", { width: 1.5, cap: "round" })
        })
      }}
    />
  )

  const renderInputVariant = (): Child => (
    <PrimitiveFileInput
      as={Row}
      id={props.id}
      value={props.value}
      controller={ctrl}
      multiple={props.multiple}
      disabled={isDisabled()}
      invalid={isInvalid()}
      ariaLabel={props.ariaLabel}
      controlRef={props.controlRef}
      clip
      padding={1}
      width={props.width}
      minWidth={props.minWidth ?? 180}
      maxWidth={props.maxWidth}
      grow={props.grow}
      alignSelf={props.alignSelf}
      vars={props.vars}
      class={fileInputVariants({
        size: size(),
        disabled: isDisabled(),
        state: isInvalid() ? "invalid" : ctrl.dragging() ? "dragging" : "default",
        class: props.class,
      })}
    >
      {(state) => (
        <Show when={!hasCustomChildren()} fallback={renderCustom(state)}>
          <Row
            height="100%"
            class={fileInputBrowseVariants({ size: size() })}
            style={{
              radius: size() === "lg"
                ? { topLeft: 7, bottomLeft: 7 }
                : { topLeft: 5, bottomLeft: 5 },
            }}
          >
            <Text
              text={actionLabel()}
              accessibility={false}
              class={isDisabled() ? "text-xs font-medium text-disabled-text" : "text-xs font-medium text-text"}
            />
          </Row>

          <Row
            grow={1}
            height="100%"
            class={size() === "sm" ? "items-center gap-2 px-2" : size() === "lg" ? "items-center gap-2 px-3" : "items-center gap-2 px-2.5"}
          >
            <Text
              text={summaryText()}
              accessibility={false}
              grow={1}
              overflow="ellipsis"
              maxLines={1}
              class={fileInputSummaryVariants({
                size: size(),
                disabled: isDisabled(),
                hasFiles: state.count > 0,
              })}
            />

            <Show when={singleSizeText().length > 0}>
              <Text
                text={singleSizeText()}
                accessibility={false}
                class="text-xs font-mono tabular-nums text-muted-text"
              />
            </Show>

            <Show when={state.count > 0 && !isDisabled()}>
              {renderRemoveX(`Clear ${accessibleLabel()}`, state.clear)}
            </Show>
          </Row>
        </Show>
      )}
    </PrimitiveFileInput>
  )

  const renderDropzoneVariant = (): Child => (
    <Col
      id={props.id}
      class="gap-2"
      width={props.width}
      minWidth={props.minWidth ?? 200}
      maxWidth={props.maxWidth}
      grow={props.grow}
      alignSelf={props.alignSelf}
    >
      <Layers>
        <PrimitiveFileInput
          as={Col}
          value={props.value}
          controller={ctrl}
          multiple={props.multiple}
          disabled={isDisabled()}
          invalid={isInvalid()}
          ariaLabel={props.ariaLabel}
          controlRef={props.controlRef}
          width="100%"
          vars={props.vars}
          class={fileDropzoneVariants({
            disabled: isDisabled(),
            dragging: ctrl.dragging(),
            invalid: isInvalid(),
            class: props.class,
          })}
        >
          {(state) => (
            <Show when={!hasCustomChildren()} fallback={renderCustom(state)}>
              <Row class="size-9 rounded-full bg-surface border border-border items-center justify-center shadow-xs">
                <Rect
                  class="size-4"
                  accessibility={false}
                  draw={(canvas, { width, height }) => {
                    const color = isDisabled()
                      ? "disabledText"
                      : isInvalid()
                        ? "danger"
                        : state.dragging
                          ? "accent"
                          : "mutedText"
                    canvas.drawVector(0, 0, width, height, vector => {
                      vector.beginPath()
                      vector.moveTo(8, 11)
                      vector.lineTo(8, 3)
                      vector.moveTo(5, 6)
                      vector.lineTo(8, 3)
                      vector.lineTo(11, 6)
                      vector.moveTo(2.5, 11.5)
                      vector.lineTo(2.5, 13)
                      vector.lineTo(13.5, 13)
                      vector.lineTo(13.5, 11.5)
                      vector.stroke(color, { width: 1.4, cap: "round", join: "round" })
                    })
                  }}
                />
              </Row>

              <Col class="items-center gap-0.5">
                <Text
                  text={actionLabel()}
                  accessibility={false}
                  class={isDisabled() ? "text-sm font-medium text-disabled-text" : "text-sm font-medium text-text"}
                />
                <Show when={constraintSummary().length > 0}>
                  <Text
                    text={constraintSummary()}
                    accessibility={false}
                    class="text-xs text-muted-text"
                  />
                </Show>
              </Col>
            </Show>
          )}
        </PrimitiveFileInput>

        <Rect
          sizing="overlay"
          width="100%"
          height="100%"
          pointerEvents="none"
          accessibility={false}
          draw={(canvas, { width, height }) => {
            const strokeW = canvas.animated(
              "dz-stroke",
              ctrl.dragging() ? 1.75 : isInvalid() ? 1.5 : 1.25,
              resolveMotion(motionPresets.micro, reduced()),
            )
            canvas.drawVector(0, 0, width, height, vector => {
              vector.beginPath()
              vector.roundedRect(0.75, 0.75, Math.max(0, width - 1.5), Math.max(0, height - 1.5), 8)
              vector.stroke(isInvalid() ? "danger" : ctrl.dragging() ? "accent" : "controlBorder", {
                width: strokeW,
                dash: [5, 4],
                cap: "round",
              })
            })
          }}
        />
      </Layers>

      <Show when={!hasCustomChildren() && props.value.length > 0}>
        <Col class="gap-1.5">
          <For each={props.value} itemKey={f => fileItemKey(f)}>
            {(file, index) => (
              <Row class={fileDropzoneItemVariants()}>
                <Rect
                  class="size-3.5"
                  accessibility={false}
                  draw={(canvas, { width, height }) => {
                    canvas.drawVector(0, 0, width, height, vector => {
                      vector.beginPath()
                      vector.moveTo(3, 1.5)
                      vector.lineTo(8.5, 1.5)
                      vector.lineTo(11.5, 4.5)
                      vector.lineTo(11.5, 12.5)
                      vector.lineTo(3, 12.5)
                      vector.closePath()
                      vector.stroke("mutedText", { width: 1.25, join: "round" })
                    })
                  }}
                />
                <Text
                  text={file.name}
                  grow={1}
                  overflow="ellipsis"
                  maxLines={1}
                  class="text-xs font-medium text-text"
                />
                <Show when={file.size !== undefined}>
                  <Text
                    text={formatFileSize(file.size)}
                    accessibility={false}
                    class="text-xs font-mono tabular-nums text-muted-text"
                  />
                </Show>
                <Show when={!isDisabled()}>
                  {renderRemoveX(`Remove ${file.name}`, () => ctrl.removeAt(index()))}
                </Show>
              </Row>
            )}
          </For>
        </Col>
      </Show>
    </Col>
  )

  return (
    <Show when={variant() === "dropzone"} fallback={renderInputVariant()}>
      {renderDropzoneVariant()}
    </Show>
  )
}
