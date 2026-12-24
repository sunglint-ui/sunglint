//! The keyboard shortcuts of a window's menus. The UI draws the menus themselves.

use sunglint_host_common::desktop::{DesktopEvent, MenuGroup, MenuItem, MenuSnapshot, Shortcut};

#[derive(Default)]
pub(crate) struct Shortcuts {
    revision: u32,
    commands: Vec<(Shortcut, u16)>,
}

impl Shortcuts {
    pub fn new(menus: &MenuSnapshot) -> Self {
        fn collect(menu: &MenuGroup, commands: &mut Vec<(Shortcut, u16)>) {
            for item in &menu.items {
                match item {
                    MenuItem::Submenu(menu) => collect(menu, commands),
                    MenuItem::Command { id, enabled: true, shortcut: Some(shortcut), .. } => commands.push((*shortcut, *id)),
                    MenuItem::Command { .. } | MenuItem::Separator => {}
                }
            }
        }
        let mut commands = Vec::new();
        menus.menus.iter().for_each(|menu| collect(menu, &mut commands));
        Self { revision: menus.revision, commands }
    }

    /// What Ctrl with this letter or digit selects.
    pub fn select(&self, key: u8, shift: bool) -> Option<DesktopEvent> {
        let (_, command) = self.commands.iter().find(|(shortcut, _)| shortcut.key == key && shortcut.shift == shift)?;
        Some(DesktopEvent::MenuSelect { revision: self.revision, command: (*command).into() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command(id: u16, key: u8, shift: bool, enabled: bool) -> MenuItem {
        MenuItem::Command { label: "x".into(), id, enabled, checked: false, shortcut: (key > 0).then_some(Shortcut { key, shift }) }
    }

    #[test]
    fn a_shortcut_selects_the_enabled_command_at_any_depth() {
        let menu = |items| MenuGroup { label: "Menu".into(), items };
        let shortcuts = Shortcuts::new(&MenuSnapshot {
            revision: 3,
            menus: vec![
                menu(vec![command(1, b's', false, false), MenuItem::Separator, command(2, 0, false, true)]),
                menu(vec![MenuItem::Submenu(menu(vec![command(3, b's', false, true)])), command(4, b's', true, true)]),
            ],
        });
        let select = |key, shift| match shortcuts.select(key, shift) {
            Some(DesktopEvent::MenuSelect { revision: 3, command }) => Some(command),
            None => None,
            _ => panic!("not a menu command of this revision"),
        };
        assert_eq!([select(b's', false), select(b's', true), select(b'0', false)], [Some(3), Some(4), None]);
    }
}
