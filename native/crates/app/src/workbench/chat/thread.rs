//! The conversation: what the person said, replies, the steps between them and what is going on now.

use std::time::Duration;

use gpui::{AnyElement, Context, Div, Easing, FontWeight, Rgba, SharedString, TimedTransformation, Transformation, Window, div, prelude::*, px, relative, size, svg};
use serde_json::json;

use super::code::{Change, Sign, language_of, paint};
use super::ink::{DISPLAY, EMBER_DOT, icon, wash};
use super::markdown::{self, Block, Text};
use super::story::{Item, Mode, Prompt, State, Step};
use super::text::Base;
use super::tools::{Kind, plural};
use super::{Chat, now};

/// The conversation's measure.
pub const MEASURE: f32 = 800.;

pub fn duration(ms: f64) -> String {
    let seconds = (ms / 1000.).round().max(1.) as u64;
    if seconds < 60 { format!("{seconds}s") } else { format!("{}m {}s", seconds / 60, seconds % 60) }
}

impl Chat {
    pub(super) fn base(&self, color: Rgba, separator: &'static str) -> Base {
        Base { font: self.ink.sans(FontWeight::NORMAL), color, separator }
    }

    pub(super) fn text_size(&self) -> f32 {
        if self.tab { 16. } else { 15. }
    }

    /// A box that scrolls by itself, with a thin bar while there is more.
    pub(super) fn scroller(&mut self, id: impl Into<SharedString>, height: f32, content: impl IntoElement) -> Div {
        let id = id.into();
        let handle = self.scrolls.entry(id.clone()).or_default().clone();
        let bar = handle.clone();
        let color = self.ink.edge;
        div()
            .relative()
            .min_w_0()
            .child(div().id(id).max_h(px(height)).overflow_scroll().track_scroll(&handle).child(content))
            .child(
                gpui::canvas(|_, _, _| (), move |bounds, _, window, _| {
                    for vertical in [true, false] {
                        let (most, offset) = (bar.max_offset(), bar.offset());
                        let (length, most, offset) = if vertical { (bounds.size.height, most.y, -offset.y) } else { (bounds.size.width, most.x, -offset.x) };
                        if most <= px(1.) {
                            continue;
                        }
                        let thumb = (length * (length / (length + most))).max(px(24.));
                        let at = (length - thumb) * (offset / most).clamp(0., 1.);
                        let rect = if vertical {
                            gpui::Bounds::new(gpui::point(bounds.right() - px(6.), bounds.top() + at), size(px(4.), thumb))
                        } else {
                            gpui::Bounds::new(gpui::point(bounds.left() + at, bounds.bottom() - px(6.)), size(thumb, px(4.)))
                        };
                        window.paint_quad(gpui::fill(rect, color).corner_radii(px(2.)));
                    }
                })
                .absolute()
                .inset_0(),
            )
    }

    /// Code in the editor's font; `wrap` for output, which is read rather than edited.
    pub(super) fn code_lines(&self, id: String, code: &str, language: Option<&str>, color: Rgba, wrap: bool) -> Div {
        let colors = language.map(|language| paint(code, language)).unwrap_or_default();
        div().text_size(px(13.)).line_height(px(21.)).when(!wrap, |code| code.whitespace_nowrap()).child(self.code_text(id, code, &colors, color, "\n\n"))
    }

