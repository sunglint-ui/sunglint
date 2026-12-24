//! A stack is an ordered scan. A clean interval can reuse its output only
//! when its incoming prefix agrees with the previous pass. Preserve the
//! original f32 measurement and f64 placement order even across intervals.

use super::*;

#[derive(Clone, Copy)]
pub(super) struct StackInputs {
    pub align: u32,
    pub width: f32,
    pub height: f32,
    pub gap: f32,
}

#[derive(Clone, Copy)]
pub(super) struct StackBox {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub gap: f32,
    pub align: u32,
    pub justify: u32,
    pub natural: bool,
}

#[derive(Clone, Copy, Default, PartialEq)]
pub(super) struct Metrics {
    pub height: f32,
    pub widest: f32,
    pub gaps: Gaps,
    grow: bool,
    shrink: bool,
    dynamic_h: bool,
}

#[derive(Clone, Copy, PartialEq)]
struct Line {
    x: f32,
    width: f32,
    gap: f32,
    align: u32,
    bottom: f32,
    count: usize,
    start: f64,
    between: f64,
}

#[derive(Clone, Copy, Default, PartialEq)]
struct Position {
    y: f64,
    index: usize,
    gaps: Gaps,
}

#[derive(Default)]
struct Segment {
    first: u32,
    stop: u32,
    dirty: bool,
    ideal: Option<f32>,
    measured: Metrics,
    extent: f64,
    placed: Position,
}

#[derive(Default)]
pub(crate) struct StackPlan {
    segments: Vec<Segment>,
    pending: std::ops::Range<usize>,
    inputs: [u32; 4],
    gap: f32,
    line: Option<Line>,
}

const MIN_INDEXED: usize = 64;

impl StackPlan {
    /// Partition the raw sibling list, including currently excluded children.
    /// Every edit of the list itself retires its owner's plan in mark_live_dirty.
    fn partition(&mut self, scene: &mut SoASceneCore, handle: u32) {
        let mut flow = scene.flow(handle);
        let mut count = flow;
        let mut len = 0usize;
        while count.0 != NULL_HANDLE {
            count.advance(scene);
            len += 1;
        }
        // At most 256 groups fit in the spare byte in LayoutNodeMemo.
        let size = len.div_ceil(usize::from(u8::MAX) + 1).max(16);
        self.segments.reserve_exact(len.div_ceil(size));
        while flow.0 != NULL_HANDLE {
            let first = flow.0;
            let index = self.segments.len() as u8;
            for _ in 0..size {
                if flow.0 == NULL_HANDLE {
                    break;
                }
                let (h, _) = flow.advance(scene);
                scene.chunks[handle_chunk(h)].layout_memo[handle_slot(h)].group = index;
            }
            self.segments.push(Segment { first, stop: flow.0, dirty: true, ..Segment::default() });
        }
        self.pending = 0..self.segments.len();
    }

    pub(crate) fn invalidate(&mut self, group: u8) {
        let i = group as usize;
        self.segments[i].dirty = true;
        self.segments[i].ideal = None;
        if self.pending.is_empty() {
            self.pending = i..i + 1;
        } else {
            self.pending.start = self.pending.start.min(i);
            self.pending.end = self.pending.end.max(i + 1);
        }
    }

    pub(crate) fn acknowledge(&mut self) {
        for segment in &mut self.segments[self.pending.clone()] {
            segment.dirty = false;
        }
        self.pending = 0..0;
    }

