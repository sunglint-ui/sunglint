//! Serves `accessibility` over AT-SPI, on the bus that screen readers and other assistive technologies share.
//!
//! Nothing connects until one of them says on the session bus that it is there, and only then does the UI
//! describe its elements. One thread answers their questions. Another sends the changes, in the order in which
//! they happened, so that a slow client never holds up the UI.

use std::collections::HashMap;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{LazyLock, Mutex, MutexGuard, Once, PoisonError};

use sunglint_host_common::accessibility::{Action, Node};
use sunglint_host_common::app_events::{AppEvent, WindowId};
use sunglint_host_common::desktop::DesktopEvent;
use serde::Serialize;
use zbus::blocking::fdo::DBusProxy;
use zbus::blocking::{Connection, MessageIterator, connection};
use zbus::message::{Flags, Header, Type};
use zbus::zvariant::{DynamicType, ObjectPath, OwnedObjectPath, OwnedValue, Value};
use zbus::{MatchRule, Message};

use crate::accessibility::{Change, Deed, Desk, Object, Target, Text, Typed, Unit, WindowChange, WindowInfo, Wish, slice, unit_at};
use crate::bridge::EVENTS;
use crate::events::Event;

const BUS: &str = "org.a11y.Bus";
const BUS_PATH: &str = "/org/a11y/bus";
const STATUS: &str = "org.a11y.Status";
const PROPERTIES: &str = "org.freedesktop.DBus.Properties";
const REGISTRY: &str = "org.a11y.atspi.Registry";
const NOBODY: &str = "/org/a11y/atspi/null";
/// Where clients ask for everything at once.
const CACHE: &str = "/org/a11y/atspi/cache";

const ACCESSIBLE: &str = "org.a11y.atspi.Accessible";
const ACTION: &str = "org.a11y.atspi.Action";
const APPLICATION: &str = "org.a11y.atspi.Application";
const COMPONENT: &str = "org.a11y.atspi.Component";
const EDITABLE_TEXT: &str = "org.a11y.atspi.EditableText";
const TEXT: &str = "org.a11y.atspi.Text";
const VALUE: &str = "org.a11y.atspi.Value";

/// An object of any application: its name on the bus, and its path.
type Reference = (String, OwnedObjectPath);

/// An entry of the cache: the object, its application and parent, its index and number of children, its
/// interfaces, name, role, description and states.
type Entry = (Reference, Reference, Reference, i32, i32, Vec<String>, String, u32, String, Vec<u32>);

struct Link {
    name: String,
    /// The root of all applications.
    desktop: Reference,
    changes: Sender<Change>,
}

#[derive(Default)]
struct Shared {
    desk: Desk,
    link: Option<Link>,
    /// The number the registry gave us.
    number: i32,
}

// The bridge calls in while it is locked, so never call it from here.
static SHARED: LazyLock<Mutex<Shared>> = LazyLock::new(Mutex::default);

fn shared() -> MutexGuard<'static, Shared> {
    SHARED.lock().unwrap_or_else(PoisonError::into_inner)
}

fn change(apply: impl FnOnce(&mut Desk) -> Vec<Change>) {
    let Shared { desk, link, .. } = &mut *shared();
    let changes = apply(desk);
    if let Some(link) = link {
        for change in changes {
            let _ = link.changes.send(change);
        }
    }
}

fn ask_ui(id: WindowId) {
    EVENTS.send(AppEvent::Window(id, Event::AccessibilityRequest));
}

pub(crate) fn start(name: String) {
    static WATCH: Once = Once::new();
    shared().desk.rename(name);
    WATCH.call_once(|| {
        let _ = std::thread::Builder::new().name("sunglint-a11y".into()).spawn(watch);
    });
}

/// Describes a window that is open.
pub(crate) fn window(id: WindowId, info: WindowInfo) {
    let mut known = true;
    change(|desk| {
        known = desk.object(Target::Window(id)).is_some();
        desk.window(id, info)
    });
    if !known && linked() {
        ask_ui(id);
    }
}

pub(crate) fn close(id: WindowId) {
    change(|desk| desk.close(id));
}

