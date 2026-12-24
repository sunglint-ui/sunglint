import { fileURLToPath } from "node:url"
import { Col, For, Image, Layers, Rect, Row, Text, rawColor } from "@sunglint/ui"
import { frame, hostsAt, stage } from "./timeline"
import { during, mix, time } from "./time"

/** Pictures of the editor in real windows and in a real browser, all of the same scene at 1100 × 700. */
const hosts = [
  { name: "macOS", renderer: "Metal", file: "macos" },
  { name: "Windows", renderer: "Direct3D 12", file: "windows" },
  { name: "Linux", renderer: "Vulkan", file: "linux" },
  { name: "Browser", renderer: "WebGPU", file: "browser" },
] as const
const each = 1.1, top = 62
const size = { width: frame.width, height: frame.width * 700 / 1100 }
/** Each picture is uncovered from the left, over the one before. */
const uncovered = (index: number) => index === 0 ? 1 : during(hostsAt + index * each - 0.2, hostsAt + index * each + 0.2)
const active = (index: number) => uncovered(index) * (1 - (index + 1 < hosts.length ? uncovered(index + 1) : 0))

export function Hosts() {
  return (
    <Layers width={stage.width} height={stage.height} alignment="topStart">
      <For each={hosts}>
        {(host, index) => (
          <Layers width={mix(0, size.width, uncovered(index()))} height={size.height} clip alignment="topStart" transform={{ translateX: frame.x, translateY: top }}>
            <Image src={fileURLToPath(new URL(`../pictures/${host.file}.png`, import.meta.url))} width={size.width} minWidth={size.width} height={size.height} maxPixelSize={2200} />
          </Layers>
        )}
      </For>
      <For each={hosts}>
        {(_, index) => (
          <Rect width={2} height={size.height} style={{ fill: rawColor("#f2c14e") }} opacity={index() ? Math.sin(Math.PI * uncovered(index())) : 0}
            transform={{ translateX: frame.x + size.width * uncovered(index()) - 1, translateY: top }} />
        )}
      </For>
      <Rect width={stage.width} height={190} transform={{ translateY: stage.height - 190 }}
        style={{ fill: { kind: "linear-gradient", direction: "bottom", from: rawColor("#07131d00"), to: rawColor("#07131d") } }} />
      <Row width={stage.width} height={top} class="items-center justify-center gap-10">
        <For each={hosts}>
          {(host, index) => (
            <Col class="items-center" opacity={mix(0.42, 1, active(index()))}>
              <Text text={host.name} class="text-[17px] font-semibold" lineHeight={21} color={rawColor("#eef5f7")} />
              <Text text={host.renderer} class="text-[12px] font-medium" lineHeight={16} color={rawColor("#f2c14e")} opacity={active(index())} />
            </Col>
          )}
        </For>
      </Row>
    </Layers>
  )
}
