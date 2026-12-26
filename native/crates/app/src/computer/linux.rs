//! Computer use on X11, through the XTEST extension. Wayland has no way for one app to see or use the others without a
//! system dialog for each session, so a Wayland session says so.

use std::time::Duration;

use gtk::gio;
use gtk::gio::prelude::AppInfoExt;
use x11rb::connection::Connection;
use x11rb::protocol::randr::ConnectionExt as _;
use x11rb::protocol::xkb::{self, ConnectionExt as _};
use x11rb::protocol::xproto::{
    AtomEnum, BUTTON_PRESS_EVENT, BUTTON_RELEASE_EVENT, ClientMessageEvent, ConfigureWindowAux, ConnectionExt as _, EventMask, ImageFormat, InputFocus, KEY_PRESS_EVENT,
    KEY_RELEASE_EVENT, MOTION_NOTIFY_EVENT, MapState, StackMode, Window,
};
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;
use xkbcommon::xkb::{Keysym, keysyms, utf32_to_keysym};

use super::{App, Area, Button, Desktop, Key, Modifier, Point};

/// Between two events of one gesture: apps drop what comes faster.
const STEP: Duration = Duration::from_millis(12);

pub(super) struct X11 {
    connection: RustConnection,
    root: Window,
    depth: u8,
}

fn failed(error: impl std::fmt::Display) -> String {
    format!("The screen's server refused: {error}")
}

pub(super) fn open_desktop() -> Result<X11, String> {
    if std::env::var_os("WAYLAND_DISPLAY").is_some_and(|display| !display.is_empty()) {
        return Err("Computer use does not work in a Wayland session yet. The person can sign out and choose an X11 (Xorg) session on the sign-in screen.".into());
    }
    let (connection, screen) = x11rb::connect(None).map_err(failed)?;
    let (root, depth) = {
        let screen = &connection.setup().roots[screen];
        (screen.root, screen.root_depth)
    };
    connection.xtest_get_version(2, 2).map_err(failed)?.reply().map_err(|_| "This screen does not let apps press keys (it has no XTEST).".to_owned())?;
    Ok(X11 { connection, root, depth })
}

/// The name of an app's launcher, for the window class that belongs to it.
fn launcher_name(class: &str) -> Option<String> {
    let class = class.to_lowercase();
    gio::AppInfo::all().into_iter().filter(|app| app.should_show()).find_map(|app| {
        let id = app.id()?.to_lowercase();
        let id = id.strip_suffix(".desktop").unwrap_or(&id);
        (id == class || id.rsplit('.').next() == Some(class.as_str())).then(|| app.name().to_string())
    })
}

impl X11 {
    fn atom(&self, name: &str) -> Option<u32> {
        self.connection.intern_atom(false, name.as_bytes()).ok()?.reply().ok().map(|reply| reply.atom)
    }

    fn property(&self, window: Window, name: &str) -> Option<Vec<u8>> {
        let reply = self.connection.get_property(false, window, self.atom(name)?, AtomEnum::ANY, 0, 4096).ok()?.reply().ok()?;
        (!reply.value.is_empty()).then_some(reply.value)
    }

