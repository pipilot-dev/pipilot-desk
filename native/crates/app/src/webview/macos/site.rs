//! A website in a WKWebView (`super::super::site`): WebKit's default data store, so signing in to a site lasts, and none
//! of the extension webviews' scheme handlers, content rules or bridge.

use std::rc::Rc;

use block2::{DynBlock, RcBlock};
use gpui::{App, Window};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_foundation::{NSDictionary, NSError, NSKeyValueObservingOptions, NSObjectNSKeyValueObserverRegistration, NSRect, NSString, NSURL, NSURLRequest};
use objc2_web_kit::{
    WKContentWorld, WKNavigation, WKNavigationAction, WKNavigationActionPolicy, WKNavigationDelegate, WKNavigationResponse, WKNavigationResponsePolicy, WKScriptMessage, WKScriptMessageHandler, WKUIDelegate, WKUserContentController,
    WKUserScript, WKUserScriptInjectionTime, WKWebView, WKWebViewConfiguration, WKWindowFeatures,
};
use serde_json::{Value, json};

use super::super::site::{CONSOLE_HANDLER, Site, WORLD, console_script, is_web};
use super::{Native, View, set_inspectable};

/// What the toolbar shows of the page, watched for changes.
const WATCHED: [&str; 6] = ["URL", "title", "loading", "estimatedProgress", "canGoBack", "canGoForward"];
/// `NSURLErrorCancelled`, and WebKit's "frame load interrupted" of a load that became something else.
const ENDED: [isize; 2] = [-999, 102];

pub(super) struct WatcherState {
    site: Rc<Site>,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements; the class has no Drop.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "PiPilotSiteWatcher"]
    #[ivars = WatcherState]
    pub(super) struct Watcher;

    // SAFETY: NSObjectProtocol has no safety requirements.
    unsafe impl NSObjectProtocol for Watcher {}

    impl Watcher {
        // SAFETY: the signature of NSObject's `observeValueForKeyPath:ofObject:change:context:`.
        #[unsafe(method(observeValueForKeyPath:ofObject:change:context:))]
        fn observe(&self, _path: Option<&NSString>, object: Option<&AnyObject>, _change: Option<&NSDictionary>, _context: *mut std::ffi::c_void) {
            if let Some(view) = object.and_then(|object| object.downcast_ref::<WKWebView>()) {
                self.report(view);
            }
        }
    }

    // SAFETY: the signatures are the protocol's.
    unsafe impl WKScriptMessageHandler for Watcher {
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        fn message(&self, _controller: &WKUserContentController, message: &WKScriptMessage) {
            // SAFETY: main thread; the body is a property list value.
            if let Ok(text) = unsafe { message.body() }.downcast::<NSString>() {
                self.ivars().site.console(&text.to_string());
            }
        }
    }

    // SAFETY: the signatures are the protocol's.
    unsafe impl WKNavigationDelegate for Watcher {
        #[unsafe(method(webView:didCommitNavigation:))]
        fn committed(&self, view: &WKWebView, _navigation: Option<&WKNavigation>) {
            self.ivars().site.emit(json!({ "type": "loaded" }));
            self.report(view);
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn failed(&self, view: &WKWebView, _navigation: Option<&WKNavigation>, error: &NSError) {
            if !ENDED.contains(&error.code()) {
                // SAFETY: a getter on the main thread.
                let url = unsafe { view.URL() }.and_then(|url| url.absoluteString()).map(|url| url.to_string()).unwrap_or_default();
                self.ivars().site.failed(&url, &error.localizedDescription().to_string());
            }
        }

        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        fn terminated(&self, view: &WKWebView) {
            // SAFETY: a getter on the main thread.
            let url = unsafe { view.URL() }.and_then(|url| url.absoluteString()).map(|url| url.to_string()).unwrap_or_default();
            self.ivars().site.failed(&url, "The page stopped working.");
        }

        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn decide(&self, _view: &WKWebView, action: &WKNavigationAction, decide: &DynBlock<dyn Fn(WKNavigationActionPolicy)>) {
            let url = address(action);
            // Another app's address (`mailto:`), or a local file, has no place here.
            let stays = is_web(&url) || ["about:", "blob:", "data:"].iter().any(|scheme| url.starts_with(scheme));
            decide.call((if stays { WKNavigationActionPolicy::Allow } else { WKNavigationActionPolicy::Cancel },));
        }

        #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
        fn decide_response(&self, view: &WKWebView, response: &WKNavigationResponse, decide: &DynBlock<dyn Fn(WKNavigationResponsePolicy)>) {
            // SAFETY: getters on the main thread.
            let (shows, main) = unsafe { (response.canShowMIMEType(), response.isForMainFrame()) };
            if !shows && main {
                // SAFETY: as above.
                let url = unsafe { response.response() }.URL().and_then(|url| url.absoluteString()).map(|url| url.to_string()).unwrap_or_default();
                self.ivars().site.failed(&url, "This is a file to download. Open it in your browser to save it.");
            }
            decide.call((if shows { WKNavigationResponsePolicy::Allow } else { WKNavigationResponsePolicy::Cancel },));
            let _ = view;
        }
    }

    // SAFETY: the signature is the protocol's; nil tells WebKit no window was made.
    unsafe impl WKUIDelegate for Watcher {
        #[unsafe(method_id(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
        fn open(&self, _view: &WKWebView, _configuration: &WKWebViewConfiguration, action: &WKNavigationAction, _features: &WKWindowFeatures) -> Option<Retained<WKWebView>> {
            // WebKit asks only for what the person pressed: `javaScriptCanOpenWindowsAutomatically` is off.
            self.ivars().site.open(&address(action));
            None
        }
    }
);

