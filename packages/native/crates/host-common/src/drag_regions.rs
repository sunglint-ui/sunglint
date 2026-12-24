use napi_sys::{napi_env, napi_value};

use crate::js::{count, element, named, number};
use crate::node_api::Result;

#[derive(Default)]
pub struct DragRegions {
    viewport: [f64; 2],
    scale: f64,
    bounds: Vec<[f64; 4]>,
}

#[cfg(test)]
mod tests {
    use super::DragRegions;

    #[test]
    fn a_drag_region_requires_current_viewport_metrics() {
        let regions = DragRegions {
            viewport: [520.0, 260.0],
            scale: 2.0,
            bounds: vec![[80.0, 0.0, 400.0, 36.0]],
        };
        assert!(regions.contains([90.0, 10.0], [520.0, 260.0], 2.0));
        assert!(!regions.contains([400.0, 10.0], [520.0, 260.0], 2.0));
        assert!(!regions.contains([90.0, 10.0], [600.0, 260.0], 2.0));
        assert!(!regions.contains([90.0, 10.0], [520.0, 260.0], 1.0));
    }
}

impl DragRegions {
    /// Regions as `[left, top, right, bottom]` for a viewport at the given scale.
    #[allow(dead_code)]
    pub fn new(viewport: [f64; 2], scale: f64, bounds: Vec<[f64; 4]>) -> Self {
        Self { viewport, scale, bounds }
    }

    pub fn from_js(
        env: napi_env,
        [width, height, scale, regions]: [napi_value; 4],
    ) -> Result<Self> {
        let viewport = [number(env, width)?, number(env, height)?];
        let scale = number(env, scale)?;
        if viewport.iter().any(|extent| *extent <= 0.0) || scale <= 0.0 {
            return Err("Invalid window drag viewport.".into());
        }
        let length = count(env, regions)?;
        let mut bounds = Vec::new();
        bounds.try_reserve_exact(length as usize)?;
        for index in 0..length {
            let rect = element(env, regions, index)?;
            let x = number(env, named(env, rect, c"x")?)?;
            let y = number(env, named(env, rect, c"y")?)?;
            let width = number(env, named(env, rect, c"width")?)?;
            let height = number(env, named(env, rect, c"height")?)?;
            if width > 0.0 && height > 0.0 {
                bounds.push([x, y, x + width, y + height]);
            }
        }
        Ok(Self {
            viewport,
            scale,
            bounds,
        })
    }

    pub fn contains(&self, [x, y]: [f64; 2], viewport: [f64; 2], scale: f64) -> bool {
        self.viewport == viewport
            && self.scale == scale
            && self
                .bounds
                .iter()
                .any(|&[left, top, right, bottom]| x >= left && x < right && y >= top && y < bottom)
    }
}
