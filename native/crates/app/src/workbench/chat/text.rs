//! Text of the conversation: marks, code colours, links, and one selection across all of it.

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::ops::Range;
use std::rc::Rc;

use gpui::{AnyElement, Bounds, Context, DispatchPhase, Font, FontStyle, FontWeight, InteractiveText, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, Pixels, Point, Rgba, SharedString, StrikethroughStyle, StyledText, TextLayout, TextRun, UnderlineStyle, canvas, div, fill, point, prelude::*, px, size};

use super::Chat;
use super::code::Paint;
use super::ink::{alpha, wash};
use super::markdown::{Mark, Target, Text};
use crate::workbench::text_selection::{closest_index, text_rows, word_at};

/// A text's place: its item, and which text of the item it is.
type Place = (usize, usize);

struct Drawn {
    layout: TextLayout,
    text: SharedString,
    bounds: Rc<Cell<Option<Bounds<Pixels>>>>,
    /// What a copy puts before it.
    separator: &'static str,
    links: Vec<(Range<usize>, Target)>,
}

/// The selection, and the texts it can be in: those of an item stay known after it scrolled away, for a copy.
#[derive(Default)]
pub struct Selection {
    texts: RefCell<BTreeMap<Place, Drawn>>,
    item: Cell<usize>,
    next: Cell<usize>,
    anchor: (Place, usize),
    head: (Place, usize),
    selecting: bool,
    /// A single press that may turn out to be a click.
    pressed: bool,
}

impl Selection {
    /// Starts drawing an item again: its texts are the ones that follow.
    pub fn begin(&self, item: usize) {
        self.item.set(item);
        self.next.set(0);
        let mut texts = self.texts.borrow_mut();
        let old: Vec<Place> = texts.range((item, 0)..(item + 1, 0)).map(|(place, _)| *place).collect();
        for place in old {
            texts.remove(&place);
        }
    }

    pub fn clear(&mut self) {
        *self = Selection::default();
    }

    /// The items that are not drawn in this frame are nowhere.
    pub fn hide_all(&self) {
        self.texts.borrow().values().for_each(|text| text.bounds.set(None));
    }

    fn is_empty(&self) -> bool {
        self.anchor == self.head
    }

    /// The selected bytes of the text at `place`.
    fn part(&self, place: Place, length: usize) -> Option<Range<usize>> {
        let (start, end) = (self.anchor.min(self.head), self.anchor.max(self.head));
        if self.is_empty() || place < start.0 || place > end.0 {
            return None;
        }
        let from = if place == start.0 { start.1.min(length) } else { 0 };
        let to = if place == end.0 { end.1.min(length) } else { length };
        Some(from..to.max(from))
    }

    pub fn text(&self) -> String {
        let mut selected = String::new();
        let mut first = true;
        for (place, drawn) in self.texts.borrow().iter() {
            let Some(part) = self.part(*place, drawn.text.len()) else { continue };
            if !std::mem::take(&mut first) {
                selected.push_str(drawn.separator);
            }
            selected.push_str(drawn.text.get(part).unwrap_or_default());
        }
        selected
    }

