use crate::js::Object;
use crate::node_api::Result;

/// The title-bar band shared by window controls and content that extends under it, in window points.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct TitleBar {
    pub left: f64,
    pub right: f64,
    pub height: f64,
    /// Union of the visible window controls as `[x, y, width, height]`, or zero when none are visible.
    pub controls: [f64; 4],
}

impl TitleBar {
    pub const EMPTY: Self = Self {
        left: 0.0,
        right: 0.0,
        height: 0.0,
        controls: [0.0; 4],
    };

    /// Reserve space beside the window controls, given their frames in top-left window coordinates.
    /// Controls nearer the left edge reserve space from the left, so right-to-left layouts reserve the right.
    pub fn from_controls(width: f64, band: f64, frames: &[[f64; 4]]) -> Self {
        let mut title_bar = Self {
            height: band.max(0.0),
            ..Self::EMPTY
        };
        let visible = frames.iter().filter(|[_, _, w, h]| *w > 0.0 && *h > 0.0);
        let Some([left, top, right, bottom]) = visible.fold(None, |union: Option<[f64; 4]>, &[x, y, w, h]| {
            Some(match union {
                None => [x, y, x + w, y + h],
                Some([l, t, r, b]) => [l.min(x), t.min(y), r.max(x + w), b.max(y + h)],
            })
        }) else {
            return title_bar;
        };
        title_bar.controls = [left, top, right - left, bottom - top];
        title_bar.height = title_bar.height.max(bottom);
        if left <= width - right {
            title_bar.left = right.clamp(0.0, width);
        } else {
            title_bar.right = (width - left).clamp(0.0, width);
        }
        title_bar
    }

    /// Lets the controls fill a title bar of at least `height`, so they share its middle line with the content.
    pub fn fill_height(mut self, height: f64) -> Self {
        let [x, y, width, own_height] = self.controls;
        if width > 0.0 && height > y + own_height {
            self.controls = [x, 0.0, width, height];
            self.height = self.height.max(height);
        }
        self
    }
}

#[derive(Clone, Copy)]
pub struct Metrics {
    pub width: f64,
    pub height: f64,
    pub scale: f64,
    pub visible: bool,
    pub dark: bool,
    pub focused: bool,
    pub minimized: bool,
    pub maximized: bool,
    pub fullscreen: bool,
    pub title_bar: TitleBar,
    /// Monotonic per-window surface geometry generation, incremented on each layout/drawable/scale/visibility change.
    pub geometry_generation: u64,
}

impl Metrics {
    pub const EMPTY: Self = Self {
        width: 0.0,
        height: 0.0,
        scale: 1.0,
        visible: false,
        dark: false,
        focused: false,
        minimized: false,
        maximized: false,
        fullscreen: false,
        title_bar: TitleBar::EMPTY,
        geometry_generation: 0,
    };

    pub fn changed(self, next: Self) -> bool {
        self.width != next.width
            || self.height != next.height
            || self.scale != next.scale
            || self.visible != next.visible
            || self.dark != next.dark
            || self.minimized != next.minimized
            || self.maximized != next.maximized
            || self.fullscreen != next.fullscreen
            || self.title_bar != next.title_bar
    }

    pub fn write(self, object: Object) -> Result<()> {
        object.number(c"width", self.width)?;
        object.number(c"height", self.height)?;
        object.number(c"scale", self.scale)?;
        object.boolean(c"visible", self.visible)?;
        object.boolean(c"dark", self.dark)?;
        object.boolean(c"focused", self.focused)?;
        object.boolean(c"minimized", self.minimized)?;
        object.boolean(c"maximized", self.maximized)?;
        object.boolean(c"fullscreen", self.fullscreen)?;
        object.boolean(c"accessibilityOnDemand", true)?;
        if self.geometry_generation > 0 {
            object.number(c"geometryGeneration", self.geometry_generation as f64)?;
        }
        if self.title_bar != TitleBar::EMPTY {
            let title_bar = Object::new(object.env())?;
            title_bar.number(c"left", self.title_bar.left)?;
            title_bar.number(c"right", self.title_bar.right)?;
            title_bar.number(c"height", self.title_bar.height)?;
            let [x, y, width, height] = self.title_bar.controls;
            if width > 0.0 && height > 0.0 {
                let controls = Object::new(object.env())?;
                controls.number(c"x", x)?;
                controls.number(c"y", y)?;
                controls.number(c"width", width)?;
                controls.number(c"height", height)?;
                title_bar.set(c"controls", controls.handle)?;
            }
            object.set(c"titleBar", title_bar.handle)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::TitleBar;

    #[test]
    fn traffic_lights_reserve_the_left_edge() {
        let frames = [[7.0, 6.0, 14.0, 16.0], [27.0, 6.0, 14.0, 16.0], [47.0, 6.0, 14.0, 16.0]];
        let title_bar = TitleBar::from_controls(800.0, 28.0, &frames);
        assert_eq!(title_bar.left, 61.0);
        assert_eq!(title_bar.right, 0.0);
        assert_eq!(title_bar.height, 28.0);
        assert_eq!(title_bar.controls, [7.0, 6.0, 54.0, 16.0]);
    }

    #[test]
    fn caption_buttons_reserve_the_right_edge_and_extend_the_band() {
        let title_bar = TitleBar::from_controls(800.0, 0.0, &[[662.0, 0.0, 138.0, 32.0]]);
        assert_eq!(title_bar.left, 0.0);
        assert_eq!(title_bar.right, 138.0);
        assert_eq!(title_bar.height, 32.0);
    }

    #[test]
    fn controls_fill_a_taller_title_bar_around_its_middle_line() {
        for (y, own_height) in [(0.0, 30.0), (1.0, 30.0), (0.0, 36.0)] {
            for requested in [0.0, 24.0, 36.0, 44.0, 64.0] {
                let system = TitleBar::from_controls(800.0, own_height, &[[662.0, y, 138.0, own_height]]);
                let title_bar = system.fill_height(requested);
                let [x, top, width, height] = title_bar.controls;
                assert_eq!([x, width, title_bar.right], [662.0, 138.0, system.right], "only the height may change");
                assert!(height >= own_height, "the system height is the smallest");
                assert!(title_bar.height >= requested && title_bar.height >= top + height);
                if requested > y + own_height {
                    assert_eq!(top + height / 2.0, requested / 2.0);
                } else {
                    assert_eq!(title_bar, system);
                }
                assert_eq!(title_bar.fill_height(requested), title_bar);
            }
        }
        let hidden = TitleBar::from_controls(800.0, 36.0, &[[800.0, 0.0, 0.0, 36.0]]);
        assert_eq!(hidden.fill_height(44.0), hidden);
    }

    #[test]
    fn hidden_controls_keep_only_the_band() {
        let title_bar = TitleBar::from_controls(800.0, 28.0, &[[7.0, 6.0, 0.0, 0.0]]);
        assert_eq!(title_bar, TitleBar { height: 28.0, ..TitleBar::EMPTY });
    }
}
