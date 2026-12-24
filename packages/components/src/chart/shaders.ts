import { defineCustomPass } from "@sunglint/ui"

/** Fixed 64-byte (4 x vec4) uniform block shared by all chart custom passes. */
export const CHART_UNIFORM_BYTES = 64

export const CHART_FLAG_HAS_BASELINE = 1
export const CHART_FLAG_IS_BAND = 2

export interface ChartUniformValues {
  readonly xMin: number
  readonly xMax: number
  readonly yMin: number
  readonly yMax: number
  readonly color: readonly [number, number, number, number]
  readonly startIdx: number
  readonly endIdx: number
  readonly binCount: number
  readonly flags: number
  readonly lineWidth: number
  readonly baseline: number
  readonly aaWidth?: number
}

/** Pack `ChartUniformValues` into a 64-byte buffer matching WGSL `ChartUniforms`. */
export function writeChartUniforms(
  f32: Float32Array,
  u32: Uint32Array,
  values: ChartUniformValues,
): void {
  f32[0] = values.xMin
  f32[1] = values.xMax
  f32[2] = values.yMin
  f32[3] = values.yMax
  f32[4] = values.color[0]
  f32[5] = values.color[1]
  f32[6] = values.color[2]
  f32[7] = values.color[3]
  u32[8] = values.startIdx >>> 0
  u32[9] = values.endIdx >>> 0
  u32[10] = values.binCount >>> 0
  u32[11] = values.flags >>> 0
  f32[12] = values.lineWidth
  f32[13] = values.baseline
  f32[14] = values.aaWidth ?? 1.0
  f32[15] = 0
}

const commonHeader = /* wgsl */ `
struct PassViewport {
  origin: vec2f,
  size: vec2f,
  scale: f32,
  time: f32,
  params0: f32,
  params1: f32,
};

struct ChartUniforms {
  xMin: f32,
  xMax: f32,
  yMin: f32,
  yMax: f32,
  color: vec4f,
  startIdx: u32,
  endIdx: u32,
  binCount: u32,
  flags: u32,
  lineWidth: f32,
  baseline: f32,
  aaWidth: f32,
  reserved: f32,
};

fn isFiniteF32(v: f32) -> bool {
  return (bitcast<u32>(v) & 0x7f800000u) != 0x7f800000u;
}

fn hasM4Range(bucket: vec4f) -> bool {
  return isFiniteF32(bucket.x) && isFiniteF32(bucket.y) && bucket.x <= bucket.y;
}

fn pxToNdc(p: vec2f, size: vec2f) -> vec4f {
  let invSize = 1.0 / max(size, vec2f(1.0));
  return vec4f(p.x * invSize.x * 2.0 - 1.0, 1.0 - p.y * invSize.y * 2.0, 0.0, 1.0);
}

fn dataXToPx(x: f32, u: ChartUniforms, width: f32) -> f32 {
  let inv = 1.0 / max(u.xMax - u.xMin, 1e-30);
  return (x - u.xMin) * inv * width;
}

fn dataYToPx(y: f32, u: ChartUniforms, height: f32) -> f32 {
  let inv = 1.0 / max(u.yMax - u.yMin, 1e-30);
  return (1.0 - (y - u.yMin) * inv) * height;
}
`

const capsuleStage = /* wgsl */ `
struct LineOut {
  @builtin(position) position: vec4f,
  @location(0) localPos: vec2f,
  @location(1) @interpolate(flat) segInfo: vec3f,
};

fn emitCapsule(p0: vec2f, p1: vec2f, vid: u32, size: vec2f, halfW: f32, aa: f32) -> LineOut {
  let delta = p1 - p0;
  let segLen = length(delta);
  let dir = select(vec2f(1.0, 0.0), delta / max(segLen, 1e-5), segLen > 1e-4);
  let nrm = vec2f(-dir.y, dir.x);
  let pad = halfW + aa;
  let cx = select(0.0, 1.0, vid == 1u || vid == 2u || vid == 4u);
  let cy = select(0.0, 1.0, vid == 2u || vid == 4u || vid == 5u);
  let along = mix(-pad, segLen + pad, cx);
  let across = mix(-pad, pad, cy);
  let pos = p0 + dir * along + nrm * across;
  return LineOut(pxToNdc(pos, size), vec2f(along, across), vec3f(segLen, halfW, aa));
}

fn degenerateLine() -> LineOut {
  return LineOut(vec4f(0.0, 0.0, 0.0, 1.0), vec2f(0.0), vec3f(0.0, 0.0, 0.0));
}

@fragment fn fs(in: LineOut) -> @location(0) vec4f {
  if (in.segInfo.z <= 0.0) {
    return vec4f(0.0);
  }
  let clamped = clamp(in.localPos.x, 0.0, in.segInfo.x);
  let dist = length(vec2f(in.localPos.x - clamped, in.localPos.y)) - in.segInfo.y;
  let cov = clamp(0.5 - dist / in.segInfo.z, 0.0, 1.0);
  let a = u.color.a * cov;
  return vec4f(u.color.rgb * a, a);
}
`

