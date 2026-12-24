//! Connects each seat's `zwp_text_input_v3` to the composition state machine in `ime`.

use wayland_client::protocol::wl_surface::WlSurface;
use wayland_client::{Connection, Dispatch, QueueHandle, delegate_noop};
use wayland_protocols::wp::text_input::zv3::client::{
    zwp_text_input_manager_v3::ZwpTextInputManagerV3,
    zwp_text_input_v3::{self, ContentHint, ContentPurpose, ZwpTextInputV3},
};

use crate::app::AppHost;
use crate::ime::{Composer, Field, Request};
use crate::seat::SeatId;

pub(crate) struct TextInput {
    proxy: ZwpTextInputV3,
    pub composer: Composer,
}

impl TextInput {
    pub fn new(proxy: ZwpTextInputV3) -> Self {
        Self { proxy, composer: Composer::default() }
    }

    pub fn focus(&mut self, field: Option<Field>) {
        for request in self.composer.focus(field) {
            match request {
                Request::Enable { stream } => {
                    let purpose = if stream { ContentPurpose::Terminal } else { ContentPurpose::Normal };
                    self.proxy.enable();
                    self.proxy.set_content_type(ContentHint::None, purpose);
                }
                Request::Disable => self.proxy.disable(),
                Request::Caret([x, y, width, height]) => self.proxy.set_cursor_rectangle(x, y, width, height),
                Request::Commit => self.proxy.commit(),
            }
        }
    }
}

impl Drop for TextInput {
    fn drop(&mut self) {
        self.proxy.destroy();
    }
}

impl Dispatch<ZwpTextInputV3, SeatId> for AppHost {
    fn event(
        host: &mut Self, _: &ZwpTextInputV3, event: zwp_text_input_v3::Event, &id: &SeatId, _: &Connection, _: &QueueHandle<Self>,
    ) {
        use zwp_text_input_v3::Event;
        let entered = |surface: &WlSurface| host.target(surface).map(|target| target.window);
        let entered = match &event {
            Event::Enter { surface } => entered(surface),
            _ => None,
        };
        let field = entered.and_then(|window| host.field(window));
        let Some((input, merger)) = host.seats.text_input(id) else { return };
        match event {
            Event::Enter { .. } => {
                if let Some(window) = entered {
                    input.composer.enter(window);
                    input.focus(field);
                }
            }
            Event::Leave { .. } => {
                let window = input.composer.window();
                if let (Some(window), Some(edit)) = (window, input.composer.leave()) {
                    crate::seat::send_edit(merger, window, edit);
                }
            }
            Event::PreeditString { text, cursor_begin, .. } => input.composer.preedit(text, cursor_begin),
            Event::CommitString { text } => input.composer.commit(text),
            Event::Done { serial } => {
                let Some(window) = input.composer.window() else { return };
                for edit in input.composer.done(serial) {
                    crate::seat::send_edit(merger, window, edit);
                }
            }
            // We never describe the text around the caret, so nothing may be deleted there.
            _ => {}
        }
    }
}

delegate_noop!(AppHost: ignore ZwpTextInputManagerV3);
