//! How the chat looks: a warm night with one ember. Its colours come from the theme it is drawn in, its text is Hanken
//! Grotesk with Bricolage Grotesque for headings (OFL, `extensions/builtin/pipilot/media/fonts`, under names of their own as they are cut to one weight).

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::{LazyLock, Once};

use gpui::{App, Background, BoxShadow, Div, ElementId, Font, FontWeight, Rgba, SharedString, Stateful, Svg, Window, div, font, linear_color_stop, linear_gradient, prelude::*, px, rgb, svg};

use super::code::Paint;
use crate::terminal::colors::ensure_contrast_ratio;
use crate::theme::{color_mix, is_lighter};
use crate::workbench::Workbench;
use crate::workbench::editor_view::font_info::EditorFont;

pub const SANS: &str = "PiPilot Sans";
pub const DISPLAY: &str = "PiPilot Display";
pub const EMBER: u32 = 0xf08a24;

#[derive(Clone, PartialEq)]
pub struct Ink {
    pub light: bool,
    pub still: bool,
    pub page: Rgba,
    pub text: Rgba,
    pub soft: Rgba,
    pub faint: Rgba,
    pub raise: Rgba,
    pub lift: Rgba,
    pub sink: Rgba,
    pub line: Rgba,
    pub edge: Rgba,
    pub menu: Rgba,
    pub ember: Rgba,
    pub on_ember: Rgba,
    pub good: Rgba,
    pub bad: Rgba,
    pub mono: EditorFont,
}

pub fn alpha(color: Rgba, a: f32) -> Rgba {
    Rgba { a, ..color }
}

pub fn wash(a: f32) -> Rgba {
    alpha(rgb(EMBER), a)
}

impl Ink {
    pub fn new(workbench: &Workbench, tab: bool, window: &Window) -> Ink {
        let page = Rgba { a: 1., ..workbench.color(if tab { "editor.background" } else { "sideBar.background" }) };
        // The page decides, not the theme's kind: a colour that a person set must not leave dark on dark.
        let light = is_lighter(page);
        let text = workbench.color("foreground");
        let text = if is_lighter(text) == light { rgb(if light { 0x231d17 } else { 0xf1eee7 }) } else { Rgba { a: 1., ..text } };
        // Some themes write in grey, which leaves no room for quieter words.
        let text = ensure_contrast_ratio(page, text, 9.).unwrap_or(text);
        let mix = |amount: f32| color_mix(text, amount, page);
        let sink = if light { mix(0.04) } else { color_mix(rgb(0x000000), 0.22, page) };
        let menu = if light { rgb(0xffffff) } else { mix(0.1) };
        let quiet = |amount: f32| [page, menu, sink].into_iter().fold(mix(amount), |color, ground| ensure_contrast_ratio(ground, color, 4.6).unwrap_or(color));
        let contrast = workbench.theme.color("contrastBorder").map(|color| Rgba { a: 1., ..color });
        let white = rgb(0xffffff);
        Ink {
            light,
            still: workbench.is_motion_reduced(),
            soft: quiet(0.84),
            faint: quiet(0.66),
            raise: if light { color_mix(white, 0.7, page) } else { mix(0.05) },
            lift: mix(if light { 0.08 } else { 0.1 }),
            sink,
            line: contrast.unwrap_or(alpha(text, 0.1)),
            edge: contrast.unwrap_or(alpha(text, 0.18)),
            menu,
            ember: rgb(if light { 0xa34d09 } else { 0xf59a3c }),
            on_ember: if light { white } else { rgb(0x1b0f04) },
            good: rgb(if light { 0x2b7237 } else { 0x86c08a }),
            bad: rgb(if light { 0xad2f1e } else { 0xf08d7c }),
            mono: workbench.global_editor_font(window),
            page,
            text,
        }
    }

    pub fn paint(&self, paint: Paint) -> Rgba {
        match (paint, self.light) {
            (Paint::Comment, _) => self.faint,
            (Paint::Keyword, false) => rgb(0xf0a05a),
            (Paint::String, false) => rgb(0xa9c78f),
            (Paint::Number, false) => rgb(0xe3c07a),
            (Paint::Call, false) => rgb(0xf3dcb4),
            (Paint::Keyword, true) => rgb(0x9c4a0c),
            (Paint::String, true) => rgb(0x476627),
            (Paint::Number, true) => rgb(0x7d5a0c),
            (Paint::Call, true) => rgb(0x6b4a1c),
        }
    }

