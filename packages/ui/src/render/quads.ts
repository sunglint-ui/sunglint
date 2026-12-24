import type { BackdropShader, PaintShader } from "./shader-paint"

export const quadRecordWords = { order: 1, instances: 12, rects: 12, anchors: 16, uniforms: 1 } as const
export const quadKindBits = 4
const quadLayerBits = 8
const quadKindStride = 1 << quadKindBits
export const quadLayerMask = (1 << quadLayerBits) - 1
const quadUniformShift = quadKindBits + quadLayerBits
export const quadUniformStride = 1 << quadUniformShift
export const textMaskKind = 4
export const sideBorderKind = 7
export const shadowKind = 8
export const backdropKind = 9
export const borderedFillKind = 11
/** An inner shadow. The paint words hold the packed colour, then the x offset, y offset and spread. */
export const insetShadowKind = 12
export const linearGradientKind = 13
export const ringKind = 14

const storageTables = /* wgsl */ `
@group(0) @binding(1) var<storage, read> order: array<u32>;
@group(0) @binding(2) var<storage, read> instances: array<Instance>;
@group(0) @binding(3) var<storage, read> rects: array<Placement>;
@group(0) @binding(4) var<storage, read> anchors: array<Anchor>;
@group(0) @binding(5) var<storage, read> paintUniforms: array<u32>;

fn sunglintInstance(index: u32) -> Instance { return instances[order[index]]; }
fn sunglintPlacement(index: u32) -> Placement { return rects[index]; }
fn sunglintAnchor(index: u32) -> Anchor { return anchors[index]; }
fn sunglintPaintWord(index: u32) -> u32 { return paintUniforms[index]; }
`

const textureTables = /* wgsl */ `
@group(0) @binding(1) var order: texture_2d<u32>;
@group(0) @binding(2) var instances: texture_2d<u32>;
@group(0) @binding(3) var rects: texture_2d<u32>;
@group(0) @binding(4) var anchors: texture_2d<u32>;
@group(0) @binding(5) var paintUniforms: texture_2d<u32>;

fn sunglintTableTexel(table: texture_2d<u32>, index: u32) -> vec4u {
  let width = textureDimensions(table).x;
  return textureLoad(table, vec2i(i32(index % width), i32(index / width)), 0);
}

fn sunglintInstance(index: u32) -> Instance {
  let base = sunglintTableTexel(order, index).x * ${quadRecordWords.instances / 4}u;
  let box = bitcast<vec4f>(sunglintTableTexel(instances, base));
  let paint = sunglintTableTexel(instances, base + 1u);
  let flags = sunglintTableTexel(instances, base + 2u);
  return Instance(box, paint, bitcast<f32>(flags.x), flags.y, flags.z, flags.w);
}

fn sunglintPlacement(index: u32) -> Placement {
  let base = index * ${quadRecordWords.rects / 4}u;
  let box = bitcast<vec4f>(sunglintTableTexel(rects, base));
  let flags = sunglintTableTexel(rects, base + 1u);
  return Placement(box, bitcast<f32>(flags.x), bitcast<f32>(flags.y), flags.z, flags.w,
    bitcast<vec4f>(sunglintTableTexel(rects, base + 2u)));
}

fn sunglintAnchor(index: u32) -> Anchor {
  let base = index * ${quadRecordWords.anchors / 4}u;
  let basis = bitcast<vec4f>(sunglintTableTexel(anchors, base));
  let origin = bitcast<vec4f>(sunglintTableTexel(anchors, base + 1u));
  let flags = sunglintTableTexel(anchors, base + 2u);
  return Anchor(basis, origin.xy, origin.zw, bitcast<vec2f>(flags.xy), flags.z, flags.w,
    bitcast<vec4f>(sunglintTableTexel(anchors, base + 3u)));
}

fn sunglintPaintWord(index: u32) -> u32 { return sunglintTableTexel(paintUniforms, index).x; }
`

// Keep the storage declarations before custom code for Naga's Metal array-length layout.
function quadBindings(backdrop = false, tables = storageTables): string { return /* wgsl */ `
struct Viewport {
  size: vec2f,
  scale: f32,
  ${backdrop ? "filterOpacity" : "_padding"}: f32,
  origin: vec2f,
  pixelsPerPoint: vec2f,
  ${backdrop ? "sampleArea: vec4f, filterSize: vec2f, sigma: f32, _filterPadding: f32," : ""}
}

struct Instance {
  // Side borders store the top, right, bottom and left widths in place of the box.
  box: vec4f,
  // Float RGBA or UV for regular quads, packed RGBA8 per edge for side borders.
  paint: vec4u,
  radius: f32,
  // Packed RGBA8 for glyphs, rotation for fills, blur for effects, or the overlaid border's opacity.
  rotationOrTint: u32,
  rectIndex: u32,
  // Low bits are the draw kind. The upper bits index the paint uniform words.
  kind: u32,
}

struct Placement {
  box: vec4f,
  radius: f32,
  border: f32,
  anchorIndex: u32,
  hasCornerRadii: u32,
  radii: vec4f,
}

struct Anchor {
  basis: vec4f,
  translation: vec2f,
  clipOrigin: vec2f,
  clipSize: vec2f,
  clipIndex: u32,
  parentClipIndex: u32,
  clipRadii: vec4f,
}

@group(0) @binding(0) var<uniform> viewport: Viewport;
${tables}
@group(1) @binding(0) var imageSampler: sampler;
@group(1) @binding(1) var imageTexture: ${backdrop ? "texture_2d<f32>" : "texture_2d_array<f32>"};
` }

