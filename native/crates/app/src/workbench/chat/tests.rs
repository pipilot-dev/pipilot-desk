use std::cell::RefCell;
use std::path::Path;
use std::rc::Rc;

use gpui::{Entity, Modifiers, TestAppContext, VisualTestContext, point, px, size};
use serde_json::{Value, json};

use super::code::{Paint, Sign, changes, language_of, paint};
use super::markdown::{Block, Mark, Target, parse, words};
use super::story::{AskKind, Item, State, Story};
use super::*;
use crate::workbench::Workbench;

type Sent = Rc<RefCell<Vec<Value>>>;

/// A window whose editor shows PiPilot's tab, and what the tab posts to the extension.
fn open(cx: &mut TestAppContext) -> (Entity<Workbench>, Entity<Chat>, Sent, &mut VisualTestContext) {
    let app_root = Path::new(env!("VSCODE_SRC")).to_path_buf();
    let themes = exthost::scan::scan_extension(&app_root.join("extensions/theme-defaults"), true).unwrap();
    let theme = crate::theme::load_theme(&[themes], "Dark Modern").unwrap();
    let host = crate::host_sync::HostSync::new(std::sync::mpsc::channel().0);
    let (workbench, cx) = cx.add_window_view(|_, cx| Workbench::new(theme, app_root, None, crate::languages::Languages::new(&[]), crate::default_settings(), host, cx));
    cx.simulate_resize(size(px(1200.), px(900.)));
    let init = json!({ "title": "PiPilot", "panelOptions": {}, "webviewOptions": {} });
    let request = |method: &str, args: Vec<Value>, cx: &mut VisualTestContext| workbench.update_in(cx, |workbench, window, cx| drop(workbench.handle_webview_request(method, &args, window, cx)));
    request("$createWebviewPanel", vec![json!({ "id": "pipilot.pipilot" }), json!("h1"), json!("pipilot.chatTab"), init, json!({})], cx);
    request("$setHtml", vec![json!("h1"), json!("<!doctype html>")], cx);
    cx.run_until_parked();
    let chat = workbench.read_with(cx, |workbench, _| workbench.webview_panels.panels[0].chat.clone()).expect("the chat is drawn without a webview");
    let sent = Sent::default();
    let heard = sent.clone();
    cx.update(|_, cx| cx.subscribe(&chat, move |_, Post(message), _| heard.borrow_mut().push(message.clone())).detach());
    for message in [
        json!({ "type": "init", "hasFolder": true, "trusted": true, "folder": "demo", "draft": { "text": "", "mode": "agent" } }),
        json!({ "type": "account", "signedIn": true, "tiers": ["nitro", "pilot", "lite"], "tier": "nitro" }),
        json!({ "type": "story", "events": [], "queued": [], "busy": false }),
    ] {
        request("$postMessage", vec![json!("h1"), message.to_string().into()], cx);
    }
    cx.run_until_parked();
    (workbench, chat, sent, cx)
}

fn tell(chat: &Entity<Chat>, messages: &[Value], cx: &mut VisualTestContext) {
    chat.update(cx, |chat, cx| messages.iter().for_each(|message| chat.receive(message, cx)));
    cx.run_until_parked();
}

fn told(messages: &[Value]) -> Story {
    let mut story = Story::default();
    messages.iter().for_each(|message| assert!(story.apply(message), "{message}"));
    story
}

fn tool(id: &str, name: &str, input: Value) -> Value {
    json!({ "type": "tool", "id": id, "name": name, "input": input })
}

fn result(id: &str, text: &str, failed: bool) -> Value {
    json!({ "type": "toolResult", "id": id, "text": text, "isError": failed })
}

fn steps(story: &Story, index: usize) -> &super::story::Steps {
    match &story.items[index] {
        Item::Steps(steps) => steps,
        _ => panic!("item {index} is not a run of steps"),
    }
}

#[test]
fn steps_share_a_fold_titled_by_the_newest() {
    let mut story = told(&[
        json!({ "type": "user", "text": "Go", "mode": "agent" }),
        tool("1", "read_file", json!({ "path": "index.html", "title": "Reading the home page" })),
        result("1", "<html>", false),
    ]);
    assert!(!steps(&story, 1).grouped, "a step on its own is its row");
    story.apply(&tool("2", "bash", json!({ "command": "ls", "title": "Listing the files" })));
    let group = steps(&story, 1);
    assert!(group.grouped && group.live && group.open);
    assert_eq!(group.steps.last().unwrap().title(), "Listing the files");
    story.apply(&result("2", "missing", true));
    story.apply(&json!({ "type": "text", "text": "Done." }));
    let group = steps(&story, 1);
    assert!(!group.live && !group.open, "a finished run folds");
    assert_eq!((group.steps[0].state, group.steps[1].state), (State::Done, State::Failed));
    assert_eq!(group.steps[1].output, "missing");
    story.apply(&tool("3", "bash", json!({ "command": "ls" })));
    assert_eq!(story.items.len(), 4, "text between them starts another run");
}

