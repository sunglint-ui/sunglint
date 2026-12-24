//! A press on a caption button that the host draws itself. The button acts only if the press also ends on it.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CaptionPress<Button>(Option<Button>);

impl<Button> Default for CaptionPress<Button> {
    fn default() -> Self {
        Self(None)
    }
}

impl<Button: Copy + PartialEq> CaptionPress<Button> {
    pub fn press(&mut self, button: Option<Button>) {
        self.0 = button;
    }

    /// The button to run, if any.
    pub fn release(&mut self, button: Option<Button>) -> Option<Button> {
        self.0.take().filter(|pressed| button == Some(*pressed))
    }

    /// The pointer left the title bar.
    pub fn cancel(&mut self) {
        self.0 = None;
    }
}

#[cfg(test)]
mod tests {
    use super::CaptionPress;

    #[derive(Clone, Copy, Debug)]
    enum Step {
        Press(Option<u8>),
        Release(Option<u8>),
        Leave,
    }

    /// Every sequence of five steps, against the history: a release runs a button exactly when the step before it,
    /// of any kind, was a press of the same button.
    #[test]
    fn a_button_runs_only_after_its_own_press_and_once() {
        let places = [None, Some(0), Some(1)];
        let steps: Vec<Step> = places.iter().map(|&place| Step::Press(place))
            .chain(places.iter().map(|&place| Step::Release(place)))
            .chain([Step::Leave])
            .collect();
        for sequence in 0..steps.len().pow(5) {
            let mut state = CaptionPress::default();
            let mut before = None;
            let mut rest = sequence;
            for _ in 0..5 {
                let step = steps[rest % steps.len()];
                rest /= steps.len();
                match step {
                    Step::Press(place) => state.press(place),
                    Step::Leave => state.cancel(),
                    Step::Release(place) => {
                        let expected = match before {
                            Some(Step::Press(Some(pressed))) if place == Some(pressed) => place,
                            _ => None,
                        };
                        assert_eq!(state.release(place), expected, "sequence {sequence}");
                    }
                }
                before = Some(step);
            }
        }
    }
}
