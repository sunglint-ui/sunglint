import { describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildDocsTree, flattenDocFiles, getStarlightSidebar } from "../src/lib/docs-tree"

describe("docs-tree sidebar & llms autogeneration", () => {
  test("discovers all 15 chapters and multi-page ordering from docs/", () => {
    const chapters = buildDocsTree()
    expect(chapters.map(c => c.label)).toEqual([
      "Getting Started",
      "Reactive",
      "Text",
      "Rendering",
      "Layout",
      "Styling & Materials",
      "Interaction",
      "Animation",
      "Accessibility",
      "Headless Primitives",
      "Components",
      "Audio",
      "Testing",
      "App & Host",
      "Distribute",
    ])

    const layout = chapters.find(c => c.dir === "layout")!
    expect(flattenDocFiles(layout.items).map(f => f.slug)).toEqual([
      "docs/layout",
      "docs/layout/col-row",
      "docs/layout/resizer",
      "docs/layout/grid",
      "docs/layout/scrollview",
      "docs/layout/layers",
      "docs/layout/overlays",
      "docs/layout/virtualization",
      "docs/layout/custom-layout",
    ])

    const sidebar = getStarlightSidebar()
    expect(sidebar.length).toBe(15)
  })

  test("merges Reactive and ControlFlow into one chapter, signals page first", () => {
    const chapters = buildDocsTree()
    const reactive = chapters.find(c => c.dir === "reactive")!
    expect(flattenDocFiles(reactive.items).map(f => f.slug)).toEqual([
      "docs/reactive",
      "docs/reactive/control-flow",
    ])
    expect(reactive.items[0]).toMatchObject({ kind: "file", slug: "docs/reactive", label: "Reactive" })
    expect(reactive.items[1]).toMatchObject({ kind: "file", slug: "docs/reactive/control-flow", label: "Control Flow" })
  })

  test("splits Accessibility into Overview, Roles & Sub-Elements, States & Actions and Live Regions pages", () => {
    const chapters = buildDocsTree()
    const accessibility = chapters.find(c => c.dir === "accessibility")!
    expect(flattenDocFiles(accessibility.items).map(f => f.slug)).toEqual([
      "docs/accessibility",
      "docs/accessibility/roles",
      "docs/accessibility/states-actions",
      "docs/accessibility/live-regions",
    ])
    expect(accessibility.items[0]).toMatchObject({ kind: "file", slug: "docs/accessibility", label: "Overview" })
    expect(accessibility.items[1]).toMatchObject({ kind: "file", slug: "docs/accessibility/roles", label: "Roles & Sub-Elements" })
    expect(accessibility.items[2]).toMatchObject({ kind: "file", slug: "docs/accessibility/states-actions", label: "States & Actions" })
    expect(accessibility.items[3]).toMatchObject({ kind: "file", slug: "docs/accessibility/live-regions", label: "Live Regions" })
  })

  test("splits Animation into Overview, Physics Core, Transitions and FLIP & Shared Elements pages", () => {
    const chapters = buildDocsTree()
    const animation = chapters.find(c => c.dir === "animation")!
    expect(flattenDocFiles(animation.items).map(f => f.slug)).toEqual([
      "docs/animation",
      "docs/animation/animated-value",
      "docs/animation/transitions",
      "docs/animation/layout-transition",
    ])
    expect(animation.items[0]).toMatchObject({ kind: "file", slug: "docs/animation", label: "Overview" })
    expect(animation.items[1]).toMatchObject({ kind: "file", slug: "docs/animation/animated-value", label: "Physics Core" })
    expect(animation.items[2]).toMatchObject({ kind: "file", slug: "docs/animation/transitions", label: "Transitions" })
    expect(animation.items[3]).toMatchObject({ kind: "file", slug: "docs/animation/layout-transition", label: "FLIP & Shared Elements" })
  })

  test("splits Interaction into Overview, Pointer & Press, Keyboard & Focus and Drag & Drop pages", () => {
    const chapters = buildDocsTree()
    const interaction = chapters.find(c => c.dir === "interaction")!
    expect(flattenDocFiles(interaction.items).map(f => f.slug)).toEqual([
      "docs/interaction",
      "docs/interaction/pointer-hover",
      "docs/interaction/keyboard-focus",
      "docs/interaction/drag-drop",
    ])
    expect(interaction.items[0]).toMatchObject({ kind: "file", slug: "docs/interaction", label: "Overview" })
    expect(interaction.items[1]).toMatchObject({ kind: "file", slug: "docs/interaction/pointer-hover", label: "Pointer & Press" })
    expect(interaction.items[2]).toMatchObject({ kind: "file", slug: "docs/interaction/keyboard-focus", label: "Keyboard & Focus" })
    expect(interaction.items[3]).toMatchObject({ kind: "file", slug: "docs/interaction/drag-drop", label: "Drag & Drop" })
  })

  test("splits Text into Text, Paragraph and Text Engine pages", () => {
    const chapters = buildDocsTree()
    const text = chapters.find(c => c.dir === "text")!
    expect(flattenDocFiles(text.items).map(f => f.slug)).toEqual([
      "docs/text",
      "docs/text/paragraph",
      "docs/text/text-engine",
    ])
    expect(text.items.map(f => (f as { label: string }).label)).toEqual(["Text", "Paragraph", "Text Engine"])
  })

  test("converges Styling & Materials into 6 ordered pages (tailwind, utilities, themes, surfaces, backdrop-effects, liquid-glass)", () => {
    const chapters = buildDocsTree()
    const styling = chapters.find(c => c.dir === "styling")!
    expect(flattenDocFiles(styling.items).map(f => f.slug)).toEqual([
      "docs/styling/tailwind",
      "docs/styling/utilities",
      "docs/styling/themes",
      "docs/styling/surfaces",
      "docs/styling/backdrop-effects",
      "docs/styling/liquid-glass",
    ])
    expect(styling.items.map(f => (f as { label: string }).label)).toEqual([
      "Tailwind CSS",
      "Utilities & Behavior",
      "Theming",
      "Surfaces & Regions",
      "Backdrop Effects",
      "Example: Liquid Glass",
    ])
  })

  test("splits Rendering into Overview, Rect, Image, Video, SVG, Canvas, Shader and Custom Pass pages", () => {
    const chapters = buildDocsTree()
    const rendering = chapters.find(c => c.dir === "rendering")!
    expect(flattenDocFiles(rendering.items).map(f => f.slug)).toEqual([
      "docs/rendering",
      "docs/rendering/rect",
      "docs/rendering/image",
      "docs/rendering/video",
      "docs/rendering/svg",
      "docs/rendering/canvas",
      "docs/rendering/shader",
      "docs/rendering/custom-pass",
    ])
    expect(rendering.items[0]).toMatchObject({ kind: "file", slug: "docs/rendering", label: "Overview" })
    expect(rendering.items[1]).toMatchObject({ kind: "file", slug: "docs/rendering/rect", label: "Rect" })
    expect(rendering.items[2]).toMatchObject({ kind: "file", slug: "docs/rendering/image", label: "Image" })
    expect(rendering.items[3]).toMatchObject({ kind: "file", slug: "docs/rendering/video", label: "Video" })
    expect(rendering.items[4]).toMatchObject({ kind: "file", slug: "docs/rendering/svg", label: "SVG" })
    expect(rendering.items[5]).toMatchObject({ kind: "file", slug: "docs/rendering/canvas", label: "Canvas" })
    expect(rendering.items[6]).toMatchObject({ kind: "file", slug: "docs/rendering/shader", label: "Shader" })
    expect(rendering.items[7]).toMatchObject({ kind: "file", slug: "docs/rendering/custom-pass", label: "Custom Pass" })

    const testing = chapters.find(c => c.dir === "testing")!
    expect(flattenDocFiles(testing.items).map(f => f.slug)).toEqual([
      "docs/testing",
      "docs/testing/performance",
    ])
    expect(testing.items[1]).toMatchObject({ kind: "file", slug: "docs/testing/performance", label: "Performance" })
  })

  test("groups components by their real subdirectories with Overview first", () => {
    const chapters = buildDocsTree()
    const components = chapters.find(c => c.dir === "components")!
    const overview = components.items[0]
    expect(overview).toMatchObject({ kind: "file", slug: "docs/components", label: "Overview" })

    const groups = components.items.filter(item => item.kind === "group")
    expect(groups.map(g => g.label)).toEqual(["Basic", "Input", "Navigation", "Overlays", "Data & Display"])
    expect(groups.map(g => flattenDocFiles([g]).map(f => f.slug))).toEqual([
      [
        "docs/components/basic/accordion",
        "docs/components/basic/button",
        "docs/components/basic/checkbox",
        "docs/components/basic/heading",
        "docs/components/basic/progress",
        "docs/components/basic/radio-group",
        "docs/components/basic/slider",
        "docs/components/basic/switch",
      ],
      [
        "docs/components/input/text-input",
        "docs/components/input/textarea",
        "docs/components/input/number-input",
        "docs/components/input/file-input",
        "docs/components/input/date-picker",
        "docs/components/input/color-picker",
        "docs/components/input/select",
        "docs/components/input/field",
      ],
      [
        "docs/components/navigation/breadcrumb",
        "docs/components/navigation/pagination",
        "docs/components/navigation/tabs",
      ],
      [
        "docs/components/overlays/dialog",
        "docs/components/overlays/drawer",
        "docs/components/overlays/dropdown-menu",
        "docs/components/overlays/context-menu",
        "docs/components/overlays/command",
        "docs/components/overlays/tooltip",
        "docs/components/overlays/toast",
      ],
      [
        "docs/components/data-display/table",
        "docs/components/data-display/tree-view",
        "docs/components/data-display/chart",
        "docs/components/data-display/code",
        "docs/components/data-display/icon",
        "docs/components/data-display/kbd",
        "docs/components/data-display/separator",
        "docs/components/data-display/skeleton",
        "docs/components/data-display/spinner",
        "docs/components/data-display/diagram",
        "docs/components/data-display/markdown",
      ],
    ])
  })

  test("lists the Headless Primitives chapter as guide, catalog and one page per category", () => {
    const primitives = buildDocsTree().find(c => c.dir === "primitives")!
    expect(flattenDocFiles(primitives.items).map(f => f.slug)).toEqual(
      ["guide", "catalog", "basic", "input", "navigation", "overlays", "data-display"].map(p => `docs/primitives/${p}`),
    )
  })

  test("lists the Audio chapter as overview, playback and recording", () => {
    const audio = buildDocsTree().find(c => c.dir === "audio")!
    expect(flattenDocFiles(audio.items).map(f => f.slug)).toEqual(["docs/audio", "docs/audio/playback", "docs/audio/recording"])
  })

  test("automatically builds nested groups for subdirectories and respects sidebar.order", () => {
    const root = mkdtempSync(join(tmpdir(), "sunglint-docs-tree-"))
    try {
      mkdirSync(join(root, "views", "atoms"), { recursive: true })
      mkdirSync(join(root, "custom-guide"), { recursive: true })
      writeFileSync(join(root, "views", "index.md"), "---\ntitle: Views\n---\n")
      writeFileSync(join(root, "views", "atoms", "rect.md"), "---\ntitle: Rect Atom\nsidebar: { order: 2 }\n---\n")
      writeFileSync(join(root, "views", "atoms", "spacer.md"), "---\ntitle: Spacer Atom\nsidebar: { order: 1 }\n---\n")
      writeFileSync(join(root, "custom-guide", "index.md"), "---\ntitle: Custom Guide\n---\n")

      const tree = buildDocsTree(root)
      const views = tree.find(c => c.dir === "views")!
      expect(views.items[0]).toMatchObject({ kind: "file", slug: "docs/views", label: "Overview" })
      expect(views.items[1]).toMatchObject({ kind: "group", label: "Atoms" })
      if (views.items[1]?.kind === "group") {
        expect(views.items[1].items.map(i => i.kind === "file" ? i.slug : "")).toEqual([
          "docs/views/atoms/spacer",
          "docs/views/atoms/rect",
        ])
      }

      const custom = tree.find(c => c.dir === "custom-guide")!
      expect(custom.label).toBe("Custom Guide")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
