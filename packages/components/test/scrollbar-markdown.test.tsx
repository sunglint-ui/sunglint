/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Layers, ScrollView, Text, createScrollController, createSignal } from "@sunglint/ui"
import { render } from "../../testing/src"
import { HorizontalScrollbar, LazyMarkdown, Markdown, VerticalScrollbar } from "../src"

describe("Scrollbar & Markdown class/cva integration", () => {
  test("VerticalScrollbar and HorizontalScrollbar render with compiled class and classList overrides", () => {
    const controller = createScrollController()
    const [accent, setAccent] = createSignal(false)

    const app = render(() => (
      <Layers width={240} height={180} alignment="topStart">
        <ScrollView controller={controller} axis="both" width={240} height={180}>
          <Col width={420} height={480}>
            <Text text="Scrollable content body" />
          </Col>
        </ScrollView>
        <VerticalScrollbar
          controller={controller}
          class="text-accent"
          classList={{ "opacity-80": accent() }}
        />
        <HorizontalScrollbar
          controller={controller}
          class="text-success"
          classList={{ "opacity-80": accent() }}
        />
      </Layers>
    ))
    try {
      expect(app.queryByLabel("Scrollable content body")).not.toBeNull()
      setAccent(true)
      app.flush()
      expect(app.queryByLabel("Scrollable content body")).not.toBeNull()
    } finally {
      app.unmount()
    }
  })

  test("Markdown and LazyMarkdown accept class and classList overrides cleanly", () => {
    const app = render(() => (
      <Col width={480} height={360} gap={12}>
        <Markdown
          class="p-3 bg-surface rounded-lg border border-border"
          text={"# Heading\n\n> Quote block\n\n| Col A | Col B |\n| --- | --- |\n| 1 | 2 |\n"}
        />
        <LazyMarkdown
          height={140}
          class="p-2 bg-panel rounded-lg border border-border"
          text={"Paragraph one\n\n```ts\nconst x = 1\n```\n"}
        />
      </Col>
    ))
    try {
      expect(app.queryByRole("heading", { name: "Heading" })).not.toBeNull()
      expect(app.queryByLabel("Quote block")).not.toBeNull()
      expect(app.queryByLabel("Paragraph one")).not.toBeNull()
    } finally {
      app.unmount()
    }
  })
})
