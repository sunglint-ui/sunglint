use std::cell::RefCell;
use std::collections::HashMap;

use objc2::rc::{Retained, Weak};
use objc2::runtime::{AnyObject, NSObjectProtocol, Sel};
use objc2::{DefinedClass, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::{
    NSAccessibilityAnnouncementKey, NSAccessibilityAnnouncementRequestedNotification,
    NSAccessibilityButtonRole, NSAccessibilityCheckBoxRole, NSAccessibilityElement,
    NSAccessibilityFocusedUIElementChangedNotification, NSAccessibilityGroupRole,
    NSAccessibilityImageRole, NSAccessibilityLayoutChangedNotification, NSAccessibilityLinkRole,
    NSAccessibilityMenuItemRole, NSAccessibilityPopUpButtonRole, NSAccessibilityPostNotification,
    NSAccessibilityPostNotificationWithUserInfo, NSAccessibilityPriorityKey,
    NSAccessibilityPriorityLevel, NSAccessibilityRadioButtonRole, NSAccessibilitySliderRole,
    NSAccessibilityStaticTextRole, NSAccessibilityTextAreaRole, NSAccessibilityTextFieldRole,
    NSAccessibilityValueChangedNotification,
};
use objc2_foundation::{
    NSArray, NSDictionary, NSNumber, NSPoint, NSPointInRect, NSRect, NSSize, NSString,
};

use crate::accessibility_model::{Action, Command, Node, Role, Value};
use crate::desktop::DesktopEvent;
use crate::events::Event;
use crate::input::{ns_utf16, utf16};
use crate::view::WindowView;

pub(crate) struct ElementIvars {
    parent: Weak<WindowView>,
    owner: RefCell<Option<Weak<Element>>>,
    children: RefCell<Vec<Retained<Element>>>,
    node: RefCell<Option<Node>>,
    identifier: Retained<NSString>,
}

define_class!(
    #[unsafe(super(NSAccessibilityElement))]
    #[thread_kind = MainThreadOnly]
    #[name = "SunglintAccessibilityElement"]
    #[ivars = ElementIvars]
    pub(crate) struct Element;

    unsafe impl NSObjectProtocol for Element {}

    impl Element {
        #[unsafe(method(isAccessibilityElement))]
        fn is_element(&self) -> bool { self.read(|_| true).unwrap_or(false) }

        #[unsafe(method_id(accessibilityRole))]
        fn role(&self) -> Retained<NSString> {
            self.read(role).unwrap_or_else(|| unsafe { NSAccessibilityGroupRole }.into())
        }

        #[unsafe(method_id(accessibilitySubrole))]
        fn subrole(&self) -> Option<Retained<NSString>> {
            self.read(|node| match node.role {
                Role::Navigation => Some(NSString::from_str("AXLandmarkNavigation")),
                Role::Dialog => Some(NSString::from_str("AXDialog")),
                _ => None,
            }).flatten()
        }

        #[unsafe(method_id(accessibilityTitle))]
        fn title(&self) -> Option<Retained<NSString>> {
            self.read(|node| match node.role {
                Role::Text | Role::Heading | Role::Image => None,
                _ => Some(ns_utf16(&node.label)),
            }).flatten()
        }

        #[unsafe(method_id(accessibilityLabel))]
        fn label(&self) -> Option<Retained<NSString>> {
            self.read(|node| (node.role == Role::Image).then(|| ns_utf16(&node.label))).flatten()
        }

        #[unsafe(method_id(accessibilityIdentifier))]
        fn identifier(&self) -> Retained<NSString> { self.ivars().identifier.clone() }

        #[unsafe(method_id(accessibilityParent))]
        fn parent(&self) -> Option<Retained<AnyObject>> {
            self.ivars()
                .owner
                .borrow()
                .as_ref()
                .and_then(Weak::load)
                .map(Into::into)
                .or_else(|| self.ivars().parent.load().map(Into::into))
        }

        #[unsafe(method_id(accessibilityChildren))]
        fn children(&self) -> Option<Retained<NSArray<Element>>> {
            let children = self.ivars().children.borrow();
            (!children.is_empty()).then(|| NSArray::from_retained_slice(&children))
        }

        #[unsafe(method(accessibilityFrame))]
        fn accessibility_frame(&self) -> NSRect { self.screen_frame().unwrap_or_default() }

        #[unsafe(method(isAccessibilityEnabled))]
        fn enabled(&self) -> bool { self.read(|node| !node.disabled).unwrap_or(false) }

        #[unsafe(method(isAccessibilityFocused))]
        fn focused(&self) -> bool { self.read(|node| node.focused).unwrap_or(false) }

        #[unsafe(method(setAccessibilityFocused:))]
        fn set_focused(&self, focused: bool) {
            if focused { self.send(Command::Focus, |node| node.focusable); }
        }

        #[unsafe(method(isAccessibilitySelected))]
        fn selected(&self) -> bool { self.read(|node| node.selected.unwrap_or(false)).unwrap_or(false) }

        #[unsafe(method(isAccessibilityExpanded))]
        fn expanded(&self) -> bool { self.read(|node| node.expanded.unwrap_or(false)).unwrap_or(false) }

        #[unsafe(method(accessibilityDisclosureLevel))]
        fn disclosure_level(&self) -> isize {
            self.read(|node| node.level.map(|level| (level - 1).max(0) as isize).unwrap_or(0)).unwrap_or(0)
        }

        #[unsafe(method_id(accessibilityValue))]
        fn value(&self) -> Option<Retained<AnyObject>> {
            self.read(|node| match (&node.value, node.role) {
                (Some(Value::Number(value)), _) => Some(NSNumber::new_f64(*value).into()),
                (Some(Value::Text(text)), _) => Some(ns_utf16(text).into()),
                (None, Role::Text | Role::Heading) => Some(ns_utf16(&node.label).into()),
                (None, _) => node.checked.or(node.selected.map(i32::from)).map(|state| NSNumber::new_i32(state).into()),
            }).flatten()
        }

        #[unsafe(method(setAccessibilityValue:))]
        fn set_value(&self, value: &AnyObject) {
            let value = value.downcast_ref::<NSString>().map(|text| Value::Text(utf16(text)))
                .or_else(|| value.downcast_ref::<NSNumber>().map(NSNumber::as_f64)
                    .filter(|value| value.is_finite()).map(Value::Number));
            if let Some(value) = value { self.send(Command::SetValue(value), |node| node.editable); }
        }

        #[unsafe(method_id(accessibilityMinValue))]
        fn min(&self) -> Option<Retained<NSNumber>> { self.read(|node| node.min.map(NSNumber::new_f64)).flatten() }

        #[unsafe(method_id(accessibilityMaxValue))]
        fn max(&self) -> Option<Retained<NSNumber>> { self.read(|node| node.max.map(NSNumber::new_f64)).flatten() }

        #[unsafe(method(accessibilityPerformPress))]
        fn press(&self) -> bool { self.send(Command::Press, |node| node.pressable) }

        #[unsafe(method(accessibilityPerformIncrement))]
        fn increment(&self) -> bool { self.send(Command::Increment, |node| node.adjustable) }

        #[unsafe(method(accessibilityPerformDecrement))]
        fn decrement(&self) -> bool { self.send(Command::Decrement, |node| node.adjustable) }

        #[unsafe(method(isAccessibilitySelectorAllowed:))]
        fn selector_allowed(&self, selector: Sel) -> bool {
            self.read(|node| {
                if selector == sel!(accessibilityPerformPress) { node.pressable }
                else if selector == sel!(setAccessibilityFocused:) { node.focusable }
                else if selector == sel!(setAccessibilityValue:) { node.editable }
                else if selector == sel!(accessibilityPerformIncrement) || selector == sel!(accessibilityPerformDecrement) {
                    node.adjustable
                } else {
                    unsafe { msg_send![super(self), isAccessibilitySelectorAllowed: selector] }
                }
            }).unwrap_or(false)
        }
    }
);

impl Element {
    fn new(view: &WindowView, node: Node) -> Retained<Self> {
        let this = Self::alloc(view.mtm()).set_ivars(ElementIvars {
            parent: Weak::new(view),
            owner: RefCell::new(None),
            children: RefCell::new(Vec::new()),
            identifier: NSString::from_str(&format!("sunglint-{}", node.id)),
            node: RefCell::new(Some(node)),
        });
        unsafe { msg_send![super(this), init] }
    }

    fn read<T>(&self, read: impl FnOnce(&Node) -> T) -> Option<T> {
        self.ivars().node.borrow().as_ref().map(read)
    }

    fn screen_frame(&self) -> Option<NSRect> {
        let [x, y, width, height] = self.read(|node| node.bounds)?;
        let parent = self.ivars().parent.load()?;
        let window = parent.window()?;
        let frame = NSRect::new(NSPoint::new(x, y), NSSize::new(width, height));
        Some(window.convertRectToScreen(parent.convertRect_toView(frame, None)))
    }

    fn send(&self, command: Command, supports: impl FnOnce(&Node) -> bool) -> bool {
        let Some(id) = self
            .read(|node| (!node.disabled && supports(node)).then_some(node.id))
            .flatten()
        else {
            return false;
        };
        let Some(view) = self.ivars().parent.load() else {
            return false;
        };
        let Some(window) = view.window().filter(|window| window.isVisible()) else {
            return false;
        };
        if matches!(command, Command::Focus) {
            if !window.isKeyWindow() {
                window.makeKeyWindow();
            }
            if !window.makeFirstResponder(Some(&view)) {
                return false;
            }
        }
        view.emit(Event::Desktop(DesktopEvent::Accessibility(Action {
            id,
            command,
        })));
        true
    }
}

fn role(node: &Node) -> Retained<NSString> {
    unsafe {
        match node.role {
            Role::Text => NSAccessibilityStaticTextRole,
            Role::Heading => return NSString::from_str("AXHeading"),
            Role::Image => NSAccessibilityImageRole,
            Role::Button => NSAccessibilityButtonRole,
            Role::Link => NSAccessibilityLinkRole,
            Role::Switch | Role::Checkbox => NSAccessibilityCheckBoxRole,
            Role::Radio | Role::Tab => NSAccessibilityRadioButtonRole,
            Role::Slider => NSAccessibilitySliderRole,
            Role::ProgressBar => return NSString::from_str("AXProgressIndicator"),
            Role::TextBox if node.multiline => NSAccessibilityTextAreaRole,
            Role::TextBox | Role::SpinButton => NSAccessibilityTextFieldRole,
            Role::ComboBox => NSAccessibilityPopUpButtonRole,
            Role::MenuItem | Role::Option => NSAccessibilityMenuItemRole,
            Role::Tree => return NSString::from_str("AXOutline"),
            Role::TreeItem => return NSString::from_str("AXRow"),
            Role::Navigation | Role::TabPanel | Role::Dialog => NSAccessibilityGroupRole,
            Role::Menu => return NSString::from_str("AXMenu"),
            Role::TabList => return NSString::from_str("AXTabGroup"),
            Role::ListBox => return NSString::from_str("AXList"),
            Role::RadioGroup => return NSString::from_str("AXRadioGroup"),
        }
        .into()
    }
}

#[derive(Default)]
pub(crate) struct Accessibility {
    all: Vec<Retained<Element>>,
    children: Vec<Retained<Element>>,
}

impl Accessibility {
    pub(crate) fn children(&self) -> Retained<NSArray<Element>> {
        NSArray::from_retained_slice(&self.children)
    }

    pub(crate) fn focused(&self) -> Option<Retained<Element>> {
        self.all
            .iter()
            .find(|element| element.read(|node| node.focused) == Some(true))
            .cloned()
    }

    pub(crate) fn hit_test(&self, point: NSPoint) -> Option<Retained<Element>> {
        self.all
            .iter()
            .rev()
            .find(|element| {
                element
                    .screen_frame()
                    .is_some_and(|frame| NSPointInRect(point, frame))
            })
            .cloned()
    }

    pub(crate) fn update(tree: &RefCell<Self>, view: &WindowView, nodes: Vec<Node>) {
        let mut guard = tree.borrow_mut();
        let tree = &mut *guard;
        let old_focus = tree.focused();
        let previous = std::mem::take(&mut tree.all);
        tree.children.clear();
        let mut layout_changed = previous.len() != nodes.len();
        let mut old = HashMap::with_capacity(previous.len());
        for (index, element) in previous.into_iter().enumerate() {
            element.ivars().owner.borrow_mut().take();
            element.ivars().children.borrow_mut().clear();
            old.insert(element.read(|node| node.id).unwrap(), (index, element));
        }
        let mut changed_values = Vec::new();
        let mut by_id = HashMap::with_capacity(nodes.len());
        for (index, node) in nodes.into_iter().enumerate() {
            let id = node.id;
            let element = if let Some((old_index, element)) = old.remove(&id) {
                let before = element.ivars().node.replace(Some(node)).unwrap();
                element.read(|node| {
                    layout_changed |= old_index != index
                        || before.parent_id != node.parent_id
                        || before.bounds != node.bounds
                        || before.role != node.role
                        || before.label != node.label
                        || before.level != node.level
                        || before.disabled != node.disabled;
                    if before.value != node.value
                        || before.checked != node.checked
                        || before.selected != node.selected
                        || before.expanded != node.expanded
                    {
                        changed_values.push(element.clone());
                    }
                });
                element
            } else {
                layout_changed = true;
                Element::new(view, node)
            };
            by_id.insert(id, element.clone());
            tree.all.push(element);
        }
        for element in &tree.all {
            let parent = element
                .read(|node| node.parent_id)
                .flatten()
                .and_then(|parent_id| by_id.get(&parent_id));
            if let Some(parent) = parent {
                *element.ivars().owner.borrow_mut() = Some(Weak::from_retained(parent));
                parent.ivars().children.borrow_mut().push(element.clone());
            } else {
                tree.children.push(element.clone());
            }
        }
        for (_, element) in old.into_values() {
            element.ivars().node.take();
        }
        let focus = tree.focused();
        drop(guard);

        // Posting can call accessibility getters. Publish the new tree before sending notifications.
        unsafe {
            if layout_changed {
                NSAccessibilityPostNotification(view, NSAccessibilityLayoutChangedNotification);
            }
            for element in changed_values {
                NSAccessibilityPostNotification(&element, NSAccessibilityValueChangedNotification);
            }
            if old_focus.as_ref().map(Retained::as_ptr) != focus.as_ref().map(Retained::as_ptr) {
                let element: &AnyObject = match focus.as_deref() {
                    Some(element) => element,
                    None => view,
                };
                NSAccessibilityPostNotification(
                    element,
                    NSAccessibilityFocusedUIElementChangedNotification,
                );
            }
        }
    }

    pub(crate) fn announce(target: &AnyObject, message: &str, assertive: bool) {
        if message.trim().is_empty() {
            return;
        }
        let announcement = NSString::from_str(message);
        let priority_level = if assertive {
            NSAccessibilityPriorityLevel::High
        } else {
            NSAccessibilityPriorityLevel::Medium
        };
        let priority = NSNumber::new_isize(priority_level.0);
        unsafe {
            let keys = [NSAccessibilityAnnouncementKey, NSAccessibilityPriorityKey];
            let announcement_obj: &AnyObject = &announcement;
            let priority_obj: &AnyObject = &priority;
            let values = [announcement_obj, priority_obj];
            let user_info = NSDictionary::from_slices(&keys, &values);
            NSAccessibilityPostNotificationWithUserInfo(
                target,
                NSAccessibilityAnnouncementRequestedNotification,
                Some(&user_info),
            );
        }
    }
}