    pub(super) fn diff(&mut self, id: String, lines: &[Change], file: Option<&str>, limit: usize, height: f32) -> Div {
        let language = language_of(file);
        let mut rows = div().flex().flex_col().min_w_full().py(px(7.)).text_size(px(13.)).line_height(px(21.)).whitespace_nowrap();
        for (index, (sign, text)) in lines.iter().take(limit).enumerate() {
            let (mark, color, back) = match sign {
                Sign::Added => ("+", self.ink.good, Some(super::ink::alpha(self.ink.good, 0.12))),
                Sign::Removed => ("−", self.ink.bad, Some(super::ink::alpha(self.ink.bad, 0.12))),
                Sign::Same => ("", self.ink.faint, None),
            };
            let words = if *sign == Sign::Same { self.ink.faint } else { self.ink.text };
            let shown = text.replace('\t', "    ");
            let colors = if *sign == Sign::Same { Vec::new() } else { paint(&shown, &language) };
            rows = rows.child(
                div()
                    .flex()
                    .min_w_full()
                    .pr(px(15.))
                    .when_some(back, |row, back| row.bg(back))
                    .child(div().w(px(28.)).flex_none().text_center().font(self.ink.code_font()).text_color(color).child(mark))
                    .child(self.code_text(format!("{id}-{index}"), &shown, &colors, words, "\n")),
            );
        }
        if lines.len() > limit {
            rows = rows.child(div().pl(px(28.)).text_color(self.ink.faint).child(format!("{} more", plural(lines.len() - limit, "line"))));
        }
        let sink = self.ink.sink;
        self.scroller(id, height, rows).bg(sink)
    }

    // ---- Markdown ----------------------------------------------------------------------------------------------------

    pub(super) fn blocks(&mut self, id: &str, blocks: &[Block], color: Rgba, cx: &mut Context<Self>) -> Div {
        let mut column = div().flex().flex_col().min_w_0();
        for (index, block) in blocks.iter().enumerate() {
            let element = self.block(&format!("{id}-{index}"), block, color, cx);
            let top = match (index, block) {
                (0, _) => 0.,
                (_, Block::Heading(2, _)) => 24.,
                (_, Block::Heading(..)) => 20.,
                _ if matches!(blocks[index - 1], Block::Heading(..)) => 8.,
                (_, Block::Rule) => 20.,
                _ => 13.,
            };
            column = column.child(div().min_w_0().mt(px(top)).child(element));
        }
        column
    }

    fn block(&mut self, id: &str, block: &Block, color: Rgba, cx: &mut Context<Self>) -> AnyElement {
        match block {
            Block::Heading(level, text) => {
                let size = if *level == 2 { 21. } else { 17. };
                let base = Base { font: gpui::Font { weight: FontWeight::BOLD, ..gpui::font(DISPLAY) }, color, separator: "\n\n" };
                div().text_size(px(size)).line_height(relative(1.25)).child(self.marked(id.to_owned(), text, base)).into_any_element()
            }
            Block::Paragraph(text) => self.marked(id.to_owned(), text, self.base(color, "\n\n")),
            Block::Code { language, code, paint } => self.code_block(id, language, code, paint, cx),
            Block::List { start, items } => {
                let wide = start.map_or(18., |start| if start as usize + items.len() > 10 { 30. } else { 22. });
                let mut list = div().flex().flex_col().gap(px(5.)).min_w_0();
                for (index, item) in items.iter().enumerate() {
                    let marker = match (item.task, start) {
                        (Some(done), _) => {
                            let (edge, good, page) = (self.ink.faint, self.ink.good, self.ink.page);
                            div().mt(px(6.)).size(px(14.)).rounded(px(4.)).border_1().border_color(if done { good } else { edge }).when(done, |tick| tick.bg(good).child(icon("check", 12., page)))
                        }
                        (None, Some(start)) => div().child(format!("{}.", start + index as u64)),
                        (None, None) => div().mt(px(10.)).ml(px(3.)).size(px(5.)).rounded_full().bg(self.ink.ember),
                    };
                    let content = self.item_blocks(&format!("{id}-{index}"), &item.blocks, color, cx);
                    list = list.child(div().flex().min_w_0().child(div().w(px(wide)).flex_none().text_color(self.ink.ember).child(marker)).child(content.flex_1()));
                }
                list.into_any_element()
            }
            Block::Quote(blocks) => {
                let (raise, soft) = (self.ink.raise, self.ink.soft);
                self.blocks(id, blocks, soft, cx).px(px(15.)).py(px(11.)).rounded(px(12.)).bg(raise).into_any_element()
            }
            Block::Table { head, rows } => self.table(id, head, rows, color),
            Block::Rule => div().h(px(1.)).w_full().bg(self.ink.line).into_any_element(),
        }
    }

