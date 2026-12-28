//! The person's side of computer use (`crate::computer`): the setting that turns it on, and the bar with the Stop button
//! that stays over every app while PiPilot uses the computer.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use futures::channel::oneshot;
use gpui::{App, Bounds, Context, Entity, Window, WindowBounds, WindowHandle, WindowKind, WindowOptions, div, point, prelude::*, px, rgb, size};
use serde_json::{Value, json};

use super::Workbench;
use crate::commands::Outcome;
use crate::computer::{self, Session};

/// Only PiPilot's extension calls it, and it does nothing while the setting is off.
const COMMAND: &str = "_pipilot.computer";
const SETTING: &str = "pipilot.computerUse";
const BAR: (f32, f32) = (310., 38.);

#[derive(Default)]
pub struct ComputerUse {
    session: Arc<Mutex<Session>>,
    stopped: Arc<AtomicBool>,
}

/// Only PiPilot's extension calls these: a message from the system while the person is in another app, and where the app
/// is, to start it when they sign in to the computer.
const NOTIFY: &str = "_pipilot.notify";
const APP_PATH: &str = "_pipilot.appPath";
/// Whether the always-on agent has work, for `crate::background`.
const BACKGROUND: &str = "_pipilot.background";

impl Workbench {
    pub(super) fn register_computer_use_commands(&mut self) {
        self.commands.register(COMMAND, |workbench, args, window, cx| workbench.use_computer(args.into_iter().next().unwrap_or_default(), window, cx));
        self.commands.register(NOTIFY, |_, args, window, cx| {
            let message = args.into_iter().next().unwrap_or_default();
            if cx.active_window().is_none() {
                let main = window.window_handle();
                cx.set_app_identity(&crate::app_icon::window_app_id().unwrap_or_else(|| "PiPilot".into()), "PiPilot");
                let run = message["run"].clone();
                let workbench = cx.entity().downgrade();
                cx.on_system_notification_response(move |_, cx| {
                    cx.activate(true);
                    let run = run.clone();
                    let _ = main.update(cx, |_, window, cx| {
                        crate::background::reveal(window, cx);
                        if run.is_string() {
                            let _ = workbench.update(cx, |workbench, cx| drop(workbench.execute_command("pipilot.agent.open", vec![json!({ "id": run })], window, cx)));
                        }
                    });
                });
                let part = |key: &str| message[key].as_str().unwrap_or_default().to_owned().into();
                cx.show_system_notification(gpui::SystemNotification { tag: "pipilot-agent".into(), title: part("title"), body: part("body"), actions: Vec::new() });
            }
            Outcome::done()
        });
        self.commands.register(BACKGROUND, |_, args, _, cx| {
            let state = args.into_iter().next().unwrap_or_default();
            let shown = crate::tray::Shown { status: state["status"].as_str().unwrap_or_default().into(), paused: state["paused"] == true };
            crate::background::set(state["keep"] == true, shown, cx);
            Outcome::done()
        });
        self.commands.register(APP_PATH, |_, _, _, _| {
            // An AppImage runs from a folder that is gone when it ends.
            let app = std::env::var("APPIMAGE").ok().or_else(|| std::env::current_exe().ok().map(|path| path.to_string_lossy().into_owned()));
            Outcome::Ready(Ok(json!(app)))
        });
    }

    fn use_computer(&mut self, request: Value, window: &mut Window, cx: &mut Context<Self>) -> Outcome {
        if request["action"] == "end" {
            // The run is over, stopped or not: the next one starts afresh.
            self.computer_use.stopped = Arc::default();
            let workbench = cx.entity();
            cx.defer(move |cx| close_bar(&workbench, cx));
            return Outcome::done();
        }
        if self.setting(SETTING) != Value::Bool(true) {
            return Outcome::Ready(Ok(json!({ "error": "Computer use is off. The person can turn it on in the chat's + menu." })));
        }
        if bars(cx).iter().any(|bar| bar.read(cx).is_ok_and(|bar| bar.workbench != cx.entity().downgrade())) {
            return Outcome::Ready(Ok(json!({ "error": "PiPilot is already using the computer from another window." })));
        }
        let (session, stopped) = (self.computer_use.session.clone(), self.computer_use.stopped.clone());
        let (workbench, handle) = (cx.entity(), window.window_handle());
        let (sender, receiver) = oneshot::channel();
        let watching = request["watch"] == true;
        // Opening a window draws it at once, which reads the workbench that this command is still updating.
        cx.defer(move |cx| {
            // Without the Stop button nothing may happen.
            if !stopped.load(Ordering::SeqCst)
                && let Err(error) = show_bar(&workbench, handle, &stopped, watching, cx)
            {
                let _ = sender.send(Ok(json!({ "error": format!("The Stop button could not be shown, so nothing was done: {error:#}") })));
                return;
            }
            let step = cx.background_spawn(async move {
                let mut session = session.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                computer::run(&mut session, &request, &stopped)
            });
            cx.spawn(async move |cx| {
                let answer = step.await;
                // The question is asked in the chat, which another app may cover.
                if answer["needs"].is_string() {
                    let _ = handle.update(cx, |_, window, _| window.activate_window());
                }
                let _ = sender.send(Ok(answer));
            })
            .detach();
        });
        Outcome::Pending(receiver)
    }
}

