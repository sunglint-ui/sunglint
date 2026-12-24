//! What assistive technologies see of our windows, in the terms of AT-SPI but without its transport.
//!
//! Each update of a window replaces its whole tree. Clients hold on to what they read, so every operation
//! returns the changes that bring such a copy up to date.

use std::collections::{BTreeMap, HashMap, HashSet};

use sunglint_host_common::accessibility::{Action, Command, Node, Role, Value};
use sunglint_host_common::app_events::WindowId;
use unicode_segmentation::UnicodeSegmentation;

/// Numbers that AT-SPI gives to roles.
pub(crate) mod role {
    pub const CHECK_BOX: u32 = 7;
    pub const CHECK_MENU_ITEM: u32 = 8;
    pub const COMBO_BOX: u32 = 11;
    pub const DIALOG: u32 = 16;
    pub const FRAME: u32 = 23;
    pub const IMAGE: u32 = 27;
    pub const LABEL: u32 = 29;
    pub const LIST_ITEM: u32 = 32;
    pub const MENU: u32 = 33;
    pub const MENU_ITEM: u32 = 35;
    pub const PAGE_TAB: u32 = 37;
    pub const PAGE_TAB_LIST: u32 = 38;
    pub const PANEL: u32 = 39;
    pub const PROGRESS_BAR: u32 = 42;
    pub const BUTTON: u32 = 43;
    pub const RADIO_BUTTON: u32 = 44;
    pub const SLIDER: u32 = 51;
    pub const SPIN_BUTTON: u32 = 52;
    pub const TEXT: u32 = 61;
    pub const TOGGLE_BUTTON: u32 = 62;
    pub const TREE: u32 = 65;
    pub const APPLICATION: u32 = 75;
    pub const ENTRY: u32 = 79;
    pub const HEADING: u32 = 83;
    pub const LINK: u32 = 88;
    pub const TREE_ITEM: u32 = 91;
    pub const LIST_BOX: u32 = 98;
    pub const GROUPING: u32 = 99;
    pub const LANDMARK: u32 = 110;
    pub const SWITCH: u32 = 130;
}

/// Bits that AT-SPI gives to states.
pub(crate) mod state {
    pub const ACTIVE: u64 = 1 << 1;
    pub const CHECKED: u64 = 1 << 4;
    pub const COLLAPSED: u64 = 1 << 5;
    pub const EDITABLE: u64 = 1 << 7;
    pub const ENABLED: u64 = 1 << 8;
    pub const EXPANDABLE: u64 = 1 << 9;
    pub const EXPANDED: u64 = 1 << 10;
    pub const FOCUSABLE: u64 = 1 << 11;
    pub const FOCUSED: u64 = 1 << 12;
    pub const MULTI_LINE: u64 = 1 << 17;
    pub const PRESSED: u64 = 1 << 20;
    pub const SELECTABLE: u64 = 1 << 22;
    pub const SELECTED: u64 = 1 << 23;
    pub const SENSITIVE: u64 = 1 << 24;
    pub const SHOWING: u64 = 1 << 25;
    pub const SINGLE_LINE: u64 = 1 << 26;
    pub const VISIBLE: u64 = 1 << 30;
    pub const INDETERMINATE: u64 = 1 << 32;
    pub const CHECKABLE: u64 = 1 << 41;
    pub const READ_ONLY: u64 = 1 << 43;

    /// Every state above, by the name its changes go by.
    pub const NAMES: [(u64, &str); 20] = [
        (ACTIVE, "active"),
        (CHECKED, "checked"),
        (COLLAPSED, "collapsed"),
        (EDITABLE, "editable"),
        (ENABLED, "enabled"),
        (EXPANDABLE, "expandable"),
        (EXPANDED, "expanded"),
        (FOCUSABLE, "focusable"),
        (FOCUSED, "focused"),
        (MULTI_LINE, "multi-line"),
        (PRESSED, "pressed"),
        (SELECTABLE, "selectable"),
        (SELECTED, "selected"),
        (SENSITIVE, "sensitive"),
        (SHOWING, "showing"),
        (SINGLE_LINE, "single-line"),
        (VISIBLE, "visible"),
        (INDETERMINATE, "indeterminate"),
        (CHECKABLE, "checkable"),
        (READ_ONLY, "read-only"),
    ];
}

const ROOT: &str = "/org/a11y/atspi/accessible";

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub(crate) enum Target {
    Application,
    Window(WindowId),
    Element(WindowId, i32),
}

impl Target {
    pub fn path(self) -> String {
        match self {
            Self::Application => format!("{ROOT}/root"),
            Self::Window(window) => format!("{ROOT}/{window}"),
            Self::Element(window, element) => format!("{ROOT}/{window}/{element}"),
        }
    }

    pub fn parse(path: &str) -> Option<Self> {
        let mut parts = path.strip_prefix(ROOT)?.strip_prefix('/')?.split('/');
        let target = match (parts.next()?, parts.next()) {
            ("root", None) => Self::Application,
            (window, None) => Self::Window(window.parse().ok()?),
            (window, Some(element)) => Self::Element(window.parse().ok()?, element.parse().ok()?),
        };
        parts.next().is_none().then_some(target)
    }
}