    /// A transition reads only its own siblings, constant inputs and the
    /// incoming prefix. Equality with the saved output closes the changed range.
    fn scan<T: Copy + PartialEq>(
        &mut self, mut state: T, reusable: bool,
        output: impl Fn(&mut Segment) -> &mut T,
        mut visit: impl FnMut(&mut T, Flow, u32, bool),
    ) -> T {
        let first = if reusable { self.pending.start } else { 0 };
        if first != 0 {
            state = *output(&mut self.segments[first - 1]);
        }
        let mut same = reusable;
        for (index, segment) in self.segments.iter_mut().enumerate().skip(first) {
            if same && index >= self.pending.end {
                break;
            }
            if same && !segment.dirty {
                state = *output(segment);
                continue;
            }
            visit(&mut state, Flow(segment.first), segment.stop, segment.dirty);
            let old = output(segment);
            // A matching prefix cannot certify a different global input (e.g. x).
            same = reusable && state == *old;
            *old = state;
        }
        *output(self.segments.last_mut().unwrap())
    }
}

impl SoASceneCore {
    fn widest_child(&mut self, mut flow: Flow, stop: u32) -> f32 {
        let mut width = 0.0f32;
        while let Some(ch) = flow.before(self, stop) {
            width = width.max(self.ideal_width(ch, Axis::Height));
        }
        width
    }

    /// A max can be grouped, unlike rounded addition. Invalidate it separately
    /// because a parent may skip the width query for any number of ticks.
    pub(super) fn stack_ideal(&mut self, handle: u32) -> f32 {
        let Some(mut plan) = self.stacks.remove(&handle) else {
            return self.widest_child(self.flow(handle), NULL_HANDLE);
        };
        let mut widest = 0.0f32;
        for segment in &mut plan.segments {
            let value = segment.ideal.get_or_insert_with(|| self.widest_child(Flow(segment.first), segment.stop));
            widest = widest.max(*value);
        }
        self.stacks.insert(handle, plan);
        widest
    }

    pub(super) fn measure_stack(
        &mut self, handle: u32, input: StackInputs, dirty: u32, summary: &mut TickSummary,
    ) -> Metrics {
        let key = [input.align, input.width.to_bits(), input.height.to_bits(), input.gap.to_bits()];
        let (cid, slot) = (handle_chunk(handle), handle_slot(handle));
        let wide = self.chunks[cid].layout_memo[slot].wide();
        let mut plan = if wide { self.stacks.remove(&handle) } else { None };
        let before = summary.need_text_measures;
        let metrics = if wide && !self.allow_island_probe
            && dirty & (SOA_DIRTY_SUBTREE_LAYOUT | SOA_DIRTY_SUBTREE_TOPOLOGY) != 0
            && dirty & (SOA_DIRTY_LAYOUT | SOA_DIRTY_TEXT | SOA_DIRTY_TOPOLOGY) == 0
            && plan.as_ref().is_none_or(|p| p.inputs == key)
        {
            let p = plan.get_or_insert_with(|| {
                let mut p = Box::new(StackPlan { inputs: key, ..StackPlan::default() });
                p.partition(self, handle);
                p
            });
            p.scan(Metrics::default(), true, |s| &mut s.measured, |m, flow, stop, changed| {
                self.measure_interval::<true>(flow, stop, input, m, changed, summary);
            })
        } else {
            plan = None;
            let mut m = Metrics::default();
            self.measure_interval::<false>(self.flow(handle), NULL_HANDLE, input, &mut m, true, summary);
            m
        };
        self.flex.reserve(metrics.gaps.count.saturating_sub(self.flex.len()));
        // Only a repeated descendant edit pays to build the index. A direct
        // input or topology edit, a probe or an incomplete solve drops it.
        let memo = &mut self.chunks[cid].layout_memo[slot];
        if metrics.gaps.count >= MIN_INDEXED && !self.allow_island_probe && before == summary.need_text_measures {
            memo.flags |= WIDE_STACK;
            if let Some(p) = plan {
                self.stacks.insert(handle, p);
            }
        } else {
            memo.flags &= !WIDE_STACK;
        }
        metrics
    }