    pub fn sans(&self, weight: FontWeight) -> Font {
        Font { weight, ..font(SANS) }
    }

    pub fn code_font(&self) -> Font {
        Font { weight: self.mono.weight, fallbacks: self.mono.fallbacks.cloned(), ..font(self.mono.family) }
    }

    /// The fill of the one thing to press.
    pub fn flame(&self) -> Background {
        let (top, bottom) = if self.light { (0xc4611a, 0xa8500e) } else { (0xf8a24a, 0xe87c16) };
        linear_gradient(180., linear_color_stop(rgb(top), 0.), linear_color_stop(rgb(bottom), 1.))
    }

    pub fn shadow(&self) -> Vec<BoxShadow> {
        let color = if self.light { alpha(rgb(0x5a370f), 0.16) } else { alpha(rgb(0x000000), 0.42) };
        vec![BoxShadow::new(px(0.), px(14.), color.into()).blur_radius(px(30.)).spread_radius(px(-14.))]
    }

    /// Something to press: named for a screen reader, reached with Tab, ringed when the keyboard is on it.
    pub fn button(&self, id: impl Into<ElementId>, label: impl Into<SharedString>) -> Stateful<Div> {
        let ember = self.ember;
        div().id(id).role(gpui::Role::Button).aria_label(label).tab_index(0).cursor_pointer().border_1().border_color(gpui::transparent_black()).focus_visible(move |style| style.border_color(ember))
    }

    pub fn primary(&self, id: impl Into<ElementId>, label: &str) -> Stateful<Div> {
        self.button(id, label.to_owned()).flex().items_center().gap(px(8.)).px(px(16.)).py(px(7.)).rounded(px(10.)).bg(self.flame()).text_color(self.on_ember).font_weight(FontWeight::SEMIBOLD).hover(|style| style.opacity(0.92))
    }

    pub fn quiet(&self, id: impl Into<ElementId>, label: &str) -> Stateful<Div> {
        let lift = self.lift;
        self.button(id, label.to_owned()).border_color(self.edge).flex().items_center().gap(px(8.)).px(px(14.)).py(px(7.)).rounded(px(10.)).hover(move |style| style.bg(lift))
    }

    /// A round button that is only an icon.
    pub fn round(&self, id: impl Into<ElementId>, glyph: &str, size: f32, label: &str) -> Stateful<Div> {
        let (lift, text, soft) = (self.lift, self.text, self.soft);
        self.button(id, label.to_owned())
            .flex_none()
            .size(px(size))
            .flex()
            .items_center()
            .justify_center()
            .rounded_full()
            .text_color(soft)
            .hover(move |style| style.bg(lift).text_color(text))
            .tooltip(self.tip(label))
            .child(icon(glyph, if size > 30. { 18. } else { 14. }, soft))
    }

    pub fn tip(&self, text: impl Into<SharedString>) -> impl Fn(&mut Window, &mut App) -> gpui::AnyView + 'static {
        let tip = Tip { text: text.into(), background: self.menu, border: self.edge, color: self.text };
        move |_, cx| cx.new(|_| tip.clone()).into()
    }
}

#[derive(Clone)]
struct Tip {
    text: SharedString,
    background: Rgba,
    border: Rgba,
    color: Rgba,
}

impl Render for Tip {
    fn render(&mut self, _: &mut Window, _: &mut gpui::Context<Self>) -> impl IntoElement {
        div().max_w(px(520.)).px(px(10.)).py(px(4.)).rounded(px(8.)).bg(self.background).border_1().border_color(self.border).text_color(self.color).font(font(SANS)).text_size(px(13.)).line_height(px(19.)).child(self.text.clone())
    }
}