const quadGeometry = /* wgsl */ `
struct Varyings {
  @builtin(position) position: vec4f,
  @location(0) local: vec2f,
  @location(1) uv: vec2f,
  @location(2) @interpolate(flat) paint: vec4u,
  // Half size, radius, and effect parameter, or the four widths for side borders.
  @location(3) @interpolate(flat) shape: vec4f,
  // View box size, radius, and border width passed flat to avoid per-fragment rects[] reads.
  @location(4) @interpolate(flat) rectShape: vec4f,
  // Packed kind, tint and clip index.
  @location(5) @interpolate(flat) flags: vec3u,
  @location(6) @interpolate(flat) radii: vec4f,
}

@vertex fn vs(@builtin(vertex_index) vertex: u32, @builtin(instance_index) index: u32) -> Varyings {
  let item = sunglintInstance(index);
  let rect = sunglintPlacement(item.rectIndex);
  let corner = vec2f(f32(vertex & 1u), f32(vertex >> 1u));
  let kind = item.kind & ${quadKindStride - 1}u;
  let sideBorder = kind == ${sideBorderKind}u;
  let box = select(item.box, vec4f(vec2f(0), rect.box.zw), sideBorder);
  var offset = corner * box.zw;
  let glyph = kind == 5u || kind == 6u;
  let tint = select(0u, item.rotationOrTint, glyph);
  let rotation = select(bitcast<f32>(item.rotationOrTint), item.radius, glyph);
  if (kind < ${shadowKind}u && rotation != 0.0) {
    let center = box.zw * 0.5;
    let c = cos(rotation);
    let s = sin(rotation);
    offset = center + mat2x2f(c, s, -s, c) * (offset - center);
  }
  let local = box.xy + offset;
  let anchor = sunglintAnchor(rect.anchorIndex);
  let world = mat2x2f(anchor.basis.xy, anchor.basis.zw) * (rect.box.xy + local) + anchor.translation;
  let device = world * viewport.pixelsPerPoint;
  // Keep rasterizer edge decisions identical when the same geometry is captured in a smaller target.
  var pixel = round(device * 256.0) / 256.0 - viewport.origin;
  // Glyph bitmaps are rasterized on the node's own pixel grid, so an upright node must start on a target pixel.
  // Snap the node, not each glyph: every glyph of a node moves together. A box edge on the same tie covers the same pixel.
  if ((glyph || kind == ${textMaskKind}u) && rotation == 0.0 && all(anchor.basis == vec4f(1, 0, 0, 1))) {
    let node = (rect.box.xy + anchor.translation) * viewport.pixelsPerPoint - viewport.origin;
    let snapped = ceil(round(node * 256.0) / 256.0 - 0.5);
    pixel = round((snapped + local * viewport.pixelsPerPoint) * 256.0) / 256.0;
  }
  let ndc = pixel / viewport.size * vec2f(2, -2) + vec2f(-1, 1);
  let parameter = select(0.0, bitcast<f32>(item.rotationOrTint), kind >= ${shadowKind}u);
  let shape = select(vec4f(box.zw * 0.5, select(item.radius, 0.0, glyph), parameter), item.box, sideBorder);
  let rectShape = vec4f(rect.box.zw, rect.radius, rect.border);
  return Varyings(vec4f(ndc, 0, 1), local, corner, item.paint, shape, rectShape,
    vec3u(item.kind, tint, anchor.clipIndex), select(vec4f(rect.radius), rect.radii, rect.hasCornerRadii != 0u));
}
`

