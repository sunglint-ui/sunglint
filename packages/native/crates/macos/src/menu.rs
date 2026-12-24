use objc2::{MainThreadMarker, MainThreadOnly};
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::sel;
use objc2_app_kit::{
    NSControlStateValueOff, NSControlStateValueOn, NSEventModifierFlags, NSMenu, NSMenuItem,
};
use objc2_foundation::NSString;

use crate::desktop::{MenuGroup, MenuItem, MenuSnapshot};

pub(crate) fn append(mtm: MainThreadMarker, bar: &NSMenu, target: &AnyObject, snapshot: &MenuSnapshot) {
    for group in &snapshot.menus {
        bar.addItem(&submenu(mtm, target, group, snapshot.revision));
    }
}

fn submenu(
    mtm: MainThreadMarker,
    target: &AnyObject,
    group: &MenuGroup,
    revision: u32,
) -> Retained<NSMenuItem> {
    let title = NSString::from_str(&group.label);
    let menu = NSMenu::initWithTitle(NSMenu::alloc(mtm), &title);
    menu.setAutoenablesItems(false);
    for item in &group.items {
        match item {
            MenuItem::Submenu(group) => menu.addItem(&submenu(mtm, target, group, revision)),
            MenuItem::Separator => menu.addItem(&NSMenuItem::separatorItem(mtm)),
            MenuItem::Command {
                label,
                id,
                enabled,
                checked,
                shortcut,
            } => {
                let key = shortcut
                    .map_or_else(String::new, |shortcut| char::from(shortcut.key).to_string());
                let item = unsafe {
                    menu.addItemWithTitle_action_keyEquivalent(
                        &NSString::from_str(label),
                        Some(sel!(sunglintSelectMenuItem:)),
                        &NSString::from_str(&key),
                    )
                };
                let mut modifiers = NSEventModifierFlags::Command;
                if shortcut.is_some_and(|shortcut| shortcut.shift) {
                    modifiers |= NSEventModifierFlags::Shift;
                }
                item.setKeyEquivalentModifierMask(modifiers);
                // AppKit may dispatch a click as a menu snapshot is replaced.
                // Keep the revision on the item that generated the action.
                item.setTag(((u64::from(revision) << 16) | u64::from(*id)) as isize);
                unsafe { item.setTarget(Some(target)) };
                item.setEnabled(*enabled);
                item.setState(if *checked {
                    NSControlStateValueOn
                } else {
                    NSControlStateValueOff
                });
            }
        }
    }
    let item = NSMenuItem::new(mtm);
    item.setTitle(&title);
    item.setSubmenu(Some(&menu));
    item
}

pub(crate) fn selected(item: &NSMenuItem) -> (u32, u16) {
    let tag = item.tag() as u64;
    ((tag >> 16) as u32, tag as u16)
}
