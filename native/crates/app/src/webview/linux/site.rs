//! A website in a WebKitGTK view (`super::super::site`): one context for every browser tab, with a profile on disk, so
//! signing in to a site lasts. The view is drawn and gets its input as the other webviews do (`Offscreen`).

use std::cell::{Cell, OnceCell, RefCell};
use std::path::Path;
use std::rc::{Rc, Weak};

use gpui::{App, Bounds, DevicePixels, Keystroke, Window, point, size};
use gtk::prelude::*;
use gtk::{gdk, gio, glib};
use serde_json::Value;
use webkit2gtk::{
    CookieManagerExt, CookiePersistentStorage, DownloadExt, LoadEvent, NavigationPolicyDecision, NavigationPolicyDecisionExt, PolicyDecisionExt, PolicyDecisionType, ResponsePolicyDecision, ResponsePolicyDecisionExt, SettingsExt,
    SnapshotOptions, SnapshotRegion, URIRequestExt, UserContentInjectedFrames, UserContentManager, UserContentManagerExt, UserScript, UserScriptInjectionTime, WebContext, WebContextExt, WebViewExt, WebsiteDataManager, WebsiteDataManagerExt,
};

use super::super::site::{CONSOLE_HANDLER, Site, WORLD, console_script, free_name, is_web};
use super::{Native, Offscreen, press_order, pump, read_image};

thread_local! {
    static CONTEXT: OnceCell<WebContext> = const { OnceCell::new() };
    /// The open pages, to tell which one a download began in.
    static SITES: RefCell<Vec<(glib::WeakRef<webkit2gtk::WebView>, Weak<Site>)>> = const { RefCell::new(Vec::new()) };
}

fn context(profile: &Path) -> WebContext {
    CONTEXT.with(|context| {
        context
            .get_or_init(|| {
                let folder = |name: &str| profile.join(name).to_string_lossy().into_owned();
                let data = WebsiteDataManager::builder().base_data_directory(folder("Data")).base_cache_directory(folder("Cache")).build();
                data.set_itp_enabled(true);
                let context = WebContext::with_website_data_manager(&data);
                if let Some(cookies) = context.cookie_manager() {
                    cookies.set_persistent_storage(&folder("Cookies.sqlite"), CookiePersistentStorage::Sqlite);
                }
                context.connect_download_started(|_, download| {
                    // The tab it began in: its page can be gone before the file is whole.
                    let site = download.web_view().and_then(|view| SITES.with_borrow(|sites| sites.iter().find(|(of, _)| of.upgrade().as_ref() == Some(&view)).and_then(|(_, site)| site.upgrade())));
                    let failed = Rc::new(Cell::new(false));
                    let ended = failed.clone();
                    download.connect_failed(move |_, _| ended.set(true));
                    // It comes after a failure too.
                    download.connect_finished(move |download| {
                        if let Some(site) = &site {
                            let path = download.destination().and_then(|uri| gio::File::for_uri(&uri).path()).filter(|_| !failed.get());
                            site.downloaded(path.as_deref());
                        }
                    });
                    download.connect_decide_destination(|download, name| {
                        let folder = glib::user_special_dir(glib::UserDirectory::Downloads).unwrap_or_else(glib::home_dir);
                        download.set_destination(&gio::File::for_path(free_name(&folder, name)).uri());
                        true
                    });
                });
                context
            })
            .clone()
    })
}

/// Whether the workbench takes `keystroke` from a website: its shortcuts and the browser's own (Ctrl+L, Ctrl+R, F5) have
/// no host page to hand them back. Typing and editing stay with the page.
pub(super) fn leaves_key(keystroke: &Keystroke) -> bool {
    let (modifiers, key) = (keystroke.modifiers, keystroke.key.as_str());
    if modifiers.control && modifiers.alt {
        // AltGr types characters.
        return keystroke.key_char.is_none();
    }
    if modifiers.control {
        return !matches!(key, "a" | "c" | "v" | "x" | "y" | "z" | "b" | "i" | "u" | "k" | "/" | "left" | "right" | "up" | "down" | "home" | "end" | "backspace" | "delete" | "enter" | "space" | "insert");
    }
    (modifiers.alt && matches!(key, "left" | "right")) || (key.len() > 1 && key.starts_with('f') && key[1..].parse::<u8>().is_ok())
}