fn address(action: &WKNavigationAction) -> String {
    // SAFETY: a getter on the main thread.
    unsafe { action.request() }.URL().and_then(|url| url.absoluteString()).map(|url| url.to_string()).unwrap_or_default()
}

impl Watcher {
    fn new(mtm: MainThreadMarker, site: Rc<Site>) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(WatcherState { site });
        // SAFETY: NSObject's `init`.
        unsafe { msg_send![super(this), init] }
    }

    fn report(&self, view: &WKWebView) {
        // SAFETY: getters on the main thread.
        unsafe {
            let url = view.URL().and_then(|url| url.absoluteString()).map(|url| url.to_string()).unwrap_or_default();
            let title = view.title().map(|title| title.to_string()).unwrap_or_default();
            self.ivars().site.state(&url, &title, view.isLoading(), view.estimatedProgress(), view.canGoBack(), view.canGoForward());
        }
    }

    pub(super) fn stop(&self, view: &WKWebView) {
        // SAFETY: `site` added this observer once for each of these keys, and `Native`'s drop runs once.
        unsafe {
            for key in WATCHED {
                view.removeObserver_forKeyPath(self, &NSString::from_str(key));
            }
            view.setNavigationDelegate(None);
            view.setUIDelegate(None);
            view.configuration().userContentController().removeScriptMessageHandlerForName(&NSString::from_str(CONSOLE_HANDLER));
        }
    }
}

impl Native {
    pub(in super::super) fn site(window: &mut Window, cx: &mut App, site: Rc<Site>) -> Self {
        let mtm = MainThreadMarker::new().expect("webviews live on the main thread");
        let watcher = Watcher::new(mtm, site);
        // SAFETY: `mtm` proves the main thread, where WebKit objects are made; the configuration copies nothing that is freed.
        let configuration = unsafe { WKWebViewConfiguration::new(mtm) };
        // SAFETY: as above; the handler name is added once.
        let view: View = unsafe {
            configuration.preferences().setElementFullscreenEnabled(true);
            let content = configuration.userContentController();
            content.addScriptMessageHandler_name(ProtocolObject::from_ref(&*watcher), &NSString::from_str(CONSOLE_HANDLER));
            let script = WKUserScript::initWithSource_injectionTime_forMainFrameOnly(WKUserScript::alloc(mtm), &NSString::from_str(&console_script()), WKUserScriptInjectionTime::AtDocumentStart, true);
            content.addUserScript(&script);
            // WebKit drops a world, and all the toolbar's scripts left in it, once nothing names it.
            let world = WKContentWorld::worldWithName(&NSString::from_str(WORLD), mtm);
            let script = WKUserScript::initWithSource_injectionTime_forMainFrameOnly_inContentWorld(WKUserScript::alloc(mtm), &NSString::from_str("0"), WKUserScriptInjectionTime::AtDocumentStart, true, &world);
            content.addUserScript(&script);
            let view = WKWebView::initWithFrame_configuration(WKWebView::alloc(mtm), NSRect::ZERO, &configuration);
            view.setAllowsBackForwardNavigationGestures(true);
            // The delegates are weak: `Native` keeps the watcher.
            view.setNavigationDelegate(Some(ProtocolObject::from_ref(&*watcher)));
            view.setUIDelegate(Some(ProtocolObject::from_ref(&*watcher)));
            for key in WATCHED {
                view.addObserver_forKeyPath_options_context(&watcher, &NSString::from_str(key), NSKeyValueObservingOptions::New, std::ptr::null_mut());
            }
            view
        };
        set_inspectable(&view);
        Native::show(window, cx, view, Some(watcher))
    }

