//! A text field of the chat: the message box, a question's own answer, the search of earlier chats and a chat's new name. The words are an
//! ordinary text element, so it grows with them; the caret and the selection are drawn from that element's layout.

use std::cell::{Cell, RefCell};
use std::ops::Range;
use std::rc::Rc;
use std::time::{Duration, Instant};

use gpui::{Bounds, ClipboardItem, Context, ElementInputHandler, EntityInputHandler, FocusHandle, Keystroke, MouseButton, MouseDownEvent, Pixels, Point, ScrollHandle, SharedString, StyledText, TextLayout, TextRun, UTF16Selection, UnderlineStyle, Window, canvas, div, fill, point, prelude::*, px, size};

use super::Chat;
use super::ink::wash;
use crate::input_box::{InputBox, Motion};
use crate::keybindings::{OS, Os};
use crate::workbench::input_box_view::{chars_to_utf16, utf16_to_chars};
use crate::workbench::text_selection::{closest_index, text_rows};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum FieldId {
    Message,
    Answer,
    Search,
    Title,
}

pub struct Field {
    pub input: InputBox,
    pub focus: FocusHandle,
    /// The words an input method is still composing, in chars.
    marked: Option<Range<usize>>,
    selecting: bool,
    /// The caret is at the start of a wrapped row, not at the end of the one before, which is the same place in the text.
    row_start: bool,
    moved: Instant,
    /// Scroll to the caret when it is drawn next.
    reveal: Rc<Cell<bool>>,
    layout: Rc<RefCell<Option<TextLayout>>>,
    scroll: ScrollHandle,
}

impl Field {
    pub fn new(cx: &mut Context<Chat>) -> Field {
        Field {
            input: InputBox::default(),
            focus: cx.focus_handle().tab_index(0).tab_stop(true),
            marked: None,
            selecting: false,
            row_start: false,
            moved: Instant::now(),
            reveal: Rc::default(),
            layout: Rc::default(),
            scroll: ScrollHandle::new(),
        }
    }

    fn byte(&self, chars: usize) -> usize {
        self.input.value.char_indices().nth(chars).map_or(self.input.value.len(), |(byte, _)| byte)
    }

    fn chars(&self, byte: usize) -> usize {
        self.input.value.char_indices().take_while(|(at, _)| *at < byte).count()
    }

    /// The text before the caret.
    pub fn before(&self) -> &str {
        &self.input.value[..self.byte(self.input.selection.1)]
    }

    /// The char at a point of the window, and whether the caret there starts its row.
    fn at(&self, position: Point<Pixels>) -> (usize, bool) {
        let layout = self.layout.borrow();
        let Some(layout) = layout.as_ref().filter(|_| !self.input.value.is_empty()) else { return (0, false) };
        let byte = closest_index(layout, position).min(self.input.value.len());
        let byte = self.input.value.floor_char_boundary(byte);
        let start = layout.position_for_index(byte).is_some_and(|at| at.y + layout.line_height() <= position.y && position.y < layout.bounds().bottom());
        (self.chars(byte), start)
    }

    /// The caret's place in the window.
    fn caret(&self) -> Option<Point<Pixels>> {
        caret_point(self.layout.borrow().as_ref()?, if self.input.value.is_empty() { 0 } else { self.byte(self.input.selection.1) }, self.row_start)
    }

    fn select_to(&mut self, (at, row_start): (usize, bool), extend: bool) {
        self.input.selection = (if extend { self.input.selection.0 } else { at }, at);
        self.input.push_undo_stop();
        self.row_start = row_start;
    }

