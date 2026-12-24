import { Col, Row, Text, createSignal, defineShaderPaint, interact, rawColor, signal } from "@sunglint/ui"
import { Button, Slider } from "@sunglint/components"

const lightFieldShader = defineShaderPaint({
  name: "docs-gpu-light-field",
  uniformWords: 12,
  usesTime: true,
  fields: [
    { name: "primary", kind: "vec4f", offset: 0 },
    { name: "secondary", kind: "vec4f", offset: 4 },
    { name: "pointer", kind: "vec2f", offset: 8 },
    { name: "intensity", kind: "f32", offset: 10 },
    { name: "active", kind: "f32", offset: 11 },
  ] as const,
  wgsl: /* wgsl */ `
var<private> lfSize: vec2f;
var<private> lfPrimary: vec4f;
var<private> lfSecondary: vec4f;
var<private> lfPointer: vec2f;
var<private> lfIntensity: f32;
var<private> lfActive: f32;
var<private> lfTime: f32;

fn preparePaint(offset: u32, size: vec2f, _scale: f32) {
  lfSize = size;
  lfPrimary = vec4f(
    bitcast<f32>(sunglintPaintWord(offset + 0u)),
    bitcast<f32>(sunglintPaintWord(offset + 1u)),
    bitcast<f32>(sunglintPaintWord(offset + 2u)),
    bitcast<f32>(sunglintPaintWord(offset + 3u)),
  );
  lfSecondary = vec4f(
    bitcast<f32>(sunglintPaintWord(offset + 4u)),
    bitcast<f32>(sunglintPaintWord(offset + 5u)),
    bitcast<f32>(sunglintPaintWord(offset + 6u)),
    bitcast<f32>(sunglintPaintWord(offset + 7u)),
  );
  lfPointer = vec2f(
    bitcast<f32>(sunglintPaintWord(offset + 8u)),
    bitcast<f32>(sunglintPaintWord(offset + 9u)),
  );
  lfIntensity = bitcast<f32>(sunglintPaintWord(offset + 10u));
  lfActive = bitcast<f32>(sunglintPaintWord(offset + 11u));
  lfTime = bitcast<f32>(sunglintPaintWord(offset + 12u));
}

fn shade(uv: vec2f) -> vec4f {
  let aspect = lfSize.x / max(lfSize.y, 1.0);
  let p = vec2f(uv.x * aspect, uv.y);
  let t = lfTime * 0.85;

  // Two drifting ambient light emitters + one interactive pointer beam
  let orbA = vec2f((0.28 + 0.16 * sin(t * 0.9)) * aspect, 0.34 + 0.18 * cos(t * 0.7));
  let orbB = vec2f((0.74 + 0.15 * cos(t * 0.65)) * aspect, 0.68 + 0.16 * sin(t * 0.8));
  let cursorPt = vec2f(lfPointer.x * aspect, lfPointer.y);

  let dA = length(p - orbA);
  let dB = length(p - orbB);
  let dC = length(p - cursorPt);

  let glowA = exp(-dA * dA * 2.8) * 0.85;
  let glowB = exp(-dB * dB * 3.1) * 0.78;
  let beam = exp(-dC * dC * 7.5) * (0.45 + 0.75 * lfActive);
  let caustic = pow(max(0.0, 1.0 - abs(sin((uv.x * 3.4 - uv.y * 2.1 + t * 0.45) * 3.14159))), 6.0) * 0.14;

  let base = vec3f(0.045, 0.062, 0.095);
  var rgb = base;
  rgb += lfPrimary.rgb * (glowA + beam * 0.65) * lfIntensity;
  rgb += lfSecondary.rgb * (glowB + caustic) * lfIntensity;
  rgb += vec3f(0.95, 0.98, 1.0) * (beam * 0.32 * lfIntensity);

  // Subtle top specular rim across the rounded surface
  let edgeY = min(uv.y, 1.0 - uv.y);
  let rim = exp(-edgeY * 26.0) * 0.12 * lfIntensity;
  return vec4f(clamp(rgb + vec3f(rim), vec3f(0.0), vec3f(1.0)), 1.0);
}
`,
})

