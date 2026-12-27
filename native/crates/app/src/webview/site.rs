//! The browser tab's page: an ordinary website in the system's own web engine (WebKitGTK, WKWebView, WebView2), beside
//! the webviews extensions draw in. It is a top-level page, so a site that refuses frames (`X-Frame-Options`,
//! `frame-ancestors`) opens as it does in a browser.
//!
//! A website is not trusted. It gets no extension bridge, no `vscode-resource` files and none of the schemes the host
//! page's webviews register, and it lives in a profile of its own. The one thing it can send is console text, which is
//! shown as text. The PiPilot extension's toolbar drives it (`SitePage::run`); the workbench gives a page to no other
//! extension's panel.

use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::rc::Rc;
use std::time::{Duration, Instant};

use futures::channel::mpsc::UnboundedSender;
use gpui::{App, Div, Window, canvas, div, prelude::*, px};
use serde_json::{Value, json};

use super::{Native, WebviewEvent};

/// The channel a page's events reach `Workbench::handle_webview_event` on.
pub const SITE_CHANNEL: &str = "site";
/// The isolated world the toolbar's scripts run in, where the engine has worlds: a page cannot see or change them there.
#[cfg(not(target_os = "windows"))]
pub(super) const WORLD: &str = "pipilot";
/// The message handler the console script posts to (`window.webkit.messageHandlers`).
#[cfg(not(target_os = "windows"))]
pub(super) const CONSOLE_HANDLER: &str = "pipilotConsole";
/// Console lines taken from a page in a second; a page that floods it loses the rest.
const CONSOLE_LINES_PER_SECOND: u32 = 100;
const CONSOLE_LINE_BYTES: usize = 8 * 1024;

/// Copies the page's console, uncaught errors and failed resources to `post`.
const CONSOLE_SCRIPT: &str = r#"(() => {
  const post = POST;
  const show = value => {
    if (typeof value === 'string') return value;
    if (value instanceof Error) return value.stack && value.stack.includes(value.message) ? value.stack : `${value.name}: ${value.message}\n${value.stack ?? ''}`;
    try { return typeof value === 'object' && value ? JSON.stringify(value) : String(value); } catch { return String(value); }
  };
  const report = (level, values) => { try { post(JSON.stringify({ level, text: values.map(show).join(' ').slice(0, 4000) })); } catch {} };
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    const original = console[level];
    console[level] = function (...values) { report(level, values); return original.apply(this, values); };
  }
  addEventListener('error', event => {
    const from = event.target;
    if (from && from !== window && (from.src || from.href)) report('error', [`Failed to load ${from.src || from.href}`]);
    else report('error', [event.error ?? `${event.message} (${event.filename}:${event.lineno})`]);
  }, true);
  addEventListener('unhandledrejection', event => report('error', ['Uncaught (in promise)', event.reason]));
})();"#;

pub(super) fn console_script() -> String {
    #[cfg(not(target_os = "windows"))]
    let post = format!("(handler => text => handler.postMessage(text))(window.webkit.messageHandlers.{CONSOLE_HANDLER})");
    // WebView2 runs it in every frame; only the page itself reports.
    #[cfg(target_os = "windows")]
    let post = "window === window.top ? (webview => text => webview.postMessage(text))(window.chrome.webview) : () => {}";
    CONSOLE_SCRIPT.replace("POST", &post)
}

/// What a native page reports with.
pub(super) struct Site {
    /// The panel's handle.
    pub(super) id: String,
    /// Where the browser's cookies, storage and cache live. macOS keeps its own, by bundle id.
    #[cfg_attr(target_os = "macos", allow(dead_code, reason = "WebKit picks the folder"))]
    pub(super) profile: PathBuf,
    events: UnboundedSender<WebviewEvent>,
    lines: Cell<(Instant, u32)>,
    last: RefCell<Value>,
}