    fn numbers(&self, window: Window, name: &str) -> Vec<u32> {
        self.property(window, name).unwrap_or_default().chunks_exact(4).map(|bytes| u32::from_ne_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])).collect()
    }

    /// The app of a window that has a class or a process.
    fn app(&self, window: Window) -> Option<App> {
        let own = self.numbers(window, "_NET_WM_PID").first() == Some(&std::process::id());
        // "instance\0Class\0".
        let class = self.property(window, "WM_CLASS").and_then(|value| String::from_utf8_lossy(&value).split('\0').nth(1).map(str::to_owned)).filter(|class| !class.is_empty());
        let class = match class {
            Some(class) => class,
            None if own => "PiPilot".into(),
            None => return None,
        };
        let own = own || crate::app_icon::window_app_id().is_some_and(|id| id.eq_ignore_ascii_case(&class));
        let name = if own { "PiPilot".into() } else { launcher_name(&class).unwrap_or(class) };
        Some(App { name, own })
    }

    /// The app of a top-level window. A window manager puts its own frame around the app's window, and that frame can
    /// have a class of its own, so the window it manages comes first.
    fn app_inside(&self, top: Window) -> Option<App> {
        let mut level = vec![top];
        let mut seen = Vec::new();
        for _ in 0..4 {
            let below: Vec<Window> = level.iter().filter_map(|&window| self.connection.query_tree(window).ok()?.reply().ok()).flat_map(|tree| tree.children).take(200).collect();
            seen.append(&mut level);
            level = below;
        }
        seen.append(&mut level);
        let managed = seen.iter().copied().find(|&window| self.property(window, "WM_STATE").is_some());
        managed.into_iter().chain(seen).find_map(|window| self.app(window))
    }

    /// The app of a window or of the nearest one around it.
    fn app_around(&self, mut window: Window) -> Option<App> {
        while window > 1 && window != self.root {
            if let Some(app) = self.app(window) {
                return Some(app);
            }
            window = self.connection.query_tree(window).ok()?.reply().ok()?.parent;
        }
        None
    }

    fn client_windows(&self) -> Result<Vec<Window>, String> {
        let managed = self.numbers(self.root, "_NET_CLIENT_LIST");
        if !managed.is_empty() {
            return Ok(managed);
        }
        // No window manager.
        let all = self.connection.query_tree(self.root).map_err(failed)?.reply().map_err(failed)?.children;
        Ok(all.into_iter().filter(|&window| self.connection.get_window_attributes(window).ok().and_then(|cookie| cookie.reply().ok()).is_some_and(|window| window.map_state == MapState::VIEWABLE)).collect())
    }

    fn fake(&self, event: u8, detail: u8, at: Point) -> Result<(), String> {
        self.connection.xtest_fake_input(event, detail, x11rb::CURRENT_TIME, self.root, at.0 as i16, at.1 as i16, 0).map_err(failed)?;
        // A round trip, so that the pause after it starts when the event has happened.
        self.connection.sync().map_err(failed)?;
        std::thread::sleep(STEP);
        Ok(())
    }

    fn press(&self, code: u8, down: bool) -> Result<(), String> {
        self.fake(if down { KEY_PRESS_EVENT } else { KEY_RELEASE_EVENT }, code, (0., 0.))
    }

    fn button(&self, button: u8, down: bool) -> Result<(), String> {
        self.fake(if down { BUTTON_PRESS_EVENT } else { BUTTON_RELEASE_EVENT }, button, (0., 0.))
    }

    /// Presses the key of each symbol with `held` down. A symbol the layout lacks gets a key that has none, for a moment.
    fn symbols(&self, held: &[u32], symbols: &[u32]) -> Result<(), String> {
        let setup = self.connection.setup();
        let (first, last) = (setup.min_keycode, setup.max_keycode);
        let map = self.connection.get_keyboard_mapping(first, last - first + 1).map_err(failed)?.reply().map_err(failed)?;
        let columns = usize::from(map.keysyms_per_keycode);
        let (mut group, mut caps_lock) = (0, false);
        if self.connection.xkb_use_extension(1, 0).ok().and_then(|cookie| cookie.reply().ok()).is_some_and(|reply| reply.supported)
            && let Some(state) = self.connection.xkb_get_state(xkb::ID::USE_CORE_KBD.into()).ok().and_then(|cookie| cookie.reply().ok())
        {
            group = usize::from(u8::from(state.group));
            caps_lock = u16::from(state.locked_mods) & 2 != 0;
        }
        // The core map holds two groups of two levels.
        let find = |symbol: u32| {
            (group < 2).then(|| {
                map.keysyms.chunks_exact(columns).enumerate().find_map(|(row, symbols)| {
                    let level = (0..2).find(|level| symbols.get(group * 2 + level) == Some(&symbol))?;
                    Some((first + row as u8, level == 1))
                })
            })?
        };
        let shift = find(keysyms::KEY_Shift_L);
        let spare = map.keysyms.chunks_exact(columns).rposition(|symbols| symbols.iter().all(|&symbol| symbol == 0)).map(|row| first + row as u8);
        let mut held_codes = Vec::new();
        for &symbol in held {
            held_codes.push(find(symbol).ok_or("The keyboard has no such modifier key.")?.0);
        }
        let mut borrowed = false;
        let mut pressed = Vec::new();
        let mut type_all = || -> Result<(), String> {
            for &code in &held_codes {
                pressed.push(code);
                self.press(code, true)?;
            }
            for &symbol in symbols {
                let (code, with_shift) = match find(symbol) {
                    Some((code, level)) => {
                        let letter = Keysym::new(symbol).key_char().is_some_and(|character| character.is_alphabetic());
                        (code, level != (caps_lock && letter && held.is_empty()))
                    }
                    None => {
                        let code = spare.ok_or("The keyboard has no room for a character that its layout lacks.")?;
                        borrowed = true;
                        self.connection.change_keyboard_mapping(1, code, map.keysyms_per_keycode, &vec![symbol; columns]).map_err(failed)?;
                        self.connection.sync().map_err(failed)?;
                        // Apps read the new map on their own time.
                        std::thread::sleep(Duration::from_millis(60));
                        (code, false)
                    }
                };
                let shift = shift.filter(|_| with_shift).map(|(code, _)| code).filter(|code| !held_codes.contains(code));
                for code in shift.into_iter().chain([code]) {
                    pressed.push(code);
                    self.press(code, true)?;
                }
                for code in [Some(code), shift].into_iter().flatten() {
                    self.press(code, false)?;
                    pressed.pop();
                }
            }
            Ok(())
        };
        let result = type_all();
        // Also after an error: a key must not stay down.
        for code in pressed.into_iter().rev() {
            let _ = self.press(code, false);
        }
        if let Some(code) = spare.filter(|_| borrowed) {
            std::thread::sleep(Duration::from_millis(60));
            let _ = self.connection.change_keyboard_mapping(1, code, map.keysyms_per_keycode, &vec![0; columns]);
            let _ = self.connection.sync();
        }
        result
    }
}

