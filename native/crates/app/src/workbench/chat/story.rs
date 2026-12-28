//! The conversation as the extension tells it: its events (extensions/builtin/pipilot/chat-host.js) become the items the
//! chat draws, with no knowledge of how.

use std::collections::HashMap;
use std::sync::Arc;

use base64::Engine as _;
use gpui::{Image, ImageFormat};
use serde_json::Value;

use super::code::{Change, Sign};
use super::markdown::{self, Block};
use super::tools::{self, Kind, Look};

#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub enum Mode {
    #[default]
    Agent,
    Plan,
    Ask,
}

impl Mode {
    pub const ALL: [Mode; 3] = [Mode::Agent, Mode::Plan, Mode::Ask];

    pub fn id(self) -> &'static str {
        match self {
            Mode::Agent => "agent",
            Mode::Plan => "plan",
            Mode::Ask => "ask",
        }
    }

    pub fn from(value: &Value) -> Mode {
        Mode::ALL.into_iter().find(|mode| value == mode.id()).unwrap_or_default()
    }

    pub fn label(self) -> &'static str {
        match self {
            Mode::Agent => "Agent",
            Mode::Plan => "Plan",
            Mode::Ask => "Ask",
        }
    }
}

#[derive(Clone, Default)]
pub struct Prompt {
    pub text: String,
    pub words: Vec<Block>,
    pub mode: Mode,
    pub images: Vec<Arc<Image>>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum State {
    Live,
    Done,
    Failed,
    Skipped,
}

/// One tool call.
pub struct Step {
    pub call: String,
    pub look: Look,
    /// The title the agent wrote for it, or what a command says it is for.
    pub about: Option<String>,
    pub lines: Vec<Change>,
    pub added: usize,
    pub removed: usize,
    pub output: String,
    pub state: State,
    pub open: bool,
}

impl Step {
    pub fn title(&self) -> &str {
        self.about.as_deref().unwrap_or(if self.state == State::Live { &self.look.doing } else { &self.look.done })
    }

    /// Whether there is more of it to unfold.
    pub fn unfolds(&self) -> bool {
        self.state != State::Skipped && !self.opens_file() && (!self.lines.is_empty() || !self.output.is_empty() || self.look.kind == Kind::Run)
    }

    /// A file that was only read opens in the editor instead.
    pub fn opens_file(&self) -> bool {
        self.look.kind == Kind::Explore && self.look.file.is_some()
    }
}

/// Steps that follow each other share one fold, titled as the newest of them; a step on its own is just its row.
pub struct Steps {
    pub steps: Vec<Step>,
    pub grouped: bool,
    pub live: bool,
    pub open: bool,
    /// The person opened or closed it: it no longer folds by itself.
    pub touched: bool,
}

pub enum Item {
    User(Prompt),
    Reply { text: String, blocks: Option<Vec<Block>> },
    Steps(Steps),
    Answered { question: String, answer: String },
    Problem { text: String, plans: bool },
    Notice(String),
    /// "Build this plan", under a plan.
    Build,
    Done { ms: f64, reply: String },
    /// Taken back; its place stays, so that the other items keep theirs.
    Gone,
}

#[derive(Clone, PartialEq, Debug)]
pub struct Todo {
    pub text: String,
    pub doing: String,
    pub status: Status,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Status {
    Waiting,
    Doing,
    Done,
}

pub enum AskKind {
    Permission { look: Look, lines: Vec<Change>, text: String, code: Option<&'static str>, once: bool },
    Question { options: Vec<(String, String)>, many: bool, free: bool, number: bool, chosen: Vec<usize> },
}

pub struct Ask {
    pub id: Value,
    pub title: String,
    pub kind: AskKind,
}

#[derive(Default)]
pub struct Story {
    pub items: Vec<Item>,
    /// A step that is not shown came after the last words: the next ones are another paragraph.
    paused: bool,
    /// The items that changed since they were last drawn.
    pub changed: Vec<usize>,
    pub todos: Vec<Todo>,
    pub asks: Vec<Ask>,
    pub doing: String,
    pub last_prompt: Option<Prompt>,
    /// Each running call's item.
    calls: HashMap<String, usize>,
    /// The questions that wait for their answer, by call.
    questions: Vec<String>,
    last_title: Option<String>,
}

pub fn picture(value: &Value) -> Option<Arc<Image>> {
    let format = match value["type"].as_str()? {
        "image/png" => ImageFormat::Png,
        "image/webp" => ImageFormat::Webp,
        "image/gif" => ImageFormat::Gif,
        _ => ImageFormat::Jpeg,
    };
    let bytes = base64::engine::general_purpose::STANDARD.decode(value["data"].as_str()?).ok()?;
    Some(Arc::new(Image::from_bytes(format, bytes)))
}

fn text(value: &Value) -> String {
    value.as_str().unwrap_or_default().to_owned()
}

impl Story {
    /// The event of a conversation, or false when it is not one.
    pub fn apply(&mut self, message: &Value) -> bool {
        match message["type"].as_str().unwrap_or_default() {
            "user" => self.user(message),
            "text" => self.text(&text(&message["text"])),
            "tool" => self.tool(message),
            "toolResult" => self.result(message),
            "permission" => self.permission(message),
            "question" => self.question(message),
            "answered" => {
                self.asks.retain(|ask| ask.id != message["id"]);
                self.doing = "Working".into();
            }
            "error" => {
                let text = text(&message["text"]);
                let lower = text.to_lowercase();
                let code = |code: &str| lower.split(|c: char| !c.is_alphanumeric()).any(|word| word == code);
                self.push(Item::Problem { plans: code("402") || code("429") || lower.contains("limit") || lower.contains("quota"), text });
            }
            "notice" => self.push(Item::Notice(text(&message["text"]))),
            "end" => self.end(message["ms"].as_f64().unwrap_or_default()),
            _ => return false,
        }
        true
    }

