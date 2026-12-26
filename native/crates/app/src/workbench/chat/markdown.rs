//! The Markdown of a reply as blocks of text with marks. What the model writes is only ever text: HTML shows as it is, and
//! links are web pages or files of the project.

use std::ops::Range;

use pulldown_cmark::{CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd, TextMergeStream};

use super::code::{Paint, paint};

#[derive(Clone, PartialEq, Debug)]
pub enum Target {
    Page(String),
    File(String),
}

#[derive(Clone, PartialEq, Debug)]
pub enum Mark {
    Bold,
    Italic,
    Strike,
    Code,
    Link(Target),
}

#[derive(Clone, Default, PartialEq, Debug)]
pub struct Text {
    pub text: String,
    pub marks: Vec<(Range<usize>, Mark)>,
}

#[derive(Clone, PartialEq, Debug)]
pub enum Block {
    Heading(u8, Text),
    Paragraph(Text),
    Code { language: String, code: String, paint: Vec<(Range<usize>, Paint)> },
    List { start: Option<u64>, items: Vec<Item> },
    Quote(Vec<Block>),
    Table { head: Vec<Text>, rows: Vec<Vec<Text>> },
    Rule,
}

#[derive(Clone, Default, PartialEq, Debug)]
pub struct Item {
    /// A task's box, ticked or not.
    pub task: Option<bool>,
    pub blocks: Vec<Block>,
}

impl Text {
    fn push(&mut self, text: &str, marks: &[Mark]) {
        let start = self.text.len();
        self.text.push_str(text);
        self.marks.extend(marks.iter().map(|mark| (start..self.text.len(), mark.clone())));
    }

    /// `text` with the pages and `@files` it names as links.
    fn push_linked(&mut self, text: &str, marks: &[Mark]) {
        if marks.iter().any(|mark| matches!(mark, Mark::Link(_))) {
            return self.push(text, marks);
        }
        let mut at = 0;
        for (range, target) in links(text) {
            self.push(&text[at..range.start], marks);
            self.push(&text[range.clone()], &[marks, &[Mark::Link(target)]].concat());
            at = range.end;
        }
        self.push(&text[at..], marks);
    }

    fn push_code(&mut self, code: &str, marks: &[Mark]) {
        let link = is_file(code).then(|| Mark::Link(Target::File(code.to_owned())));
        self.push(code, &marks.iter().cloned().chain(link).chain([Mark::Code]).collect::<Vec<_>>());
    }

    pub fn is_empty(&self) -> bool {
        self.text.trim().is_empty()
    }

    fn trimmed(mut self) -> Text {
        self.text.truncate(self.text.trim_end().len());
        let end = self.text.len();
        self.marks.iter_mut().for_each(|(range, _)| *range = range.start.min(end)..range.end.min(end));
        self.marks.retain(|(range, _)| !range.is_empty());
        self
    }
}

fn path_char(c: char) -> bool {
    c.is_alphanumeric() || "_@.()[]-".contains(c)
}

/// A path to a file of the project: `src/app.ts`, not `foo()` or `a.b.c()`.
fn is_file(text: &str) -> bool {
    let name = super::tools::base(text);
    let extension = name.rsplit_once('.').is_some_and(|(stem, extension)| !stem.is_empty() && (1..=8).contains(&extension.len()) && extension.chars().all(|c| c.is_ascii_alphanumeric()) && extension.starts_with(|c: char| c.is_ascii_alphabetic()));
    extension && !text.starts_with('/') && text.split('/').all(|part| !part.is_empty() && part.chars().all(path_char))
}

