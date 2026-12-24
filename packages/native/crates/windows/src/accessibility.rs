#![allow(non_upper_case_globals)] // UI Automation names in property and pattern matches.

use std::collections::HashMap;
use std::ffi::c_void;
use std::ptr::{from_ref, null_mut, without_provenance_mut};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use windows::Win32::Foundation::{
    E_INVALIDARG, E_OUTOFMEMORY, E_POINTER, HWND, LPARAM, LRESULT, POINT, RECT, S_OK, WPARAM,
};
use windows::Win32::Graphics::Gdi::ClientToScreen;
use windows::Win32::System::Com::SAFEARRAY;
use windows::Win32::System::Ole::{SafeArrayCreateVector, SafeArrayDestroy, SafeArrayPutElement};
use windows::Win32::System::Variant::{VARIANT, VT_I4};
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::WindowsAndMessaging::{GetClientRect, IsIconic, IsWindowVisible};
use windows::core::{
    BOOL, BSTR, Error, HRESULT, IUnknown, IUnknown_Vtbl, IUnknownImpl, Interface, PCWSTR, Result,
};
use windows::core::{implement, interface};

use crate::accessibility_model::{Action, Command, Node, Role, Value};
use crate::app::AppAction;
use crate::app_events::WindowId;
use crate::bridge;
use crate::desktop::DesktopEvent;
use crate::events::Event;

// These UIA interfaces use nullable COM out parameters. Declare the ABI with
// raw pointers so an absent child, host, or pattern can return S_OK and NULL.
#[interface("d6dd68d1-86fd-4332-8666-9abedea2d24c")]
unsafe trait RawProvider: IUnknown {
    fn provider_options(&self, out: *mut ProviderOptions) -> HRESULT;
    fn get_pattern_provider(&self, pattern: UIA_PATTERN_ID, out: *mut *mut c_void) -> HRESULT;
    fn get_property_value(&self, property: UIA_PROPERTY_ID, out: *mut VARIANT) -> HRESULT;
    fn host_raw_element_provider(&self, out: *mut *mut c_void) -> HRESULT;
}

#[interface("f7063da8-8359-439c-9297-bbc5299a7d87")]
unsafe trait RawFragment: IUnknown {
    fn navigate(&self, direction: NavigateDirection, out: *mut *mut c_void) -> HRESULT;
    fn get_runtime_id(&self, out: *mut *mut SAFEARRAY) -> HRESULT;
    fn bounding_rectangle(&self, out: *mut UiaRect) -> HRESULT;
    fn get_embedded_fragment_roots(&self, out: *mut *mut SAFEARRAY) -> HRESULT;
    fn set_focus(&self) -> HRESULT;
    fn fragment_root(&self, out: *mut *mut c_void) -> HRESULT;
}

#[interface("620ce2a5-ab8f-40a9-86cb-de3c75599b58")]
unsafe trait RawFragmentRoot: IUnknown {
    fn element_provider_from_point(&self, x: f64, y: f64, out: *mut *mut c_void) -> HRESULT;
    fn get_focus(&self, out: *mut *mut c_void) -> HRESULT;
}

#[derive(Default)]
struct Snapshot {
    hwnd: usize,
    nodes: Vec<Node>,
    indices: HashMap<i32, usize>,
}

#[derive(Clone)]
pub(crate) struct Accessibility {
    window: WindowId,
    shared: Arc<Mutex<Snapshot>>,
}

impl Accessibility {
    pub(crate) fn new(window: WindowId) -> Self {
        Self {
            window,
            shared: Arc::default(),
        }
    }

    fn state(&self) -> MutexGuard<'_, Snapshot> {
        self.shared.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn attach(&self, hwnd: HWND) {
        self.state().hwnd = hwnd.0.addr();
    }

    pub(crate) fn detach(&self, hwnd: HWND) {
        *self.state() = Snapshot::default();
        unsafe {
            UiaReturnRawElementProvider(
                hwnd,
                WPARAM(0),
                LPARAM(0),
                None::<&IRawElementProviderSimple>,
            );
        }
    }