impl Site {
    pub(super) fn emit(&self, data: Value) {
        let _ = self.events.unbounded_send(WebviewEvent { id: self.id.clone(), channel: SITE_CHANNEL.into(), data, read: None });
    }

    /// The page's address, title and history as the toolbar shows them, when they changed.
    pub(super) fn state(&self, url: &str, title: &str, loading: bool, progress: f64, back: bool, forward: bool) {
        let state = json!({ "type": "state", "url": url, "title": title, "loading": loading, "progress": (progress * 100.).round(), "back": back, "forward": forward });
        if *self.last.borrow() != state {
            *self.last.borrow_mut() = state.clone();
            self.emit(state);
        }
    }

    /// One console line, as the page wrote it.
    pub(super) fn console(&self, text: &str) {
        let (since, lines) = self.lines.get();
        let (since, lines) = if since.elapsed() > Duration::from_secs(1) { (Instant::now(), 0) } else { (since, lines) };
        self.lines.set((since, lines + 1));
        if lines >= CONSOLE_LINES_PER_SECOND || text.len() > CONSOLE_LINE_BYTES * 4 {
            return;
        }
        let Ok(line) = serde_json::from_str::<Value>(text) else { return };
        let (Some(level), Some(text)) = (line["level"].as_str(), line["text"].as_str()) else { return };
        let level = ["log", "info", "warn", "error", "debug"].into_iter().find(|known| *known == level).unwrap_or("log");
        self.emit(json!({ "type": "console", "level": level, "text": text }));
    }

    /// The page asked for a new window: the toolbar opens it as a tab.
    pub(super) fn open(&self, url: &str) {
        if is_web(url) {
            self.emit(json!({ "type": "open", "url": url }));
        }
    }

    pub(super) fn failed(&self, url: &str, text: &str) {
        self.emit(json!({ "type": "failed", "url": url, "text": text }));
    }

    /// A file the person saved from the page: the toolbar offers it to the chat. `path` is None when it was not saved.
    pub(super) fn downloaded(&self, path: Option<&std::path::Path>) {
        self.emit(match path {
            Some(path) => json!({ "type": "download", "path": path.to_string_lossy() }),
            None => json!({ "type": "download" }),
        });
    }

    /// The person pressed into the page. On macOS the page is an element, and GPUI gives it the focus itself.
    #[cfg(not(target_os = "macos"))]
    pub(super) fn focused(&self) {
        self.emit(json!({ "type": "focus" }));
    }

    pub(super) fn answer(&self, id: &Value, value: &Value) {
        self.emit(json!({ "type": "answer", "id": id, "value": value }));
    }
}

/// An address a page may be sent to.
pub(super) fn is_web(url: &str) -> bool {
    url::Url::parse(url).is_ok_and(|url| matches!(url.scheme(), "http" | "https") && url.has_host())
}

/// `name` in `folder`, numbered when it is taken. A site picks the name, so only its last part counts.
#[cfg(not(target_os = "windows"))]
pub(super) fn free_name(folder: &std::path::Path, name: &str) -> PathBuf {
    let name = std::path::Path::new(name).file_name().map_or_else(|| "download".into(), |name| name.to_string_lossy().trim_start_matches('.').to_owned());
    let name = if name.is_empty() { "download".to_owned() } else { name };
    let (stem, extension) = name.rsplit_once('.').map_or((name.as_str(), String::new()), |(stem, extension)| (stem, format!(".{extension}")));
    std::iter::once(folder.join(&name)).chain((1..).map(|number| folder.join(format!("{stem} ({number}){extension}")))).find(|path| !path.exists()).expect("a free number")
}

/// Where the toolbar's page leaves room for the site, in its own pixels.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Layout {
    visible: bool,
    /// Top, right, bottom and left insets.
    insets: [f32; 4],
    /// A phone or tablet: the page's size, centred in the room and no larger than it.
    size: Option<(f32, f32)>,
}