/// The bare web addresses and `@files` in plain text.
fn links(text: &str) -> Vec<(Range<usize>, Target)> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(next) = text[at..].find(['h', '@']).map(|next| at + next) {
        let before = text[..next].chars().next_back();
        let rest = &text[next..];
        let boundary = before.is_none_or(|c| !c.is_alphanumeric() && c != '_');
        at = next + 1;
        if boundary && (rest.starts_with("https://") || rest.starts_with("http://")) {
            let end = rest.find(|c: char| c.is_whitespace() || "<>)".contains(c)).unwrap_or(rest.len());
            let address = rest[..end].trim_end_matches(['.', ',', ';', ':', '!', '?', '"', '\'', '*']);
            if address.len() > "https://".len() {
                found.push((next..next + address.len(), Target::Page(address.to_owned())));
                at = next + address.len();
            }
        } else if boundary && rest.starts_with('@') && !matches!(before, Some('@' | '/' | '.')) {
            let end = rest[1..].find(|c: char| !path_char(c) && c != '/').map_or(rest.len(), |end| end + 1);
            let path = rest[1..end].trim_end_matches(['.', ')', ']']);
            // `@name` alone is a person or a package; a dot or a slash makes it a file or a folder.
            if path.contains(['.', '/']) && !path.starts_with('/') {
                found.push((next..next + 1 + path.len(), Target::File(path.to_owned())));
                at = next + 1 + path.len();
            }
        }
    }
    found
}

/// What the person wrote: their own words and line breaks, with fenced code, `code`, addresses and `@files` marked.
pub fn words(text: &str) -> Vec<Block> {
    let mut blocks = Vec::new();
    for (index, part) in text.split("```").enumerate() {
        // An opening fence without an end is only text.
        let fenced = index % 2 == 1 && text.matches("```").count() > index;
        if fenced {
            let (language, code) = part.split_once('\n').unwrap_or(("", part));
            let code = code.trim_end_matches('\n').to_owned();
            blocks.push(Block::Code { language: language.trim().to_owned(), paint: paint(&code, language.trim()), code });
            continue;
        }
        let mut words = Text::default();
        let mut rest = part.trim();
        while let Some(start) = rest.find('`') {
            let Some(length) = rest[start + 1..].find('`').filter(|length| *length > 0 && !rest[start + 1..start + 1 + length].contains('\n')) else { break };
            words.push_linked(&rest[..start], &[]);
            words.push_code(&rest[start + 1..start + 1 + length], &[]);
            rest = &rest[start + length + 2..];
        }
        words.push_linked(rest, &[]);
        if !words.is_empty() {
            blocks.push(Block::Paragraph(words));
        }
    }
    blocks
}

enum Open {
    List { start: Option<u64>, items: Vec<Item> },
    Item(Item),
    Quote(Vec<Block>),
    Table { head: Vec<Text>, rows: Vec<Vec<Text>> },
}

#[derive(Default)]
struct Builder {
    blocks: Vec<Block>,
    open: Vec<Open>,
    text: Text,
    marks: Vec<Mark>,
}

impl Builder {
    fn block(&mut self, block: Block) {
        match self.open.last_mut() {
            Some(Open::Item(item)) => item.blocks.push(block),
            Some(Open::Quote(blocks)) => blocks.push(block),
            _ => self.blocks.push(block),
        }
    }

    /// Text that no paragraph holds: an item of a tight list, or a line of HTML.
    fn flush(&mut self) {
        let text = std::mem::take(&mut self.text).trimmed();
        if !text.is_empty() {
            self.block(Block::Paragraph(text));
        }
    }
}

