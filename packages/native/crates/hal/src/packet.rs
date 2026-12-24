use crate::{
    damage::{MAX_RECTS, Rect},
    draw_stream::validate_compositions,
    node_api::Result,
};

pub(crate) const STRIDES: [u32; 5] = [4, 48, 48, 64, 4];

pub(crate) struct Packet<'a> {
    pub size: [u32; 2],
    pub logical: [f32; 2],
    pub clear: wgpu_types::Color,
    pub capacities: [u32; 5],
    pub dirty: Option<&'a [Rect]>,
    pub ranges: &'a [[u32; 3]],
    pub bytes: &'a [u8],
    pub draws: &'a [[u32; 8]],
}

impl<'a> Packet<'a> {
    pub fn parse(
        view: &[f32],
        buffers: &'a [u32],
        ranges: &'a [u32],
        bytes: &'a [u8],
        draws: &'a [u32],
    ) -> Result<Self> {
        let &[width_points, height_points, r, g, b, a] = view else {
            return Err("Invalid viewport.".into());
        };
        let &[
            width,
            height,
            order,
            quads,
            rects,
            anchors,
            uniforms,
            ref extra @ ..,
        ] = buffers
        else {
            return Err("Invalid frame buffer sizes.".into());
        };
        if width == 0
            || height == 0
            || width_points <= 0.0
            || height_points <= 0.0
            || !view.iter().all(|value| value.is_finite())
        {
            return Err("Invalid viewport extent.".into());
        }
        let size = [width, height];
        let dirty = match extra {
            [] | [0, _, _, _, _] | [1, _, _, 0, _] | [1, _, _, _, 0] => None,
            [count, words @ ..] if (1..=MAX_RECTS as u32).contains(count) => {
                let (rects, rest) = words.as_chunks::<4>();
                if !rest.is_empty()
                    || rects.len() != *count as usize
                    || !rects.iter().all(|&r| fits(r, size))
                {
                    return Err("Invalid damage regions.".into());
                }
                (!rects.contains(&[0, 0, width, height])).then_some(rects)
            }
            _ => return Err("Invalid damage rect.".into()),
        };
        let capacities = [order, quads, rects, anchors, uniforms];
        if capacities
            .iter()
            .zip(STRIDES)
            .any(|(&size, stride)| size == 0 || size % stride != 0)
        {
            return Err("Invalid quad table capacity.".into());
        }
        let (ranges, extra_ranges) = ranges.as_chunks::<3>();
        let (draws, extra_draws) = draws.as_chunks::<8>();
        if !extra_ranges.is_empty() || !extra_draws.is_empty() {
            return Err("Invalid packed frame.".into());
        }
        let mut remaining = bytes.len();
        for &[table, offset, length] in ranges {
            let size = *capacities
                .get(table as usize)
                .ok_or("Invalid upload table index.")?;
            if length == 0
                || offset % 4 != 0
                || length % 4 != 0
                || offset.checked_add(length).is_none_or(|end| end > size)
                || length as usize > remaining
            {
                return Err("Invalid quad table upload.".into());
            }
            remaining -= length as usize;
        }
        if remaining != 0 {
            return Err("Unused table bytes.".into());
        }
        validate_compositions(draws, width, height)?;
        for &[start, count, _, _, x, y, w, h] in draws {
            if count != 0
                && (start
                    .checked_add(count)
                    .is_none_or(|end| end > order / STRIDES[0])
                    || !fits([x, y, w, h], size))
            {
                return Err("Invalid draw range or scissor.".into());
            }
        }
        Ok(Self {
            size,
            logical: [width_points, height_points],
            clear: wgpu_types::Color {
                r: r.into(),
                g: g.into(),
                b: b.into(),
                a: a.into(),
            },
            capacities,
            dirty,
            ranges,
            bytes,
            draws,
        })
    }

    pub fn color(&self) -> [f32; 4] {
        [
            self.clear.r as f32,
            self.clear.g as f32,
            self.clear.b as f32,
            self.clear.a as f32,
        ]
    }
}

pub(crate) struct OverlayPacket<'a> {
    pub size: [u32; 2],
    pub logical: [f32; 2],
    pub origin: [f32; 2],
    pub content_only: bool,
    pub clear: wgpu_types::Color,
    pub draws: &'a [[u32; 8]],
}

