//! Around the conversation: the start screen, what waits above the message box, the box itself, its menus, the history.

use std::rc::Rc;

use gpui::{Anchor, AnyElement, Context, Div, ExternalPaths, FontWeight, MouseButton, SharedString, Stateful, Window, anchored, deferred, div, list, prelude::*, px, relative};
use serde_json::{Value, json};

use crate::workbench::editor_groups::DraggedTab;
use crate::workbench::explorer_actions::DraggedItems;
use super::field::FieldId;
use super::ink::{DISPLAY, Logo, icon, logo, ring, wash};
use super::markdown::Text;
use super::story::{AskKind, Mode, Status};
use super::thread::MEASURE;
use super::tools::{base, plural};
use super::{Act, Asks, Chat, Menu, MenuKind, Row, Session, now};

fn act(act: impl Fn(&mut Chat, &mut Window, &mut Context<Chat>) + 'static) -> Act {
    Rc::new(act)
}

fn row(glyph: &'static str, label: impl Into<SharedString>, hint: impl Into<SharedString>, current: bool, act: Act) -> Row {
    Row { glyph, label: label.into(), hint: hint.into(), current, act }
}

/// A tier's name, what it is for and its icon.
fn tier(id: &str) -> (SharedString, &'static str, &'static str) {
    match id {
        "nitro" => ("Nitro".into(), "Quick, with an eye for design", "bolt"),
        "pilot" => ("Pilot".into(), "Smartest, for hard work", "spark"),
        "lite" => ("Lite".into(), "Fast, for small changes", "cloud"),
        other => (other.to_owned().into(), "", "spark"),
    }
}

/// A mode's icon, what it does and what to write in it.
fn mode_words(mode: Mode) -> (&'static str, &'static str, &'static str) {
    match mode {
        Mode::Agent => ("infinity", "Builds, edits and tests", "Describe what to build or change"),
        Mode::Plan => ("map", "Studies the project and writes a plan first", "Describe an idea to plan"),
        Mode::Ask => ("question", "Answers questions, changes nothing", "Ask about this project"),
    }
}

fn ago(time: f64) -> String {
    let minutes = ((now() - time) / 60_000.).round() as i64;
    match minutes {
        ..1 => "now".into(),
        1..60 => format!("{minutes}m"),
        60..1440 => format!("{}h", (minutes + 30) / 60),
        1440..43_200 => format!("{}d", (minutes + 720) / 1440),
        _ => chrono::DateTime::from_timestamp_millis(time as i64).map(|time| time.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string()).unwrap_or_default(),
    }
}

/// The part of the history a chat is in.
fn day(time: f64) -> &'static str {
    let today = chrono::Local::now().date_naive();
    let days = chrono::DateTime::from_timestamp_millis(time as i64).map_or(i64::MAX, |time| (today - time.with_timezone(&chrono::Local).date_naive()).num_days());
    match days {
        ..1 => "Today",
        1 => "Yesterday",
        2..7 => "This week",
        7..30 => "This month",
        _ => "Older",
    }
}

const REVIEW: &str = "Review the uncommitted changes in this project for bugs, security problems and anything unfinished. List what you find, most serious first.";
const TEST: &str = "Write tests for the code I changed most recently, run them, and fix what fails.";
const TRY: &str = "Open the preview and test the main screen like a first-time user. Fix what is broken.";
const EXPLAIN: &str = "Explain how this project is put together and where to start.";

impl Chat {
    // ---- Menus -------------------------------------------------------------------------------------------------------