    /// An item's blocks lie closer than the reply's.
    fn item_blocks(&mut self, id: &str, blocks: &[Block], color: Rgba, cx: &mut Context<Self>) -> Div {
        let mut column = div().flex().flex_col().gap(px(5.)).min_w_0();
        for (index, block) in blocks.iter().enumerate() {
            column = column.child(self.block(&format!("{id}-{index}"), block, color, cx));
        }
        column
    }

    fn table(&mut self, id: &str, head: &[Text], rows: &[Vec<Text>], color: Rgba) -> AnyElement {
        // Each column as wide as its longest text asks for, within reason, and no narrower than its longest word.
        let cells = |column: usize| rows.iter().filter_map(move |row| row.get(column)).chain(head.get(column));
        let wide = |text: &str| text.chars().count() as f32 * 9. + 30.;
        let widths: Vec<(f32, f32)> = (0..head.len())
            .map(|column| {
                let least = cells(column).flat_map(|cell| cell.text.split_whitespace()).map(wide).fold(60., f32::max).min(260.);
                (least, cells(column).map(|cell| wide(&cell.text)).fold(60., f32::max).clamp(least, 420.))
            })
            .collect();
        let least: f32 = widths.iter().map(|(least, _)| least).sum();
        let mut table = div().flex().flex_col().w_full().min_w(px(least));
        let count = rows.len() + 1;
        for (index, cells) in std::iter::once(head).chain(rows.iter().map(Vec::as_slice)).enumerate() {
            let first = index == 0;
            let mut row = div().flex().w_full().when(first, |row| row.bg(self.ink.raise)).when(index + 1 < count, |row| row.border_b_1().border_color(self.ink.line));
            for (column, cell) in cells.iter().enumerate().take(widths.len()) {
                let mut base = self.base(if first { self.ink.soft } else { color }, if column == 0 { "\n" } else { "\t" });
                if first {
                    base.font.weight = FontWeight::SEMIBOLD;
                }
                row = row.child(div().flex_1().flex_basis(px(widths[column].1)).min_w(px(widths[column].0)).px(px(14.)).py(px(8.)).child(self.marked(format!("{id}-{index}-{column}"), cell, base)));
            }
            table = table.child(row);
        }
        let line = self.ink.line;
        let smaller = self.text_size() * 0.94;
        self.scroller(format!("{id}-table"), 100_000., table).border_1().border_color(line).rounded(px(12.)).overflow_hidden().text_size(px(smaller)).into_any_element()
    }