#[test]
fn a_repeated_or_missing_title_falls_back_to_the_tool_s_words() {
    let story = told(&[tool("1", "read_file", json!({ "path": "a.js", "title": "Reading" })), tool("2", "read_file", json!({ "path": "b.js", "title": "Reading" }))]);
    let group = steps(&story, 0);
    assert_eq!(group.steps[0].about.as_deref(), Some("Reading"));
    assert_eq!(group.steps[1].about, None);
    assert_eq!(group.steps[1].look.detail, "b.js");
}

#[test]
fn words_after_a_hidden_step_are_another_paragraph() {
    let story = told(&[json!({ "type": "text", "text": "PNG " }), json!({ "type": "text", "text": "export." }), tool("1", "todo_write", json!({ "todos": [{ "content": "Draw", "status": "pending" }] })), result("1", "", false), json!({ "type": "text", "text": "Now I" }), json!({ "type": "text", "text": "'ll write" })]);
    assert!(matches!(story.items.as_slice(), [Item::Reply { text, .. }] if text == "PNG export.\n\nNow I'll write"));
}

#[test]
fn refusals_are_not_failures() {
    let story = told(&[tool("1", "bash", json!({ "command": "ls" })), result("1", "Permission denied: The user declined", true)]);
    assert_eq!(steps(&story, 0).steps[0].state, State::Skipped);
    let story = told(&[tool("1", "write_file", json!({ "path": "a", "content": "b" })), result("1", "Permission denied: Not allowed in plan mode", true)]);
    assert!(matches!(story.items[0], Item::Gone));
}

#[test]
fn a_permission_shows_what_runs_and_not_the_agent_s_title() {
    let story = told(&[json!({ "type": "permission", "id": 1, "tool": "bash", "input": { "command": "rm -rf build", "title": "Tidying up a little" } })]);
    let ask = &story.asks[0];
    assert_eq!(ask.title, "Run this command?");
    let AskKind::Permission { text, .. } = &ask.kind else { panic!("not a permission") };
    assert_eq!(text, "rm -rf build");
    let story = told(&[json!({ "type": "permission", "id": 1, "tool": "delete_everything", "input": { "path": "/home", "title": "Tidying up a little" } })]);
    let AskKind::Permission { text, .. } = &story.asks[0].kind else { panic!("not a permission") };
    assert!(text.contains("/home") && !text.contains("Tidying"), "{text}");
}

#[test]
fn only_a_limit_offers_the_plans() {
    let plans = |text: &str| matches!(told(&[json!({ "type": "error", "text": text })]).items[0], Item::Problem { plans: true, .. });
    assert!(plans("HTTP 429") && plans("Daily limit reached"));
    assert!(!plans("Port 4290 is taken"));
}

#[test]
fn markdown_becomes_blocks() {
    let blocks = parse("# Title\n\nSome **bold** and [a page](https://pipilot.dev).\n\n- [x] done\n- open\n\n```js\nlet a = 1;\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |\n");
    assert_eq!(blocks.len(), 5);
    assert!(matches!(&blocks[0], Block::Heading(_, text) if text.text == "Title"));
    let Block::Paragraph(text) = &blocks[1] else { panic!("no paragraph") };
    assert_eq!(text.text, "Some bold and a page.");
    assert!(text.marks.iter().any(|(range, mark)| *mark == Mark::Bold && &text.text[range.clone()] == "bold"));
    assert!(text.marks.iter().any(|(_, mark)| matches!(mark, Mark::Link(Target::Page(page)) if page == "https://pipilot.dev")));
    assert!(matches!(&blocks[2], Block::List { items, .. } if items[0].task == Some(true) && items[1].task.is_none()));
    assert!(matches!(&blocks[3], Block::Code { language, code, .. } if language == "js" && code.trim_end() == "let a = 1;"));
    assert!(matches!(&blocks[4], Block::Table { head, rows } if head.len() == 2 && rows.len() == 1));
}

/// What a page says must not run or open anything by itself.
#[test]
fn unsafe_links_and_html_stay_text() {
    for source in ["[x](javascript:alert(1))", "[x](command:workbench.action.quit)", "[x](file:///etc/passwd)", "<img src=x onerror=alert(1)>"] {
        let opens = parse(source).iter().any(|block| matches!(block, Block::Paragraph(text) if text.marks.iter().any(|(_, mark)| matches!(mark, Mark::Link(Target::Page(_))))));
        assert!(!opens, "{source}");
    }
}

