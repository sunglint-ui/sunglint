//! Draws have a nonzero count. Markers describe subtree captures and backdrop snapshots.
use std::collections::HashSet;

pub(crate) const BACKDROP: u32 = 4;
pub(crate) const CUSTOM_PASS: u32 = 5;
pub(crate) const CUSTOM_BOUNDS: u32 = 6;
const LEGACY_GLASS_DISPLACEMENT: u32 = 40;
const MAX_BACKDROP_DISPLACEMENT: u32 = 48;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct PassArea {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

impl PassArea {
    pub(crate) fn root(width: u32, height: u32) -> Self {
        Self {
            x: 0,
            y: 0,
            width,
            height,
        }
    }

    pub(crate) fn marker(draw: &[u32; 8]) -> Self {
        Self {
            x: draw[2],
            y: draw[3],
            width: draw[4],
            height: draw[5],
        }
    }

    pub(crate) fn rect(self) -> [u32; 4] {
        [self.x, self.y, self.width, self.height]
    }

    pub(crate) fn viewport(self, size: [f32; 2], pixels: [u32; 2]) -> [f32; 8] {
        self.viewport_with_origin(size, pixels, [0.0, 0.0])
    }

    #[allow(dead_code)]
    pub(crate) fn viewport_with_origin(
        self,
        size: [f32; 2],
        pixels: [u32; 2],
        origin: [f32; 2],
    ) -> [f32; 8] {
        let sx = pixels[0] as f32 / size[0];
        let sy = pixels[1] as f32 / size[1];
        [
            self.width as f32,
            self.height as f32,
            sx.min(sy),
            0.0,
            origin[0] * sx + self.x as f32,
            origin[1] * sy + self.y as f32,
            sx,
            sy,
        ]
    }

    #[cfg(test)]
    pub(crate) fn composite(self, child: Self, opacity: f32, viewport: [f32; 8]) -> [f32; 16] {
        [
            self.width as f32,
            self.height as f32,
            viewport[2],
            opacity,
            child.x as f32 - self.x as f32,
            child.y as f32 - self.y as f32,
            child.width as f32,
            child.height as f32,
            0.0,
            0.0,
            0.0,
            0.0,
            0.5,
            0.5,
            0.0,
            0.0,
        ]
    }

    pub(crate) fn composite_3d(
        self,
        child: Self,
        opacity: f32,
        viewport: [f32; 8],
        header: &[u32; 8],
        bounds_marker: &[u32; 8],
    ) -> [f32; 16] {
        let rx = f32::from_bits(header[6]);
        let ry = f32::from_bits(header[7]);
        let persp = f32::from_bits(bounds_marker[6]);
        let packed = bounds_marker[7];
        let (pivot_x, pivot_y, backface_flag) = if (packed & 0x8000_0000) != 0 {
            let px = (packed & 0x7fff) as f32 / 32767.0;
            let py = ((packed >> 15) & 0x7fff) as f32 / 32767.0;
            let bf = if (packed & 0x4000_0000) != 0 {
                1.0
            } else {
                0.0
            };
            (px, py, bf)
        } else {
            (0.5, 0.5, 0.0)
        };
        [
            self.width as f32,
            self.height as f32,
            viewport[2],
            opacity,
            child.x as f32 - self.x as f32,
            child.y as f32 - self.y as f32,
            child.width as f32,
            child.height as f32,
            rx,
            ry,
            persp,
            backface_flag,
            pivot_x,
            pivot_y,
            0.0,
            0.0,
        ]
    }

    pub(crate) fn backdrop(self, sample: Backdrop, viewport: [f32; 8]) -> [f32; 16] {
        let [w, h, scale, _, x, y, sx, sy] = viewport;
        let [filter_width, filter_height] = sample.filter_extent();
        let area = sample.area;
        [
            w,
            h,
            scale,
            sample.opacity,
            x,
            y,
            sx,
            sy,
            (area.x - self.x) as f32,
            (area.y - self.y) as f32,
            area.width as f32,
            area.height as f32,
            filter_width as f32,
            filter_height as f32,
            sample.sigma,
            0.0,
        ]
    }

    fn contains(self, child: Self) -> bool {
        child.x >= self.x
            && child.y >= self.y
            && child.width > 0
            && child.height > 0
            && u64::from(child.x) + u64::from(child.width)
                <= u64::from(self.x) + u64::from(self.width)
            && u64::from(child.y) + u64::from(child.height)
                <= u64::from(self.y) + u64::from(self.height)
    }

    pub(crate) fn scissor(self, [x, y, width, height]: [u32; 4]) -> Option<[u32; 4]> {
        let left = x.max(self.x);
        let top = y.max(self.y);
        let right = (x + width).min(self.x + self.width);
        let bottom = (y + height).min(self.y + self.height);
        (right > left && bottom > top)
            .then(|| [left - self.x, top - self.y, right - left, bottom - top])
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Backdrop {
    pub area: PassArea,
    pub opacity: f32,
    pub sigma: f32,
    pub max_displacement: u32,
    pub shader: u32,
    pub first: u32,
    pub scissor: [u32; 4],
}

impl Backdrop {
    // A snapshot and its single draw are one instruction. Only the old default
    // pipeline has *both* metadata words zero. A sharp custom lens can have zero flags.
    pub(crate) fn decode(entries: &[[u32; 8]]) -> Result<Self, &'static str> {
        let [
            header @ [BACKDROP, 0, ..],
            [first, 1, flags, shader, x, y, w, h],
            ..,
        ] = entries
        else {
            return Err("Expected a backdrop snapshot followed by one draw.");
        };
        let opacity = f32::from_bits(header[6]);
        let sigma = f32::from_bits(header[7]);
        let legacy = *flags == 0 && *shader == 0;
        let max_displacement = if legacy {
            LEGACY_GLASS_DISPLACEMENT
        } else {
            flags >> 1
        };
        if !(0.0..=1.0).contains(&opacity)
            || !(0.0..=65536.0).contains(&sigma)
            || *shader == u32::MAX
            || max_displacement > MAX_BACKDROP_DISPLACEMENT
            || (!legacy && (flags & 1 != 0) != (sigma > 0.0))
        {
            return Err("Invalid backdrop filter metadata.");
        }
        Ok(Self {
            area: PassArea::marker(header),
            opacity,
            sigma,
            max_displacement,
            shader: *shader,
            first: *first,
            scissor: [*x, *y, *w, *h],
        })
    }

    pub(crate) fn filter_extent(self) -> [u32; 2] {
        if self.sigma == 0.0 {
            return [1, 1];
        }
        let scale = if self.sigma >= 2.0 { 2 } else { 1 };
        [
            self.area.width.div_ceil(scale),
            self.area.height.div_ceil(scale),
        ]
    }

    pub(crate) fn horizontal(self) -> [f32; 8] {
        [
            self.area.width as f32,
            self.area.height as f32,
            self.sigma,
            0.0,
            0.0,
            0.0,
            0.0,
            0.0,
        ]
    }
}

#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct CustomPassDraw {
    pub pass_kind: u32,
    pub resource_id: u32,
    pub scissor: [u32; 4],
    pub bounds: PassArea,
    pub has_compute: bool,
}

#[allow(dead_code)]
impl CustomPassDraw {
    pub(crate) fn markers(header: &[u32; 8], bounds: &[u32; 8]) -> Self {
        Self {
            pass_kind: header[2],
            resource_id: header[3],
            scissor: [header[4], header[5], header[6], header[7]],
            bounds: PassArea {
                x: bounds[2],
                y: bounds[3],
                width: bounds[4],
                height: bounds[5],
            },
            has_compute: bounds[6] != 0,
        }
    }
}

pub(crate) fn backdrop_extents(draws: &[[u32; 8]]) -> Option<[[u32; 2]; 2]> {
    let mut original = [0, 0];
    let mut filter = [1, 1];
    for pair in draws.windows(2) {
        if pair[0][0] != BACKDROP || pair[0][1] != 0 {
            continue;
        }
        let sample = Backdrop::decode(pair).ok()?;
        original[0] = original[0].max(sample.area.width);
        original[1] = original[1].max(sample.area.height);
        let [w, h] = sample.filter_extent();
        filter = [filter[0].max(w), filter[1].max(h)];
    }
    let align = |size: [u32; 2]| size.map(|n| (n + 15) & !15);
    (original[0] > 0).then(|| {
        [
            align(original),
            if filter == [1, 1] {
                filter
            } else {
                align(filter)
            },
        ]
    })
}

pub(crate) fn validate_compositions(
    draws: &[[u32; 8]],
    width: u32,
    height: u32,
) -> Result<(), &'static str> {
    let mut stack = Vec::new();
    let mut ids = HashSet::new();
    for (index, &[op, count, id, capture, opacity, end, reserved1, reserved2]) in
        draws.iter().enumerate()
    {
        if count != 0 {
            continue;
        }
        match op {
            1 => {
                let alpha = f32::from_bits(opacity);
                let rx = f32::from_bits(reserved1);
                let ry = f32::from_bits(reserved2);
                if id == 0
                    || !ids.insert(id)
                    || capture > 1
                    || !alpha.is_finite()
                    || !(0.0..=1.0).contains(&alpha)
                    || !rx.is_finite()
                    || !ry.is_finite()
                    || end as usize <= index + 1
                    || end as usize >= draws.len()
                    || (capture == 0 && end as usize != index + 2)
                    || draws
                        .get(index + 1)
                        .is_none_or(|bounds| bounds[0] != 3 || bounds[1] != 0)
                    || stack.len() >= 128
                    || stack
                        .last()
                        .is_some_and(|&(_, parent_end, _)| end as usize >= parent_end)
                {
                    return Err("Invalid subtree composition marker.");
                }
                stack.push((id, end as usize, index));
            }
            2 => {
                if stack
                    .pop()
                    .is_none_or(|(parent, end, _)| parent != id || end != index)
                    || capture != 0
                    || opacity != 0
                    || end != 0
                    || reserved1 != 0
                    || reserved2 != 0
                {
                    return Err("Unbalanced subtree composition markers.");
                }
            }
            3 => {
                let persp = f32::from_bits(reserved1);
                if index == 0
                    || draws[index - 1][0] != 1
                    || draws[index - 1][1] != 0
                    || opacity == 0
                    || end == 0
                    || u64::from(id) + u64::from(opacity) > u64::from(width)
                    || u64::from(capture) + u64::from(end) > u64::from(height)
                    || !persp.is_finite()
                    || persp < 0.0
                    || (reserved2 != 0 && (reserved2 & 0x8000_0000) == 0)
                {
                    return Err("Invalid subtree composition bounds.");
                }
            }
            BACKDROP => {
                let sample = Backdrop::decode(&draws[index..])?;
                let area = stack.last().map_or_else(
                    || PassArea::root(width, height),
                    |&(_, _, begin)| PassArea::marker(&draws[begin + 1]),
                );
                if !area.contains(sample.area) {
                    return Err("Invalid backdrop snapshot marker.");
                }
            }
            CUSTOM_PASS => {
                let Some(next) = draws.get(index + 1) else {
                    return Err("Missing custom pass bounds marker.");
                };
                if next[0] != CUSTOM_BOUNDS || next[1] != 0 {
                    return Err("Invalid custom pass bounds marker.");
                }
                let [_, _, _, _, sx, sy, sw, sh] = draws[index];
                if sw == 0
                    || sh == 0
                    || u64::from(sx) + u64::from(sw) > u64::from(width)
                    || u64::from(sy) + u64::from(sh) > u64::from(height)
                {
                    return Err("Custom pass scissor exceeds its surface.");
                }
                if next[4] == 0 || next[5] == 0 || next[6] > 1 || next[7] != 0 {
                    return Err("Invalid custom pass bounds.");
                }
            }
            CUSTOM_BOUNDS => {
                if index == 0 || draws[index - 1][0] != CUSTOM_PASS || draws[index - 1][1] != 0 {
                    return Err("Unexpected custom pass bounds marker.");
                }
            }
            _ => return Err("Unknown subtree composition marker."),
        }
    }
    if !stack.is_empty() {
        return Err("Unclosed subtree composition marker.");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{BACKDROP, Backdrop, PassArea, backdrop_extents, validate_compositions};

    #[test]
    fn composition_ranges_and_pixel_extents_are_bounded() {
        let begin = [1, 0, 1, 1, 0.5f32.to_bits(), 3, 0, 0];
        let bounds = [3, 0, 4, 8, 16, 16, 0, 0];
        let draw = [0, 1, 0, 0, 0, 0, 32, 32];
        let end = [2, 0, 1, 0, 0, 0, 0, 0];
        assert!(validate_compositions(&[begin, bounds, draw, end], 32, 32).is_ok());
        assert!(validate_compositions(&[begin, bounds, draw], 32, 32).is_err());
        assert!(validate_compositions(&[begin, draw, end], 32, 32).is_err());
        let mut cached = begin;
        cached[3] = 0;
        assert!(validate_compositions(&[cached, bounds, draw, end], 32, 32).is_err());
        cached[5] = 2;
        assert!(validate_compositions(&[cached, bounds, end], 32, 32).is_ok());
        assert!(validate_compositions(&[cached, bounds, end], 16, 16).is_err());
        let mut invalid = cached;
        invalid[4] = f32::NAN.to_bits();
        assert!(validate_compositions(&[invalid, bounds, end], 32, 32).is_err());
        cached[4] = 1.0f32.to_bits();
        assert!(validate_compositions(&[cached, bounds, end], 32, 32).is_ok());
    }

    #[test]
    fn backdrop_snapshots_must_fit_the_active_attachment_and_precede_one_draw() {
        let begin = [1, 0, 1, 1, 0.5f32.to_bits(), 4, 0, 0];
        let bounds = [3, 0, 4, 8, 16, 16, 0, 0];
        let copy = [
            BACKDROP,
            0,
            5,
            9,
            12,
            12,
            0.5_f32.to_bits(),
            4.0_f32.to_bits(),
        ];
        let draw = [0, 1, 0, 0, 0, 0, 32, 32];
        let end = [2, 0, 1, 0, 0, 0, 0, 0];
        let mut commands = [begin, bounds, copy, draw, end];
        assert!(validate_compositions(&commands, 32, 32).is_ok());
        assert_eq!(backdrop_extents(&commands), Some([[16, 16], [16, 16]]));
        let area = PassArea::marker(&bounds);
        let viewport = area.viewport([32.0, 32.0], [32, 32]);
        let sample = Backdrop::decode(&commands[2..]).unwrap();
        let uniform = area.backdrop(sample, viewport);
        assert_eq!(uniform[3], 0.5);
        assert_eq!(uniform[8..], [1.0, 1.0, 12.0, 12.0, 6.0, 6.0, 4.0, 0.0]);
        assert_eq!(
            sample.horizontal(),
            [12.0, 12.0, 4.0, 0.0, 0.0, 0.0, 0.0, 0.0]
        );
        commands[2][2] = 0;
        assert!(validate_compositions(&commands, 32, 32).is_err());
        commands[2] = copy;
        commands[2][6] = f32::NAN.to_bits();
        assert!(validate_compositions(&commands, 32, 32).is_err());
        commands[2] = copy;
        commands[3][1] = 2;
        assert!(validate_compositions(&commands, 32, 32).is_err());
    }

    #[test]
    fn backdrop_metadata_and_filter_extents_are_one_protocol() {
        let mut header = [BACKDROP, 0, 0, 0, 129, 77, 1f32.to_bits(), 0];
        let mut draw = [4, 1, 0, 7, 0, 0, 129, 77];
        for (sigma, size) in [
            (0f32, [1, 1]),
            (1.999, [129, 77]),
            (2.0, [65, 39]),
            (65536.0, [65, 39]),
        ] {
            header[7] = sigma.to_bits();
            for d in 0..=49 {
                for blur in [false, true] {
                    draw[2] = (d << 1) | u32::from(blur);
                    let pair = [header, draw];
                    let valid = d <= 48 && blur == (sigma > 0.0);
                    assert_eq!(validate_compositions(&pair, 129, 77).is_ok(), valid);
                    if valid {
                        let sample = Backdrop::decode(&pair).unwrap();
                        assert_eq!(sample.max_displacement, d);
                        assert_eq!(sample.filter_extent(), size);
                        if !blur {
                            assert_eq!(backdrop_extents(&pair), Some([[144, 80], [1, 1]]));
                        }
                    }
                }
            }
        }
        draw[2] = 0;
        draw[3] = 0;
        assert_eq!(
            Backdrop::decode(&[header, draw]).unwrap().max_displacement,
            40
        );
        for (flags, shader) in [(u32::MAX, 1), (1, u32::MAX)] {
            draw[2] = flags;
            draw[3] = shader;
            assert!(validate_compositions(&[header, draw], 129, 77).is_err());
        }
        assert!(validate_compositions(&[header], 129, 77).is_err());
    }

    #[test]
    fn pass_origins_preserve_world_pixels_and_clip_scissors() {
        assert_eq!(
            PassArea::root(200, 100).viewport([100.0, 50.0], [200, 100]),
            [200.0, 100.0, 2.0, 0.0, 0.0, 0.0, 2.0, 2.0]
        );
        let area = PassArea {
            x: 32,
            y: 16,
            width: 64,
            height: 32,
        };
        assert_eq!(PassArea::marker(&[3, 0, 32, 16, 64, 32, 0, 0]), area);
        let viewport = area.viewport([100.0, 50.0], [200, 100]);
        assert_eq!(viewport, [64.0, 32.0, 2.0, 0.0, 32.0, 16.0, 2.0, 2.0]);
        let shifted = area.viewport_with_origin([100.0, 50.0], [200, 100], [-40.0, -25.0]);
        assert_eq!(shifted, [64.0, 32.0, 2.0, 0.0, -48.0, -34.0, 2.0, 2.0]);
        assert_eq!(area.scissor([16, 20, 32, 40]), Some([0, 4, 16, 28]));
        assert_eq!(area.scissor([0, 0, 16, 16]), None);
        let child = PassArea {
            x: 48,
            y: 16,
            width: 16,
            height: 16,
        };
        assert_eq!(
            area.composite(child, 0.5, viewport),
            [
                64.0, 32.0, 2.0, 0.5, 16.0, 0.0, 16.0, 16.0, 0.0, 0.0, 0.0, 0.0, 0.5, 0.5, 0.0, 0.0
            ]
        );
    }
}
