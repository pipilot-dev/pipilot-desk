//! A website in a WebView2 (`super::super::site`): its own environment and profile folder, apart from the extension
//! webviews', without their custom scheme, request handler or bridge script.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use gpui::{App, Window};
use serde_json::{Value, json};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, COREWEBVIEW2_WEB_ERROR_STATUS, COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT, COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED,
    COREWEBVIEW2_DOWNLOAD_STATE, COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED, COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS, COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED, COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED,
    COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT, CreateCoreWebView2EnvironmentWithOptions, ICoreWebView2, ICoreWebView2_4, ICoreWebView2Controller,
    ICoreWebView2EnvironmentOptions, ICoreWebView2Settings2, ICoreWebView2Settings3,
};
use webview2_com::{
    AddScriptToExecuteOnDocumentCreatedCompletedHandler, CapturePreviewCompletedHandler, CoreWebView2EnvironmentOptions, CreateCoreWebView2ControllerCompletedHandler, CreateCoreWebView2EnvironmentCompletedHandler,
    DocumentTitleChangedEventHandler, DownloadStartingEventHandler, ExecuteScriptCompletedHandler, FocusChangedEventHandler, HistoryChangedEventHandler, NavigationCompletedEventHandler, NavigationStartingEventHandler, NewWindowRequestedEventHandler,
    ProcessFailedEventHandler, SourceChangedEventHandler, StateChangedEventHandler, WebMessageReceivedEventHandler, take_pwstr,
};
use windows::Win32::Foundation::E_POINTER;
use windows::Win32::System::Com::{IStream, STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET};
use windows::Win32::UI::Shell::SHCreateMemStream;
use windows::Win32::UI::WindowsAndMessaging::{HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SetWindowPos};
use windows::core::{BOOL, HSTRING, Interface, PCWSTR, PWSTR};

use super::super::site::{Site, console_script, is_web};
use super::{Host, Native, child_window, fit, gpui_hwnd};

/// What the toolbar asked for before WebView2 made the page.
#[derive(Default)]
pub(super) struct Page {
    url: RefCell<Option<String>>,
    zoom: Cell<Option<f64>>,
    agent: RefCell<Option<String>>,
    /// WebView2's own user agent, to go back to.
    own_agent: RefCell<Option<String>>,
}

impl Native {
    pub(in super::super) fn site(window: &mut Window, _cx: &mut App, site: Rc<Site>) -> Self {
        let parent = gpui_hwnd(window);
        let host = Rc::new(Host { hwnd: child_window(parent), controller: RefCell::default(), webview: RefCell::default(), frame: Cell::default(), closed: Cell::default(), page: Page::default() });
        // Windows puts a new child window below its siblings, and the toolbar's webview, made before it, fills the tab.
        // SAFETY: the host window was just made.
        let _ = unsafe { SetWindowPos(host.hwnd, Some(HWND_TOP), 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE) };
        create(host.clone(), site);
        Native { host, parent }
    }

    pub(in super::super) fn go(&self, url: &str) {
        match &*self.host.webview.borrow() {
            // SAFETY: a live webview on its thread, as in every call below.
            Some(webview) => drop(unsafe { webview.Navigate(&HSTRING::from(url)) }),
            None => *self.host.page.url.borrow_mut() = Some(url.to_owned()),
        }
    }

    fn with_webview(&self, run: impl FnOnce(&ICoreWebView2) -> windows::core::Result<()>) {
        if let Some(webview) = &*self.host.webview.borrow() {
            let _ = run(webview).inspect_err(|error| eprintln!("[browser] WebView2: {error}"));
        }
    }

    pub(in super::super) fn back(&self) {
        // SAFETY: as in `go`.
        self.with_webview(|webview| unsafe { webview.GoBack() });
    }

    pub(in super::super) fn forward(&self) {
        // SAFETY: as in `go`.
        self.with_webview(|webview| unsafe { webview.GoForward() });
    }

