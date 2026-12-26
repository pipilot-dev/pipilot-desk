//! Computer use on macOS: `screencapture` for pictures and Quartz events for input. macOS asks the person for two
//! permissions the first time, Screen Recording and Accessibility.

use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::ptr::NonNull;
use std::time::Duration;

use objc2_app_kit::{NSApplicationActivationPolicy, NSRunningApplication, NSWorkspace};
use objc2_core_foundation::{CFRetained, CGPoint};
use objc2_core_graphics::{CGDirectDisplayID, CGDisplayBounds, CGError, CGEvent, CGEventField, CGEventFlags, CGEventTapLocation, CGEventType, CGGetActiveDisplayList, CGMouseButton, CGScrollEventUnit};

use super::{App, Area, Button, Desktop, Key, Modifier, Point};

const STEP: Duration = Duration::from_millis(12);

type AXUIElement = *const c_void;

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
    fn AXUIElementCreateSystemWide() -> AXUIElement;
    fn AXUIElementCopyElementAtPosition(application: AXUIElement, x: f32, y: f32, element: *mut AXUIElement) -> i32;
    fn AXUIElementGetPid(element: AXUIElement, process: *mut i32) -> i32;
    fn CFRelease(object: *const c_void);
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
    fn CGPreflightPostEventAccess() -> bool;
    fn CGRequestPostEventAccess() -> bool;
}

pub(super) struct Quartz;

pub(super) fn open_desktop() -> Result<Quartz, String> {
    // SAFETY: no arguments. The request calls show the system's question once and return.
    let (screen, input) = unsafe { (CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess(), (AXIsProcessTrusted() && CGPreflightPostEventAccess()) || CGRequestPostEventAccess()) };
    let missing: Vec<&str> = [(screen, "Screen Recording"), (input, "Accessibility")].into_iter().filter(|(allowed, _)| !allowed).map(|(_, name)| name).collect();
    if missing.is_empty() {
        return Ok(Quartz);
    }
    Err(format!(
        "macOS has not given PiPilot IDE this permission yet: {}. The person has to turn it on in System Settings, Privacy & Security, and start PiPilot IDE again. Stop here and tell them.",
        missing.join(" and ")
    ))
}

fn app_of(process: i32) -> Option<App> {
    let own = process == std::process::id() as i32;
    let app = NSRunningApplication::runningApplicationWithProcessIdentifier(process);
    let name = app.and_then(|app| app.localizedName()).map(|name| name.to_string());
    match name {
        Some(name) => Some(App { name, own }),
        None => own.then(|| App { name: "PiPilot".into(), own }),
    }
}

/// The apps with windows or a Dock icon, and where each is on the disk.
fn running() -> Vec<(App, Option<PathBuf>)> {
    let apps = NSWorkspace::sharedWorkspace().runningApplications();
    apps.iter()
        .filter(|app| app.activationPolicy() == NSApplicationActivationPolicy::Regular)
        .filter_map(|app| Some((app_of(app.processIdentifier())?, app.bundleURL().and_then(|url| url.path()).map(|path| PathBuf::from(path.to_string())))))
        .collect()
}

fn installed_apps() -> Vec<(String, PathBuf)> {
    let own = std::env::var_os("HOME").map(|home| Path::new(&home).join("Applications"));
    ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities"]
        .into_iter()
        .map(PathBuf::from)
        .chain(own)
        .filter_map(|folder| std::fs::read_dir(folder).ok())
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|extension| extension == "app"))
        .filter_map(|path| Some((path.file_stem()?.to_string_lossy().into_owned(), path)))
        .collect()
}

fn flags(modifiers: &[Modifier]) -> CGEventFlags {
    modifiers.iter().fold(CGEventFlags::empty(), |flags, modifier| {
        flags
            | match modifier {
                Modifier::Control => CGEventFlags::MaskControl,
                Modifier::Shift => CGEventFlags::MaskShift,
                Modifier::Alt => CGEventFlags::MaskAlternate,
                Modifier::System => CGEventFlags::MaskCommand,
            }
    })
}

fn post(event: Option<CFRetained<CGEvent>>) -> Result<(), String> {
    let event = event.ok_or("macOS did not make the event.")?;
    CGEvent::post(CGEventTapLocation::HIDEventTap, Some(&event));
    std::thread::sleep(STEP);
    Ok(())
}

fn mouse(kind: CGEventType, at: Point, button: CGMouseButton, count: u8, held: CGEventFlags) -> Result<(), String> {
    let event = CGEvent::new_mouse_event(None, kind, CGPoint { x: at.0, y: at.1 }, button);
    // Always set, as an event otherwise carries the keys that are down at that moment.
    CGEvent::set_flags(event.as_deref(), held);
    CGEvent::set_integer_value_field(event.as_deref(), CGEventField::MouseEventClickState, count.into());
    post(event)
}

