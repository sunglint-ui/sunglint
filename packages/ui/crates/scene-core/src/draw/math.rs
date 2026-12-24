//! Pure affine, rectangle and record-encoding helpers. No scene or frame state.

#[inline]
pub(super) fn unpack_rgba(packed: u32) -> [f32; 4] {
    [
        ((packed & 0xff) as f32) / 255.0,
        (((packed >> 8) & 0xff) as f32) / 255.0,
        (((packed >> 16) & 0xff) as f32) / 255.0,
        (((packed >> 24) & 0xff) as f32) / 255.0,
    ]
}

#[inline]
pub(super) fn clean_non_neg(v: f32) -> f32 {
    if v.is_finite() && v > 0.0 {
        v
    } else {
        0.0
    }
}

#[inline]
pub(super) fn mul_affine(p: [f64; 6], l: [f64; 6]) -> [f64; 6] {
    [
        p[0] * l[0] + p[2] * l[1],
        p[1] * l[0] + p[3] * l[1],
        p[0] * l[2] + p[2] * l[3],
        p[1] * l[2] + p[3] * l[3],
        p[0] * l[4] + p[2] * l[5] + p[4],
        p[1] * l[4] + p[3] * l[5] + p[5],
    ]
}

#[inline]
pub(crate) fn transform_aabb_f64(m: [f64; 6], x: f64, y: f64, w: f64, h: f64) -> [f64; 4] {
    if m[1] == 0.0 && m[2] == 0.0 && m[0] >= 0.0 && m[3] >= 0.0 {
        let wx = m[0] * x + m[4];
        let wy = m[3] * y + m[5];
        return [wx, wy, m[0] * w, m[3] * h];
    }
    let x1 = x + w;
    let y1 = y + h;
    let px0 = m[0] * x + m[2] * y + m[4];
    let py0 = m[1] * x + m[3] * y + m[5];
    let px1 = m[0] * x1 + m[2] * y + m[4];
    let py1 = m[1] * x1 + m[3] * y + m[5];
    let px2 = m[0] * x + m[2] * y1 + m[4];
    let py2 = m[1] * x + m[3] * y1 + m[5];
    let px3 = m[0] * x1 + m[2] * y1 + m[4];
    let py3 = m[1] * x1 + m[3] * y1 + m[5];
    let min_x = px0.min(px1).min(px2).min(px3);
    let min_y = py0.min(py1).min(py2).min(py3);
    let max_x = px0.max(px1).max(px2).max(px3);
    let max_y = py0.max(py1).max(py2).max(py3);
    [min_x, min_y, max_x - min_x, max_y - min_y]
}

#[inline]
pub(super) fn aabb_to_f32(r: [f64; 4]) -> [f32; 4] {
    [r[0] as f32, r[1] as f32, r[2] as f32, r[3] as f32]
}

#[inline]
pub(super) fn rect_to_f64(r: [f32; 4]) -> [f64; 4] {
    [r[0] as f64, r[1] as f64, r[2] as f64, r[3] as f64]
}

#[inline]
pub(super) fn matrix_f32_bits(m: [f64; 6]) -> [u32; 6] {
    [
        (m[0] as f32).to_bits(),
        (m[1] as f32).to_bits(),
        (m[2] as f32).to_bits(),
        (m[3] as f32).to_bits(),
        (m[4] as f32).to_bits(),
        (m[5] as f32).to_bits(),
    ]
}

#[inline]
pub(super) fn compose_pres_transform(
    base_m: [f64; 6],
    tx: f64,
    ty: f64,
    sx: f64,
    sy: f64,
    rot: f64,
    ox: f64,
    oy: f64,
    w: f64,
    h: f64,
    dx: f64,
    dy: f64,
) -> [f64; 6] {
    let pivot_x = w * ox;
    let pivot_y = h * oy;
    let (cos_r, sin_r) = if rot != 0.0 {
        (rot.cos(), rot.sin())
    } else {
        (1.0f64, 0.0f64)
    };
    let a = cos_r * sx;
    let b = sin_r * sx;
    let c = -sin_r * sy;
    let d = cos_r * sy;
    let lx = dx + tx + (pivot_x - a * pivot_x - c * pivot_y);
    let ly = dy + ty + (pivot_y - b * pivot_x - d * pivot_y);
    mul_affine(base_m, [a, b, c, d, lx, ly])
}

#[inline]
pub(super) fn intersect_rect(a: [f32; 4], b: [f32; 4]) -> [f32; 4] {
    let x = a[0].max(b[0]);
    let y = a[1].max(b[1]);
    let r = (a[0] + a[2]).min(b[0] + b[2]);
    let bt = (a[1] + a[3]).min(b[1] + b[3]);
    [x, y, (r - x).max(0.0), (bt - y).max(0.0)]
}

#[inline]
pub(super) fn intersect_rect_f64(a: [f64; 4], b: [f64; 4]) -> [f64; 4] {
    let x = a[0].max(b[0]);
    let y = a[1].max(b[1]);
    let r = (a[0] + a[2]).min(b[0] + b[2]);
    let bt = (a[1] + a[3]).min(b[1] + b[3]);
    [x, y, (r - x).max(0.0), (bt - y).max(0.0)]
}

#[inline]
pub(super) fn union_rect_4(a: [f32; 4], b: [f32; 4]) -> [f32; 4] {
    if a[2] <= 0.0 || a[3] <= 0.0 {
        return b;
    }
    if b[2] <= 0.0 || b[3] <= 0.0 {
        return a;
    }
    let x = a[0].min(b[0]);
    let y = a[1].min(b[1]);
    let r = (a[0] + a[2]).max(b[0] + b[2]);
    let bt = (a[1] + a[3]).max(b[1] + b[3]);
    [x, y, r - x, bt - y]
}

#[inline]
pub(super) fn compute_corner_radii(raw: [f32; 4], w: f32, h: f32) -> [f32; 4] {
    let tl = clean_non_neg(raw[0]);
    let tr = clean_non_neg(raw[1]);
    let br = clean_non_neg(raw[2]);
    let bl = clean_non_neg(raw[3]);
    let fit = |span: f32, sum: f32| if sum > 0.0 { span / sum } else { 1.0 };
    let scale = 1.0f32
        .min(fit(w, tl + tr))
        .min(fit(w, bl + br))
        .min(fit(h, tl + bl))
        .min(fit(h, tr + br));
    [tl * scale, tr * scale, br * scale, bl * scale]
}

#[inline]
pub(super) fn encode_anchor_record(
    matrix: [f64; 6],
    clip: [f32; 4],
    clip_index: u32,
    parent_clip: u32,
    radii: [f32; 4],
) -> [u32; 16] {
    [
        (matrix[0] as f32).to_bits(),
        (matrix[1] as f32).to_bits(),
        (matrix[2] as f32).to_bits(),
        (matrix[3] as f32).to_bits(),
        (matrix[4] as f32).to_bits(),
        (matrix[5] as f32).to_bits(),
        clip[0].to_bits(),
        clip[1].to_bits(),
        clip[2].to_bits(),
        clip[3].to_bits(),
        clip_index,
        parent_clip,
        radii[0].to_bits(),
        radii[1].to_bits(),
        radii[2].to_bits(),
        radii[3].to_bits(),
    ]
}
