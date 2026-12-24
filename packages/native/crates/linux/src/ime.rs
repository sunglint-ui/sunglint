//! Text composed by an input method, between `zwp_text_input_v3` and the UI's composition events.
//!
//! The protocol groups changes: what the input method says counts only at `done`, which quotes how
//! many of our commits it had seen. What we say counts only at `commit`. This module has no Wayland
//! types, so the tests below can walk every order of both.
//!
//! What the UI may rely on:
//! - A composition starts, changes, and then ends with one commit or cancel.
//! - Text meant for one field never reaches the next one.

use sunglint_host_common::app_events::WindowId;

/// The focused text control.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) struct Field {
    /// Changes with every activation.
    pub id: u32,
    /// A terminal, for example, which handles editing keys itself.
    pub stream: bool,
    /// Where the candidate list belongs: x, y, width and height in the window.
    pub caret: Option<[i32; 4]>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Request {
    /// Also forgets everything said about the previous field.
    Enable { stream: bool },
    Disable,
    Caret([i32; 4]),
    Commit,
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub(crate) enum Edit {
    Start(u32),
    /// The caret counts UTF-16 units from the start of the text.
    Marked { composition: u32, text: String, caret: usize },
    /// Text typed without composing it first has no composition.
    Commit { composition: Option<u32>, text: String },
    Cancel(u32),
}

#[derive(Clone, Default)]
struct Pending {
    preedit: Option<(String, i32)>,
    commit: Option<String>,
}

#[derive(Clone, Default)]
pub(crate) struct Composer {
    window: Option<WindowId>,
    field: Option<Field>,
    /// How often we committed, as the compositor counts it.
    commits: u32,
    /// The commit that enabled the current field.
    enabled_at: u32,
    composition: Option<u32>,
    last_composition: u32,
    pending: Pending,
}

impl Composer {
    pub fn window(&self) -> Option<WindowId> {
        self.window
    }

    /// Nothing is enabled after this. Call [`Self::focus`] next.
    pub fn enter(&mut self, window: WindowId) {
        self.leave();
        self.window = Some(window);
    }

    /// Ends the composition. The compositor ignores requests until the next enter.
    pub fn leave(&mut self) -> Option<Edit> {
        self.window = None;
        self.field = None;
        self.cancel()
    }

    /// Ends the composition of a control that keeps the focus, but that nobody can see.
    pub fn cancel(&mut self) -> Option<Edit> {
        self.composition.take().map(Edit::Cancel)
    }

    /// The window's focused control, or None. The UI ends the composition of a control that loses the focus.
    pub fn focus(&mut self, field: Option<Field>) -> Vec<Request> {
        if self.window.is_none() || self.field == field {
            return Vec::new();
        }
        let previous = std::mem::replace(&mut self.field, field);
        let mut requests = Vec::new();
        let Some(field) = field else {
            self.composition = None;
            requests.extend([Request::Disable, Request::Commit]);
            self.commits = self.commits.wrapping_add(1);
            return requests;
        };
        self.commits = self.commits.wrapping_add(1);
        if previous.is_none_or(|previous| (previous.id, previous.stream) != (field.id, field.stream)) {
            self.composition = None;
            self.enabled_at = self.commits;
            requests.push(Request::Enable { stream: field.stream });
        }
        requests.extend(field.caret.map(Request::Caret));
        requests.push(Request::Commit);
        requests
    }

    /// `caret` is a byte offset, or negative to hide it.
    pub fn preedit(&mut self, text: Option<String>, caret: i32) {
        self.pending.preedit = text.filter(|text| !text.is_empty()).map(|text| (text, caret));
    }

    pub fn commit(&mut self, text: Option<String>) {
        self.pending.commit = text.filter(|text| !text.is_empty());
    }

    /// `seen` is how many of our commits the input method knew about.
    pub fn done(&mut self, seen: u32) -> Vec<Edit> {
        let Pending { preedit, commit } = std::mem::take(&mut self.pending);
        // It was talking about the field that had the focus before.
        if self.field.is_none() || (seen.wrapping_sub(self.enabled_at) as i32) < 0 {
            return Vec::new();
        }
        let mut edits = Vec::new();
        if let Some(text) = commit {
            edits.push(Edit::Commit { composition: self.composition.take(), text });
        }
        match preedit {
            Some((text, caret)) => {
                let composition = self.composition.unwrap_or_else(|| {
                    self.last_composition = self.last_composition.wrapping_add(1).max(1);
                    edits.push(Edit::Start(self.last_composition));
                    self.last_composition
                });
                self.composition = Some(composition);
                let caret = utf16_offset(&text, caret);
                edits.push(Edit::Marked { composition, text, caret });
            }
            None => edits.extend(self.composition.take().map(Edit::Cancel)),
        }
        edits
    }
}

fn utf16_offset(text: &str, byte: i32) -> usize {
    let mut end = usize::try_from(byte).map_or(text.len(), |byte| byte.min(text.len()));
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].encode_utf16().count()
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use super::*;

    /// What the focused control of the UI believes. Mirrors `handleTextInput` in native-text-input.ts.
    #[derive(Clone, Default, Debug)]
    struct Control {
        id: u32,
        text: String,
        composition: Option<(u32, String)>,
    }

    impl Control {
        fn hear(&mut self, edit: Edit) {
            match edit {
                Edit::Start(id) => {
                    assert!(self.composition.is_none(), "a composition started inside another");
                    self.composition = Some((id, String::new()));
                }
                Edit::Marked { composition, text, caret } => {
                    assert!(caret <= text.encode_utf16().count());
                    let current = self.composition.as_mut().expect("marked text without a composition");
                    assert_eq!(current.0, composition);
                    current.1 = text;
                }
                Edit::Commit { composition, text } => {
                    assert_eq!(self.composition.take().map(|(id, _)| id), composition, "the UI drops this commit");
                    self.text.push_str(&text);
                }
                Edit::Cancel(id) => {
                    assert_eq!(self.composition.take().map(|(id, _)| id), Some(id), "the UI drops this cancel");
                }
            }
        }
    }

    /// An input method behind a compositor, which hears our requests late and answers in order.
    #[derive(Clone, Default)]
    struct InputMethod {
        requests: VecDeque<Request>,
        pending: Option<Option<u32>>,
        /// The field it serves, by the number of its enable request.
        field: Option<u32>,
        enables: u32,
        commits: u32,
        entered: bool,
    }

    impl InputMethod {
        fn hear(&mut self) {
            match self.requests.pop_front() {
                Some(Request::Enable { .. }) => {
                    self.enables += 1;
                    self.pending = Some(Some(self.enables));
                }
                Some(Request::Disable) => self.pending = Some(None),
                Some(Request::Caret(_)) => assert!(self.pending.is_some_and(|field| field.is_some()) || self.field.is_some()),
                Some(Request::Commit) => {
                    self.commits += 1;
                    self.field = self.pending.take().unwrap_or(self.field);
                }
                None => {}
            }
        }
    }

    #[derive(Clone, Default)]
    struct World {
        composer: Composer,
        control: Option<Control>,
        method: InputMethod,
        /// What the input method composes, tagged with the field it is meant for.
        shown: Option<String>,
        ids: u32,
        hidden: bool,
        /// The control behind each enable request.
        owners: Vec<u32>,
    }

    impl World {
        fn focus(&mut self, field: Option<Field>) {
            let requests = self.composer.focus(field);
            if !self.method.entered {
                assert!(requests.is_empty(), "requests outside enter and leave confuse the commit count");
            }
            assert!(requests.is_empty() || requests.last() == Some(&Request::Commit));
            if requests.iter().any(|request| matches!(request, Request::Enable { .. })) {
                self.owners.push(field.unwrap().id);
            }
            self.method.requests.extend(requests);
        }

        fn field(&self) -> Option<Field> {
            self.control.as_ref().filter(|_| !self.hidden).map(|control| Field { id: control.id, stream: false, caret: Some([control.id as i32, 0, 1, 9]) })
        }

        fn step(&mut self, step: u32) -> Option<()> {
            match step {
                // The window gets the focus, or loses it.
                0 if !self.method.entered => {
                    // The compositor has handled everything sent before.
                    while !self.method.requests.is_empty() {
                        self.method.hear();
                    }
                    self.method.entered = true;
                    self.method.field = None;
                    self.composer.enter(1);
                    self.focus(self.field());
                }
                0 => {
                    self.method.entered = false;
                    if let Some(edit) = self.composer.leave() {
                        self.control.as_mut().expect("nobody to cancel").hear(edit);
                    }
                    self.shown = None;
                }
                // Another control gets the focus. The UI cancels what the last one was composing.
                1 => {
                    self.ids += 1;
                    self.control = Some(Control { id: self.ids, ..Control::default() });
                    self.focus(self.field());
                }
                2 => {
                    self.control.take()?;
                    self.focus(None);
                }
                // The application hides the window or shows it. The compositor may keep the focus there.
                8 => {
                    self.hidden = !self.hidden;
                    if self.hidden && let Some(edit) = self.composer.cancel() {
                        self.control.as_mut().expect("nobody to cancel").hear(edit);
                    }
                    self.focus(self.field());
                    self.shown = None;
                }
                3 => {
                    (!self.method.requests.is_empty()).then_some(())?;
                    self.method.hear();
                }
                // The input method composes, commits, does both, or clears.
                4..=7 => {
                    let field = self.method.field.filter(|_| self.method.entered)?;
                    let owner = char::from_digit(self.owners[field as usize - 1], 36).unwrap();
                    let marked = (step == 4 || step == 6).then(|| owner.to_string());
                    let commit = (step == 5 || step == 6).then(|| owner.to_string());
                    self.composer.preedit(marked.clone(), marked.as_ref().map_or(0, |text| text.len() as i32));
                    self.composer.commit(commit);
                    let edits = self.composer.done(self.method.commits);
                    let current = self.method.enables == field && self.method.requests.is_empty();
                    if current {
                        assert_eq!(edits.is_empty(), step == 7 && self.shown.is_none(), "an edit was lost");
                    }
                    if !edits.is_empty() {
                        self.shown = marked;
                    }
                    for edit in edits {
                        self.control.as_mut().expect("text for no control").hear(edit);
                    }
                }
                _ => unreachable!(),
            }
            if self.method.entered && self.method.requests.is_empty() {
                let served = self.method.field.map(|enable| self.owners[enable as usize - 1]);
                assert_eq!(served, self.field().map(|field| field.id), "the input method serves the wrong control");
            }
            if let Some(Control { id, text, composition }) = &self.control {
                let ours = self.composer.composition;
                assert_eq!(composition.as_ref().map(|(id, _)| *id), ours, "the UI and the host disagree");
                let marked = composition.iter().flat_map(|(_, text)| text.chars());
                assert!(text.chars().chain(marked).all(|owner| owner.to_digit(36) == Some(*id)), "text for another field");
            }
            Some(())
        }
    }

    fn walk(world: &World, depth: usize, visited: &mut usize) {
        *visited += 1;
        if depth == 0 {
            return;
        }
        for step in 0..9 {
            let mut next = world.clone();
            if next.step(step).is_some() {
                walk(&next, depth - 1, visited);
            }
        }
    }

    #[test]
    fn every_order_of_focus_and_composition_keeps_the_ui_and_the_input_method_together() {
        let mut visited = 0;
        walk(&World::default(), 9, &mut visited);
        assert!(visited > 100_000, "only {visited} sequences");
    }

    fn composer(id: u32) -> Composer {
        let mut composer = Composer::default();
        composer.enter(1);
        composer.focus(Some(Field { id, stream: false, caret: None }));
        composer
    }

    #[test]
    fn text_for_the_previous_field_is_dropped() {
        let mut composer = composer(1);
        composer.preedit(Some("ni".into()), 2);
        assert_eq!(composer.done(1).len(), 2);
        // The input method commits what it had when it hears that the focus moved, which is too late.
        composer.focus(Some(Field { id: 2, stream: false, caret: None }));
        composer.commit(Some("你".into()));
        assert_eq!(composer.done(1), []);
        composer.commit(Some("好".into()));
        assert_eq!(composer.done(2), [Edit::Commit { composition: None, text: "好".into() }]);
    }

    #[test]
    fn moving_the_caret_neither_restarts_the_input_method_nor_drops_its_text() {
        let mut composer = composer(1);
        composer.preedit(Some("ni".into()), 2);
        composer.done(1);
        let moved = Field { id: 1, stream: false, caret: Some([5, 6, 1, 20]) };
        assert_eq!(composer.focus(Some(moved)), [Request::Caret([5, 6, 1, 20]), Request::Commit]);
        assert_eq!(composer.focus(Some(moved)), []);
        composer.commit(Some("你".into()));
        assert_eq!(composer.done(1), [Edit::Commit { composition: Some(1), text: "你".into() }]);
    }

    #[test]
    fn carets_count_utf16_units_and_never_split_a_character() {
        let text = "a中😀b";
        for (byte, expected) in [(0, 0), (1, 1), (2, 1), (4, 2), (6, 2), (8, 4), (9, 5), (99, 5), (-1, 5)] {
            assert_eq!(utf16_offset(text, byte), expected, "byte {byte}");
        }
    }
}