fn press(code: u16, held: CGEventFlags, text: Option<&[u16]>) -> Result<(), String> {
    for down in [true, false] {
        let event = CGEvent::new_keyboard_event(None, code, down);
        CGEvent::set_flags(event.as_deref(), held);
        if let Some(text) = text {
            // SAFETY: the pointer and the length describe one live slice, which the call copies.
            unsafe { CGEvent::keyboard_set_unicode_string(event.as_deref(), text.len() as _, text.as_ptr()) };
        }
        post(event)?;
    }
    Ok(())
}

/// The key of a character in a shortcut, by its place on the US keyboard (Carbon's kVK_ANSI codes).
fn shortcut_code(character: char) -> Option<u16> {
    const KEYS: [(char, u16); 48] = [
        ('a', 0), ('s', 1), ('d', 2), ('f', 3), ('h', 4), ('g', 5), ('z', 6), ('x', 7), ('c', 8), ('v', 9), ('b', 11), ('q', 12), ('w', 13), ('e', 14), ('r', 15), ('y', 16), ('t', 17),
        ('1', 18), ('2', 19), ('3', 20), ('4', 21), ('6', 22), ('5', 23), ('=', 24), ('+', 24), ('9', 25), ('7', 26), ('-', 27), ('8', 28), ('0', 29), (']', 30), ('o', 31), ('u', 32),
        ('[', 33), ('i', 34), ('p', 35), ('l', 37), ('j', 38), ('\'', 39), ('k', 40), (';', 41), ('\\', 42), (',', 43), ('/', 44), ('n', 45), ('m', 46), ('.', 47), (' ', 49),
    ];
    KEYS.iter().find(|(key, _)| *key == character).map(|(_, code)| *code)
}

impl Desktop for Quartz {
    fn screens(&mut self) -> Result<Vec<Area>, String> {
        let mut displays: [CGDirectDisplayID; 16] = [0; 16];
        let mut count = 0;
        // SAFETY: the list has room for the 16 displays the call may write, and both locals outlive it.
        let result = unsafe { CGGetActiveDisplayList(16, displays.as_mut_ptr(), &mut count) };
        if result != CGError::Success {
            return Err("macOS did not list the screens.".into());
        }
        // The main display is the first.
        Ok(displays[..count as usize]
            .iter()
            .map(|&display| {
                let bounds = CGDisplayBounds(display);
                Area { x: bounds.origin.x, y: bounds.origin.y, width: bounds.size.width, height: bounds.size.height }
            })
            .collect())
    }

    fn capture(&mut self, area: Area) -> Result<image::RgbaImage, String> {
        // A folder of this person alone, and the file is gone as soon as it is read.
        let file = std::env::temp_dir().join(format!("pipilot-screen-{}.png", std::process::id()));
        // The system's own tool: the calls it replaces are gone from the newest macOS, and it uses this app's permission.
        let taken = Command::new("/usr/sbin/screencapture")
            .args(["-x", "-t", "png", "-R", &format!("{},{},{},{}", area.x, area.y, area.width, area.height)])
            .arg(&file)
            .status()
            .is_ok_and(|status| status.success());
        let picture = std::fs::read(&file);
        let _ = std::fs::remove_file(&file);
        let picture = picture.ok().filter(|bytes| taken && !bytes.is_empty()).ok_or("macOS did not give a picture of the screen. It may be locked.")?;
        image::load_from_memory_with_format(&picture, image::ImageFormat::Png).map(|image| image.to_rgba8()).map_err(|error| error.to_string())
    }

    fn app_at(&mut self, at: Point) -> Result<App, String> {
        let mut process = 0;
        // SAFETY: both elements follow the create and copy rules, so each is released once after its last use, and the
        // out pointers are live locals.
        let found = unsafe {
            let system = AXUIElementCreateSystemWide();
            let mut element = std::ptr::null();
            let found = AXUIElementCopyElementAtPosition(system, at.0 as f32, at.1 as f32, &mut element) == 0;
            CFRelease(system);
            match NonNull::new(element.cast_mut()) {
                Some(element) if found => {
                    let known = AXUIElementGetPid(element.as_ptr(), &mut process) == 0;
                    CFRelease(element.as_ptr());
                    known
                }
                _ => false,
            }
        };
        found.then(|| app_of(process)).flatten().ok_or_else(|| "macOS does not say which app is there, so it cannot be used.".into())
    }