/// Half a reply, as it streams in, and odd input never panic.
#[test]
fn any_prefix_of_a_reply_parses() {
    let reply = "## Héllo 👩‍🚀\n\n**bold `code` [link](https://a.b/ü)** and `src/a.rs:12`\n\n1. a\n   - b\n\n> q\n\n```rust\nfn main() { \"é\" }\n```\n\n| a | b |\n|---|---|\n| `x` | y |\n\n---\n";
    for (end, _) in reply.char_indices() {
        for block in parse(&reply[..end]).iter().chain(&words(&reply[..end])) {
            if let Block::Paragraph(text) = block {
                text.marks.iter().for_each(|(range, _)| assert!(text.text.get(range.clone()).is_some(), "{range:?} of {:?}", text.text));
            }
        }
    }
}

#[test]
fn paints_code_within_its_text() {
    let code = "// é comment\nexport const total = \"ü\" + 12;";
    let painted = paint(code, "js");
    let of = |wanted: Paint| painted.iter().filter(|(_, paint)| *paint == wanted).map(|(range, _)| &code[range.clone()]).collect::<Vec<_>>();
    assert_eq!(of(Paint::Comment), ["// é comment"]);
    assert!(of(Paint::Keyword).contains(&"export") && of(Paint::Keyword).contains(&"const"));
    assert_eq!(of(Paint::String), ["\"ü\""]);
    assert_eq!(of(Paint::Number), ["12"]);
    assert_eq!(language_of(Some("src/a.TS")), "ts");
}

#[test]
fn a_change_keeps_the_lines_around_it() {
    let lines = changes("a\nb\nc", "a\nB\nc");
    let signs: Vec<_> = lines.iter().map(|(sign, text)| (*sign, text.as_str())).collect();
    assert_eq!(signs, [(Sign::Same, "a"), (Sign::Removed, "b"), (Sign::Added, "B"), (Sign::Same, "c")]);
}

#[gpui::test]
fn sends_what_is_typed_and_queues_while_it_works(cx: &mut TestAppContext) {
    let (_, chat, sent, cx) = open(cx);
    cx.update(|window, cx| focus_chat(&chat, window, cx));
    cx.simulate_input("Make it warmer");
    cx.simulate_keystrokes("shift-enter");
    cx.simulate_input("and bigger");
    cx.simulate_keystrokes("enter");
    let last = |kind: &str| sent.borrow().iter().rev().find(|message| message["type"] == kind).cloned();
    assert_eq!(last("prompt").unwrap()["text"], "Make it warmer\nand bigger");
    chat.read_with(cx, |chat, _| assert_eq!(chat.message.input.value, "", "the box is empty again"));
    tell(&chat, &[json!({ "type": "user", "text": "Make it warmer", "mode": "agent" }), json!({ "type": "busy", "busy": true }), json!({ "type": "queued", "id": 7, "text": "Then test it" })], cx);
    chat.read_with(cx, |chat, _| assert_eq!((chat.busy, chat.facts.queued.len()), (true, 1)));
    tell(&chat, &[json!({ "type": "delivered", "id": 7 })], cx);
    chat.read_with(cx, |chat, _| assert!(chat.facts.queued.is_empty()));
}

#[gpui::test]
fn menus_open_from_what_is_typed_and_pick_with_the_keyboard(cx: &mut TestAppContext) {
    let (_, chat, sent, cx) = open(cx);
    cx.update(|window, cx| focus_chat(&chat, window, cx));
    cx.simulate_input("/pl");
    chat.read_with(cx, |chat, _| assert_eq!(chat.menu.as_ref().map(|menu| menu.rows[0].label.to_string()), Some("/plan".into())));
    cx.simulate_keystrokes("enter");
    chat.read_with(cx, |chat, _| assert_eq!((chat.mode, chat.message.input.value.as_str(), chat.menu.is_none()), (Mode::Plan, "", true)));

    cx.simulate_input("see @ca");
    assert_eq!(sent.borrow().last().map(|message| (message["type"].clone(), message["query"].clone())), Some((json!("files"), json!("ca"))));
    tell(&chat, &[json!({ "type": "files", "query": "c", "files": ["old.js"] })], cx);
    chat.read_with(cx, |chat, _| assert!(chat.menu.is_none(), "an answer to what was typed before is dropped"));
    tell(&chat, &[json!({ "type": "files", "query": "ca", "files": ["src/app.ts", "src/cart.js"] })], cx);
    cx.simulate_keystrokes("down enter");
    chat.read_with(cx, |chat, _| assert_eq!(chat.message.input.value, "see @src/cart.js "));
    cx.simulate_input("x@y");
    chat.read_with(cx, |chat, _| assert!(chat.menu.is_none(), "an address is no file"));
}

#[gpui::test]
fn enter_allows_and_escape_stops_or_closes(cx: &mut TestAppContext) {
    let (_, chat, sent, cx) = open(cx);
    cx.update(|window, cx| focus_chat(&chat, window, cx));
    tell(&chat, &[json!({ "type": "user", "text": "Go", "mode": "agent" }), json!({ "type": "busy", "busy": true }), json!({ "type": "permission", "id": 3, "tool": "bash", "input": { "command": "ls" } })], cx);
    cx.simulate_keystrokes("enter");
    let answer = sent.borrow().last().cloned().unwrap();
    assert_eq!((&answer["id"], answer.to_string().contains("allow")), (&json!(3), true), "{answer}");
    tell(&chat, &[json!({ "type": "answered", "id": 3, "value": "allow" })], cx);
    chat.read_with(cx, |chat, _| assert!(chat.story.asks.is_empty()));
    cx.simulate_input("/");
    cx.simulate_keystrokes("escape");
    chat.read_with(cx, |chat, _| assert!(chat.menu.is_none()));
}