const quadClipHelpers = /* wgsl */ `
fn sunglintRoundedDistance(p: vec2f, halfSize: vec2f, radius: f32) -> f32 {
  let q = abs(p) - halfSize + radius;
  return length(max(q, vec2f(0))) + min(max(q.x, q.y), 0) - radius;
}

fn sunglintEdge(distance: f32, pixel: f32) -> f32 {
  return clamp(0.5 - distance / pixel, 0, 1);
}

// Analytic SDF + screen-space fwidth via anchor inverse basis (zero dpdx/dpdy on plain quads).
fn sunglintRoundedDistanceAndPixel(p: vec2f, halfSize: vec2f, radius: f32, dDx: vec2f, dDy: vec2f) -> vec2f {
  let q = abs(p) - halfSize + radius;
  let outside = max(q, vec2f(0.0));
  let outLen = length(outside);
  let dist = outLen + min(max(q.x, q.y), 0.0) - radius;
  let s = select(vec2f(-1.0), vec2f(1.0), p >= vec2f(0.0));
  let innerGrad = select(vec2f(0.0, s.y), vec2f(s.x, 0.0), q.x >= q.y);
  let grad = select(innerGrad, s * (outside / max(outLen, 0.0001)), outLen > 0.0);
  let pixel = max(abs(dot(grad, dDx)) + abs(dot(grad, dDy)), 0.0001);
  return vec2f(dist, pixel);
}

// Intersect the box with the ellipse in each corner's own quadrant. This also
// handles a single radius that extends past the center of a rectangular box.
fn sunglintCorner(
  prior: vec2f, inward: vec2f, radii: vec2f, sign: vec2f, dDx: vec2f, dDy: vec2f,
) -> vec2f {
  if (any(radii <= vec2f(0.0)) || any(inward >= radii)) { return prior; }
  let p = inward / radii - vec2f(1.0);
  let extent = min(radii.x, radii.y);
  let lengthP = length(p);
  let distance = (lengthP - 1.0) * extent;
  if (distance <= prior.x) { return prior; }
  let gradient = sign * p / radii * (extent / max(lengthP, 0.0001));
  let pixel = max(abs(dot(gradient, dDx)) + abs(dot(gradient, dDy)), 0.0001);
  return vec2f(distance, pixel);
}

fn sunglintBoxDistance(p: vec2f, halfSize: vec2f, x: vec4f, y: vec4f, dDx: vec2f, dDy: vec2f) -> vec2f {
  if (all(x == vec4f(x.x)) && all(y == vec4f(x.x))) {
    return sunglintRoundedDistanceAndPixel(p, halfSize, x.x, dDx, dDy);
  }
  let tl = halfSize + p;
  let br = halfSize - p;
  var result = sunglintRoundedDistanceAndPixel(p, halfSize, 0.0, dDx, dDy);
  result = sunglintCorner(result, tl, vec2f(x.x, y.x), vec2f(1, 1), dDx, dDy);
  result = sunglintCorner(result, vec2f(br.x, tl.y), vec2f(x.y, y.y), vec2f(-1, 1), dDx, dDy);
  result = sunglintCorner(result, br, vec2f(x.z, y.z), vec2f(-1, -1), dDx, dDy);
  return sunglintCorner(result, vec2f(tl.x, br.y), vec2f(x.w, y.w), vec2f(1, -1), dDx, dDy);
}

fn sunglintClipCoverage(position: vec2f, initialClipIndex: u32) -> f32 {
  let world = (position + viewport.origin) / viewport.pixelsPerPoint;
  var clipIndex = initialClipIndex;
  var coverage = 1.0;
  loop {
    if (clipIndex == 0xffffffffu) { break; }
    let clip = sunglintAnchor(clipIndex);
    let determinant = clip.basis.x * clip.basis.w - clip.basis.y * clip.basis.z;
    if (determinant == 0.0) { return 0.0; }
    let inverseX = vec2f(clip.basis.w, -clip.basis.y) / determinant;
    let inverseY = vec2f(-clip.basis.z, clip.basis.x) / determinant;
    let point = world - clip.translation;
    let local = inverseX * point.x + inverseY * point.y - clip.clipOrigin;
    if (any(local < vec2f(0)) || any(local > clip.clipSize)) { return 0.0; }
    if (any(clip.clipRadii > vec4f(0.0))) {
      let halfSize = clip.clipSize * 0.5;
      let edge = sunglintBoxDistance(local - halfSize, halfSize, clip.clipRadii, clip.clipRadii,
        inverseX / viewport.pixelsPerPoint.x, inverseY / viewport.pixelsPerPoint.y);
      coverage = min(coverage, sunglintEdge(edge.x, edge.y));
    }
    clipIndex = clip.parentClipIndex;
  }
  return coverage;
}
`

