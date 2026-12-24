import {
  Canvas, CanvasLayer, Col, Row, Text,
  createEffect, createSignal, defineCustomPass, onCleanup, useCustomPassHost, withAlpha,
  type CustomPassHandle,
} from "@sunglint/ui"
import { Button } from "@sunglint/components"

const DOT_COUNT = 24

const orbitDotsPass = defineCustomPass({
  name: "docs-orbit-dots",
  topology: "triangle-list",
  hasCompute: true,
  wgsl: /* wgsl */ `
    struct PassViewport { origin: vec2f, size: vec2f, scale: f32, time: f32, params0: f32, params1: f32 }
    struct VertexOut { @builtin(position) pos: vec4f, @location(0) local: vec2f, @location(1) hue: f32 }

    @group(0) @binding(0) var<uniform> vp: PassViewport;
    @group(0) @binding(2) var<storage, read> dots: array<vec4f>;
    @group(0) @binding(4) var<storage, read_write> rwDots: array<vec4f>;

    @compute @workgroup_size(64)
    fn cs(@builtin(global_invocation_id) gid: vec3u) {
      let i = gid.x;
      if (i >= ${DOT_COUNT}u) { return; }
      let phase = f32(i) * (6.283185 / f32(${DOT_COUNT})) + vp.time * max(0.2, vp.params0);
      let radius = 0.34 + 0.24 * sin(phase * 2.0 + vp.time * 0.7);
      rwDots[i] = vec4f(cos(phase) * radius * 1.4, sin(phase) * radius, f32(i) / f32(${DOT_COUNT}), 1.0);
    }

    @vertex
    fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VertexOut {
      let corners = array<vec2f, 6>(
        vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
        vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
      );
      let d = dots[iid];
      let c = corners[vid];
      let aspect = max(1.0, vp.size.x) / max(1.0, vp.size.y);
      let r = 0.045;
      var out: VertexOut;
      out.pos = vec4f(d.x + (c.x * r) / aspect, d.y + c.y * r, 0.0, 1.0);
      out.local = c;
      out.hue = d.z;
      return out;
    }

    @fragment
    fn fs(in: VertexOut) -> @location(0) vec4f {
      let alpha = 1.0 - smoothstep(0.65, 1.0, length(in.local));
      let col = mix(vec3f(0.22, 0.74, 0.98), vec3f(0.66, 0.52, 0.98), in.hue);
      return vec4f(col * alpha, alpha);
    }
  `,
})

const INITIAL_SPEED = 1.2

export default function CustomPassDemo() {
  const hostSignal = useCustomPassHost()
  const [speed, setSpeed] = createSignal(INITIAL_SPEED)
  const [handle, setHandle] = createSignal<CustomPassHandle | undefined>(undefined)

  let activeHost = hostSignal.get()
  let activeHandle: CustomPassHandle | undefined
  let activeBuf: ReturnType<NonNullable<typeof activeHost>["createStorageBuffer"]> | undefined

  createEffect(() => {
    const host = hostSignal.get()
    if (!host) {
      setHandle(undefined)
      return
    }
    const buf = host.createStorageBuffer(DOT_COUNT * 16)
    host.writeStorageBuffer(buf, 0, new Uint8Array(DOT_COUNT * 16))
    const next = host.createCustomPass(orbitDotsPass, {
      vertexCount: 6,
      instanceCount: DOT_COUNT,
      data0: buf,
      rwData: buf,
      workgroups: [1, 1, 1],
      params: [INITIAL_SPEED, 0],
    })
    activeHost = host
    activeHandle = next
    activeBuf = buf
    setHandle(next)
    host.requestPresent()

    onCleanup(() => {
      host.releaseCustomPass(next)
      host.releaseStorageBuffer(buf)
      if (activeHandle === next) {
        activeHandle = undefined
        activeBuf = undefined
      }
      setHandle(undefined)
    })
  })

  createEffect(() => {
    const s = speed()
    if (activeHost && activeHandle && activeBuf !== undefined) {
      activeHost.updateCustomPass(activeHandle, {
        vertexCount: 6,
        instanceCount: DOT_COUNT,
        data0: activeBuf,
        rwData: activeBuf,
        workgroups: [1, 1, 1],
        params: [s, 0],
      })
      activeHost.requestPresent()
    }
  })

  return (
    <Col class="gap-3">
      <Row class="items-center justify-between gap-2">
        <Text class="text-xs font-mono text-muted-text">
          {handle() ? "WebGPU CustomPassHost active" : "Requires WebGPU CustomPassHost (shows 2D fallback otherwise)"}
        </Text>
        <Row class="gap-1.5">
          {[0.6, 1.2, 2.4].map(val => (
            <Button size="sm" variant={speed() === val ? "default" : "outline"} onPress={() => setSpeed(val)}>{`${val}x`}</Button>
          ))}
        </Row>
      </Row>

      <Canvas
        height={172}
        clip
        style={{ fill: "surface", radius: 12, border: { width: 1, color: "border" } }}
      >
        <CanvasLayer customPass={handle()} />
        <CanvasLayer
          pointerEvents="none"
          draw={(ctx, { width, height }) => {
            ctx.drawLine(16, height / 2, width - 16, height / 2, withAlpha(ctx.theme.colors.border, 0.5), 1)
            ctx.fillText(
              handle() ? `${DOT_COUNT} compute particles · ${speed()}x` : "2D HUD layer (enable WebGPU for @compute pass)",
              14,
              14,
              { font: "11px monospace", color: "mutedText" },
            )
          }}
        />
      </Canvas>
    </Col>
  )
}