pub(crate) fn elements(id: WindowId, nodes: &[Node]) {
    change(|desk| desk.elements(id, nodes));
}

/// Whether anybody listens. What the user types is not worth reading otherwise.
pub(crate) fn linked() -> bool {
    shared().link.is_some()
}

pub(crate) fn typed(id: WindowId, typed: Option<Typed>) {
    change(|desk| desk.typed(id, typed));
}

pub(crate) fn announce(id: WindowId, message: String, assertive: bool) {
    change(|desk| desk.announce(id, message, assertive));
}

/// Serves whenever an assistive technology is there. Ends only with the session bus.
fn watch() -> zbus::Result<()> {
    // Its queue fills up while we serve, so this connection is for nothing else.
    let session = Connection::session()?;
    let news = MessageIterator::from(&session);
    let bus = DBusProxy::new(&session)?;
    let signal = || MatchRule::builder().msg_type(Type::Signal);
    bus.add_match_rule(signal().path(BUS_PATH)?.interface(PROPERTIES)?.build())?;
    bus.add_match_rule(signal().interface("org.freedesktop.DBus")?.member("NameOwnerChanged")?.arg(0, BUS)?.build())?;
    if enabled(&session) {
        let _ = serve(&session);
    }
    for message in news {
        if message?.message_type() == Type::Signal && enabled(&session) {
            let _ = serve(&session);
        }
    }
    Ok(())
}

/// Never starts the service: an assistive technology that is there has done so.
fn enabled(session: &Connection) -> bool {
    let read = || {
        let status = zbus::blocking::proxy::Builder::<zbus::blocking::Proxy>::new(session)
            .destination(BUS)?.path(BUS_PATH)?.interface(PROPERTIES)?
            .cache_properties(zbus::proxy::CacheProperties::No).build()?;
        let answer: Option<OwnedValue> = status.call_with_flags(
            "Get", zbus::proxy::MethodFlags::NoAutoStart.into(), &(STATUS, "IsEnabled"),
        )?;
        zbus::Result::Ok(answer.is_some_and(|enabled| matches!(*enabled, Value::Bool(true))))
    };
    read().unwrap_or(false)
}

/// Answers until the accessibility bus goes away.
fn serve(session: &Connection) -> zbus::Result<()> {
    let address: String = session.call_method(Some(BUS), BUS_PATH, Some(BUS), "GetAddress", &())?.body().deserialize()?;
    let connection = connection::Builder::address(address.as_str())?.build()?;
    let name = connection.unique_name().map(ToString::to_string).unwrap_or_default();
    // The registry asks about us before it answers.
    let messages = MessageIterator::from(&connection);
    let (changes, news) = channel();
    {
        let mut shared = shared();
        shared.link = Some(Link { name, desktop: (REGISTRY.into(), path(Target::Application)), changes });
        shared.desk.windows().for_each(ask_ui);
    }
    let sender = connection.clone();
    std::thread::spawn(move || {
        if publish(&sender, &news).is_err() {
            let _ = sender.close();
        }
    });
    for message in messages {
        let Ok(message) = message else { break };
        if message.message_type() == Type::MethodCall
            && let Ok(answer) = answer(&message)
            && !message.primary_header().flags().contains(Flags::NoReplyExpected)
            && connection.send(&answer).is_err()
        {
            break;
        }
    }
    shared().link = None;
    Ok(())
}

fn path(target: Target) -> OwnedObjectPath {
    ObjectPath::try_from(target.path()).expect("paths have letters and digits only").into()
}

/// Joins the desktop, then reports every change until the link ends.
fn publish(connection: &Connection, news: &Receiver<Change>) -> zbus::Result<()> {
    let own = connection.unique_name().map(ToString::to_string).unwrap_or_default();
    let root = path(Target::Application);
    let answer = connection.call_method(Some(REGISTRY), &root, Some("org.a11y.atspi.Socket"), "Embed", &((&own, &root),))?;
    let desktop: Reference = answer.body().deserialize()?;
    if let Some(link) = &mut shared().link {
        link.desktop = desktop;
    }
    for change in news {
        emit(connection, &own, change)?;
    }
    Ok(())
}