    pub(super) fn rows(&self, kind: MenuKind, query: &str) -> Vec<Row> {
        match kind {
            MenuKind::Mode => Mode::ALL.into_iter().map(|mode| row(mode_words(mode).0, mode.label(), mode_words(mode).1, self.mode == mode, act(move |chat, _, cx| chat.set_mode(mode, cx)))).collect(),
            MenuKind::Tier => {
                let free = row("globe", "Free AI", "Duck.ai in the browser", self.free_ai, act(|chat, _, cx| {
                    chat.free_ai = true;
                    cx.notify();
                }));
                self
                .facts
                .tiers
                .iter()
                .map(|id| {
                    let (label, hint, glyph) = tier(id);
                    let chosen = id.clone();
                    row(glyph, label, hint, !self.free_ai && self.facts.model.is_none() && self.facts.tier == *id, act(move |chat, _, cx| {
                        chat.free_ai = false;
                        chat.facts.model = None;
                        chat.facts.tier = chosen.clone();
                        chat.post(json!({ "type": "tier", "value": chosen }), cx);
                    }))
                })
                .chain([free])
                .chain(self.facts.models.iter().map(|(id, label, hint)| {
                    let chosen = id.clone();
                    row("spark", label.clone(), hint.clone(), !self.free_ai && self.facts.model.as_ref() == Some(id), act(move |chat, _, cx| {
                        chat.free_ai = false;
                        chat.facts.model = Some(chosen.clone());
                        chat.post(json!({ "type": "model", "id": chosen }), cx);
                    }))
                }))
                .chain([row("plus", "Add a model", "Free ones, your own key, Ollama", false, act(|chat, _, cx| chat.command("pipilot.models", cx)))])
                .collect()
            }
            MenuKind::Auto => vec![
                row("shield", "Ask first", "You approve each edit and command", !self.facts.runs_freely, act(|chat, _, cx| chat.post(json!({ "type": "autoApprove", "value": false }), cx))),
                row("bolt", "Run freely", "PiPilot works without stopping to ask", self.facts.runs_freely, act(|chat, _, cx| chat.post(json!({ "type": "autoApprove", "value": true }), cx))),
            ],
            MenuKind::Add => {
                let on = self.facts.computer;
                let mut rows = vec![
                    row("clip", "Image, PDF or document", "Or drop one here", false, act(|chat, _, cx| chat.post(json!({ "type": "pickImages" }), cx))),
                    row("at", "File or folder", "Or type @", false, act(|chat, _, cx| chat.edit_field(FieldId::Message, cx, |field| {
                        let gap = field.before().chars().next_back().is_some_and(|c| !c.is_whitespace());
                        field.input.insert(None, if gap { " @" } else { "@" });
                    }))),
                    row("code", "Selected code", "", false, act(|chat, _, cx| chat.post(json!({ "type": "addSelection" }), cx))),
                    row("phone", "Open a preview", "", false, act(|chat, _, cx| chat.command("pipilot.preview", cx))),
                    row("spark", "Open Free AI", "Duck.ai, in the browser", false, act(|chat, _, cx| chat.command("pipilot.freeAi", cx))),
                    row("computer", "Computer use", if on { "On: click to turn off" } else { "Off: let PiPilot use other apps" }, on, act(move |chat, _, cx| chat.post(json!({ "type": "computerUse", "value": !on }), cx))),
                ];
                if self.can_go_to_cloud() {
                    rows.push(row("cloud", "Continue in the cloud", "Close your laptop", false, act(|chat, _, cx| chat.go_to_cloud(cx))));
                }
                rows
            }
            MenuKind::Commands => {
                fn clear(chat: &mut Chat, cx: &mut Context<Chat>) {
                    chat.set_message(String::new(), cx);
                }
                let command = |name: &'static str| act(move |chat, _, cx| {
                    clear(chat, cx);
                    chat.command(name, cx);
                });
                let mode = |mode| act(move |chat, _, cx| {
                    clear(chat, cx);
                    chat.set_mode(mode, cx);
                });
                let words = |words: &'static str| act(move |chat, _, cx| chat.set_message(words.to_owned(), cx));
                let mut rows = vec![
                    row("plus", "/new", "Start a new chat", false, command("pipilot.newChat")),
                    row("map", "/plan", "Plan before building", false, mode(Mode::Plan)),
                    row("question", "/ask", "Ask without changing anything", false, mode(Mode::Ask)),
                    row("search", "/review", "Review my changes for bugs", false, words(REVIEW)),
                    row("check", "/test", "Write and run tests", false, words(TEST)),
                    row("phone", "/preview", "Open the app in a tab", false, command("pipilot.preview")),
                    row("clock", "/history", "Earlier chats", false, act(|chat, _, cx| {
                        clear(chat, cx);
                        chat.post(json!({ "type": "sessions" }), cx);
                        chat.show_history(cx);
                    })),
                    if self.tab { row("side", "/side", "Move the chat to the side panel", false, command("pipilot.openInSide")) } else { row("tab", "/tab", "Open the chat as an editor tab", false, command("pipilot.openInTab")) },
                ];
                if self.can_go_to_cloud() {
                    rows.insert(5, row("cloud", "/cloud", "Continue in the cloud", false, act(|chat, _, cx| {
                        clear(chat, cx);
                        chat.go_to_cloud(cx);
                    })));
                }
                rows.extend(self.facts.skills.iter().map(|(name, description)| {
                    let words = format!("/{name} ");
                    row("spark", format!("/{name}"), description.clone(), false, act(move |chat, _, cx| chat.set_message(words.clone(), cx)))
                }));
                let query = query.to_lowercase();
                rows.retain(|row| row.label[1..].to_lowercase().contains(&query));
                rows.truncate(10);
                rows
            }
            MenuKind::Files => Vec::new(),
        }
    }

    pub(super) fn can_go_to_cloud(&self) -> bool {
        self.facts.cloud && self.facts.run.is_none() && self.facts.always.is_none()
    }

    fn open_menu(&mut self, kind: MenuKind, rows: Vec<Row>, cx: &mut Context<Self>) {
        self.scrolls.remove("menu");
        self.menu = (!rows.is_empty()).then(|| Menu { kind, picked: rows.iter().position(|row| row.current).unwrap_or(0), rows });
        cx.notify();
    }

    fn toggle_menu(&mut self, kind: MenuKind, window: &mut Window, cx: &mut Context<Self>) {
        // The arrow keys and Enter pick from the message box.
        window.focus(&self.message.focus.clone(), cx);
        let closed = self.just_closed.take() == Some(kind);
        if closed || self.menu.as_ref().is_some_and(|menu| menu.kind == kind) {
            self.menu = None;
            cx.notify();
            return;
        }
        self.open_menu(kind, self.rows(kind, ""), cx);
    }

    /// The `@word` or `/word` before the caret.
    fn typing(&self) -> Option<(MenuKind, String)> {
        let before = self.message.before();
        if let Some(word) = before.strip_prefix('/') {
            return word.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_').then(|| (MenuKind::Commands, word.to_owned()));
        }
        let word = before.rsplit(char::is_whitespace).next()?.strip_prefix('@')?;
        word.chars().all(|c| c.is_alphanumeric() || "./-_".contains(c)).then(|| (MenuKind::Files, word.to_owned()))
    }

    pub(super) fn suggest(&mut self, cx: &mut Context<Self>) {
        match self.typing() {
            Some((MenuKind::Commands, word)) => self.open_menu(MenuKind::Commands, self.rows(MenuKind::Commands, &word), cx),
            Some((_, word)) => {
                if self.menu.as_ref().is_some_and(|menu| menu.kind != MenuKind::Files) {
                    self.menu = None;
                }
                self.post(json!({ "type": "files", "query": word }), cx);
            }
            None => self.menu = None,
        }
    }

    pub(super) fn offer_files(&mut self, message: &Value) {
        let Some((MenuKind::Files, word)) = self.typing().filter(|(_, word)| message["query"] == word.as_str()) else { return };
        let rows: Vec<Row> = super::list_of(&message["files"])
            .filter_map(Value::as_str)
            .map(|file| {
                let (chosen, length) = (format!("@{file} "), word.chars().count() + 1);
                let folder = file.trim_end_matches('/').rsplit_once('/').map(|(folder, _)| folder.to_owned()).unwrap_or_default();
                row(if file.ends_with('/') { "folder" } else { "file" }, base(file).to_owned(), folder, false, act(move |chat, _, cx| {
                    let end = chat.message.input.selection.1;
                    chat.edit_field(FieldId::Message, cx, |field| field.input.insert(Some(end.saturating_sub(length)..end), &chosen));
                    chat.menu = None;
                }))
            })
            .collect();
        self.menu = (!rows.is_empty()).then_some(Menu { kind: MenuKind::Files, rows, picked: 0 });
    }

    /// The open menu when it is `kind`, above the element it is a child of.
    fn menu(&mut self, kind: &[MenuKind], wide: bool, cx: &mut Context<Self>) -> Option<AnyElement> {
        let menu = self.menu.as_ref().filter(|menu| kind.contains(&menu.kind))?;
        let (kind, picked) = (menu.kind, menu.picked);
        let mut rows = div().flex().flex_col();
        for (index, entry) in menu.rows.iter().enumerate() {
            let (faint, ember) = (self.ink.faint, self.ink.ember);
            rows = rows.child(
                div()
                    .id(("menu-row", index))
                    .role(gpui::Role::MenuItem)
                    .aria_label(entry.label.clone())
                    .aria_selected(index == picked)
                    .flex()
                    .items_center()
                    .gap(px(11.))
                    .px(px(10.))
                    .py(px(7.))
                    .rounded(px(10.))
                    .cursor_pointer()
                    .when(index == picked, |row| row.bg(wash(0.16)))
                    .on_mouse_move(cx.listener(move |chat, _, _, cx| {
                        if let Some(menu) = chat.menu.as_mut().filter(|menu| menu.picked != index) {
                            menu.picked = index;
                            cx.notify();
                        }
                    }))
                    // On the press, which leaves the keyboard in the message box.
                    .on_mouse_down(MouseButton::Left, cx.listener(move |chat, _, window, cx| {
                        cx.stop_propagation();
                        window.prevent_default();
                        if let Some(menu) = chat.menu.take() {
                            (menu.rows[index].act.clone())(chat, window, cx);
                            chat.focus_soon |= !chat.history;
                            cx.notify();
                        }
                    }))
                    .child(icon(entry.glyph, 16., ember))
                    .child(div().flex_none().font_weight(FontWeight::SEMIBOLD).child(entry.label.clone()))
                    .child(div().flex_1().min_w_0().truncate().text_size(px(14.)).text_color(faint).child(entry.hint.clone()))
                    .children(entry.current.then(|| icon("check", 15., ember))),
            );
        }
        let heading = match kind {
            MenuKind::Commands => Some("Commands"),
            MenuKind::Files => Some("Files and folders"),
            _ => None,
        };
        let width = self.width.get();
        let wide = wide.then(|| (width - px(28.)).min(px(MEASURE - 28.)));
        let handle = self.scrolls.entry("menu".into()).or_default().clone();
        let card = div()
            .id("menu")
            .role(gpui::Role::Menu)
            .occlude()
            .map(|card| match wide {
                Some(wide) => card.w(wide),
                None => card.min_w(px(300.)).max_w((width - px(24.)).max(px(280.))),
            })
            .p(px(6.))
            .rounded(px(15.))
            .bg(self.ink.menu)
            .border_1()
            .border_color(self.ink.edge)
            .shadow(self.ink.shadow())
            .font(self.ink.sans(FontWeight::NORMAL))
            .text_size(px(15.))
            .line_height(px(23.))
            .text_color(self.ink.text)
            .on_mouse_down_out(cx.listener(|chat, _, _, cx| {
                chat.just_closed = chat.menu.take().map(|menu| menu.kind);
                cx.notify();
            }))
            .children(heading.map(|heading| div().px(px(10.)).pt(px(4.)).pb(px(4.)).text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(self.ink.faint).child(heading)))
            .child(div().id("menu-rows").max_h(px(380.)).overflow_y_scroll().track_scroll(&handle).child(rows));
        Some(div().absolute().top(px(-8.)).left_0().child(deferred(anchored().anchor(Anchor::BottomLeft).snap_to_window_with_margin(px(12.)).child(card)).with_priority(1)).into_any_element())
    }

    // ---- The message box ---------------------------------------------------------------------------------------------

    fn pill(&self, id: &'static str, label: impl Into<SharedString>) -> Stateful<Div> {
        let (lift, text) = (self.ink.lift, self.ink.text);
        self.ink.button(id, label).relative().flex().flex_none().items_center().gap(px(6.)).px(px(9.)).h(px(32.)).rounded_full().text_size(px(14.)).whitespace_nowrap().text_color(self.ink.soft).hover(move |style| style.bg(lift).text_color(text))
    }

    fn composer(&mut self, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let width = self.width.get();
        let narrow = width < px(430.);
        // The labels give way before the buttons do: first what Auto says, then the mode's name, then the model's end.
        let (auto_label, mode_label) = (width >= px(500.), width >= px(415.));
        let there = self.in_cloud();
        let hint: SharedString = match (self.busy, narrow) {
            (true, _) => "Add a follow-up".into(),
            _ if there => "Message PiPilot in the cloud".into(),
            _ if self.facts.always.is_some() => "Message your agent".into(),
            (_, true) => mode_words(self.mode).2.into(),
            _ => format!("{}  ·  @ files  / commands", mode_words(self.mode).2).into(),
        };
        let focused = self.message.focus.is_focused(window);
        let (soft, faint, ember) = (self.ink.soft, self.ink.faint, self.ink.ember);
        let own = self.facts.model.as_ref().and_then(|id| self.facts.models.iter().find(|model| model.0 == *id));
        let tier_name = match own {
            _ if self.free_ai => "Free AI".into(),
            Some((_, label, _)) => label.clone().into(),
            None => tier(&self.facts.tier).0,
        };
        let free = self.facts.runs_freely;
        let menus = [MenuKind::Add, MenuKind::Mode, MenuKind::Tier, MenuKind::Auto].map(|kind| self.menu(&[kind], false, cx));
        let [add_menu, mode_menu, tier_menu, auto_menu] = menus;
        let suggestions = self.menu(&[MenuKind::Commands, MenuKind::Files], true, cx);
        let special = self.mode != Mode::Agent;
        let bar = div()
            .flex()
            .when(width < px(300.), |bar| bar.flex_wrap())
            .items_center()
            .gap(px(2.))
            .mt(px(9.))
            .child(div().relative().flex_none().children(add_menu).child(self.ink.round("add", "plus", 32., "Add context").on_click(cx.listener(|chat, _, window, cx| chat.toggle_menu(MenuKind::Add, window, cx)))))
            .child(
                self.pill("mode", format!("Mode: {}", self.mode.label()))
                    .mx(px(2.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .bg(if special { wash(0.16) } else { self.ink.lift })
                    .text_color(if special { ember } else { self.ink.text })
                    .children(mode_menu)
                    .child(icon(mode_words(self.mode).0, 16., if special { ember } else { soft }))
                    .when(mode_label, |pill| pill.child(self.mode.label()))
                    .when(!mode_label, |pill| pill.tooltip(self.ink.tip(self.mode.label())))
                    .child(icon("chevron", 12., faint))
                    .on_click(cx.listener(|chat, _, window, cx| chat.toggle_menu(MenuKind::Mode, window, cx))),
            )
            .children((!self.facts.tiers.is_empty() && !there).then(|| {
                self.pill("tier", format!("Model: {tier_name}")).flex_shrink_1().min_w_0().children(tier_menu).tooltip(self.ink.tip(format!("Model: {tier_name}"))).child(div().min_w_0().max_w(px(220.)).truncate().child(tier_name.clone())).child(icon("chevron", 12., faint)).on_click(cx.listener(|chat, _, window, cx| chat.toggle_menu(MenuKind::Tier, window, cx)))
            }))
            // In the cloud the model is chosen when it goes there, and there is nobody to ask.
            .children((!special && !there).then(|| {
                let color = if free { ember } else { soft };
                self.pill("auto", if free { "Runs freely" } else { "Asks first" })
                    .text_color(color)
                    .tooltip(self.ink.tip(if free { "PiPilot edits and runs commands without asking" } else { "PiPilot asks before it edits or runs commands" }))
                    .children(auto_menu)
                    .child(icon(if free { "bolt" } else { "shield" }, 16., color))
                    .when(auto_label, |pill| pill.child(if free { "Runs freely" } else { "Asks first" }))
                    .on_click(cx.listener(|chat, _, window, cx| chat.toggle_menu(MenuKind::Auto, window, cx)))
            }))
            .child(
                div()
                    .flex()
                    .flex_none()
                    .items_center()
                    .gap(px(6.))
                    .ml_auto()
                    .children((crate::dictation::AVAILABLE || cfg!(test)).then(|| {
                        let on = self.listening.is_some();
                        let label = if on { "Stop listening" } else { "Speak" };
                        self.ink.round("speak", "mic", 32., label).when(on, |button| button.bg(ember).text_color(self.ink.on_ember)).on_click(cx.listener(|chat, _, window, cx| chat.dictate(window, cx)))
                    }))
                    .child(self.send_button(cx)),
            );
        let edge = self.ink.edge;
        let pictures = (!self.pictures.is_empty()).then(|| {
            div().flex().flex_wrap().gap(px(9.)).px(px(6.)).pb(px(11.)).children(self.pictures.iter().enumerate().map(|(index, picture)| {
                div()
                    .relative()
                    .child(gpui::img(picture.image.clone()).size(px(64.)).object_fit(gpui::ObjectFit::Cover).rounded(px(11.)).border_1().border_color(edge))
                    .child(
                        self.ink
                            .button(("remove-image", index), "Remove image")
                            .absolute()
                            .top(px(-6.))
                            .right(px(-6.))
                            .size(px(20.))
                            .flex()
                            .items_center()
                            .justify_center()
                            .rounded_full()
                            .bg(self.ink.text)
                            .child(icon("close", 12., self.ink.page))
                            .on_click(cx.listener(move |chat, _, _, cx| {
                                if index < chat.pictures.len() {
                                    chat.pictures.remove(index);
                                }
                                cx.notify();
                            })),
                    )
            }))
        });
        let files = (!self.files.is_empty()).then(|| {
            div().flex().flex_wrap().gap(px(7.)).px(px(6.)).pb(px(11.)).children(self.files.iter().enumerate().map(|(index, path)| {
                let name: SharedString = path.file_name().unwrap_or_default().to_string_lossy().into_owned().into();
                div()
                    .flex()
                    .items_center()
                    .gap(px(7.))
                    .h(px(32.))
                    .max_w(px(240.))
                    .pl(px(10.))
                    .pr(px(5.))
                    .rounded(px(10.))
                    .bg(self.ink.lift)
                    .text_size(px(13.))
                    .text_color(self.ink.text)
                    .child(icon("clip", 14., soft))
                    .child(div().min_w_0().truncate().child(name.clone()))
                    .child(
                        self.ink
                            .button(("remove-file", index), format!("Remove {name}"))
                            .flex_none()
                            .size(px(22.))
                            .flex()
                            .items_center()
                            .justify_center()
                            .rounded_full()
                            .child(icon("close", 12., faint))
                            .on_click(cx.listener(move |chat, _, _, cx| {
                                if index < chat.files.len() {
                                    chat.files.remove(index);
                                }
                                cx.notify();
                            })),
                    )
            }))
        });
        let tall = if self.roomy() && !self.story.has_turns() { 64. } else { 48. };
        let field = self.draw_field(FieldId::Message, hint, (f32::from(window.viewport_size().height) * 0.38).max(120.), window, cx);
        div()
            .id("composer")
            .debug_selector(|| "composer".into())
            .relative()
            .cursor_text()
            .on_mouse_down(MouseButton::Left, cx.listener(|chat, _, window, cx| {
                window.focus(&chat.message.focus.clone(), cx);
                window.prevent_default();
            }))
            .bg(self.ink.raise)
            .border_1()
            .border_color(if focused { wash(0.7) } else { edge })
            .rounded(px(20.))
            .px(px(11.))
            .pt(px(13.))
            .pb(px(9.))
            .shadow(self.ink.shadow())
            .drag_over::<ExternalPaths>(move |style, _, _, _| style.border_color(ember))
            .children(suggestions)
            .children(pictures)
            .children(files)
            .child(div().min_h(px(tall)).px(px(7.)).child(field))
            .child(bar)
            .into_any_element()
    }

    fn send_button(&self, cx: &mut Context<Self>) -> Stateful<Div> {
        let (busy, written) = (self.busy, self.written());
        let stop = busy && !written;
        let label = if stop { "Stop" } else if busy { "Send next" } else { "Send" };
        let button = self.ink.button("send", label).debug_selector(|| "send".into()).flex_none().size(px(36.)).rounded_full().flex().items_center().justify_center().tooltip(self.ink.tip(label));
        if stop {
            return button.bg(self.ink.text).child(div().size(px(11.)).rounded(px(3.)).bg(self.ink.page)).on_click(cx.listener(|chat, _, _, cx| chat.post(json!({ "type": "stop" }), cx)));
        }
        if !written {
            return button.aria_disabled(true).cursor_default().bg(self.ink.lift).child(icon("up", 18., self.ink.faint));
        }
        button.bg(self.ink.flame()).hover(|style| style.opacity(0.92)).child(icon("up", 18., self.ink.on_ember)).on_click(cx.listener(|chat, _, _, cx| chat.submit(cx)))
    }

    fn foot(&self, cx: &mut Context<Self>) -> Div {
        let (faint, text) = (self.ink.faint, self.ink.text);
        let usage = &self.facts.usage;
        let count = |key: &str| usage[key].as_i64();
        // The share left, in words, and in fewer for a narrow panel.
        let left = usage.is_object().then(|| {
            let (premium, standard) = (count("premiumUsed").unwrap_or(0), count("standardUsed").unwrap_or(0));
            match (count("premiumLimit"), count("standardLimit").unwrap_or(0)) {
                (None, _) => (1., format!("{} prompts today", premium + standard), format!("{} today", premium + standard)),
                (Some(..0), _) => (1., "Unlimited prompts".to_owned(), "Unlimited".to_owned()),
                (Some(limit), _) if premium < limit => (1. - premium as f32 / limit as f32, format!("{} of {limit} premium prompts left", limit - premium), format!("{} premium left", limit - premium)),
                (_, ..0) => (1., "Premium used up, standard unlimited".to_owned(), "Unlimited standard".to_owned()),
                (_, limit) if standard < limit => (1. - standard as f32 / limit as f32, format!("{} standard prompts left", limit - standard), format!("{} left", limit - standard)),
                _ => (0., "No prompts left today".to_owned(), "None left".to_owned()),
            }
        });
        let link = |id: &'static str, label: String| self.ink.button(id, label).flex().items_center().gap(px(7.)).min_w_0().px(px(4.)).rounded(px(6.)).whitespace_nowrap().hover(move |style| style.text_color(text));
        div()
            .flex()
            .justify_between()
            .gap(px(14.))
            .px(px(5.))
            .pt(px(6.))
            .min_h(px(28.))
            .text_size(px(13.))
            .line_height(px(20.))
            .text_color(faint)
            .child(
                link("folder", format!("Folder: {}", self.facts.folder))
                    .tooltip(self.ink.tip("Open another folder"))
                    .on_click(cx.listener(|chat, _, _, cx| chat.command("workbench.action.files.openFolder", cx)))
                    .child(icon("folder", 14., faint))
                    .child(div().min_w_0().truncate().child(self.facts.folder.clone())),
            )
            .children(left.map(|(part, words, few)| {
                let shown = if self.width.get() < px(460.) { few } else { words.clone() };
                link("usage", words.clone())
                    .debug_selector(|| "usage".into())
                    .flex_none()
                    .max_w(relative(0.75))
                    .tooltip(self.ink.tip(format!("{words}. Resets at midnight UTC. See plans")))
                    .on_click(cx.listener(|chat, _, _, cx| chat.open_page("https://pipilot.dev/pricing", cx)))
                    .child(ring(part, &self.ink))
                    .child(div().min_w_0().truncate().child(shown))
                    .children(usage["plan"].as_str().map(|plan| div().flex_none().font_weight(FontWeight::SEMIBOLD).text_color(self.ink.soft).child(plan.to_owned())))
            }))
    }

    // ---- Above the message box ---------------------------------------------------------------------------------------

    fn asks(&mut self, window: &Window, cx: &mut Context<Self>) -> Option<Div> {
        if self.story.asks.is_empty() {
            return None;
        }
        let asks = std::mem::take(&mut self.story.asks);
        let mut cards = div().flex().flex_col().gap(px(8.));
        let mut answering = false;
        for (at, ask) in asks.iter().enumerate() {
            let card = div()
                .id(("ask", at))
                .role(gpui::Role::Group)
                .aria_label(ask.title.clone())
                .bg(self.ink.raise)
                .border_1()
                .border_color(wash(0.55))
                .rounded(px(16.))
                .px(px(16.))
                .py(px(14.))
                .flex()
                .flex_col()
                .gap(px(12.))
                .shadow(self.ink.shadow())
                .child(
                    div()
                        .flex()
                        .gap(px(10.))
                        .child(div().mt(px(3.)).child(icon(if matches!(ask.kind, AskKind::Permission { .. }) { "shield" } else { "question" }, 18., self.ink.ember)))
                        .child(div().min_w_0().font_weight(FontWeight::SEMIBOLD).child(ask.title.clone())),
                );
            let answer = |value: Value| {
                let id = ask.id.clone();
                cx.listener(move |chat: &mut Chat, _: &gpui::ClickEvent, _: &mut Window, cx: &mut Context<Chat>| chat.answer_ask(&id, value.clone(), cx))
            };
            cards = cards.child(match &ask.kind {
                AskKind::Permission { look, lines, text, code, once } => {
                    let always = match look.kind {
                        super::tools::Kind::Run => "Always allow commands",
                        super::tools::Kind::Edit => "Always allow edits",
                        _ => "Always allow this",
                    };
                    let row = div()
                        .flex()
                        .flex_wrap()
                        .gap(px(8.))
                        .child(self.ink.primary(("allow", at), "Allow").child("Allow").child(div().opacity(0.6).text_size(px(13.)).child("↵")).on_click(answer(json!("allow"))))
                        .children((!once).then(|| self.ink.quiet(("always", at), always).child(always).on_click(answer(json!("always")))))
                        .child(self.ink.quiet(("skip", at), "Skip").child("Skip").on_click(answer(json!("deny"))));
                    let (line, sink, color) = (self.ink.line, self.ink.sink, self.ink.text);
                    let what = if lines.is_empty() {
                        let words = match code {
                            Some(language) => self.code_lines(format!("ask-{at}"), text, Some(language), color, true),
                            None => div().text_size(px(14.)).line_height(px(21.)).child(self.marked(format!("ask-{at}"), &Text { text: text.clone(), marks: Vec::new() }, self.base(color, "\n"))),
                        };
                        self.scroller(format!("ask-box-{at}"), 230., words.px(px(14.)).py(px(11.))).bg(sink)
                    } else {
                        self.diff(format!("ask-diff-{at}"), lines, look.file.as_deref(), 120, 230.)
                    };
                    card.child(what.border_1().border_color(line).rounded(px(11.)).overflow_hidden()).child(row)
                }
                AskKind::Question { options, many, free, number, chosen } => {
                    let mut choices = div().flex().flex_col().gap(px(7.));
                    for (index, (label, description)) in options.iter().enumerate() {
                        let on = chosen.contains(&index);
                        let (ember, lift, id, only) = (self.ink.ember, self.ink.lift, ask.id.clone(), (!many).then(|| label.clone()));
                        choices = choices.child(
                            self.ink
                                .button(SharedString::from(format!("choice-{at}-{index}")), label.clone())
                                .when(*many, |choice| choice.aria_toggled(on.into()))
                                .border_color(if on { ember } else { self.ink.edge })
                                .when(on, |choice| choice.bg(lift))
                                .hover(move |style| style.border_color(ember).bg(lift))
                                .rounded(px(11.))
                                .px(px(14.))
                                .py(px(9.))
                                .child(div().font_weight(FontWeight::SEMIBOLD).child(label.clone()))
                                .children((!description.is_empty()).then(|| div().text_size(px(14.)).text_color(self.ink.soft).child(description.clone())))
                                .on_click(cx.listener(move |chat, _, _, cx| {
                                    if let Some(only) = &only {
                                        chat.answer_ask(&id, json!([only]), cx);
                                        return;
                                    }
                                    if let Some(AskKind::Question { chosen, .. }) = chat.story.asks.iter_mut().find(|ask| ask.id == id).map(|ask| &mut ask.kind) {
                                        if chosen.contains(&index) { chosen.retain(|other| *other != index) } else { chosen.push(index) }
                                        chosen.sort_unstable();
                                    }
                                    cx.notify();
                                })),
                        );
                    }
                    let first = !std::mem::replace(&mut answering, true);
                    let hint = if *number { "A number" } else if options.is_empty() { "Your answer" } else { "Something else" };
                    let own = (*free && first).then(|| {
                        let field = self.draw_field(FieldId::Answer, hint.into(), 120., window, cx);
                        let boxed = self.input_box(self.answer.focus.is_focused(window)).flex_1().child(field);
                        div().flex().gap(px(8.)).child(boxed).child(self.ink.primary(("answer", at), "Answer").child("Answer").on_click(cx.listener(|chat, _, _, cx| chat.finish_question(cx))))
                    });
                    card.when(!options.is_empty(), |card| card.child(choices)).children(own)
                }
            });
        }
        self.story.asks = asks;
        Some(cards)
    }

    fn input_box(&self, focused: bool) -> Div {
        div().min_w_0().px(px(13.)).py(px(7.)).rounded(px(10.)).bg(self.ink.sink).border_1().border_color(if focused { self.ink.ember } else { self.ink.edge })
    }

    fn tray(&self) -> Div {
        div().bg(self.ink.raise).border_1().border_color(self.ink.line).rounded(px(13.)).overflow_hidden()
    }

    fn todos(&mut self, cx: &mut Context<Self>) -> Option<Div> {
        if self.story.todos.is_empty() || (self.story.plan_finished() && !self.busy) {
            return None;
        }
        let (all, done) = (self.story.todos.len(), self.story.todos.iter().filter(|todo| todo.status == Status::Done).count());
        let current = self.story.todos.iter().find(|todo| todo.status == Status::Doing).map_or("Plan", |todo| todo.doing.as_str());
        let title = if done == all { "Plan finished".to_owned() } else { current.to_owned() };
        let open = self.todos_open;
        let head = self
            .ink
            .button("todos", format!("{title}, {done} of {all} done"))
            .aria_expanded(open)
            .flex()
            .items_center()
            .gap(px(10.))
            .px(px(13.))
            .py(px(7.))
            .on_click(cx.listener(|chat, _, _, cx| {
                chat.todos_open = !chat.todos_open;
                cx.notify();
            }))
            .child(div().flex_none().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(self.ink.ember).child(format!("{done}/{all}")))
            .child(div().flex_1().min_w_0().truncate().child(title))
            .child(icon(if open { "chevron" } else { "right" }, 14., self.ink.faint));
        let mut tray = self.tray().child(head);
        if open {
            let ink = self.ink.clone();
            let rows = div().flex().flex_col().gap(px(7.)).px(px(14.)).pt(px(2.)).pb(px(12.)).children(self.story.todos.iter().map(|todo| {
                let (edge, color) = match todo.status {
                    Status::Done => (ink.good, ink.faint),
                    Status::Doing => (ink.ember, ink.text),
                    Status::Waiting => (ink.faint, ink.soft),
                };
                let tick = div().mt(px(3.)).flex_none().size(px(17.)).rounded_full().border_2().border_color(edge).flex().items_center().justify_center();
                let tick = if todo.status == Status::Done { tick.bg(ink.good).child(icon("check", 12., ink.page)) } else { tick };
                div().flex().gap(px(10.)).text_color(color).child(tick).child(div().min_w_0().child(todo.text.clone()))
            }));
            tray = tray.child(self.scroller("todos-box", 220., rows));
        }
        Some(tray)
    }

    fn changes(&mut self, cx: &mut Context<Self>) -> Option<Div> {
        if self.facts.changed.is_empty() {
            return None;
        }
        let (lift, text, soft, faint, open) = (self.ink.lift, self.ink.text, self.ink.soft, self.ink.faint, self.changes_open);
        let small = |id: &'static str, label: &'static str, message: &'static str| {
            self.ink.button(id, label).flex_none().px(px(10.)).py(px(3.)).rounded(px(8.)).text_color(soft).hover(move |style| style.bg(lift).text_color(text)).child(label).on_click(cx.listener(move |chat, _, _, cx| {
                cx.stop_propagation();
                chat.post(json!({ "type": message }), cx);
            }))
        };
        let count = plural(self.facts.changed.len(), "file");
        let head = div()
            .flex()
            .items_center()
            .pl(px(4.))
            .pr(px(6.))
            .py(px(5.))
            .child(
                self.ink
                    .button("changes", format!("{count} changed"))
                    .aria_expanded(open)
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .items_center()
                    .gap(px(9.))
                    .px(px(8.))
                    .py(px(2.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(icon(if open { "chevron" } else { "right" }, 14., faint))
                    .child(div().min_w_0().truncate().child(format!("{count} changed")))
                    .on_click(cx.listener(|chat, _, _, cx| {
                        chat.changes_open = !chat.changes_open;
                        cx.notify();
                    })),
            )
            .child(small("undo-all", "Undo", "undoChanges"))
            .child(small("review-all", "Review", "reviewAll"))
            .child(small("keep-all", "Keep", "keepChanges").text_color(self.ink.ember).font_weight(FontWeight::SEMIBOLD));
        let mut tray = self.tray().child(head);
        if open {
            let rows = div().flex().flex_col().px(px(6.)).pb(px(7.)).children(self.facts.changed.iter().enumerate().map(|(index, file)| {
                let (review, undo) = (file.path.clone(), file.path.clone());
                let folder = file.path.rsplit_once('/').map(|(folder, _)| folder.to_owned()).unwrap_or_default();
                let note = match file.status.as_str() {
                    "A" => "new",
                    "D" => "deleted",
                    _ => "",
                };
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .pl(px(8.))
                    .rounded(px(8.))
                    .hover(move |style| style.bg(lift))
                    .child(
                        self.ink
                            .button(("review", index), format!("Review {}", file.path))
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .py(px(3.))
                            .tooltip(self.ink.tip(format!("Review {}", file.path)))
                            .child(icon("file", 14., faint))
                            .child(div().flex_none().max_w(relative(0.75)).truncate().child(base(&file.path).to_owned()))
                            .child(div().min_w_0().truncate().text_size(px(14.)).text_color(faint).child(folder))
                            .on_click(cx.listener(move |chat, _, _, cx| chat.post(json!({ "type": "reviewFile", "path": review }), cx))),
                    )
                    .child(div().flex_none().text_size(px(13.)).text_color(if note == "new" { self.ink.good } else { self.ink.bad }).child(note))
                    .child(self.ink.round(("undo", index), "undo", 28., "Undo this file").on_click(cx.listener(move |chat, _, _, cx| chat.post(json!({ "type": "undoChanges", "path": undo }), cx))))
            }));
            tray = tray.child(self.scroller("changes-box", 200., rows));
        }
        Some(tray)
    }

    /// The always-on agent has the chat: which of its conversations this is, and the way back to the project's.
    fn always(&self, cx: &mut Context<Self>) -> Option<Div> {
        let (name, status) = self.facts.always.as_ref()?;
        let color = match status.as_str() {
            "failed" => self.ink.bad,
            "done" => self.ink.good,
            "stopped" | "new" => self.ink.soft,
            _ => self.ink.ember,
        };
        let lift = self.ink.lift;
        let label = if self.facts.has_folder { "Back to project" } else { "Close" };
        let back = self
            .ink
            .button("always-back", label)
            .flex_none()
            .px(px(10.))
            .py(px(3.))
            .rounded(px(8.))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(self.ink.ember)
            .debug_selector(|| "always-back".into())
            .hover(move |style| style.bg(lift))
            .child(label)
            .on_click(cx.listener(|chat, _, _, cx| chat.post(json!({ "type": "alwaysBack" }), cx)));
        let row = div()
            .flex()
            .items_center()
            .gap(px(9.))
            .pl(px(12.))
            .pr(px(6.))
            .py(px(5.))
            .child(icon("clock", 16., color))
            .child(div().flex_none().font_weight(FontWeight::SEMIBOLD).child("Your agent"))
            .child(div().flex_1().min_w_0().truncate().text_size(px(14.)).text_color(self.ink.faint).child(name.clone()))
            .child(back);
        Some(self.tray().child(row))
    }

    /// The run in the cloud: what it is doing, and the way there or back.
    fn cloud(&self, cx: &mut Context<Self>) -> Option<Div> {
        let run = self.facts.run.as_ref()?;
        let (state, color) = match run.status.as_str() {
            "uploading" | "starting" => ("Starting in the cloud", self.ink.ember),
            "working" => ("Working in the cloud", self.ink.ember),
            "waiting" => ("Waiting for you", self.ink.ember),
            "idle" | "finished" => ("Done in the cloud", self.ink.good),
            "failed" => ("Ended early", self.ink.bad),
            _ => ("Stopped", self.ink.soft),
        };
        let time = (run.minutes > 0).then(|| match (run.minutes / 60, run.minutes % 60) {
            (0, minutes) => format!("{minutes} min"),
            (hours, 0) => format!("{hours} h"),
            (hours, minutes) => format!("{hours} h {minutes} min"),
        });
        // The conversation shows what it asks; from elsewhere the strip has to say it.
        let about = match (run.shown, run.note.is_empty()) {
            (true, _) if run.status == "waiting" => None,
            (true, true) => None,
            (false, true) => Some(run.name.clone()),
            (_, false) => Some(run.note.clone()),
        };
        let line = [time, about.filter(|about| !about.is_empty())].into_iter().flatten().collect::<Vec<_>>().join("  ·  ");
        let button = |id: &'static str, label: &'static str, message: &'static str| {
            let lift = self.ink.lift;
            self.ink
                .button(id, label)
                .flex_none()
                .px(px(10.))
                .py(px(3.))
                .rounded(px(8.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(self.ink.ember)
                .debug_selector(|| "cloud-act".into())
                .hover(move |style| style.bg(lift))
                .child(label)
                .on_click(cx.listener(move |chat, _, _, cx| chat.post(json!({ "type": message }), cx)))
        };
        let row = div()
            .flex()
            .items_center()
            .gap(px(9.))
            .pl(px(12.))
            .pr(px(6.))
            .py(px(5.))
            .child(icon("cloud", 16., color))
            .child(div().flex_none().font_weight(FontWeight::SEMIBOLD).child(state))
            .child(div().flex_1().min_w_0().truncate().text_size(px(14.)).text_color(self.ink.faint).child(line));
        let row = match &run.busy {
            Some(busy) => row.child(div().flex_none().px(px(10.)).py(px(3.)).text_color(self.ink.soft).child(busy.clone())),
            None if run.shown => row.child(button("cloud-back", "Bring changes back", "cloudBack")),
            None => row.child(button("cloud-open", "Open", "cloudOpen")),
        };
        Some(self.tray().child(row))
    }

    /// The messages that wait for the agent's next step. One can go now, change, move or be taken away.
    fn queue(&self, cx: &mut Context<Self>) -> Option<Div> {
        let (line, ember) = (self.ink.line, self.ink.ember);
        // The agent in the cloud only takes them away.
        let here = !self.in_cloud();
        let many = here && self.facts.queued.len() > 1;
        (!self.facts.queued.is_empty()).then(|| {
            self.tray().children(self.facts.queued.iter().enumerate().map(|(index, waiting)| {
                let words: SharedString = waiting.text.lines().next().unwrap_or_default().to_owned().into();
                let does = |kind: &'static str| {
                    let id = waiting.id.clone();
                    cx.listener(move |chat: &mut Self, _: &gpui::ClickEvent, _, cx| chat.post(json!({ "type": kind, "id": id }), cx))
                };
                let button = |name: &'static str, glyph: &str, label: &str| self.ink.round((name, index), glyph, 28., label).debug_selector(move || format!("{name}-{index}"));
                let moved = MovedMessage { id: waiting.id.clone(), index, words: words.clone(), colors: (self.ink.menu, self.ink.text, self.ink.edge) };
                div()
                    .id(("waiting", index))
                    .debug_selector(move || format!("waiting-{index}"))
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .pl(px(if many { 8. } else { 13. }))
                    .pr(px(6.))
                    .py(px(4.))
                    .text_color(self.ink.soft)
                    .when(index > 0, |row| row.border_t_1().border_color(line))
                    .when(many, |row| {
                        row.cursor_grab()
                            .on_drag(moved, |moved, _, _, cx| cx.new(|_| moved.clone()))
                            .drag_over::<MovedMessage>(move |row, moved, _, _| if moved.index == index { row } else { row.bg(gpui::Rgba { a: 0.16, ..ember }) })
                            .on_drop(cx.listener(move |chat, moved: &MovedMessage, _, cx| {
                                cx.stop_propagation();
                                if moved.index != index {
                                    chat.post(json!({ "type": "reorder", "id": moved.id, "to": index }), cx);
                                }
                            }))
                            .child(icon("grip", 14., self.ink.faint))
                    })
                    .when(!many, |row| row.child(icon("clock", 14., self.ink.faint)))
                    .child(div().id(("waiting-words", index)).flex_1().min_w_0().truncate().tooltip(self.ink.tip(if many { "Goes in at the next step. Drag to change the order" } else { "Goes in at the next step" })).child(words))
                    .child(
                        div()
                            .flex()
                            .flex_none()
                            .when(here, |row| {
                                row.child(button("send-now", "up", "Send now, and end the current step").on_click(does("sendNow")))
                                    .child(button("take-back", "edit", "Edit this message").on_click(does("takeBack")))
                            })
                            .child(button("unqueue", "close", "Remove this message").on_click(does("unqueue"))),
                    )
            }))
        })
    }

    // ---- The start screen --------------------------------------------------------------------------------------------

    fn session_row(&self, index: usize, session: &Session, cx: &mut Context<Self>) -> Stateful<Div> {
        let (raise, text, id) = (self.ink.raise, self.ink.text, session.id.clone());
        self.ink
            .button(("session", index), session.title.clone())
            .flex()
            .items_center()
            .gap(px(14.))
            .mx(px(-12.))
            .px(px(12.))
            .py(px(8.))
            .rounded(px(10.))
            .text_color(self.ink.soft)
            .hover(move |style| style.bg(raise).text_color(text))
            .child(div().flex_1().min_w_0().truncate().child(session.title.clone()))
            .child(div().flex_none().text_size(px(13.)).text_color(self.ink.faint).child(ago(session.updated)))
            .on_click(cx.listener(move |chat, _, _, cx| chat.open_session(id.clone(), cx)))
    }

    /// A chat in the history: it opens, gets another name, or is deleted once the person says so again.
    fn history_row(&self, index: usize, session: &Session, window: &Window, cx: &mut Context<Self>) -> Div {
        let row = div().flex().items_center().gap(px(2.)).mx(px(-12.)).pl(px(12.)).pr(px(6.)).min_h(px(42.)).rounded(px(10.));
        let asks = self.asking.as_ref().filter(|(id, _)| *id == session.id).map(|(_, asks)| *asks);
        let keep = |cx: &mut Context<Self>| self.ink.quiet(("keep-chat", index), "Cancel").px(px(12.)).py(px(4.)).child("Cancel").on_click(cx.listener(|chat, _, _, cx| chat.stop_asking(cx)));
        match asks {
            Some(Asks::Name) => {
                let field = self.draw_field(FieldId::Title, "Name of the chat".into(), 60., window, cx);
                let save = self.ink.primary(("save-name", index), "Save").px(px(12.)).py(px(4.)).child("Save").on_click(cx.listener(|chat, _, _, cx| chat.rename_chat(cx)));
                row.py(px(4.)).gap(px(8.)).child(self.input_box(self.title.focus.is_focused(window)).flex_1().py(px(4.)).child(field)).child(save).child(keep(cx))
            }
            Some(Asks::Delete) => {
                let id = session.id.clone();
                let question = if session.open { "Delete the open chat for good?" } else { "Delete this chat for good?" };
                let delete = self.ink.button(("delete-chat", index), "Delete").debug_selector(|| "delete-chat".into()).px(px(12.)).py(px(4.)).rounded(px(10.)).bg(self.ink.bad).text_color(self.ink.page).font_weight(FontWeight::SEMIBOLD).hover(|style| style.opacity(0.9)).child("Delete").on_click(cx.listener(move |chat, _, _, cx| chat.delete_chat(&id, cx)));
                row.py(px(4.))
                    .gap(px(8.))
                    .bg(self.ink.raise)
                    .child(div().flex_1().min_w_0().flex().flex_col().line_height(px(20.)).child(div().truncate().child(session.title.clone())).child(div().truncate().text_size(px(13.)).text_color(self.ink.bad).child(question)))
                    .child(delete)
                    .child(keep(cx))
            }
            None => {
                let (raise, text, id) = (self.ink.raise, self.ink.text, session.id.clone());
                let act = |name: &'static str, glyph: &str, label: &str, asks: Asks| {
                    let session = session.clone();
                    self.ink.round((name, index), glyph, 28., label).debug_selector(move || format!("{name}-{index}")).on_click(cx.listener(move |chat, _, window, cx| chat.ask_about(&session, asks, window, cx)))
                };
                let when = if session.open { div().text_color(self.ink.ember).child("Open now") } else { div().text_color(self.ink.faint).child(ago(session.updated)) };
                row.text_color(self.ink.soft)
                    .hover(move |style| style.bg(raise).text_color(text))
                    .child(
                        self.ink
                            .button(("history", index), session.title.clone())
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .items_center()
                            .gap(px(14.))
                            .py(px(7.))
                            .pr(px(8.))
                            .rounded(px(8.))
                            .child(div().flex_1().min_w_0().truncate().child(session.title.clone()))
                            .child(when.flex_none().text_size(px(13.)))
                            .on_click(cx.listener(move |chat, _, _, cx| chat.open_session(id.clone(), cx))),
                    )
                    .child(act("rename-chat", "edit", "Rename", Asks::Name))
                    .child(act("ask-delete-chat", "trash", "Delete", Asks::Delete))
            }
        }
    }

    /// Room for the start screen in the middle: an editor tab, or a side bar as wide as one, as when it is maximized.
    fn roomy(&self) -> bool {
        self.tab || self.width.get() >= px(760.)
    }

    /// The buttons of signing in, under why it did not work last time.
    fn sign_in(&self, cx: &mut Context<Self>) -> Div {
        let mut row = div().flex().flex_wrap().gap(px(8.));
        if let Some(url) = self.facts.sign_in_url.clone() {
            let copy = url.clone();
            let copied = self.was_copied("sign-in");
            row = row
                .child(self.ink.primary("start", "Open again").px(px(22.)).py(px(10.)).child("Open again").on_click(cx.listener(move |chat, _, _, cx| chat.open_page(&url, cx))))
                .child(self.ink.quiet("copy-link", "Copy link").px(px(20.)).py(px(10.)).child(if copied { "Link copied" } else { "Copy link" }).on_click(cx.listener(move |chat, _, _, cx| chat.copy("sign-in".into(), copy.clone(), cx))));
        } else {
            row = row.child(self.ink.primary("start", "Sign in").debug_selector(|| "sign-in".into()).px(px(22.)).py(px(10.)).rounded(px(12.)).child("Sign in").on_click(cx.listener(|chat, _, _, cx| chat.post(json!({ "type": "signIn" }), cx))));
        }
        if self.facts.has_folder {
            row = row.child(self.ink.quiet("use-free", "Use Free AI").debug_selector(|| "use-free".into()).px(px(20.)).py(px(10.)).rounded(px(12.)).child("Use Free AI").on_click(cx.listener(|chat, _, _, cx| {
                chat.free_ai = true;
                cx.notify();
            })));
            // Kilo answers without a key, so it is there from the start.
            if let Some((id, ..)) = self.facts.models.iter().find(|model| model.0.starts_with("kilo|")).cloned() {
                row = row.child(self.ink.quiet("use-kilo", "Use Kilo, free").px(px(20.)).py(px(10.)).rounded(px(12.)).child("Use Kilo, free").on_click(cx.listener(move |chat, _, _, cx| {
                    chat.facts.model = Some(id.clone());
                    chat.post(json!({ "type": "model", "id": id }), cx);
                })));
            }
        }
        let failed = self.facts.sign_in_failed.clone().filter(|_| self.facts.sign_in_url.is_none());
        div().flex().flex_col().gap(px(14.)).mt(px(6.)).children(failed.map(|why| div().id("sign-in-failed").role(gpui::Role::Alert).max_w(px(460.)).text_color(self.ink.bad).child(why))).child(row)
    }

    fn welcome(&self, cx: &mut Context<Self>) -> Div {
        let middle = self.roomy();
        let narrow = self.width.get() < px(430.);
        let size = if middle { 46. } else if narrow { 28. } else { 33. };
        let title = |words: &'static str| div().font(gpui::Font { weight: FontWeight::BOLD, ..gpui::font(DISPLAY) }).text_size(px(size)).line_height(relative(1.1)).child(words);
        let words = |words: &'static str| div().max_w(px(460.)).text_color(self.ink.soft).child(words);
        let command = |label: &'static str, name: &'static str| self.ink.primary("start", label).mt(px(6.)).px(px(22.)).py(px(10.)).rounded(px(12.)).child(label).on_click(cx.listener(move |chat, _, _, cx| chat.command(name, cx)));
        let mut page = div().w_full().flex().flex_col().gap(px(14.)).when(middle, |page| page.items_center().text_center()).when(!middle, |page| page.items_start()).child(logo(Logo::Large));
        if !self.facts.has_folder && self.facts.always.is_none() {
            let open = self.ink.quiet("open-folder", "Open folder").mt(px(6.)).px(px(20.)).py(px(10.)).rounded(px(12.)).child("Open folder").on_click(cx.listener(|chat, _, _, cx| chat.command("workbench.action.files.openFolder", cx)));
            return page.child(title("Open a project to take off")).child(words("Describe something new and PiPilot starts it, or open a folder you have.")).child(div().flex().flex_wrap().gap(px(8.)).child(command("Start something new", "pipilot.home")).child(open));
        }
        if !self.has_place() {
            return page
                .child(title("Do you trust this folder?"))
                .child(words("PiPilot runs code from your project to build and preview it. Continue if you made it or know who did."))
                .child(command("Choose trust", "workbench.trust.manage"));
        }
        if self.facts.sign_in_url.is_some() && !self.ready() {
            return page.child(title("Finish in your browser")).child(words("This page continues by itself once you have signed in.")).child(self.sign_in(cx));
        }
        match self.facts.signed_in {
            None => return page.child(div().text_color(self.ink.faint).child("Connecting")),
            Some(false) if !self.ready() => return page.child(title("Welcome aboard")).child(words("Sign in with your PiPilot account. Your plan and projects come with it, and new accounts are free.")).child(self.sign_in(cx)),
            Some(_) => {}
        }
        let starters = [("phone", "Open the preview and test it", TRY, Mode::Agent), ("search", "Explain this project", EXPLAIN, Mode::Agent), ("map", "Plan a feature", "", Mode::Plan)];
        let (ember, raise, text) = (self.ink.ember, self.ink.raise, self.ink.text);
        page = page.child(title("What are we building?")).child(div().flex().flex_wrap().gap(px(8.)).mt(px(6.)).when(middle, |row| row.justify_center()).children(starters.map(|(glyph, label, words, mode)| {
            self.ink
                .button(label, label)
                .border_color(self.ink.edge)
                .flex()
                .items_center()
                .gap(px(8.))
                .pl(px(12.))
                .pr(px(15.))
                .py(px(7.))
                .rounded_full()
                .text_color(self.ink.soft)
                .hover(move |style| style.border_color(ember).bg(raise).text_color(text))
                .child(icon(glyph, 16., ember))
                .child(label)
                .on_click(cx.listener(move |chat, _, _, cx| {
                    chat.set_mode(mode, cx);
                    chat.set_message(words.to_owned(), cx);
                }))
        })));
        if self.facts.sessions.is_empty() {
            return page;
        }
        page.child(
            div()
                .w_full()
                .max_w(px(640.))
                .mt(px(20.))
                .text_left()
                .child(div().mb(px(4.)).text_size(px(13.5)).font_weight(FontWeight::SEMIBOLD).text_color(self.ink.faint).child("Pick up where you left off"))
                .children(self.facts.sessions.iter().take(if middle { 4 } else { 3 }).enumerate().map(|(index, session)| self.session_row(index, session, cx))),
        )
    }

    fn header(&self, cx: &mut Context<Self>) -> Div {
        let title = if self.story.has_turns() { self.facts.title.clone().or(self.story.last_prompt.as_ref().map(|prompt| prompt.text.clone())).unwrap_or_else(|| "Chat".into()) } else { "New chat".into() };
        div()
            .flex_none()
            .flex()
            .items_center()
            .gap(px(4.))
            .pl(px(20.))
            .pr(px(14.))
            .py(px(8.))
            .border_b_1()
            .border_color(self.ink.line)
            .child(logo(Logo::Small).mr(px(8.)))
            .child(div().flex_1().min_w_0().truncate().text_size(px(15.)).font_weight(FontWeight::SEMIBOLD).child(title.lines().next().unwrap_or_default().to_owned()))
            .child(self.ink.round("new-chat", "plus", 32., "New chat").on_click(cx.listener(|chat, _, _, cx| chat.command("pipilot.newChat", cx))))
            .child(self.ink.round("history", "clock", 32., "Chat history").on_click(cx.listener(|chat, _, _, cx| {
                chat.post(json!({ "type": "sessions" }), cx);
                chat.show_history(cx);
            })))
            .child(self.ink.round("to-side", "side", 32., "Move to the side panel").on_click(cx.listener(|chat, _, _, cx| chat.command("pipilot.openInSide", cx))))
    }

    fn drawer(&mut self, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let found = self.found_sessions();
        let mut rows = div().flex().flex_col().px(px(12.));
        for (index, session) in found.iter().enumerate() {
            let part = day(session.updated);
            if index == 0 || day(found[index - 1].updated) != part {
                rows = rows.child(div().mt(px(if index == 0 { 0. } else { 14. })).mb(px(2.)).text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(self.ink.faint).child(part));
            }
            rows = rows.child(self.history_row(index, session, window, cx));
        }
        let none = found.is_empty().then(|| if self.facts.sessions.is_empty() { "Your chats will be kept here." } else { "No chat has this in its title." });
        let field = self.draw_field(FieldId::Search, "Search chats".into(), 60., window, cx);
        let faint = self.ink.faint;
        let search = self.input_box(self.search.focus.is_focused(window)).flex_none().rounded(px(12.)).py(px(9.)).child(field);
        let handle = self.scrolls.entry("history".into()).or_default().clone();
        div()
            .id("chat-history")
            .role(gpui::Role::Dialog)
            .aria_label("Chat history")
            .occlude()
            .absolute()
            .inset_0()
            .bg(self.ink.page)
            .flex()
            .justify_center()
            .child(
                div()
                    .w_full()
                    .max_w(px(MEASURE))
                    .h_full()
                    .px(px(20.))
                    .pt(px(14.))
                    .flex()
                    .flex_col()
                    .gap(px(12.))
                    .child(
                        div()
                            .flex()
                            .flex_none()
                            .items_center()
                            .justify_between()
                            .child(div().font(gpui::Font { weight: FontWeight::BOLD, ..gpui::font(DISPLAY) }).text_size(px(22.)).child("Chats in this project"))
                            .child(self.ink.round("close-history", "close", 32., "Close").on_click(cx.listener(|chat, _, _, cx| chat.close_history(cx)))),
                    )
                    .child(search)
                    .children(none.map(|none| div().px(px(2.)).text_color(faint).child(none)))
                    .child(div().id("history-rows").flex_1().min_h_0().overflow_y_scroll().track_scroll(&handle).child(rows)),
            )
            .into_any_element()
    }

    /// The bar of the conversation, which a drag moves.
    fn list_bar(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let (list, color, chat, dragged) = (self.list.clone(), self.ink.edge, cx.entity(), self.list_drag);
        gpui::canvas(
            |bounds, window, _| window.insert_hitbox(bounds, gpui::HitboxBehavior::Normal),
            move |bounds, hitbox, window, _| {
                let most = list.max_offset_for_scrollbar().y;
                if most <= px(1.) {
                    return;
                }
                let length = bounds.size.height;
                let thumb = (length * (length / (length + most))).max(px(32.));
                let top = (length - thumb) * (-list.scroll_px_offset_for_scrollbar().y / most).clamp(0., 1.);
                let rect = gpui::Bounds::new(gpui::point(bounds.right() - px(8.), bounds.top() + top), gpui::size(px(5.), thumb));
                window.paint_quad(gpui::fill(rect, color).corner_radii(px(3.)));
                let scroll = move |list: &gpui::ListState, grip: gpui::Pixels, y: gpui::Pixels| {
                    let part = ((y - bounds.top() - grip) / (length - thumb).max(px(1.))).clamp(0., 1.);
                    list.set_offset_from_scrollbar(gpui::point(px(0.), -most * part));
                };
                let (press, pressed) = (chat.clone(), list.clone());
                window.on_mouse_event(move |event: &gpui::MouseDownEvent, phase, window, cx| {
                    if phase != gpui::DispatchPhase::Capture || event.button != MouseButton::Left || !hitbox.is_hovered(window) {
                        return;
                    }
                    cx.stop_propagation();
                    let within = event.position.y - rect.top();
                    let grip = if within >= px(0.) && within <= thumb { within } else { thumb / 2. };
                    pressed.scrollbar_drag_started();
                    scroll(&pressed, grip, event.position.y);
                    press.update(cx, |chat, cx| {
                        chat.list_drag = Some(grip);
                        cx.notify();
                    });
                });
                let Some(grip) = dragged else { return };
                let (moving, moved) = (chat.clone(), list.clone());
                window.on_mouse_event(move |event: &gpui::MouseMoveEvent, phase, _, cx| {
                    if phase == gpui::DispatchPhase::Capture {
                        scroll(&moved, grip, event.position.y);
                        moving.update(cx, |_, cx| cx.notify());
                    }
                });
                window.on_mouse_event(move |_: &gpui::MouseUpEvent, phase, _, cx| {
                    if phase == gpui::DispatchPhase::Capture {
                        list.scrollbar_drag_ended();
                        chat.update(cx, |chat, cx| {
                            chat.list_drag = None;
                            cx.notify();
                        });
                    }
                });
            },
        )
        .absolute()
        .top_0()
        .bottom_0()
        .right_0()
        .w(px(12.))
    }

    fn dock(&mut self, window: &Window, cx: &mut Context<Self>) -> Div {
        let mut stack = div().flex().flex_col().gap(px(8.));
        let above = [self.asks(window, cx), self.todos(cx), self.changes(cx), self.queue(cx), self.always(cx).or_else(|| self.cloud(cx))];
        let any = above.iter().any(Option::is_some);
        for part in above.into_iter().flatten() {
            stack = stack.child(part);
        }
        let latest = (self.story.has_turns() && !self.list.is_following_tail() && self.list.is_scrolled_to_end() != Some(true)).then(|| {
            div().absolute().top(px(-46.)).left_0().right_0().flex().justify_center().child(
                self.ink.round("latest", "chevron", 34., "Go to the latest message").bg(self.ink.menu).border_color(self.ink.edge).shadow(self.ink.shadow()).on_click(cx.listener(|chat, _, _, cx| {
                    chat.list.set_follow_mode(gpui::FollowMode::Tail);
                    cx.notify();
                })),
            )
        });
        let composer = self.composer(window, cx);
        div().relative().flex_none().w_full().flex().justify_center().children(latest).child(div().w_full().max_w(px(MEASURE)).min_w_0().px(px(14.)).pb(px(8.)).when(any, |dock| dock.child(stack.mb(px(8.)))).child(composer).child(self.foot(cx)))
    }
}

/// A waiting message on its way to another place in the line.
#[derive(Clone)]
struct MovedMessage {
    id: Value,
    index: usize,
    words: SharedString,
    colors: (gpui::Rgba, gpui::Rgba, gpui::Rgba),
}

impl Render for MovedMessage {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let (background, text, edge) = self.colors;
        div().max_w(px(280.)).px(px(12.)).py(px(5.)).rounded(px(10.)).bg(background).border_1().border_color(edge).text_color(text).text_size(px(13.)).child(div().truncate().child(self.words.clone()))
    }
}