    pub(in super::super) fn reload(&self) {
        // SAFETY: as in `go`.
        self.with_webview(|webview| unsafe { webview.Reload() });
    }

    pub(in super::super) fn stop(&self) {
        // SAFETY: as in `go`.
        self.with_webview(|webview| unsafe { webview.Stop() });
    }

    pub(in super::super) fn set_page_zoom(&self, zoom: f64) {
        self.host.page.zoom.set(Some(zoom));
        if let Some(controller) = &*self.host.controller.borrow() {
            // SAFETY: a live controller on its thread.
            let _ = unsafe { controller.SetZoomFactor(zoom) };
        }
    }

    pub(in super::super) fn set_user_agent(&self, agent: Option<&str>) {
        *self.host.page.agent.borrow_mut() = agent.map(ToOwned::to_owned);
        self.with_webview(|webview| apply_user_agent(webview, &self.host.page));
    }

    /// Runs `script`, whose value is a JSON text. WebView2 has no isolated worlds: it shares the page's.
    pub(in super::super) fn evaluate_for(&self, script: &str, done: Box<dyn FnOnce(Value)>) {
        let Some(webview) = self.host.webview.borrow().clone() else { return done(Value::Null) };
        // The value comes back as JSON: a string that holds the script's own.
        let completed = ExecuteScriptCompletedHandler::create(Box::new(move |_, value| {
            done(serde_json::from_str::<String>(&value).ok().and_then(|value| serde_json::from_str(&value).ok()).unwrap_or_default());
            Ok(())
        }));
        // SAFETY: as in `go`.
        let _ = unsafe { webview.ExecuteScript(&HSTRING::from(script), &completed) };
    }

    pub(in super::super) fn picture(&self, done: Box<dyn FnOnce(Option<Vec<u8>>)>) {
        // SAFETY: shlwapi makes an empty memory stream.
        let (Some(webview), Some(stream)) = (self.host.webview.borrow().clone(), unsafe { SHCreateMemStream(None) }) else { return done(None) };
        let written = stream.clone();
        let completed = CapturePreviewCompletedHandler::create(Box::new(move |result| {
            done(result.ok().and_then(|()| read(&written).ok()));
            Ok(())
        }));
        // SAFETY: as in `go`; the handler keeps the stream until the picture is written.
        let _ = unsafe { webview.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &stream, &completed) };
    }
}

fn read(stream: &IStream) -> windows::core::Result<Vec<u8>> {
    let mut about = STATSTG::default();
    let mut read = 0;
    // SAFETY: a live stream; the buffer has the length given with it.
    unsafe {
        stream.Stat(&mut about, STATFLAG_NONAME)?;
        stream.Seek(0, STREAM_SEEK_SET, None)?;
        let mut bytes = vec![0u8; usize::try_from(about.cbSize).unwrap_or_default()];
        stream.Read(bytes.as_mut_ptr().cast(), u32::try_from(bytes.len()).unwrap_or_default(), Some(&mut read)).ok()?;
        bytes.truncate(read as usize);
        Ok(bytes)
    }
}

fn apply_user_agent(webview: &ICoreWebView2, page: &Page) -> windows::core::Result<()> {
    // SAFETY: a live webview on its thread.
    unsafe {
        let settings = webview.Settings()?.cast::<ICoreWebView2Settings2>()?;
        if page.own_agent.borrow().is_none() {
            let mut own = PWSTR::null();
            settings.UserAgent(&mut own)?;
            *page.own_agent.borrow_mut() = Some(take_pwstr(own));
        }
        let agent = page.agent.borrow().clone().or_else(|| page.own_agent.borrow().clone()).unwrap_or_default();
        settings.SetUserAgent(&HSTRING::from(agent))
    }
}