/** Direct instanced AA polyline shader reading shared X (`data0`) and per-series Y (`data1`). */
export const chartLineShader = defineCustomPass({
  name: "sunglint.chart.line",
  topology: "triangle-list",
  wgsl: commonHeader + /* wgsl */ `
@group(0) @binding(0) var<uniform> vp: PassViewport;
@group(0) @binding(1) var<uniform> u: ChartUniforms;
@group(0) @binding(2) var<storage, read> xs: array<f32>;
@group(0) @binding(3) var<storage, read> ys: array<f32>;
` + capsuleStage + /* wgsl */ `
@vertex fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> LineOut {
  let idx = u.startIdx + iid;
  if (idx + 1u >= u.endIdx) {
    return degenerateLine();
  }
  let x0 = xs[idx];
  let y0 = ys[idx];
  let x1 = xs[idx + 1u];
  let y1 = ys[idx + 1u];
  if (!isFiniteF32(x0) || !isFiniteF32(y0) || !isFiniteF32(x1) || !isFiniteF32(y1)) {
    return degenerateLine();
  }
  let p0 = vec2f(dataXToPx(x0, u, vp.size.x), dataYToPx(y0, u, vp.size.y));
  let p1 = vec2f(dataXToPx(x1, u, vp.size.x), dataYToPx(y1, u, vp.size.y));
  let halfW = max(u.lineWidth * vp.scale * 0.5, 0.5);
  let aa = max(u.aaWidth, 0.75);
  return emitCapsule(p0, p1, vid, vp.size, halfW, aa);
}
`,
})

