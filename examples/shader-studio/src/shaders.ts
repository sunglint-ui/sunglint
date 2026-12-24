import { defineCustomPass, defineShaderPaint, type PaintShader } from "@sunglint/ui"

/**
 * Portable `defineShaderPaint` fragment shader: silky multi-layered aurora ribbon material
 * that binds directly to any `<Rect>`, `<Col>`, or `<Canvas>` fill with full SDF border-radius clipping.
 */
export const auroraShader = defineShaderPaint({
  name: "shader-studio-aurora",
  uniformWords: 12,
  usesTime: true,
  fields: [
    { name: "colorA", kind: "vec4f", offset: 0 },
    { name: "colorB", kind: "vec4f", offset: 4 },
    { name: "speed", kind: "f32", offset: 8 },
    { name: "frequency", kind: "f32", offset: 9 },
    { name: "intensity", kind: "f32", offset: 10 },
    { name: "warp", kind: "f32", offset: 11 },
  ] as const,
  wgsl: /* wgsl */ `
struct AuroraUniforms {
  colorA: vec4f,
  colorB: vec4f,
  speed: f32,
  frequency: f32,
  intensity: f32,
  warp: f32,
}
var<private> auroraSize: vec2f;
var<private> auroraTime: f32;
var<private> auroraU: AuroraUniforms;

fn preparePaint(offset: u32, size: vec2f, _scale: f32) {
  auroraSize = size;
  auroraU = AuroraUniforms(
    vec4f(
      bitcast<f32>(sunglintPaintWord(offset + 0u)),
      bitcast<f32>(sunglintPaintWord(offset + 1u)),
      bitcast<f32>(sunglintPaintWord(offset + 2u)),
      bitcast<f32>(sunglintPaintWord(offset + 3u)),
    ),
    vec4f(
      bitcast<f32>(sunglintPaintWord(offset + 4u)),
      bitcast<f32>(sunglintPaintWord(offset + 5u)),
      bitcast<f32>(sunglintPaintWord(offset + 6u)),
      bitcast<f32>(sunglintPaintWord(offset + 7u)),
    ),
    bitcast<f32>(sunglintPaintWord(offset + 8u)),
    bitcast<f32>(sunglintPaintWord(offset + 9u)),
    bitcast<f32>(sunglintPaintWord(offset + 10u)),
    bitcast<f32>(sunglintPaintWord(offset + 11u)),
  );
  auroraTime = bitcast<f32>(sunglintPaintWord(offset + 12u));
}

fn shade(uv: vec2f) -> vec4f {
  let aspect = auroraSize.x / max(auroraSize.y, 1.0);
  let p = vec2f((uv.x - 0.5) * aspect, uv.y - 0.5);
  let t = auroraTime * auroraU.speed;
  let freq = auroraU.frequency;
  let w = auroraU.warp;

  let qx = sin(p.y * freq + t * 0.9) * 0.32 * w + cos((p.x + p.y) * freq * 0.7 - t * 0.6) * 0.22 * w;
  let qy = cos(p.x * freq * 0.85 - t * 0.8) * 0.30 * w + sin((p.x - p.y) * freq * 0.6 + t * 0.5) * 0.20 * w;
  let warped = p + vec2f(qx, qy);

  let wave1 = 0.5 + 0.5 * sin(warped.x * freq * 1.4 + warped.y * freq * 0.9 + t * 1.1);
  let wave2 = 0.5 + 0.5 * cos(warped.x * freq * 0.8 - warped.y * freq * 1.7 - t * 0.75);
  let ribbon = pow(clamp(wave1 * 0.62 + wave2 * 0.55, 0.0, 1.0), 1.35);

  let deep = vec3f(0.04, 0.055, 0.11);
  let blended = mix(auroraU.colorA.rgb, auroraU.colorB.rgb, wave2);
  let sheen = exp(-dot(p - vec2f(-0.18 * aspect, -0.22), p - vec2f(-0.18 * aspect, -0.22)) * 2.4) * 0.22;
  let rgb = clamp(mix(deep, blended, ribbon * auroraU.intensity) + vec3f(sheen), vec3f(0.0), vec3f(1.0));
  return vec4f(rgb, 1.0);
}
`,
})

/**
 * Portable `defineShaderPaint` fragment shader: pointer-reactive concentric interference waves.
 */