impl Layout {
    fn read(message: &Value) -> Self {
        let number = |key: &str| message[key].as_f64().filter(|value| value.is_finite()).unwrap_or_default().clamp(0., 20_000.) as f32;
        let size = (number("width"), number("height"));
        Layout {
            visible: message["visible"] == true,
            insets: ["top", "right", "bottom", "left"].map(number),
            size: (size.0 > 0. && size.1 > 0.).then_some(size),
        }
    }
}

pub struct SitePage {
    native: Native,
    site: Rc<Site>,
    layout: Cell<Layout>,
}

impl SitePage {
    pub fn new(window: &mut Window, cx: &mut App, id: &str, profile: PathBuf, events: UnboundedSender<WebviewEvent>) -> Self {
        let site = Rc::new(Site { id: id.to_owned(), profile, events, lines: Cell::new((Instant::now(), 0)), last: RefCell::default() });
        SitePage { native: Native::site(window, cx, site.clone()), site, layout: Cell::default() }
    }

    /// One request of the toolbar.
    pub fn run(&self, message: &Value) {
        let id = &message["id"];
        match message["op"].as_str().unwrap_or_default() {
            "place" => {
                self.layout.set(Layout::read(message));
                if !self.layout.get().visible {
                    self.hide();
                }
            }
            "go" => {
                if let Some(url) = message["url"].as_str().filter(|url| is_web(url)) {
                    self.native.go(url);
                }
            }
            "back" => self.native.back(),
            "forward" => self.native.forward(),
            "reload" => self.native.reload(),
            "stop" => self.native.stop(),
            "zoom" => self.native.set_page_zoom(message["value"].as_f64().unwrap_or(1.).clamp(0.25, 5.)),
            "agent" => self.native.set_user_agent(message["value"].as_str().filter(|value| !value.is_empty())),
            "inspect" => self.native.open_inspector(),
            "focus" => self.native.take_keyboard(),
            "eval" => {
                let (site, id) = (self.site.clone(), id.clone());
                self.native.evaluate_for(message["script"].as_str().unwrap_or_default(), Box::new(move |value| site.answer(&id, &value)));
            }
            "shot" => {
                let (site, id) = (self.site.clone(), id.clone());
                // The page's pixels as a PNG in base64, or null.
                self.native.picture(Box::new(move |png| {
                    use base64::Engine;
                    site.answer(&id, &png.map_or(Value::Null, |png| json!(base64::engine::general_purpose::STANDARD.encode(png))));
                }));
            }
            _ => {}
        }
    }

    pub fn is_shown(&self) -> bool {
        self.layout.get().visible
    }

    pub fn hide(&self) {
        self.native.hide();
    }

    pub fn has_keyboard(&self) -> bool {
        self.native.has_keyboard()
    }

    pub fn take_keyboard(&self, window: &mut Window, cx: &mut App) {
        #[cfg(target_os = "macos")]
        if let Some(focus) = self.native.focus_handle(cx) {
            return window.focus(&focus, cx);
        }
        self.native.take_keyboard();
        window.blur(cx);
    }

    pub fn release_keyboard(&self) {
        self.native.release_keyboard();
    }

    #[cfg(not(target_os = "windows"))]
    pub fn edit_command(&self, command: &str) {
        self.native.edit_command(command);
    }

    /// WebView2 takes its editing keys itself.
    #[cfg(target_os = "windows")]
    pub fn edit_command(&self, _command: &str) {}