// The built-in and custom shaders share the same clip and shape coverage.
const quadFragment = quadClipHelpers + /* wgsl */ `
// How much of the fragment the quad covers: the view's box, its corners and border, and the quad's own corners.
fn sunglintQuadCoverage(input: Varyings, dDx: vec2f, dDy: vec2f) -> f32 {
  let rectSize = input.rectShape.xy;
  if (any(input.local < vec2f(0.0)) || any(input.local > rectSize)) {
    return 0.0;
  }
  let rectRadius = input.rectShape.z;
  let kind = input.flags.x & ${quadKindStride - 1}u;
  let sideBorder = kind == ${sideBorderKind}u;
  let uniformBorder = kind == 2u;
  let quadRadius = input.shape.z;
  // Fast path: plain unrounded fills, glyphs, and images skip all SDF math.
  if (rectRadius <= 0.0 && !uniformBorder && !sideBorder && quadRadius <= 0.0) {
    return 1.0;
  }
  let halfSize = rectSize * 0.5;
  let p = input.local - halfSize;
  var mask = 1.0;
  if (rectRadius > 0.0 || sideBorder) {
    let outer = sunglintBoxDistance(p, halfSize, input.radii, input.radii, dDx, dDy);
    mask = sunglintEdge(outer.x, outer.y);
  }
  let blendedBorder = kind == ${borderedFillKind}u || (kind == ${linearGradientKind}u && fract(input.shape.w) > 0.0);
  if (uniformBorder || (blendedBorder && mask > 0.0 && mask < 1.0)) {
    let rectBorder = input.rectShape.w;
    let innerSize = max(halfSize - rectBorder, vec2f(0.0));
    var borderMask = mask;
    if (all(innerSize > vec2f(0.0))) {
      let innerRadii = max(input.radii - vec4f(rectBorder), vec4f(0.0));
      let inner = sunglintBoxDistance(p, innerSize, innerRadii, innerRadii, dDx, dDy);
      borderMask = max(0.0, mask - sunglintEdge(inner.x, inner.y));
    }
    if (uniformBorder) {
      mask = borderMask;
    } else {
      // The border is painted over this fill. Its blend leaves (1 - alpha) of the fill,
      // which should cover only the part of the outer mask that the border does not cover.
      let opacity = select(input.shape.w, fract(input.shape.w) * 2.0, kind == ${linearGradientKind}u);
      let alpha = borderMask * opacity;
      mask = (mask - alpha) / (1.0 - alpha);
    }
  } else if (sideBorder) {
    let start = input.shape.wx;
    let end = input.shape.yz;
    let innerSize = max(halfSize - (start + end) * 0.5, vec2f(0.0));
    if (all(innerSize > vec2f(0.0))) {
      let innerPoint = p - (start - end) * 0.5;
      let innerX = max(input.radii - vec4f(start.x, end.x, end.x, start.x), vec4f(0.0));
      let innerY = max(input.radii - vec4f(start.y, start.y, end.y, end.y), vec4f(0.0));
      let inner = sunglintBoxDistance(innerPoint, innerSize, innerX, innerY, dDx, dDy);
      mask = max(0.0, mask - sunglintEdge(inner.x, inner.y));
    }
  } else if (quadRadius > 0.0) {
    let pixel = max(max(abs(dDx.x) + abs(dDy.x), abs(dDx.y) + abs(dDy.y)), 0.0001);
    let position = (2.0 * input.uv - 1.0) * input.shape.xy;
    mask *= sunglintEdge(sunglintRoundedDistance(position, input.shape.xy, quadRadius), pixel);
  }
  return mask;
}

fn sunglintSideBorderColor(input: Varyings) -> vec4f {
  let size = input.rectShape.xy;
  let p = input.local;
  // Divide corner joins in proportion to the widths of the adjacent edges.
  let distances = vec4f(p.y, size.x - p.x, size.y - p.y, p.x);
  let scaled = distances / max(input.shape, vec4f(0.0001));
  let ratios = vec4f(select(1.0e20, scaled.x, input.shape.x > 0.0), select(1.0e20, scaled.y, input.shape.y > 0.0),
    select(1.0e20, scaled.z, input.shape.z > 0.0), select(1.0e20, scaled.w, input.shape.w > 0.0));
  let topOrRight = select(input.paint.y, input.paint.x, ratios.x <= ratios.y);
  let bottomOrLeft = select(input.paint.w, input.paint.z, ratios.z <= ratios.w);
  return unpack4x8unorm(select(bottomOrLeft, topOrRight, min(ratios.x, ratios.y) <= min(ratios.z, ratios.w)));
}
`

// Abramowitz & Stegun 7.1.27 rational erf approximation (zero exp(), max error < 5e-4).
const quadShadowErf = /* wgsl */ `
fn sunglintErfCoverage(distance: f32, sigma: f32, pixel: f32) -> f32 {
  if (sigma <= 0.0) { return sunglintEdge(distance, pixel); }
  let x = abs(distance) * 0.70710678 / max(sigma, pixel * 0.25);
  let d = 1.0 + x * (0.278393 + x * (0.230389 + x * (0.000972 + x * 0.078108)));
  let d2 = d * d;
  let erf = 1.0 - 1.0 / (d2 * d2);
  return 0.5 + 0.5 * select(-erf, erf, distance < 0.0);
}
`

// Approximate the integral of a Gaussian across a rounded edge using its signed distance.
const quadShadow = quadShadowErf + /* wgsl */ `
fn sunglintShadowCoverage(input: Varyings, dDx: vec2f, dDy: vec2f) -> f32 {
  let pixel = 1.0 / max(viewport.scale, 0.0001);
  let center = input.rectShape.xy * 0.5;
  let box = sunglintBoxDistance(input.local - center, center, input.radii, input.radii, dDx, dDy);
  let outside = 1.0 - sunglintEdge(box.x, pixel);
  if (outside <= 0.0) {
    return 0.0;
  }
  let sigma = input.shape.w;
  let halfSize = input.shape.xy - vec2f(3.0 * sigma + 1.0);
  let point = (2.0 * input.uv - 1.0) * input.shape.xy;
  let radii = select(vec4f(0.0), max(input.radii + vec4f(halfSize.x - center.x), vec4f(0.0)), input.radii > vec4f(0.0));
  let distance = sunglintBoxDistance(point, halfSize, radii, radii, dDx, dDy).x;
  return sunglintErfCoverage(distance, sigma, pixel) * outside;
}
`

