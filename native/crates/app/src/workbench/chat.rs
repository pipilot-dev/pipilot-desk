//! PiPilot's chat, drawn by the IDE itself: the side panel (view `pipilot.chat`) and the editor tab (`pipilot.chatTab`).
//! To PiPilot's extension both are webviews: it posts the same messages to them and gets the same ones back
//! (extensions/builtin/pipilot/chat-host.js, extension.js), but no web engine runs behind them. A `Chat` is a view of its
//! own, so a reply being written redraws the chat and nothing else.

mod code;
mod draw;
mod field;
mod images;
mod ink;
mod markdown;
mod story;
mod text;
mod thread;
mod tools;

use std::collections::HashMap;
use std::rc::Rc;
use std::time::Duration;

use gpui::{ClipboardItem, Context, Entity, EventEmitter, FocusHandle, FollowMode, Keystroke, ListAlignment, ListState, Pixels, ScrollHandle, SharedString, Task, Window, prelude::*, px};
use serde_json::{Value, json};

use super::Workbench;
use field::{Field, FieldId};
use images::Picture;
use ink::Ink;
use markdown::Target;
use story::{Mode, Story};

/// The panels drawn here, of PiPilot's extension only.
const VIEWS: [&str; 2] = ["pipilot.chat", "pipilot.chatTab"];
const EXTENSION: &str = "pipilot.pipilot";

pub(super) fn is_chat(view_type: &str, extension: &str) -> bool {
    VIEWS.contains(&view_type) && extension.eq_ignore_ascii_case(EXTENSION)
}

/// A message to the extension.
pub(super) struct Post(pub Value);

type Act = Rc<dyn Fn(&mut Chat, &mut Window, &mut Context<Chat>)>;

/// A row of a menu.
#[derive(Clone)]
struct Row {
    glyph: &'static str,
    label: SharedString,
    hint: SharedString,
    current: bool,
    act: Act,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum MenuKind {
    Add,
    Mode,
    Tier,
    Auto,
    /// At the message box: what the `/` or `@` before the caret can become.
    Commands,
    Files,
}

struct Menu {
    kind: MenuKind,
    rows: Vec<Row>,
    picked: usize,
}

#[derive(Clone, Default)]
struct Session {
    id: Value,
    title: String,
    updated: f64,
    /// The one the chat shows now.
    open: bool,
}

/// What a row of the history asks instead of showing its chat.
#[derive(Clone, Copy, PartialEq)]
enum Asks {
    Name,
    Delete,
}

#[derive(Clone, Default)]
struct Waiting {
    id: Value,
    text: String,
}

#[derive(Clone, Default)]
struct Changed {
    path: String,
    status: String,
}

/// The run in the cloud that belongs to this folder.
#[derive(Clone, Default)]
struct CloudRun {
    status: String,
    name: String,
    minutes: i64,
    /// What it asks, or why it ended.
    note: String,
    /// Whether this chat is its conversation, rather than the one on this computer.
    shown: bool,
    /// What the IDE does with it right now.
    busy: Option<String>,
}

/// What the extension said about the project and the account.
#[derive(Default)]
struct Facts {
    has_folder: bool,
    trusted: bool,
    folder: String,
    /// Not known until the account is.
    signed_in: Option<bool>,
    sign_in_url: Option<String>,
    /// Why the last sign-in did not work.
    sign_in_failed: Option<String>,
    tiers: Vec<String>,
    /// The person's own models as id, name and provider, and the one that answers in place of PiPilot's.
    models: Vec<(String, String, String)>,
    model: Option<String>,
    tier: String,
    runs_freely: bool,
    computer: bool,
    skills: Vec<(String, String)>,
    sessions: Vec<Session>,
    usage: Value,
    title: Option<String>,
    changed: Vec<Changed>,
    queued: Vec<Waiting>,
    /// Whether the plan has cloud agents.
    cloud: bool,
    run: Option<CloudRun>,
    /// The chat or run of the always-on agent that is on the screen in place of the project's: its name and status.
    always: Option<(String, String)>,
}

pub(super) struct Chat {
    tab: bool,
    ink: Ink,
    focus: FocusHandle,
    facts: Facts,
    story: Story,
    list: ListState,
    message: Field,
    answer: Field,
    search: Field,
    title: Field,
    mode: Mode,
    pictures: Vec<Picture>,
    /// Other files that go along: PDFs, documents, code.
    files: Vec<std::path::PathBuf>,
    /// Messages go to the free AI in the browser, not to PiPilot's own models.
    free_ai: bool,
    /// While the person speaks.
    listening: Option<crate::dictation::Listening>,
    menu: Option<Menu>,
    /// The menu that the press under way closed: the same press on its button does not open it again.
    just_closed: Option<MenuKind>,
    history: bool,
    /// The chat in the history that is being renamed or deleted.
    asking: Option<(Value, Asks)>,
    todos_open: bool,
    changes_open: bool,
    busy: bool,
    since: f64,
    selection: text::Selection,
    /// The Copy button that was just pressed.
    copied: Option<(SharedString, Task<()>)>,
    scrolls: HashMap<SharedString, ScrollHandle>,
    /// The width the chat was drawn at last.
    width: Rc<std::cell::Cell<Pixels>>,
    /// Something the chat takes is dragged over it.
    dragged_over: bool,
    list_drag: Option<Pixels>,
    focus_soon: bool,
    clock: Option<Task<()>>,
    blinking: Option<Task<()>>,
    saving: Option<Task<()>>,
}

impl EventEmitter<Post> for Chat {}

fn now() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs_f64() * 1000.
}