    /// The text nearest to a point, vertically first, and the byte there.
    fn at(&self, position: Point<Pixels>) -> Option<(Place, usize)> {
        let away = |low: Pixels, high: Pixels, at: Pixels| (low - at).max(at - high).max(px(0.));
        let texts = self.texts.borrow();
        let (place, drawn) = texts
            .iter()
            .filter_map(|(place, drawn)| {
                let bounds = drawn.bounds.get()?;
                Some(((away(bounds.top(), bounds.bottom(), position.y), away(bounds.left(), bounds.right(), position.x)), place, drawn))
            })
            .min_by(|(a, ..), (b, ..)| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal))
            .map(|(_, place, drawn)| (*place, drawn))?;
        let byte = closest_index(&drawn.layout, position).min(drawn.text.len());
        Some((place, drawn.text.floor_char_boundary(byte)))
    }

    /// The middle of the first link in view.
    #[cfg(test)]
    pub fn a_link(&self) -> Option<Point<Pixels>> {
        let texts = self.texts.borrow();
        let (drawn, (range, _)) = texts.values().find_map(|drawn| drawn.bounds.get().and(drawn.links.first()).map(|link| (drawn, link)))?;
        text_rows(&drawn.layout, range.clone()).first().map(|row| row.center())
    }

    /// The button came up: what a click without a selection landed on, if it was a link.
    pub fn release(&mut self, position: Point<Pixels>) -> Option<Target> {
        if !std::mem::take(&mut self.pressed) || self.anchor != self.head {
            return None;
        }
        let texts = self.texts.borrow();
        let drawn = texts.values().find(|drawn| !drawn.links.is_empty() && drawn.bounds.get().is_some_and(|bounds| bounds.contains(&position)))?;
        let byte = drawn.layout.index_for_position(position).ok()?;
        drawn.links.iter().find(|(range, _)| range.contains(&byte)).map(|(_, target)| target.clone())
    }

    pub fn press(&mut self, event: &MouseDownEvent) {
        self.pressed = event.click_count == 1;
        let Some(at) = self.at(event.position) else { return };
        let ends = {
            let texts = self.texts.borrow();
            let text = &texts[&at.0].text;
            match event.click_count {
                1 if event.modifiers.shift => (self.anchor, at),
                1 => (at, at),
                2 => {
                    let word = word_at(text, at.1);
                    ((at.0, word.start), (at.0, word.end))
                }
                _ => ((at.0, 0), (at.0, text.len())),
            }
        };
        (self.anchor, self.head) = ends;
        self.selecting = true;
    }
}

/// How a text is drawn, but for its marks.
#[derive(Clone)]
pub struct Base {
    pub font: Font,
    pub color: Rgba,
    pub separator: &'static str,
}

/// A mark ready to draw.
#[derive(Clone, Default)]
struct Run {
    color: Option<Rgba>,
    bold: bool,
    italic: bool,
    strike: bool,
    code: bool,
    underline: bool,
}

impl Chat {
    pub fn marked(&self, id: impl Into<SharedString>, text: &Text, base: Base) -> AnyElement {
        let mut runs = Vec::new();
        let mut links = Vec::new();
        let mut chips = Vec::new();
        for (range, mark) in &text.marks {
            let mut run = Run::default();
            match mark {
                Mark::Bold => run.bold = true,
                Mark::Italic => run.italic = true,
                Mark::Strike => run.strike = true,
                Mark::Code => {
                    run.code = true;
                    let link = text.marks.iter().any(|(other, mark)| other == range && matches!(mark, Mark::Link(_)));
                    chips.push((range.clone(), if link { wash(0.14) } else { self.ink.lift }));
                }
                Mark::Link(target) => {
                    run.color = Some(self.ink.ember);
                    run.underline = matches!(target, Target::Page(_));
                    links.push((range.clone(), target.clone()));
                }
            }
            runs.push((range.clone(), run));
        }
        self.rich(id.into(), text.text.clone().into(), runs, links, chips, base)
    }

    pub fn code_text(&self, id: impl Into<SharedString>, code: &str, paint: &[(Range<usize>, Paint)], color: Rgba, separator: &'static str) -> AnyElement {
        let runs = paint.iter().map(|(range, paint)| (range.clone(), Run { color: Some(self.ink.paint(*paint)), italic: *paint == Paint::Comment, ..Run::default() })).collect();
        self.rich(id.into(), code.to_owned().into(), runs, Vec::new(), Vec::new(), Base { font: self.ink.code_font(), color, separator })
    }