    /// Another item, which ends the run of steps before it.
    fn push(&mut self, item: Item) {
        self.end_group();
        self.changed.push(self.items.len());
        self.items.push(item);
    }

    /// Closes the run of steps. It folds to its title, unless the person opened or closed it.
    fn end_group(&mut self) {
        let last = self.items.len().saturating_sub(1);
        if let Some(Item::Steps(group)) = self.items.last_mut()
            && group.live
        {
            group.live = false;
            group.open &= group.touched;
            self.changed.push(last);
        }
    }

    fn user(&mut self, message: &Value) {
        self.paused = false;
        let text = text(&message["text"]);
        let prompt = Prompt { words: markdown::words(&text), text, mode: Mode::from(&message["mode"]), images: message["images"].as_array().into_iter().flatten().filter_map(picture).collect() };
        self.last_prompt = Some(prompt.clone());
        self.push(Item::User(prompt));
    }

    fn text(&mut self, more: &str) {
        if let Some(Item::Reply { text, blocks }) = self.items.last_mut() {
            if std::mem::take(&mut self.paused) {
                text.push_str("\n\n");
            }
            text.push_str(more);
            *blocks = None;
            self.changed.push(self.items.len() - 1);
        } else if !more.trim().is_empty() {
            self.push(Item::Reply { text: more.to_owned(), blocks: None });
        } else {
            return;
        }
        self.doing = "Writing".into();
    }

    /// The title the agent wrote for a step (the SDK asks for one with every tool call), or nothing when it left it out or
    /// repeated the one before, as the web builder does it. It never stands in for what a permission question shows.
    fn titled(&mut self, input: &Value) -> Option<String> {
        let words = input["title"].as_str()?.split_whitespace().collect::<Vec<_>>().join(" ");
        let title = if words.chars().count() > 70 {
            let cut: String = words.chars().take(69).collect();
            format!("{}…", cut.rsplit_once(' ').map_or(cut.as_str(), |(whole, _)| whole))
        } else {
            words
        };
        if title.is_empty() || self.last_title.as_ref() == Some(&title) {
            return None;
        }
        self.last_title = Some(title.clone());
        Some(title)
    }

    fn tool(&mut self, message: &Value) {
        let (name, input, call) = (message["name"].as_str().unwrap_or_default(), &message["input"], text(&message["id"]));
        let look = tools::look(name, input);
        self.paused = matches!(look.kind, Kind::Todo | Kind::Hidden);
        match look.kind {
            Kind::Todo => return self.plan(&input["todos"]),
            Kind::Hidden => return self.questions.push(call),
            _ => {}
        }
        let lines = if look.kind == Kind::Edit { tools::changes_of(name, input) } else { Vec::new() };
        let count = |sign| lines.iter().filter(|(kind, _)| *kind == sign).count();
        let about = self.titled(input).or_else(|| (look.kind == Kind::Run).then(|| input["description"].as_str().map(str::to_owned)).flatten()).filter(|about| !about.is_empty());
        self.doing = about.clone().unwrap_or_else(|| format!("{} {}", look.doing, look.detail).trim().chars().take(80).collect());
        let step = Step { call: call.clone(), about, added: count(Sign::Added), removed: count(Sign::Removed), lines, look, output: String::new(), state: State::Live, open: false };
        let index = match self.items.last_mut() {
            Some(Item::Steps(group)) if group.live => {
                group.grouped = true;
                group.steps.push(step);
                self.items.len() - 1
            }
            _ => {
                self.items.push(Item::Steps(Steps { steps: vec![step], grouped: false, live: true, open: true, touched: false }));
                self.items.len() - 1
            }
        };
        self.changed.push(index);
        self.calls.insert(call, index);
    }