    pub(crate) fn provider(&self, hwnd: HWND, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        match self.root::<IRawElementProviderSimple>() {
            Ok(root) => unsafe { UiaReturnRawElementProvider(hwnd, wparam, lparam, &root) },
            Err(_) => LRESULT(0),
        }
    }

    pub(crate) fn update(&self, nodes: Vec<Node>) {
        let mut state = self.state();
        let hwnd = state.hwnd;
        if hwnd == 0 {
            return;
        }
        let indices = nodes
            .iter()
            .enumerate()
            .map(|(index, node)| (node.id, index))
            .collect();
        let old = std::mem::replace(
            &mut *state,
            Snapshot {
                hwnd,
                nodes,
                indices,
            },
        );
        if !unsafe { UiaClientsAreListening() }.as_bool() {
            return;
        }
        let changed = old
            .nodes
            .iter()
            .map(|node| (node.id, node.parent_id))
            .ne(state.nodes.iter().map(|node| (node.id, node.parent_id)));
        let previous_focus = old
            .nodes
            .iter()
            .find(|node| node.focused)
            .map(|node| node.id);
        let focus = state
            .nodes
            .iter()
            .find(|node| node.focused)
            .map(|node| node.id);
        let updates: Vec<_> = state
            .nodes
            .iter()
            .filter_map(|node| {
                let previous = &old.nodes[*old.indices.get(&node.id)?];
                (node != previous).then(|| (previous.clone(), node.clone()))
            })
            .collect();
        drop(state);

        if changed && let Ok(root) = self.root::<IRawElementProviderSimple>() {
            let _ = unsafe {
                UiaRaiseStructureChangedEvent(
                    &root,
                    StructureChangeType_ChildrenInvalidated,
                    null_mut(),
                    0,
                )
            };
        }
        for (previous, node) in updates {
            let Ok(item) = self.item::<IRawElementProviderSimple>(node.id) else {
                continue;
            };
            for property in [
                UIA_NamePropertyId,
                UIA_IsEnabledPropertyId,
                UIA_ValueValuePropertyId,
                UIA_RangeValueValuePropertyId,
                UIA_ToggleToggleStatePropertyId,
                UIA_ExpandCollapseExpandCollapseStatePropertyId,
                UIA_SelectionItemIsSelectedPropertyId,
            ] {
                if property_changed(&previous, &node, property) {
                    let _ = unsafe {
                        UiaRaiseAutomationPropertyChangedEvent(
                            &item,
                            property,
                            &property_value(&previous, property),
                            &property_value(&node, property),
                        )
                    };
                }
            }
        }
        if focus != previous_focus {
            let provider = match focus {
                Some(id) => self.item(id),
                None => self.root(),
            };
            if let Ok(provider) = provider {
                let provider: IRawElementProviderSimple = provider;
                let _ = unsafe {
                    UiaRaiseAutomationEvent(&provider, UIA_AutomationFocusChangedEventId)
                };
            }
        }
    }

    pub(crate) fn focusable(&self, id: i32) -> bool {
        self.read(id, |node| node.focusable).unwrap_or(false)
    }

    pub(crate) fn focus(&self, id: i32) {
        self.send(id, Command::Focus);
    }

    pub(crate) fn announce(&self, message: &[u16], assertive: bool) {
        if message.is_empty()
            || self.state().hwnd == 0
            || !unsafe { UiaClientsAreListening() }.as_bool()
        {
            return;
        }
        let Ok(root) = self.root::<IRawElementProviderSimple>() else {
            return;
        };
        let processing = if assertive {
            NotificationProcessing_ImportantAll
        } else {
            NotificationProcessing_All
        };
        let display = BSTR::from_wide(message);
        let activity = BSTR::from("sunglint.live-region");
        let _ = unsafe {
            UiaRaiseNotificationEvent(
                &root,
                NotificationKind_Other,
                processing,
                &display,
                &activity,
            )
        };
    }

    fn hwnd(&self) -> Result<HWND> {
        let address = self.state().hwnd;
        if address == 0 {
            return Err(unavailable());
        }
        Ok(HWND(without_provenance_mut(address)))
    }

