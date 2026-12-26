//! Computer use on Windows: GDI pictures and `SendInput`. Windows itself keeps input from apps that run as
//! administrator, and its sign-in and permission screens are on a desktop of their own.

use std::path::{Path, PathBuf};
use std::time::Duration;

use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM, POINT, RECT};
use windows_sys::core::BOOL;
use windows_sys::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows_sys::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, CAPTUREBLT, CreateCompatibleBitmap, CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC, DeleteObject, EnumDisplayMonitors, GetDC, GetDIBits, HDC,
    HMONITOR, ReleaseDC, SRCCOPY, SelectObject,
};
use windows_sys::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_WHEEL, MOUSEINPUT, SendInput, VK_BACK, VK_CONTROL, VK_DELETE, VK_DOWN, VK_END,
    VK_ESCAPE, VK_F1, VK_HOME, VK_INSERT, VK_LEFT, VK_LWIN, VK_MENU, VK_NEXT, VK_PRIOR, VK_RETURN, VK_RIGHT, VK_SHIFT, VK_TAB, VK_UP, VkKeyScanW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GA_ROOT, GetAncestor, GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible, SW_RESTORE, SetCursorPos, SetForegroundWindow, ShowWindow,
    WindowFromPoint,
};

use super::{App, Area, Button, Desktop, Key, Modifier, Point};

const STEP: Duration = Duration::from_millis(12);
/// WHEEL_DELTA: one step of the wheel.
const WHEEL: i32 = 120;

pub(super) struct Win32;

pub(super) fn open_desktop() -> Result<Win32, String> {
    Ok(Win32)
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn title(window: HWND) -> String {
    let mut text = [0u16; 512];
    // SAFETY: the buffer and its length belong together, and a dead window gives an empty title.
    let length = unsafe { GetWindowTextW(window, text.as_mut_ptr(), text.len() as i32) };
    String::from_utf16_lossy(&text[..length.max(0) as usize])
}

fn process_id(window: HWND) -> u32 {
    let mut process = 0;
    // SAFETY: writes the id into the local; a dead window leaves it 0.
    unsafe { GetWindowThreadProcessId(window, &mut process) };
    process
}

fn process_path(process: u32) -> Option<PathBuf> {
    let mut path = [0u16; 1024];
    let mut length = path.len() as u32;
    // SAFETY: the handle is checked, used for one query into a buffer of the given length, and closed once.
    let read = unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, process);
        if handle.is_null() {
            return None;
        }
        let read = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, path.as_mut_ptr(), &mut length);
        CloseHandle(handle);
        read
    };
    (read != 0).then(|| PathBuf::from(String::from_utf16_lossy(&path[..length as usize])))
}

/// The name a program gives itself, such as "Google Chrome" for chrome.exe.
fn description(program: &Path) -> Option<String> {
    let file = wide(program.to_str()?);
    // SAFETY: `file` is NUL-terminated. The block is as long as Windows asked for and outlives the pointers into it, and
    // each value's length is checked before it is read.
    unsafe {
        let size = GetFileVersionInfoSizeW(file.as_ptr(), std::ptr::null_mut());
        let mut block = vec![0u8; size as usize];
        if size == 0 || GetFileVersionInfoW(file.as_ptr(), 0, size, block.as_mut_ptr().cast()) == 0 {
            return None;
        }
        let (mut value, mut length) = (std::ptr::null_mut(), 0);
        if VerQueryValueW(block.as_ptr().cast(), wide("\\VarFileInfo\\Translation").as_ptr(), &mut value, &mut length) == 0 || length < 4 {
            return None;
        }
        let [language, page] = value.cast::<[u16; 2]>().read_unaligned();
        let name = wide(&format!("\\StringFileInfo\\{language:04x}{page:04x}\\FileDescription"));
        if VerQueryValueW(block.as_ptr().cast(), name.as_ptr(), &mut value, &mut length) == 0 || length < 2 {
            return None;
        }
        let text = std::slice::from_raw_parts(value.cast::<u16>(), length as usize);
        let text = String::from_utf16_lossy(text).trim_end_matches('\0').trim().to_owned();
        (!text.is_empty()).then_some(text)
    }
}