/// Text that the user can move through. Positions count characters, as AT-SPI does.
#[derive(Clone, PartialEq, Debug, Default)]
pub(crate) struct Text {
    pub content: String,
    /// The caret is at its end.
    pub selection: [usize; 2],
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) struct Range {
    pub value: f64,
    pub min: f64,
    pub max: f64,
    pub step: f64,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Deed {
    Press,
    Expand,
    Collapse,
    Increment,
    Decrement,
}

impl Deed {
    pub fn name(self) -> &'static str {
        match self {
            Self::Press => "click",
            Self::Expand => "expand",
            Self::Collapse => "collapse",
            Self::Increment => "increment",
            Self::Decrement => "decrement",
        }
    }

    fn command(self) -> Command {
        match self {
            Self::Press => Command::Press,
            Self::Expand => Command::Expand,
            Self::Collapse => Command::Collapse,
            Self::Increment => Command::Increment,
            Self::Decrement => Command::Decrement,
        }
    }
}

#[derive(Clone, PartialEq, Debug, Default)]
pub(crate) struct Object {
    pub role: u32,
    pub name: String,
    /// The value of a control whose text cannot be explored.
    pub description: String,
    states: u64,
    pub attributes: Vec<(&'static str, String)>,
    /// In the window, because Wayland tells nobody where that is.
    pub bounds: [f64; 4],
    pub text: Option<Text>,
    pub range: Option<Range>,
    pub deeds: Vec<Deed>,
}

impl Object {
    pub fn editable(&self) -> bool {
        self.text.is_some() && self.states & state::EDITABLE != 0
    }

    fn new(node: &Node, previous: Option<&Self>) -> Self {
        let text = |text: &[u16]| String::from_utf16_lossy(text);
        let explorable = matches!(node.role, Role::TextBox | Role::SpinButton | Role::ComboBox);
        let mut object = Self {
            role: role_of(node),
            name: text(&node.label),
            states: states_of(node),
            bounds: node.bounds,
            ..Self::default()
        };
        match &node.value {
            Some(Value::Text(value)) if explorable => {
                let content = text(value);
                let length = content.chars().count();
                let selection = previous.and_then(|object| object.text.as_ref()).map_or([0; 2], |text| text.selection);
                object.text = Some(Text { content, selection: selection.map(|at| at.min(length)) });
            }
            Some(Value::Text(value)) => object.description = text(value),
            Some(Value::Number(value)) => object.range = Some(Range {
                value: *value,
                min: node.min.unwrap_or(0.0),
                max: node.max.unwrap_or(100.0),
                step: node.step.unwrap_or(0.0),
            }),
            None => {}
        }
        if let Some(level) = node.level {
            object.attributes.push(("level", level.to_string()));
        }
        if let Some(current) = &node.current {
            object.attributes.push(("current", text(current)));
        }
        if node.role == Role::Navigation {
            object.attributes.push(("xml-roles", "navigation".into()));
        }
        // Clients take the first one for what a click does.
        if node.pressable {
            object.deeds.push(Deed::Press);
        }
        if let Some(expanded) = node.expanded.filter(|_| !node.disabled) {
            object.deeds.push(if expanded { Deed::Collapse } else { Deed::Expand });
        }
        if node.adjustable {
            object.deeds.extend([Deed::Increment, Deed::Decrement]);
        }
        object
    }

    fn attribute(&self, name: &str) -> &str {
        self.attributes.iter().find(|(key, _)| *key == name).map_or("", |(_, value)| value)
    }
}

fn role_of(node: &Node) -> u32 {
    match node.role {
        Role::Text => role::LABEL,
        Role::Heading => role::HEADING,
        Role::Image => role::IMAGE,
        Role::Button if node.checked.is_some() => role::TOGGLE_BUTTON,
        Role::Button => role::BUTTON,
        Role::Link => role::LINK,
        Role::Switch => role::SWITCH,
        Role::Checkbox => role::CHECK_BOX,
        Role::Radio => role::RADIO_BUTTON,
        Role::Slider => role::SLIDER,
        Role::ProgressBar => role::PROGRESS_BAR,
        Role::TextBox if node.multiline => role::TEXT,
        Role::TextBox => role::ENTRY,
        Role::SpinButton => role::SPIN_BUTTON,
        Role::ComboBox => role::COMBO_BOX,
        Role::Option => role::LIST_ITEM,
        Role::Tab => role::PAGE_TAB,
        Role::MenuItem if node.checked.is_some() => role::CHECK_MENU_ITEM,
        Role::MenuItem if node.expanded.is_some() => role::MENU,
        Role::MenuItem => role::MENU_ITEM,
        Role::Tree => role::TREE,
        Role::TreeItem => role::TREE_ITEM,
        Role::Navigation => role::LANDMARK,
        Role::Menu => role::MENU,
        Role::TabList => role::PAGE_TAB_LIST,
        Role::TabPanel => role::PANEL,
        Role::ListBox => role::LIST_BOX,
        Role::RadioGroup => role::GROUPING,
        Role::Dialog => role::DIALOG,
    }
}

fn states_of(node: &Node) -> u64 {
    let when = |condition: bool, states: u64| if condition { states } else { 0 };
    let checked = match node.checked {
        None => 0,
        Some(0) => state::CHECKABLE,
        // Clients ask toggle buttons whether they are pressed.
        Some(1) => state::CHECKABLE | state::CHECKED | when(node.role == Role::Button, state::PRESSED),
        Some(_) => state::CHECKABLE | state::INDETERMINATE,
    };
    let text_box = node.role == Role::TextBox;
    state::VISIBLE | state::SHOWING | checked
        | when(!node.disabled, state::ENABLED | state::SENSITIVE)
        | when(node.focusable, state::FOCUSABLE)
        | when(node.focused, state::FOCUSED)
        | when(node.selected.is_some(), state::SELECTABLE)
        | when(node.selected == Some(true), state::SELECTED)
        | when(node.expanded.is_some(), state::EXPANDABLE)
        | when(node.expanded == Some(true), state::EXPANDED)
        | when(node.expanded == Some(false), state::COLLAPSED)
        | when(node.editable, state::EDITABLE)
        | when(text_box && !node.editable, state::READ_ONLY)
        | when(text_box, if node.multiline { state::MULTI_LINE } else { state::SINGLE_LINE })
}

struct Element {
    object: Object,
    parent: Option<i32>,
    children: Vec<i32>,
}

#[derive(Default)]
struct Tree {
    elements: HashMap<i32, Element>,
    /// Later elements are in front of earlier ones.
    order: Vec<i32>,
    roots: Vec<i32>,
    focused: Option<i32>,
}

/// Every element's parent, if that leads to the window. A UI may name parents that do not exist, or in circles.
fn parents(nodes: &[Node]) -> HashMap<i32, Option<i32>> {
    let known: HashSet<i32> = nodes.iter().map(|node| node.id).collect();
    let mut parents: HashMap<i32, Option<i32>> =
        nodes.iter().map(|node| (node.id, node.parent_id.filter(|parent| known.contains(parent)))).collect();
    let mut settled = HashSet::new();
    for node in nodes {
        let (mut at, mut path) = (node.id, HashSet::new());
        while !settled.contains(&at) {
            path.insert(at);
            match parents[&at] {
                Some(parent) if path.contains(&parent) => {
                    parents.insert(at, None);
                }
                Some(parent) => {
                    at = parent;
                    continue;
                }
                None => {}
            }
            break;
        }
        settled.extend(path);
    }
    parents
}

impl Tree {
    fn new(nodes: &[Node], previous: &Self) -> Self {
        let parents = parents(nodes);
        let mut tree = Self {
            order: nodes.iter().map(|node| node.id).collect(),
            focused: nodes.iter().find(|node| node.focused).map(|node| node.id),
            ..Self::default()
        };
        for node in nodes {
            let object = Object::new(node, previous.elements.get(&node.id).map(|element| &element.object));
            tree.elements.insert(node.id, Element { object, parent: parents[&node.id], children: Vec::new() });
        }
        for node in nodes {
            match parents[&node.id] {
                Some(parent) => tree.elements.get_mut(&parent).unwrap().children.push(node.id),
                None => tree.roots.push(node.id),
            }
        }
        tree
    }