impl Render for Chat {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if std::mem::take(&mut self.focus_soon) {
            let focus = if self.history { self.search.focus.clone() } else { self.message.focus.clone() };
            // Only from within the chat: a message must not take the keyboard from an editor.
            if self.tab || self.focus.contains_focused(window, cx) || window.focused(cx).is_none() {
                window.focus(&focus, cx);
            }
        }
        self.blink(window, cx);
        self.selection.hide_all();
        let ready = self.ready();
        let started = self.story.has_turns();
        let side = if self.width.get() < px(430.) { 15. } else { 20. };
        let (page, text): (gpui::Rgba, gpui::Rgba) = (self.ink.page, self.ink.text);
        let middle = self.roomy() && ready && !started;
        let log = if started {
            let rows = list(self.list.clone(), cx.processor(Self::item)).size_full();
            div()
                .id("conversation")
                .role(gpui::Role::Log)
                .aria_label("Conversation")
                .relative()
                .flex_1()
                .min_h_0()
                .on_mouse_down(MouseButton::Left, cx.listener(|chat, event, window, cx| {
                    window.focus(&chat.focus.clone(), cx);
                    chat.selection.press(event);
                    cx.notify();
                }))
                .on_mouse_up(MouseButton::Left, cx.listener(|chat, event: &gpui::MouseUpEvent, _, cx| {
                    if let Some(target) = chat.selection.release(event.position) {
                        chat.open_target(&target, cx);
                    }
                    cx.notify();
                }))
                .child(rows)
                .child(self.list_bar(cx))
                .into_any_element()
        } else {
            let start = div().w_full().max_w(px(MEASURE)).px(px(side)).py(px(22.)).child(self.welcome(cx));
            let handle = self.scrolls.entry("start".into()).or_default().clone();
            div()
                .id("start-screen")
                .when(!middle, |log| log.flex_1())
                .min_h_0()
                .overflow_y_scroll()
                .track_scroll(&handle)
                .child(div().w_full().when(!middle, |page| page.min_h_full()).flex().items_center().justify_center().child(start))
                .into_any_element()
        };
        let dawn = self.dawn();
        let out = started && self.has_place() && (self.facts.signed_in == Some(false) || self.facts.sign_in_url.is_some());
        // A conversation whose account signed out has its way back in where the message box was.
        let dock = if ready { Some(self.dock(window, cx)) } else { out.then(|| div().flex_none().w_full().flex().justify_center().child(div().w_full().max_w(px(MEASURE)).px(px(side)).pb(px(18.)).child(self.sign_in(cx)))) };
        let stage = div().relative().flex_1().min_h_0().flex().flex_col().overflow_hidden().when(middle, |stage| stage.justify_center()).children(dawn).child(log).children(dock);
        let width = self.width.clone();
        let view = cx.entity_id();
        div()
            .id("pipilot-chat")
            .debug_selector(|| "pipilot-chat".into())
            .track_focus(&self.focus)
            .key_context("PiPilotChat")
            .relative()
            .size_full()
            .flex()
            .flex_col()
            .overflow_hidden()
            .bg(page)
            .text_color(text)
            .font(self.ink.sans(FontWeight::NORMAL))
            .text_size(px(self.text_size()))
            .line_height(relative(1.6))
            .on_key_down(cx.listener(|chat, event: &gpui::KeyDownEvent, _, cx| {
                if chat.key(&event.keystroke, cx) {
                    cx.stop_propagation();
                }
            }))
            .on_drag_move(cx.listener(Self::dragged::<ExternalPaths>))
            .on_drag_move(cx.listener(Self::dragged::<DraggedItems>))
            .on_drop(cx.listener(|chat, paths: &ExternalPaths, _, cx| {
                cx.stop_propagation();
                chat.take_paths(paths.paths(), cx);
            }))
            .on_drop(cx.listener(|chat, items: &DraggedItems, _, cx| {
                cx.stop_propagation();
                chat.take_paths(&items.paths, cx);
            }))
            // Over the chat's own tab a dragged tab splits the editor, as over any other.
            .when(!self.tab, |chat| {
                chat.on_drag_move(cx.listener(Self::dragged::<DraggedTab>)).on_drop(cx.listener(|chat, tab: &DraggedTab, _, cx| {
                    cx.stop_propagation();
                    chat.take_paths(tab.resource.as_slice(), cx);
                }))
            })
            .child(
                gpui::canvas(
                    move |bounds, _, cx| {
                        if width.replace(bounds.size.width) != bounds.size.width {
                            cx.defer(move |cx| cx.notify(view));
                        }
                    },
                    |_, _, _, _| {},
                )
                .absolute()
                .size_full(),
            )
            .children(self.tab.then(|| self.header(cx)))
            .child(stage)
            .child(self.selection_drag(cx))
            .children(self.history.then(|| self.drawer(window, cx)))
            .children((self.dragged_over && cx.has_active_drag()).then(|| self.drop_hint()))
    }
}