    fn read<T>(&self, id: i32, read: impl FnOnce(&Node) -> T) -> Result<T> {
        let state = self.state();
        let index = *state.indices.get(&id).ok_or_else(unavailable)?;
        Ok(read(&state.nodes[index]))
    }

    fn root<T: Interface>(&self) -> Result<T> {
        let root: RawProvider = Root(self.clone()).into();
        root.cast()
    }

    fn item<T: Interface>(&self, id: i32) -> Result<T> {
        let item: RawProvider = Item {
            tree: self.clone(),
            id,
        }
        .into();
        item.cast()
    }

    fn send(&self, id: i32, command: Command) {
        bridge::send(
            self.window,
            Event::Desktop(DesktopEvent::Accessibility(Action { id, command })),
        );
    }

    fn screen(&self) -> Result<(UiaRect, f64)> {
        let hwnd = self.hwnd()?;
        let mut origin = POINT::default();
        let mut client = RECT::default();
        unsafe {
            GetClientRect(hwnd, &mut client)?;
            ClientToScreen(hwnd, &mut origin).ok()?;
        }
        let scale = f64::from(unsafe { GetDpiForWindow(hwnd) }.max(96)) / 96.0;
        let rect = UiaRect {
            left: f64::from(origin.x),
            top: f64::from(origin.y),
            width: f64::from(client.right - client.left),
            height: f64::from(client.bottom - client.top),
        };
        Ok((rect, scale))
    }
}

#[implement(RawProvider, RawFragment, RawFragmentRoot)]
struct Root(Accessibility);

#[implement(
    RawProvider,
    RawFragment,
    IInvokeProvider,
    IToggleProvider,
    IRangeValueProvider,
    IValueProvider,
    IExpandCollapseProvider
)]
struct Item {
    tree: Accessibility,
    id: i32,
}

trait Provider {
    fn tree(&self) -> &Accessibility;
    fn item_id(&self) -> Option<i32>;
    fn pattern(&self, pattern: UIA_PATTERN_ID) -> Result<Option<IUnknown>>;
}

impl Provider for Root_Impl {
    fn tree(&self) -> &Accessibility {
        &self.0
    }
    fn item_id(&self) -> Option<i32> {
        None
    }
    fn pattern(&self, _: UIA_PATTERN_ID) -> Result<Option<IUnknown>> {
        Ok(None)
    }
}

impl Provider for Item_Impl {
    fn tree(&self) -> &Accessibility {
        &self.tree
    }
    fn item_id(&self) -> Option<i32> {
        Some(self.id)
    }
    fn pattern(&self, pattern: UIA_PATTERN_ID) -> Result<Option<IUnknown>> {
        self.read(|node| match pattern {
            UIA_InvokePatternId if node.pressable => {
                self.to_interface::<IInvokeProvider>().cast().map(Some)
            }
            UIA_TogglePatternId if supports_toggle(node) => {
                self.to_interface::<IToggleProvider>().cast().map(Some)
            }
            UIA_RangeValuePatternId if matches!(node.role, Role::Slider | Role::SpinButton) => {
                self.to_interface::<IRangeValueProvider>().cast().map(Some)
            }
            UIA_ValuePatternId if matches!(node.role, Role::TextBox | Role::ComboBox) => {
                self.to_interface::<IValueProvider>().cast().map(Some)
            }
            UIA_ExpandCollapsePatternId if node.expanded.is_some() => self
                .to_interface::<IExpandCollapseProvider>()
                .cast()
                .map(Some),
            _ => Ok(None),
        })?
    }
}

impl<T: Provider + IUnknownImpl> RawProvider_Impl for T {
    unsafe fn provider_options(&self, out: *mut ProviderOptions) -> HRESULT {
        unsafe { write(out, Ok(ProviderOptions_ServerSideProvider)) }
    }

    unsafe fn get_pattern_provider(
        &self,
        pattern: UIA_PATTERN_ID,
        out: *mut *mut c_void,
    ) -> HRESULT {
        unsafe { write_interface(out, self.pattern(pattern)) }
    }