    fn focused_app(&mut self) -> Result<App, String> {
        let front = NSWorkspace::sharedWorkspace().frontmostApplication();
        front.and_then(|app| app_of(app.processIdentifier())).ok_or_else(|| "No app has the keyboard. Click in one first.".into())
    }

    fn windows(&mut self) -> Result<Vec<(App, String)>, String> {
        Ok(running().into_iter().map(|(app, _)| (app, String::new())).collect())
    }

    fn installed(&mut self, name: &str) -> Option<String> {
        super::find_name(name, installed_apps().into_iter().map(|(name, _)| name))
    }

    fn open(&mut self, name: &str, is_running: bool) -> Result<(), String> {
        let path = if is_running {
            running().into_iter().find(|(app, _)| app.name == name).and_then(|(_, path)| path)
        } else {
            installed_apps().into_iter().find(|(app, _)| app == name).map(|(_, path)| path)
        };
        let opened = Command::new("/usr/bin/open").arg("-a").arg(path.ok_or("The app is gone.")?).status().is_ok_and(|status| status.success());
        if opened { Ok(()) } else { Err(format!("macOS did not open {name}.")) }
    }

    fn move_to(&mut self, at: Point) -> Result<(), String> {
        mouse(CGEventType::MouseMoved, at, CGMouseButton::Left, 0, CGEventFlags::empty())
    }

    fn click(&mut self, at: Point, button: Button, count: u8, modifiers: &[Modifier]) -> Result<(), String> {
        self.move_to(at)?;
        let (down, up, button) = match button {
            Button::Left => (CGEventType::LeftMouseDown, CGEventType::LeftMouseUp, CGMouseButton::Left),
            Button::Right => (CGEventType::RightMouseDown, CGEventType::RightMouseUp, CGMouseButton::Right),
            Button::Middle => (CGEventType::OtherMouseDown, CGEventType::OtherMouseUp, CGMouseButton::Center),
        };
        // Each press says which one of a double or triple click it is.
        (1..=count).try_for_each(|number| {
            mouse(down, at, button, number, flags(modifiers))?;
            mouse(up, at, button, number, flags(modifiers))
        })
    }

    fn drag(&mut self, from: Point, to: Point) -> Result<(), String> {
        let none = CGEventFlags::empty();
        self.move_to(from)?;
        mouse(CGEventType::LeftMouseDown, from, CGMouseButton::Left, 1, none)?;
        let moved = (1..=20).try_for_each(|step| {
            let part = f64::from(step) / 20.;
            mouse(CGEventType::LeftMouseDragged, (from.0 + (to.0 - from.0) * part, from.1 + (to.1 - from.1) * part), CGMouseButton::Left, 1, none)
        });
        std::thread::sleep(Duration::from_millis(100));
        mouse(CGEventType::LeftMouseUp, to, CGMouseButton::Left, 1, none)?;
        moved
    }

    fn scroll(&mut self, at: Point, (right, down): (i32, i32)) -> Result<(), String> {
        self.move_to(at)?;
        for _ in 0..down.abs().max(right.abs()) {
            // Three lines a step, as a wheel does; the numbers count up and left.
            post(CGEvent::new_scroll_wheel_event2(None, CGScrollEventUnit::Line, 2, -down.signum() * 3, -right.signum() * 3, 0))?;
        }
        Ok(())
    }

    fn key(&mut self, modifiers: &[Modifier], key: Key) -> Result<(), String> {
        const FUNCTION: [u16; 12] = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111];
        let code = match key {
            Key::Char(character) if modifiers.is_empty() => return self.text(character.encode_utf8(&mut [0; 4])),
            Key::Char(character) => shortcut_code(character).ok_or_else(|| format!("The keyboard has no key for {character}."))?,
            Key::Enter => 36,
            Key::Tab => 48,
            Key::Escape => 53,
            Key::Backspace => 51,
            Key::Delete => 117,
            Key::Insert => 114,
            Key::Up => 126,
            Key::Down => 125,
            Key::Left => 123,
            Key::Right => 124,
            Key::Home => 115,
            Key::End => 119,
            Key::PageUp => 116,
            Key::PageDown => 121,
            Key::Function(number) => FUNCTION[usize::from(number).clamp(1, 12) - 1],
        };
        press(code, flags(modifiers), None)
    }

    fn text(&mut self, text: &str) -> Result<(), String> {
        for character in text.chars().filter(|character| !character.is_control()) {
            // The text of the event wins over its key code.
            press(0, CGEventFlags::empty(), Some(character.encode_utf16(&mut [0; 2])))?;
        }
        Ok(())
    }
}