fn emit(connection: &Connection, own: &str, change: Change) -> zbus::Result<()> {
    let signal = |target: Target, kind: &str, member: &str, detail: &str, numbers: [i32; 2], value: Value| {
        let body = (detail, numbers[0], numbers[1], value, HashMap::<&str, Value>::new());
        connection.emit_signal(None::<&str>, path(target), format!("org.a11y.atspi.Event.{kind}"), member, &body)
    };
    let property = |target, name: &str, value| signal(target, "Object", "PropertyChange", name, [0; 2], value);
    match change {
        Change::Child { parent, index, child, added } => {
            let detail = if added { "add" } else { "remove" };
            let child = Value::from((own, ObjectPath::from(path(child))));
            signal(parent, "Object", "ChildrenChanged", detail, [index as i32, 0], child)
        }
        Change::Gone(target) => signal(target, "Object", "StateChanged", "defunct", [1, 0], 0.into()),
        Change::Name(target, name) => property(target, "accessible-name", name.into()),
        Change::Description(target, text) => property(target, "accessible-description", text.into()),
        Change::Role(target, role) => property(target, "accessible-role", role.into()),
        Change::Value(target, value) => property(target, "accessible-value", value.into()),
        Change::Attribute(target, name, value) => signal(target, "Object", "AttributesChanged", name, [0; 2], value.into()),
        Change::State(target, name, on) => signal(target, "Object", "StateChanged", name, [on.into(), 0], 0.into()),
        Change::Text { target, at, text, inserted } => {
            let detail = if inserted { "insert" } else { "delete" };
            let length = text.chars().count();
            signal(target, "Object", "TextChanged", detail, [at as i32, length as i32], text.into())
        }
        Change::Selection(target, [_, caret]) => {
            signal(target, "Object", "TextCaretMoved", "", [caret as i32, 0], 0.into())?;
            signal(target, "Object", "TextSelectionChanged", "", [0; 2], 0.into())
        }
        Change::Window(target, change, title) => {
            let member = match change {
                WindowChange::Create => "Create",
                WindowChange::Destroy => "Destroy",
                WindowChange::Activate => "Activate",
                WindowChange::Deactivate => "Deactivate",
            };
            signal(target, "Window", member, "", [0; 2], title.into())
        }
        Change::Announce { target, message, assertive } => {
            signal(target, "Object", "Announcement", "", [if assertive { 2 } else { 1 }, 0], message.into())
        }
    }
}

/// A question about one object, while everything stands still.
struct Question<'a> {
    call: &'a Message,
    header: &'a Header<'a>,
    shared: &'a mut Shared,
    target: Target,
}

fn answer(call: &Message) -> zbus::Result<Message> {
    let header = call.header();
    let (interface, member) = (header.interface().map_or("", |name| name.as_str()), header.member().map_or("", |name| name.as_str()));
    if header.path().is_some_and(|path| path.as_str() == CACHE) && member == "GetItems" {
        // Clients then read each object when they need it.
        return Message::method_return(&header)?.build(&Vec::<Entry>::new());
    }
    let mut shared = shared();
    let target = header.path().and_then(|path| Target::parse(path))
        .filter(|target| shared.link.is_some() && shared.desk.object(*target).is_some());
    let Some(target) = target else {
        return refuse(&header, "UnknownObject", "The object no longer exists.");
    };
    let mut question = Question { call, header: &header, shared: &mut shared, target };
    match question.answer(interface, member) {
        Ok(Some(answer)) => Ok(answer),
        Ok(None) => refuse(&header, "UnknownMethod", "The object does not do that."),
        Err(error) => refuse(&header, "InvalidArgs", &error.to_string()),
    }
}

fn refuse(header: &Header, name: &str, reason: &str) -> zbus::Result<Message> {
    Message::error(header, format!("org.freedesktop.DBus.Error.{name}"))?.build(&reason)
}

type Answer = zbus::Result<Option<Message>>;

