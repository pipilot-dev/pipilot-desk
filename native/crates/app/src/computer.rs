//! Computer use: PiPilot looks at the screen and uses the mouse and keyboard in other apps. This module decides what is
//! allowed and turns requests into steps; the file named after the system takes them. The person's side of it, the
//! setting, the questions and the Stop bar, is `workbench/computer_use.rs` and `extensions/builtin/pipilot`.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use base64::Engine as _;
use serde_json::{Value, json};

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "linux")]
use linux as platform;
#[cfg(target_os = "macos")]
use macos as platform;
#[cfg(target_os = "windows")]
use windows as platform;

/// Stands for seeing the screen in `allow` and `needs`; no app has this name.
const SCREEN: &str = "*screen*";
/// The largest picture the model gets. A bigger one is scaled down on its side, and its points would be off.
const PICTURE: (f64, f64) = (1280., 800.);
/// How long an app gets to answer a click or a key before the picture after it.
const SETTLE: Duration = Duration::from_millis(700);
/// Between two of these the app in front is checked again, so a window that pops up does not get the rest of the text.
const TYPED_AT_ONCE: usize = 16;

/// An app as the person knows it.
#[derive(Clone, Debug, PartialEq)]
struct App {
    name: String,
    /// This IDE: its questions to the person must not be answered by the agent.
    own: bool,
}

/// A screen's place among all screens, in the units the mouse moves in.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

type Point = (f64, f64);