/** Direct instanced AA band / area fill shader reading shared X (`data0`) and series Y or interleaved `[yMin, yMax]` (`data1`). */
export const chartBandShader = defineCustomPass({
  name: "sunglint.chart.band",
  topology: "triangle-list",
  wgsl: commonHeader + /* wgsl */ `
@group(0) @binding(0) var<uniform> vp: PassViewport;
@group(0) @binding(1) var<uniform> u: ChartUniforms;
@group(0) @binding(2) var<storage, read> xs: array<f32>;
@group(0) @binding(3) var<storage, read> ys: array<f32>;

struct BandOut {
  @builtin(position) position: vec4f,
  @location(0) screenPos: vec2f,
  @location(1) @interpolate(flat) xTop: vec4f,
  @location(2) @interpolate(flat) botAa: vec4f,
};

fn degenerateBand() -> BandOut {
  return BandOut(vec4f(0.0, 0.0, 0.0, 1.0), vec2f(0.0), vec4f(0.0), vec4f(0.0));
}

@vertex fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> BandOut {
  let idx = u.startIdx + iid;
  if (idx + 1u >= u.endIdx) {
    return degenerateBand();
  }
  let x0 = xs[idx];
  let x1 = xs[idx + 1u];
  if (!isFiniteF32(x0) || !isFiniteF32(x1)) {
    return degenerateBand();
  }
  var yLo0: f32;
  var yHi0: f32;
  var yLo1: f32;
  var yHi1: f32;
  if ((u.flags & 2u) != 0u) {
    let a0 = ys[idx * 2u];
    let b0 = ys[idx * 2u + 1u];
    let a1 = ys[(idx + 1u) * 2u];
    let b1 = ys[(idx + 1u) * 2u + 1u];
    if (!isFiniteF32(a0) || !isFiniteF32(b0) || !isFiniteF32(a1) || !isFiniteF32(b1)) {
      return degenerateBand();
    }
    yLo0 = min(a0, b0);
    yHi0 = max(a0, b0);
    yLo1 = min(a1, b1);
    yHi1 = max(a1, b1);
  } else {
    let y0 = ys[idx];
    let y1 = ys[idx + 1u];
    if (!isFiniteF32(y0) || !isFiniteF32(y1)) {
      return degenerateBand();
    }
    yLo0 = min(y0, u.baseline);
    yHi0 = max(y0, u.baseline);
    yLo1 = min(y1, u.baseline);
    yHi1 = max(y1, u.baseline);
  }
  let px0 = dataXToPx(x0, u, vp.size.x);
  let px1 = dataXToPx(x1, u, vp.size.x);
  // Larger data Y maps to smaller screen Y (top of plot).
  let top0 = dataYToPx(yHi0, u, vp.size.y);
  let bot0 = dataYToPx(yLo0, u, vp.size.y);
  let top1 = dataYToPx(yHi1, u, vp.size.y);
  let bot1 = dataYToPx(yLo1, u, vp.size.y);
  let aa = max(u.aaWidth, 0.75);
  let cx = select(0.0, 1.0, vid == 1u || vid == 2u || vid == 4u);
  let cy = select(0.0, 1.0, vid == 2u || vid == 4u || vid == 5u);
  let sx = mix(px0, px1, cx);
  let topAt = mix(top0, top1, cx);
  let botAt = mix(bot0, bot1, cx);
  let sy = mix(topAt - aa, botAt + aa, cy);
  return BandOut(
    pxToNdc(vec2f(sx, sy), vp.size),
    vec2f(sx, sy),
    vec4f(px0, px1, top0, top1),
    vec4f(bot0, bot1, aa, 1.0),
  );
}

@fragment fn fs(in: BandOut) -> @location(0) vec4f {
  if (in.botAa.w <= 0.0) {
    return vec4f(0.0);
  }
  let px0 = in.xTop.x;
  let px1 = in.xTop.y;
  let top0 = in.xTop.z;
  let top1 = in.xTop.w;
  let bot0 = in.botAa.x;
  let bot1 = in.botAa.y;
  let aa = in.botAa.z;
  let dx = px1 - px0;
  let t = select(0.0, clamp((in.screenPos.x - px0) / dx, 0.0, 1.0), abs(dx) > 1e-4);
  let topY = mix(top0, top1, t);
  let botY = mix(bot0, bot1, t);
  let safeDx = max(abs(dx), 1.0);
  let slopeTop = (top1 - top0) / safeDx;
  let slopeBot = (bot1 - bot0) / safeDx;
  let invTop = 1.0 / sqrt(1.0 + slopeTop * slopeTop);
  let invBot = 1.0 / sqrt(1.0 + slopeBot * slopeBot);
  let covTop = clamp((in.screenPos.y - topY) * invTop / aa + 0.5, 0.0, 1.0);
  let covBot = clamp((botY - in.screenPos.y) * invBot / aa + 0.5, 0.0, 1.0);
  let a = u.color.a * (covTop * covBot);
  return vec4f(u.color.rgb * a, a);
}
`,
})

/**
 * GPU compute pre-pass that reduces a visible shared-X / columnar-Y slice into `binCount` M4
 * `(yMin, yMax, yFirst, yLast)` buckets in `rwData`. Run with `vertexCount: 0` so only compute executes.
 */