impl Question<'_> {
    fn reply<B: Serialize + DynamicType>(&self, body: &B) -> Answer {
        Message::method_return(self.header)?.build(body).map(Some)
    }

    fn argument<T: for<'d> serde::Deserialize<'d> + zbus::zvariant::Type>(&self) -> zbus::Result<T> {
        self.call.body().deserialize()
    }

    fn object(&self) -> &Object {
        self.shared.desk.object(self.target).expect("checked before asking")
    }

    fn own(&self, target: Target) -> Reference {
        (self.shared.link.as_ref().map(|link| link.name.clone()).unwrap_or_default(), path(target))
    }

    fn own_or_nobody(&self, target: Option<Target>) -> Reference {
        target.map_or_else(|| (String::new(), ObjectPath::from_static_str_unchecked(NOBODY).into()), |target| self.own(target))
    }

    fn interfaces(&self) -> Vec<&'static str> {
        if self.target == Target::Application {
            return vec![ACCESSIBLE, APPLICATION];
        }
        let object = self.object();
        [
            (true, ACCESSIBLE), (true, COMPONENT), (!object.deeds.is_empty(), ACTION), (object.text.is_some(), TEXT),
            (object.editable(), EDITABLE_TEXT), (object.range.is_some(), VALUE),
        ].into_iter().filter_map(|(has, name)| has.then_some(name)).collect()
    }

    fn answer(&mut self, interface: &str, member: &str) -> Answer {
        if interface == PROPERTIES {
            return self.properties(member);
        }
        if !self.interfaces().contains(&interface) {
            return Ok(None);
        }
        match interface {
            ACCESSIBLE => self.accessible(member),
            APPLICATION => match member {
                "GetLocale" => self.reply(&""),
                _ => Ok(None),
            },
            ACTION => self.action(member),
            COMPONENT => self.component(member),
            EDITABLE_TEXT if member == "SetTextContents" => {
                let text = self.argument()?;
                self.wish(Wish::Text(text))
            }
            TEXT => self.text(member),
            _ => Ok(None),
        }
    }

    fn wish(&self, wish: Wish) -> Answer {
        let action = self.shared.desk.wish(self.target, wish);
        self.reply(&action.is_some_and(|(window, action)| act(window, action)))
    }

    fn accessible(&self, member: &str) -> Answer {
        let desk = &self.shared.desk;
        let children = || desk.children(self.target);
        match member {
            "GetChildAtIndex" => {
                let index: i32 = self.argument()?;
                self.reply(&(self.own_or_nobody(usize::try_from(index).ok().and_then(|index| children().get(index).copied())),))
            }
            "GetChildren" => self.reply(&children().into_iter().map(|child| self.own(child)).collect::<Vec<_>>()),
            "GetIndexInParent" => {
                let index = desk.parent(self.target)
                    .and_then(|parent| desk.children(parent).iter().position(|child| *child == self.target));
                self.reply(&index.map_or(-1, |index| index as i32))
            }
            "GetRelationSet" => self.reply(&Vec::<(u32, Vec<Reference>)>::new()),
            "GetRole" => self.reply(&self.object().role),
            "GetState" => {
                let states = desk.states(self.target);
                self.reply(&vec![states as u32, (states >> 32) as u32])
            }
            "GetAttributes" => {
                let attributes: HashMap<&str, &str> = [("toolkit", "Sunglint")].into_iter()
                    .chain(self.object().attributes.iter().map(|(name, value)| (*name, value.as_str()))).collect();
                self.reply(&attributes)
            }
            "GetApplication" => self.reply(&(self.own(Target::Application),)),
            "GetInterfaces" => self.reply(&self.interfaces()),
            _ => Ok(None),
        }
    }

    fn action(&self, member: &str) -> Answer {
        let deeds = &self.object().deeds;
        let deed = || self.argument::<i32>().map(|index| deeds.get(index as usize).copied());
        match member {
            "GetActions" => self.reply(&deeds.iter().map(|deed| (deed.name(), "", "")).collect::<Vec<_>>()),
            "GetName" | "GetLocalizedName" => self.reply(&deed()?.map_or("", Deed::name)),
            "GetDescription" | "GetKeyBinding" => self.reply(&""),
            "DoAction" => self.wish(Wish::Do(self.argument::<i32>()? as usize)),
            _ => Ok(None),
        }
    }

    /// Where the coordinates of a request start. Wayland does not say where a window is on the screen, so a
    /// position on the screen is one in the window.
    fn origin(&self, coordinates: u32) -> [f64; 2] {
        const PARENT: u32 = 2;
        let desk = &self.shared.desk;
        let parent = (coordinates == PARENT).then(|| desk.parent(self.target)).flatten();
        parent.and_then(|parent| desk.object(parent)).map_or([0.0; 2], |object| [object.bounds[0], object.bounds[1]])
    }

    fn component(&self, member: &str) -> Answer {
        const LAYER_WIDGET: u32 = 3;
        const LAYER_WINDOW: u32 = 7;
        let [x, y, width, height] = self.object().bounds;
        let size = (width.round() as i32, height.round() as i32);
        let place = |coordinates| {
            let [left, top] = self.origin(coordinates);
            ((x - left).round() as i32, (y - top).round() as i32)
        };
        let hit = || {
            let (x, y, coordinates): (i32, i32, u32) = self.argument()?;
            let [left, top] = self.origin(coordinates);
            zbus::Result::Ok(self.shared.desk.at(self.target, [f64::from(x) + left, f64::from(y) + top]))
        };
        match member {
            "Contains" => self.reply(&hit()?.is_some()),
            "GetAccessibleAtPoint" => self.reply(&(self.own_or_nobody(hit()?),)),
            "GetExtents" => {
                let (x, y) = place(self.argument()?);
                self.reply(&((x, y, size.0, size.1),))
            }
            "GetPosition" => self.reply(&place(self.argument()?)),
            "GetSize" => self.reply(&size),
            "GetLayer" => self.reply(&if matches!(self.target, Target::Window(_)) { LAYER_WINDOW } else { LAYER_WIDGET }),
            "GetMDIZOrder" => self.reply(&0i16),
            "GetAlpha" => self.reply(&1.0f64),
            "GrabFocus" => self.wish(Wish::Focus),
            _ => Ok(None),
        }
    }

    fn text(&self, member: &str) -> Answer {
        let object = self.object();
        let Some(Text { content, selection: [start, end] }) = &object.text else { return Ok(None) };
        let length = content.chars().count();
        let position = |at: i32| usize::try_from(at).map_or(length, |at| at.min(length));
        let selected = start != end;
        match member {
            "GetText" => {
                let (start, end): (i32, i32) = self.argument()?;
                self.reply(&slice(content, position(start), position(end)))
            }
            "GetCharacterAtOffset" => {
                let at = self.argument()?;
                self.reply(&content.chars().nth(position(at)).map_or(0, |character| character as i32))
            }
            "GetStringAtOffset" | "GetTextAtOffset" => {
                let (at, unit): (i32, u32) = self.argument()?;
                let unit = match (member, unit) {
                    (_, 0) => Unit::Character,
                    ("GetStringAtOffset", 1) | ("GetTextAtOffset", 1 | 2) => Unit::Word,
                    ("GetStringAtOffset", 2) | ("GetTextAtOffset", 3 | 4) => Unit::Sentence,
                    _ => Unit::Line,
                };
                let (text, start, end) = unit_at(content, position(at), unit);
                self.reply(&(text, start as i32, end as i32))
            }
            "GetNSelections" => self.reply(&i32::from(selected)),
            "GetSelection" => {
                let (start, end) = if selected { (*start, *end) } else { (*end, *end) };
                self.reply(&(start as i32, end as i32))
            }
            // Only the UI knows where it drew each character.
            "GetCharacterExtents" | "GetRangeExtents" => {
                let coordinates = if member == "GetRangeExtents" {
                    self.argument::<(i32, i32, u32)>()?.2
                } else {
                    self.argument::<(i32, u32)>()?.1
                };
                let [left, top] = self.origin(coordinates);
                let [x, y, width, height] = object.bounds;
                let [x, y, width, height] = [x - left, y - top, width, height].map(|side| side.round() as i32);
                self.reply(&(x, y, width, height))
            }
            "GetOffsetAtPoint" => self.reply(&-1i32),
            "GetAttributes" | "GetAttributeRun" => self.reply(&(HashMap::<&str, &str>::new(), 0i32, length as i32)),
            "GetDefaultAttributes" | "GetDefaultAttributeSet" => self.reply(&HashMap::<&str, &str>::new()),
            "SetCaretOffset" | "SetSelection" | "AddSelection" | "RemoveSelection" => self.reply(&false),
            _ => Ok(None),
        }
    }

    fn properties(&mut self, member: &str) -> Answer {
        match member {
            "Get" => {
                let (interface, name): (String, String) = self.argument()?;
                match self.property(&interface, &name) {
                    Some(value) => self.reply(&value),
                    None => Ok(None),
                }
            }
            "GetAll" => {
                let interface: String = self.argument()?;
                let all: HashMap<&str, Value> = names(&interface).iter()
                    .filter_map(|name| Some((*name, self.property(&interface, name)?))).collect();
                self.reply(&all)
            }
            "Set" => {
                let (interface, name, value): (String, String, OwnedValue) = self.argument()?;
                match (interface.as_str(), name.as_str(), &*value) {
                    (APPLICATION, "Id", Value::I32(number)) => self.shared.number = *number,
                    (VALUE, "CurrentValue", Value::F64(value)) => {
                        if let Some((window, action)) = self.shared.desk.wish(self.target, Wish::Value(*value)) {
                            act(window, action);
                        }
                    }
                    _ => return Ok(None),
                }
                self.reply(&())
            }
            _ => Ok(None),
        }
    }

    fn property(&self, interface: &str, name: &str) -> Option<Value<'static>> {
        if !self.interfaces().contains(&interface) {
            return None;
        }
        let object = self.object();
        Some(match (interface, name) {
            (ACCESSIBLE, "Name") => object.name.clone().into(),
            (ACCESSIBLE, "Description") => object.description.clone().into(),
            (ACCESSIBLE, "Locale" | "HelpText") => "".into(),
            (ACCESSIBLE, "AccessibleId") => match self.target {
                Target::Element(_, id) => id.to_string().into(),
                _ => "".into(),
            },
            (ACCESSIBLE, "ChildCount") => (self.shared.desk.children(self.target).len() as i32).into(),
            (ACCESSIBLE, "Parent") => match self.shared.desk.parent(self.target) {
                Some(parent) => self.own(parent),
                None => self.shared.link.as_ref()?.desktop.clone(),
            }.into(),
            (APPLICATION, "ToolkitName") => "Sunglint".into(),
            (APPLICATION, "Version" | "ToolkitVersion") => env!("CARGO_PKG_VERSION").into(),
            (APPLICATION, "AtspiVersion") => "2.1".into(),
            (APPLICATION, "InterfaceVersion") => 1u32.into(),
            (APPLICATION, "Id") => self.shared.number.into(),
            (ACTION, "NActions") => (object.deeds.len() as i32).into(),
            (TEXT, "CharacterCount") => (object.text.as_ref()?.content.chars().count() as i32).into(),
            (TEXT, "CaretOffset") => (object.text.as_ref()?.selection[1] as i32).into(),
            (VALUE, "MinimumValue") => object.range?.min.into(),
            (VALUE, "MaximumValue") => object.range?.max.into(),
            (VALUE, "MinimumIncrement") => object.range?.step.into(),
            (VALUE, "CurrentValue") => object.range?.value.into(),
            (VALUE, "Text") => "".into(),
            _ => return None,
        })
    }
}

fn act(window: WindowId, action: Action) -> bool {
    EVENTS.send(AppEvent::Window(window, Event::Desktop(DesktopEvent::Accessibility(action))))
}

fn names(interface: &str) -> &'static [&'static str] {
    match interface {
        ACCESSIBLE => &["Name", "Description", "Parent", "ChildCount", "Locale", "AccessibleId", "HelpText"],
        APPLICATION => &["ToolkitName", "Version", "ToolkitVersion", "AtspiVersion", "InterfaceVersion", "Id"],
        ACTION => &["NActions"],
        TEXT => &["CharacterCount", "CaretOffset"],
        VALUE => &["MinimumValue", "MaximumValue", "MinimumIncrement", "CurrentValue", "Text"],
        _ => &[],
    }
}