    /// The caret keys and deletes; false when the key is none of them.
    pub fn key(&mut self, key: &Keystroke) -> bool {
        let held = key.modifiers;
        let mac = OS == Os::Macintosh;
        if (if mac { held.control } else { held.alt || held.platform }) || held.function {
            return false;
        }
        let (word, line) = if mac { (held.alt, held.platform) } else { (held.control, false) };
        let extend = held.shift;
        let across = |back: bool| match (back, word, line) {
            (true, _, true) => Motion::Home,
            (false, _, true) => Motion::End,
            (true, true, _) => Motion::WordLeft,
            (false, true, _) => Motion::WordRight,
            (true, ..) => Motion::Left,
            (false, ..) => Motion::Right,
        };
        let was_start = std::mem::take(&mut self.row_start);
        match key.key.as_str() {
            "home" if word => self.input.move_caret(Motion::ValueStart, extend),
            "end" if word => self.input.move_caret(Motion::ValueEnd, extend),
            "up" if line => self.input.move_caret(Motion::ValueStart, extend),
            "down" if line => self.input.move_caret(Motion::ValueEnd, extend),
            edge @ ("home" | "end" | "up" | "down") => {
                self.row_start = was_start;
                let Some(caret) = self.caret() else { return false };
                let (height, bounds) = {
                    let layout = self.layout.borrow();
                    let layout = layout.as_ref().expect("the caret has one");
                    (layout.line_height(), layout.bounds())
                };
                let middle = caret.y + height / 2.;
                let to = match edge {
                    "home" => self.at(point(bounds.left() - px(1.), middle)),
                    "end" => (self.at(point(bounds.right() + px(9999.), middle)).0, false),
                    "up" if caret.y <= bounds.top() + px(1.) => (0, false),
                    "up" => self.at(point(caret.x, middle - height)),
                    _ if middle + height > bounds.bottom() => (self.input.len(), false),
                    _ => self.at(point(caret.x, middle + height)),
                };
                self.select_to(to, extend);
            }
            "left" => self.input.move_caret(across(true), extend),
            "right" => self.input.move_caret(across(false), extend),
            "backspace" => self.input.delete(across(true)),
            "delete" => self.input.delete(across(false)),
            _ => {
                self.row_start = was_start;
                return false;
            }
        }
        true
    }

    pub fn composing(&self) -> bool {
        self.marked.is_some()
    }

    pub fn touched(&mut self, now: Instant) {
        self.moved = now;
        self.reveal.set(true);
    }

    pub fn set(&mut self, text: String) {
        self.input.push_undo_stop();
        self.input.select_all();
        self.input.insert(None, &text);
        self.input.push_undo_stop();
        self.marked = None;
        self.row_start = false;
        self.reveal.set(true);
    }

    pub fn clear(&mut self) {
        self.input = InputBox::default();
        self.marked = None;
        self.row_start = false;
        self.scroll.set_offset(Point::default());
    }
}

/// A wrap is the end of its row, or with `row_start` the start of the next one.
fn caret_point(layout: &TextLayout, byte: usize, row_start: bool) -> Option<Point<Pixels>> {
    let at = layout.position_for_index(byte)?;
    if row_start {
        let text = layout.text();
        let next = text[byte..].chars().next().filter(|c| *c != '\n').map(|c| byte + c.len_utf8());
        if let Some(next) = next.and_then(|next| layout.position_for_index(next))
            && next.y > at.y
        {
            return Some(point(layout.bounds().left(), next.y));
        }
    }
    Some(at)
}

impl Chat {
    pub fn field(&self, id: FieldId) -> &Field {
        match id {
            FieldId::Message => &self.message,
            FieldId::Answer => &self.answer,
            FieldId::Search => &self.search,
            FieldId::Title => &self.title,
        }
    }

    pub fn field_mut(&mut self, id: FieldId) -> &mut Field {
        match id {
            FieldId::Message => &mut self.message,
            FieldId::Answer => &mut self.answer,
            FieldId::Search => &mut self.search,
            FieldId::Title => &mut self.title,
        }
    }

    pub fn focused_field(&self, window: &Window) -> Option<FieldId> {
        [FieldId::Message, FieldId::Answer, FieldId::Search, FieldId::Title].into_iter().find(|id| self.field(*id).focus.is_focused(window))
    }

