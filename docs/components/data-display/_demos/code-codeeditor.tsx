import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Button, CodeEditor, type CodeCursorPosition, type CodeLanguage } from "@sunglint/components"

const SAMPLES: Record<"markdown" | "typescript" | "wgsl", string> = {
  markdown: `# Sunglint Markdown

> Built with **Setup-once TSX** and GPU *SDF* text rendering.

- Supports \`inline code\`, [links](https://sunglint-ui.github.io/sunglint/), and nested fences
- Press \`Tab\` / \`Shift+Tab\` to indent lines

\`\`\`ts
export const ready = true
\`\`\``,
  typescript: `import { signal } from "@sunglint/ui"

export function createCounter(initial = 0) {
  const count = signal(initial)
  return {
    get: () => count.get(),
    inc: () => count.set(count.get() + 1),
  }
}`,
  wgsl: `@group(0) @binding(0) var<uniform> vp: vec4f;

@fragment
fn fs(@location(0) uv: vec2f) -> @location(0) vec4f {
  let glow = smoothstep(0.0, 1.0, uv.x);
  return vec4f(glow, 0.45, 0.95, 1.0);
}`,
}

export default function CodeEditorDemo() {
  const [lang, setLang] = createSignal<"markdown" | "typescript" | "wgsl">("markdown")
  const [source, setSource] = createSignal(SAMPLES.markdown)
  const [cursor, setCursor] = createSignal<CodeCursorPosition>({ line: 1, column: 1, offset: 0, selectionLength: 0 })

  const selectLanguage = (next: "markdown" | "typescript" | "wgsl") => {
    setLang(next)
    setSource(SAMPLES[next])
  }

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between gap-2">
        <Row class="items-center gap-1.5">
          {(["markdown", "typescript", "wgsl"] as const).map(item => (
            <Button size="sm" variant={lang() === item ? "default" : "outline"} onPress={() => selectLanguage(item)}>{item}</Button>
          ))}
        </Row>
        <Text
          text={`Ln ${cursor().line}, Col ${cursor().column}`}
          class="text-xs font-mono tabular-nums text-muted-text"
        />
      </Row>

      <CodeEditor
        value={source()}
        onChange={setSource}
        onCursorChange={setCursor}
        language={lang() as CodeLanguage}
        height={220}
        lineNumbers
        highlightActiveLine
        wrap
        ariaLabel="Interactive code editor"
      />
    </Col>
  )
}