    pub fn reattach(&mut self, window: &mut Window, cx: &mut App) -> bool {
        #[cfg(target_os = "macos")]
        return self.native.reattach(window, cx);
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (window, cx);
            true
        }
    }

    /// The page over the toolbar's webview, in the room it leaves.
    pub fn element(&self) -> Div {
        let Layout { insets: [top, right, bottom, left], size, .. } = self.layout.get();
        #[cfg(target_os = "macos")]
        let element = self.native.native_element();
        #[cfg(not(target_os = "macos"))]
        let element: Option<gpui::NativeView> = None;
        let view = self.native.view();
        let body = match element {
            Some(element) => div().size_full().child(element),
            None => div().size_full().child(canvas(move |bounds, window, cx| super::place(&view, window, bounds, cx), |_, _, _, _| {}).size_full()),
        };
        let page = match size {
            Some((width, height)) => body.flex_none().w(px(width)).h(px(height)).max_w_full().max_h_full(),
            None => body,
        };
        div().absolute().top(px(top)).right(px(right)).bottom(px(bottom)).left(px(left)).flex().items_center().justify_center().child(page)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn site() -> (Site, futures::channel::mpsc::UnboundedReceiver<WebviewEvent>) {
        let (events, received) = futures::channel::mpsc::unbounded();
        (Site { id: "panel".into(), profile: PathBuf::new(), events, lines: Cell::new((Instant::now(), 0)), last: RefCell::default() }, received)
    }

    fn drain(received: &mut futures::channel::mpsc::UnboundedReceiver<WebviewEvent>) -> Vec<Value> {
        std::iter::from_fn(|| received.try_recv().ok()).map(|event| event.data).collect()
    }

    #[test]
    fn only_web_addresses_open() {
        for url in ["http://localhost:3000/", "https://example.com/a?b", "http://[::1]:8080"] {
            assert!(is_web(url), "{url}");
        }
        for url in ["file:///etc/passwd", "javascript:alert(1)", "vscode-webview://x/index.html", "data:text/html,hi", "command:x", "example.com", ""] {
            assert!(!is_web(url), "{url}");
        }
    }

    #[test]
    fn console_lines_are_text_and_a_flood_is_cut() {
        let (site, mut received) = site();
        site.console(r#"{"level":"warn","text":"<b>hi</b>"}"#);
        site.console(r#"{"level":"answer","text":"x"}"#);
        site.console(r#"{"type":"focus"}"#);
        site.console("not json");
        assert_eq!(drain(&mut received), [json!({ "type": "console", "level": "warn", "text": "<b>hi</b>" }), json!({ "type": "console", "level": "log", "text": "x" })]);
        for _ in 0..1000 {
            site.console(r#"{"level":"log","text":"x"}"#);
        }
        assert!(drain(&mut received).len() <= CONSOLE_LINES_PER_SECOND as usize);
    }

    #[test]
    fn a_state_is_reported_once_and_new_windows_only_for_the_web() {
        let (site, mut received) = site();
        for _ in 0..2 {
            site.state("https://a.b/", "A", false, 1., true, false);
        }
        site.open("file:///etc/passwd");
        site.open("https://a.b/new");
        let got = drain(&mut received);
        assert_eq!(got.len(), 2, "{got:?}");
        assert_eq!(got[1], json!({ "type": "open", "url": "https://a.b/new" }));
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn a_saved_file_keeps_its_name_and_never_replaces_another() {
        let folder = std::env::temp_dir().join(format!("pipilot-downloads-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        for (asked, saved) in [("cat.png", "cat.png"), ("cat.png", "cat (1).png"), ("../../.bashrc", "bashrc"), ("..", "download")] {
            let path = free_name(&folder, asked);
            assert_eq!(path, folder.join(saved));
            std::fs::write(path, "").unwrap();
        }
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_saved_file_is_reported_with_its_place() {
        let (site, mut received) = site();
        site.downloaded(Some(std::path::Path::new("/d/cat.png")));
        site.downloaded(None);
        assert_eq!(drain(&mut received), [json!({ "type": "download", "path": "/d/cat.png" }), json!({ "type": "download" })]);
    }

    #[test]
    fn a_layout_takes_only_sane_numbers() {
        let layout = Layout::read(&json!({ "visible": true, "top": 48, "left": -5, "right": "x", "bottom": 1e99, "width": 390, "height": 844 }));
        assert_eq!(layout, Layout { visible: true, insets: [48., 0., 20_000., 0.], size: Some((390., 844.)) });
        assert_eq!(Layout::read(&json!({ "width": 390 })), Layout::default());
    }
}