// Paints inside the view's rounded padding box where a blurred copy of that box, moved by the offset and shrunk by the spread, is absent.
const quadInsetShadow = /* wgsl */ `
fn sunglintInsetCoverage(input: Varyings, dDx: vec2f, dDy: vec2f) -> f32 {
  let center = input.rectShape.xy * 0.5;
  let border = input.rectShape.w;
  let innerHalf = max(center - vec2f(border), vec2f(0.0));
  if (any(innerHalf <= vec2f(0.0))) {
    return 0.0;
  }
  let innerRadii = max(input.radii - vec4f(border), vec4f(0.0));
  let outer = sunglintBoxDistance(input.local - center, innerHalf, innerRadii, innerRadii, dDx, dDy);
  let inside = sunglintEdge(outer.x, outer.y);
  if (inside <= 0.0) {
    return 0.0;
  }
  let sigma = input.shape.w;
  let adjust = bitcast<vec3f>(input.paint.yzw);
  let halfSize = innerHalf - vec2f(adjust.z);
  if (any(halfSize <= vec2f(0.0))) {
    return inside;
  }
  let holeRadii = select(vec4f(0.0), max(innerRadii - vec4f(adjust.z), vec4f(0.0)), innerRadii > vec4f(0.0));
  let hole = sunglintBoxDistance(input.local - center - adjust.xy, halfSize, holeRadii, holeRadii, dDx, dDy);
  return (1.0 - sunglintErfCoverage(hole.x, sigma, hole.y)) * inside;
}
`

const quadEntry = quadShadow + quadInsetShadow + /* wgsl */ `
@fragment fn fs(input: Varyings) -> @location(0) vec4f {
  // Take screen derivatives uniformly once; all branches below can then exit freely without storage reads.
  let dDx = dpdx(input.local);
  let dDy = dpdy(input.local);
  let uvDdx = dpdx(input.uv);
  let uvDdy = dpdy(input.uv);
  var clipCoverage = 1.0;
  if (input.flags.z != 0xffffffffu) { clipCoverage = sunglintClipCoverage(input.position.xy, input.flags.z); }
  if (clipCoverage <= 0.0) {
    return vec4f(0.0);
  }
  let kind = input.flags.x & ${quadKindStride - 1}u;
  var mask: f32;
  if (kind == ${shadowKind}u) {
    mask = sunglintShadowCoverage(input, dDx, dDy);
  } else if (kind == ${insetShadowKind}u) {
    mask = sunglintInsetCoverage(input, dDx, dDy);
  } else if (kind == ${ringKind}u) {
    mask = 1.0;
  } else {
    mask = sunglintQuadCoverage(input, dDx, dDy);
  }
  mask *= clipCoverage;
  if (mask <= 0.0) {
    return vec4f(0.0);
  }
`

const quadEntryDiscard = /* wgsl */ `
@fragment fn fs(input: Varyings) -> @location(0) vec4f {
  let dDx = dpdx(input.local);
  let dDy = dpdy(input.local);
  var clipCoverage = 1.0;
  if (input.flags.z != 0xffffffffu) { clipCoverage = sunglintClipCoverage(input.position.xy, input.flags.z); }
  let mask = sunglintQuadCoverage(input, dDx, dDy) * clipCoverage;
  if (mask <= 0.0) {
    discard;
  }
  let kind = input.flags.x & ${quadKindStride - 1}u;
`