    fn focused_text(&mut self) -> Option<(i32, &mut Text)> {
        let id = self.focused?;
        Some((id, self.elements.get_mut(&id)?.object.text.as_mut()?))
    }
}

/// What the focused text field told the input method.
pub(crate) struct Typed {
    pub text: Vec<u16>,
    /// In UTF-16 units.
    pub selection: [usize; 2],
}

/// Follows the caret of a text field whose accessible value is the text being edited. A password field shows
/// something else, and then its text stays unknown here.
fn follow(text: &mut Text, typed: &Typed) -> bool {
    if !text.content.encode_utf16().eq(typed.text.iter().copied()) {
        return false;
    }
    let selection = typed.selection.map(|units| {
        let mut before = 0;
        text.content.chars().take_while(|character| {
            before += character.len_utf16();
            before <= units
        }).count()
    });
    std::mem::replace(&mut text.selection, selection) != selection
}

#[derive(Clone, PartialEq, Debug, Default)]
pub(crate) struct WindowInfo {
    pub title: String,
    pub size: [f64; 2],
    pub active: bool,
    pub visible: bool,
}

struct Window {
    object: Object,
    info: WindowInfo,
    tree: Tree,
    typed: Option<Typed>,
}

impl Window {
    fn new(info: WindowInfo) -> Self {
        Self {
            object: Object {
                role: role::FRAME,
                name: info.title.clone(),
                states: state::ENABLED | state::SENSITIVE | state::VISIBLE | state::SHOWING | state::ACTIVE,
                bounds: [0.0, 0.0, info.size[0], info.size[1]],
                ..Object::default()
            },
            info,
            tree: Tree::default(),
            typed: None,
        }
    }

    fn states(&self) -> u64 {
        let hidden = if self.info.visible { 0 } else { state::VISIBLE | state::SHOWING };
        let inactive = if self.info.active { 0 } else { state::ACTIVE };
        self.object.states & !hidden & !inactive
    }

