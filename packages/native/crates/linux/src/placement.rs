//! Where a tray window opens: beside the icon that the user clicked. The desktop's panel reports the
//! click in screen coordinates, or as zeros when it does not know.

/// A screen, in the compositor's logical coordinates.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) struct Screen {
    pub origin: [i32; 2],
    pub size: [i32; 2],
}

/// Which edges the window sticks to, and how far from them.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) struct Placement {
    /// An index into the screens. None lets the compositor choose.
    pub screen: Option<usize>,
    pub right: bool,
    pub bottom: bool,
    pub margin: [i32; 2],
}

const GAP: i32 = 6;

impl Placement {
    /// Most panels keep their icons at the top right.
    pub const UNKNOWN: Self = Self { screen: None, right: true, bottom: false, margin: [GAP; 2] };

    pub fn beside(click: [i32; 2], screens: &[Screen], window: [u32; 2]) -> Self {
        if click == [0; 2] {
            return Self::UNKNOWN;
        }
        let inside = |screen: &Screen| {
            [0, 1].iter().all(|&axis| (0..screen.size[axis]).contains(&(click[axis] - screen.origin[axis])))
        };
        let Some(index) = screens.iter().position(inside) else { return Self::UNKNOWN };
        let Screen { origin, size } = screens[index];
        let [x, y] = [click[0] - origin[0], click[1] - origin[1]];
        // The window is centred on the icon as far as the screen allows. Vertically the panel is in the way,
        // and the compositor keeps windows off panels, so only its edge matters.
        let width = i32::try_from(window[0]).unwrap_or(i32::MAX);
        let room = size[0].saturating_sub(width).saturating_sub(GAP).max(0);
        let left = x.saturating_sub(width / 2).clamp(GAP.min(room), room);
        Self { screen: Some(index), right: false, bottom: y > size[1] / 2, margin: [left, GAP] }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tray_window_stays_on_the_screen_of_its_icon_and_near_it() {
        let screens = [Screen { origin: [0, 0], size: [1280, 800] }, Screen { origin: [1280, -200], size: [1920, 1080] }];
        for (index, screen) in screens.iter().enumerate() {
            for x in (0..screen.size[0]).step_by(7) {
                for y in [1, 10, screen.size[1] - 1] {
                    for width in [100u32, 360, 5000] {
                        let placement = Placement::beside([screen.origin[0] + x, screen.origin[1] + y], &screens, [width, 300]);
                        assert_eq!((placement.screen, placement.right, placement.bottom), (Some(index), false, y > 10));
                        let left = placement.margin[0];
                        assert!(left >= 0, "{x} {width}");
                        if width < 1000 {
                            assert!(left + width as i32 <= screen.size[0], "{x} {width}");
                            // The icon is above or below the window, but for the corners.
                            assert!((left - GAP..left + width as i32 + GAP).contains(&x), "{x} {width} {left}");
                        }
                    }
                }
            }
        }
        for unknown in [[0, 0], [9000, 9000]] {
            assert_eq!(Placement::beside(unknown, &screens, [300, 300]), Placement::UNKNOWN);
        }
    }
}