fn app_of(window: HWND) -> Option<App> {
    let process = process_id(window);
    let own = process == std::process::id();
    let path = process_path(process);
    let stem = path.as_deref().and_then(Path::file_stem).map(|stem| stem.to_string_lossy().into_owned());
    let name = match (&path, stem) {
        // The frame around every Store app: its title is the app's.
        (_, Some(stem)) if stem.eq_ignore_ascii_case("ApplicationFrameHost") => title(window),
        (Some(path), Some(stem)) => description(path).unwrap_or(stem),
        // A process that Windows does not let others look at.
        _ => title(window),
    };
    let own = own || std::env::current_exe().is_ok_and(|exe| Some(exe) == path);
    (own || !name.is_empty()).then_some(App { name, own })
}

/// The windows a person would see on the taskbar.
fn open_windows() -> Vec<HWND> {
    unsafe extern "system" fn collect(window: HWND, list: LPARAM) -> BOOL {
        // SAFETY: `list` is the vector below, which outlives `EnumWindows`; the queries take any window.
        unsafe {
            let mut cloaked = 0u32;
            DwmGetWindowAttribute(window, DWMWA_CLOAKED as u32, (&raw mut cloaked).cast(), 4);
            if IsWindowVisible(window) != 0 && cloaked == 0 && !title(window).is_empty() {
                (*(list as *mut Vec<HWND>)).push(window);
            }
        }
        1
    }
    let mut windows: Vec<HWND> = Vec::new();
    // SAFETY: the callback runs during the call only, and nothing else uses the vector meanwhile.
    unsafe { EnumWindows(Some(collect), &raw mut windows as LPARAM) };
    windows
}

/// The Start menu's shortcuts: what the person can open by name.
fn shortcuts() -> Vec<(String, PathBuf)> {
    fn read(folder: &Path, depth: usize, found: &mut Vec<(String, PathBuf)>) {
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                if depth < 4 {
                    read(&path, depth + 1, found);
                }
            } else if path.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("lnk"))
                && let Some(name) = path.file_stem()
            {
                found.push((name.to_string_lossy().into_owned(), path));
            }
        }
    }
    let mut found = Vec::new();
    for root in ["ProgramData", "APPDATA"].into_iter().filter_map(std::env::var_os) {
        read(&Path::new(&root).join("Microsoft\\Windows\\Start Menu\\Programs"), 0, &mut found);
    }
    found
}

fn send(inputs: &[INPUT]) -> Result<(), String> {
    // SAFETY: the pointer, count and element size describe one live slice of initialized structs.
    let sent = unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), size_of::<INPUT>() as i32) };
    std::thread::sleep(STEP);
    if sent as usize == inputs.len() { Ok(()) } else { Err("Windows did not let the input through. The app may run as administrator.".into()) }
}

fn mouse(flags: u32, data: i32) -> INPUT {
    INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dx: 0, dy: 0, mouseData: data as u32, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
}

fn keyboard(key: u16, scan: u16, flags: u32) -> INPUT {
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: key, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
}

fn virtual_key(modifier: Modifier) -> u16 {
    match modifier {
        Modifier::Control => VK_CONTROL,
        Modifier::Shift => VK_SHIFT,
        Modifier::Alt => VK_MENU,
        Modifier::System => VK_LWIN,
    }
}

/// Runs `step` with the keys down, and lets them go whatever happens.
fn holding(modifiers: &[Modifier], step: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
    let keys: Vec<u16> = modifiers.iter().map(|&modifier| virtual_key(modifier)).collect();
    let down = keys.iter().try_for_each(|&key| send(&[keyboard(key, 0, 0)]));
    let done = down.and_then(|()| step());
    for &key in keys.iter().rev() {
        let _ = send(&[keyboard(key, 0, KEYEVENTF_KEYUP)]);
    }
    done
}