    fn focused(&self) -> Option<i32> {
        self.tree.focused.filter(|_| self.info.active)
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum WindowChange {
    Create,
    Destroy,
    Activate,
    Deactivate,
}

#[derive(Clone, PartialEq, Debug)]
pub(crate) enum Change {
    Child { parent: Target, index: usize, child: Target, added: bool },
    /// The object no longer exists.
    Gone(Target),
    Name(Target, String),
    Description(Target, String),
    Role(Target, u32),
    Value(Target, f64),
    Attribute(Target, &'static str, String),
    State(Target, &'static str, bool),
    Text { target: Target, at: usize, text: String, inserted: bool },
    Selection(Target, [usize; 2]),
    Window(Target, WindowChange, String),
    Announce { target: Target, message: String, assertive: bool },
}

fn state_changes(target: Target, before: u64, after: u64) -> impl Iterator<Item = Change> {
    state::NAMES.into_iter()
        .filter(move |(bit, _)| (before ^ after) & bit != 0)
        .map(move |(bit, name)| Change::State(target, name, after & bit != 0))
}

/// Removes and adds children one at a time, at the index each has at that moment.
fn child_changes(parent: Target, window: WindowId, old: &[i32], new: &[i32], changes: &mut Vec<Change>) {
    if old == new {
        return;
    }
    let (before, after): (HashSet<i32>, HashSet<i32>) = (old.iter().copied().collect(), new.iter().copied().collect());
    // Those that stay in place: all that are left if none of them moved, else those before the first that did.
    let staying = old.iter().filter(|id| after.contains(id));
    let kept: HashSet<i32> = staying.zip(new.iter().filter(|id| before.contains(id)))
        .take_while(|(old, new)| old == new).map(|(id, _)| *id).collect();
    let mut change = |list: &[i32], added: bool, index: usize| if !kept.contains(&list[index]) {
        changes.push(Change::Child { parent, index, child: Target::Element(window, list[index]), added });
    };
    (0..old.len()).rev().for_each(|index| change(old, false, index));
    (0..new.len()).for_each(|index| change(new, true, index));
}

fn text_changes(target: Target, old: &str, new: &str, changes: &mut Vec<Change>) {
    if old == new {
        return;
    }
    let (old, new): (Vec<char>, Vec<char>) = (old.chars().collect(), new.chars().collect());
    let shorter = old.len().min(new.len());
    let at = old.iter().zip(&new).take_while(|(old, new)| old == new).count();
    let end = old.iter().rev().zip(new.iter().rev()).take(shorter - at).take_while(|(old, new)| old == new).count();
    for (text, inserted) in [(&old, false), (&new, true)] {
        let text: String = text[at..text.len() - end].iter().collect();
        if !text.is_empty() {
            changes.push(Change::Text { target, at, text, inserted });
        }
    }
}

fn object_changes(target: Target, old: &Object, new: &Object, changes: &mut Vec<Change>) {
    if old == new {
        return;
    }
    if old.role != new.role {
        changes.push(Change::Role(target, new.role));
    }
    if old.name != new.name {
        changes.push(Change::Name(target, new.name.clone()));
    }
    if old.description != new.description {
        changes.push(Change::Description(target, new.description.clone()));
    }
    for (name, _) in old.attributes.iter().filter(|(name, _)| new.attribute(name).is_empty()).chain(&new.attributes) {
        if old.attribute(name) != new.attribute(name) {
            changes.push(Change::Attribute(target, name, new.attribute(name).into()));
        }
    }
    // The focus has an order of its own.
    changes.extend(state_changes(target, old.states & !state::FOCUSED, new.states & !state::FOCUSED));
    if let Some(range) = new.range.filter(|range| old.range.is_none_or(|old| old.value != range.value)) {
        changes.push(Change::Value(target, range.value));
    }
    if let (Some(old), Some(new)) = (&old.text, &new.text) {
        text_changes(target, &old.content, &new.content, changes);
        if old.selection != new.selection {
            changes.push(Change::Selection(target, new.selection));
        }
    }
}

/// What a client asks an object to do.
pub(crate) enum Wish {
    Focus,
    Do(usize),
    Value(f64),
    Text(String),
}

/// The windows of the application, for assistive technologies.
#[derive(Default)]
pub(crate) struct Desk {
    application: Object,
    windows: BTreeMap<WindowId, Window>,
}

impl Desk {
    pub fn rename(&mut self, name: String) {
        self.application = Object { role: role::APPLICATION, name, ..Object::default() };
    }

    pub fn windows(&self) -> impl Iterator<Item = WindowId> {
        self.windows.keys().copied()
    }

    /// Describes a window. The first time adds it, and then nobody has asked for its elements yet.
    pub fn window(&mut self, id: WindowId, info: WindowInfo) -> Vec<Change> {
        let target = Target::Window(id);
        let Some(window) = self.windows.get_mut(&id) else {
            let active = info.active;
            let title = info.title.clone();
            self.windows.insert(id, Window::new(info));
            let index = self.windows.range(..id).count();
            let mut changes = vec![
                Change::Child { parent: Target::Application, index, child: target, added: true },
                Change::Window(target, WindowChange::Create, title.clone()),
            ];
            if active {
                changes.push(Change::Window(target, WindowChange::Activate, title));
            }
            return changes;
        };
        if window.info == info {
            return Vec::new();
        }
        let (focused, states) = (window.focused(), window.states());
        window.object.bounds = [0.0, 0.0, info.size[0], info.size[1]];
        window.object.name.clone_from(&info.title);
        let previous = std::mem::replace(&mut window.info, info);
        let mut changes = Vec::new();
        if previous.title != window.info.title {
            changes.push(Change::Name(target, window.info.title.clone()));
        }
        let focus = |focused: Option<i32>, gained| focused.map(|element| Change::State(Target::Element(id, element), "focused", gained));
        if previous.active && !window.info.active {
            changes.extend(focus(focused, false));
        }
        changes.extend(state_changes(target, states, window.states()));
        if previous.active != window.info.active {
            let change = if window.info.active { WindowChange::Activate } else { WindowChange::Deactivate };
            changes.push(Change::Window(target, change, window.info.title.clone()));
        }
        if !previous.active {
            changes.extend(focus(window.focused(), true));
        }
        changes
    }

    pub fn close(&mut self, id: WindowId) -> Vec<Change> {
        let index = self.windows.range(..id).count();
        let Some(window) = self.windows.remove(&id) else { return Vec::new() };
        let target = Target::Window(id);
        let mut changes = vec![
            Change::Window(target, WindowChange::Destroy, window.info.title),
            Change::Child { parent: Target::Application, index, child: target, added: false },
        ];
        changes.extend(window.tree.order.into_iter().map(|element| Change::Gone(Target::Element(id, element))));
        changes.push(Change::Gone(target));
        changes
    }

    pub fn elements(&mut self, id: WindowId, nodes: &[Node]) -> Vec<Change> {
        let Some(window) = self.windows.get_mut(&id) else { return Vec::new() };
        let mut next = Tree::new(nodes, &window.tree);
        if let (Some((_, text)), Some(typed)) = (next.focused_text(), &window.typed) {
            follow(text, typed);
        }
        let focused = window.focused();
        let old = std::mem::replace(&mut window.tree, next);
        let (new, focus) = (&window.tree, window.focused());
        let mut changes = Vec::new();
        if let Some(lost) = focused.filter(|lost| focus != Some(*lost) && new.elements.contains_key(lost)) {
            changes.push(Change::State(Target::Element(id, lost), "focused", false));
        }
        child_changes(Target::Window(id), id, &old.roots, &new.roots, &mut changes);
        for element in &new.order {
            if let Some(old) = old.elements.get(element) {
                child_changes(Target::Element(id, *element), id, &old.children, &new.elements[element].children, &mut changes);
            }
        }
        changes.extend(old.order.iter().filter(|element| !new.elements.contains_key(element))
            .map(|element| Change::Gone(Target::Element(id, *element))));
        for element in &new.order {
            if let Some(old) = old.elements.get(element) {
                object_changes(Target::Element(id, *element), &old.object, &new.elements[element].object, &mut changes);
            }
        }
        if let Some(gained) = focus.filter(|_| focus != focused) {
            changes.push(Change::State(Target::Element(id, gained), "focused", true));
        }
        changes
    }

    pub fn typed(&mut self, id: WindowId, typed: Option<Typed>) -> Vec<Change> {
        let Some(window) = self.windows.get_mut(&id) else { return Vec::new() };
        window.typed = typed;
        if let (Some((element, text)), Some(typed)) = (window.tree.focused_text(), &window.typed)
            && follow(text, typed)
        {
            return vec![Change::Selection(Target::Element(id, element), text.selection)];
        }
        Vec::new()
    }

    pub fn announce(&self, id: WindowId, message: String, assertive: bool) -> Vec<Change> {
        let known = self.windows.contains_key(&id) && !message.is_empty();
        known.then_some(Change::Announce { target: Target::Window(id), message, assertive }).into_iter().collect()
    }

    fn element(&self, window: WindowId, element: i32) -> Option<&Element> {
        self.windows.get(&window)?.tree.elements.get(&element)
    }

    pub fn object(&self, target: Target) -> Option<&Object> {
        match target {
            Target::Application => Some(&self.application),
            Target::Window(window) => self.windows.get(&window).map(|window| &window.object),
            Target::Element(window, element) => self.element(window, element).map(|element| &element.object),
        }
    }

    /// The elements of a hidden window still say that they show, until the UI takes them away.
    pub fn states(&self, target: Target) -> u64 {
        match target {
            Target::Application => 0,
            Target::Window(window) => self.windows.get(&window).map_or(0, Window::states),
            Target::Element(window, element) => {
                let focused = self.windows.get(&window).and_then(Window::focused) == Some(element);
                let states = self.object(target).map_or(0, |object| object.states);
                if focused { states } else { states & !state::FOCUSED }
            }
        }
    }

    /// None for the application, whose parent is not ours.
    pub fn parent(&self, target: Target) -> Option<Target> {
        match target {
            Target::Application => None,
            Target::Window(_) => Some(Target::Application),
            Target::Element(window, element) => Some(match self.element(window, element)?.parent {
                Some(parent) => Target::Element(window, parent),
                None => Target::Window(window),
            }),
        }
    }

    pub fn children(&self, target: Target) -> Vec<Target> {
        let (window, elements) = match target {
            Target::Application => return self.windows().map(Target::Window).collect(),
            Target::Window(window) => (window, self.windows.get(&window).map(|window| &window.tree.roots)),
            Target::Element(window, element) => (window, self.element(window, element).map(|element| &element.children)),
        };
        elements.into_iter().flatten().map(|element| Target::Element(window, *element)).collect()
    }

    /// The frontmost object at a point, among a target and what is in it.
    pub fn at(&self, target: Target, [x, y]: [f64; 2]) -> Option<Target> {
        let (Target::Window(id) | Target::Element(id, _)) = target else { return None };
        let hit = |target: Target| self.object(target).is_some_and(|object| {
            let [left, top, width, height] = object.bounds;
            (left..left + width).contains(&x) && (top..top + height).contains(&y)
        });
        let inside = |child: Target| std::iter::successors(Some(child), |at| self.parent(*at)).any(|at| at == target);
        self.windows.get(&id)?.tree.order.iter().rev()
            .map(|element| Target::Element(id, *element))
            .chain([target])
            .find(|candidate| hit(*candidate) && inside(*candidate))
    }

    /// What the UI has to do for it, or None if it would do nothing.
    pub fn wish(&self, target: Target, wish: Wish) -> Option<(WindowId, Action)> {
        let Target::Element(window, id) = target else { return None };
        let object = self.object(target)?;
        let command = match wish {
            Wish::Focus => (object.states & state::FOCUSABLE != 0).then_some(Command::Focus)?,
            Wish::Do(index) => object.deeds.get(index)?.command(),
            Wish::Text(text) => object.editable().then(|| Command::SetValue(Value::Text(text.encode_utf16().collect())))?,
            Wish::Value(value) => {
                let range = object.range?;
                if object.states & state::EDITABLE != 0 {
                    Command::SetValue(Value::Number(value))
                } else if object.deeds.contains(&Deed::Increment) && value != range.value {
                    if value > range.value { Command::Increment } else { Command::Decrement }
                } else {
                    return None;
                }
            }
        };
        Some((window, Action { id, command }))
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Unit {
    Character,
    Word,
    Sentence,
    Line,
}

/// A word takes the space after it along, so that words cover the text.
fn words(text: &str) -> Vec<&str> {
    let mut starts: Vec<usize> = text.split_word_bound_indices()
        .filter(|(at, part)| *at == 0 || part.starts_with(char::is_alphanumeric))
        .map(|(at, _)| at).collect();
    starts.push(text.len());
    starts.windows(2).map(|range| &text[range[0]..range[1]]).collect()
}

/// The unit of text around a position, and where it starts and ends.
pub(crate) fn unit_at(text: &str, position: usize, unit: Unit) -> (String, usize, usize) {
    let parts: Vec<&str> = match unit {
        Unit::Character => text.split("").filter(|part| !part.is_empty()).collect(),
        Unit::Word => words(text),
        Unit::Sentence => text.split_sentence_bounds().collect(),
        // Where the UI wraps lines is unknown here.
        Unit::Line => text.split_inclusive('\n').collect(),
    };
    let last = parts.len().saturating_sub(1);
    let mut start = 0;
    for (index, part) in parts.into_iter().enumerate() {
        let end = start + part.chars().count();
        // A caret at the very end belongs to what is before it, unless that is over.
        if position < end || (index == last && position == end && unit != Unit::Character && !part.ends_with('\n')) {
            return (part.into(), start, end);
        }
        start = end;
    }
    (String::new(), start, start)
}

pub(crate) fn slice(text: &str, start: usize, end: usize) -> String {
    text.chars().skip(start).take(end.saturating_sub(start)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const WINDOW: WindowId = 3;

    struct Dice(u64);

    impl Dice {
        fn roll(&mut self, sides: usize) -> usize {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            (self.0 % sides as u64) as usize
        }
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    fn node(id: i32, role: Role) -> Node {
        Node {
            id, role, parent_id: None, label: wide("label"), bounds: [0.0, 0.0, 10.0, 10.0],
            value: None, checked: None, selected: None, expanded: None, current: None, level: None,
            min: None, max: None, step: None, multiline: false, disabled: false, focused: false,
            focusable: false, pressable: false, editable: false, adjustable: false,
        }
    }

    const TEXTS: [&str; 6] = ["", "a", "ab", "aba", "é🙂b", "b🙂"];

    fn random_nodes(dice: &mut Dice) -> Vec<Node> {
        let mut ids: Vec<i32> = (1..=7).filter(|_| dice.roll(3) > 0).collect();
        for index in (1..ids.len()).rev() {
            ids.swap(index, dice.roll(index + 1));
        }
        let focused = dice.roll(9) as i32;
        ids.into_iter().map(|id| {
            let role = [Role::Text, Role::Button, Role::TextBox, Role::TreeItem, Role::Slider][dice.roll(5)];
            Node {
                // Often missing, and often in circles.
                parent_id: [None, Some(dice.roll(9) as i32)][dice.roll(2)],
                label: wide(TEXTS[dice.roll(6)]),
                value: match dice.roll(3) {
                    0 => None,
                    1 => Some(Value::Number(dice.roll(3) as f64)),
                    _ => Some(Value::Text(wide(TEXTS[dice.roll(6)]))),
                },
                checked: [None, Some(0), Some(1), Some(2)][dice.roll(4)],
                expanded: [None, Some(true), Some(false)][dice.roll(3)],
                level: [None, Some(1), Some(2)][dice.roll(3)],
                disabled: dice.roll(4) == 0,
                editable: dice.roll(2) == 0,
                focused: id == focused,
                ..node(id, role)
            }
        }).collect()
    }

    /// A client that read an object once and has only listened since.
    #[derive(Clone, PartialEq, Debug)]
    struct Copy {
        object: Object,
        states: u64,
        children: Vec<Target>,
    }

    fn read(desk: &Desk, target: Target) -> Copy {
        let mut object = desk.object(target).expect("a child that does not exist").clone();
        // These have no changes of their own: clients ask again.
        object.bounds = [0.0; 4];
        object.deeds.clear();
        object.states = 0;
        if let Some(range) = &mut object.range {
            *range = Range { min: 0.0, max: 0.0, step: 0.0, ..*range };
        }
        Copy { object, states: desk.states(target), children: desk.children(target) }
    }

    fn read_all(desk: &Desk) -> HashMap<Target, Copy> {
        let mut copies = HashMap::new();
        let mut open = vec![Target::Application];
        while let Some(target) = open.pop() {
            let copy = read(desk, target);
            if let Some(Text { content, selection }) = &copy.object.text {
                assert!(selection.iter().all(|at| *at <= content.chars().count()), "a caret outside its text");
            }
            for child in &copy.children {
                assert_eq!(desk.parent(*child), Some(target), "a child disagrees about its parent");
            }
            open.extend(&copy.children);
            assert!(copies.insert(target, copy).is_none(), "an object has two parents");
        }
        copies
    }

    fn apply(desk: &Desk, copies: &mut HashMap<Target, Copy>, changes: Vec<Change>) {
        for change in changes {
            match change {
                Change::Child { parent, index, child, added } => {
                    let children = &mut copies.get_mut(&parent).expect("news of an unknown parent").children;
                    if added {
                        children.insert(index, child);
                    } else {
                        assert_eq!(children.remove(index), child, "the wrong child left");
                    }
                }
                Change::Gone(target) => {
                    copies.remove(&target).expect("an unknown object is gone");
                }
                Change::Name(target, name) => copies.get_mut(&target).unwrap().object.name = name,
                Change::Description(target, text) => copies.get_mut(&target).unwrap().object.description = text,
                Change::Role(target, role) => copies.get_mut(&target).unwrap().object.role = role,
                Change::Value(target, value) => {
                    let range = Range { value, min: 0.0, max: 0.0, step: 0.0 };
                    copies.get_mut(&target).unwrap().object.range = Some(range);
                }
                Change::Attribute(target, name, value) => {
                    let attributes = &mut copies.get_mut(&target).unwrap().object.attributes;
                    attributes.retain(|(key, _)| *key != name);
                    if !value.is_empty() {
                        attributes.push((name, value));
                    }
                }
                Change::State(target, name, on) => {
                    let bit = state::NAMES.iter().find(|(_, known)| *known == name).unwrap().0;
                    // A client first reads an object that is new to it when it hears of it.
                    let copy = copies.entry(target).or_insert_with(|| read(desk, target));
                    copy.states = if on { copy.states | bit } else { copy.states & !bit };
                }
                Change::Text { target, at, text, inserted } => {
                    let content = &mut copies.get_mut(&target).unwrap().object.text.as_mut().unwrap().content;
                    let mut characters: Vec<char> = content.chars().collect();
                    if inserted {
                        characters.splice(at..at, text.chars());
                    } else {
                        let removed: String = characters.drain(at..at + text.chars().count()).collect();
                        assert_eq!(removed, text, "other text was removed");
                    }
                    *content = characters.into_iter().collect();
                }
                Change::Selection(target, selection) => {
                    copies.get_mut(&target).unwrap().object.text.as_mut().unwrap().selection = selection;
                }
                Change::Window(..) | Change::Announce { .. } => {}
            }
        }
    }

    #[test]
    fn a_client_that_listens_knows_what_one_that_asks_would_learn() {
        for seed in 1..=4000 {
            let mut dice = Dice(seed * 0x9e37_79b9);
            let mut desk = Desk::default();
            desk.rename("app".into());
            let mut copies = read_all(&desk);
            for _ in 0..12 {
                let id = WINDOW + dice.roll(2) as WindowId;
                let changes = match dice.roll(8) {
                    0 => desk.close(id),
                    1 | 2 => desk.window(id, WindowInfo {
                        title: TEXTS[dice.roll(6)].into(), size: [100.0; 2], active: dice.roll(2) == 0, visible: dice.roll(3) > 0,
                    }),
                    3 | 4 => {
                        let text = wide(TEXTS[dice.roll(6)]);
                        let selection = [dice.roll(text.len() + 1), text.len()];
                        desk.typed(id, (dice.roll(4) > 0).then_some(Typed { text, selection }))
                    }
                    _ => {
                        let nodes = random_nodes(&mut dice);
                        desk.elements(id, &nodes)
                    }
                };
                // Interfaces that come and go have no events, so a client has to ask again there.
                apply(&desk, &mut copies, changes);
                let truth = read_all(&desk);
                for (target, copy) in &truth {
                    let known = copies.entry(*target).or_insert_with(|| copy.clone());
                    if known.object.text.is_some() != copy.object.text.is_some() {
                        known.object.text.clone_from(&copy.object.text);
                    }
                    if copy.object.range.is_none() {
                        known.object.range = None;
                    }
                    known.object.attributes.sort();
                    let mut copy = copy.clone();
                    copy.object.attributes.sort();
                    assert_eq!(*known, copy, "seed {seed}: {target:?}");
                }
                assert_eq!(copies.len(), truth.len(), "seed {seed}: objects that no longer exist");
            }
        }
    }

    fn desk_with(nodes: &[Node]) -> Desk {
        let mut desk = Desk::default();
        desk.window(WINDOW, WindowInfo { title: "window".into(), size: [100.0; 2], active: true, visible: true });
        desk.elements(WINDOW, nodes);
        desk
    }

    #[test]
    fn a_password_shows_neither_its_text_nor_its_caret() {
        let field = |value: &str| Node { value: Some(Value::Text(wide(value))), focused: true, editable: true, ..node(1, Role::TextBox) };
        let typed = |text: &str| Some(Typed { text: wide(text), selection: [1, 2] });
        let selection = |desk: &Desk| desk.object(Target::Element(WINDOW, 1)).unwrap().text.clone().unwrap().selection;

        let mut desk = desk_with(&[field("••••")]);
        assert_eq!(desk.typed(WINDOW, typed("pass")), []);
        assert_eq!(selection(&desk), [0, 0]);
        let changes = desk.elements(WINDOW, &[field("•••")]);
        assert!(!format!("{changes:?}").contains("pass"));

        // The UI reports the value later than the key that changed it.
        let mut desk = desk_with(&[field("a🙂")]);
        assert_eq!(desk.typed(WINDOW, Some(Typed { text: wide("a🙂b"), selection: [4, 4] })), []);
        let element = Target::Element(WINDOW, 1);
        assert_eq!(desk.elements(WINDOW, &[field("a🙂b")]), [
            Change::Text { target: element, at: 2, text: "b".into(), inserted: true },
            Change::Selection(element, [3, 3]),
        ]);
        assert_eq!(desk.typed(WINDOW, Some(Typed { text: wide("a🙂b"), selection: [1, 3] })), [Change::Selection(element, [1, 2])]);
        // Cleared by something other than a key.
        assert_eq!(desk.elements(WINDOW, &[field("")]).last(), Some(&Change::Selection(element, [0, 0])));
    }

    #[test]
    fn the_focus_is_the_last_news_and_belongs_to_the_active_window() {
        let nodes = |focused: i32| [1, 2].map(|id| Node { focused: id == focused, ..node(id, Role::Button) });
        let focus = |id, on| Change::State(Target::Element(WINDOW, id), "focused", on);
        let mut desk = desk_with(&nodes(1));
        assert_eq!(desk.elements(WINDOW, &nodes(2)), [focus(1, false), focus(2, true)]);

        let info = |active| WindowInfo { title: "window".into(), size: [100.0; 2], active, visible: true };
        assert_eq!(desk.window(WINDOW, info(false)).first(), Some(&focus(2, false)));
        assert_eq!(desk.elements(WINDOW, &nodes(1)), []);
        assert_eq!(desk.states(Target::Element(WINDOW, 1)) & state::FOCUSED, 0);
        assert_eq!(desk.window(WINDOW, info(true)).last(), Some(&focus(1, true)));

        desk.window(WINDOW, WindowInfo { visible: false, ..info(true) });
        assert_eq!(desk.states(Target::Window(WINDOW)) & (state::VISIBLE | state::SHOWING), 0);
    }

    #[test]
    fn only_what_an_element_offers_reaches_the_ui() {
        let slider = Node { value: Some(Value::Number(5.0)), adjustable: true, ..node(1, Role::Slider) };
        let button = Node { pressable: true, expanded: Some(false), ..node(2, Role::Button) };
        let disabled = Node { expanded: Some(false), disabled: true, ..node(4, Role::TreeItem) };
        let desk = desk_with(&[slider, button, node(3, Role::TextBox), disabled]);
        let wish = |id, wish| desk.wish(Target::Element(WINDOW, id), wish).map(|(window, action)| {
            assert_eq!((window, action.id), (WINDOW, id));
            action.command
        });
        assert!(matches!(wish(1, Wish::Value(7.0)), Some(Command::Increment)));
        assert!(matches!(wish(1, Wish::Value(1.0)), Some(Command::Decrement)));
        assert!(wish(1, Wish::Value(5.0)).is_none());
        assert!(matches!(wish(2, Wish::Do(0)), Some(Command::Press)));
        assert!(matches!(wish(2, Wish::Do(1)), Some(Command::Expand)));
        assert!(wish(2, Wish::Do(2)).is_none() && wish(2, Wish::Focus).is_none() && wish(2, Wish::Value(1.0)).is_none());
        assert!(wish(3, Wish::Text("text".into())).is_none());
        assert!(wish(4, Wish::Do(0)).is_none());
    }

    #[test]
    fn the_frontmost_object_is_at_a_point() {
        let parent = Node { bounds: [10.0, 10.0, 50.0, 50.0], ..node(1, Role::ListBox) };
        let child = Node { parent_id: Some(1), bounds: [20.0, 20.0, 10.0, 10.0], ..node(2, Role::Option) };
        let cover = Node { bounds: [25.0, 25.0, 10.0, 10.0], ..node(3, Role::Dialog) };
        let desk = desk_with(&[parent, child, cover]);
        let [window, parent, child, cover] =
            [Target::Window(WINDOW), Target::Element(WINDOW, 1), Target::Element(WINDOW, 2), Target::Element(WINDOW, 3)];
        for (inside, point, expected) in [
            (window, 5.0, Some(window)), (window, 15.0, Some(parent)), (window, 22.0, Some(child)), (window, 27.0, Some(cover)),
            (parent, 27.0, Some(child)), (parent, 5.0, None), (window, 100.0, None),
        ] {
            assert_eq!(desk.at(inside, [point; 2]), expected, "{point}");
        }
    }

    #[test]
    fn paths_name_every_object() {
        for target in [Target::Application, Target::Window(7), Target::Element(7, 12)] {
            assert_eq!(Target::parse(&target.path()), Some(target));
        }
        for path in ["/", "/org/a11y/atspi/accessible", "/org/a11y/atspi/accessible/", "/org/a11y/atspi/accessible/1/2/3", "/org/a11y/atspi/null"] {
            assert_eq!(Target::parse(path), None, "{path}");
        }
    }

    #[test]
    fn units_cover_the_text() {
        for text in ["", "one", "One two.  Three\nfour, 五六 🙂 é", "\n\n", " lead", "end\n"] {
            let length = text.chars().count();
            for unit in [Unit::Character, Unit::Word, Unit::Sentence, Unit::Line] {
                let (mut joined, mut at) = (String::new(), 0);
                while at < length {
                    let (part, start, end) = unit_at(text, at, unit);
                    assert_eq!((start, &part), (at, &slice(text, start, end)), "{text:?} {unit:?}");
                    for inside in start..end {
                        assert_eq!(unit_at(text, inside, unit).1, start);
                    }
                    joined += &part;
                    at = end;
                }
                assert_eq!(joined, text);
            }
        }
        assert_eq!(unit_at("one two", 7, Unit::Word), ("two".into(), 4, 7));
        assert_eq!(unit_at("one\n", 4, Unit::Line), (String::new(), 4, 4));
        assert_eq!(unit_at("one", 3, Unit::Character), (String::new(), 3, 3));
    }
}