impl Native {
    pub(in super::super) fn site(_window: &mut Window, _cx: &mut App, site: Rc<Site>) -> Self {
        let content = UserContentManager::new();
        content.register_script_message_handler(CONSOLE_HANDLER);
        content.add_script(&UserScript::new(&console_script(), UserContentInjectedFrames::TopFrame, UserScriptInjectionTime::Start, &[], &[]));
        content.register_script_message_handler_in_world(press_order::PRESS_HANDLER, press_order::PRESS_WORLD);
        content.add_script(&UserScript::for_world(press_order::PRESS_SCRIPT, UserContentInjectedFrames::AllFrames, UserScriptInjectionTime::Start, press_order::PRESS_WORLD, &[], &[]));
        // WebKit drops a world, and all the toolbar's scripts left in it, once nothing names it.
        content.add_script(&UserScript::for_world("0", UserContentInjectedFrames::TopFrame, UserScriptInjectionTime::Start, WORLD, &[], &[]));
        content.connect_script_message_received(Some(CONSOLE_HANDLER), {
            let site = site.clone();
            move |_, result| {
                if let Some(value) = result.js_value() {
                    site.console(&value.to_string());
                }
            }
        });
        let web = webkit2gtk::WebView::builder().web_context(&context(&site.profile)).user_content_manager(&content).build();
        if let Some(settings) = WebViewExt::settings(&web) {
            settings.set_enable_developer_extras(true);
            settings.set_enable_smooth_scrolling(true);
        }

        SITES.with_borrow_mut(|sites| {
            sites.retain(|(_, site)| site.strong_count() > 0);
            sites.push((ObjectExt::downgrade(&web), Rc::downgrade(&site)));
        });

        let report = {
            let site = site.clone();
            move |web: &webkit2gtk::WebView| {
                site.state(&web.uri().unwrap_or_default(), &web.title().unwrap_or_default(), web.is_loading(), web.estimated_load_progress(), web.can_go_back(), web.can_go_forward());
            }
        };
        web.connect_load_changed({
            let (report, site) = (report.clone(), site.clone());
            move |web, event| {
                if event == LoadEvent::Committed {
                    site.emit(serde_json::json!({ "type": "loaded" }));
                }
                report(web);
            }
        });
        web.connect_uri_notify(report.clone());
        web.connect_title_notify(report.clone());
        web.connect_is_loading_notify(report.clone());
        web.connect_estimated_load_progress_notify(report);
        web.connect_load_failed({
            let site = site.clone();
            move |_, _, url, error| {
                // A load the person stopped or replaced, and one that became a download.
                let ended = error.matches(webkit2gtk::NetworkError::Cancelled) || error.matches(webkit2gtk::PolicyError::FrameLoadInterruptedByPolicyChange);
                if !ended {
                    site.failed(url, error.message());
                }
                true
            }
        });
        web.connect_load_failed_with_tls_errors({
            let site = site.clone();
            move |_, url, _, _| {
                site.failed(url, "Its security certificate is not valid, so the connection is not private.");
                true
            }
        });
        web.connect_web_process_terminated({
            let site = site.clone();
            move |web, _| site.failed(&web.uri().unwrap_or_default(), "The page stopped working.")
        });
        web.connect_create({
            let site = site.clone();
            move |_, action| {
                // Only what the person pressed opens a tab; a page's own pop-ups do not.
                if action.is_user_gesture() && let Some(url) = action.request().and_then(|request| request.uri()) {
                    site.open(&url);
                }
                None
            }
        });
        web.connect_decide_policy(|_, decision, kind| {
            match kind {
                PolicyDecisionType::Response => {
                    if decision.downcast_ref::<ResponsePolicyDecision>().is_some_and(|response| !response.is_mime_type_supported()) {
                        decision.download();
                        return true;
                    }
                }
                PolicyDecisionType::NavigationAction => {
                    let url = decision.downcast_ref::<NavigationPolicyDecision>().and_then(|navigation| navigation.navigation_action()).and_then(|action| action.request()).and_then(|request| request.uri());
                    // Another app's address (`mailto:`), or a local file, has no place here.
                    if let Some(url) = url.filter(|url| !is_web(url) && !["about:", "blob:", "data:"].iter().any(|scheme| url.starts_with(scheme))) {
                        eprintln!("[browser] left out {}", url.split(':').next().unwrap_or_default());
                        decision.ignore();
                        return true;
                    }
                }
                _ => {}
            }
            false
        });
        web.connect_button_press_event(move |_, _| {
            site.focused();
            glib::Propagation::Proceed
        });
        web.set_background_color(&gdk::RGBA::WHITE);
        let view = Offscreen::new(web);
        view.site.set(true);
        pump::nudge_pump();
        Native { view, content, proxy: None }
    }

