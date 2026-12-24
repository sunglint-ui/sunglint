use std::cell::RefCell;

use windows::Data::Xml::Dom::XmlDocument;
use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
use windows::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE, REG_DWORD, REG_OPTION_NON_VOLATILE, REG_SZ,
    RegCreateKeyExW, RegSetValueExW,
};
use windows::Win32::System::WinRT::{RO_INIT_SINGLETHREADED, RoInitialize, RoUninitialize};
use windows::core::{HSTRING, Owned, PCWSTR, Result as WinResult, w};

use crate::node_api::Result;
use crate::notification::Notification;

pub(crate) struct Sender {
    id: String,
    name: Vec<u16>,
}

impl Sender {
    pub(crate) fn new(id: Vec<u16>, name: Vec<u16>) -> Result<Self> {
        let id = String::from_utf16(&id)?;
        let valid = id.strip_prefix("dev.sunglint.").is_some_and(|hash| {
            hash.len() == 32 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
        });
        if !valid || name.contains(&0) {
            return Err("Invalid Windows notification sender.".into());
        }
        Ok(Self { id, name })
    }

    fn register(&self) -> WinResult<()> {
        let path = HSTRING::from(format!("Software\\Classes\\AppUserModelId\\{}", self.id));
        let mut key = HKEY::default();
        unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(path.as_ptr()),
                None,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE,
                None,
                &mut key,
                None,
            )
            .ok()?;
        }
        let key = unsafe { Owned::new(key) };
        let name: Vec<u8> = self
            .name
            .iter()
            .copied()
            .chain([0])
            .flat_map(u16::to_le_bytes)
            .collect();
        unsafe {
            RegSetValueExW(*key, w!("DisplayName"), None, REG_SZ, Some(&name)).ok()?;
            RegSetValueExW(
                *key,
                w!("ShowInSettings"),
                None,
                REG_DWORD,
                Some(&1u32.to_le_bytes()),
            )
            .ok()
        }
    }
}

#[derive(Default)]
pub(crate) struct NotificationCenter {
    registered: RefCell<Option<String>>,
}

impl NotificationCenter {
    pub(crate) fn show(&self, notification: &Notification, sender: Sender) -> WinResult<bool> {
        let app_id = HSTRING::from(&sender.id);
        if self.registered.borrow().as_ref() != Some(&sender.id) {
            sender.register()?;
            self.registered.replace(Some(sender.id));
        }
        let _apartment = Apartment::init()?;
        let notifier = ToastNotificationManager::CreateToastNotifierWithId(&app_id)?;

        let audio = if notification.silent {
            r#"<audio silent="true"/>"#
        } else {
            ""
        };
        let content = XmlDocument::new()?;
        content.LoadXml(&HSTRING::from(format!(
            r#"<toast><visual><binding template="ToastGeneric"><text/><text/></binding></visual>{audio}</toast>"#
        )))?;
        let text = content.GetElementsByTagName(&HSTRING::from("text"))?;
        text.Item(0)?
            .SetInnerText(&HSTRING::from_wide(&notification.title))?;
        text.Item(1)?
            .SetInnerText(&HSTRING::from_wide(&notification.body))?;
        notifier.Show(&ToastNotification::CreateToastNotification(&content)?)?;
        Ok(true)
    }
}

struct Apartment;

impl Apartment {
    fn init() -> WinResult<Self> {
        unsafe { RoInitialize(RO_INIT_SINGLETHREADED)? };
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { RoUninitialize() };
    }
}