const quadVisuals = /* wgsl */ `
fn sunglintRingEdge(input: Varyings, spread: f32, dDx: vec2f, dDy: vec2f) -> f32 {
  let center = input.rectShape.xy * 0.5;
  let radii = select(vec4f(0.0), input.radii + vec4f(spread), input.radii > vec4f(0.0));
  let edge = sunglintBoxDistance(input.local - center, center + vec2f(spread), radii, radii, dDx, dDy);
  return sunglintEdge(edge.x, edge.y);
}

fn sunglintRing(input: Varyings, dDx: vec2f, dDy: vec2f) -> vec4f {
  let ring = unpack4x8unorm(input.paint.x);
  let gap = unpack4x8unorm(input.paint.y);
  let offset = bitcast<f32>(input.paint.z);
  let spread = bitcast<f32>(input.paint.w);
  let base = sunglintRingEdge(input, 0.0, dDx, dDy);
  let middle = sunglintRingEdge(input, offset, dDx, dDy);
  let border = sunglintRingEdge(input, spread, dDx, dDy);
  return vec4f(ring.rgb * ring.a, ring.a) * max(0.0, border - middle) +
    vec4f(gap.rgb * gap.a, gap.a) * max(0.0, middle - base);
}

const gradientDirections = array<vec2f, 8>(
  vec2f(0, -1), vec2f(1, -1), vec2f(1, 0), vec2f(1, 1),
  vec2f(0, 1), vec2f(-1, 1), vec2f(-1, 0), vec2f(-1, -1)
);

fn sunglintOklab(rgb: vec3f) -> vec3f {
  let linear = select(rgb / 12.92, pow((rgb + vec3f(0.055)) / 1.055, vec3f(2.4)), rgb > vec3f(0.04045));
  let cone = mat3x3f(
    0.41222147, 0.21190350, 0.08830246,
    0.53633254, 0.68069955, 0.28171884,
    0.05144599, 0.10739696, 0.62997870
  ) * linear;
  let cbrt = select(vec3f(0.0), pow(max(cone, vec3f(0.0)), vec3f(1.0 / 3.0)), cone > vec3f(0.0));
  return mat3x3f(
    0.21045426, 1.97799850, 0.02590404,
    0.79361779, -2.42859221, 0.78277177,
    -0.00407205, 0.45059371, -0.80867577
  ) * cbrt;
}

fn sunglintSrgb(lab: vec3f) -> vec3f {
  let cone = mat3x3f(
    1.0, 1.0, 1.0,
    0.39633778, -0.10556135, -0.08948418,
    0.21580376, -0.06385417, -1.29148555
  ) * lab;
  let rgb = clamp(mat3x3f(
    4.07674166, -1.26843800, -0.00419609,
    -3.30771159, 2.60975740, -0.70341861,
    0.23096993, -0.34131940, 1.70761470
  ) * (cone * cone * cone), vec3f(0.0), vec3f(1.0));
  return select(12.92 * rgb, 1.055 * pow(rgb, vec3f(1.0 / 2.4)) - vec3f(0.055), rgb > vec3f(0.0031308));
}

fn sunglintGradient(input: Varyings) -> vec4f {
  var direction = gradientDirections[u32(input.shape.w) & 7u];
  let size = input.rectShape.xy;
  if (all(abs(direction) > vec2f(0.0))) { direction *= size.yx; }
  let position = clamp(0.5 + dot(input.local - size * 0.5, direction) / dot(size, abs(direction)), 0.0, 1.0);
  var start = unpack4x8unorm(input.paint.x);
  var end = unpack4x8unorm(input.paint.y);
  var startAt = f32(input.paint.w & 1023u) / 1023.0;
  var endAt = f32((input.paint.w >> 20u) & 1023u) / 1023.0;
  if ((input.paint.w & 0x40000000u) != 0u) {
    let via = unpack4x8unorm(input.paint.z);
    let middle = f32((input.paint.w >> 10u) & 1023u) / 1023.0;
    if (position < middle) { end = via; endAt = middle; }
    else { start = via; startAt = middle; }
  }
  let t = select(select(0.0, 1.0, position >= endAt), clamp((position - startAt) / max(endAt - startAt, 0.0001), 0.0, 1.0), endAt > startAt);
  let alpha = mix(start.a, end.a, t);
  if (alpha <= 0.0) { return vec4f(0.0); }
  let lab = mix(sunglintOklab(start.rgb) * start.a, sunglintOklab(end.rgb) * end.a, t) / alpha;
  return vec4f(sunglintSrgb(lab) * alpha, alpha);
}
`

const quadColor = /* wgsl */ `
  if (kind == ${ringKind}u) {
    return sunglintRing(input, dDx, dDy) * mask;
  }
  if (kind == ${linearGradientKind}u) {
    return sunglintGradient(input) * mask;
  }
  var paintColor = bitcast<vec4f>(input.paint);
  if (kind == 1u || kind == 5u || kind == 6u) {
    let layer = (input.flags.x >> ${quadKindBits}u) & ${quadLayerMask}u;
    let uv = paintColor.xy + input.uv * paintColor.zw;
    let texel = textureSampleGrad(imageTexture, imageSampler, uv, layer, uvDdx * paintColor.zw, uvDdy * paintColor.zw);
    if (kind == 1u) {
      return texel * mask;
    }
    let tint = unpack4x8unorm(input.flags.y);
    if (kind == 6u) {
      return texel * (mask * tint.a);
    }
    let opacity = texel.a * mask * tint.a;
    return vec4f(tint.rgb * opacity, opacity);
  }
  if (kind == ${sideBorderKind}u) {
    paintColor = sunglintSideBorderColor(input);
  } else if (kind == ${insetShadowKind}u) {
    paintColor = unpack4x8unorm(input.paint.x);
  }
  return vec4f(paintColor.rgb * paintColor.a, paintColor.a) * mask;
}
`

const quadBody = quadGeometry + quadFragment + quadVisuals + quadEntry + quadColor
export default quadBindings() + quadBody
export const webGl2QuadShader = quadBindings(false, textureTables) + quadBody

