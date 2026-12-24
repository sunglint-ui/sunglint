/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Text, createSignal } from "@sunglint/ui"
import { FineTree, type HostNode } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import { Field, FileInput, fileInputVariants, formatFileSize, type FileInputItem, type FileInputRejected } from "../src"

describe("FileInput", () => {
  test("formats byte sizes cleanly", () => {
    expect(formatFileSize(512)).toBe("512 B")
    expect(formatFileSize(2048)).toBe("2.0 KB")
    expect(formatFileSize(48 * 1024)).toBe("48 KB")
    expect(formatFileSize(2.5 * 1024 * 1024)).toBe("2.5 MB")
  })

  test("picks single file via onPick, validates accept/maxSize, and clears cleanly", () => {
    const [files, setFiles] = createSignal<readonly FileInputItem[]>([])
    const rejections: FileInputRejected[] = []
    let queue: readonly FileInputItem[] = [
      { name: "malware.exe", size: 1024, type: "application/octet-stream" },
      { name: "huge.png", size: 5_000_000, type: "image/png" },
      { name: "avatar.png", size: 24_576, type: "image/png" },
    ]

    const app = render(() => (
      <Col width={360} padding={16}>
        <Field label="Avatar">
          <FileInput
            accept="image/*,.webp"
            maxSize={1_000_000}
            value={files()}
            onPick={() => queue}
            onChange={setFiles}
            onReject={items => rejections.push(...items)}
          />
        </Field>
      </Col>
    ))
    try {
      const btn = app.getByRole("button", { name: "Avatar" })
      expect(app.click(btn)).toBe(true)

      expect(files()).toEqual([{ name: "avatar.png", size: 24_576, type: "image/png" }])
      expect(rejections.map(r => [r.file.name, r.reason])).toEqual([
        ["malware.exe", "type"],
        ["huge.png", "size"],
      ])

      const clearBtn = app.getByRole("button", { name: "Clear Avatar" })
      expect(app.click(clearBtn)).toBe(true)
      expect(files()).toEqual([])
    } finally {
      app.unmount()
    }
  })

  test("supports multiple dropzone variant with maxFiles limit and per-file removal", () => {
    const [files, setFiles] = createSignal<readonly FileInputItem[]>([
      { name: "spec.pdf", size: 120_000, type: "application/pdf" },
    ])
    const rejections: FileInputRejected[] = []

    const app = render(() => (
      <Col width={380} padding={16}>
        <Field label="Attachments">
          <FileInput
            variant="dropzone"
            multiple
            maxFiles={2}
            accept=".pdf,.md"
            value={files()}
            onPick={() => [
              { name: "notes.md", size: 4_200, type: "text/markdown" },
              { name: "overflow.pdf", size: 10_000, type: "application/pdf" },
            ]}
            onChange={setFiles}
            onReject={items => rejections.push(...items)}
          />
        </Field>
      </Col>
    ))
    try {
      const drop = app.getByRole("button", { name: "Attachments" })
      expect(app.click(drop)).toBe(true)

      expect(files().map(f => f.name)).toEqual(["spec.pdf", "notes.md"])
      expect(rejections.map(r => [r.file.name, r.reason])).toEqual([["overflow.pdf", "count"]])

      const removeFirst = app.getByRole("button", { name: "Remove spec.pdf" })
      expect(app.click(removeFirst)).toBe(true)
      expect(files().map(f => f.name)).toEqual(["notes.md"])
    } finally {
      app.unmount()
    }
  })

  test("accepts dropped files via drag & drop and validates accept constraints", () => {
    const [files, setFiles] = createSignal<readonly FileInputItem[]>([])
    const rejections: FileInputRejected[] = []

    const app = render(() => (
      <Col width={380} padding={16}>
        <FileInput
          ariaLabel="Markdown Dropzone"
          variant="dropzone"
          accept=".md,.markdown"
          value={files()}
          onChange={setFiles}
          onReject={items => rejections.push(...items)}
        />
      </Col>
    ))
    try {
      const dropzone = app.getByRole("button", { name: "Markdown Dropzone" })
      expect(app.dragOver(dropzone, { types: ["Files"] })).toBe("copy")
      const ok = app.drop(dropzone, {
        files: [
          { name: "image.png", size: 500, type: "image/png", text: async () => "", arrayBuffer: async () => new ArrayBuffer(0) },
          { name: "readme.md", size: 120, type: "text/markdown", text: async () => "# Hi", arrayBuffer: async () => new ArrayBuffer(0) },
        ],
      })
      expect(ok).toBe(true)
      expect(files().map(f => f.name)).toEqual(["readme.md"])
      expect(rejections.map(r => [r.file.name, r.reason])).toEqual([["image.png", "type"]])
    } finally {
      app.unmount()
    }
  })

  test("supports compiled class/classList overrides", () => {
    const [ready, setReady] = createSignal(false)
    const tree = new FineTree(() => {}, () => {})

    tree.mount(() => (
      <Col>
        <FileInput
          ariaLabel="Styled file"
          value={[]}
          class="rounded-full bg-panel border border-accent"
          classList={{ "border border-emerald-500": ready() }}
        />
      </Col>
    ))

    const root = tree.root.children[0] as HostNode
    const styled = root.children[0]
    const styledProps = () => styled.spec.props as Record<string, any>
    expect(styledProps().style.radius).toBe(Number.MAX_SAFE_INTEGER)
    expect(styledProps().style.fill).toBe("panel")
    expect(styledProps().style.border).toEqual({ width: 1, color: "accent" })
    setReady(true)
    expect(styledProps().style.border).toEqual({ width: 1, color: "emerald-500" })
    expect(fileInputVariants({ size: "lg" })).toBeDefined()
  })

  test("supports custom render-prop children inside FileInput", () => {
    const [files, setFiles] = createSignal<readonly FileInputItem[]>([])
    const app = render(() => (
      <Col width={320} padding={16}>
        <FileInput
          ariaLabel="Custom Picker"
          variant="dropzone"
          value={files()}
          onPick={() => [{ name: "banner.png", size: 2048 }]}
          onChange={setFiles}
        >
          {(state) => (
            <Text text={state.count > 0 ? `Picked: ${state.files[0].name}` : "Drop image here"} class="text-sm text-text" />
          )}
        </FileInput>
      </Col>
    ))
    try {
      const btn = app.getByRole("button", { name: "Custom Picker" })
      expect(app.click(btn)).toBe(true)
      expect(files().map(f => f.name)).toEqual(["banner.png"])
    } finally {
      app.unmount()
    }
  })
})