impl Desktop for Win32 {
    fn screens(&mut self) -> Result<Vec<Area>, String> {
        unsafe extern "system" fn collect(_: HMONITOR, _: HDC, place: *mut RECT, list: LPARAM) -> BOOL {
            // SAFETY: Windows passes a valid rectangle, and `list` is the vector below, which outlives the call.
            unsafe { (*(list as *mut Vec<RECT>)).push(*place) };
            1
        }
        let mut places: Vec<RECT> = Vec::new();
        // SAFETY: the callback runs during the call only, and nothing else uses the vector meanwhile.
        unsafe { EnumDisplayMonitors(std::ptr::null_mut(), std::ptr::null(), Some(collect), &raw mut places as LPARAM) };
        // The main screen is the one at the origin.
        places.sort_by_key(|place| (place.left, place.top) != (0, 0));
        Ok(places.iter().map(|place| Area { x: place.left.into(), y: place.top.into(), width: (place.right - place.left).into(), height: (place.bottom - place.top).into() }).collect())
    }

    fn capture(&mut self, area: Area) -> Result<image::RgbaImage, String> {
        let (width, height) = (area.width as i32, area.height as i32);
        let mut data = vec![0u8; width as usize * height as usize * 4];
        // SAFETY: a zeroed header is valid. The rows are top down with 4 bytes a pixel, which is the buffer's size. The
        // bitmap leaves the context before it is read, and every object is freed once, also when a step failed.
        let rows = unsafe {
            let mut info: BITMAPINFO = std::mem::zeroed();
            info.bmiHeader = BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: width, biHeight: -height, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB, ..info.bmiHeader };
            let screen = GetDC(std::ptr::null_mut());
            let memory = CreateCompatibleDC(screen);
            let bitmap = CreateCompatibleBitmap(screen, width, height);
            let before = SelectObject(memory, bitmap);
            let copied = BitBlt(memory, 0, 0, width, height, screen, area.x as i32, area.y as i32, SRCCOPY | CAPTUREBLT);
            SelectObject(memory, before);
            let rows = if copied == 0 { 0 } else { GetDIBits(memory, bitmap, 0, height as u32, data.as_mut_ptr().cast(), &mut info, DIB_RGB_COLORS) };
            DeleteObject(bitmap);
            DeleteDC(memory);
            ReleaseDC(std::ptr::null_mut(), screen);
            rows
        };
        if rows != height {
            return Err("Windows did not give a picture of the screen. It may be locked.".into());
        }
        for pixel in data.chunks_exact_mut(4) {
            pixel.swap(0, 2);
            pixel[3] = 255;
        }
        image::RgbaImage::from_raw(width as u32, height as u32, data).ok_or_else(|| "The picture of the screen was cut short.".into())
    }

    fn app_at(&mut self, at: Point) -> Result<App, String> {
        // SAFETY: takes a point and returns a window or null, which the next call takes too.
        let window = unsafe { GetAncestor(WindowFromPoint(POINT { x: at.0 as i32, y: at.1 as i32 }), GA_ROOT) };
        app_of(window).ok_or_else(|| "The window there does not say which app it is, so it cannot be used.".into())
    }

    fn focused_app(&mut self) -> Result<App, String> {
        // SAFETY: no arguments; null when no window is in front.
        app_of(unsafe { GetForegroundWindow() }).ok_or_else(|| "No app has the keyboard. Click in one first.".into())
    }

    fn windows(&mut self) -> Result<Vec<(App, String)>, String> {
        Ok(open_windows().into_iter().filter_map(|window| Some((app_of(window)?, title(window)))).collect())
    }

    fn installed(&mut self, name: &str) -> Option<String> {
        super::find_name(name, shortcuts().into_iter().map(|(name, _)| name))
    }

    fn open(&mut self, name: &str, running: bool) -> Result<(), String> {
        if running {
            let window = open_windows().into_iter().find(|&window| app_of(window).is_some_and(|app| app.name == name)).ok_or("The window is gone.")?;
            // Windows lets the app that had the last input choose the window in front.
            holding(&[Modifier::Alt], || {
                // SAFETY: each call takes any window handle and fails for a dead one.
                let forward = unsafe {
                    if IsIconic(window) != 0 {
                        ShowWindow(window, SW_RESTORE);
                    }
                    SetForegroundWindow(window)
                };
                if forward == 0 { Err(format!("Windows did not bring {name} to the front.")) } else { Ok(()) }
            })
        } else {
            let (_, shortcut) = shortcuts().into_iter().find(|(shortcut, _)| shortcut == name).ok_or("The app is gone.")?;
            // explorer.exe opens the shortcut as a double click does, with the person's own rights.
            std::process::Command::new("explorer.exe").arg(shortcut).spawn().map(drop).map_err(|error| format!("{name} did not start: {error}"))
        }
    }

    fn move_to(&mut self, at: Point) -> Result<(), String> {
        // SAFETY: plain numbers.
        let moved = unsafe { SetCursorPos(at.0 as i32, at.1 as i32) };
        std::thread::sleep(STEP);
        if moved == 0 { Err("Windows did not let the pointer move.".into()) } else { Ok(()) }
    }

    fn click(&mut self, at: Point, button: Button, count: u8, modifiers: &[Modifier]) -> Result<(), String> {
        self.move_to(at)?;
        let (down, up) = match button {
            Button::Left => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
            Button::Right => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
            Button::Middle => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
        };
        holding(modifiers, || (0..count).try_for_each(|_| send(&[mouse(down, 0), mouse(up, 0)])))
    }

    fn drag(&mut self, from: Point, to: Point) -> Result<(), String> {
        self.move_to(from)?;
        send(&[mouse(MOUSEEVENTF_LEFTDOWN, 0)])?;
        let moved = (1..=20).try_for_each(|step| {
            let part = f64::from(step) / 20.;
            self.move_to((from.0 + (to.0 - from.0) * part, from.1 + (to.1 - from.1) * part))
        });
        std::thread::sleep(Duration::from_millis(100));
        send(&[mouse(MOUSEEVENTF_LEFTUP, 0)])?;
        moved
    }

    fn scroll(&mut self, at: Point, (right, down): (i32, i32)) -> Result<(), String> {
        self.move_to(at)?;
        // The wheel counts away from the person.
        (0..down.abs()).try_for_each(|_| send(&[mouse(MOUSEEVENTF_WHEEL, -down.signum() * WHEEL)]))?;
        (0..right.abs()).try_for_each(|_| send(&[mouse(MOUSEEVENTF_HWHEEL, right.signum() * WHEEL)]))
    }

    fn key(&mut self, modifiers: &[Modifier], key: Key) -> Result<(), String> {
        let (code, extended) = match key {
            Key::Char(character) => {
                if modifiers.is_empty() {
                    return self.text(character.encode_utf8(&mut [0; 4]));
                }
                let mut units = [0; 2];
                // SAFETY: plain number; -1 when the layout has no such key.
                let code = unsafe { VkKeyScanW(character.encode_utf16(&mut units)[0]) };
                if code == -1 {
                    return Err(format!("The keyboard has no key for {character}."));
                }
                (code as u16 & 0xff, false)
            }
            Key::Enter => (VK_RETURN, false),
            Key::Tab => (VK_TAB, false),
            Key::Escape => (VK_ESCAPE, false),
            Key::Backspace => (VK_BACK, false),
            Key::Delete => (VK_DELETE, true),
            Key::Insert => (VK_INSERT, true),
            Key::Up => (VK_UP, true),
            Key::Down => (VK_DOWN, true),
            Key::Left => (VK_LEFT, true),
            Key::Right => (VK_RIGHT, true),
            Key::Home => (VK_HOME, true),
            Key::End => (VK_END, true),
            Key::PageUp => (VK_PRIOR, true),
            Key::PageDown => (VK_NEXT, true),
            Key::Function(number) => (VK_F1 + u16::from(number) - 1, false),
        };
        let flags = if extended { KEYEVENTF_EXTENDEDKEY } else { 0 };
        holding(modifiers, || send(&[keyboard(code, 0, flags), keyboard(code, 0, flags | KEYEVENTF_KEYUP)]))
    }

    fn text(&mut self, text: &str) -> Result<(), String> {
        for character in text.chars().filter(|character| !character.is_control()) {
            let mut units = [0; 2];
            let inputs: Vec<INPUT> = character.encode_utf16(&mut units).iter().flat_map(|&unit| [keyboard(0, unit, KEYEVENTF_UNICODE), keyboard(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)]).collect();
            send(&inputs)?;
        }
        Ok(())
    }
}