fn modifier_symbols(modifiers: &[Modifier]) -> Vec<u32> {
    modifiers
        .iter()
        .map(|modifier| match modifier {
            Modifier::Control => keysyms::KEY_Control_L,
            Modifier::Shift => keysyms::KEY_Shift_L,
            Modifier::Alt => keysyms::KEY_Alt_L,
            Modifier::System => keysyms::KEY_Super_L,
        })
        .collect()
}

impl Desktop for X11 {
    fn screens(&mut self) -> Result<Vec<Area>, String> {
        let mut monitors = self.connection.randr_get_monitors(self.root, true).map_err(failed)?.reply().map_err(failed)?.monitors;
        monitors.sort_by_key(|monitor| !monitor.primary);
        Ok(monitors.iter().map(|monitor| Area { x: monitor.x.into(), y: monitor.y.into(), width: monitor.width.into(), height: monitor.height.into() }).collect())
    }

    fn capture(&mut self, area: Area) -> Result<image::RgbaImage, String> {
        if self.depth != 24 && self.depth != 32 {
            return Err("The screen does not show true colours, so no picture could be taken.".into());
        }
        let (width, height) = (area.width as u16, area.height as u16);
        let mut data = self.connection.get_image(ImageFormat::Z_PIXMAP, self.root, area.x as i16, area.y as i16, width, height, u32::MAX).map_err(failed)?.reply().map_err(failed)?.data;
        for pixel in data.chunks_exact_mut(4) {
            pixel.swap(0, 2);
            pixel[3] = 255;
        }
        image::RgbaImage::from_raw(width.into(), height.into(), data).ok_or_else(|| "The picture of the screen was cut short.".into())
    }

    fn app_at(&mut self, at: Point) -> Result<App, String> {
        // The server knows which window takes a press there, also below one that lets presses through.
        self.move_to(at)?;
        let top = self.connection.query_pointer(self.root).map_err(failed)?.reply().map_err(failed)?.child;
        if top == x11rb::NONE {
            return Ok(App { name: "Desktop".into(), own: false });
        }
        self.app_inside(top).ok_or_else(|| "The window there does not say which app it is, so it cannot be used.".into())
    }

    fn focused_app(&mut self) -> Result<App, String> {
        let focus = self.connection.get_input_focus().map_err(failed)?.reply().map_err(failed)?.focus;
        self.app_around(focus)
            .or_else(|| self.app_around(*self.numbers(self.root, "_NET_ACTIVE_WINDOW").first()?))
            .ok_or_else(|| "No app has the keyboard. Click in one first.".into())
    }

    fn windows(&mut self) -> Result<Vec<(App, String)>, String> {
        let mut found = Vec::new();
        for window in self.client_windows()? {
            let Some(app) = self.app_inside(window) else { continue };
            let title = self.property(window, "_NET_WM_NAME").or_else(|| self.property(window, "WM_NAME")).unwrap_or_default();
            found.push((app, String::from_utf8_lossy(&title).into_owned()));
        }
        Ok(found)
    }

    fn installed(&mut self, name: &str) -> Option<String> {
        super::find_name(name, gio::AppInfo::all().into_iter().filter(|app| app.should_show()).map(|app| app.name().to_string()))
    }