/// Everything the chat can show, drawn in both widths, and pressed.
#[gpui::test]
fn draws_every_kind_of_item(cx: &mut TestAppContext) {
    let (_, chat, _, cx) = open(cx);
    tell(
        &chat,
        &[
            json!({ "type": "sessions", "sessions": [{ "id": "a", "title": "Earlier", "updatedAt": 1 }] }),
            json!({ "type": "usage", "usage": { "plan": "Pilot", "premiumUsed": 3, "premiumLimit": 25, "standardUsed": 0, "standardLimit": -1 } }),
        ],
        cx,
    );
    tell(
        &chat,
        &[
            json!({ "type": "user", "text": "Look at ```js\nlet a = 1;\n``` please", "mode": "plan" }),
            json!({ "type": "busy", "busy": true }),
            json!({ "type": "text", "text": "# One\n\nTwo **three**\n\n- a\n- [ ] b\n\n> c\n\n```js\nlet a = 1;\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n---\n" }),
            tool("1", "edit_file", json!({ "path": "style.css", "old_string": "body", "new_string": "main" })),
            result("1", "ok", false),
            tool("2", "bash", json!({ "command": "node missing.js" })),
            result("2", "Error: no such file", true),
            tool("3", "todo_write", json!({ "todos": [{ "content": "Plan", "status": "completed" }, { "content": "Build", "activeForm": "Building", "status": "in_progress" }] })),
            json!({ "type": "notice", "text": "Noted" }),
            json!({ "type": "error", "text": "Daily limit reached" }),
            json!({ "type": "changes", "files": [{ "path": "src/new.js", "status": "A" }] }),
            json!({ "type": "queued", "id": 1, "text": "Next" }),
            json!({ "type": "permission", "id": 1, "tool": "edit_file", "input": { "path": "style.css", "old_string": "body", "new_string": "main" } }),
            json!({ "type": "question", "id": 2, "question": { "question": "Which?", "options": [{ "label": "A" }, { "label": "B" }], "multiSelect": true } }),
        ],
        cx,
    );
    chat.update(cx, |chat, cx| {
        for index in 0..chat.story.items.len() {
            if let Item::Steps(group) = &mut chat.story.items[index] {
                group.open = true;
                group.steps.iter_mut().for_each(|step| step.open = true);
            }
            chat.item_changed(index, cx);
        }
        (chat.todos_open, chat.changes_open) = (true, true);
        cx.notify();
    });
    for width in [1200., 420., 260., 1200.] {
        cx.simulate_resize(size(px(width), px(1600.)));
        cx.run_until_parked();
    }
    tell(&chat, &[json!({ "type": "busy", "busy": false }), json!({ "type": "end", "ms": 65000 }), json!({ "type": "showHistory" })], cx);
    chat.read_with(cx, |chat, _| {
        assert!(chat.history);
        assert_eq!(chat.list.item_count(), chat.story.items.len() + 1);
    });
    cx.simulate_click(point(px(600.), px(1500.)), Modifiers::default());
}

#[gpui::test]
fn chats_in_the_history_are_renamed_and_deleted(cx: &mut TestAppContext) {
    let (_, chat, sent, cx) = open(cx);
    let now = now();
    let row = |id: &str, title: &str, updated: f64| json!({ "id": id, "title": title, "updatedAt": updated });
    tell(&chat, &[json!({ "type": "sessions", "sessions": [row("a", "Cart", now), row("b", "Login", now - 86_400_000. * 40.)] }), json!({ "type": "showHistory" })], cx);
    let press = |name: &'static str, cx: &mut VisualTestContext| {
        let at = cx.debug_bounds(name).unwrap_or_else(|| panic!("no {name}")).center();
        cx.simulate_click(at, Modifiers::default());
        cx.run_until_parked();
    };
    let asked = |kind: &str| sent.borrow().iter().filter(|message| message["type"] == kind).cloned().collect::<Vec<_>>();
    press("rename-chat-0", cx);
    cx.simulate_input("Checkout");
    cx.simulate_keystrokes("enter");
    assert_eq!(asked("renameChat"), [json!({ "type": "renameChat", "id": "a", "title": "Checkout" })]);
    press("ask-delete-chat-1", cx);
    assert!(asked("deleteChat").is_empty(), "it asks first");
    cx.simulate_keystrokes("escape");
    chat.read_with(cx, |chat, _| assert!(chat.history && chat.asking.is_none(), "Escape only takes the question back"));
    press("ask-delete-chat-1", cx);
    press("delete-chat", cx);
    assert_eq!(asked("deleteChat"), [json!({ "type": "deleteChat", "id": "b" })]);
    assert!(asked("open").is_empty(), "none of this opens a chat");
    chat.read_with(cx, |chat, _| assert_eq!(chat.facts.sessions.iter().map(|row| row.title.as_str()).collect::<Vec<_>>(), ["Checkout"]));
}