fn create(host: Rc<Host>, site: Rc<Site>) {
    let folder = HSTRING::from(site.profile.as_os_str());
    let failing = site.clone();
    let created = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |result, environment| {
        result.inspect_err(|error| site.failed("", &error.message()))?;
        let environment = environment.ok_or_else(|| windows::core::Error::from(E_POINTER))?;
        if host.closed.get() {
            return Ok(());
        }
        let hwnd = host.hwnd;
        let made = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |result, controller| {
            result.inspect_err(|error| site.failed("", &error.message()))?;
            let controller = controller.ok_or_else(|| windows::core::Error::from(E_POINTER))?;
            attach(&host, controller, &site).inspect_err(|error| site.failed("", &error.message()))
        }));
        // SAFETY: the host window is alive: `closed` is not set.
        unsafe { environment.CreateCoreWebView2Controller(hwnd, &made) }
    }));
    let options: ICoreWebView2EnvironmentOptions = CoreWebView2EnvironmentOptions::default().into();
    // SAFETY: the completion handler runs on this thread from GPUI's message loop.
    if let Err(error) = unsafe { CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), &folder, Some(&options), &created) } {
        failing.failed("", &error.message());
    }
}

fn why(status: COREWEBVIEW2_WEB_ERROR_STATUS) -> &'static str {
    match status {
        COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED => "There is no site at this address.",
        COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT => "Nothing answers at this address. Is its server running?",
        COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT => "The site took too long to answer.",
        _ => "The page could not be loaded.",
    }
}

