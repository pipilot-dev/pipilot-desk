//! Working on with no window on the screen. While the always-on agent has something to do, closing the last window only
//! hides it: its extension host, and with it the agent, goes on. The tray icon (`tray.rs`) says so and brings the
//! window back, as starting PiPilot again does.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};

use futures::StreamExt;
use gpui::{App, Global, Window, WindowHandle, WindowId};

use crate::tray::{Choice, Shown, Tray};
use crate::workbench::Workbench;

/// Started when the person signed in to the computer (extensions/builtin/pipilot/login.js): nothing shows at first.
pub const FLAG: &str = "--background";
static STARTS_HIDDEN: AtomicBool = AtomicBool::new(false);

#[derive(Default)]
struct Background {
    keep: bool,
    shown: Shown,
    tray: Option<Tray>,
    /// Hidden, or not shown since the start.
    hidden: HashSet<WindowId>,
}

impl Global for Background {}

pub fn start_hidden() {
    STARTS_HIDDEN.store(true, Ordering::Relaxed);
}

pub fn starts_hidden() -> bool {
    STARTS_HIDDEN.load(Ordering::Relaxed)
}

/// The windows of the start are made: from now on a new one shows.
pub fn started(cx: &mut App) {
    if !STARTS_HIDDEN.swap(false, Ordering::Relaxed) {
        return;
    }
    for handle in workbenches(cx) {
        // GPUI's Linux windows are always mapped; the others were made without showing.
        #[cfg(target_os = "linux")]
        let _ = handle.update(cx, |_, window, cx| hide(window, cx));
        #[cfg(not(target_os = "linux"))]
        cx.default_global::<Background>().hidden.insert(handle.window_id());
    }
    refresh_tray(cx);
}

fn workbenches(cx: &App) -> Vec<WindowHandle<Workbench>> {
    cx.windows().into_iter().filter_map(|handle| handle.downcast::<Workbench>()).collect()
}

#[cfg(test)]
pub fn is_hidden(window: WindowId, cx: &App) -> bool {
    cx.try_global::<Background>().is_some_and(|background| background.hidden.contains(&window))
}

/// Whether closing the last window hides it.
pub fn keeps(cx: &App) -> bool {
    cx.try_global::<Background>().is_some_and(|background| background.keep)
}

/// What the agent said: whether it has work to do, and what the tray says of it.
pub fn set(keep: bool, shown: Shown, cx: &mut App) {
    let background = cx.default_global::<Background>();
    if background.keep == keep && background.shown == shown {
        return;
    }
    background.keep = keep;
    background.shown = shown;
    refresh_tray(cx);
}

/// The icon is there while the agent has work, and while a window is hidden: it is the way back to it.
fn refresh_tray(cx: &mut App) {
    let open: HashSet<WindowId> = workbenches(cx).iter().map(|handle| handle.window_id()).collect();
    let background = cx.default_global::<Background>();
    background.hidden.retain(|window| open.contains(window));
    if !background.keep && background.hidden.is_empty() {
        background.tray = None;
        return;
    }
    if let Some(tray) = &background.tray {
        tray.update(&background.shown);
        return;
    }
    // A test has no desktop to put an icon on.
    if cfg!(test) {
        return;
    }
    let (sender, mut choices) = futures::channel::mpsc::unbounded();
    match Tray::new(&background.shown, move |choice| drop(sender.unbounded_send(choice))) {
        Ok(tray) => background.tray = Some(tray),
        // A desktop without a tray: PiPilot comes back when it is started again.
        Err(error) => return eprintln!("[tray] {error:#}"),
    }
    cx.spawn(async move |cx| {
        while let Some(choice) = choices.next().await {
            cx.update(|cx| choose(choice, cx));
        }
    })
    .detach();
}

fn choose(choice: Choice, cx: &mut App) {
    let paused = cx.default_global::<Background>().shown.paused;
    if matches!(choice, Choice::Open | Choice::Agent) {
        reveal_all(cx);
    }
    let front = cx.window_stack().into_iter().flatten().find_map(|handle| handle.downcast::<Workbench>()).or_else(|| workbenches(cx).into_iter().next());
    let Some(front) = front else { return };
    let _ = front.update(cx, |workbench, window, cx| match choice {
        Choice::Open => window.activate_window(),
        Choice::Agent => {
            window.activate_window();
            drop(workbench.execute_command("pipilot.agent.page", Vec::new(), window, cx));
        }
        Choice::Pause => drop(workbench.execute_command(if paused { "pipilot.agent.resume" } else { "pipilot.agent.pause" }, Vec::new(), window, cx)),
        Choice::Quit => workbench.quit_from_tray(window, cx),
    });
}

pub fn hide(window: &mut Window, cx: &mut App) {
    cx.default_global::<Background>().hidden.insert(window.window_handle().window_id());
    // Outside this update: the system may answer at once, and GPUI cannot take an event during one.
    #[cfg(target_os = "windows")]
    crate::win32::set_shown(window, false);
    #[cfg(target_os = "macos")]
    {
        let ns_window = crate::dialog::app_kit_window(window);
        cx.spawn(async move |_| {
            if let Some(window) = ns_window {
                window.orderOut(None);
            }
        })
        .detach();
    }
    #[cfg(target_os = "linux")]
    match crate::x11::window_xid(window).map(|xid| crate::x11::set_mapped(xid, false)) {
        Some(Ok(())) => {}
        // Wayland has no way to hide a window that stays: it goes to the task bar.
        _ => window.minimize_window(),
    }
    cx.defer(refresh_tray);
}

/// Brings a window to the front, also a hidden one.
pub fn reveal(window: &mut Window, cx: &mut App) {
    if cx.default_global::<Background>().hidden.remove(&window.window_handle().window_id()) {
        #[cfg(target_os = "windows")]
        crate::win32::set_shown(window, true);
        #[cfg(target_os = "linux")]
        if let Some(xid) = crate::x11::window_xid(window) {
            let _ = crate::x11::set_mapped(xid, true);
        }
        cx.defer(refresh_tray);
    }
    window.refresh();
    window.activate_window();
}

/// Shows every hidden window. False when there was none.
pub fn reveal_all(cx: &mut App) -> bool {
    let hidden = cx.default_global::<Background>().hidden.clone();
    let mut any = false;
    for handle in workbenches(cx).into_iter().filter(|handle| hidden.contains(&handle.window_id())) {
        any |= handle.update(cx, |_, window, cx| reveal(window, cx)).is_ok();
    }
    any
}
