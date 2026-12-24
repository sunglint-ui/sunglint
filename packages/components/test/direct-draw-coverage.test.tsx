/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Row, Text, createSignal, type Child } from "@sunglint/ui"
import { createScene, type FrameStats } from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { createDefaultSharedSceneBackend } from "../../ui/src/runtime/scene-wasm"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Button,
  Chart,
  Checkbox,
  ColorPicker,
  DatePicker,
  Dialog,
  DialogBody,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Markdown,
  Select,
  Slider,
  Switch,
  Table,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  type TableColumn,
} from "../src"

function assertDirectDrawScene(
  name: string,
  factory: () => Child,
  interact?: (input: HeadlessInput, flush: () => void) => void,
): void {
  const backend = createDefaultSharedSceneBackend()
  const resources = headlessResources()
  const viewport = { width: 960, height: 640, scale: 1 }
  let pending: ((now: number) => void) | undefined
  let now = 0
  let input!: HeadlessInput
  const frames: FrameStats[] = []

  const scene = createScene({
    ...resources,
    text: headlessText,
    theme: { get: () => darkTheme },
    sharedBackend: backend,
    viewport: () => viewport,
    requestFrame(cb) {
      pending = cb
      return () => {
        if (pending === cb) pending = undefined
      }
    },
    connectInput(interaction) {
      return (input = new HeadlessInput(interaction, () => viewport, headlessText, () => {}))
    },
    onFrame(stats) {
      frames.push(stats)
    },
    onError(err) {
      throw err
    },
  })

  const flush = () => {
    for (let i = 0; i < 12 && pending; i++) {
      const cb = pending
      pending = undefined
      cb((now += 16))
    }
  }

  try {
    scene.update(factory)
    flush()
    interact?.(input, flush)
    expect(frames.length, `${name}: expected at least 1 rendered frame`).toBeGreaterThan(0)
    const fallbackFrames = frames.filter(f => f.directDraw !== true)
    expect(
      fallbackFrames.length,
      `${name}: expected 0 PaintTree fallbacks, got ${fallbackFrames.length}/${frames.length}`,
    ).toBe(0)
  } finally {
    scene.dispose()
    backend.dispose()
  }
}

describe("@sunglint/components 100% Rust DirectDraw coverage gate (Phase S10-5A)", () => {
  test("core controls (Button, Input, Checkbox, Switch, Slider) render 100% on DirectDraw", () => {
    const [val, setVal] = createSignal("hello")
    const [checked, setChecked] = createSignal(false)
    const [slider, setSlider] = createSignal(40)
    assertDirectDrawScene(
      "core-controls",
      () => (
        <Col gap={8} padding={12}>
          <Row gap={8}>
            <Button onPress={() => setChecked(c => !c)}>Primary</Button>
            <Button variant="outline" disabled>Disabled</Button>
          </Row>
          <Input value={val()} onChange={setVal} placeholder="Type here" />
          <Checkbox checked={checked()} onChange={setChecked} label="Accept" />
          <Switch checked={checked()} onChange={setChecked} label="Enable" />
          <Slider value={slider()} min={0} max={100} onChange={setSlider} />
        </Col>
      ),
      (input, flush) => {
        input.hover({ x: 30, y: 24 })
        flush()
        input.click({ x: 30, y: 24 })
        flush()
      },
    )
  })

  test("navigation & disclosure (Tabs, Accordion/Collapse) render 100% on DirectDraw", () => {
    const [tab, setTab] = createSignal("a")
    const [acc, setAcc] = createSignal<string | undefined>("one")
    assertDirectDrawScene(
      "tabs-accordion",
      () => (
        <Col gap={12} padding={12} width={400}>
          <Tabs value={tab()} onChange={setTab}>
            <TabsList>
              <TabsTrigger value="a">Overview</TabsTrigger>
              <TabsTrigger value="b">Metrics</TabsTrigger>
            </TabsList>
            <TabsContent value="a"><Text>Overview body</Text></TabsContent>
            <TabsContent value="b"><Text>Metrics body</Text></TabsContent>
          </Tabs>
          <Accordion value={acc()} onChange={setAcc}>
            <AccordionItem value="one">
              <AccordionTrigger>Section 1</AccordionTrigger>
              <AccordionContent><Text>Details 1</Text></AccordionContent>
            </AccordionItem>
            <AccordionItem value="two">
              <AccordionTrigger>Section 2</AccordionTrigger>
              <AccordionContent><Text>Details 2</Text></AccordionContent>
            </AccordionItem>
          </Accordion>
        </Col>
      ),
      (_input, flush) => {
        setTab("b")
        setAcc("two")
        flush()
        setAcc(undefined)
        flush()
      },
    )
  })

  test("overlays & pickers (Dialog, Select, DropdownMenu, DatePicker, ColorPicker) render 100% on DirectDraw", () => {
    const [openDialog, setOpenDialog] = createSignal(true)
    const [selected, setSelected] = createSignal<string | undefined>("opt1")
    const [menuOpen, setMenuOpen] = createSignal(true)
    const [date, setDate] = createSignal<string | undefined>("2026-06-15")
    const [color, setColor] = createSignal("#3b82f6")
    assertDirectDrawScene(
      "overlays-pickers",
      () => (
        <Col gap={10} padding={12} width={500}>
          <Select
            value={selected()}
            onChange={setSelected}
            options={[
              { value: "opt1", label: "Alpha" },
              { value: "opt2", label: "Beta" },
            ]}
          />
          <DropdownMenu open={menuOpen()} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger>
              <Button>Actions</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent width={180}>
              <DropdownMenuItem onSelect={() => {}}>Rename</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => {}}>Delete</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <DatePicker width={220} value={date()} onChange={setDate} />
          <ColorPicker width={180} showAlpha value={color()} onChange={setColor} />
          <Dialog open={openDialog()} onOpenChange={setOpenDialog}>
            <DialogHeader>
              <DialogTitle>Confirm Action</DialogTitle>
            </DialogHeader>
            <DialogBody>
              <Button onPress={() => setOpenDialog(false)}>Close</Button>
            </DialogBody>
          </Dialog>
        </Col>
      ),
      (_input, flush) => {
        setOpenDialog(false)
        setMenuOpen(false)
        flush()
      },
    )
  })

  test("data & rich content (Table, Markdown, Chart) render 100% on DirectDraw", () => {
    interface RowData {
      readonly id: string
      readonly name: string
      readonly value: number
    }
    const rows: readonly RowData[] = Array.from({ length: 20 }, (_, i) => ({
      id: String(i),
      name: `Row ${i}`,
      value: i * 10,
    }))
    const columns: readonly TableColumn<RowData>[] = [
      { key: "name", header: "Name", width: 160 },
      { key: "value", header: "Value", width: 120, align: "right" },
    ]
    assertDirectDrawScene("data-rich", () => (
      <Col gap={12} padding={12} width={600} height={500}>
        <Table height={160} data={rows} rowKey={r => r.id} columns={columns} />
        <Markdown source={"# Heading\n\nParagraph with **bold** and [link](https://sunglint.dev)."} />
        <Chart
          width={320}
          height={120}
          x={new Float32Array([0, 1, 2, 3])}
          series={[{ kind: "line", y: new Float32Array([12, 18, 15, 22]), color: "#38bdf8" }]}
        />
      </Col>
    ))
  })
})