    unsafe fn get_property_value(&self, property: UIA_PROPERTY_ID, out: *mut VARIANT) -> HRESULT {
        let value = match self.item_id() {
            Some(_) if property == UIA_IsOffscreenPropertyId => {
                self.tree().hwnd().map(|hwnd| unsafe {
                    (!IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool()).into()
                })
            }
            Some(id) => self.tree().read(id, |node| property_value(node, property)),
            None => Ok(VARIANT::default()),
        };
        unsafe { write(out, value) }
    }

    unsafe fn host_raw_element_provider(&self, out: *mut *mut c_void) -> HRESULT {
        let provider = if self.item_id().is_none() {
            self.tree()
                .hwnd()
                .and_then(|hwnd| unsafe { UiaHostProviderFromHwnd(hwnd) })
                .map(Some)
        } else {
            Ok(None)
        };
        unsafe { write_interface(out, provider) }
    }
}

impl<T: Provider + IUnknownImpl> RawFragment_Impl for T {
    unsafe fn navigate(&self, direction: NavigateDirection, out: *mut *mut c_void) -> HRESULT {
        let tree = self.tree();
        let provider = (|| {
            let state = tree.state();
            if state.hwnd == 0 {
                return Err(unavailable());
            }
            let parent_of = |node: &Node| {
                node.parent_id
                    .filter(|parent_id| state.indices.contains_key(parent_id))
            };
            let node = if let Some(id) = self.item_id() {
                let index = *state.indices.get(&id).ok_or_else(unavailable)?;
                let parent = parent_of(&state.nodes[index]);
                match direction {
                    NavigateDirection_Parent => {
                        return match parent {
                            Some(parent_id) => {
                                tree.item::<IRawElementProviderFragment>(parent_id).map(Some)
                            }
                            None => tree.root::<IRawElementProviderFragment>().map(Some),
                        };
                    }
                    NavigateDirection_NextSibling => state.nodes[index + 1..]
                        .iter()
                        .find(|candidate| parent_of(candidate) == parent),
                    NavigateDirection_PreviousSibling => state.nodes[..index]
                        .iter()
                        .rev()
                        .find(|candidate| parent_of(candidate) == parent),
                    NavigateDirection_FirstChild => state
                        .nodes
                        .iter()
                        .find(|candidate| parent_of(candidate) == Some(id)),
                    NavigateDirection_LastChild => state
                        .nodes
                        .iter()
                        .rev()
                        .find(|candidate| parent_of(candidate) == Some(id)),
                    _ => None,
                }
            } else {
                match direction {
                    NavigateDirection_FirstChild => state
                        .nodes
                        .iter()
                        .find(|candidate| parent_of(candidate).is_none()),
                    NavigateDirection_LastChild => state
                        .nodes
                        .iter()
                        .rev()
                        .find(|candidate| parent_of(candidate).is_none()),
                    _ => None,
                }
            };
            node.map(|node| tree.item::<IRawElementProviderFragment>(node.id))
                .transpose()
        })();
        unsafe { write_interface(out, provider) }
    }

    unsafe fn get_runtime_id(&self, out: *mut *mut SAFEARRAY) -> HRESULT {
        if out.is_null() {
            return E_POINTER;
        }
        let runtime = match self.item_id() {
            Some(id) => runtime_id(id),
            None => Ok(null_mut()), // UIA supplies the HWND runtime ID.
        };
        unsafe { write(out, runtime) }
    }

    unsafe fn bounding_rectangle(&self, out: *mut UiaRect) -> HRESULT {
        let bounds = self.tree().screen().and_then(|(screen, scale)| {
            if let Some(id) = self.item_id() {
                self.tree()
                    .read(id, |node| screen_bounds(node, screen, scale))
            } else {
                Ok(screen)
            }
        });
        unsafe { write(out, bounds) }
    }

    unsafe fn get_embedded_fragment_roots(&self, out: *mut *mut SAFEARRAY) -> HRESULT {
        unsafe { write(out, Ok(null_mut())) }
    }