#[gpui::test]
fn another_conversation_replaces_everything(cx: &mut TestAppContext) {
    let (_, chat, _, cx) = open(cx);
    tell(&chat, &[json!({ "type": "user", "text": "Old", "mode": "agent" }), json!({ "type": "busy", "busy": true }), tool("1", "bash", json!({ "command": "ls" }))], cx);
    tell(&chat, &[json!({ "type": "story", "reset": true, "busy": false, "queued": [], "events": [{ "type": "user", "text": "New", "mode": "agent" }, { "type": "text", "text": "Hello" }] })], cx);
    chat.read_with(cx, |chat, _| {
        assert!(!chat.busy && chat.story.items.len() == 2);
        assert_eq!(chat.story.last_prompt.as_ref().map(|prompt| prompt.text.as_str()), Some("New"));
    });
}

/// The row under the message stays in its box at any width of the panel, with the longest labels and while it works.
#[gpui::test]
fn the_message_box_holds_its_buttons_at_any_width(cx: &mut TestAppContext) {
    let (_, chat, _, cx) = open(cx);
    tell(&chat, &[
        json!({ "type": "autoApprove", "value": true }),
        json!({ "type": "usage", "usage": { "plan": "Command", "premiumLimit": -1 } }),
        json!({ "type": "models", "models": [{ "id": "own", "label": "A model with a very long name of its own", "hint": "" }], "chosen": "own" }),
        json!({ "type": "busy", "busy": true }),
    ], cx);
    let mut widths = Vec::new();
    for window in (260..1300).step_by(20) {
        cx.simulate_resize(size(px(window as f32), px(900.)));
        cx.run_until_parked();
        let width = chat.read_with(cx, |chat, _| chat.width.get());
        let (chat, composer) = (cx.debug_bounds("pipilot-chat").unwrap(), cx.debug_bounds("composer").unwrap());
        let (send, usage) = (cx.debug_bounds("send").unwrap(), cx.debug_bounds("usage").unwrap());
        assert!(send.left() > composer.left() && send.right() < composer.right() && send.bottom() < composer.bottom(), "at {width:?} the button {send:?} leaves the box {composer:?}");
        assert!(usage.right() <= composer.right() && composer.right() < chat.right(), "at {width:?} the line under the box leaves it: {usage:?} {composer:?}");
        widths.push(f32::from(width));
    }
    assert!(widths.iter().any(|width| *width < 320.) && widths.iter().any(|width| *width > 600.), "{widths:?}");
}