const blurKernel = /* wgsl */ `
fn sunglintBlurSample(image: texture_2d<f32>, point: vec2f, upper: vec2f, inverseSize: vec2f) -> vec4f {
  return textureSampleLevel(image, imageSampler, clamp(point, vec2f(0.5), upper) * inverseSize, 0.0);
}

fn sunglintGaussian(image: texture_2d<f32>, p: vec2f, extent: vec2f, direction: vec2f, sigma: f32) -> vec4f {
  let inverseSize = 1.0 / vec2f(textureDimensions(image));
  let upper = extent - 0.5;
  var result = sunglintBlurSample(image, p, upper, inverseSize);
  var total = 1.0;
  let radius = ceil(3.0 * sigma);
  let taps = min(radius, 48.0);
  let spacing = max(1.0, radius / 48.0);
  let exponent = -0.5 * pow(spacing / max(0.001, sigma), 2.0);
  var ratio = exp(exponent);
  let ratioStep = exp(2.0 * exponent);
  var weight = 1.0;
  for (var i = 1.0; i <= taps; i += 2.0) {
    let first = weight * ratio;
    ratio *= ratioStep;
    let second = select(0.0, first * ratio, i + 1.0 <= taps);
    let pair = first + second;
    if (pair <= 0.000001) { break; }
    // Linear sampling combines two adjacent Gaussian taps into one fetch.
    let offset = direction * ((i + second / pair) * spacing);
    result += (sunglintBlurSample(image, p - offset, upper, inverseSize) +
      sunglintBlurSample(image, p + offset, upper, inverseSize)) * pair;
    total += 2.0 * pair;
    weight = second;
    ratio *= ratioStep;
  }
  return result / total;
}
`

export const backdropHorizontalShader = /* wgsl */ `
struct Filter { extent: vec2f, sigma: f32, _padding: f32, _reserved: vec4f }
@group(0) @binding(0) var<uniform> horizontalFilter: Filter;
@group(1) @binding(0) var imageSampler: sampler;
@group(1) @binding(1) var imageTexture: texture_2d<f32>;
struct FilterVertex { @builtin(position) position: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) index: u32) -> FilterVertex {
  let uv = vec2f(f32(index & 1u), f32(index >> 1u));
  return FilterVertex(vec4f(uv * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), uv);
}
` + blurKernel + /* wgsl */ `
@fragment fn fs(in: FilterVertex) -> @location(0) vec4f {
  return sunglintGaussian(imageTexture, in.uv * horizontalFilter.extent, horizontalFilter.extent,
    vec2f(1, 0), horizontalFilter.sigma);
}
`

/** Shared upper bound (in logical pixels per axis) on backdrop glass sampling displacement.
 * Also used as the conservative fallback for legacy packets in `packages/native/draw_stream.rs`. */
export const MAX_GLASS_DISPLACEMENT_LOGICAL = 40

const backdropBody = /* wgsl */ `
@group(1) @binding(2) var horizontalTexture: texture_2d<f32>;
` + quadGeometry + quadFragment + blurKernel + quadEntryDiscard + /* wgsl */ `
  let point = input.position.xy - viewport.sampleArea.xy;
  let size = viewport.sampleArea.zw;
  let inverseSize = 1.0 / vec2f(textureDimensions(imageTexture));
  let original = sunglintBlurSample(imageTexture, point, size - 0.5, inverseSize);
  if (viewport.sigma == 0.0) { return original; }
  let reduction = viewport.filterSize / size;
  let blurred = sunglintGaussian(horizontalTexture, point * reduction, viewport.filterSize,
    vec2f(0, 1), viewport.sigma * reduction.y);
  return mix(original, blurred, mask * viewport.filterOpacity);
}
`

/** Finish the separable blur and mix it with the original pixels at the rounded edge. */
export const backdropShader = quadBindings(true) + backdropBody
export const webGl2BackdropShader = quadBindings(true, textureTables) + backdropBody