pub fn load_fonts(cx: &App) {
    static LOADED: Once = Once::new();
    LOADED.call_once(|| {
        let fonts: [&'static [u8]; 3] = [include_bytes!("../../../../../../extensions/builtin/pipilot/media/fonts/sans-400.ttf"), include_bytes!("../../../../../../extensions/builtin/pipilot/media/fonts/sans-600.ttf"), include_bytes!("../../../../../../extensions/builtin/pipilot/media/fonts/display-700.ttf")];
        if let Err(error) = cx.text_system().add_fonts(fonts.into_iter().map(Cow::Borrowed).collect()) {
            eprintln!("[chat] fonts: {error:#}");
        }
    });
}

const LOGO: &str = include_str!("../../../../../../extensions/builtin/pipilot/media/logo.svg");

/// The logo, drawn at the size it shows at: scaling the large one down leaves its edges jagged.
pub fn logo(size: Logo) -> gpui::Img {
    static IMAGES: LazyLock<[std::sync::Arc<gpui::Image>; 2]> = LazyLock::new(|| {
        [Logo::Small, Logo::Large].map(|size| {
            let sized = LOGO.replace(r#"width="512" height="512""#, &format!(r#"width="{0}" height="{0}""#, size as u32));
            std::sync::Arc::new(gpui::Image::from_bytes(gpui::ImageFormat::Svg, sized.into_bytes()))
        })
    });
    gpui::img(IMAGES[usize::from(size == Logo::Large)].clone()).size(px(size as u32 as f32)).flex_none()
}

#[derive(Clone, Copy, PartialEq)]
pub enum Logo {
    Small = 22,
    Large = 52,
}

/// The ember that burns while the agent works, and the dawn behind the message box.
pub const EMBER_DOT: &[u8] = br##"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><defs><radialGradient id="g"><stop offset=".3" stop-color="#fff"/><stop offset=".46" stop-color="#fff" stop-opacity=".5"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs><circle cx="12" cy="12" r="12" fill="url(#g)"/></svg>"##;
pub const DAWN: &[u8] = br##"<svg xmlns="http://www.w3.org/2000/svg" width="96" height="48" viewBox="0 0 96 48"><defs><radialGradient id="g" cx="48" cy="48" r="48" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff" stop-opacity=".36"/><stop offset=".45" stop-color="#fff" stop-opacity=".13"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs><rect width="96" height="48" fill="url(#g)"/></svg>"##;

const PATHS: &[(&str, &str)] = &[
    ("plus", "M8 3v10M3 8h10"),
    ("up", "M8 13V3.5M3.8 7.6 8 3.4l4.2 4.2"),
    ("chevron", "m4.5 6.5 3.5 3.5 3.5-3.5"),
    ("right", "m6 4.5 3.5 3.5L6 11.5"),
    ("check", "m3.5 8.4 3 3 6-6.6"),
    ("close", "m4.5 4.5 7 7M11.5 4.5l-7 7"),
    ("copy", "M5.5 5.5h7v7h-7zM3.5 10.5v-7h7"),
    ("insert", "M8 3v7.5M4.8 7.6 8 10.8l3.2-3.2M3.5 13h9"),
    ("edit", "m3 13 .6-2.8 7-7 2.2 2.2-7 7z"),
    ("trash", "M3 4.5h10M6.300 4.500V3h3.400v1.500M4.300 4.500l.6 8.500h6.200l.6-8.500M6.800 7v3.500M9.200 7v3.500"),
    ("retry", "M12.8 8a4.8 4.8 0 1 1-1.5-3.5M12.8 2.8v2.4h-2.4"),
    ("file", "M4 2.5h5l3 3v8H4zM9 2.5v3h3"),
    ("folder", "M2.5 4h4l1.2 1.5h5.8v7h-11z"),
    ("image", "M2.5 3.5h11v9h-11zm0 7 3-3 3 3 1.8-1.8 3.2 3.2M10.3 6.2h.01"),
    ("at", "M10.4 8a2.4 2.4 0 1 1-4.8 0 2.4 2.4 0 0 1 4.8 0Zm0 0v.8c0 1 .6 1.6 1.4 1.6S13.2 9.700 13.200 8A5.200 5.200 0 1 0 11 12.250"),
    ("search", "M11 7A4 4 0 1 1 3 7a4 4 0 0 1 8 0Zm-1.200 2.800 3.200 3.200"),
    ("terminal", "m3.500 5 3 3-3 3M8 11.500h4.500"),
    ("phone", "M5 2h6v12H5zM7.300 12h1.400"),
    ("globe", "M13.500 8a5.500 5.500 0 1 1-11 0 5.500 5.500 0 0 1 11 0ZM2.700 8h10.600M8 2.500c3.200 3.400 3.200 7.600 0 11-3.200-3.400-3.200-7.600 0-11Z"),
    ("spark", "M8 2.500 9.400 6.600 13.500 8 9.400 9.400 8 13.500 6.600 9.400 2.500 8l4.100-1.400z"),
    ("map", "m2.500 4 3.700-1.500 3.600 1.500 3.700-1.500V12l-3.700 1.500L6.200 12l-3.700 1.500zM6.200 2.500V12M9.800 4v9.500"),
    ("question", "M5.800 6.200a2.200 2.200 0 1 1 3.300 1.900c-.8.4-1.100.8-1.100 1.600M8 12h.01"),
    ("infinity", "M8 8c-1.400-2-2.500-2.700-3.700-2.700a2.700 2.700 0 0 0 0 5.400C5.500 10.700 6.600 10 8 8Zm0 0c1.400 2 2.500 2.700 3.700 2.700a2.700 2.700 0 0 0 0-5.400C10.500 5.300 9.400 6 8 8Z"),
    ("box", "M8 2 13.500 5v6L8 14l-5.500-3V5zM2.500 5 8 8l5.500-3M8 8v6"),
    ("gear", "M2.500 5h4.500M11 5h2.500M2.500 11H5M9 11h4.500M11 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM9 11a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z"),
    ("clock", "M13.500 8a5.500 5.500 0 1 1-11 0 5.500 5.500 0 0 1 11 0ZM8 4.800V8l2.200 1.400"),
    ("tab", "M2.500 3.500h11v9h-11zm0 3h11M6.500 3.500v3"),
    ("side", "M2.500 3.500h11v9h-11zm7 0v9"),
    ("cloud", "M4.700 12.500h6.700a2.900 2.900 0 0 0 .4-5.770 4 4 0 0 0-7.700-.55 3.180 3.180 0 0 0 .6 6.320z"),
    ("computer", "M2.500 3h11v7.500h-11zM5.500 13h5M8 10.500V13"),
    ("shield", "M8 2.500 12.500 4v4c0 2.800-1.900 4.700-4.500 5.500C5.400 12.700 3.500 10.800 3.500 8V4z"),
    ("bolt", "M9 2 3.800 9H8l-1 5 5.200-7H8z"),
    ("cloud", "M4.600 12a2.600 2.600 0 0 1-.2-5.200 3.700 3.700 0 0 1 7.100.7A2.300 2.300 0 0 1 11.300 12z"),
    ("list", "M6 4.500h7M6 8h7M6 11.500h7M3 4.500h.01M3 8h.01M3 11.500h.01"),
    ("mic", "M8 1.800a2 2 0 0 1 2 2v3.900a2 2 0 0 1-4 0V3.800a2 2 0 0 1 2-2zM3.700 7.500a4.300 4.300 0 0 0 8.600 0M8 11.800v2.400"),
    ("grip", "M6 4h.01M6 8h.01M6 12h.01M10 4h.01M10 8h.01M10 12h.01"),
    ("clip", "m13 7.300-5.300 5.300a3.100 3.100 0 0 1-4.400-4.400l5.600-5.600a2.100 2.100 0 0 1 3 3l-5.600 5.500a1 1 0 0 1-1.500-1.500l5-4.900"),
    ("undo", "M3 6.500h6.500a3.200 3.200 0 0 1 0 6.400H6M5.600 3.900 3 6.500l2.600 2.600"),
    ("code", "m5.500 4.500-3.500 3.500 3.500 3.500M10.500 4.500l3.500 3.500-3.500 3.500"),
];

pub fn icon(name: &str, size: f32, color: Rgba) -> Svg {
    static ICONS: LazyLock<HashMap<&str, Vec<u8>>> = LazyLock::new(|| {
        let draw = |path: &str| format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="black" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="{path}"/></svg>"#).into_bytes();
        PATHS.iter().map(|(name, path)| (*name, draw(path))).collect()
    });
    svg().data(ICONS.get(name).unwrap_or(&ICONS["spark"])).size(px(size)).flex_none().text_color(color)
}

/// The part of the day's prompts that is left, as a ring.
pub fn ring(part: f32, ink: &Ink) -> Div {
    let circle = |dash: f32| format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="black" stroke-width="2"><circle cx="8" cy="8" r="6" transform="rotate(-90 8 8)" stroke-dasharray="{:.2} 100"/></svg>"#, dash * std::f32::consts::TAU * 6.).into_bytes();
    // In steps, so that the sprites of it stay few.
    let part = (part * 24.).ceil() / 24.;
    let mut ring = div().relative().flex_none().size(px(14.)).child(svg().data(&circle(1.)).size(px(14.)).text_color(ink.edge));
    if part > 0. {
        ring = ring.child(svg().data(&circle(part)).absolute().top_0().left_0().size(px(14.)).text_color(ink.ember));
    }
    ring
}