impl<'a> OverlayPacket<'a> {
    pub fn parse(
        view: &[f32],
        buffers: &[u32],
        draws: &'a [u32],
        order_capacity: u32,
    ) -> Result<Self> {
        let &[origin_x, origin_y, width_points, height_points, r, g, b, a] = view else {
            return Err("Invalid overlay viewport.".into());
        };
        let (width, height, content_only) = match *buffers {
            [w, h] => (w, h, false),
            [w, h, 1] => (w, h, true),
            _ => return Err("Invalid overlay surface size.".into()),
        };
        if width == 0
            || height == 0
            || width_points <= 0.0
            || height_points <= 0.0
            || !view.iter().all(|value| value.is_finite())
        {
            return Err("Invalid overlay viewport extent.".into());
        }
        let (draws, extra_draws) = draws.as_chunks::<8>();
        if !extra_draws.is_empty() {
            return Err("Invalid packed overlay frame.".into());
        }
        let size = [width, height];
        validate_compositions(draws, width, height)?;
        for &[start, count, _, _, x, y, w, h] in draws {
            if count != 0
                && (start
                    .checked_add(count)
                    .is_none_or(|end| end > order_capacity / STRIDES[0])
                    || !fits([x, y, w, h], size))
            {
                return Err("Invalid overlay draw range or scissor.".into());
            }
        }
        Ok(Self {
            size,
            logical: [width_points, height_points],
            origin: [origin_x, origin_y],
            content_only,
            clear: wgpu_types::Color {
                r: r.into(),
                g: g.into(),
                b: b.into(),
                a: a.into(),
            },
            draws,
        })
    }

    pub fn color(&self) -> [f32; 4] {
        [
            self.clear.r as f32,
            self.clear.g as f32,
            self.clear.b as f32,
            self.clear.a as f32,
        ]
    }
}

fn fits([x, y, w, h]: [u32; 4], [width, height]: [u32; 2]) -> bool {
    w > 0
        && h > 0
        && x.checked_add(w).is_some_and(|end| end <= width)
        && y.checked_add(h).is_some_and(|end| end <= height)
}

pub(crate) fn intersect([x, y, w, h]: [u32; 4], [a, b, c, d]: [u32; 4]) -> Option<[u32; 4]> {
    let left = u64::from(x).max(u64::from(a));
    let top = u64::from(y).max(u64::from(b));
    let right = (u64::from(x) + u64::from(w)).min(u64::from(a) + u64::from(c));
    let bottom = (u64::from(y) + u64::from(h)).min(u64::from(b) + u64::from(d));
    (left < right && top < bottom).then(|| {
        [
            left as u32,
            top as u32,
            (right - left) as u32,
            (bottom - top) as u32,
        ]
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn intersect_is_total_and_overflow_safe() {
        let edges = [0u32, 1, 10, u32::MAX - 10, u32::MAX];
        for &x in &edges {
            for &w in &edges {
                for &a in &edges {
                    for &c in &edges {
                        let res = intersect([x, 0, w, 10], [a, 0, c, 10]);
                        let left = u64::from(x).max(u64::from(a));
                        let right = (u64::from(x) + u64::from(w)).min(u64::from(a) + u64::from(c));
                        if left < right {
                            assert_eq!(res, Some([left as u32, 0, (right - left) as u32, 10]));
                        } else {
                            assert_eq!(res, None);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn region_count_bounds_and_payload_must_agree() {
        let parse = |extra: &[u32]| {
            let mut buffers = vec![100, 80, 4, 48, 48, 64, 4];
            buffers.extend_from_slice(extra);
            Packet::parse(&[100.0, 80.0, 0.0, 0.0, 0.0, 1.0], &buffers, &[], &[], &[])
                .map(|packet| packet.dirty.map_or(0, <[Rect]>::len))
        };
        assert_eq!(parse(&[]).unwrap(), 0);
        assert_eq!(parse(&[1, 0, 0, 0, 0]).unwrap(), 0);
        assert_eq!(parse(&[1, 50, 60, 50, 20]).unwrap(), 1);
        for n in 2..=MAX_RECTS {
            let mut data = vec![n as u32];
            data.extend([0, 0, 4, 4].repeat(n));
            assert_eq!(parse(&data).unwrap(), n);
            data.push(0);
            assert!(parse(&data).is_err());
            data.pop();
            data.pop();
            assert!(parse(&data).is_err());
        }
        for tail in [[0, 0, 0, 4], [0, 79, 4, 2], [u32::MAX, 0, 2, 2]] {
            let mut data = vec![2, 0, 0, 2, 2];
            data.extend(tail);
            assert!(parse(&data).is_err());
        }
        let mut over = vec![MAX_RECTS as u32 + 1];
        over.extend([1, 1, 1, 1].repeat(MAX_RECTS + 1));
        assert!(parse(&over).is_err());
    }
}