    /// Runs `edit` on a field; what hangs on its text follows.
    pub fn edit_field(&mut self, id: FieldId, cx: &mut Context<Self>, edit: impl FnOnce(&mut Field)) {
        let now = cx.background_executor().now();
        let field = self.field_mut(id);
        let before = field.input.value.clone();
        edit(field);
        field.touched(now);
        let changed = field.input.value != before;
        self.field_edited(id, changed, cx);
        cx.notify();
    }

    fn field_mouse_down(&mut self, id: FieldId, event: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        window.focus(&self.field(id).focus.clone(), cx);
        let at = self.field(id).at(event.position);
        let (clicks, extend) = (event.click_count, event.modifiers.shift);
        self.edit_field(id, cx, |field| {
            field.selecting = true;
            match clicks {
                1 => field.select_to(at, extend),
                2 => field.input.select_word_at(at.0),
                _ => field.input.select_all(),
            }
        });
    }

    /// The words of a field with its caret, selection and `hint`. The box around it is the caller's.
    pub fn draw_field(&self, id: FieldId, hint: SharedString, max_height: f32, window: &Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let field = self.field(id);
        let focused = field.focus.is_focused(window) && window.is_window_active();
        let empty = field.input.value.is_empty();
        let shown: SharedString = if empty { hint.clone() } else { field.input.value.clone().into() };
        let run = |len: usize| TextRun { len, font: self.ink.sans(gpui::FontWeight::NORMAL), color: if empty { self.ink.faint } else { self.ink.text }.into(), background_color: None, underline: None, strikethrough: None };
        let mut runs = vec![run(shown.len())];
        if let Some(marked) = field.marked.clone().filter(|_| !empty) {
            let marked = field.byte(marked.start)..field.byte(marked.end);
            let line = UnderlineStyle { thickness: px(1.), color: Some(self.ink.text.into()), wavy: false };
            runs = vec![run(marked.start), TextRun { underline: Some(line), ..run(marked.len()) }, run(shown.len() - marked.end)];
            runs.retain(|run| run.len > 0);
        }
        let text = StyledText::new(shown).with_runs(runs);
        let layout = text.layout().clone();
        *field.layout.borrow_mut() = Some(layout.clone());
        let selected = field.input.selected_range();
        let selection = (!empty && !selected.is_empty()).then(|| field.byte(selected.start)..field.byte(selected.end));
        let since = cx.background_executor().now().saturating_duration_since(field.moved);
        let caret = (focused && selection.is_none() && (since.as_millis() / 500) % 2 == 0).then(|| (if empty { 0 } else { field.byte(field.input.selection.1) }, field.row_start));
        let at = (if empty { 0 } else { field.byte(field.input.selection.1) }, field.row_start);
        let (reveal, scroll, behind, ember) = (field.reveal.clone(), field.scroll.clone(), layout.clone(), self.ink.ember);
        let (focus, chat) = (field.focus.clone(), cx.entity());
        let view = cx.entity_id();
        div()
            .id(("chat-field", id as usize))
            .role(if id == FieldId::Message { gpui::Role::MultilineTextInput } else { gpui::Role::TextInput })
            .aria_label(match id {
                FieldId::Message => "Message PiPilot",
                FieldId::Answer => "Your answer",
                FieldId::Search => "Search chats",
                FieldId::Title => "Name of the chat",
            })
            .aria_value(field.input.value.clone())
            .aria_placeholder(hint)
            .track_focus(&field.focus)
            .w_full()
            .min_w_0()
            .max_h(px(max_height))
            .overflow_y_scroll()
            .track_scroll(&field.scroll)
            .cursor_text()
            .on_key_down(cx.listener(move |chat, event: &gpui::KeyDownEvent, window, cx| chat.field_key(id, &event.keystroke, window, cx)))
            .on_mouse_down(MouseButton::Left, cx.listener(move |chat, event, window, cx| {
                cx.stop_propagation();
                chat.field_mouse_down(id, event, window, cx);
            }))
            .on_mouse_move(cx.listener(move |chat, event: &gpui::MouseMoveEvent, _, cx| {
                if chat.field(id).selecting && event.pressed_button == Some(MouseButton::Left) {
                    let at = chat.field(id).at(event.position);
                    chat.edit_field(id, cx, |field| field.select_to(at, true));
                }
            }))
            .on_mouse_up(MouseButton::Left, cx.listener(move |chat, _, _, _| chat.field_mut(id).selecting = false))
            .on_mouse_up_out(MouseButton::Left, cx.listener(move |chat, _, _, _| chat.field_mut(id).selecting = false))
            .child(
                div()
                    .relative()
                    .w_full()
                    .child(
                        canvas(|_, _, _| (), move |_, _, window, _| {
                            for row in selection.iter().flat_map(|range| text_rows(&behind, range.clone())) {
                                window.paint_quad(fill(row, wash(0.32)));
                            }
                        })
                        .absolute()
                        .inset_0(),
                    )
                    .child(text)
                    .child(
                        canvas(
                            |_, _, _| (),
                            move |bounds, _, window, cx| {
                                let height = layout.line_height();
                                if let Some(place) = caret.and_then(|(byte, row_start)| caret_point(&layout, byte, row_start)) {
                                    let tall = (height * 0.78).round();
                                    window.paint_quad(fill(Bounds::new(point(place.x, place.y + (height - tall) / 2.), size(px(2.), tall)), ember));
                                }
                                // The caret stays in view as the text grows past the box.
                                if reveal.take()
                                    && let Some(place) = caret_point(&layout, at.0, at.1)
                                {
                                    let shown = scroll.bounds();
                                    let over = (place.y + height - shown.bottom()).max(px(0.)) - (shown.top() - place.y).max(px(0.));
                                    if over != px(0.) && shown.size.height > px(0.) {
                                        let offset = scroll.offset();
                                        scroll.set_offset(point(offset.x, offset.y - over));
                                        cx.defer(move |cx| cx.notify(view));
                                    }
                                }
                                window.handle_input(&focus, ElementInputHandler::new(bounds, chat), cx);
                            },
                        )
                        .absolute()
                        .inset_0(),
                    ),
            )
    }