export const chartReduceComputeShader = defineCustomPass({
  name: "sunglint.chart.reduce",
  topology: "triangle-list",
  hasCompute: true,
  wgsl: commonHeader + /* wgsl */ `
@group(0) @binding(0) var<uniform> vp: PassViewport;
@group(0) @binding(1) var<uniform> u: ChartUniforms;
@group(0) @binding(2) var<storage, read> xs: array<f32>;
@group(0) @binding(3) var<storage, read> ys: array<f32>;
@group(0) @binding(4) var<storage, read_write> buckets: array<vec4f>;

fn lowerBoundX(key: f32, start: u32, end: u32) -> u32 {
  var lo = start;
  var hi = end;
  loop {
    if (lo >= hi) { break; }
    let mid = (lo + hi) >> 1u;
    if (xs[mid] < key) {
      lo = mid + 1u;
    } else {
      hi = mid;
    }
  }
  return lo;
}

fn upperBoundX(key: f32, start: u32, end: u32) -> u32 {
  var lo = start;
  var hi = end;
  loop {
    if (lo >= hi) { break; }
    let mid = (lo + hi) >> 1u;
    if (xs[mid] <= key) {
      lo = mid + 1u;
    } else {
      hi = mid;
    }
  }
  return lo;
}

@compute @workgroup_size(64)
fn cs(@builtin(global_invocation_id) gid: vec3u) {
  let b = gid.x;
  let bins = u.binCount;
  if (b >= bins || b >= arrayLength(&buckets)) {
    return;
  }
  // An inverted range is an empty bucket. All populated buckets have yMin <= yMax.
  let empty = vec4f(1.0, -1.0, 0.0, 0.0);
  let xLen = arrayLength(&xs);
  let isBand = (u.flags & 2u) != 0u;
  let yLen = select(arrayLength(&ys), arrayLength(&ys) >> 1u, isBand);
  let endIdx = min(u.endIdx, min(xLen, yLen));
  let startIdx = min(u.startIdx, endIdx);
  let span = u.xMax - u.xMin;
  if (endIdx <= startIdx || !(span > 0.0)) {
    buckets[b] = empty;
    return;
  }
  let bx0 = u.xMin + (f32(b) / f32(bins)) * span;
  let bx1 = u.xMin + (f32(b + 1u) / f32(bins)) * span;
  let lo = lowerBoundX(bx0, startIdx, endIdx);
  let hi = select(lowerBoundX(bx1, lo, endIdx), upperBoundX(bx1, lo, endIdx), b + 1u == bins);
  if (lo < hi) {
    var yLo = 3.4028234e38;
    var yHi = -3.4028234e38;
    var yFirst = 0.0;
    var yLast = 0.0;
    var found = false;
    for (var i = lo; i < hi; i = i + 1u) {
      if (isBand) {
        let a = ys[i * 2u];
        let c = ys[i * 2u + 1u];
        if (isFiniteF32(a) && isFiniteF32(c)) {
          let loV = min(a, c);
          let hiV = max(a, c);
          yLo = min(yLo, loV);
          yHi = max(yHi, hiV);
          let mid = (a + c) * 0.5;
          if (!found) { yFirst = mid; }
          yLast = mid;
          found = true;
        }
      } else {
        let v = ys[i];
        if (isFiniteF32(v)) {
          yLo = min(yLo, v);
          yHi = max(yHi, v);
          if (!found) { yFirst = v; }
          yLast = v;
          found = true;
        }
      }
    }
    buckets[b] = select(empty, vec4f(yLo, yHi, yFirst, yLast), found);
    return;
  }
  // Sparse bin between two adjacent samples: interpolate across [bx0, bx1] so non-uniform series stay continuous.
  if (lo > startIdx && lo < endIdx) {
    let xA = xs[lo - 1u];
    let xB = xs[lo];
    let dx = xB - xA;
    if (dx > 0.0) {
      let t0 = (bx0 - xA) / dx;
      let t1 = (bx1 - xA) / dx;
      if (isBand) {
        let a0 = ys[(lo - 1u) * 2u];
        let a1 = ys[lo * 2u];
        let b0 = ys[(lo - 1u) * 2u + 1u];
        let b1 = ys[lo * 2u + 1u];
        if (isFiniteF32(a0) && isFiniteF32(a1) && isFiniteF32(b0) && isFiniteF32(b1)) {
          let lo0 = mix(a0, a1, t0);
          let lo1 = mix(a0, a1, t1);
          let hi0 = mix(b0, b1, t0);
          let hi1 = mix(b0, b1, t1);
          buckets[b] = vec4f(min(min(lo0, lo1), min(hi0, hi1)), max(max(lo0, lo1), max(hi0, hi1)), (lo0 + hi0) * 0.5, (lo1 + hi1) * 0.5);
          return;
        }
      } else {
        let yA = ys[lo - 1u];
        let yB = ys[lo];
        if (isFiniteF32(yA) && isFiniteF32(yB)) {
          let y0 = mix(yA, yB, t0);
          let y1 = mix(yA, yB, t1);
          buckets[b] = vec4f(min(y0, y1), max(y0, y1), y0, y1);
          return;
        }
      }
    }
  }
  buckets[b] = empty;
}

@vertex fn vs() -> @builtin(position) vec4f {
  return vec4f(0.0, 0.0, 0.0, 1.0);
}

@fragment fn fs() -> @location(0) vec4f {
  return vec4f(0.0);
}
`,
})

/**
 * Instanced AA renderer for M4 reduced buckets (`data0: array<vec4f>`).
 * Draws `2 * binCount - 1` instances: even instances draw each column's vertical `[yMin, yMax]` wick;
 * odd instances draw the connector segment from `bin[b].yLast` to `bin[b + 1].yFirst`.
 */