fn text(value: &Value) -> String {
    value.as_str().unwrap_or_default().to_owned()
}

fn list_of(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

impl Chat {
    fn new(tab: bool, ink: Ink, cx: &mut Context<Self>) -> Chat {
        ink::load_fonts(cx);
        let list = ListState::new(1, ListAlignment::Top, px(600.));
        list.set_follow_mode(FollowMode::Tail);
        let chat = cx.entity().downgrade();
        list.set_scroll_handler(move |_, _, cx| {
            let _ = chat.update(cx, |_, cx| cx.notify());
        });
        Chat {
            tab,
            ink,
            focus: cx.focus_handle(),
            facts: Facts { has_folder: true, trusted: true, ..Facts::default() },
            story: Story::default(),
            list,
            message: Field::new(cx),
            answer: Field::new(cx),
            search: Field::new(cx),
            title: Field::new(cx),
            mode: Mode::Agent,
            pictures: Vec::new(),
            files: Vec::new(),
            free_ai: false,
            listening: None,
            menu: None,
            just_closed: None,
            history: false,
            asking: None,
            todos_open: false,
            changes_open: false,
            busy: false,
            since: 0.,
            selection: text::Selection::default(),
            copied: None,
            scrolls: HashMap::new(),
            width: Rc::new(std::cell::Cell::new(px(460.))),
            dragged_over: false,
            list_drag: None,
            focus_soon: false,
            clock: None,
            blinking: None,
            saving: None,
        }
    }

    fn post(&self, message: Value, cx: &mut Context<Self>) {
        cx.emit(Post(message));
    }

    fn command(&self, command: &str, cx: &mut Context<Self>) {
        self.post(json!({ "type": "command", "command": command }), cx);
    }

    /// Whether there is somewhere to work: a trusted folder, or the always-on agent's own.
    fn has_place(&self) -> bool {
        self.facts.always.is_some() || self.facts.has_folder && self.facts.trusted
    }

    /// Whether PiPilot can be asked something: a trusted folder, and an account or a model that needs none.
    fn ready(&self) -> bool {
        self.has_place() && (self.facts.signed_in == Some(true) || self.facts.signed_in == Some(false) && (self.free_ai || self.facts.model.is_some()))
    }

    pub(super) fn set_ink(&mut self, ink: Ink, cx: &mut Context<Self>) {
        if self.ink != ink {
            self.ink = ink;
            self.list.remeasure();
            cx.notify();
        }
    }

    // ---- Messages of the extension -----------------------------------------------------------------------------------

    pub(super) fn receive(&mut self, message: &Value, cx: &mut Context<Self>) {
        cx.notify();
        if self.story.apply(message) {
            if message["type"] == "user" {
                self.list.set_follow_mode(FollowMode::Tail);
                self.selection.clear();
            }
            if message["type"] == "answered" {
                self.answer.clear();
            }
            self.sync_list();
            return;
        }
        match message["type"].as_str().unwrap_or_default() {
            "init" => {
                self.facts.has_folder = message["hasFolder"] == true;
                self.facts.trusted = message["trusted"] == true;
                self.facts.folder = text(&message["folder"]);
                self.mode = Mode::from(&message["draft"]["mode"]);
                if let Some(draft) = message["draft"]["text"].as_str().filter(|draft| !draft.is_empty()) {
                    self.message.set(draft.to_owned());
                }
            }
            "story" => self.retell(message, cx),
            "title" => self.facts.title = message["title"].as_str().map(str::to_owned),
            "account" => {
                self.facts.signed_in = message["signedIn"].as_bool();
                self.facts.sign_in_url = None;
                self.facts.tiers = list_of(&message["tiers"]).map(text).collect();
                self.facts.tier = text(&message["tier"]);
                self.facts.sign_in_failed = message["error"].as_str().map(str::to_owned);
            }
            "trusted" => self.facts.trusted = true,
            "models" => {
                self.facts.models = list_of(&message["models"]).map(|model| (text(&model["id"]), text(&model["label"]), text(&model["hint"]))).collect();
                self.facts.model = message["chosen"].as_str().map(str::to_owned);
            }
            "free" => self.free_ai = message["value"] == true,
            "signInUrl" => self.facts.sign_in_url = message["url"].as_str().map(str::to_owned),
            "usage" => self.facts.usage = message["usage"].clone(),
            "skills" => self.facts.skills = list_of(&message["skills"]).map(|skill| (text(&skill["name"]), text(&skill["description"]))).collect(),
            "sessions" => self.facts.sessions = list_of(&message["sessions"]).map(|row| Session { id: row["id"].clone(), title: text(&row["title"]), updated: row["updatedAt"].as_f64().unwrap_or_default(), open: row["open"] == true }).collect(),
            "cloud" => {
                self.facts.cloud = message["allowed"] == true;
                self.facts.run = message["run"].is_object().then(|| {
                    let run = &message["run"];
                    let note = if run["status"] == "waiting" { &run["waitingFor"] } else { &run["error"] };
                    CloudRun { status: text(&run["status"]), name: text(&run["name"]), minutes: run["minutes"].as_f64().unwrap_or_default().round() as i64, note: text(note), shown: run["shown"] == true, busy: run["busy"].as_str().map(str::to_owned) }
                });
            }
            "always" => self.facts.always = message["run"].is_object().then(|| (text(&message["run"]["name"]), text(&message["run"]["status"]))),
            "taken" => {
                self.message.clear();
                self.pictures.clear();
                self.files.clear();
                self.saving = None;
            }
            "attach" => {
                let paths: Vec<_> = list_of(&message["paths"]).map(|path| text(path).into()).collect();
                self.take_paths(&paths, cx);
            }
            "showHistory" => self.show_history(cx),
            "computerUse" => self.facts.computer = message["value"] == true,
            "autoApprove" => self.facts.runs_freely = message["value"] == true,
            "files" => self.offer_files(message),
            "image" => self.take_data_url(message["url"].as_str().unwrap_or_default(), cx),
            "changes" => self.facts.changed = list_of(&message["files"]).map(|file| Changed { path: text(&file["path"]), status: text(&file["status"]) }).collect(),
            "queued" => self.facts.queued.push(Waiting { id: message["id"].clone(), text: text(&message["text"]) }),
            "unqueued" | "delivered" => self.facts.queued.retain(|waiting| waiting.id != message["id"]),
            "queueOrder" => {
                let place = |waiting: &Waiting| list_of(&message["ids"]).position(|id| *id == waiting.id);
                self.facts.queued.sort_by_key(place);
            }
            "returned" => {
                list_of(&message["images"]).filter_map(Value::as_str).for_each(|url| self.take_data_url(url, cx));
                if message["all"] == true {
                    self.facts.queued.clear();
                }
                let words: Vec<String> = list_of(&message["texts"]).map(text).chain([self.message.input.value.clone()]).filter(|text| !text.is_empty()).collect();
                self.set_message(words.join("\n"), cx);
            }
            "busy" => self.set_busy(message["busy"] == true, message["since"].as_f64(), cx),
            // What the model does before anything of it can be shown: thinks, waits, or writes a long file.
            "doing" if self.busy && self.story.asks.is_empty() => self.story.doing = text(&message["text"]),
            "quote" => {
                let words: Vec<String> = [self.message.input.value.clone(), text(&message["text"])].into_iter().filter(|text| !text.is_empty()).collect();
                self.set_message(words.join("\n"), cx);
            }
            _ => {}
        }
    }

    /// The whole conversation so far, or another one.
    fn retell(&mut self, message: &Value, cx: &mut Context<Self>) {
        self.story = Story::default();
        for event in list_of(&message["events"]) {
            self.story.apply(event);
        }
        let busy = message["busy"] == true;
        if !busy {
            self.story.settle();
        }
        self.selection.clear();
        self.scrolls.clear();
        self.facts.queued = list_of(&message["queued"]).map(|waiting| Waiting { id: waiting["id"].clone(), text: text(&waiting["text"]) }).collect();
        if message["reset"] == true {
            self.facts.changed.clear();
        }
        self.story.changed.clear();
        self.list.reset(self.story.items.len() + 1);
        self.list.set_follow_mode(FollowMode::Tail);
        self.set_busy(busy, message["since"].as_f64(), cx);
        self.focus_soon |= self.tab || message["reset"] == true;
    }

    fn set_busy(&mut self, busy: bool, since: Option<f64>, cx: &mut Context<Self>) {
        self.busy = busy;
        self.since = since.unwrap_or_else(now);
        self.list.remeasure_items(self.story.items.len()..self.story.items.len() + 1);
        if !busy {
            self.clock = None;
            return;
        }
        self.story.doing = if self.story.asks.is_empty() { "Thinking" } else { "Waiting for you" }.into();
        self.clock = Some(cx.spawn(async move |chat, cx| {
            loop {
                cx.background_executor().timer(Duration::from_secs(1)).await;
                if chat.update(cx, |_, cx| cx.notify()).is_err() {
                    return;
                }
            }
        }));
    }

    /// The list hears which items came and which changed. Its last item is the line of what is going on.
    fn sync_list(&mut self) {
        let (listed, items) = (self.list.item_count() - 1, self.story.items.len());
        if items > listed {
            self.list.splice(listed..listed, items - listed);
        }
        for index in std::mem::take(&mut self.story.changed) {
            if index < listed {
                self.list.remeasure_items(index..index + 1);
            }
        }
    }

    /// The person opened or closed part of an item: what they pressed stays where it is, also at the end.
    fn item_folded(&self, index: usize, cx: &mut Context<Self>) {
        self.list.pause_following_tail();
        self.item_changed(index, cx);
    }

    fn item_changed(&self, index: usize, cx: &mut Context<Self>) {
        self.list.remeasure_items(index..index + 1);
        cx.notify();
    }

    // ---- What the person does ----------------------------------------------------------------------------------------

    fn open_target(&self, target: &Target, cx: &mut Context<Self>) {
        match target {
            Target::Page(url) => self.open_page(url, cx),
            Target::File(path) => self.post(json!({ "type": "openFile", "path": path }), cx),
        }
    }

    fn open_page(&self, url: &str, cx: &mut Context<Self>) {
        self.post(json!({ "type": "openExternal", "url": url }), cx);
    }

    fn copy(&mut self, key: SharedString, text: String, cx: &mut Context<Self>) {
        cx.write_to_clipboard(ClipboardItem::new_string(text));
        let task = cx.spawn(async move |chat, cx| {
            cx.background_executor().timer(Duration::from_millis(1400)).await;
            let _ = chat.update(cx, |chat, cx| {
                chat.copied = None;
                cx.notify();
            });
        });
        self.copied = Some((key, task));
        cx.notify();
    }

    fn was_copied(&self, key: &str) -> bool {
        self.copied.as_ref().is_some_and(|(copied, _)| copied == key)
    }

    fn set_mode(&mut self, mode: Mode, cx: &mut Context<Self>) {
        self.mode = mode;
        self.save_draft(cx);
        cx.notify();
    }

    fn set_message(&mut self, words: String, cx: &mut Context<Self>) {
        self.message.set(words);
        self.focus_soon = true;
        self.save_draft(cx);
        cx.notify();
    }

    /// The other view of the chat, and this one after a restart, open with what was being written.
    fn save_draft(&mut self, cx: &mut Context<Self>) {
        self.saving = Some(cx.spawn(async move |chat, cx| {
            cx.background_executor().timer(Duration::from_millis(250)).await;
            let _ = chat.update(cx, |chat, cx| chat.post(json!({ "type": "draft", "text": chat.message.input.value, "mode": chat.mode.id() }), cx));
        }));
    }

    fn written(&self) -> bool {
        !self.message.input.value.trim().is_empty() || !self.pictures.is_empty() || !self.files.is_empty()
    }

    fn images(&self) -> Vec<Value> {
        self.pictures.iter().map(|picture| json!({ "type": "image/jpeg", "data": picture.data })).collect()
    }

    /// What is written goes along, and stays here until the extension says it was taken.
    fn go_to_cloud(&self, cx: &mut Context<Self>) {
        self.post(json!({ "type": "cloudStart", "text": self.message.input.value, "mode": self.mode.id(), "images": self.images(), "files": self.files }), cx);
    }

    fn in_cloud(&self) -> bool {
        self.facts.run.as_ref().is_some_and(|run| run.shown)
    }

    fn send(&self, words: &str, cx: &mut Context<Self>) {
        let images = self.images();
        self.post(json!({ "type": "prompt", "text": words, "mode": self.mode.id(), "images": images, "files": self.files }), cx);
    }

    /// The message waits in the free AI's box in the browser, for the person to send there.
    fn ask_free_ai(&self, words: &str, cx: &mut Context<Self>) {
        self.post(json!({ "type": "freeAi", "text": words, "mode": self.mode.id(), "images": self.images(), "files": self.files }), cx);
    }

    /// Starts to listen to the person, or stops.
    fn dictate(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.listening.take().is_some() {
            return cx.notify();
        }
        window.focus(&self.message.focus.clone(), cx);
        cx.spawn(async move |chat, cx| {
            use futures::StreamExt as _;
            let (heard, mut hears) = futures::channel::mpsc::unbounded();
            // After this press: macOS asks the focused text box for its text at once.
            let started = chat.update(cx, |chat, cx| {
                chat.listening = crate::dictation::start(move |what| {
                    let _ = heard.unbounded_send(what);
                });
                cx.notify();
            });
            while let (Ok(()), Some(what)) = (&started, hears.next().await) {
                let _ = chat.update(cx, |chat, cx| chat.hear(what, cx));
            }
        })
        .detach();
    }

    fn hear(&mut self, what: crate::dictation::Heard, cx: &mut Context<Self>) {
        match what {
            crate::dictation::Heard::Words(words) => self.edit_field(FieldId::Message, cx, |field| {
                let gap = field.before().chars().next_back().is_some_and(|c| !c.is_whitespace());
                field.input.insert(None, &format!("{}{}", if gap { " " } else { "" }, words.trim()));
            }),
            crate::dictation::Heard::Over(trouble) => {
                self.listening = None;
                if let Some(trouble) = trouble {
                    self.receive(&json!({ "type": "notice", "text": trouble.words }), cx);
                    if let Some(page) = trouble.settings {
                        cx.open_url(page);
                    }
                }
            }
        }
        cx.notify();
    }

    fn submit(&mut self, cx: &mut Context<Self>) {
        if !self.written() || !self.ready() {
            return;
        }
        self.menu = None;
        let words = self.message.input.value.trim();
        let words = match (words.is_empty(), self.files.is_empty()) {
            (false, _) => words,
            (true, false) => "Look at what I attached.",
            (true, true) => "Look at this image.",
        };
        // In the cloud the model there answers.
        if self.free_ai && !self.in_cloud() {
            self.ask_free_ai(words, cx);
        } else {
            self.send(words, cx);
        }
        self.listening = None;
        self.message.clear();
        self.pictures.clear();
        self.files.clear();
        self.saving = None;
        self.list.set_follow_mode(FollowMode::Tail);
        cx.notify();
    }

    fn answer_ask(&self, id: &Value, value: Value, cx: &mut Context<Self>) {
        self.post(json!({ "type": "answer", "id": id, "value": value }), cx);
    }

    fn show_history(&mut self, cx: &mut Context<Self>) {
        self.history = true;
        self.asking = None;
        self.menu = None;
        self.search.clear();
        self.focus_soon = true;
        cx.notify();
    }

    fn close_history(&mut self, cx: &mut Context<Self>) {
        self.history = false;
        self.focus_soon = true;
        cx.notify();
    }

    fn ask_about(&mut self, session: &Session, asks: Asks, window: &mut Window, cx: &mut Context<Self>) {
        self.asking = Some((session.id.clone(), asks));
        if asks == Asks::Name {
            self.title.set(session.title.clone());
            self.title.input.select_all();
            window.focus(&self.title.focus.clone(), cx);
        } else {
            // The pressed button is gone from the row: Escape still has to reach the chat.
            window.focus(&self.focus.clone(), cx);
        }
        cx.notify();
    }

    /// Goes back to the list, from a name or a question about a chat.
    fn stop_asking(&mut self, cx: &mut Context<Self>) {
        self.asking = None;
        self.focus_soon = true;
        cx.notify();
    }

    fn rename_chat(&mut self, cx: &mut Context<Self>) {
        let Some((id, Asks::Name)) = self.asking.clone() else { return };
        let title = self.title.input.value.trim().to_owned();
        if !title.is_empty() {
            // Shown at once; the engine's list follows.
            self.facts.sessions.iter_mut().filter(|row| row.id == id).for_each(|row| row.title = title.clone());
            self.post(json!({ "type": "renameChat", "id": id, "title": title }), cx);
        }
        self.stop_asking(cx);
    }

    fn delete_chat(&mut self, id: &Value, cx: &mut Context<Self>) {
        self.facts.sessions.retain(|row| row.id != *id);
        self.post(json!({ "type": "deleteChat", "id": id }), cx);
        self.stop_asking(cx);
    }

    /// Escape: the menu goes first, then a name or question in the history, then the history.
    fn key(&mut self, key: &Keystroke, cx: &mut Context<Self>) -> bool {
        if key.key != "escape" || (self.menu.is_none() && !self.history) {
            return false;
        }
        if self.menu.take().is_none() {
            if self.asking.is_some() { self.stop_asking(cx) } else { self.close_history(cx) }
        }
        cx.notify();
        true
    }

    fn field_key(&mut self, id: FieldId, key: &Keystroke, window: &mut Window, cx: &mut Context<Self>) {
        if self.field(id).composing() {
            return;
        }
        let plain = !key.modifiers.modified();
        let shift = key.modifiers.shift && !key.modifiers.control && !key.modifiers.alt && !key.modifiers.platform;
        let handled = match key.key.as_str() {
            "up" | "down" if plain && self.menu.is_some() => {
                let menu = self.menu.as_mut().expect("checked above");
                let count = menu.rows.len();
                menu.picked = (menu.picked + if key.key == "down" { 1 } else { count - 1 }) % count;
                self.scrolls.entry("menu".into()).or_default().scroll_to_item(menu.picked);
                cx.notify();
                true
            }
            "enter" | "tab" if plain && self.menu.is_some() => {
                let menu = self.menu.take().expect("checked above");
                (menu.rows[menu.picked].act.clone())(self, window, cx);
                cx.notify();
                true
            }
            "tab" if shift && id == FieldId::Message => {
                let at = Mode::ALL.iter().position(|mode| *mode == self.mode).unwrap_or(0);
                self.set_mode(Mode::ALL[(at + 1) % Mode::ALL.len()], cx);
                true
            }
            "enter" if shift && id == FieldId::Message => {
                self.edit_field(id, cx, |field| field.input.insert(None, "\n"));
                true
            }
            "enter" if plain => {
                match id {
                    FieldId::Message => {
                        // Enter on an empty box answers what PiPilot is asking.
                        let allow = (!self.written()).then(|| self.story.asks.iter().find(|ask| matches!(ask.kind, story::AskKind::Permission { .. })).map(|ask| ask.id.clone())).flatten();
                        match allow {
                            Some(ask) => self.answer_ask(&ask, json!("allow"), cx),
                            None => self.submit(cx),
                        }
                    }
                    FieldId::Answer => self.finish_question(cx),
                    FieldId::Title => self.rename_chat(cx),
                    FieldId::Search => {
                        if let Some(row) = self.found_sessions().first() {
                            self.open_session(row.id.clone(), cx);
                        }
                    }
                }
                true
            }
            _ => {
                let mut taken = false;
                if self.field(id).input.value.is_empty() && matches!(key.key.as_str(), "backspace" | "delete" | "left" | "right" | "up" | "down" | "home" | "end") {
                    taken = true;
                } else {
                    self.edit_field(id, cx, |field| taken = field.key(key));
                }
                taken
            }
        };
        if handled {
            cx.stop_propagation();
        }
    }

    fn field_edited(&mut self, id: FieldId, changed: bool, cx: &mut Context<Self>) {
        if id != FieldId::Message {
            return;
        }
        if changed {
            self.save_draft(cx);
        }
        self.suggest(cx);
    }

    /// The question's own words and the choices made.
    fn finish_question(&mut self, cx: &mut Context<Self>) {
        let Some((id, chosen)) = self.story.asks.iter().find_map(|ask| match &ask.kind {
            story::AskKind::Question { options, chosen, .. } => Some((ask.id.clone(), chosen.iter().map(|index| options[*index].0.clone()).collect::<Vec<_>>())),
            _ => None,
        }) else {
            return;
        };
        let own = self.answer.input.value.trim().to_owned();
        let value: Vec<String> = chosen.into_iter().chain([own]).filter(|text| !text.is_empty()).collect();
        if !value.is_empty() {
            self.answer_ask(&id, json!(value), cx);
        }
    }

    fn found_sessions(&self) -> Vec<Session> {
        let wanted = self.search.input.value.to_lowercase();
        self.facts.sessions.iter().filter(|row| row.title.to_lowercase().contains(&wanted)).cloned().collect()
    }

    fn open_session(&mut self, id: Value, cx: &mut Context<Self>) {
        self.history = false;
        self.focus_soon = true;
        self.post(json!({ "type": "open", "id": id }), cx);
        cx.notify();
    }
}

impl Workbench {
    /// The chat of a panel that shows for the first time: from here on it hears the extension's messages, and it asks for
    /// everything said so far.
    pub(super) fn create_chat(&mut self, handle: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(panel) = self.webview_panel_mut(handle) else { return };
        let tab = panel.view_type != VIEWS[0];
        let ink = Ink::new(self, tab, window);
        let chat = cx.new(|cx| Chat::new(tab, ink, cx));
        let to = handle.to_owned();
        cx.subscribe(&chat, move |workbench, _, Post(message), _| {
            workbench.host.send("ExtHostWebviews", "$onMessage", vec![json!(to), json!(message.to_string()), json!([])]);
        })
        .detach();
        let panel = self.webview_panel_mut(handle).expect("found above");
        panel.chat = Some(chat);
        self.open_chat(handle, cx);
    }

    /// As a page does once it loads, also when a new extension host takes the panel over.
    pub(super) fn open_chat(&mut self, handle: &str, cx: &mut Context<Self>) {
        let Some(panel) = self.webview_panel_mut(handle) else { return };
        let Some(chat) = panel.chat.clone() else { return };
        let waiting = panel.first_load_messages.take().unwrap_or_default();
        chat.update(cx, |chat, cx| {
            chat.post(json!({ "type": "ready" }), cx);
            waiting.iter().for_each(|message| chat.receive(&chat_message(&message["message"]), cx));
        });
    }

    /// Runs each render: the chats follow the theme and tell which of them has the keyboard.
    pub(super) fn update_chats(&mut self, window: &Window, cx: &mut Context<Self>) {
        let chats: Vec<Entity<Chat>> = self.webview_panels.panels.iter().filter_map(|panel| panel.chat.clone()).collect();
        for chat in chats {
            let ink = Ink::new(self, chat.read(cx).tab, window);
            chat.update(cx, |chat, cx| chat.set_ink(ink, cx));
        }
        for panel in &mut self.webview_panels.panels {
            if let Some(chat) = &panel.chat {
                panel.focused = chat.read(cx).focus.contains_focused(window, cx);
            }
        }
    }

    /// The chat with the keyboard is in an IME composition: the IME owns the keys.
    pub(super) fn chat_composing(&self, window: &Window, cx: &gpui::App) -> bool {
        self.focused_chat(window, cx).is_some_and(|chat| {
            let chat = chat.read(cx);
            [&chat.message, &chat.answer, &chat.search].iter().any(|field| field.composing())
        })
    }

    pub(super) fn focused_chat(&self, window: &Window, cx: &gpui::App) -> Option<Entity<Chat>> {
        self.webview_panels.panels.iter().filter_map(|panel| panel.chat.as_ref()).find(|chat| chat.read(cx).focus.contains_focused(window, cx)).cloned()
    }
}

/// A webview message as posted: JSON text, or the value itself.
pub(super) fn chat_message(message: &Value) -> Value {
    message.as_str().and_then(|text| serde_json::from_str(text).ok()).unwrap_or_else(|| message.clone())
}

pub(super) fn focus_chat(chat: &Entity<Chat>, window: &mut Window, cx: &mut gpui::App) {
    let focus = chat.read(cx).message.focus.clone();
    window.focus(&focus, cx);
}

#[cfg(test)]
mod tests;