    /// Undo, Redo, Select All, Cut, Copy and Paste, from their commands: in the field with the keyboard, else on the text
    /// selected in the conversation.
    pub fn edit_command(&mut self, command: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(id) = self.focused_field(window) else {
            match command {
                "copy" => {
                    let text = self.selection.text();
                    if !text.is_empty() {
                        cx.write_to_clipboard(ClipboardItem::new_string(text));
                    }
                }
                // The words are meant for the message box: nothing else here takes text.
                "paste" => {
                    window.focus(&self.message.focus.clone(), cx);
                    self.paste(FieldId::Message, cx);
                }
                _ => {}
            }
            return;
        };
        match command {
            "undo" | "redo" => self.edit_field(id, cx, |field| field.input.undo(command == "redo")),
            "selectAll" => self.edit_field(id, cx, |field| field.input.select_all()),
            "copy" | "cut" => {
                let text = self.field(id).input.selected_text();
                if text.is_empty() {
                    // The selection in the conversation is the only one there is.
                    let text = self.selection.text();
                    if command == "copy" && !text.is_empty() {
                        cx.write_to_clipboard(ClipboardItem::new_string(text));
                    }
                    return;
                }
                cx.write_to_clipboard(ClipboardItem::new_string(text));
                if command == "cut" {
                    self.edit_field(id, cx, |field| field.input.insert(None, ""));
                }
            }
            "paste" => self.paste(id, cx),
            _ => {}
        }
    }

    fn paste(&mut self, id: FieldId, cx: &mut Context<Self>) {
        let Some(item) = cx.read_from_clipboard() else { return };
        if id == FieldId::Message && self.take_images(&item, cx) {
            return;
        }
        let text = item.text().unwrap_or_default().replace("\r\n", "\n").replace('\r', "\n");
        let text = if id == FieldId::Message { text } else { text.replace('\n', " ") };
        self.edit_field(id, cx, |field| {
            field.input.push_undo_stop();
            field.input.insert(None, &text);
            field.input.push_undo_stop();
        });
    }

