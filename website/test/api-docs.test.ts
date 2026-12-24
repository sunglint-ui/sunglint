import { describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { getApiDocsIndex } from "../src/lib/api-docs"
import { remarkApiDocs } from "../src/plugins/remark-api-docs"
import { remarkSunglintLive } from "../src/plugins/remark-sunglint-live"

const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)))

describe("api-docs AST extractor and remark plugins", () => {
  test("resolves exported interfaces and functions across re-export barrels with GitHub #L ranges", () => {
    const index = getApiDocsIndex()

    const buttonProps = index.resolveOrThrow("@sunglint/components#ButtonProps")
    expect(buttonProps.kind).toBe("interface")
    expect(buttonProps.relPath).toBe("packages/components/src/button.tsx")
    expect(buttonProps.githubUrl).toMatch(/^https:\/\/github\.com\/sunglint-ui\/sunglint\/blob\/[^/]+\/packages\/components\/src\/button\.tsx#L\d+-L\d+$/)
    const variantProp = buttonProps.props.find(p => p.name === "variant")
    expect(variantProp).toBeDefined()
    expect(variantProp?.optional).toBe(true)
    expect(variantProp?.defaultValue).toBe('"default"')

    const transitionSpec = index.resolveOrThrow("@sunglint/ui#TransitionSpec")
    expect(transitionSpec.relPath).toBe("packages/ui/src/runtime/transition.ts")
    expect(transitionSpec.props.some(p => p.name === "enter")).toBe(true)
    expect(transitionSpec.props.some(p => p.name === "appear")).toBe(true)

    const themeConfig = index.resolveOrThrow("@sunglint/tailwind#ThemeConfig")
    expect(themeConfig.relPath).toBe("packages/tailwind/src/theme/theme.ts")
    expect(themeConfig.props.some(p => p.name === "base")).toBe(true)
  })

  test("remarkApiDocs renders structured props HTML and resolves inline sym: links", () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            { type: "link", url: "sym:@sunglint/components#Button", children: [{ type: "text", value: "Button" }] },
          ],
        },
        {
          type: "code",
          lang: "api-props",
          meta: "@sunglint/components#ButtonProps exclude=id",
          value: "",
        },
      ],
    }

    remarkApiDocs()(tree, { path: "docs/components/basic/button.md" })

    const link = (tree.children[0] as { children: Array<{ url: string }> }).children[0]
    expect(link.url).toContain("packages/components/src/button.tsx#L")

    const htmlNode = tree.children[1] as { type: string; value: string }
    expect(htmlNode.type).toBe("html")
    expect(htmlNode.value).toContain("sunglint-api-props")
    expect(htmlNode.value).toContain("ButtonProps")
    expect(htmlNode.value).toContain("packages/components/src/button.tsx#L")
    expect(htmlNode.value).not.toContain('<code>id?</code>')
    expect(htmlNode.value).toContain('<code>variant?</code>')
  })

  test("remarkSunglintLive resolves external CommonMark .tsx links and merges grouped tabs", () => {
    const buttonDoc = resolve(repoRoot, "docs/components/basic/button.md")
    const tree = {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            {
              type: "link",
              url: "./_demos/button-variants.tsx",
              title: "live group=button-demo tab=Variants mode=split",
              children: [{ type: "text", value: "Button — Variants" }],
            },
          ],
        },
        {
          type: "paragraph",
          children: [
            {
              type: "link",
              url: "./_demos/button-sizes.tsx",
              title: "live group=button-demo tab=Sizes mode=split",
              children: [{ type: "text", value: "Button — Sizes" }],
            },
          ],
        },
      ],
    }

    remarkSunglintLive()(tree, { history: [buttonDoc] })
    expect(tree.children.length).toBe(1)
    const htmlNode = tree.children[0] as { type: string; value: string }
    expect(htmlNode.type).toBe("html")
    expect(htmlNode.value).toContain('data-live-group="button-demo"')
    expect(htmlNode.value).toContain("button-variants.tsx")
    expect(htmlNode.value).toContain("button-sizes.tsx")
    expect(htmlNode.value).toContain("export default function ButtonVariants()")
    expect(htmlNode.value).toContain("export default function ButtonSizes()")
  })
})
