//! Speaking instead of typing, with the speech recognition the system has: free, and nothing to download.
//! macOS types what it hears into the focused text box by itself. Windows gives the words, and they are put there.
//! Linux has none.

#[cfg(target_os = "windows")]
mod windows;

/// What comes from the recognizer, on a thread of its own.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub enum Heard {
    Words(String),
    /// It stopped listening, with the reason when it failed.
    Over(Option<Trouble>),
}

/// Why there is no listening, and the page of the system's settings that helps.
pub struct Trouble {
    pub words: String,
    pub settings: Option<&'static str>,
}

/// Listens until it is dropped.
pub struct Listening {
    #[cfg(target_os = "windows")]
    _stop: std::sync::mpsc::Sender<()>,
}

pub const AVAILABLE: bool = cfg!(any(target_os = "macos", target_os = "windows"));

/// Starts to listen. None when the system shows and ends it itself, as macOS does.
#[cfg(target_os = "windows")]
pub fn start(heard: impl Fn(Heard) + Send + 'static) -> Option<Listening> {
    Some(Listening { _stop: windows::start(heard) })
}

/// The system's own Start Dictation, as in every app's Edit menu. It asks the person to turn dictation on when it is off.
#[cfg(target_os = "macos")]
pub fn start(_: impl Fn(Heard) + Send + 'static) -> Option<Listening> {
    use objc2::{MainThreadMarker, sel};
    if let Some(main) = MainThreadMarker::new() {
        let app = objc2_app_kit::NSApplication::sharedApplication(main);
        // SAFETY: the action takes its sender, which may be nil, and the responders that have it are AppKit's.
        unsafe { app.sendAction_to_from(sel!(startDictation:), None, None) };
    }
    None
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn start(_: impl Fn(Heard) + Send + 'static) -> Option<Listening> {
    None
}