const backdropHelpers = /* wgsl */ `
var<private> _sunglintBdPoint: vec2f;
var<private> _sunglintBdSize: vec2f;
var<private> _sunglintBdInvSize: vec2f;
var<private> _sunglintBdReduction: vec2f;
var<private> _sunglintBdRectSize: vec2f;
var<private> _sunglintBdLocalP: vec2f;
var<private> _sunglintBdHalfSize: vec2f;
var<private> _sunglintBdRadii: vec4f;
var<private> _sunglintBdDx: vec2f;
var<private> _sunglintBdDy: vec2f;

fn sunglintRectSize() -> vec2f { return _sunglintBdRectSize; }

fn sunglintBoxSdf() -> f32 {
  return sunglintBoxDistance(_sunglintBdLocalP, _sunglintBdHalfSize, _sunglintBdRadii, _sunglintBdRadii, _sunglintBdDx, _sunglintBdDy).x;
}

fn sunglintBoxNormal() -> vec2f {
  let eps = 0.5;
  let gx = sunglintBoxDistance(_sunglintBdLocalP + vec2f(eps, 0.0), _sunglintBdHalfSize, _sunglintBdRadii, _sunglintBdRadii, _sunglintBdDx, _sunglintBdDy).x -
           sunglintBoxDistance(_sunglintBdLocalP - vec2f(eps, 0.0), _sunglintBdHalfSize, _sunglintBdRadii, _sunglintBdRadii, _sunglintBdDx, _sunglintBdDy).x;
  let gy = sunglintBoxDistance(_sunglintBdLocalP + vec2f(0.0, eps), _sunglintBdHalfSize, _sunglintBdRadii, _sunglintBdRadii, _sunglintBdDx, _sunglintBdDy).x -
           sunglintBoxDistance(_sunglintBdLocalP - vec2f(0.0, eps), _sunglintBdHalfSize, _sunglintBdRadii, _sunglintBdRadii, _sunglintBdDx, _sunglintBdDy).x;
  let g = vec2f(gx, gy);
  let glen = length(g);
  return select(vec2f(0.0, -1.0), g / glen, glen > 0.0001);
}

fn sunglintBackdropPoint(offsetPx: vec2f) -> vec2f {
  let limit = vec2f(_sunglintMaxDisplacement);
  return _sunglintBdPoint + clamp(offsetPx, -limit, limit) * viewport.scale;
}

fn sunglintSampleOriginal(offsetPx: vec2f) -> vec4f {
  return sunglintBlurSample(imageTexture, sunglintBackdropPoint(offsetPx), _sunglintBdSize - 0.5, _sunglintBdInvSize);
}

fn sunglintSampleBlurred(offsetPx: vec2f) -> vec4f {
  if (viewport.sigma == 0.0) { return sunglintSampleOriginal(offsetPx); }
  return sunglintGaussian(horizontalTexture, sunglintBackdropPoint(offsetPx) * _sunglintBdReduction,
    viewport.filterSize, vec2f(0, 1), viewport.sigma * _sunglintBdReduction.y);
}
`

/** Compose a custom or built-in backdrop shader onto the shared backdrop quad pipeline layout. */
export function quadBackdropShader(shader: BackdropShader, webGl2 = false): string {
  return quadBindings(true, webGl2 ? textureTables : storageTables) + /* wgsl */ `
const _sunglintMaxDisplacement = f32(${shader.maxDisplacement ?? 0});
@group(1) @binding(2) var horizontalTexture: texture_2d<f32>;
` + quadGeometry + quadFragment + blurKernel + backdropHelpers + shader.wgsl + quadEntryDiscard + /* wgsl */ `
  _sunglintBdPoint = input.position.xy - viewport.sampleArea.xy;
  _sunglintBdSize = viewport.sampleArea.zw;
  _sunglintBdInvSize = 1.0 / vec2f(textureDimensions(imageTexture));
  _sunglintBdReduction = viewport.filterSize / _sunglintBdSize;
  _sunglintBdRectSize = input.rectShape.xy;
  _sunglintBdHalfSize = _sunglintBdRectSize * 0.5;
  _sunglintBdLocalP = input.local - _sunglintBdHalfSize;
  _sunglintBdRadii = input.radii;
  _sunglintBdDx = dDx;
  _sunglintBdDy = dDy;
  let original = sunglintBlurSample(imageTexture, _sunglintBdPoint, _sunglintBdSize - 0.5, _sunglintBdInvSize);
  preparePaint(input.flags.x >> ${quadUniformShift}u, _sunglintBdRectSize, viewport.scale);
  let shaded = shadeBackdrop(input.uv);
  return mix(original, shaded, mask * viewport.filterOpacity);
}
`
}

export function quadPaintShader(shader: PaintShader, webGl2 = false): string {
  return quadBindings(false, webGl2 ? textureTables : storageTables) + shader.wgsl + quadGeometry + quadFragment + quadEntryDiscard + /* wgsl */ `
  var base = input.flags.x >> ${quadUniformShift}u;
  var size = input.shape.xy * 2.0;
  var coord = input.uv;
  if (kind == ${textMaskKind}u) {
    // All glyphs sample the same paint in the unrotated run's coordinate system.
    let center = bitcast<vec2f>(vec2u(sunglintPaintWord(base), sunglintPaintWord(base + 1u)));
    size = bitcast<vec2f>(vec2u(sunglintPaintWord(base + 2u), sunglintPaintWord(base + 3u)));
    let cs = bitcast<vec2f>(vec2u(sunglintPaintWord(base + 4u), sunglintPaintWord(base + 5u)));
    let d = input.local - center;
    coord = vec2f(dot(d, cs), dot(d, vec2f(-cs.y, cs.x))) / size + 0.5;
    base = sunglintPaintWord(base + 6u);
  }
  preparePaint(base, size, viewport.scale);
  let color = shade(coord);
  var glyphCoverage = 1.0;
  if (kind == ${textMaskKind}u) {
    let layer = (input.flags.x >> ${quadKindBits}u) & ${quadLayerMask}u;
    let textureRect = bitcast<vec4f>(input.paint);
    let uv = textureRect.xy + input.uv * textureRect.zw;
    glyphCoverage = textureSampleLevel(imageTexture, imageSampler, uv, layer, 0.0).a;
  }
  return vec4f(color.rgb * color.a, color.a) * (mask * glyphCoverage);
}
`
}
