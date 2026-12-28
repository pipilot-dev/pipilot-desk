//! The icon in the system tray (Windows, Linux) or the menu bar (macOS): there while PiPilot has work to do in the
//! background. `background.rs` decides when, and does what is chosen in its menu.

/// What the person chose.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Choice {
    Open,
    Agent,
    Pause,
    Quit,
}

/// What the menu says.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Shown {
    /// What the agent does or does next.
    pub status: String,
    pub paused: bool,
}

const NAME: &str = "PiPilot";
const OPEN: &str = "Open PiPilot";
const AGENT: &str = "Your Agent";
const QUIT: &str = "Quit PiPilot";

fn pause_label(shown: &Shown) -> &'static str {
    if shown.paused { "Resume Routines" } else { "Pause Routines" }
}

fn tooltip(shown: &Shown) -> String {
    // Windows shows 127 characters at most.
    if shown.status.is_empty() { NAME.into() } else { format!("{NAME}: {}", shown.status).chars().take(120).collect() }
}

/// The app's picture as RGBA with its side in px, or on macOS the mark, which the menu bar colors itself.
fn picture() -> (Vec<u8>, u32) {
    #[cfg(target_os = "macos")]
    let image = image::load_from_memory(include_bytes!("tray/mark.png"));
    #[cfg(not(target_os = "macos"))]
    let image = image::load_from_memory(include_bytes!("tray/icon.png"));
    let image = image.expect("the bundled picture is a PNG").into_rgba8();
    let side = image.width();
    (image.into_raw(), side)
}

#[cfg(not(target_os = "linux"))]
pub use native::Tray;
#[cfg(target_os = "linux")]
pub use status_notifier::Tray;

#[cfg(not(target_os = "linux"))]
mod native {
    use std::sync::Arc;

    use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
    use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};

    use super::{AGENT, Choice, OPEN, QUIT, Shown, pause_label, picture, tooltip};

    pub struct Tray {
        icon: TrayIcon,
        status: MenuItem,
        pause: MenuItem,
    }

    impl Tray {
        /// On the main thread. `chosen` may be called on any.
        pub fn new(shown: &Shown, chosen: impl Fn(Choice) + Send + Sync + Clone + 'static) -> anyhow::Result<Tray> {
            let status = MenuItem::new(&shown.status, false, None);
            let pause = MenuItem::with_id("pause", pause_label(shown), true, None);
            let menu = Menu::with_items(&[
                &status,
                &PredefinedMenuItem::separator(),
                &MenuItem::with_id("open", OPEN, true, None),
                &MenuItem::with_id("agent", AGENT, true, None),
                &pause,
                &PredefinedMenuItem::separator(),
                &MenuItem::with_id("quit", QUIT, true, None),
            ])?;
            let on_menu = chosen.clone();
            MenuEvent::set_event_handler(Some(Arc::new(move |event: MenuEvent| match event.id().as_ref() {
                "open" => on_menu(Choice::Open),
                "agent" => on_menu(Choice::Agent),
                "pause" => on_menu(Choice::Pause),
                "quit" => on_menu(Choice::Quit),
                _ => {}
            })));
            TrayIconEvent::set_event_handler(Some(move |event| {
                // On macOS a click opens the menu, as for every icon there.
                if !cfg!(target_os = "macos") && matches!(event, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) {
                    chosen(Choice::Open);
                }
            }));
            let (pixels, side) = picture();
            let picture = Icon::from_rgba(pixels, side, side)?;
            let icon = TrayIconBuilder::new();
            #[cfg(target_os = "macos")]
            let icon = icon.with_icon_templated(picture);
            #[cfg(target_os = "windows")]
            let icon = icon.with_icon(picture);
            let icon = icon
                .with_tooltip(tooltip(shown))
                .with_menu(Box::new(menu))
                .with_menu_on_left_click(cfg!(target_os = "macos"))
                .build()?;
            Ok(Tray { icon, status, pause })
        }

        pub fn update(&self, shown: &Shown) {
            self.status.set_text(&shown.status);
            self.pause.set_text(pause_label(shown));
            let _ = self.icon.set_tooltip(Some(tooltip(shown)));
        }
    }
}

#[cfg(target_os = "linux")]
mod status_notifier {
    use std::sync::Arc;

    use ksni::blocking::{Handle, TrayMethods};
    use ksni::menu::StandardItem;

    use super::{AGENT, Choice, NAME, OPEN, QUIT, Shown, pause_label, picture, tooltip};

    struct Item {
        shown: Shown,
        icon: ksni::Icon,
        chosen: Arc<dyn Fn(Choice) + Send + Sync>,
    }

    impl ksni::Tray for Item {
        fn id(&self) -> String {
            "pipilot-ide".into()
        }
        fn title(&self) -> String {
            NAME.into()
        }
        fn icon_pixmap(&self) -> Vec<ksni::Icon> {
            vec![self.icon.clone()]
        }
        fn tool_tip(&self) -> ksni::ToolTip {
            ksni::ToolTip { title: tooltip(&self.shown), ..Default::default() }
        }
        fn activate(&mut self, _: i32, _: i32, _: Option<String>) {
            (self.chosen)(Choice::Open);
        }
        fn menu(&self) -> Vec<ksni::MenuItem<Self>> {
            let item = |label: &str, choice: Choice| StandardItem { label: label.into(), activate: Box::new(move |item: &mut Item, _| (item.chosen)(choice)), ..Default::default() }.into();
            vec![
                StandardItem { label: self.shown.status.clone(), enabled: false, ..Default::default() }.into(),
                ksni::MenuItem::Separator,
                item(OPEN, Choice::Open),
                item(AGENT, Choice::Agent),
                item(pause_label(&self.shown), Choice::Pause),
                ksni::MenuItem::Separator,
                item(QUIT, Choice::Quit),
            ]
        }
    }

    pub struct Tray(Handle<Item>);

    impl Tray {
        /// Fails where the desktop shows no such icons, as GNOME without its extension.
        pub fn new(shown: &Shown, chosen: impl Fn(Choice) + Send + Sync + Clone + 'static) -> anyhow::Result<Tray> {
            let (mut pixels, side) = picture();
            // ARGB in network order.
            pixels.chunks_exact_mut(4).for_each(|pixel| pixel.rotate_right(1));
            let icon = ksni::Icon { width: side as i32, height: side as i32, data: pixels };
            Ok(Tray(Item { shown: shown.clone(), icon, chosen: Arc::new(chosen) }.spawn()?))
        }

        pub fn update(&self, shown: &Shown) {
            let shown = shown.clone();
            self.0.update(move |item| item.shown = shown);
        }
    }

    impl Drop for Tray {
        fn drop(&mut self) {
            drop(self.0.shutdown());
        }
    }
}