    unsafe fn set_focus(&self) -> HRESULT {
        let Some(id) = self.item_id() else {
            return S_OK;
        };
        let result = self
            .tree()
            .read(id, |node| !node.disabled && node.focusable)
            .and_then(|focusable| {
                if !focusable {
                    return Err(Error::from_hresult(E_INVALIDARG));
                }
                bridge::post(AppAction::Window(
                    self.tree().window,
                    crate::window::Action::AccessibilityFocus(id),
                ))
                .map_err(|_| unavailable())
            });
        result.into()
    }

    unsafe fn fragment_root(&self, out: *mut *mut c_void) -> HRESULT {
        unsafe {
            write_interface(
                out,
                self.tree()
                    .root::<IRawElementProviderFragmentRoot>()
                    .map(Some),
            )
        }
    }
}

impl RawFragmentRoot_Impl for Root_Impl {
    unsafe fn element_provider_from_point(&self, x: f64, y: f64, out: *mut *mut c_void) -> HRESULT {
        let provider = self.0.screen().and_then(|(screen, scale)| {
            if !contains(screen, x, y) {
                return Ok(None);
            }
            let state = self.0.state();
            if let Some(node) = state
                .nodes
                .iter()
                .rev()
                .find(|node| contains(screen_bounds(node, screen, scale), x, y))
            {
                self.0
                    .item::<IRawElementProviderFragment>(node.id)
                    .map(Some)
            } else {
                self.0.root::<IRawElementProviderFragment>().map(Some)
            }
        });
        unsafe { write_interface(out, provider) }
    }

    unsafe fn get_focus(&self, out: *mut *mut c_void) -> HRESULT {
        let state = self.0.state();
        let provider = state
            .nodes
            .iter()
            .find(|node| node.focused)
            .map(|node| self.0.item::<IRawElementProviderFragment>(node.id))
            .transpose();
        unsafe { write_interface(out, provider) }
    }
}

impl Item {
    fn read<T>(&self, read: impl FnOnce(&Node) -> T) -> Result<T> {
        self.tree.read(self.id, read)
    }

    fn send(&self, command: Command, allowed: impl FnOnce(&Node) -> bool) -> Result<()> {
        self.read(|node| {
            if node.disabled {
                Err(Error::from_hresult(HRESULT(UIA_E_ELEMENTNOTENABLED as i32)))
            } else if !allowed(node) {
                Err(Error::from_hresult(HRESULT(UIA_E_INVALIDOPERATION as i32)))
            } else {
                Ok(())
            }
        })??;
        let hwnd = self.tree.hwnd()?;
        if unsafe { !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() } {
            return Err(unavailable());
        }
        self.tree.send(self.id, command);
        Ok(())
    }
}

impl IInvokeProvider_Impl for Item_Impl {
    fn Invoke(&self) -> Result<()> {
        self.send(Command::Press, |node| node.pressable)
    }
}

impl IToggleProvider_Impl for Item_Impl {
    fn Toggle(&self) -> Result<()> {
        self.send(Command::Press, |node| {
            node.pressable && node.checked.is_some()
        })
    }
    fn ToggleState(&self) -> Result<ToggleState> {
        self.read(|node| ToggleState(node.checked.unwrap_or(0)))
    }
}

impl IRangeValueProvider_Impl for Item_Impl {
    fn SetValue(&self, value: f64) -> Result<()> {
        let valid = value.is_finite()
            && self.read(|node| {
                value >= node.min.unwrap_or(f64::MIN) && value <= node.max.unwrap_or(f64::MAX)
            })?;
        if !valid {
            return Err(Error::from_hresult(E_INVALIDARG));
        }
        self.send(Command::SetValue(Value::Number(value)), |node| {
            node.editable
        })
    }
    fn Value(&self) -> Result<f64> {
        self.read(|node| match node.value {
            Some(Value::Number(value)) => value,
            _ => 0.0,
        })
    }
    fn IsReadOnly(&self) -> Result<BOOL> {
        self.read(|node| (!node.editable).into())
    }
    fn Maximum(&self) -> Result<f64> {
        self.read(|node| node.max.unwrap_or(f64::MAX))
    }
    fn Minimum(&self) -> Result<f64> {
        self.read(|node| node.min.unwrap_or(f64::MIN))
    }
    fn LargeChange(&self) -> Result<f64> {
        self.SmallChange().map(|value| value * 10.0)
    }
    fn SmallChange(&self) -> Result<f64> {
        self.read(|node| {
            node.step
                .unwrap_or((node.max.unwrap_or(1.0) - node.min.unwrap_or(0.0)) / 100.0)
        })
    }
}