    pub(in super::super) fn go(&self, url: &str) {
        if let Some(url) = NSURL::URLWithString(&NSString::from_str(url)) {
            // SAFETY: main thread, as in every call below.
            unsafe { self.view.loadRequest(&NSURLRequest::requestWithURL(&url)) };
        }
    }

    pub(in super::super) fn back(&self) {
        // SAFETY: as in `go`.
        unsafe { self.view.goBack() };
    }

    pub(in super::super) fn forward(&self) {
        // SAFETY: as in `go`.
        unsafe { self.view.goForward() };
    }

    pub(in super::super) fn reload(&self) {
        // SAFETY: as in `go`.
        unsafe { self.view.reload() };
    }

    pub(in super::super) fn stop(&self) {
        // SAFETY: as in `go`.
        unsafe { self.view.stopLoading() };
    }

    pub(in super::super) fn set_page_zoom(&self, zoom: f64) {
        // SAFETY: as in `go`.
        unsafe { self.view.setPageZoom(zoom) };
    }

    pub(in super::super) fn set_user_agent(&self, agent: Option<&str>) {
        // SAFETY: as in `go`; nil is WebKit's own.
        unsafe { self.view.setCustomUserAgent(agent.map(NSString::from_str).as_deref()) };
    }

    /// Runs `script`, whose value is a JSON text, out of the page's reach.
    pub(in super::super) fn evaluate_for(&self, script: &str, done: Box<dyn FnOnce(Value)>) {
        let mtm = MainThreadMarker::new().expect("webviews live on the main thread");
        let done = std::cell::Cell::new(Some(done));
        let completed = RcBlock::new(move |value: *mut AnyObject, _: *mut NSError| {
            // SAFETY: WebKit passes the script's value, or nil.
            let text = unsafe { value.as_ref() }.and_then(|value| value.downcast_ref::<NSString>()).map(ToString::to_string);
            if let Some(done) = done.take() {
                done(text.and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default());
            }
        });
        // SAFETY: as in `go`; WebKit copies the block and calls it once.
        unsafe { self.view.evaluateJavaScript_inFrame_inContentWorld_completionHandler(&NSString::from_str(script), None, &WKContentWorld::worldWithName(&NSString::from_str(WORLD), mtm), Some(&completed)) };
    }

    pub(in super::super) fn picture(&self, done: Box<dyn FnOnce(Option<Vec<u8>>)>) {
        use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
        let done = std::cell::Cell::new(Some(done));
        let completed = RcBlock::new(move |image: *mut NSImage, _: *mut NSError| {
            // SAFETY: WebKit passes an image, or nil.
            let tiff = unsafe { image.as_ref() }.and_then(|image| image.TIFFRepresentation());
            let png = tiff.and_then(|tiff| NSBitmapImageRep::imageRepWithData(&tiff)).and_then(|image| {
                // SAFETY: no properties are given.
                unsafe { image.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) }
            });
            if let Some(done) = done.take() {
                done(png.map(|png| png.to_vec()));
            }
        });
        // SAFETY: as in `go`; WebKit copies the block and calls it once.
        unsafe { self.view.takeSnapshotWithConfiguration_completionHandler(None, &completed) };
    }
}
