//! What each tool call of the agent looks like: its words, its icon, its question, the lines it changes.

use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

use super::code::{Change, changes};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Explore,
    Edit,
    Run,
    Step,
    /// The plan above the message box, not a step.
    Todo,
    /// A question to the person, drawn as its own card.
    Hidden,
}

#[derive(Clone, Debug)]
pub struct Look {
    pub kind: Kind,
    pub done: String,
    pub doing: String,
    pub glyph: &'static str,
    pub detail: String,
    pub file: Option<String>,
    pub question: Option<String>,
}

fn string(value: &Value) -> Option<String> {
    match value {
        Value::Null => None,
        Value::String(text) => Some(text.clone()),
        other => Some(other.to_string()),
    }
}

/// The first of `keys` that `input` has.
fn first(input: &Value, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| string(&input[*key]))
}

/// The last part of a path.
pub fn base(path: &str) -> &str {
    path.trim_end_matches('/').rsplit(['/', '\\']).next().unwrap_or_default()
}

pub fn plural(count: usize, one: &str) -> String {
    if count == 1 { format!("1 {one}") } else { format!("{count} {one}s") }
}

/// (done, doing) of an action of one of the IDE's own tools.
fn action(tool: &str, name: &str) -> (&'static str, &'static str) {
    match (tool, name) {
        ("preview", "open") => ("Opened the preview", "Opening the preview"),
        ("preview", "screen") => ("Looked at the screen", "Looking at the screen"),
        ("preview", "tap") => ("Tapped", "Tapping"),
        ("preview" | "computer", "type") => ("Typed", "Typing"),
        ("preview" | "computer", "scroll") => ("Scrolled", "Scrolling"),
        ("preview", "back") => ("Went back", "Going back"),
        ("preview", "reload") => ("Reloaded the page", "Reloading the page"),
        ("preview", "console") => ("Read the console", "Reading the console"),
        ("preview", "picture") => ("Took a picture of the page", "Taking a picture of the page"),
        ("preview", _) => ("Used the preview", "Using the preview"),
        ("computer", "picture") => ("Looked at your screen", "Looking at your screen"),
        ("computer", "open") => ("Opened an app", "Opening an app"),
        ("computer", "click") => ("Clicked", "Clicking"),
        ("computer", "key") => ("Pressed keys", "Pressing keys"),
        ("computer", "drag") => ("Dragged", "Dragging"),
        ("computer", "move") => ("Moved the pointer", "Moving the pointer"),
        ("computer", "wait") => ("Waited", "Waiting"),
        ("computer", "apps") => ("Listed your open apps", "Listing your open apps"),
        ("computer", _) => ("Used the computer", "Using the computer"),
        ("look", "problems") => ("Checked problems", "Checking problems"),
        ("look", "definition") => ("Found definition", "Finding definition"),
        ("look", "references") => ("Found uses", "Finding uses"),
        ("look", "hover") => ("Read about", "Reading about"),
        ("look", "symbols") => ("Read outline", "Reading outline"),
        ("look", "extensions") => ("Checked extensions", "Checking extensions"),
        ("look", "store") => ("Searched extensions", "Searching extensions"),
        ("look", "commands") => ("Looked up commands", "Looking up commands"),
        ("look", "settings") => ("Read settings", "Reading settings"),
        ("look", "themes") => ("Read themes", "Reading themes"),
        ("look", _) => ("Asked the IDE", "Asking the IDE"),
        ("change", "command") => ("Ran command", "Running command"),
        ("change", "install") => ("Installed", "Installing"),
        ("change", "uninstall") => ("Uninstalled", "Uninstalling"),
        ("change", "setting") => ("Changed setting", "Changing setting"),
        ("change", "shortcut") => ("Set shortcut", "Setting shortcut"),
        ("change", "rename") => ("Renamed", "Renaming"),
        ("change", "format") => ("Formatted", "Formatting"),
        ("change", "extension") => ("Built extension", "Building extension"),
        _ => ("Changed the IDE", "Changing the IDE"),
    }
}

fn change_question(name: &str) -> Option<&'static str> {
    Some(match name {
        "command" => "Run this IDE command?",
        "install" => "Install this extension?",
        "uninstall" => "Uninstall this extension?",
        "setting" => "Change this setting?",
        "shortcut" => "Set this shortcut?",
        "rename" => "Rename it everywhere?",
        "format" => "Format this file?",
        "extension" => "Build and install this extension?",
        _ => return None,
    })
}