    #[allow(clippy::too_many_arguments)]
    fn rich(&self, id: SharedString, text: SharedString, marks: Vec<(Range<usize>, Run)>, links: Vec<(Range<usize>, Target)>, chips: Vec<(Range<usize>, Rgba)>, base: Base) -> AnyElement {
        let mut edges: Vec<usize> = marks.iter().flat_map(|(range, _)| [range.start, range.end]).chain([0, text.len()]).collect();
        edges.sort_unstable();
        edges.dedup();
        // The marks are in order of their start, and few cover one place.
        let mut from = 0;
        let runs = edges
            .windows(2)
            .map(|edge| {
                let (start, end) = (edge[0], edge[1]);
                while marks.get(from).is_some_and(|(range, _)| range.end <= start) {
                    from += 1;
                }
                let mut run = TextRun { len: end - start, font: base.font.clone(), color: base.color.into(), background_color: None, underline: None, strikethrough: None };
                for (_, mark) in marks[from..].iter().take_while(|(range, _)| range.start < end).filter(|(range, _)| range.end > start) {
                    if mark.code {
                        run.font = self.ink.code_font();
                    }
                    if let Some(color) = mark.color {
                        run.color = color.into();
                    }
                    if mark.bold {
                        run.font.weight = FontWeight::SEMIBOLD;
                    }
                    if mark.italic {
                        run.font.style = FontStyle::Italic;
                    }
                    if mark.strike {
                        run.strikethrough = Some(StrikethroughStyle { thickness: px(1.), color: None });
                    }
                    if mark.underline {
                        run.underline = Some(UnderlineStyle { thickness: px(1.), color: Some(alpha(self.ink.ember, 0.45).into()), wavy: false });
                    }
                }
                run
            })
            .collect();
        let styled = StyledText::new(text.clone()).with_runs(runs);
        let layout = styled.layout().clone();
        let place = (self.selection.item.get(), self.selection.next.replace(self.selection.next.get() + 1));
        let bounds = Rc::new(Cell::new(None));
        let selected = self.selection.part(place, text.len());
        self.selection.texts.borrow_mut().insert(place, Drawn { layout: layout.clone(), text, bounds: bounds.clone(), separator: base.separator, links: links.clone() });
        let behind = canvas(
            move |drawn, window, _| {
                let drawn = drawn.intersect(&window.content_mask().bounds);
                bounds.set((drawn.size.width > px(0.) && drawn.size.height > px(0.)).then_some(drawn));
            },
            move |_, _, window, _| {
                let height = layout.line_height();
                let inset = (height * 0.1).round();
                for (range, color) in &chips {
                    for row in text_rows(&layout, range.clone()) {
                        let chip = Bounds::new(point(row.origin.x - px(3.), row.origin.y + inset), size(row.size.width + px(6.), height - inset * 2.));
                        window.paint_quad(fill(chip, *color).corner_radii(px(5.)));
                    }
                }
                for row in selected.iter().flat_map(|range| text_rows(&layout, range.clone())) {
                    window.paint_quad(fill(row, wash(0.32)));
                }
            },
        )
        .absolute()
        .inset_0();
        let content = if links.is_empty() {
            styled.into_any_element()
        } else {
            // For the hand over a link. The chat opens it (`Selection::release`): this element misses a click that ends
            // before the next frame.
            InteractiveText::new(id, styled).on_click(links.into_iter().map(|(range, _)| range).collect(), |_, _, _| {}).into_any_element()
        };
        div().relative().min_w_0().child(behind).child(content).into_any_element()
    }

    /// Lets a drag that started in the conversation go on outside it.
    pub fn selection_drag(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let chat = cx.entity();
        let selecting = self.selection.selecting;
        canvas(
            |_, _, _| (),
            move |_, _, window, _| {
                if !selecting {
                    return;
                }
                let moved = chat.clone();
                window.on_mouse_event(move |event: &MouseMoveEvent, phase, _, cx| {
                    if phase == DispatchPhase::Capture && event.pressed_button == Some(MouseButton::Left) {
                        moved.update(cx, |chat, cx| {
                            if let Some(at) = chat.selection.at(event.position).filter(|at| *at != chat.selection.head) {
                                chat.selection.head = at;
                                cx.notify();
                            }
                        });
                    }
                });
                window.on_mouse_event(move |_: &MouseUpEvent, phase, _, cx| {
                    if phase == DispatchPhase::Capture {
                        chat.update(cx, |chat, cx| {
                            chat.selection.selecting = false;
                            cx.notify();
                        });
                    }
                });
            },
        )
        .absolute()
        .size_0()
    }
}
