//! Translates file dialogs to and from what the portal understands, and remembers who waits for one.

use sunglint_host_common::app_events::WindowId;
use sunglint_host_common::desktop::{FileDialog, FileDialogKind};

struct Waiting {
    window: WindowId,
    id: u32,
    /// The portal's request object, once we asked.
    path: Option<String>,
}

/// The dialogs without an answer. Whoever takes one out answers it, so each is answered at most once.
/// A window that closes takes its dialogs out, and whoever then holds a request object closes it.
pub(crate) struct Dialogs(Vec<Waiting>);

impl Dialogs {
    pub const NONE: Self = Self(Vec::new());

    pub fn ask(&mut self, window: WindowId, id: u32) {
        self.0.push(Waiting { window, id, path: None });
    }

    /// Before the call, the name we expect; after it, the one the portal chose. False when nobody waits.
    pub fn name(&mut self, window: WindowId, id: u32, path: String) -> bool {
        let waiting = self.0.iter_mut().find(|waiting| (waiting.window, waiting.id) == (window, id));
        waiting.map(|waiting| waiting.path = Some(path)).is_some()
    }

    pub fn answer(&mut self, path: &str) -> Option<(WindowId, u32)> {
        let index = self.0.iter().position(|waiting| waiting.path.as_deref() == Some(path))?;
        let Waiting { window, id, .. } = self.0.swap_remove(index);
        Some((window, id))
    }

    pub fn waiting(&self, window: WindowId) -> bool {
        self.0.iter().any(|waiting| waiting.window == window)
    }

    /// The portal failed. False when nobody waits.
    pub fn give_up(&mut self, window: WindowId, id: u32) -> bool {
        let before = self.0.len();
        self.0.retain(|waiting| (waiting.window, waiting.id) != (window, id));
        self.0.len() < before
    }

    /// Returns the request objects to close.
    pub fn cancel(&mut self, window: WindowId) -> Vec<String> {
        self.0.extract_if(.., |waiting| waiting.window == window).filter_map(|waiting| waiting.path).collect()
    }
}

/// A filter's name, and its patterns, each marked as a glob.
type Filter = (String, Vec<(u32, String)>);
const GLOB: u32 = 0;

/// An open dialog shows every supported file. A save dialog lets the user choose the format.
pub(crate) fn filters(request: &FileDialog) -> Vec<Filter> {
    let globs = request.extensions.iter().map(|extension| (GLOB, glob(extension)));
    match request.kind {
        _ if request.extensions.is_empty() => Vec::new(),
        FileDialogKind::Open { .. } => vec![("Supported files".to_owned(), globs.collect())],
        FileDialogKind::Save { .. } => request.extensions.iter().zip(globs)
            .map(|(extension, glob)| (format!("{} (*.{extension})", extension.to_ascii_uppercase()), vec![glob]))
            .collect(),
    }
}