pub fn look(name: &str, input: &Value) -> Look {
    let id = name.to_lowercase();
    let file = first(input, &["file_path", "path"]);
    let file_name = file.as_deref().map(base).unwrap_or_default().to_owned();
    let action_name = input["action"].as_str().unwrap_or_default();
    let shape = |kind, (done, doing): (&str, &str), glyph, detail: String| Look { kind, done: done.into(), doing: doing.into(), glyph, detail, file: None, question: None };
    let explore = |words, glyph| {
        let detail = if file_name.is_empty() { first(input, &["pattern", "query", "url"]).unwrap_or_default() } else { file_name.clone() };
        shape(Kind::Explore, words, glyph, detail)
    };
    match id.as_str() {
        "read_file" => Look { file, ..explore(("Read", "Reading"), "file") },
        "list_files" => explore(("Listed", "Listing"), "folder"),
        "glob" => explore(("Found files", "Finding files"), "search"),
        "grep" => explore(("Searched", "Searching"), "search"),
        "web_search" => explore(("Searched the web", "Searching the web"), "globe"),
        "web_fetch" => explore(("Read page", "Reading page"), "globe"),
        "tool_search" => explore(("Looked up tools", "Looking up tools"), "search"),
        "write_file" | "edit_file" | "multi_edit" | "delete_file" => {
            let words = match id.as_str() {
                "write_file" => ("Wrote", "Writing"),
                "delete_file" => ("Deleted", "Deleting"),
                _ => ("Edited", "Editing"),
            };
            Look { file, ..shape(Kind::Edit, words, "edit", file_name) }
        }
        "bash" | "run_command" => shape(Kind::Run, ("Ran", "Running"), "terminal", first(input, &["command"]).unwrap_or_default()),
        "todo_write" => shape(Kind::Todo, ("Planned", "Planning"), "list", String::new()),
        "ask_user_question" => shape(Kind::Hidden, ("Asked you", "Asking you"), "question", String::new()),
        "mcp__ide__preview" => {
            let web = input["site"].is_string() || input["url"].is_string() || input["target"] == "web";
            let detail = [first(input, &["url", "target"]), first(input, &["text"])].into_iter().flatten().collect::<Vec<_>>().join(" ");
            let question = input["site"].as_str().map(|site| format!("Let PiPilot use {site}?"));
            Look { question, ..shape(Kind::Step, action("preview", action_name), if web { "globe" } else { "phone" }, detail) }
        }
        "mcp__ide__computer" => {
            let question = if input["screen"] == true { Some("Let PiPilot see your screen?".into()) } else { input["app"].as_str().map(|app| format!("Let PiPilot use {app}?")) };
            Look { question, ..shape(Kind::Step, action("computer", action_name), "computer", first(input, &["app", "text", "keys"]).unwrap_or_default()) }
        }
        "mcp__ide__look" => {
            let glyph = if matches!(action_name, "store" | "extensions") { "box" } else { "search" };
            let detail = [first(input, &["symbol"]), Some(file_name), first(input, &["query"])].into_iter().flatten().find(|text| !text.is_empty()).unwrap_or_default();
            shape(Kind::Explore, action("look", action_name), glyph, detail)
        }
        "mcp__ide__change" => {
            let get = |key: &str| first(input, &[key]).unwrap_or_default();
            let glyph = if matches!(action_name, "install" | "uninstall" | "extension") { "box" } else { "gear" };
            let detail = match action_name {
                "setting" => get("key"),
                "rename" => format!("{} to {}", get("symbol"), get("value")),
                "shortcut" => format!("{} for {}", get("key"), get("id")),
                _ => first(input, &["name", "id"]).unwrap_or(file_name),
            };
            Look { question: change_question(action_name).map(Into::into), ..shape(Kind::Step, action("change", action_name), glyph, detail) }
        }
        "mcp__ide__routines" => {
            let (words, question) = match action_name {
                "save" => (("Saved a routine", "Saving a routine"), Some("Save this routine?")),
                "delete" => (("Deleted a routine", "Deleting a routine"), Some("Delete this routine?")),
                "on" | "off" => (("Changed a routine", "Changing a routine"), None),
                _ => (("Looked at the routines", "Looking at the routines"), None),
            };
            Look { question: question.map(Into::into), ..shape(Kind::Step, words, "clock", first(input, &["name"]).unwrap_or_default()) }
        }
        "mcp__ide__remember" => shape(Kind::Step, if action_name == "forget" { ("Forgot", "Forgetting") } else { ("Remembered", "Remembering") }, "list", first(input, &["text"]).unwrap_or_default()),
        "mcp__ide__report" => shape(Kind::Step, ("Reported", "Reporting"), "check", first(input, &["text"]).unwrap_or_default()),
        _ => {
            let words = ["mcp__pipilot_account__", "mcp__pipilot__", "mcp__ide__", "mcp__"].iter().find_map(|prefix| name.strip_prefix(prefix)).unwrap_or(name).replace('_', " ");
            let words = words.trim();
            let mut letters = words.chars();
            let label: String = letters.next().map(|first| first.to_uppercase().chain(letters).collect()).unwrap_or_default();
            let glyph = if name.starts_with("mcp__pipilot") { "cloud" } else { "spark" };
            shape(Kind::Step, (&label, &label), glyph, first(input, &["description", "query", "name", "skill"]).unwrap_or_default())
        }
    }
}

