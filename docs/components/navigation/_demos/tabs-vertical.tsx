import { Col, Text, createSignal } from "@sunglint/ui"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@sunglint/components"

export default function TabsVerticalDemo() {
  const [section, setSection] = createSignal("renderer")

  return (
    <Col minHeight={200} class="p-4 rounded-xl bg-surface border border-border">
      <Tabs value={section()} onChange={setSection} orientation="vertical" variant="underline">
        <TabsList width={148}>
          <TabsTrigger value="renderer">Renderer</TabsTrigger>
          <TabsTrigger value="typography">Typography</TabsTrigger>
          <TabsTrigger value="accessibility">Accessibility</TabsTrigger>
          <TabsTrigger value="shortcuts">Shortcuts</TabsTrigger>
        </TabsList>

        <TabsContent value="renderer">
          <Col class="p-3.5 gap-1.5 rounded-lg bg-panel border border-border">
            <Text text="GPU Pipeline" class="text-sm font-medium text-text" />
            <Text
              text="Instanced SDF primitives with WebGPU / Metal backends and automatic MSAA compositing."
              class="text-xs text-muted-text"
            />
          </Col>
        </TabsContent>

        <TabsContent value="typography">
          <Col class="p-3.5 gap-1.5 rounded-lg bg-panel border border-border">
            <Text text="Subpixel Text Atlas" class="text-sm font-medium text-text" />
            <Text
              text="HarfBuzz shaping and dynamic glyph packing with fractional DPR scaling."
              class="text-xs text-muted-text"
            />
          </Col>
        </TabsContent>

        <TabsContent value="accessibility">
          <Col class="p-3.5 gap-1.5 rounded-lg bg-panel border border-border">
            <Text text="Semantic Mirrors" class="text-sm font-medium text-text" />
            <Text
              text="Screen readers and keyboard navigation stay synchronized via native host accessibility trees."
              class="text-xs text-muted-text"
            />
          </Col>
        </TabsContent>

        <TabsContent value="shortcuts">
          <Col class="p-3.5 gap-1.5 rounded-lg bg-panel border border-border">
            <Text text="Keyboard Navigation" class="text-sm font-medium text-text" />
            <Text
              text="Use ArrowUp / ArrowDown, Home, and End to move between vertical tabs."
              class="text-xs text-muted-text"
            />
          </Col>
        </TabsContent>
      </Tabs>
    </Col>
  )
}