    fn measure_interval<const INDEXED: bool>(
        &mut self, mut flow: Flow, stop: u32, input: StackInputs, m: &mut Metrics, changed: bool,
        summary: &mut TickSummary,
    ) {
        while let Some(ch) = flow.before(self, stop) {
            let (c, slot) = self.node(ch);
            let flags = c.layout_u32(slot, HL_LAYOUT_FLAGS);
            m.gaps.push(input.gap, flags, self.height_factor_of(ch, flags));
            let height = if changed {
                let w = c.layout_f32(slot, HL_WIDTH);
                let h = c.layout_f32(slot, HL_HEIGHT);
                let width = if let Some(pw) = self.proportional_width(w, flags, input.width) {
                    pw
                } else if resolve_child_align(input.align, flags) == LAYOUT_ALIGN_STRETCH && !w.is_finite() {
                    input.width
                } else {
                    self.ideal_width(ch, Axis::Height).min(input.width)
                };
                let height = self.proportional_height(h, flags, input.height);
                self.measure_node(ch, width, Axis::Height, height, summary)
            } else {
                c.geo_f32(slot, HG_MEASURED_H)
            };
            let c = &self.chunks[handle_chunk(ch)];
            m.height += height;
            m.widest = m.widest.max(c.geo_f32(slot, HG_MEASURED_W));
            if INDEXED {
                m.grow |= flex_weight(c, slot, flags, HL_HEIGHT, height, true) != 0.0;
                m.shrink |= flex_weight(c, slot, flags, HL_HEIGHT, height, false) != 0.0;
                m.dynamic_h |= has_basis(flags)
                    || (flags & LAYOUT_FLAG_HEIGHT_PCT) != 0
                    || child_sizing(flags) == LAYOUT_SIZING_MATCH_PARENT;
            }
        }
    }

    pub(super) fn place_stack(
        &mut self, handle: u32, area: StackBox, summary: &mut TickSummary, mut placed: Option<&mut Vec<u32>>,
    ) {
        let memo = self.chunks[handle_chunk(handle)].layout_memo[handle_slot(handle)];
        if memo.wide() && let Some(mut p) = self.stacks.remove(&handle) && memo.phase != Phase::Empty {
            let m = p.segments.last().unwrap().measured;
            let gap = m.gaps.total(area.gap);
            let remaining = (area.height - gap).max(0.0) - m.height;
            // A nonzero active weight or basis/percentage height couples the whole line.
            // Use the original constrained flex solver for that case.
            if area.natural || (!m.dynamic_h && !(remaining > 0.0 && m.grow || remaining < 0.0 && m.shrink)) {
                let reuse_extent = p.line.is_some() && gap == p.gap;
                let extent = p.scan(gap as f64, reuse_extent, |s| &mut s.extent, |total, mut flow, stop, _| {
                    while let Some(ch) = flow.before(self, stop) {
                        let (c, slot) = self.node(ch);
                        *total += c.geo_f32(slot, HG_MEASURED_H) as f64;
                    }
                });
                p.gap = gap;
                let line = area.line(extent, m.gaps.count);
                let pos = Position { y: line.start, ..Position::default() };
                let same = p.line == Some(line);
                p.scan(pos, same, |s| &mut s.placed, |pos, mut flow, stop, _| {
                    while let Some(ch) = flow.before(self, stop) {
                        let item = self.stack_item(ch, &mut pos.gaps, area.gap, None);
                        self.place_stack_item(item, line, pos, summary, placed.as_deref_mut());
                    }
                });
                p.line = Some(line);
                self.stacks.insert(handle, p);
                return;
            }
            p.line = None;
            self.stacks.insert(handle, p);
        }

        let start = self.flex.len();
        let mut gaps = Gaps::default();
        let definite_h = (!area.natural && area.height.is_finite()).then_some(area.height);
        let mut flow = self.flow(handle);
        while let Some(ch) = flow.next(self) {
            let item = self.stack_item(ch, &mut gaps, area.gap, definite_h);
            self.flex.push(item);
        }
        let gap = gaps.total(area.gap);
        if !area.natural {
            self.distribute(start, Axis::Height, (area.height as f64 - gap as f64).max(0.0));
        }
        let extent = self.flex[start..].iter().fold(gap as f64, |sum, item| sum + item.size as f64);
        let line = area.line(extent, gaps.count);
        let mut pos = Position { y: line.start, ..Position::default() };
        for i in start..self.flex.len() {
            self.place_stack_item(self.flex[i], line, &mut pos, summary, placed.as_deref_mut());
        }
        self.flex.truncate(start);
    }