    fn open(&mut self, name: &str, running: bool) -> Result<(), String> {
        if !running {
            let app = gio::AppInfo::all().into_iter().filter(|app| app.should_show()).find(|app| app.name() == name).ok_or("The app is gone.")?;
            return app.launch(&[], gio::AppLaunchContext::NONE).map_err(|error| format!("{name} did not start: {error}"));
        }
        // All of them, the oldest first: a dialog alone would leave its window behind the other apps.
        let windows: Vec<Window> = self.client_windows()?.into_iter().filter(|&window| self.app_inside(window).is_some_and(|app| app.name == name)).collect();
        let managed = self.property(self.root, "_NET_SUPPORTING_WM_CHECK").is_some();
        let kind = self.atom("_NET_ACTIVE_WINDOW").ok_or("The window did not come forward.")?;
        for &window in &windows {
            if managed {
                // Source 2: on the person's behalf.
                let event = ClientMessageEvent::new(32, window, kind, [2, x11rb::CURRENT_TIME, 0, 0, 0]);
                self.connection.send_event(false, self.root, EventMask::SUBSTRUCTURE_NOTIFY | EventMask::SUBSTRUCTURE_REDIRECT, event).map_err(failed)?;
            } else {
                self.connection.configure_window(window, &ConfigureWindowAux::new().stack_mode(StackMode::ABOVE)).map_err(failed)?;
                self.connection.set_input_focus(InputFocus::PARENT, window, x11rb::CURRENT_TIME).map_err(failed)?;
            }
        }
        if windows.is_empty() {
            return Err("The window is gone.".into());
        }
        self.connection.sync().map_err(failed)
    }

    fn move_to(&mut self, at: Point) -> Result<(), String> {
        self.fake(MOTION_NOTIFY_EVENT, 0, at)
    }

    fn click(&mut self, at: Point, button: Button, count: u8, modifiers: &[Modifier]) -> Result<(), String> {
        self.move_to(at)?;
        let button = match button {
            Button::Left => 1,
            Button::Middle => 2,
            Button::Right => 3,
        };
        let setup = self.connection.setup();
        let map = self.connection.get_keyboard_mapping(setup.min_keycode, setup.max_keycode - setup.min_keycode + 1).map_err(failed)?.reply().map_err(failed)?;
        let codes: Vec<u8> = modifier_symbols(modifiers)
            .iter()
            .filter_map(|symbol| map.keysyms.chunks_exact(map.keysyms_per_keycode.into()).position(|symbols| symbols.first() == Some(symbol)))
            .map(|row| setup.min_keycode + row as u8)
            .collect();
        for &code in &codes {
            self.press(code, true)?;
        }
        let clicked = (0..count).try_for_each(|_| self.button(button, true).and_then(|()| self.button(button, false)));
        for &code in codes.iter().rev() {
            self.press(code, false)?;
        }
        clicked
    }

    fn drag(&mut self, from: Point, to: Point) -> Result<(), String> {
        self.move_to(from)?;
        self.button(1, true)?;
        let moved = (1..=20).try_for_each(|step| {
            let part = f64::from(step) / 20.;
            self.move_to((from.0 + (to.0 - from.0) * part, from.1 + (to.1 - from.1) * part))
        });
        std::thread::sleep(Duration::from_millis(100));
        self.button(1, false)?;
        moved
    }

    fn scroll(&mut self, at: Point, steps: (i32, i32)) -> Result<(), String> {
        self.move_to(at)?;
        for (steps, back, forward) in [(steps.1, 4, 5), (steps.0, 6, 7)] {
            let button = if steps < 0 { back } else { forward };
            for _ in 0..steps.unsigned_abs() {
                self.button(button, true)?;
                self.button(button, false)?;
            }
        }
        Ok(())
    }

    fn key(&mut self, modifiers: &[Modifier], key: Key) -> Result<(), String> {
        let symbol = match key {
            Key::Char(character) => utf32_to_keysym(character.into()).raw(),
            Key::Enter => keysyms::KEY_Return,
            Key::Tab => keysyms::KEY_Tab,
            Key::Escape => keysyms::KEY_Escape,
            Key::Backspace => keysyms::KEY_BackSpace,
            Key::Delete => keysyms::KEY_Delete,
            Key::Insert => keysyms::KEY_Insert,
            Key::Up => keysyms::KEY_Up,
            Key::Down => keysyms::KEY_Down,
            Key::Left => keysyms::KEY_Left,
            Key::Right => keysyms::KEY_Right,
            Key::Home => keysyms::KEY_Home,
            Key::End => keysyms::KEY_End,
            Key::PageUp => keysyms::KEY_Prior,
            Key::PageDown => keysyms::KEY_Next,
            Key::Function(number) => keysyms::KEY_F1 + u32::from(number) - 1,
        };
        self.symbols(&modifier_symbols(modifiers), &[symbol])
    }

    fn text(&mut self, text: &str) -> Result<(), String> {
        let symbols: Vec<u32> = text.chars().filter(|character| !character.is_control()).map(|character| utf32_to_keysym(character.into()).raw()).collect();
        self.symbols(&[], &symbols)
    }
}