const PRESETS = [
  { id: "nacre", label: "Nacre Pearl", a: rawColor("#38bdf8"), b: rawColor("#a78bfa") },
  { id: "solar", label: "Solar Glow", a: rawColor("#fb923c"), b: rawColor("#f43f5e") },
  { id: "emerald", label: "Aurora Mint", a: rawColor("#2dd4bf"), b: rawColor("#3b82f6") },
] as const

export default function GpuLightShaderDemo() {
  const [preset, setPreset] = createSignal<string>("nacre")
  const [intensityVal, setIntensityVal] = createSignal(1.0)
  const [paused, setPaused] = createSignal(false)

  const colorA = signal(PRESETS[0].a)
  const colorB = signal(PRESETS[0].b)
  const ptrX = signal(0.52)
  const ptrY = signal(0.46)
  const intensity = signal(1.0)
  const active = signal(0)
  const pausedSig = signal(false)

  // Bound once — pointer moves and slider changes stream 4-byte uniform words directly to the GPU.
  const lightFill = lightFieldShader.bind(
    { primary: colorA, secondary: colorB, pointer: [ptrX, ptrY], intensity, active },
    { paused: pausedSig },
  )

  return (
    <Col class="gap-3">
      <Row class="items-center justify-between gap-2 flex-wrap">
        <Row class="items-center gap-1.5">
          {PRESETS.map(p => (
            <Button size="sm" variant={preset() === p.id ? "default" : "outline"} onPress={() => {
                setPreset(p.id)
                colorA.set(p.a)
                colorB.set(p.b)
              }}>{p.label}</Button>
          ))}
        </Row>
        <Button size="sm" variant="outline" onPress={() => {
            const next = !paused()
            setPaused(next)
            pausedSig.set(next)
          }}>{paused() ? "Resume" : "Pause"}</Button>
      </Row>

      <Col
        class="surface-card h-[176px] rounded-2xl p-5 justify-between"
        style={{
          fill: lightFill,
          border: { width: 1, color: rawColor("#ffffff26") },
        }}
        onPointerEnter={() => active.set(1)}
        onPointerLeave={() => active.set(0)}
        interact={interact(target => target.on("pointermove", e => {
          if (e.size.width > 0 && e.size.height > 0) {
            ptrX.set(Math.max(0, Math.min(1, e.position.x / e.size.width)))
            ptrY.set(Math.max(0, Math.min(1, e.position.y / e.size.height)))
          }
        }))}
      >
        <Row class="items-center justify-between">
          <Row class="h-5 px-2 items-center rounded-full bg-panel border border-border">
            <Text text="defineShaderPaint · WGSL" class="text-xs font-medium leading-none text-text" />
          </Row>
          <Text text="Move pointer to steer light" class="text-xs font-mono" color={rawColor("#ffffffbf")} />
        </Row>
        <Col class="gap-1">
          <Text text="GPU Light Field Surface" class="text-lg font-bold" color={rawColor("#ffffff")} />
          <Text
            text="Custom WGSL fragment shader bound directly to style.fill — inheriting SDF rounded corners, borders, and zero-layout 120 FPS uniform streaming."
            class="text-xs leading-relaxed"
            color={rawColor("#ffffffcc")}
          />
        </Col>
      </Col>

      <Row class="items-center gap-3">
        <Text text="Light Intensity" class="text-xs font-medium text-muted-text" />
        <Slider
          grow={1}
          min={0.3}
          max={1.6}
          step={0.05}
          value={intensityVal()}
          onChange={(v: number) => {
            setIntensityVal(v)
            intensity.set(v)
          }}
        />
        <Text text={`${Math.round(intensityVal() * 100)}%`} class="w-10 text-xs font-mono tabular-nums text-text" />
      </Row>
    </Col>
  )
}
