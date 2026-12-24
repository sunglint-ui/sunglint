import { Col, Layers, Rect, Row, Show, Text, createMemo, rawColor, type Child } from "@sunglint/ui"
import { EditorTheme } from "../../editor/src/theme"
import { Writing, codeActs } from "./code"
import { Components } from "./components"
import { Editor, editorActs } from "./editor"
import { Hosts } from "./hosts"
import type { Act, Performance } from "./performance"
import { Sea, markMoment, type SeaState } from "./sea"
import { clamp, during, mix, time, visible } from "./time"
import { codeAt, componentsAt, duration, editorAt, endingAt, hostsAt, stage } from "./timeline"

const fade = 0.35

/** How far the sea has come in its loop. It calms down when its light has found the mark. */
function travelled(t: number): number {
  const fast = 1 / 11, slow = 1 / 90, from = endingAt + 0.5, to = endingAt + 1.6
  const slowing = clamp(t, from, to) - from
  return fast * Math.min(t, from) + fast * slowing + (slow - fast) * slowing ** 2 / (2 * (to - from)) + slow * Math.max(0, t - to)
}

/** Behind everything lies the sea. At the end, its light finds the mark. */
function water(): SeaState {
  const t = time(), end = during(endingAt - 0.2, endingAt + 1.2, t)
  return {
    x: mix(480, 279, end), y: mix(270, 262, end), unit: mix(260, 196, end),
    moment: markMoment + travelled(t) - travelled(endingAt + 2.8),
    path: during(endingAt - 0.2, endingAt + 1.3, t), alpha: mix(0.4, 1, end),
    quiet: { x: 640, y: 270, width: 380, height: 150, amount: end },
  }
}

/** Something that is there from one second to another. It is made a little earlier, so that it is complete when it shows. */
function Scene(props: { from: number; to: number; children: () => Child }) {
  const there = createMemo(() => time() >= props.from - 0.5 && time() <= props.to + fade)
  const current = createMemo(() => time() >= props.from && time() < props.to)
  const opacity = () => (props.from ? during(props.from, props.from + fade) : 1) * (1 - during(props.to, props.to + fade))
  return (
    <Show when={there()}>
      <Layers width={stage.width} height={stage.height} alignment="topStart" opacity={opacity()} pointerEvents={current() ? "auto" : "none"}>{props.children()}</Layers>
    </Show>
  )
}

function Caption(props: { from: number; to: number; text: string }) {
  return (
    <Row width={stage.width} class="justify-center" opacity={visible(props.from, props.to, 0.3)} transform={{ translateY: 484 }}>
      <Text text={props.text} color={rawColor("#eef5f7")} class="text-[26px] font-semibold tracking-tight" lineHeight={34} />
    </Row>
  )
}

function Ending() {
  const shown = (delay: number) => during(endingAt + delay, endingAt + delay + 0.6)
  return (
    <Col class="gap-1" transform={{ translateX: 462, translateY: 188 }}>
      <Text text="Sunglint" class="text-[70px] font-bold tracking-tight" lineHeight={78} color={rawColor("#f7fafb")} opacity={shown(0.6)} />
      <Text text="One TSX app, drawn on the GPU." class="text-[19px]" lineHeight={28} color={rawColor("#a9c0c8")} opacity={shown(0.8)} />
      <Row class="pt-3" opacity={shown(1.1)}>
        <Row class="items-center h-10 px-4 rounded-lg" style={{ fill: rawColor("#0a1820"), border: { width: 1, color: rawColor("#f2c14e66") } }}>
          <Text text="bun create sunglint my-app" class="font-mono text-[17px]" color={rawColor("#f2c14e")} />
        </Row>
      </Row>
    </Col>
  )
}

function Pointer(props: { performance: Performance }) {
  const place = () => props.performance.pointer(time())
  return (
    <Rect width={26} height={26} pointerEvents="none" opacity={place().shown} transform={{ translateX: place().x - 4, translateY: place().y - 3, scale: place().down ? 0.86 : 1 }}
      draw={canvas => canvas.drawSvg(
        '<svg viewBox="0 0 26 26"><path d="M5 3l15.5 9.2-7 1.6-3.7 6.4z" fill="#fff" stroke="#0b1720" stroke-width="1.6" stroke-linejoin="round"/></svg>', 0, 0, 26, 26)} />
  )
}

export function Film(props: { performance: Performance }) {
  return (
    <Layers width={stage.width} height={stage.height} alignment="topStart">
      <Rect width={stage.width} height={stage.height}
        style={{ fill: { kind: "linear-gradient", direction: "bottom", from: rawColor("#12303f"), to: rawColor("#07131d") } }} />
      <Sea width={stage.width} height={stage.height} state={water()} />
      <Scene from={editorAt} to={hostsAt}>{() => <Editor />}</Scene>
      <Scene from={hostsAt} to={codeAt}>{() => <Hosts />}</Scene>
      <Scene from={codeAt} to={componentsAt}>{() => <EditorTheme><Writing /></EditorTheme>}</Scene>
      <Scene from={componentsAt} to={endingAt}>{() => <Components />}</Scene>
      <Scene from={endingAt} to={duration + 1}>{() => <Ending />}</Scene>
      <Caption from={0.1} to={2.5} text="Drawn without the DOM." />
      <Caption from={2.6} to={hostsAt} text="Text, layout and input, drawn on the GPU." />
      <Caption from={hostsAt + 0.1} to={codeAt} text="One codebase. Desktop and browser." />
      <Caption from={codeAt + 0.1} to={componentsAt} text="Write it in TSX." />
      <Caption from={componentsAt + 0.1} to={endingAt} text="Components included." />
      <Pointer performance={props.performance} />
    </Layers>
  )
}

export const acts: readonly Act[] = [...editorActs, ...codeActs]