impl Chat {
    /// The chat is drawn from what it was until it is told of a change, so the drag says when it comes and goes.
    fn dragged<T>(&mut self, event: &gpui::DragMoveEvent<T>, _: &mut Window, cx: &mut Context<Self>) {
        let over = event.bounds.contains(&event.event.position);
        if self.dragged_over != over {
            self.dragged_over = over;
            cx.notify();
        }
    }

    /// Covers the chat while something is dragged over it that it takes.
    fn drop_hint(&self) -> impl IntoElement + use<> {
        let ember = self.ink.ember;
        let mut page = self.ink.page;
        page.a = 0.86;
        div()
            .absolute()
            .inset_0()
            .p(px(14.))
            .bg(page)
            .debug_selector(|| "drop-hint".into())
            .child(
                div()
                    .size_full()
                    .flex()
                    .flex_col()
                    .items_center()
                    .justify_center()
                    .gap(px(8.))
                    .rounded(px(20.))
                    .border_2()
                    .border_dashed()
                    .border_color(ember)
                    .child(icon("clip", 28., ember))
                    .child(div().font_weight(FontWeight::MEDIUM).child("Drop to attach"))
                    .child(div().text_size(px(13.)).text_color(self.ink.soft).child("Pictures, PDFs, documents, code or a folder")),
            )
    }
}