fn bars(cx: &App) -> Vec<WindowHandle<StopBar>> {
    cx.windows().into_iter().filter_map(|window| window.downcast::<StopBar>()).collect()
}

fn close_bar(workbench: &Entity<Workbench>, cx: &mut App) {
    for bar in bars(cx) {
        let _ = bar.update(cx, |bar, window, _| {
            if bar.workbench == workbench.downgrade() {
                window.remove_window();
            }
        });
    }
}

fn show_bar(workbench: &Entity<Workbench>, main: gpui::AnyWindowHandle, stopped: &Arc<AtomicBool>, watching: bool, cx: &mut App) -> anyhow::Result<()> {
    if let Some(bar) = bars(cx).first() {
        // An app that opened since may cover it.
        #[cfg(target_os = "linux")]
        bar.update(cx, |_, window, _| crate::x11::window_xid(window).map_or(Ok(()), crate::x11::raise))??;
        #[cfg(not(target_os = "linux"))]
        let _ = bar;
        return Ok(());
    }
    let bar_size = size(px(BAR.0), px(BAR.1));
    let screen = cx.primary_display().map(|display| display.bounds()).unwrap_or_default();
    let origin = point(screen.origin.x + (screen.size.width - bar_size.width) / 2., screen.origin.y + px(if cfg!(target_os = "macos") { 34. } else { 4. }));
    let options = WindowOptions {
        window_bounds: Some(WindowBounds::Windowed(Bounds { origin, size: bar_size })),
        titlebar: None,
        focus: false,
        kind: WindowKind::PopUp,
        is_movable: false,
        is_resizable: false,
        is_minimizable: false,
        app_id: crate::app_icon::window_app_id(),
        ..Default::default()
    };
    let (workbench, stopped) = (workbench.clone(), stopped.clone());
    cx.open_window_sync(options, |window, cx| {
        cx.new(|cx| {
            // The IDE window that asked is gone, and with it the agent.
            let released = cx.observe_release_in(&workbench, window, |bar: &mut StopBar, _, window, _| {
                bar.stopped.store(true, Ordering::SeqCst);
                window.remove_window();
            });
            StopBar { workbench: workbench.downgrade(), main, stopped, watching, _released: released }
        })
    })?;
    Ok(())
}

struct StopBar {
    workbench: gpui::WeakEntity<Workbench>,
    main: gpui::AnyWindowHandle,
    stopped: Arc<AtomicBool>,
    /// The person shows how something is done: the button ends that.
    watching: bool,
    _released: gpui::Subscription,
}

impl StopBar {
    fn stop(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        // First, and from here alone: it holds when the agent or the extension host hangs.
        self.stopped.store(true, Ordering::SeqCst);
        let (main, workbench) = (self.main, self.workbench.clone());
        cx.defer(move |cx| {
            let _ = main.update(cx, |_, window, cx| workbench.update(cx, |workbench, cx| drop(workbench.execute_command("pipilot.stop", Vec::new(), window, cx))));
        });
        window.remove_window();
    }
}

impl Render for StopBar {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // Its own colors: it lies over other apps, whatever the theme.
        div()
            .size_full()
            .flex()
            .items_center()
            .justify_between()
            .pl(px(14.))
            .pr(px(4.))
            .bg(rgb(0x161514))
            .border_1()
            .border_color(rgb(0xf08a24))
            .text_color(rgb(0xf5f1ea))
            .text_size(px(13.))
            .child(div().flex().items_center().gap(px(9.)).child(div().size(px(8.)).rounded_full().bg(rgb(0xf08a24))).child(if self.watching { "PiPilot is watching you do it" } else { "PiPilot is using your computer" }))
            .child(
                div()
                    .id("stop")
                    .role(gpui::Role::Button)
                    .aria_label(if self.watching { "Done" } else { "Stop PiPilot" })
                    .h(px(28.))
                    .px(px(14.))
                    .flex()
                    .items_center()
                    .rounded(px(6.))
                    .bg(rgb(0xb4560c))
                    .hover(|style| style.bg(rgb(0x9a4809)))
                    .cursor_pointer()
                    .child(if self.watching { "Done" } else { "Stop" })
                    // On the press: a release may never come while the agent moves the mouse.
                    .on_mouse_down(gpui::MouseButton::Left, cx.listener(|bar, _, window, cx| bar.stop(window, cx))),
            )
    }
}

#[cfg(test)]
mod tests;