impl IValueProvider_Impl for Item_Impl {
    fn SetValue(&self, value: &PCWSTR) -> Result<()> {
        if value.is_null() {
            return Err(Error::from_hresult(E_POINTER));
        }
        let text = unsafe { value.as_wide() }.to_vec();
        self.send(Command::SetValue(Value::Text(text)), |node| node.editable)
    }
    fn Value(&self) -> Result<BSTR> {
        self.read(text_value)
    }
    fn IsReadOnly(&self) -> Result<BOOL> {
        self.read(|node| (!node.editable).into())
    }
}

impl IExpandCollapseProvider_Impl for Item_Impl {
    fn Expand(&self) -> Result<()> {
        self.send(Command::Expand, |node| {
            node.pressable && node.expanded.is_some()
        })
    }
    fn Collapse(&self) -> Result<()> {
        self.send(Command::Collapse, |node| {
            node.pressable && node.expanded.is_some()
        })
    }
    fn ExpandCollapseState(&self) -> Result<ExpandCollapseState> {
        self.read(|node| {
            if node.expanded == Some(true) {
                ExpandCollapseState_Expanded
            } else {
                ExpandCollapseState_Collapsed
            }
        })
    }
}

fn property_value(node: &Node, property: UIA_PROPERTY_ID) -> VARIANT {
    match property {
        UIA_NamePropertyId => BSTR::from_wide(&node.label).into(),
        UIA_AutomationIdPropertyId => BSTR::from(format!("sunglint-{}", node.id)).into(),
        UIA_ControlTypePropertyId => control_type(node.role).0.into(),
        UIA_IsEnabledPropertyId => (!node.disabled).into(),
        UIA_HasKeyboardFocusPropertyId => node.focused.into(),
        UIA_IsKeyboardFocusablePropertyId => node.focusable.into(),
        UIA_IsControlElementPropertyId | UIA_IsContentElementPropertyId => true.into(),
        UIA_HeadingLevelPropertyId if node.role == Role::Heading => HeadingLevel2.0.into(),
        UIA_LevelPropertyId if node.level.is_some() => node.level.unwrap_or(1).into(),
        UIA_ValueValuePropertyId if matches!(node.role, Role::TextBox | Role::ComboBox) => {
            text_value(node).into()
        }
        UIA_RangeValueValuePropertyId => match node.value {
            Some(Value::Number(value)) => value.into(),
            _ => VARIANT::default(),
        },
        UIA_ToggleToggleStatePropertyId if supports_toggle(node) => {
            node.checked.unwrap_or(0).into()
        }
        UIA_ExpandCollapseExpandCollapseStatePropertyId if node.expanded.is_some() => {
            i32::from(node.expanded == Some(true)).into()
        }
        UIA_SelectionItemIsSelectedPropertyId if node.role == Role::Radio => {
            (node.checked == Some(1)).into()
        }
        UIA_SelectionItemIsSelectedPropertyId if node.selected.is_some() => {
            node.selected.unwrap_or(false).into()
        }
        _ => VARIANT::default(),
    }
}

fn property_changed(before: &Node, after: &Node, property: UIA_PROPERTY_ID) -> bool {
    match property {
        UIA_NamePropertyId => before.label != after.label,
        UIA_IsEnabledPropertyId => before.disabled != after.disabled,
        UIA_ValueValuePropertyId => {
            matches!(after.value, Some(Value::Text(_))) && before.value != after.value
        }
        UIA_RangeValueValuePropertyId => {
            matches!(after.value, Some(Value::Number(_))) && before.value != after.value
        }
        UIA_ToggleToggleStatePropertyId => {
            supports_toggle(after) && before.checked != after.checked
        }
        UIA_ExpandCollapseExpandCollapseStatePropertyId => before.expanded != after.expanded,
        UIA_SelectionItemIsSelectedPropertyId => {
            before.selected != after.selected
                || (after.role == Role::Radio && before.checked != after.checked)
        }
        _ => false,
    }
}