export const rippleShader = defineShaderPaint({
  name: "shader-studio-ripple",
  uniformWords: 12,
  usesTime: true,
  fields: [
    { name: "accent", kind: "vec4f", offset: 0 },
    { name: "base", kind: "vec4f", offset: 4 },
    { name: "rings", kind: "f32", offset: 8 },
    { name: "speed", kind: "f32", offset: 9 },
    { name: "center", kind: "vec2f", offset: 10 },
  ] as const,
  wgsl: /* wgsl */ `
struct RippleUniforms {
  accent: vec4f,
  base: vec4f,
  rings: f32,
  speed: f32,
  center: vec2f,
}
var<private> rippleSize: vec2f;
var<private> rippleTime: f32;
var<private> rippleU: RippleUniforms;

fn preparePaint(offset: u32, size: vec2f, _scale: f32) {
  rippleSize = size;
  rippleU = RippleUniforms(
    vec4f(
      bitcast<f32>(sunglintPaintWord(offset + 0u)),
      bitcast<f32>(sunglintPaintWord(offset + 1u)),
      bitcast<f32>(sunglintPaintWord(offset + 2u)),
      bitcast<f32>(sunglintPaintWord(offset + 3u)),
    ),
    vec4f(
      bitcast<f32>(sunglintPaintWord(offset + 4u)),
      bitcast<f32>(sunglintPaintWord(offset + 5u)),
      bitcast<f32>(sunglintPaintWord(offset + 6u)),
      bitcast<f32>(sunglintPaintWord(offset + 7u)),
    ),
    bitcast<f32>(sunglintPaintWord(offset + 8u)),
    bitcast<f32>(sunglintPaintWord(offset + 9u)),
    vec2f(
      bitcast<f32>(sunglintPaintWord(offset + 10u)),
      bitcast<f32>(sunglintPaintWord(offset + 11u)),
    ),
  );
  rippleTime = bitcast<f32>(sunglintPaintWord(offset + 12u));
}

fn shade(uv: vec2f) -> vec4f {
  let aspect = rippleSize.x / max(rippleSize.y, 1.0);
  let delta = vec2f((uv.x - rippleU.center.x) * aspect, uv.y - rippleU.center.y);
  let dist = length(delta);
  let mirror = vec2f((uv.x - (1.0 - rippleU.center.x)) * aspect, uv.y - (1.0 - rippleU.center.y));
  let dist2 = length(mirror);
  let t = rippleTime * rippleU.speed;

  let waveA = 0.5 + 0.5 * sin(dist * rippleU.rings * 6.283185 - t * 3.2);
  let waveB = 0.5 + 0.5 * sin(dist2 * rippleU.rings * 4.712389 - t * 2.4);
  let falloff = exp(-dist * 1.45) * 0.72 + exp(-dist2 * 1.75) * 0.38;
  let crest = pow(clamp((waveA * 0.65 + waveB * 0.35) * falloff + 0.16, 0.0, 1.0), 1.15);

  let core = exp(-dist * dist * 16.0) * 0.45;
  let rgb = clamp(mix(rippleU.base.rgb, rippleU.accent.rgb, crest) + vec3f(core), vec3f(0.0), vec3f(1.0));
  return vec4f(rgb, 1.0);
}
`,
})

export const SHADER_STUDIO_PAINTS: readonly PaintShader[] = [auroraShader, rippleShader]

export const MAX_PARTICLES = 16_384

/**
 * Portable runtime-compiled `defineCustomPass` combining a GPU `@compute` particle integrator
 * with instanced vertex-pulling quads (`@vertex` + `@fragment`) on WebGPU, Metal, and D3D12.
 */
export const particleFieldPass = defineCustomPass({
  name: "shader-studio-particle-field",
  topology: "triangle-list",
  hasCompute: true,
  wgsl: /* wgsl */ `
struct PassViewport {
  origin: vec2f,
  size: vec2f,
  scale: f32,
  time: f32,
  params0: f32,
  params1: f32,
}

struct SimUniforms {
  // pointer.xy = NDC [-1, 1], pointer.z = attract (+1) / repel (-1) / idle (0), pointer.w = dt
  pointer: vec4f,
  // tuning.x = damping, tuning.y = swirl, tuning.z = particleSizePx, tuning.w = activeCount
  tuning: vec4f,
}

struct VertexOut {
  @builtin(position) pos: vec4f,
  @location(0) local: vec2f,
  @location(1) color: vec4f,
}

@group(0) @binding(0) var<uniform> vp: PassViewport;
@group(0) @binding(1) var<uniform> sim: SimUniforms;
@group(0) @binding(2) var<storage, read> particles: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> rwParticles: array<vec4f>;

@compute @workgroup_size(64)
fn cs(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  let count = u32(sim.tuning.w);
  if (idx >= count) {
    return;
  }
  var p = rwParticles[idx];
  let dt = clamp(sim.pointer.w, 0.0, 0.033);
  if (dt <= 0.0) {
    return;
  }

  let swirl = sim.tuning.y;
  let angle = sin(p.y * 2.6 + vp.time * 0.55) + cos(p.x * 2.6 - vp.time * 0.45);
  var acc = vec2f(cos(angle), sin(angle)) * (0.45 * swirl);

  // Subtle orbital curl around the center so the galaxy keeps flowing even at idle
  let radial = -p.xy;
  let tangent = vec2f(-p.y, p.x);
  acc += radial * 0.16 + tangent * (0.38 * swirl);

  // Interactive pointer gravity well / vortex repulsor
  let forceSign = sim.pointer.z;
  if (abs(forceSign) > 0.01) {
    let toPtr = sim.pointer.xy - p.xy;
    let distSq = dot(toPtr, toPtr) + 0.035;
    let invDist = inverseSqrt(distSq);
    let dir = toPtr * invDist;
    let tang = vec2f(-dir.y, dir.x);
    let pull = (1.65 * forceSign) / distSq;
    acc += dir * clamp(pull, -6.5, 6.5) + tang * (0.9 * swirl * invDist);
  }

  var vel = (p.zw + acc * dt) * sim.tuning.x;
  let speed = length(vel);
  if (speed > 2.4) {
    vel = vel * (2.4 / speed);
  }
  var pos = p.xy + vel * dt;

  // Soft wrap at viewport boundaries
  if (pos.x < -1.04) { pos.x += 2.08; }
  if (pos.x > 1.04) { pos.x -= 2.08; }
  if (pos.y < -1.04) { pos.y += 2.08; }
  if (pos.y > 1.04) { pos.y -= 2.08; }

  rwParticles[idx] = vec4f(pos, vel);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VertexOut {
  var corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
  );
  let p = particles[iid];
  let corner = corners[vid];
  let speed = clamp(length(p.zw) * 0.72, 0.0, 1.0);
  let radiusPx = sim.tuning.z * vp.scale * (0.75 + speed * 0.75);
  let halfNdc = vec2f(
    (radiusPx * 2.0) / max(vp.size.x, 1.0),
    (radiusPx * 2.0) / max(vp.size.y, 1.0),
  );

  // Speed-mapped electric cyan -> indigo -> magenta thermal palette
  let cool = vec3f(0.22, 0.74, 0.98);
  let mid = vec3f(0.49, 0.44, 0.99);
  let hot = vec3f(0.98, 0.36, 0.62);
  let tint = select(
    mix(cool, mid, speed * 2.0),
    mix(mid, hot, (speed - 0.5) * 2.0),
    speed > 0.5,
  );
  let alpha = 0.55 + 0.42 * speed;

  var out: VertexOut;
  out.pos = vec4f(p.xy + corner * halfNdc, 0.0, 1.0);
  out.local = corner;
  out.color = vec4f(tint, alpha);
  return out;
}

@fragment
fn fs(in: VertexOut) -> @location(0) vec4f {
  let r2 = dot(in.local, in.local);
  if (r2 > 1.0) {
    discard;
  }
  let glow = exp(-r2 * 3.4) * (1.0 - r2);
  let a = in.color.a * glow;
  return vec4f(in.color.rgb * a, a);
}
`,
})