/// Globs are case sensitive, and cameras write `IMG.JPG`.
fn glob(extension: &str) -> String {
    let letters = extension.chars().map(|letter| {
        if letter.is_ascii_alphabetic() {
            format!("[{}{}]", letter.to_ascii_lowercase(), letter.to_ascii_uppercase())
        } else {
            letter.to_string()
        }
    });
    format!("*.{}", letters.collect::<String>())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A dialog, the thread that asks the portal for it, and the portal.
    #[derive(Clone, Default)]
    struct Dialog {
        /// How far the thread is: 0 not started, 1 has a name, 2 done.
        thread: u8,
        exists: bool,
        /// An answer on its way to us.
        answered: bool,
        closed: bool,
        answers: u32,
    }

    #[derive(Clone, Copy, Debug)]
    enum Step {
        Name,
        Call,
        Return,
        Fail,
        User,
        Signal,
        Cancel,
    }

    /// Two windows with a dialog each, in every order of what threads, the portal and the user do.
    #[test]
    fn a_dialog_is_answered_once_and_never_outlives_its_window() {
        use Step::*;
        fn object(dialog: usize) -> String {
            format!("/request/{dialog}")
        }
        fn run(steps: &[(usize, Step)]) -> Option<()> {
            let mut dialogs = Dialogs::NONE;
            let mut model = [Dialog::default(), Dialog::default()];
            let mut open = [true; 2];
            for index in 0..2 {
                dialogs.ask(index as WindowId, 1);
            }
            for &(index, step) in steps {
                let window = index as WindowId;
                let dialog = &mut model[index];
                match step {
                    Name if dialog.thread == 0 => {
                        dialog.thread = if dialogs.name(window, 1, object(index)) { 1 } else { 2 };
                    }
                    Call if dialog.thread == 1 && !dialog.exists => dialog.exists = true,
                    Return if dialog.thread == 1 && dialog.exists => {
                        dialog.thread = 2;
                        dialog.closed |= !dialogs.name(window, 1, object(index));
                    }
                    Fail if dialog.thread == 1 && !dialog.exists => {
                        dialog.thread = 2;
                        let waited = dialogs.give_up(window, 1);
                        assert_eq!(waited, open[index], "{steps:?}");
                        dialog.answers += u32::from(waited);
                    }
                    User if dialog.exists && !dialog.answered && !dialog.closed => dialog.answered = true,
                    Signal if dialog.answered => {
                        dialog.answered = false;
                        dialog.closed = true;
                        if let Some(found) = dialogs.answer(&object(index)) {
                            assert_eq!((found, open[index]), ((window, 1), true), "{steps:?}");
                            dialog.answers += 1;
                        }
                    }
                    Cancel if open[index] => {
                        open[index] = false;
                        for path in dialogs.cancel(window) {
                            assert_eq!((path, dialog.answers), (object(index), 0), "{steps:?}");
                            dialog.closed |= dialog.exists;
                        }
                    }
                    _ => return None,
                }
            }
            for (dialog, open) in model.iter().zip(open) {
                assert!(dialog.answers <= 1, "{steps:?}");
                if dialog.thread == 2 && !open {
                    assert!(!dialog.exists || dialog.closed || dialog.answered, "{steps:?}");
                }
                if dialog.thread == 2 && open {
                    let settled = !dialog.exists || dialog.closed;
                    assert!(!settled || dialog.answers == 1, "{steps:?}");
                }
            }
            Some(())
        }
        fn walk(steps: &mut Vec<(usize, Step)>, count: &mut u32) {
            for index in 0..2 {
                for step in [Name, Call, Return, Fail, User, Signal, Cancel] {
                    steps.push((index, step));
                    if run(steps).is_some() {
                        *count += 1;
                        if steps.len() < 8 {
                            walk(steps, count);
                        }
                    }
                    steps.pop();
                }
            }
        }
        let mut count = 0;
        walk(&mut Vec::new(), &mut count);
        assert!(count > 1000, "{count}");
    }

    #[test]
    fn filters_match_any_case_and_split_only_for_saving() {
        let request = |kind| FileDialog { id: 1, kind, title: None, extensions: vec!["png".into(), "mp3".into()] };
        let open = filters(&request(FileDialogKind::Open { multiple: false, directories: false }));
        assert_eq!(open, [("Supported files".into(), vec![(GLOB, "*.[pP][nN][gG]".into()), (GLOB, "*.[mM][pP]3".into())])]);
        let save = filters(&request(FileDialogKind::Save { default_name: None }));
        assert_eq!(save.iter().map(|(name, globs)| (name.as_str(), globs.len())).collect::<Vec<_>>(), [("PNG (*.png)", 1), ("MP3 (*.mp3)", 1)]);
        let none = FileDialog { extensions: Vec::new(), ..request(FileDialogKind::Save { default_name: None }) };
        assert!(filters(&none).is_empty());
    }
}