/// The lines an edit changes.
pub fn changes_of(name: &str, input: &Value) -> Vec<Change> {
    let text = |value: &Value, keys: &[&str]| keys.iter().find_map(|key| value[*key].as_str()).unwrap_or_default().to_owned();
    if name.eq_ignore_ascii_case("write_file") {
        return changes("", &text(input, &["content"]));
    }
    let edits = input["edits"].as_array().cloned().unwrap_or_else(|| vec![input.clone()]);
    edits.iter().flat_map(|edit| changes(&text(edit, &["old_string", "old_text"]), &text(edit, &["new_string", "new_text"]))).collect()
}

/// Apps in which typing is as good as running any command.
static POWERFUL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new("(?i)term|console|konsole|powershell|command prompt|shell|iterm|kitty|ghostty|warp|finder|explorer|files|nautilus|dolphin|settings|preferences|registry|activity monitor|task manager").expect("a valid pattern")
});

/// What a permission question is about, as a person would read it.
pub fn asked(tool: &str, input: &Value) -> String {
    let get = |key: &str| first(input, &[key]).unwrap_or_default();
    if tool == "mcp__ide__computer" {
        let Some(app) = input["app"].as_str() else {
            return "PiPilot will take pictures of your whole screen, with everything that is open on it, and send them to the AI model. Close what is private first.\nYour answer counts for this chat.".into();
        };
        let warning = if POWERFUL.is_match(app) { format!("\n{app} can change your computer and files. Watch what it does.") } else { String::new() };
        return format!("PiPilot will use the mouse and keyboard in {app}, as you.{warning}\nYour answer counts for this chat. Press Stop at the top of the screen to end it.");
    }
    if tool == "mcp__ide__routines" {
        let when = &input["when"];
        let when = when.as_object().map(|when| when.iter().map(|(key, value)| format!("{key}: {}", value.as_str().map_or_else(|| value.to_string(), str::to_owned))).collect::<Vec<_>>().join(", "));
        return [first(input, &["name", "id"]), when, first(input, &["task"])].into_iter().flatten().collect::<Vec<_>>().join("\n\n");
    }
    if let Some(site) = input["site"].as_str() {
        return format!("PiPilot will read {site} in the browser tab and can press and type there. If you are signed in to it, it acts as you.\nYour answer counts until you close the IDE.");
    }
    let change = match input["action"].as_str().unwrap_or_default() {
        "command" => std::iter::once(get("id")).chain(input["args"].as_array().into_iter().flatten().filter_map(string)).collect::<Vec<_>>().join("\n"),
        "install" => format!("{}\nExtensions run with full access to your computer. Allow ones you know.", get("id")),
        "uninstall" => get("id"),
        "setting" => {
            let value = if input["value"].is_null() { "back to the default".into() } else { input["value"].to_string() };
            format!("{}: {value}{}", get("key"), if input["scope"] == "project" { "\nIn this project only" } else { "" })
        }
        "shortcut" => format!("{}  runs  {}{}", get("key"), get("id"), input["when"].as_str().map(|when| format!("\nwhen {when}")).unwrap_or_default()),
        "rename" => format!("{} to {}\nfrom {}", get("symbol"), get("value"), get("path")),
        "format" => get("path"),
        "extension" => format!("{}\n\n{}\n\n{}", first(input, &["name", "id"]).unwrap_or_default(), serde_json::to_string_pretty(&input["contributes"]).unwrap_or_default(), get("code")),
        _ => String::new(),
    };
    if tool == "mcp__ide__change" && !change.is_empty() {
        return change;
    }
    let mut shown = input.clone();
    if let Some(fields) = shown.as_object_mut() {
        fields.remove("title");
    }
    serde_json::to_string_pretty(&shown).unwrap_or_default().chars().take(3000).collect()
}