#[derive(Clone, Copy, Debug, PartialEq)]
enum Button {
    Left,
    Right,
    Middle,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Modifier {
    Control,
    Shift,
    Alt,
    /// Command, the Windows key or Super.
    System,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Key {
    Char(char),
    Enter,
    Tab,
    Escape,
    Backspace,
    Delete,
    Insert,
    Up,
    Down,
    Left,
    Right,
    Home,
    End,
    PageUp,
    PageDown,
    Function(u8),
}

/// What each system does its own way. Errors are sentences for the agent, who tells the person.
trait Desktop {
    /// The main screen first.
    fn screens(&mut self) -> Result<Vec<Area>, String>;
    fn capture(&mut self, area: Area) -> Result<image::RgbaImage, String>;
    /// The app that a press at `at` would reach. May move the pointer there.
    fn app_at(&mut self, at: Point) -> Result<App, String>;
    /// The app that a key would reach.
    fn focused_app(&mut self) -> Result<App, String>;
    /// The open windows, as app and title.
    fn windows(&mut self) -> Result<Vec<(App, String)>, String>;
    /// The installed app that `name` means.
    fn installed(&mut self, name: &str) -> Option<String>;
    /// Brings the app to the front, started first when it is not running. `name` came from `windows` or `installed`.
    fn open(&mut self, name: &str, running: bool) -> Result<(), String>;
    fn move_to(&mut self, at: Point) -> Result<(), String>;
    fn click(&mut self, at: Point, button: Button, count: u8, modifiers: &[Modifier]) -> Result<(), String>;
    fn drag(&mut self, from: Point, to: Point) -> Result<(), String>;
    /// Wheel steps at `at`: right and down are positive.
    fn scroll(&mut self, at: Point, steps: (i32, i32)) -> Result<(), String>;
    fn key(&mut self, modifiers: &[Modifier], key: Key) -> Result<(), String>;
    /// Types text without line breaks or tabs, whatever the keyboard layout.
    fn text(&mut self, text: &str) -> Result<(), String>;
}

/// Why a request was not carried out.
#[derive(Debug, PartialEq)]
enum Refusal {
    /// The person has not allowed this app yet, or `SCREEN`.
    Needs(String),
    Error(String),
}

impl From<String> for Refusal {
    fn from(error: String) -> Refusal {
        Refusal::Error(error)
    }
}

fn error(message: impl Into<String>) -> Refusal {
    Refusal::Error(message.into())
}

/// The last picture: the agent's points are pixels of it.
#[derive(Clone, Copy, Debug, PartialEq)]
struct View {
    area: Area,
    width: f64,
    height: f64,
}

impl View {
    fn point(&self, x: f64, y: f64) -> Result<Point, Refusal> {
        if !(0. ..self.width).contains(&x) || !(0. ..self.height).contains(&y) {
            return Err(error(format!("The point {x}, {y} is outside the picture, which is {} by {}.", self.width, self.height)));
        }
        Ok((self.area.x + (x + 0.5) * self.area.width / self.width, self.area.y + (y + 0.5) * self.area.height / self.height))
    }
}

/// What one IDE window remembers between requests.
#[derive(Default)]
pub struct Session {
    screen: usize,
    view: Option<View>,
    /// The app that the IDE covered to ask about it: it comes back before the step it was for.
    covered: Option<String>,
}

/// Carries out one request and answers `{text}`, `{text, picture}`, `{needs}` or `{error}`. Blocks: call it off the main
/// thread. `stopped` is the Stop button.
pub fn run(session: &mut Session, request: &Value, stopped: &AtomicBool) -> Value {
    let result = platform::open_desktop().map_err(Refusal::Error).and_then(|mut desktop| perform(&mut desktop, session, request, stopped));
    match result {
        Ok(answer) => answer,
        Err(Refusal::Needs(name)) => json!({ "needs": name }),
        Err(Refusal::Error(message)) => json!({ "error": message }),
    }
}

/// Apps that hold the person's secrets, or ask for them on the system's behalf.
fn is_off_limits(name: &str) -> bool {
    const PARTS: [&str; 15] = [
        "1password", "bitwarden", "keepass", "lastpass", "dashlane", "enpass", "proton pass", "keychain", "seahorse", "passwords and keys", "polkit", "securityagent",
        "coreauth", "pinentry", "credential",
    ];
    let name = name.to_lowercase();
    name == "passwords" || PARTS.iter().any(|part| name.contains(part))
}

fn permit(app: &App, request: &Value) -> Result<(), Refusal> {
    if app.own {
        return Err(error("That is PiPilot itself, which you cannot use this way. To reach another app, bring it to the front with \"open\"."));
    }
    if is_off_limits(&app.name) {
        return Err(error(format!("{} holds passwords or asks for them, so it is off limits. Ask the person to do this step.", app.name)));
    }
    if !is_allowed(&app.name, request) {
        return Err(Refusal::Needs(app.name.clone()));
    }
    Ok(())
}

fn is_allowed(name: &str, request: &Value) -> bool {
    request["allow"].as_array().is_some_and(|allowed| allowed.iter().any(|allowed| allowed == name))
}

fn go_on(stopped: &AtomicBool) -> Result<(), Refusal> {
    if stopped.load(Ordering::SeqCst) { Err(error("The person pressed Stop.")) } else { Ok(()) }
}

fn rest(time: Duration, stopped: &AtomicBool) -> Result<(), Refusal> {
    let until = std::time::Instant::now() + time;
    loop {
        go_on(stopped)?;
        let left = until.saturating_duration_since(std::time::Instant::now());
        if left.is_zero() {
            return Ok(());
        }
        std::thread::sleep(left.min(Duration::from_millis(50)));
    }
}

fn perform(desktop: &mut dyn Desktop, session: &mut Session, request: &Value, stopped: &AtomicBool) -> Result<Value, Refusal> {
    go_on(stopped)?;
    if !is_allowed(SCREEN, request) {
        return Err(Refusal::Needs(SCREEN.into()));
    }
    if let Some(app) = session.covered.take().filter(|app| is_allowed(app, request)) {
        // An app that does not come back is found out by the step itself.
        let _ = desktop.open(&app, true);
        rest(SETTLE, stopped)?;
    }
    let result = step(desktop, session, request, stopped);
    if let Err(Refusal::Needs(app)) = &result
        && request["action"] != "open"
    {
        session.covered = Some(app.clone());
    }
    result
}

fn step(desktop: &mut dyn Desktop, session: &mut Session, request: &Value, stopped: &AtomicBool) -> Result<Value, Refusal> {
    let point = |x: &str, y: &str| -> Result<Point, Refusal> {
        let view = session.view.ok_or_else(|| error("Take a picture first: points are read from it."))?;
        match (request[x].as_f64(), request[y].as_f64()) {
            (Some(x), Some(y)) => view.point(x, y),
            _ => Err(error(format!("This needs {x} and {y}, in pixels of the last picture."))),
        }
    };
    let done = match request["action"].as_str().unwrap_or_default() {
        "picture" => {
            if let Some(screen) = request["screen"].as_u64() {
                session.screen = (screen as usize).saturating_sub(1);
            }
            return picture(desktop, session, String::new());
        }
        "apps" => {
            let windows = desktop.windows()?;
            let lines: Vec<String> = windows.iter().map(|(app, title)| if title.is_empty() { app.name.clone() } else { format!("{}: {title}", app.name) }).collect();
            return Ok(json!({ "text": if lines.is_empty() { "No windows are open.".into() } else { lines.join("\n") } }));
        }
        "open" => {
            let wanted = request["app"].as_str().map(str::trim).filter(|name| !name.is_empty()).ok_or_else(|| error("Say which app to open."))?;
            let running = find(wanted, desktop.windows()?.into_iter().map(|(app, _)| app));
            let app = match &running {
                Some(app) => app.clone(),
                None => App { name: desktop.installed(wanted).ok_or_else(|| error(format!("No app called {wanted} was found on this computer.")))?, own: false },
            };
            permit(&app, request)?;
            desktop.open(&app.name, running.is_some())?;
            // Starting takes longer than coming forward.
            rest(if running.is_some() { Duration::ZERO } else { Duration::from_millis(2000) }, stopped)?;
            format!("Opened {}.", app.name)
        }
        "move" => {
            let at = point("x", "y")?;
            permit(&desktop.app_at(at)?, request)?;
            desktop.move_to(at)?;
            "Moved the pointer.".into()
        }
        "click" => {
            let at = point("x", "y")?;
            let button = match request["button"].as_str() {
                Some("right") => Button::Right,
                Some("middle") => Button::Middle,
                _ => Button::Left,
            };
            let modifiers = request["keys"].as_str().map(parse_modifiers).transpose()?.unwrap_or_default();
            let app = desktop.app_at(at)?;
            permit(&app, request)?;
            desktop.click(at, button, request["count"].as_u64().unwrap_or(1).clamp(1, 3) as u8, &modifiers)?;
            format!("Clicked in {}.", app.name)
        }
        "drag" => {
            let (from, to) = (point("x", "y")?, point("to_x", "to_y")?);
            // The end first: looking may move the pointer, and it has to start at the start.
            permit(&desktop.app_at(to)?, request)?;
            permit(&desktop.app_at(from)?, request)?;
            desktop.drag(from, to)?;
            "Dragged.".into()
        }
        "scroll" => {
            let at = point("x", "y")?;
            let amount = request["amount"].as_i64().unwrap_or(5).clamp(1, 50) as i32;
            let steps = match request["direction"].as_str() {
                Some("up") => (0, -amount),
                Some("left") => (-amount, 0),
                Some("right") => (amount, 0),
                _ => (0, amount),
            };
            let app = desktop.app_at(at)?;
            permit(&app, request)?;
            desktop.scroll(at, steps)?;
            format!("Scrolled in {}.", app.name)
        }
        "type" => {
            let text = request["text"].as_str().filter(|text| !text.is_empty()).ok_or_else(|| error("Say which text to type."))?;
            let app = desktop.focused_app()?;
            permit(&app, request)?;
            type_text(desktop, &app, text, stopped)?;
            format!("Typed in {}.", app.name)
        }
        "key" => {
            let (modifiers, key) = parse_keys(request["keys"].as_str().unwrap_or_default())?;
            let app = desktop.focused_app()?;
            permit(&app, request)?;
            desktop.key(&modifiers, key)?;
            format!("Pressed {} in {}.", request["keys"].as_str().unwrap_or_default(), app.name)
        }
        "wait" => {
            rest(Duration::from_secs_f64(request["seconds"].as_f64().unwrap_or(2.).clamp(0.1, 15.)), stopped)?;
            return picture(desktop, session, "Waited.".into());
        }
        other => return Err(error(format!("Unknown action \"{other}\"."))),
    };
    rest(SETTLE, stopped)?;
    picture(desktop, session, done)
}

/// The app that `wanted` means: the exact name, else the only one with it in its name.
fn find(wanted: &str, apps: impl Iterator<Item = App>) -> Option<App> {
    let wanted = wanted.to_lowercase();
    let mut close: Vec<App> = Vec::new();
    for app in apps {
        let name = app.name.to_lowercase();
        if name == wanted {
            return Some(app);
        }
        if name.contains(&wanted) && !close.contains(&app) {
            close.push(app);
        }
    }
    (close.len() == 1).then(|| close.remove(0))
}

/// `find` over names, for the systems' lists of installed apps.
#[allow(dead_code)]
fn find_name(wanted: &str, names: impl Iterator<Item = String>) -> Option<String> {
    let mut names: Vec<String> = names.collect();
    // "Code" is Visual Studio Code only when nothing is closer: the shortest name wins.
    names.sort_by_key(String::len);
    find(wanted, names.iter().map(|name| App { name: name.clone(), own: false }))
        .map(|app| app.name)
        .or_else(|| names.into_iter().find(|name| name.to_lowercase().contains(&wanted.to_lowercase())))
}

fn type_text(desktop: &mut dyn Desktop, app: &App, text: &str, stopped: &AtomicBool) -> Result<(), Refusal> {
    let mut typed = 0;
    let characters: Vec<char> = text.replace("\r\n", "\n").chars().collect();
    for chunk in characters.chunks(TYPED_AT_ONCE) {
        go_on(stopped)?;
        let front = desktop.focused_app()?;
        if front != *app {
            return Err(error(format!("{} came to the front after {typed} characters, so the typing stopped.", front.name)));
        }
        let mut plain = String::new();
        for &character in chunk {
            let key = match character {
                '\n' => Key::Enter,
                '\t' => Key::Tab,
                _ => {
                    plain.push(character);
                    continue;
                }
            };
            if !plain.is_empty() {
                desktop.text(&std::mem::take(&mut plain))?;
            }
            desktop.key(&[], key)?;
        }
        if !plain.is_empty() {
            desktop.text(&plain)?;
        }
        typed += chunk.len();
    }
    Ok(())
}

fn picture(desktop: &mut dyn Desktop, session: &mut Session, done: String) -> Result<Value, Refusal> {
    let screens = desktop.screens()?;
    session.screen = session.screen.min(screens.len().saturating_sub(1));
    let area = *screens.get(session.screen).ok_or_else(|| error("No screen was found."))?;
    let full = desktop.capture(area)?;
    let (width, height) = fit(full.width(), full.height());
    let image = if (width, height) == full.dimensions() { full } else { image::imageops::resize(&full, width, height, image::imageops::FilterType::Triangle) };
    session.view = Some(View { area, width: f64::from(width), height: f64::from(height) });
    // A JPEG: every picture goes to the model again with each step, and as a PNG a few of them are more than it takes.
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 82).encode_image(&image::DynamicImage::from(image).to_rgb8()).map_err(|error| error.to_string())?;
    let front = desktop.focused_app().map(|app| if app.own { " PiPilot itself is in front.".into() } else { format!(" {} is in front.", app.name) }).unwrap_or_default();
    let screen = if screens.len() > 1 { format!(" This is screen {} of {}.", session.screen + 1, screens.len()) } else { String::new() };
    let text = format!("{done} The picture is {width} by {height}.{front}{screen}");
    Ok(json!({ "text": text.trim_start(), "picture": base64::engine::general_purpose::STANDARD.encode(jpeg) }))
}

/// The size of a picture that the model sees unchanged.
fn fit(width: u32, height: u32) -> (u32, u32) {
    let scale = (PICTURE.0 / f64::from(width)).min(PICTURE.1 / f64::from(height)).min(1.);
    let side = |side: u32| ((f64::from(side) * scale).round() as u32).max(1);
    (side(width), side(height))
}

fn modifier(name: &str) -> Option<Modifier> {
    Some(match name {
        "ctrl" | "control" => Modifier::Control,
        "shift" => Modifier::Shift,
        "alt" | "option" | "opt" => Modifier::Alt,
        "cmd" | "command" | "super" | "win" | "windows" | "meta" => Modifier::System,
        _ => return None,
    })
}

fn parse_modifiers(keys: &str) -> Result<Vec<Modifier>, Refusal> {
    keys.split('+').map(|name| modifier(&name.trim().to_lowercase()).ok_or_else(|| error(format!("\"{name}\" cannot be held during a click.")))).collect()
}

/// "ctrl+shift+t", "Enter", "cmd++".
fn parse_keys(keys: &str) -> Result<(Vec<Modifier>, Key), Refusal> {
    let keys = keys.trim();
    let (held, last) = match keys.strip_suffix('+') {
        Some("") => ("", "+"),
        Some(held) => (held.strip_suffix('+').ok_or_else(|| error(format!("\"{keys}\" has no key after the +.")))?, "+"),
        None => keys.rsplit_once('+').unwrap_or(("", keys)),
    };
    let modifiers = if held.is_empty() { Vec::new() } else { parse_modifiers(held)? };
    let name = last.trim().to_lowercase();
    let mut characters = last.chars();
    let key = match name.as_str() {
        "enter" | "return" => Key::Enter,
        "tab" => Key::Tab,
        "escape" | "esc" => Key::Escape,
        "backspace" => Key::Backspace,
        "delete" | "del" => Key::Delete,
        "insert" => Key::Insert,
        "space" => Key::Char(' '),
        "up" | "arrowup" => Key::Up,
        "down" | "arrowdown" => Key::Down,
        "left" | "arrowleft" => Key::Left,
        "right" | "arrowright" => Key::Right,
        "home" => Key::Home,
        "end" => Key::End,
        "pageup" | "page_up" => Key::PageUp,
        "pagedown" | "page_down" => Key::PageDown,
        _ => match (characters.next(), characters.next()) {
            // A shortcut names the key, not the letter it types: Ctrl+T is not Ctrl+Shift+T.
            (Some(only), None) if !only.is_control() => Key::Char(if modifiers.is_empty() { only } else { only.to_lowercase().next().unwrap_or(only) }),
            _ => match name.strip_prefix('f').and_then(|number| number.parse().ok()) {
                Some(number @ 1..=12) => Key::Function(number),
                _ => return Err(error(format!("\"{last}\" is not a key. Use names such as Enter, Escape, Up, F5 or ctrl+s."))),
            },
        },
    };
    Ok((modifiers, key))
}

#[cfg(test)]
mod tests;