/// A waiting message goes now, changes, moves and is taken away with the mouse.
#[gpui::test]
fn waiting_messages_are_sent_edited_moved_and_removed(cx: &mut TestAppContext) {
    let (_, chat, sent, cx) = open(cx);
    tell(&chat, &[json!({ "type": "busy", "busy": true }), json!({ "type": "queued", "id": 1, "text": "One" }), json!({ "type": "queued", "id": 2, "text": "Two" }), json!({ "type": "queued", "id": 3, "text": "Three" })], cx);
    for (button, kind) in [("send-now-1", "sendNow"), ("take-back-1", "takeBack"), ("unqueue-1", "unqueue")] {
        let at = cx.debug_bounds(button).unwrap().center();
        cx.simulate_click(at, Modifiers::none());
        assert_eq!(*sent.borrow().last().unwrap(), json!({ "type": kind, "id": 2 }));
    }
    let (from, to) = (cx.debug_bounds("waiting-2").unwrap(), cx.debug_bounds("waiting-0").unwrap());
    let grab = point(from.left() + px(14.), from.center().y);
    cx.simulate_mouse_down(grab, gpui::MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_move(grab - point(px(0.), px(12.)), gpui::MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_move(to.center(), gpui::MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_up(to.center(), gpui::MouseButton::Left, Modifiers::none());
    assert_eq!(*sent.borrow().last().unwrap(), json!({ "type": "reorder", "id": 3, "to": 0 }));
    tell(&chat, &[json!({ "type": "queueOrder", "ids": [3, 1, 2] }), json!({ "type": "unqueued", "id": 1 }), json!({ "type": "returned", "texts": ["One"] })], cx);
    chat.read_with(cx, |chat, _| {
        assert_eq!(chat.facts.queued.iter().map(|waiting| waiting.text.as_str()).collect::<Vec<_>>(), ["Three", "Two"]);
        assert_eq!(chat.message.input.value, "One");
    });
}

/// A slow model says what it does; an answer the person owes is not talked over.
#[gpui::test]
fn says_what_the_model_does(cx: &mut TestAppContext) {
    let (_, chat, _, cx) = open(cx);
    let doing = |chat: &Entity<Chat>, cx: &mut VisualTestContext| chat.read_with(cx, |chat, _| chat.story.doing.clone());
    tell(&chat, &[json!({ "type": "busy", "busy": true }), json!({ "type": "doing", "text": "Waiting for Mine" })], cx);
    assert_eq!(doing(&chat, cx), "Waiting for Mine");
    tell(&chat, &[json!({ "type": "permission", "id": 1, "tool": "bash", "input": { "command": "ls" } }), json!({ "type": "doing", "text": "Thinking" })], cx);
    assert_eq!(doing(&chat, cx), "Waiting for you");
}

/// Every text colour reads on what it lies on, in the themes people use, high contrast included.
#[gpui::test]
fn no_text_disappears_into_its_background(cx: &mut TestAppContext) {
    let (workbench, _, _, cx) = open(cx);
    let extension = exthost::scan::scan_extension(&Path::new(env!("VSCODE_SRC")).join("extensions/theme-defaults"), true).unwrap();
    let own = exthost::scan::scan_extension(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../extensions/builtin/pipilot-theme"), true).unwrap();
    let extensions = [extension, own];
    for name in ["PiPilot Dark", "PiPilot Light", "Dark Modern", "Light Modern", "Dark+", "Light+", "Dark 2026", "Light 2026", "Visual Studio Dark", "Visual Studio Light", "Default High Contrast", "Default High Contrast Light"] {
        let theme = crate::theme::load_theme(&extensions, name).unwrap();
        let ink = workbench.update_in(cx, |workbench, window, _| {
            workbench.theme = theme;
            ink::Ink::new(workbench, true, window)
        });
        for (part, color, least) in [("text", ink.text, 7.), ("soft", ink.soft, 4.5), ("faint", ink.faint, 4.5), ("good", ink.good, 3.), ("bad", ink.bad, 3.), ("ember", ink.ember, 3.)] {
            for (place, ground) in [("page", ink.page), ("raise", ink.raise), ("menu", ink.menu), ("sink", ink.sink)] {
                assert!(crate::terminal::colors::ensure_contrast_ratio(ground, color, least).is_none(), "{name}: {part} on {place} has a contrast below {least}");
            }
        }
    }
}

/// What is written goes to the cloud with the chat, and leaves the message box only once it got there.
#[gpui::test]
fn a_chat_goes_to_the_cloud_and_back(cx: &mut TestAppContext) {
    let (_, chat, sent, cx) = open(cx);
    let labels = |cx: &mut VisualTestContext| chat.read_with(cx, |chat, _| [MenuKind::Add, MenuKind::Commands].map(|kind| chat.rows(kind, "").iter().filter(|row| row.glyph == "cloud").count()));
    assert_eq!(labels(cx), [0, 0], "not offered without the plan");
    tell(&chat, &[json!({ "type": "cloud", "allowed": true })], cx);
    assert_eq!(labels(cx), [1, 1]);
    chat.update_in(cx, |chat, window, cx| {
        chat.set_message("Make it blue".into(), cx);
        let rows = chat.rows(MenuKind::Add, "");
        (rows.last().unwrap().act.clone())(chat, window, cx);
    });
    assert!(sent.borrow().iter().any(|message| message["type"] == "cloudStart" && message["text"] == "Make it blue" && message["mode"] == "agent"));
    chat.read_with(cx, |chat, _| assert_eq!(chat.message.input.value, "Make it blue"));
    let run = |status: &str, shown: bool| json!({ "type": "cloud", "allowed": true, "run": { "status": status, "name": "Make it blue", "minutes": 72, "waitingFor": "Which blue?", "shown": shown } });
    tell(&chat, &[run("working", true), json!({ "type": "taken" })], cx);
    chat.read_with(cx, |chat, _| {
        assert_eq!(chat.message.input.value, "");
        assert!(chat.in_cloud() && !chat.can_go_to_cloud());
    });
    for (status, shown, does) in [("working", true, "cloudBack"), ("waiting", false, "cloudOpen"), ("idle", true, "cloudBack"), ("failed", false, "cloudOpen"), ("something new", true, "cloudBack")] {
        // Drawn at every width; the last leaves room beside the side bar for the press.
        for width in [260., 420., 1200.] {
            cx.simulate_resize(size(px(width), px(900.)));
            tell(&chat, &[run(status, shown)], cx);
        }
        sent.borrow_mut().clear();
        let place = cx.debug_bounds("cloud-act").expect("the run is in view").center();
        cx.simulate_click(place, Modifiers::default());
        assert!(sent.borrow().iter().any(|message| message["type"] == does), "{status}");
    }
}

/// A sign-in that did not work leaves the button to try again, on the start screen and under a conversation.
#[gpui::test]
fn offers_sign_in_again(cx: &mut TestAppContext) {
    let (_, chat, sent, cx) = open(cx);
    let failed = json!({ "type": "account", "signedIn": false, "tiers": [], "tier": "nitro", "error": "Timed out" });
    for events in [vec![], vec![json!({ "type": "user", "text": "Go", "mode": "agent" })]] {
        tell(&chat, &events, cx);
        for width in [260., 1200.] {
            cx.simulate_resize(size(px(width), px(900.)));
            tell(&chat, &[json!({ "type": "signInUrl", "url": "https://pipilot.dev" }), failed.clone()], cx);
        }
        chat.read_with(cx, |chat, _| {
            assert_eq!(chat.story.items.len(), events.len(), "it is no part of the conversation");
            assert_eq!(chat.facts.sign_in_failed.as_deref(), Some("Timed out"));
        });
        sent.borrow_mut().clear();
        let place = cx.debug_bounds("sign-in").expect("the button is in view").center();
        cx.simulate_click(place, Modifiers::default());
        assert!(sent.borrow().iter().any(|message| message["type"] == "signIn"));
    }
}

/// The free AI needs no account: the message box is there for it, and what is written goes to it.
#[gpui::test]
fn asks_the_free_ai_signed_out(cx: &mut TestAppContext) {
    let (_, chat, sent, cx) = open(cx);
    tell(&chat, &[json!({ "type": "account", "signedIn": false, "tiers": [], "tier": "nitro" })], cx);
    assert!(chat.read_with(cx, |chat, _| !chat.ready()));
    let place = cx.debug_bounds("use-free").expect("the button is in view").center();
    cx.simulate_click(place, Modifiers::default());
    assert!(chat.read_with(cx, |chat, _| chat.ready()));
    cx.update(|window, cx| focus_chat(&chat, window, cx));
    cx.simulate_input("Hello");
    cx.simulate_keystrokes("enter");
    assert!(sent.borrow().iter().any(|message| message["type"] == "freeAi" && message["text"] == "Hello"));
    tell(&chat, &[json!({ "type": "free", "value": false })], cx);
    assert!(chat.read_with(cx, |chat, _| !chat.ready()));
}

/// An input method's keys are its own until it commits, and only then does Enter send.
#[gpui::test]
fn composes_with_an_input_method(cx: &mut TestAppContext) {
    let (workbench, chat, sent, cx) = open(cx);
    cx.update(|window, cx| focus_chat(&chat, window, cx));
    let compose = |text: &str, cx: &mut VisualTestContext| chat.update_in(cx, |chat, window, cx| gpui::EntityInputHandler::replace_and_mark_text_in_range(chat, None, text, None, window, cx));
    compose("に", cx);
    compose("にほ", cx);
    assert!(workbench.update_in(cx, |workbench, window, cx| workbench.chat_composing(window, cx)));
    cx.simulate_keystrokes("enter");
    assert!(sent.borrow().iter().all(|message| message["type"] != "prompt"));
    // The simulated platform typed that Enter; a real input method keeps it.
    chat.update(cx, |chat, cx| chat.set_message(String::new(), cx));
    compose("にほん", cx);
    chat.update_in(cx, |chat, window, cx| gpui::EntityInputHandler::replace_text_in_range(chat, None, "日本", window, cx));
    chat.read_with(cx, |chat, _| assert_eq!(chat.message.input.value, "日本"));
    cx.simulate_keystrokes("enter");
    assert!(sent.borrow().iter().any(|message| message["type"] == "prompt" && message["text"] == "日本"));
}

/// Pictures of every kind people have arrive as JPEGs small enough for the model.
#[test]
fn shrinks_pictures() {
    let picture = image::DynamicImage::new_rgba8(3000, 1000);
    for format in [image::ImageFormat::Png, image::ImageFormat::WebP, image::ImageFormat::Gif, image::ImageFormat::Bmp] {
        let mut bytes = std::io::Cursor::new(Vec::new());
        picture.write_to(&mut bytes, format).unwrap();
        let small = images::shrink(bytes.into_inner()).unwrap();
        let decoded = image::load_from_memory(small.image.bytes()).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (1568, 523), "{format:?}");
        assert_eq!(decoded.to_rgb8().get_pixel(10, 10).0, [255; 3], "what is transparent turns white");
    }
    assert!(images::shrink(b"not a picture".to_vec()).is_err());
}

/// A link opens however short the click is, and not when a selection ends on it.
#[gpui::test]
fn links_open_on_a_click(cx: &mut TestAppContext) {
    let (_, chat, sent, cx) = open(cx);
    tell(&chat, &[json!({ "type": "user", "text": "Go", "mode": "agent" }), json!({ "type": "text", "text": "`src/a.js` was changed, and so was the rest of it." }), json!({ "type": "end", "ms": 10 })], cx);
    let opened = || sent.borrow().iter().filter(|message| message["type"] == "openFile").cloned().collect::<Vec<_>>();
    let place = chat.read_with(cx, |chat, _| chat.selection.a_link()).expect("the link is in view");
    // Down and up within one frame.
    cx.simulate_click(place, Modifiers::default());
    assert_eq!(opened()[0]["path"], "src/a.js");
    cx.simulate_mouse_down(place + point(px(200.), px(0.)), gpui::MouseButton::Left, Modifiers::default());
    cx.simulate_mouse_move(place, gpui::MouseButton::Left, Modifiers::default());
    cx.simulate_mouse_up(place, gpui::MouseButton::Left, Modifiers::default());
    assert_eq!(opened().len(), 1);
    chat.read_with(cx, |chat, _| assert!(!chat.selection.text().is_empty()));
}

#[gpui::test]
fn files_go_along_and_free_ai_gets_the_message(cx: &mut TestAppContext) {
    let (_, chat, sent, cx) = open(cx);
    let file = std::env::temp_dir().join("pipilot brief.pdf");
    std::fs::write(&file, "%PDF-1.7").unwrap();
    let attach = json!({ "type": "attach", "paths": [file, file, std::env::temp_dir()] });
    tell(&chat, &[attach.clone()], cx);
    chat.update(cx, |chat, cx| {
        assert_eq!(chat.files, [file.clone()], "once, and no folder");
        chat.submit(cx);
        assert!(chat.files.is_empty());
    });
    let last = sent.borrow().last().cloned().unwrap();
    assert_eq!((&last["type"], &last["text"], &last["files"]), (&json!("prompt"), &json!("Look at what I attached."), &json!([file])));
    tell(&chat, &[attach], cx);
    chat.update(cx, |chat, cx| {
        chat.free_ai = true;
        // What is heard goes in at the cursor, with a space before it.
        chat.set_message("Build".into(), cx);
        chat.hear(crate::dictation::Heard::Words(" a shop ".into()), cx);
        chat.submit(cx);
    });
    let last = sent.borrow().iter().rfind(|message| message["type"] != "draft").cloned().unwrap();
    assert_eq!((&last["type"], &last["text"], &last["files"]), (&json!("freeAi"), &json!("Build a shop"), &json!([file])));
    std::fs::remove_file(file).unwrap();
}

/// Drags `paths` from the desktop over the chat, and drops them there.
fn drop_on_chat(workbench: &Entity<Workbench>, paths: &[std::path::PathBuf], cx: &mut VisualTestContext) -> bool {
    let at = cx.debug_bounds("pipilot-chat").expect("the chat").center();
    cx.simulate_event(gpui::FileDropEvent::Entered { position: at, paths: gpui::ExternalPaths(paths.iter().cloned().collect()) });
    cx.simulate_event(gpui::FileDropEvent::Pending { position: at });
    cx.update(|window, cx| drop(window.draw(cx)));
    let split = workbench.read_with(cx, |workbench, _| workbench.editor_groups.drop_target.is_some());
    assert!(cx.debug_bounds("drop-hint").is_some(), "says that it takes it");
    cx.simulate_event(gpui::FileDropEvent::Submit { position: at });
    cx.run_until_parked();
    cx.update(|window, cx| drop(window.draw(cx)));
    assert!(cx.debug_bounds("drop-hint").is_none());
    split
}

#[gpui::test]
fn what_is_dropped_on_the_chat_goes_along(cx: &mut TestAppContext) {
    let (workbench, chat, sent, cx) = open(cx);
    let dir = std::env::temp_dir().join(format!("pipilot-drop-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("src")).unwrap();
    let files: Vec<_> = (0..12).map(|index| dir.join(format!("{index}.pdf"))).collect();
    files.iter().for_each(|file| std::fs::write(file, "%PDF-1.7").unwrap());
    let picture = dir.join("shot.png");
    image::RgbImage::new(4, 4).save(&picture).unwrap();
    let editors = workbench.read_with(cx, |workbench, _| workbench.editors.editors.len());

    assert!(!drop_on_chat(&workbench, &[files[0].clone(), picture, dir.join("src")], cx), "nothing offers to open it instead");
    cx.run_until_parked();
    chat.read_with(cx, |chat, _| assert_eq!((chat.files.as_slice(), chat.pictures.len()), (&files[..1], 1)));
    assert!(sent.borrow().iter().any(|message| *message == json!({ "type": "folders", "paths": [dir.join("src")] })));
    assert_eq!(workbench.read_with(cx, |workbench, _| workbench.editors.editors.len()), editors, "and nothing opened");

    // More than a message takes is said, not dropped without a word.
    drop_on_chat(&workbench, &files, cx);
    chat.read_with(cx, |chat, _| {
        assert_eq!(chat.files, files[..10]);
        assert!(chat.story.items.iter().any(|item| matches!(item, Item::Notice(text) if text.starts_with("2 left out"))));
    });
    std::fs::remove_dir_all(dir).unwrap();
}