    fn code_block(&mut self, id: &str, language: &str, code: &str, paint: &[(std::ops::Range<usize>, super::code::Paint)], cx: &mut Context<Self>) -> AnyElement {
        let copy_key: SharedString = format!("{id}-copy").into();
        let copied = self.was_copied(&copy_key);
        let (faint, lift, text) = (self.ink.faint, self.ink.lift, self.ink.text);
        let small = |id: SharedString, glyph: &str, label: &'static str| {
            self.ink.button(id, label).flex().items_center().gap(px(5.)).px(px(8.)).py(px(2.)).rounded(px(7.)).hover(move |style| style.bg(lift).text_color(text)).child(icon(glyph, 14., faint)).child(label)
        };
        let (to_copy, to_insert) = (code.to_owned(), code.to_owned());
        let key = copy_key.clone();
        let copy = small(copy_key, if copied { "check" } else { "copy" }, if copied { "Copied" } else { "Copy" }).on_click(cx.listener(move |chat, _, _, cx| chat.copy(key.clone(), to_copy.clone(), cx)));
        let insert = small(format!("{id}-insert").into(), "insert", "Insert")
            .tooltip(self.ink.tip("Insert at the cursor"))
            .on_click(cx.listener(move |chat, _, _, cx| chat.post(json!({ "type": "insert", "text": to_insert }), cx)));
        let bar = div()
            .flex()
            .items_center()
            .gap(px(4.))
            .pl(px(15.))
            .pr(px(7.))
            .py(px(5.))
            .text_size(px(13.))
            .line_height(px(20.))
            .text_color(faint)
            .border_b_1()
            .border_color(self.ink.line)
            .child(div().flex_1().min_w_0().truncate().child(if language.is_empty() { "text".to_owned() } else { language.to_owned() }))
            .child(copy)
            .child(insert);
        let words = self.code_text(id.to_owned(), code, paint, text, "\n\n");
        let lines = div().w_auto().px(px(16.)).py(px(13.)).text_size(px(13.5)).line_height(px(22.)).whitespace_nowrap().child(words);
        let (line, sink) = (self.ink.line, self.ink.sink);
        let scroller = self.scroller(format!("{id}-code"), 100_000., lines);
        div().min_w_0().border_1().border_color(line).rounded(px(13.)).overflow_hidden().bg(sink).child(bar).child(scroller).into_any_element()
    }

    // ---- Items -------------------------------------------------------------------------------------------------------

    /// An item of the list, in the column the conversation keeps to. The last one says what is going on.
    pub(super) fn item(&mut self, index: usize, _: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let side = if self.width.get() < px(430.) { 15. } else { 20. };
        let row = |top: f32, content: AnyElement| div().w_full().flex().justify_center().child(div().w_full().max_w(px(MEASURE)).min_w_0().px(px(side)).pt(px(top)).child(content)).into_any_element();
        if index >= self.story.items.len() {
            return row(12., div().pb(px(26.)).children(self.busy.then(|| self.going_on())).into_any_element());
        }
        self.selection.begin(index);
        // The story is lent out while its item is drawn.
        let mut item = std::mem::replace(&mut self.story.items[index], Item::Gone);
        let content = match &mut item {
            Item::User(prompt) => Some(self.user(index, prompt, cx)),
            Item::Reply { text, blocks } => {
                let blocks = blocks.get_or_insert_with(|| markdown::parse(text));
                let color = self.ink.text;
                Some(self.blocks(&format!("reply-{index}"), blocks, color, cx).px(px(3.)).into_any_element())
            }
            Item::Steps(group) => Some(if group.grouped { self.group(index, group, cx) } else { self.step(index, 0, &group.steps[0], false, cx) }),
            Item::Answered { question, answer } => Some(
                div().flex().flex_wrap().gap_x(px(10.)).px(px(3.)).text_color(self.ink.faint).child(question.clone()).child(div().text_color(self.ink.ember).font_weight(FontWeight::SEMIBOLD).child(answer.clone())).into_any_element(),
            ),
            Item::Problem { text, plans } => Some(self.problem(index, text, *plans, cx)),
            Item::Notice(text) => Some(div().px(px(3.)).text_size(px(14.)).text_color(self.ink.faint).child(text.clone()).into_any_element()),
            Item::Build => Some(self.build(index, cx)),
            Item::Done { ms, reply } => Some(self.done(index, *ms, reply, cx)),
            Item::Gone => None,
        };
        let top = match &item {
            Item::User(_) if index > 0 => 30.,
            Item::User(_) => 22.,
            Item::Done { .. } => 8.,
            _ if index == 0 => 22.,
            _ => 14.,
        };
        // It may have changed only by being drawn: a reply keeps its blocks.
        self.story.items[index] = item;
        match content {
            Some(content) => row(top, content),
            None => div().into_any_element(),
        }
    }

    fn user(&mut self, index: usize, prompt: &Prompt, cx: &mut Context<Self>) -> AnyElement {
        let group: SharedString = format!("user-{index}").into();
        let mut bubble = div().relative().group(group.clone()).w_full().bg(self.ink.raise).border_1().border_color(self.ink.line).rounded(px(16.)).px(px(17.)).py(px(12.));
        if prompt.mode != Mode::Agent {
            bubble = bubble.child(div().mb(px(2.)).text_size(px(12.5)).font_weight(FontWeight::SEMIBOLD).text_color(self.ink.ember).child(prompt.mode.label()));
        }
        if !prompt.images.is_empty() {
            let line = self.ink.line;
            bubble = bubble.child(div().flex().flex_wrap().gap(px(8.)).mb(px(8.)).children(prompt.images.iter().map(|image| gpui::img(image.clone()).h(px(104.)).max_w_full().rounded(px(10.)).border_1().border_color(line))));
        }
        let mut words = div().flex().flex_col().gap(px(8.)).min_w_0();
        let color = self.ink.text;
        for (at, block) in prompt.words.iter().enumerate() {
            let id = format!("user-{index}-{at}");
            words = words.child(match block {
                Block::Code { language, code, .. } => {
                    let lines = self.code_lines(id.clone(), code, Some(language), color, false).px(px(12.)).py(px(9.));
                    let sink = self.ink.sink;
                    self.scroller(format!("{id}-code"), 200., lines).bg(sink).rounded(px(10.)).into_any_element()
                }
                block => self.block(&id, block, color, cx),
            });
        }
        let key: SharedString = format!("{group}-copy").into();
        let (again, copied, pressed) = (prompt.text.clone(), prompt.text.clone(), key.clone());
        let tools = div()
            .absolute()
            .right(px(8.))
            .bottom(px(-15.))
            .flex()
            .p(px(1.))
            .rounded(px(9.))
            .bg(self.ink.menu)
            .border_1()
            .border_color(self.ink.edge)
            .opacity(0.)
            .group_hover(group.clone(), |style| style.opacity(1.))
            .child(self.ink.round(key.clone(), if self.was_copied(&key) { "check" } else { "copy" }, 26., "Copy").on_click(cx.listener(move |chat, _, _, cx| chat.copy(pressed.clone(), copied.clone(), cx))))
            .child(self.ink.round(SharedString::from(format!("{group}-again")), "edit", 26., "Use again").on_click(cx.listener(move |chat, _, _, cx| chat.set_message(again.clone(), cx))));
        bubble.child(words).child(tools).into_any_element()
    }

    /// The icon, the words and the counts of a step.
    fn step_line(&self, step: &Step, live: bool) -> Div {
        let glyph = match step.state {
            _ if live => self.ink.ember,
            State::Failed => self.ink.bad,
            _ => self.ink.faint,
        };
        let detail = (step.about.is_none() || step.look.file.is_some()) && !step.look.detail.is_empty();
        let count = |sign: &str, count: usize, color: Rgba| (count > 0).then(|| div().flex_none().font_weight(FontWeight::SEMIBOLD).text_size(px(13.)).text_color(color).child(format!("{sign}{count}")));
        div()
            .flex()
            .items_center()
            .gap(px(9.))
            .min_w_0()
            .child(icon(step.look.glyph, 16., glyph))
            .child(div().min_w_0().when(detail, |title| title.flex_none().max_w(relative(0.7))).truncate().font_weight(FontWeight::SEMIBOLD).child(step.title().to_owned()))
            .when(detail, |line| {
                let code = step.look.kind == Kind::Run;
                line.child(div().min_w_0().flex_shrink_1().truncate().text_color(self.ink.faint).when(code, |detail| detail.font(self.ink.code_font()).text_size(px(13.))).child(step.look.detail.lines().next().unwrap_or_default().to_owned()))
            })
            .children(count("+", step.added, self.ink.good))
            .children(count("−", step.removed, self.ink.bad))
    }

    fn failed(&self, text: String) -> Div {
        div().flex_none().font_weight(FontWeight::SEMIBOLD).text_color(self.ink.bad).child(text)
    }

    fn arrow(&self, open: bool) -> gpui::Svg {
        icon(if open { "chevron" } else { "right" }, 14., self.ink.faint)
    }

    /// One step: a line that opens to what it did. A file that was read opens in the editor instead.
    fn step(&mut self, index: usize, at: usize, step: &Step, inside: bool, cx: &mut Context<Self>) -> AnyElement {
        let id = format!("step-{index}-{at}");
        let (lift, soft, text) = (self.ink.lift, self.ink.soft, self.ink.text);
        let pad = |line: Div| if inside { line.px(px(13.)).py(px(8.)) } else { line.px(px(3.)).py(px(2.)) };
        if step.state == State::Skipped {
            let what = if step.look.detail.is_empty() { &step.look.done } else { &step.look.detail };
            return pad(div()).truncate().text_color(self.ink.faint).child(format!("Skipped: {what}")).into_any_element();
        }
        let unfolds = step.unfolds();
        let open = step.open && unfolds;
        let line = pad(self.step_line(step, step.state == State::Live)).children((step.state == State::Failed).then(|| self.failed("Failed".into()))).children(unfolds.then(|| self.arrow(open)));
        let press = unfolds || step.opens_file();
        let head = if press {
            let file = step.look.file.clone().filter(|_| step.opens_file());
            let tip = file.as_ref().map(|file| self.ink.tip(format!("Open {file}")));
            self.ink
                .button(SharedString::from(id.clone()), format!("{} {}", step.title(), step.look.detail))
                .when(!step.opens_file(), |line| line.aria_expanded(open))
                .text_color(soft)
                .hover(move |style| if inside { style.text_color(text).bg(lift) } else { style.text_color(text) })
                .when_some(tip, |line, tip| line.tooltip(tip))
                .on_click(cx.listener(move |chat, _, _, cx| match &file {
                    Some(file) => chat.post(json!({ "type": "openFile", "path": file }), cx),
                    None => {
                        if let Some(Item::Steps(group)) = chat.story.items.get_mut(index)
                            && let Some(step) = group.steps.get_mut(at)
                        {
                            step.open = !step.open;
                        }
                        chat.item_folded(index, cx);
                    }
                }))
                .child(line)
                .into_any_element()
        } else {
            div().text_color(soft).child(line).into_any_element()
        };
        let mut whole = div().min_w_0().child(head);
        if open {
            let (line, sink, ember) = (self.ink.line, self.ink.sink, self.ink.ember);
            let frame = |part: Div| if inside { part.border_t_1().border_color(line) } else { part.mt(px(6.)).border_1().border_color(line).rounded(px(11.)).overflow_hidden() };
            if !step.lines.is_empty() {
                let file = step.look.file.clone();
                let diff = self.diff(format!("{id}-diff"), &step.lines, file.as_deref(), 200, 330.);
                whole = whole.child(frame(diff));
                if let Some(file) = file {
                    let label = format!("Open {}", step.look.detail);
                    whole = whole.child(
                        self.ink.button(SharedString::from(format!("{id}-open")), label.clone()).px(px(14.)).py(px(6.)).text_size(px(13.)).text_color(ember).hover(|style| style.underline()).on_click(cx.listener(move |chat, _, _, cx| chat.post(json!({ "type": "openFile", "path": file }), cx))).child(label),
                    );
                }
            }
            if step.look.kind == Kind::Run {
                let command = self.code_lines(format!("{id}-command"), &step.look.detail, Some("sh"), text, true).px(px(14.)).py(px(11.));
                whole = whole.child(frame(self.scroller(format!("{id}-command-box"), 160., command).bg(sink)));
            }
            if !step.output.is_empty() {
                // The end of a long output is where it says what happened.
                let output = tail(&step.output);
                let output = self.code_lines(format!("{id}-output"), &output, None, soft, true).px(px(14.)).py(px(11.));
                whole = whole.child(frame(self.scroller(format!("{id}-output-box"), 280., output).bg(sink)));
            }
        }
        whole.into_any_element()
    }

    fn group(&mut self, index: usize, group: &super::story::Steps, cx: &mut Context<Self>) -> AnyElement {
        let (soft, text) = (self.ink.soft, self.ink.text);
        let taken = group.steps.iter().filter(|step| step.state != State::Skipped);
        let (count, bad) = (taken.clone().count(), taken.clone().filter(|step| step.state == State::Failed).count());
        let title = match taken.last() {
            Some(step) => self.step_line(step, group.live),
            None => div().child("Skipped"),
        };
        let label = group.steps.last().map(|step| step.title().to_owned()).unwrap_or_default();
        let head = self
            .ink
            .button(("steps", index), label)
            .aria_expanded(group.open)
            .flex()
            .items_center()
            .gap(px(9.))
            .p(px(2.))
            .min_w_0()
            .text_color(soft)
            .hover(move |style| style.text_color(text))
            .on_click(cx.listener(move |chat, _, _, cx| {
                if let Some(Item::Steps(group)) = chat.story.items.get_mut(index) {
                    group.open = !group.open;
                    group.touched = true;
                }
                chat.item_folded(index, cx);
            }))
            .child(title)
            .children((count > 1).then(|| div().flex_none().px(px(8.)).rounded(px(20.)).bg(self.ink.lift).text_size(px(13.5)).text_color(self.ink.faint).child(plural(count, "step"))))
            .children((bad > 0).then(|| self.failed(format!("{bad} failed"))))
            .child(self.arrow(group.open));
        let mut whole = div().min_w_0().child(head);
        if group.open {
            let line = self.ink.line;
            let mut rows = div().mt(px(8.)).border_1().border_color(line).rounded(px(12.)).bg(self.ink.raise).overflow_hidden();
            for (at, step) in group.steps.iter().enumerate() {
                rows = rows.child(div().when(at > 0, |row| row.border_t_1().border_color(line)).child(self.step(index, at, step, true, cx)));
            }
            whole = whole.child(rows);
        }
        whole.into_any_element()
    }

    fn problem(&mut self, index: usize, text: &str, plans: bool, cx: &mut Context<Self>) -> AnyElement {
        let bad = self.ink.bad;
        let again = self.story.last_prompt.as_ref().map(|prompt| prompt.text.clone());
        let mut row = div().flex().flex_wrap().gap(px(8.));
        if plans {
            row = row.child(self.ink.primary(("plans", index), "See plans").child("See plans").on_click(cx.listener(|chat, _, _, cx| chat.open_page("https://pipilot.dev/pricing", cx))));
        }
        // The models cannot answer now: the one in the browser can, and its answer comes back into this conversation.
        if let Some(prompt) = again.clone().filter(|_| plans || text.contains("not answering")) {
            row = row.child(self.ink.quiet(("free-ai", index), "Ask Free AI").child(icon("spark", 15., self.ink.ember)).child("Ask Free AI").on_click(cx.listener(move |chat, _, _, cx| chat.post(json!({ "type": "freeAi", "text": prompt }), cx))));
        }
        if let Some(again) = again {
            row = row.child(self.ink.quiet(("again", index), "Edit and try again").child("Edit and try again").on_click(cx.listener(move |chat, _, _, cx| chat.set_message(again.clone(), cx))));
        }
        let text = self.marked(format!("problem-{index}"), &Text { text: text.to_owned(), marks: Vec::new() }, self.base(self.ink.text, "\n\n"));
        div().id(("problem", index)).role(gpui::Role::Alert).border_1().border_color(super::ink::alpha(bad, 0.42)).bg(super::ink::alpha(bad, 0.1)).rounded(px(13.)).px(px(16.)).py(px(13.)).flex().flex_col().gap(px(11.)).child(text).child(row).into_any_element()
    }

    fn build(&mut self, index: usize, cx: &mut Context<Self>) -> AnyElement {
        let on_ember = self.ink.on_ember;
        div()
            .flex()
            .items_center()
            .gap(px(13.))
            .text_color(self.ink.faint)
            .child(self.ink.primary(("build", index), "Build this plan").child(icon("bolt", 16., on_ember)).child("Build this plan").on_click(cx.listener(move |chat, _, _, cx| {
                chat.story.items[index] = Item::Gone;
                chat.item_changed(index, cx);
                chat.set_mode(Mode::Agent, cx);
                chat.send("Build this plan.", cx);
            })))
            .child("or reply to change it")
            .into_any_element()
    }

    fn done(&mut self, index: usize, ms: f64, reply: &str, cx: &mut Context<Self>) -> AnyElement {
        let key: SharedString = format!("done-{index}").into();
        let (pressed, reply_text) = (key.clone(), reply.to_owned());
        div()
            .flex()
            .items_center()
            .gap(px(6.))
            .px(px(3.))
            .text_size(px(13.5))
            .text_color(self.ink.faint)
            .child(format!("Worked for {}", duration(ms)))
            .when(!reply.is_empty(), |row| row.child(self.ink.round(key.clone(), if self.was_copied(&key) { "check" } else { "copy" }, 28., "Copy reply").on_click(cx.listener(move |chat, _, _, cx| chat.copy(pressed.clone(), reply_text.clone(), cx)))))
            .into_any_element()
    }

    /// The ember, what the agent does and for how long.
    fn going_on(&self) -> AnyElement {
        let glow = TimedTransformation::new(Duration::from_millis(2200))
            .from(Transformation::scale(size(0.74, 0.74)).with_alpha(0.75))
            .to(Transformation::scale(size(1.12, 1.12)).with_alpha(1.))
            .with_easing(Easing::EaseInOut)
            .alternate()
            .with_max_fps(24.);
        let label: SharedString = self.story.doing.lines().next().unwrap_or_default().to_owned().into();
        div()
            .id("going-on")
            .role(gpui::Role::Status)
            .aria_label(label.clone())
            .flex()
            .items_center()
            .gap(px(8.))
            .min_w_0()
            .child(svg().data(EMBER_DOT).size(px(24.)).ml(px(-4.)).flex_none().text_color(self.ink.ember).with_timed_transformation(glow))
            .child(div().min_w_0().truncate().font_weight(FontWeight::SEMIBOLD).text_color(self.ink.soft).child(label))
            .child(div().flex_none().text_size(px(14.)).text_color(self.ink.faint).child(duration(now() - self.since)))
            .into_any_element()
    }

    /// The glow behind the message box: dim on the start screen, burning while the agent works.
    pub(super) fn dawn(&self) -> Option<AnyElement> {
        let bright = if self.busy { 1. } else if self.story.has_turns() { return None } else { 0.62 };
        let (width, height) = (f32::from(self.width.get()) * 1.25, if self.tab { 420. } else { 260. });
        // A small picture drawn large: smooth, and next to nothing to keep.
        let pose = |alpha: f32| Transformation::scale(size(width / 96., height / 48.)).with_alpha(alpha);
        let glow = TimedTransformation::new(Duration::from_millis(3600)).from(pose(bright)).to(pose(if self.busy { 0.5 } else { bright })).with_easing(Easing::EaseInOut).alternate().with_max_fps(15.);
        let shown = svg().data(super::ink::DAWN).w(px(96.)).h(px(48.)).flex_none().text_color(wash(if self.ink.light { 0.5 } else { 1. })).with_timed_transformation(glow);
        Some(div().absolute().left_0().right_0().bottom_0().h(px(height)).flex().items_center().justify_center().child(shown).into_any_element())
    }
}

/// The last lines of a text too long to lay out.
fn tail(text: &str) -> String {
    const MOST: usize = 40_000;
    let text = text.trim_end();
    if text.len() <= MOST {
        return text.to_owned();
    }
    let start = text.ceil_char_boundary(text.len() - MOST);
    let start = text[start..].find('\n').map_or(start, |line| start + line + 1);
    format!("… {} earlier characters\n{}", start, &text[start..])
}
