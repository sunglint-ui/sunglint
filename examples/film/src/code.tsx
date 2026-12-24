import { Col, Row, Text, createMemo, createSignal, rawColor } from "@sunglint/ui"
import { Button, Code, Input } from "@sunglint/components"
import type { Act } from "./performance"
import { codeAt, stage } from "./timeline"
import { clamp, during, mix, time } from "./time"

/** The code is written, and what it describes appears beside it and works. */
const source = `export function App() {
  const [name, setName] = createSignal("World")
  const [count, setCount] = createSignal(0)

  return (
    <Col class="w-72 gap-4 p-6 rounded-xl bg-panel">
      <Text class="text-xl" text={\`Hello, \${name()}!\`} />
      <Input value={name()} onChange={setName} />
      <Button onPress={() => setCount(n => n + 1)}>
        {\`Clicked \${count()} times\`}
      </Button>
    </Col>
  )
}`
const typing = { from: codeAt + 0.3, to: codeAt + 2.1 }
const typed = (t = time()) => Math.floor(source.length * clamp((t - typing.from) / (typing.to - typing.from)))
/** When the typing has passed this piece of the code. */
const writtenAt = (piece: string) => mix(typing.from, typing.to, (source.indexOf(piece) + piece.length) / source.length)
const lineOf = (piece: string) => source.slice(0, source.indexOf(piece)).split("\n").length

const [name, setName] = createSignal("World")
const [count, setCount] = createSignal(0)
const [changed, setChanged] = createSignal<{ line: number; at: number }>({ line: 0, at: -9 })
const rename = (next: string) => { setName(next); setChanged({ line: lineOf("Hello,"), at: time() }) }
const press = () => { setCount(n => n + 1); setChanged({ line: lineOf("Clicked"), at: time() }) }

/** What the code says, each part from when it is written. */
function App() {
  const shown = (piece: string) => { const at = writtenAt(piece); return during(at, at + 0.3) }
  return (
    <Col class="w-72 gap-4 p-6 rounded-xl bg-panel" opacity={shown("bg-panel\">")}>
      <Text class="text-xl" text={`Hello, ${name()}!`} opacity={shown("!`} />")} />
      <Col opacity={shown("{setName} />")}><Input value={name()} onChange={rename} /></Col>
      <Col opacity={shown("</Button>")}><Button onPress={press}>{`Clicked ${count()} times`}</Button></Col>
    </Col>
  )
}

export function Writing() {
  // The empty lines keep the line numbers, and with them the code, in one place.
  const code = createMemo(() => source.slice(0, typed()) + source.slice(typed()).replace(/[^\n]/g, " "))
  const lit = createMemo(() => time() - changed().at < 0.45 ? changed().line : 0)
  return (
    <Row width={stage.width} height={stage.height - 40} class="items-center justify-center gap-12">
      <Col width={504} height={364} class="rounded-xl shadow-xl" style={{ fill: rawColor("#0b1720"), border: { width: 1, color: rawColor("#ffffff14") } }}>
        <Row class="items-center px-4 h-8"><Text text="app.tsx" class="text-xs font-mono text-muted-text" /></Row>
        <Code code={code()} language="tsx" variant="flush" lineNumbers padding={12} font="400 13px ui-monospace, SFMono-Regular, Menlo, monospace"
          lineHeight={21.5} lineBackground={line => line.lineNumber === lit() ? rawColor("#f0b95230") : undefined} />
      </Col>
      <App />
    </Row>
  )
}

const used = typing.to + 0.05
/** The input and the button are used as soon as both are there. */
export const codeActs: readonly Act[] = [
  { at: codeAt + 1.2, move: [880, 420], takes: 0.01 },
  { at: used - 0.3, move: [690, 251], takes: 0.45 },
  { at: used + 0.25, press: true, times: 2 },
  { at: used + 0.55, type: "Sunglint", every: 0.06 },
  { at: used + 1.05, move: [752, 303], takes: 0.35 },
  { at: used + 1.45, press: true },
  { at: used + 1.7, press: true },
  { at: used + 1.95, press: true },
  { at: used + 2.2, hide: true },
]