/** Generate deterministic initial particle state (`[x, y, vx, vy]` in NDC) laid out on golden spirals. */
export function buildInitialParticles(count: number): Float32Array {
  const data = new Float32Array(count * 4)
  const goldenAngle = 2.399963229728653
  for (let i = 0; i < count; i++) {
    const t = (i + 0.5) / count
    const radius = Math.sqrt(t) * 0.88
    const theta = i * goldenAngle
    const x = Math.cos(theta) * radius
    const y = Math.sin(theta) * radius
    const speed = 0.22 + (1 - radius) * 0.28
    const vx = -Math.sin(theta) * speed
    const vy = Math.cos(theta) * speed
    const base = i * 4
    data[base] = x
    data[base + 1] = y
    data[base + 2] = vx
    data[base + 3] = vy
  }
  return data
}

/** Human-readable WGSL snippet shown in the Shader Paint source inspector. */
export const AURORA_PREVIEW_WGSL = `// Bound via defineShaderPaint({ name, uniformWords, usesTime, fields, wgsl })
struct AuroraUniforms {
  colorA: vec4f,
  colorB: vec4f,
  speed: f32,
  frequency: f32,
  intensity: f32,
  warp: f32,
}

fn shade(uv: vec2f) -> vec4f {
  let aspect = auroraSize.x / max(auroraSize.y, 1.0);
  let p = vec2f((uv.x - 0.5) * aspect, uv.y - 0.5);
  let t = auroraTime * auroraU.speed;
  let qx = sin(p.y * auroraU.frequency + t * 0.9) * 0.32 * auroraU.warp;
  let qy = cos(p.x * auroraU.frequency * 0.85 - t * 0.8) * 0.30 * auroraU.warp;
  let warped = p + vec2f(qx, qy);
  let wave = 0.5 + 0.5 * sin(warped.x * auroraU.frequency * 1.4 + t * 1.1);
  let rgb = mix(auroraU.colorA.rgb, auroraU.colorB.rgb, wave) * auroraU.intensity;
  return vec4f(rgb, 1.0);
}`

export const RIPPLE_PREVIEW_WGSL = `// Pointer-reactive interference waves via defineShaderPaint()
struct RippleUniforms {
  accent: vec4f,
  base: vec4f,
  rings: f32,
  speed: f32,
  center: vec2f, // Live hover UV [0..1, 0..1]
}

fn shade(uv: vec2f) -> vec4f {
  let delta = vec2f((uv.x - rippleU.center.x) * aspect, uv.y - rippleU.center.y);
  let dist = length(delta);
  let wave = 0.5 + 0.5 * sin(dist * rippleU.rings * 6.283185 - rippleTime * rippleU.speed * 3.2);
  let crest = pow(clamp(wave * exp(-dist * 1.45) + 0.16, 0.0, 1.0), 1.15);
  return vec4f(mix(rippleU.base.rgb, rippleU.accent.rgb, crest), 1.0);
}`