fn supports_toggle(node: &Node) -> bool {
    matches!(node.role, Role::Checkbox | Role::Switch)
        || (node.role == Role::Button && node.checked.is_some())
}

fn control_type(role: Role) -> UIA_CONTROLTYPE_ID {
    match role {
        Role::Text | Role::Heading => UIA_TextControlTypeId,
        Role::Image => UIA_ImageControlTypeId,
        Role::Button => UIA_ButtonControlTypeId,
        Role::Link => UIA_HyperlinkControlTypeId,
        Role::Switch | Role::Checkbox => UIA_CheckBoxControlTypeId,
        Role::Radio => UIA_RadioButtonControlTypeId,
        Role::Slider => UIA_SliderControlTypeId,
        Role::ProgressBar => UIA_ProgressBarControlTypeId,
        Role::TextBox => UIA_EditControlTypeId,
        Role::SpinButton => UIA_SpinnerControlTypeId,
        Role::ComboBox => UIA_ComboBoxControlTypeId,
        Role::Option => UIA_ListItemControlTypeId,
        Role::Tab => UIA_TabItemControlTypeId,
        Role::MenuItem => UIA_MenuItemControlTypeId,
        Role::Tree => UIA_TreeControlTypeId,
        Role::TreeItem => UIA_TreeItemControlTypeId,
        Role::Navigation | Role::RadioGroup => UIA_GroupControlTypeId,
        Role::Menu => UIA_MenuControlTypeId,
        Role::TabList => UIA_TabControlTypeId,
        Role::TabPanel | Role::Dialog => UIA_PaneControlTypeId,
        Role::ListBox => UIA_ListControlTypeId,
    }
}

fn text_value(node: &Node) -> BSTR {
    match &node.value {
        Some(Value::Text(text)) => BSTR::from_wide(text),
        _ => BSTR::new(),
    }
}

fn screen_bounds(node: &Node, screen: UiaRect, scale: f64) -> UiaRect {
    let [x, y, width, height] = node.bounds;
    UiaRect {
        left: screen.left + x * scale,
        top: screen.top + y * scale,
        width: width * scale,
        height: height * scale,
    }
}

fn contains(rect: UiaRect, x: f64, y: f64) -> bool {
    x >= rect.left && x < rect.left + rect.width && y >= rect.top && y < rect.top + rect.height
}

fn runtime_id(id: i32) -> Result<*mut SAFEARRAY> {
    let array = unsafe { SafeArrayCreateVector(VT_I4, 0, 2) };
    if array.is_null() {
        return Err(Error::from_hresult(E_OUTOFMEMORY));
    }
    for (index, value) in [(0, UiaAppendRuntimeId as i32), (1, id)] {
        if let Err(error) = unsafe { SafeArrayPutElement(array, &index, from_ref(&value).cast()) } {
            let _ = unsafe { SafeArrayDestroy(array) };
            return Err(error);
        }
    }
    Ok(array)
}

fn unavailable() -> Error {
    Error::from_hresult(HRESULT(UIA_E_ELEMENTNOTAVAILABLE as i32))
}

unsafe fn write<T>(out: *mut T, value: Result<T>) -> HRESULT {
    if out.is_null() {
        return E_POINTER;
    }
    match value {
        Ok(value) => {
            unsafe {
                out.write(value);
            }
            S_OK
        }
        Err(error) => error.into(),
    }
}

unsafe fn write_interface<T: Interface>(
    out: *mut *mut c_void,
    value: Result<Option<T>>,
) -> HRESULT {
    if out.is_null() {
        return E_POINTER;
    }
    unsafe {
        write(
            out,
            value.map(|value| value.map_or(null_mut(), Interface::into_raw)),
        )
    }
}