    fn result(&mut self, message: &Value) {
        let call = text(&message["id"]);
        let output = text(&message["text"]);
        self.doing = "Thinking".into();
        if let Some(at) = self.questions.iter().position(|question| *question == call) {
            self.questions.remove(at);
            if let Some((question, answer)) = output.strip_prefix("User answered \"").and_then(|text| text.split_once("\" → ")).filter(|(_, answer)| !answer.is_empty()) {
                self.push(Item::Answered { question: question.to_owned(), answer: answer.to_owned() });
            }
            return;
        }
        let Some(index) = self.calls.remove(&call) else { return };
        let Some(Item::Steps(group)) = self.items.get_mut(index) else { return };
        let Some(at) = group.steps.iter().rposition(|step| step.call == call) else { return };
        // A refusal by the mode or by the person is not a failure to look at.
        if output.starts_with("Permission denied: Not allowed in") {
            group.steps.remove(at);
            if group.steps.is_empty() {
                self.items[index] = Item::Gone;
            }
        } else if output.starts_with("Permission denied: The user declined") {
            group.steps[at].state = State::Skipped;
        } else {
            let failed = message["isError"] == true;
            let step = &mut group.steps[at];
            step.state = if failed { State::Failed } else { State::Done };
            if !output.trim().is_empty() && !step.opens_file() && (failed || step.look.kind != Kind::Edit) {
                if failed {
                    step.lines.clear();
                }
                step.output = output;
            }
        }
        self.changed.push(index);
    }

    fn plan(&mut self, list: &Value) {
        let Some(list) = list.as_array().filter(|list| !list.is_empty()) else { return };
        let status = |value: &Value| match value.as_str() {
            Some("completed") => Status::Done,
            Some("in_progress") => Status::Doing,
            _ => Status::Waiting,
        };
        self.todos = list.iter().map(|todo| Todo { text: text(&todo["content"]), doing: todo["activeForm"].as_str().or(todo["content"].as_str()).unwrap_or_default().to_owned(), status: status(&todo["status"]) }).collect();
    }

    fn permission(&mut self, message: &Value) {
        let (tool, input) = (message["tool"].as_str().unwrap_or_default(), &message["input"]);
        let look = tools::look(tool, input);
        let title = match look.kind {
            Kind::Edit => format!("{} {}?", [("Writing", "Write"), ("Deleting", "Delete")].into_iter().find(|(doing, _)| *doing == look.doing).map_or("Edit", |(_, verb)| verb), look.detail),
            Kind::Run => "Run this command?".into(),
            _ => look.question.clone().unwrap_or_else(|| format!("{}?", look.done)),
        };
        let lines = if look.kind == Kind::Edit { tools::changes_of(tool, input) } else { Vec::new() };
        let code = if look.kind == Kind::Run { Some("sh") } else { input["code"].is_string().then_some("js") };
        let shown = if look.kind == Kind::Run { text(&input["command"]) } else { tools::asked(tool, input) };
        self.asks.push(Ask { id: message["id"].clone(), title, kind: AskKind::Permission { look, lines, text: shown, code, once: message["once"] == true } });
        self.doing = "Waiting for you".into();
    }

    fn question(&mut self, message: &Value) {
        let question = &message["question"];
        let options: Vec<_> = question["options"].as_array().into_iter().flatten().map(|option| (text(&option["label"]), text(&option["description"]))).collect();
        let many = question["multiSelect"] == true;
        let free = options.is_empty() || question["allowOther"] != false || many;
        self.asks.push(Ask { id: message["id"].clone(), title: text(&question["question"]), kind: AskKind::Question { options, many, free, number: question["inputType"] == "number", chosen: Vec::new() } });
        self.doing = "Waiting for you".into();
    }

    /// Everything still open is over: a finished turn, or the end of a saved chat, which has no such marks.
    pub fn settle(&mut self) {
        self.end_group();
        self.questions.clear();
        for (call, index) in std::mem::take(&mut self.calls) {
            if let Some(Item::Steps(group)) = self.items.get_mut(index)
                && let Some(step) = group.steps.iter_mut().rfind(|step| step.call == call)
            {
                step.state = State::Done;
                self.changed.push(index);
            }
        }
    }

    fn end(&mut self, ms: f64) {
        self.settle();
        self.asks.clear();
        if self.items.is_empty() {
            return;
        }
        let turn = self.items.iter().rposition(|item| matches!(item, Item::User(_))).unwrap_or(0);
        let reply = self.items[turn..].iter().rev().find_map(|item| if let Item::Reply { text, .. } = item { Some(text.clone()) } else { None }).unwrap_or_default();
        if !reply.is_empty() && self.last_prompt.as_ref().is_some_and(|prompt| prompt.mode == Mode::Plan) {
            self.push(Item::Build);
        }
        self.push(Item::Done { ms, reply });
    }

    pub fn has_turns(&self) -> bool {
        !self.items.is_empty()
    }

    pub fn plan_finished(&self) -> bool {
        self.todos.iter().all(|todo| todo.status == Status::Done)
    }
}