    pub(in super::super) fn go(&self, url: &str) {
        self.view.web.load_uri(url);
        pump::nudge_pump();
    }

    pub(in super::super) fn back(&self) {
        self.view.web.go_back();
        pump::nudge_pump();
    }

    pub(in super::super) fn forward(&self) {
        self.view.web.go_forward();
        pump::nudge_pump();
    }

    pub(in super::super) fn reload(&self) {
        self.view.web.reload();
        pump::nudge_pump();
    }

    pub(in super::super) fn stop(&self) {
        self.view.web.stop_loading();
        pump::nudge_pump();
    }

    pub(in super::super) fn set_page_zoom(&self, zoom: f64) {
        let mut state = self.view.state.borrow_mut();
        state.page_zoom = zoom;
        self.view.web.set_zoom_level(state.zoom * zoom);
        pump::nudge_pump();
    }

    pub(in super::super) fn set_user_agent(&self, agent: Option<&str>) {
        if let Some(settings) = WebViewExt::settings(&self.view.web) {
            settings.set_user_agent(agent);
        }
    }

    /// Runs `script`, whose value is a JSON text, out of the page's reach.
    pub(in super::super) fn evaluate_for(&self, script: &str, done: Box<dyn FnOnce(Value)>) {
        self.view.web.evaluate_javascript(script, Some(WORLD), None, None::<&gio::Cancellable>, move |value| {
            done(value.ok().and_then(|value| serde_json::from_str(&value.to_string()).ok()).unwrap_or_default());
        });
        pump::nudge_pump();
    }

    pub(in super::super) fn picture(&self, done: Box<dyn FnOnce(Option<Vec<u8>>)>) {
        self.view.web.snapshot(SnapshotRegion::Visible, SnapshotOptions::NONE, None::<&gio::Cancellable>, move |surface| {
            done(surface.ok().and_then(|surface| png(&surface)));
        });
        pump::nudge_pump();
    }
}

fn png(surface: &gtk::cairo::Surface) -> Option<Vec<u8>> {
    let image = gtk::cairo::ImageSurface::try_from(surface.clone()).ok()?;
    let (width, height) = (image.width(), image.height());
    let mut pixels = Vec::new();
    read_image(surface, Bounds::new(point(DevicePixels(0), DevicePixels(0)), size(DevicePixels(width), DevicePixels(height))), &mut pixels)?;
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.swap(0, 2);
    }
    let mut out = Vec::new();
    image::write_buffer_with_format(&mut std::io::Cursor::new(&mut out), &pixels, width.try_into().ok()?, height.try_into().ok()?, image::ExtendedColorType::Rgba8, image::ImageFormat::Png).ok()?;
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_workbench_keeps_its_shortcuts_and_the_page_its_typing() {
        let leaves = |key: &'static str| leaves_key(&Keystroke::parse(key).unwrap());
        for key in ["ctrl-l", "ctrl-shift-p", "ctrl-r", "f5", "f12", "ctrl-alt-b", "alt-left", "ctrl-w", "ctrl-=", "ctrl-f"] {
            assert!(leaves(key), "{key}");
        }
        for key in ["a", "f", "ctrl-c", "ctrl-v", "ctrl-shift-z", "shift-a", "enter", "ctrl-backspace", "left", "tab", "escape"] {
            assert!(!leaves(key), "{key}");
        }
    }

    #[test]
    fn a_download_keeps_to_its_folder_and_overwrites_nothing() {
        let folder = std::env::temp_dir().join(format!("pipilot-downloads-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("a.zip"), "").unwrap();
        assert_eq!(free_name(&folder, "a.zip"), folder.join("a (1).zip"));
        assert_eq!(free_name(&folder, "../../.bashrc"), folder.join("bashrc"));
        assert_eq!(free_name(&folder, ".."), folder.join("download"));
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