export const chartReducedLineShader = defineCustomPass({
  name: "sunglint.chart.reduced-line",
  topology: "triangle-list",
  wgsl: commonHeader + /* wgsl */ `
@group(0) @binding(0) var<uniform> vp: PassViewport;
@group(0) @binding(1) var<uniform> u: ChartUniforms;
@group(0) @binding(2) var<storage, read> buckets: array<vec4f>;
` + capsuleStage + /* wgsl */ `
@vertex fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> LineOut {
  let bins = u.binCount;
  if (bins == 0u) {
    return degenerateLine();
  }
  let b = iid >> 1u;
  let isConnector = (iid & 1u) == 1u;
  if (b >= bins) {
    return degenerateLine();
  }
  let binW = vp.size.x / f32(bins);
  var p0: vec2f;
  var p1: vec2f;
  if (!isConnector) {
    let cur = buckets[b];
    if (!hasM4Range(cur)) {
      return degenerateLine();
    }
    let px = (f32(b) + 0.5) * binW;
    p0 = vec2f(px, dataYToPx(cur.x, u, vp.size.y));
    p1 = vec2f(px, dataYToPx(cur.y, u, vp.size.y));
  } else {
    if (b + 1u >= bins) {
      return degenerateLine();
    }
    let cur = buckets[b];
    let nxt = buckets[b + 1u];
    if (!hasM4Range(cur) || !hasM4Range(nxt) || !isFiniteF32(cur.w) || !isFiniteF32(nxt.z)) {
      return degenerateLine();
    }
    p0 = vec2f((f32(b) + 0.5) * binW, dataYToPx(cur.w, u, vp.size.y));
    p1 = vec2f((f32(b + 1u) + 0.5) * binW, dataYToPx(nxt.z, u, vp.size.y));
  }
  let halfW = max(u.lineWidth * vp.scale * 0.5, 0.5);
  let aa = max(u.aaWidth, 0.75);
  return emitCapsule(p0, p1, vid, vp.size, halfW, aa);
}
`,
})

/** Instanced AA band / area renderer consuming M4 reduced buckets (`data0: array<vec4f>`). */
export const chartReducedBandShader = defineCustomPass({
  name: "sunglint.chart.reduced-band",
  topology: "triangle-list",
  wgsl: commonHeader + /* wgsl */ `
@group(0) @binding(0) var<uniform> vp: PassViewport;
@group(0) @binding(1) var<uniform> u: ChartUniforms;
@group(0) @binding(2) var<storage, read> buckets: array<vec4f>;

struct ReducedBandOut {
  @builtin(position) position: vec4f,
  @location(0) screenY: f32,
  @location(1) @interpolate(flat) boundsAa: vec4f,
};

@vertex fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> ReducedBandOut {
  let bins = u.binCount;
  if (iid >= bins || bins == 0u) {
    return ReducedBandOut(vec4f(0.0, 0.0, 0.0, 1.0), 0.0, vec4f(0.0));
  }
  let cur = buckets[iid];
  if (!hasM4Range(cur)) {
    return ReducedBandOut(vec4f(0.0, 0.0, 0.0, 1.0), 0.0, vec4f(0.0));
  }
  var yLo = cur.x;
  var yHi = cur.y;
  if ((u.flags & 2u) == 0u) {
    yLo = min(cur.x, u.baseline);
    yHi = max(cur.y, u.baseline);
  }
  let binW = vp.size.x / f32(bins);
  let px0 = f32(iid) * binW;
  let px1 = f32(iid + 1u) * binW;
  let topY = dataYToPx(yHi, u, vp.size.y);
  let botY = dataYToPx(yLo, u, vp.size.y);
  let aa = max(u.aaWidth, 0.75);
  let cx = select(0.0, 1.0, vid == 1u || vid == 2u || vid == 4u);
  let cy = select(0.0, 1.0, vid == 2u || vid == 4u || vid == 5u);
  let sx = mix(px0, px1, cx);
  let sy = mix(topY - aa, botY + aa, cy);
  return ReducedBandOut(pxToNdc(vec2f(sx, sy), vp.size), sy, vec4f(topY, botY, aa, 1.0));
}

@fragment fn fs(in: ReducedBandOut) -> @location(0) vec4f {
  if (in.boundsAa.w <= 0.0) {
    return vec4f(0.0);
  }
  let topY = in.boundsAa.x;
  let botY = in.boundsAa.y;
  let aa = in.boundsAa.z;
  let covTop = clamp((in.screenY - topY) / aa + 0.5, 0.0, 1.0);
  let covBot = clamp((botY - in.screenY) / aa + 0.5, 0.0, 1.0);
  let a = u.color.a * (covTop * covBot);
  return vec4f(u.color.rgb * a, a);
}
`,
})