pub fn parse(source: &str) -> Vec<Block> {
    let mut build = Builder::default();
    let mut code: Option<(String, String)> = None;
    let options = Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;
    for event in TextMergeStream::new(Parser::new_ext(source, options)) {
        match event {
            Event::Start(Tag::Paragraph | Tag::Heading { .. }) => build.flush(),
            Event::End(TagEnd::Paragraph) => build.flush(),
            Event::End(TagEnd::Heading(level)) => {
                let text = std::mem::take(&mut build.text).trimmed();
                build.block(Block::Heading(if level <= HeadingLevel::H2 { 2 } else { 3 }, text));
            }
            Event::Start(Tag::CodeBlock(kind)) => {
                build.flush();
                let language = match kind {
                    CodeBlockKind::Fenced(info) => info.split_whitespace().next().unwrap_or_default().to_owned(),
                    CodeBlockKind::Indented => String::new(),
                };
                code = Some((language, String::new()));
            }
            Event::End(TagEnd::CodeBlock) => {
                if let Some((language, text)) = code.take() {
                    let text = text.strip_suffix('\n').map(str::to_owned).unwrap_or(text);
                    build.block(Block::Code { paint: paint(&text, &language), language, code: text });
                }
            }
            Event::Text(text) => match &mut code {
                Some((_, code)) => code.push_str(&text),
                None => build.text.push_linked(&text, &build.marks),
            },
            Event::Code(text) => build.text.push_code(&text, &build.marks),
            Event::Html(text) | Event::InlineHtml(text) => build.text.push(&text, &build.marks),
            Event::SoftBreak => build.text.push(" ", &[]),
            Event::HardBreak => build.text.push("\n", &[]),
            Event::Start(Tag::Strong) => build.marks.push(Mark::Bold),
            Event::Start(Tag::Emphasis) => build.marks.push(Mark::Italic),
            Event::Start(Tag::Strikethrough) => build.marks.push(Mark::Strike),
            Event::Start(Tag::Link { dest_url, .. } | Tag::Image { dest_url, .. }) => {
                let web = dest_url.starts_with("https://") || dest_url.starts_with("http://");
                let file = dest_url.split(['#', '?']).next().unwrap_or_default().trim_start_matches("./");
                // Any other address is only its words.
                build.marks.push(match (web, is_file(file)) {
                    (true, _) => Mark::Link(Target::Page(dest_url.to_string())),
                    (_, true) => Mark::Link(Target::File(file.to_owned())),
                    _ => Mark::Italic,
                });
            }
            Event::End(TagEnd::Strong | TagEnd::Emphasis | TagEnd::Strikethrough | TagEnd::Link | TagEnd::Image) => {
                build.marks.pop();
            }
            Event::Start(Tag::List(start)) => {
                build.flush();
                build.open.push(Open::List { start, items: Vec::new() });
            }
            Event::Start(Tag::Item) => build.open.push(Open::Item(Item::default())),
            Event::TaskListMarker(done) => {
                if let Some(Open::Item(item)) = build.open.last_mut() {
                    item.task = Some(done);
                }
            }
            Event::End(TagEnd::Item) => {
                build.flush();
                if let Some(Open::Item(item)) = build.open.pop()
                    && let Some(Open::List { items, .. }) = build.open.last_mut()
                {
                    items.push(item);
                }
            }
            Event::End(TagEnd::List(_)) => {
                if let Some(Open::List { start, items }) = build.open.pop() {
                    build.block(Block::List { start, items });
                }
            }
            Event::Start(Tag::BlockQuote(_)) => {
                build.flush();
                build.open.push(Open::Quote(Vec::new()));
            }
            Event::End(TagEnd::BlockQuote(_)) => {
                build.flush();
                if let Some(Open::Quote(blocks)) = build.open.pop() {
                    build.block(Block::Quote(blocks));
                }
            }
            Event::Start(Tag::Table(_)) => {
                build.flush();
                build.open.push(Open::Table { head: Vec::new(), rows: Vec::new() });
            }
            Event::Start(Tag::TableRow) => {
                if let Some(Open::Table { rows, .. }) = build.open.last_mut() {
                    rows.push(Vec::new());
                }
            }
            Event::End(TagEnd::TableCell) => {
                let cell = std::mem::take(&mut build.text).trimmed();
                if let Some(Open::Table { head, rows }) = build.open.last_mut() {
                    rows.last_mut().unwrap_or(head).push(cell);
                }
            }
            Event::End(TagEnd::Table) => {
                if let Some(Open::Table { head, rows }) = build.open.pop() {
                    build.block(Block::Table { head, rows });
                }
            }
            Event::Rule => {
                build.flush();
                build.block(Block::Rule);
            }
            Event::End(TagEnd::HtmlBlock) => build.flush(),
            _ => {}
        }
    }
    build.flush();
    build.blocks
}