    #[inline]
    fn stack_item(&self, ch: u32, gaps: &mut Gaps, gap: f32, definite_h: Option<f32>) -> FlexItem {
        let (c, slot) = self.node(ch);
        let flags = c.layout_u32(slot, HL_LAYOUT_FLAGS);
        let factor = self.height_factor_of(ch, flags);
        let height = c.geo_f32(slot, HG_MEASURED_H);
        let (base, hypothetical) = if let Some(area_h) = definite_h {
            if let Some(b) = self.flex_basis_of(ch, flags, area_h) {
                let clamped = if flags & LAYOUT_FLAG_HAS_RESIZE_FACTOR != 0 {
                    b
                } else {
                    clamp_limits(b, c.layout_f32(slot, HL_MIN_H), c.layout_f32(slot, HL_MAX_H))
                };
                (b * factor, clamped * factor)
            } else {
                let spec_h = c.layout_f32(slot, HL_HEIGHT);
                let pct_h = self.proportional_height(spec_h, flags, area_h);
                if pct_h.is_finite() {
                    let clamped = if flags & LAYOUT_FLAG_HAS_RESIZE_FACTOR != 0 {
                        pct_h
                    } else {
                        clamp_limits(pct_h, c.layout_f32(slot, HL_MIN_H), c.layout_f32(slot, HL_MAX_H))
                    };
                    let h = clamped * factor;
                    (h, h)
                } else {
                    (height, height)
                }
            }
        } else {
            (height, height)
        };
        let delta = gaps.push(gap, flags, factor);
        FlexItem::new(ch, base, hypothetical, delta)
    }

    #[inline]
    fn place_stack_item(
        &mut self, item: FlexItem, line: Line, pos: &mut Position,
        summary: &mut TickSummary, placed: Option<&mut Vec<u32>>,
    ) {
        let (c, slot) = self.node(item.child);
        let width = c.geo_f32(slot, HG_MEASURED_W);
        let flags = c.layout_u32(slot, HL_LAYOUT_FLAGS);
        let seam = is_seam(flags);
        let y = if seam {
            if pos.index > 0 && pos.index < line.count {
                (pos.y + (line.gap as f64 + line.between) * 0.5) as f32
            } else {
                pos.y as f32
            }
        } else {
            pos.y += item.gap as f64 + if pos.index > 0 { line.between } else { 0.0 };
            pos.y as f32
        };
        let height = if !seam && y + item.size > line.bottom {
            clamp_f32_edge(y, item.size, line.bottom)
        } else {
            item.size
        };
        let x = line.x + aligned(resolve_child_align(line.align, flags), line.width, width);
        self.place_node(item.child, [x, y, width, height], summary, placed);
        if !seam {
            pos.y += height as f64;
            pos.index += 1;
        }
    }
}

impl StackBox {
    fn line(self, extent: f64, count: usize) -> Line {
        let (lead, between) = if self.natural {
            (0.0, 0.0)
        } else {
            justify_offsets(self.justify, self.height as f64, extent, count)
        };
        let overflow = self.natural || extent > self.height as f64 + 1e-3;
        Line {
            x: self.x, width: self.width, gap: self.gap, align: self.align, count,
            bottom: if overflow { f32::INFINITY } else { self.y + self.height },
            start: self.y as f64 + lead, between,
        }
    }
}

#[cfg(test)]
mod tests;