    /// The caret blinks while a field has the keyboard.
    pub fn blink(&mut self, window: &Window, cx: &mut Context<Self>) {
        let focused = self.focused_field(window).is_some() && window.is_window_active();
        if !focused {
            self.blinking = None;
        } else if self.blinking.is_none() {
            self.blinking = Some(cx.spawn(async move |chat, cx| {
                loop {
                    cx.background_executor().timer(Duration::from_millis(500)).await;
                    if chat.update(cx, |_, cx| cx.notify()).is_err() {
                        return;
                    }
                }
            }));
        }
    }
}

impl EntityInputHandler for Chat {
    fn text_for_range(&mut self, range: Range<usize>, adjusted: &mut Option<Range<usize>>, window: &mut Window, _: &mut Context<Self>) -> Option<String> {
        let units: Vec<u16> = self.field(self.focused_field(window)?).input.value.encode_utf16().collect();
        let range = range.start.min(units.len())..range.end.min(units.len());
        *adjusted = Some(range.clone());
        Some(String::from_utf16_lossy(&units[range]))
    }

    fn selected_text_range(&mut self, _: bool, window: &mut Window, _: &mut Context<Self>) -> Option<UTF16Selection> {
        let input = &self.field(self.focused_field(window)?).input;
        let (anchor, head) = (chars_to_utf16(&input.value, input.selection.0), chars_to_utf16(&input.value, input.selection.1));
        Some(UTF16Selection { range: anchor.min(head)..anchor.max(head), reversed: head < anchor })
    }

    fn marked_text_range(&self, window: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        let field = self.field(self.focused_field(window)?);
        let marked = field.marked.clone()?;
        Some(chars_to_utf16(&field.input.value, marked.start)..chars_to_utf16(&field.input.value, marked.end))
    }

    fn unmark_text(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(id) = self.focused_field(window) {
            self.field_mut(id).marked = None;
            cx.notify();
        }
    }

    fn replace_text_in_range(&mut self, range: Option<Range<usize>>, text: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.replace(range, text, None, false, window, cx);
    }

    fn replace_and_mark_text_in_range(&mut self, range: Option<Range<usize>>, text: &str, selected: Option<Range<usize>>, window: &mut Window, cx: &mut Context<Self>) {
        self.replace(range, text, selected, true, window, cx);
    }

    fn bounds_for_range(&mut self, range: Range<usize>, _: Bounds<Pixels>, window: &mut Window, _: &mut Context<Self>) -> Option<Bounds<Pixels>> {
        let field = self.field(self.focused_field(window)?);
        let layout = field.layout.borrow();
        let layout = layout.as_ref()?;
        let byte = field.byte(utf16_to_chars(&field.input.value, range.start));
        Some(Bounds::new(caret_point(layout, byte, false)?, size(px(1.), layout.line_height())))
    }

    fn character_index_for_point(&mut self, at: Point<Pixels>, window: &mut Window, _: &mut Context<Self>) -> Option<usize> {
        let field = self.field(self.focused_field(window)?);
        Some(chars_to_utf16(&field.input.value, field.at(at).0))
    }
}

impl Chat {
    fn replace(&mut self, range: Option<Range<usize>>, text: &str, selected: Option<Range<usize>>, mark: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(id) = self.focused_field(window) else { return };
        let field = self.field(id);
        let range = range.map(|range| utf16_to_chars(&field.input.value, range.start)..utf16_to_chars(&field.input.value, range.end)).or(field.marked.clone());
        let start = range.as_ref().map_or(field.input.selected_range().start, |range| range.start);
        self.edit_field(id, cx, |field| {
            field.input.insert(range, text);
            field.marked = (mark && !text.is_empty()).then(|| start..start + text.chars().count());
            field.row_start = false;
            if let Some(selected) = selected.filter(|_| mark) {
                field.input.select(start + utf16_to_chars(text, selected.start), start + utf16_to_chars(text, selected.end));
            }
        });
    }
}