fn attach(host: &Rc<Host>, controller: ICoreWebView2Controller, site: &Rc<Site>) -> windows::core::Result<()> {
    // SAFETY: WebView2 calls on GPUI's main thread, the thread of every object here.
    unsafe {
        if host.closed.get() {
            return controller.Close();
        }
        let webview = controller.CoreWebView2()?;
        let settings = webview.Settings()?;
        settings.SetIsStatusBarEnabled(false)?;
        // The IDE has the shortcuts.
        settings.cast::<ICoreWebView2Settings3>()?.SetAreBrowserAcceleratorKeysEnabled(false)?;
        let mut token = 0;
        let loading = Rc::new(Cell::new(false));
        let report = {
            let (site, loading) = (site.clone(), loading.clone());
            move |webview: Option<ICoreWebView2>| -> windows::core::Result<()> {
                let Some(webview) = webview else { return Ok(()) };
                let (mut url, mut title) = (PWSTR::null(), PWSTR::null());
                let (mut back, mut forward) = (BOOL::default(), BOOL::default());
                webview.Source(&mut url)?;
                webview.DocumentTitle(&mut title)?;
                webview.CanGoBack(&mut back)?;
                webview.CanGoForward(&mut forward)?;
                site.state(&take_pwstr(url), &take_pwstr(title), loading.get(), if loading.get() { 0.4 } else { 1. }, back.as_bool(), forward.as_bool());
                Ok(())
            }
        };
        let (now, busy) = (report.clone(), loading.clone());
        webview.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |webview, args| {
                let Some(args) = args else { return Ok(()) };
                let mut url = PWSTR::null();
                args.Uri(&mut url)?;
                let url = take_pwstr(url);
                // A local file has no place here.
                if !is_web(&url) && !["about:", "blob:", "data:"].iter().any(|scheme| url.starts_with(scheme)) {
                    return args.SetCancel(true);
                }
                busy.set(true);
                now(webview)
            })),
            &mut token,
        )?;
        let (now, busy, ended) = (report.clone(), loading, site.clone());
        webview.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |webview, args| {
                busy.set(false);
                if let Some(args) = args {
                    let (mut success, mut status) = (BOOL::default(), COREWEBVIEW2_WEB_ERROR_STATUS::default());
                    args.IsSuccess(&mut success)?;
                    args.WebErrorStatus(&mut status)?;
                    // A page of an HTTP error status shows itself; a stopped load, and one that became a download, are no failure.
                    let shown = status == COREWEBVIEW2_WEB_ERROR_STATUS::default() || [COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED, COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED].contains(&status);
                    if !success.as_bool() && !shown && let Some(webview) = &webview {
                        let mut url = PWSTR::null();
                        webview.Source(&mut url)?;
                        ended.failed(&take_pwstr(url), why(status));
                    }
                }
                now(webview)
            })),
            &mut token,
        )?;
        let (now, moved) = (report.clone(), site.clone());
        webview.add_SourceChanged(
            &SourceChangedEventHandler::create(Box::new(move |webview, args| {
                let mut new = BOOL::default();
                if let Some(args) = args {
                    args.IsNewDocument(&mut new)?;
                }
                if new.as_bool() {
                    moved.emit(json!({ "type": "loaded" }));
                }
                now(webview)
            })),
            &mut token,
        )?;
        let now = report.clone();
        webview.add_DocumentTitleChanged(&DocumentTitleChangedEventHandler::create(Box::new(move |webview, _| now(webview))), &mut token)?;
        webview.add_HistoryChanged(&HistoryChangedEventHandler::create(Box::new(move |webview, _| report(webview))), &mut token)?;
        let lines = site.clone();
        webview.add_WebMessageReceived(
            &WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut text = PWSTR::null();
                if args.TryGetWebMessageAsString(&mut text).is_ok() {
                    lines.console(&take_pwstr(text));
                }
                Ok(())
            })),
            &mut token,
        )?;
        let opening = site.clone();
        webview.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let (mut url, mut pressed) = (PWSTR::null(), BOOL::default());
                args.Uri(&mut url)?;
                args.IsUserInitiated(&mut pressed)?;
                args.SetHandled(true)?;
                let url = take_pwstr(url);
                // Only what the person pressed opens a tab; a page's own pop-ups do not.
                if pressed.as_bool() {
                    opening.open(&url);
                }
                Ok(())
            })),
            &mut token,
        )?;
        let saving = site.clone();
        // WebView2 saves to the person's downloads folder and shows its own list; the toolbar's bar takes its place.
        webview.cast::<ICoreWebView2_4>()?.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                args.SetHandled(true)?;
                let site = saving.clone();
                args.DownloadOperation()?.add_StateChanged(
                    &StateChangedEventHandler::create(Box::new(move |download, _| {
                        let Some(download) = download else { return Ok(()) };
                        let (mut state, mut path) = (COREWEBVIEW2_DOWNLOAD_STATE::default(), PWSTR::null());
                        download.State(&mut state)?;
                        download.ResultFilePath(&mut path)?;
                        let path = take_pwstr(path);
                        if state != COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS {
                            site.downloaded((state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED).then_some(std::path::Path::new(&path)));
                        }
                        Ok(())
                    })),
                    &mut 0,
                )
            })),
            &mut token,
        )?;
        let gone = site.clone();
        webview.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |webview, _| {
                let mut url = PWSTR::null();
                if let Some(webview) = webview {
                    webview.Source(&mut url)?;
                }
                gone.failed(&if url.is_null() { String::new() } else { take_pwstr(url) }, "The page stopped working.");
                Ok(())
            })),
            &mut token,
        )?;
        let focused = site.clone();
        controller.add_GotFocus(
            &FocusChangedEventHandler::create(Box::new(move |_, _| {
                focused.focused();
                Ok(())
            })),
            &mut token,
        )?;
        if host.page.agent.borrow().is_some() {
            apply_user_agent(&webview, &host.page)?;
        }
        if let Some(zoom) = host.page.zoom.get() {
            controller.SetZoomFactor(zoom)?;
        }
        if let Some(frame) = host.frame.get() {
            fit(&controller, frame);
        }
        controller.SetIsVisible(host.requested_visible())?;
        let starting = host.clone();
        let added = AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(move |result, _| {
            result?;
            let url = starting.page.url.borrow_mut().take();
            match (&*starting.webview.borrow(), url) {
                (Some(webview), Some(url)) => webview.Navigate(&HSTRING::from(url)),
                _ => Ok(()),
            }
        }));
        webview.AddScriptToExecuteOnDocumentCreated(&HSTRING::from(console_script()), &added)?;
        *host.webview.borrow_mut() = Some(webview);
        *host.controller.borrow_mut() = Some(controller);
    }
    Ok(())
}
