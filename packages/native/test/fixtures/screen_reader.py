"""An assistive technology that does what it is told, through the library that Orca uses.

Reads one JSON command per line, and answers each with {"answer": ...}. Prints {"event": [...]} for what it hears.
The library keeps what it has read and relies on events to know better, so later answers check those too.
"""
import json
import sys

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, Gio, GLib

APPLICATION = sys.argv[1]
EVENTS = [
    "object:children-changed", "object:state-changed", "object:property-change", "object:text-changed",
    "object:text-caret-moved", "object:announcement", "object:attributes-changed", "window",
]


def say(message):
    print(json.dumps(message, ensure_ascii=False), flush=True)


def name_of(accessible):
    try:
        return accessible.get_name()
    except GLib.Error:
        return None


def hear(event):
    # The library says this of every object that it lets go of.
    if event.source is None or event.type == "object:state-changed:defunct":
        return
    data = event.any_data
    if isinstance(data, Atspi.Accessible):
        data = name_of(data)
    # The name of what is gone by now is unknown.
    say({"event": [event.type, name_of(event.source), event.detail1, event.detail2, data if isinstance(data, (str, int, float)) else None]})


def application():
    desktop = Atspi.get_desktop(0)
    for index in range(desktop.get_child_count()):
        child = desktop.get_child_at_index(index)
        if child and child.get_name() == APPLICATION:
            return child


def describe(accessible):
    interfaces = accessible.get_interfaces()
    states = sorted(state.value_nick for state in accessible.get_state_set().get_states())
    box = Atspi.Component.get_extents(accessible, Atspi.CoordType.WINDOW) if "Component" in interfaces else None
    result = {
        "role": accessible.get_role().value_nick, "name": accessible.get_name(), "states": states,
        "attributes": {key: value for key, value in (accessible.get_attributes() or {}).items() if key != "toolkit"},
        "bounds": box and [box.x, box.y, box.width, box.height],
        "children": [describe(accessible.get_child_at_index(index)) for index in range(accessible.get_child_count())],
    }
    for index, child in enumerate(result["children"]):
        assert accessible.get_child_at_index(index).get_index_in_parent() == index, child["name"]
        assert accessible.get_child_at_index(index).get_parent() == accessible, child["name"]
    if "Action" in interfaces:
        result["actions"] = [Atspi.Action.get_action_name(accessible, index) for index in range(Atspi.Action.get_n_actions(accessible))]
    if "Text" in interfaces:
        result["text"] = Atspi.Text.get_text(accessible, 0, -1)
        result["caret"] = Atspi.Text.get_caret_offset(accessible)
    if "Value" in interfaces:
        result["value"] = [Atspi.Value.get_minimum_value(accessible), Atspi.Value.get_current_value(accessible), Atspi.Value.get_maximum_value(accessible)]
    if accessible.get_description():
        result["description"] = accessible.get_description()
    return result


def find(accessible, name):
    if accessible.get_name() == name:
        return accessible
    for index in range(accessible.get_child_count()):
        found = find(accessible.get_child_at_index(index), name)
        if found:
            return found


def obey(command, *arguments):
    root = application()
    if command == "tree":
        return root and describe(root)
    if command == "at":
        window = root.get_child_at_index(0)
        found = Atspi.Component.get_accessible_at_point(window, *arguments, Atspi.CoordType.WINDOW)
        return found and found.get_name()
    target = find(root, arguments[0])
    if command == "do":
        return Atspi.Action.do_action(target, arguments[1])
    if command == "focus":
        return Atspi.Component.grab_focus(target)
    if command == "value":
        return Atspi.Value.set_current_value(target, arguments[1])
    if command == "write":
        return Atspi.EditableText.set_text_contents(target, arguments[1])
    if command == "word":
        found = Atspi.Text.get_string_at_offset(target, arguments[1], Atspi.TextGranularity.WORD)
        return [found.content, found.start_offset, found.end_offset]
    raise ValueError(command)


def read(channel, _condition):
    line = channel.readline()
    if not line:
        Atspi.event_quit()
        return False
    try:
        say({"answer": obey(*json.loads(line))})
    except Exception as error:
        say({"answer": None, "error": repr(error)})
    return True


# What a screen reader does when the user turns it on.
session = Gio.bus_get_sync(Gio.BusType.SESSION)
session.call_sync(
    "org.a11y.Bus", "/org/a11y/bus", "org.freedesktop.DBus.Properties", "Set",
    GLib.Variant("(ssv)", ("org.a11y.Status", "IsEnabled", GLib.Variant("b", True))), None, Gio.DBusCallFlags.NONE, -1, None,
)
Atspi.init()
listener = Atspi.EventListener.new(hear)
for event in EVENTS:
    listener.register(event)
GLib.io_add_watch(sys.stdin, GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP, read)
say({"event": ["ready"]})
Atspi.event_main()
