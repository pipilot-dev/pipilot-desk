//! Code in the chat: enough colour to read it by, for any C-like, script, markup or shell language, and line changes.

use std::ops::Range;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Paint {
    Keyword,
    String,
    Number,
    Call,
    Comment,
}

const WORDS: &[&str] = &[
    "abstract", "and", "as", "async", "await", "break", "case", "catch", "class", "const", "continue", "create", "def", "default", "defer", "delete", "do", "done", "echo", "elif", "else", "enum", "except", "export", "extends", "false", "fi",
    "finally", "fn", "for", "from", "func", "function", "go", "if", "impl", "implements", "import", "in", "insert", "interface", "is", "lambda", "let", "loop", "match", "mod", "mut", "new", "nil", "none", "not", "null", "of", "or", "package",
    "pass", "private", "protected", "pub", "public", "raise", "return", "select", "self", "static", "struct", "sudo", "super", "switch", "table", "then", "this", "throw", "trait", "true", "try", "type", "typeof", "undefined", "update", "use",
    "var", "void", "where", "while", "with", "yield",
];

/// The coloured parts of `code`, in order.
pub fn paint(code: &str, language: &str) -> Vec<(Range<usize>, Paint)> {
    let hash = matches!(language.to_lowercase().as_str(), "" | "py" | "python" | "sh" | "bash" | "shell" | "zsh" | "rb" | "ruby" | "yml" | "yaml" | "toml" | "dockerfile" | "r" | "perl" | "ini" | "env" | "powershell" | "ps1");
    let bytes = code.as_bytes();
    let line_end = |at: usize| code[at..].find('\n').map_or(code.len(), |found| at + found);
    let until = |at: usize, end: &str| code[at..].find(end).map_or(code.len(), |found| at + found + end.len());
    let word_byte = |byte: u8| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'$';
    let mut parts = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        let rest = &code[at..];
        let before = at.checked_sub(1).map(|before| bytes[before]);
        let end = if rest.starts_with("/*") {
            until(at + 2, "*/")
        } else if rest.starts_with("<!--") {
            until(at + 4, "-->")
        } else if (rest.starts_with("//") && before.is_none_or(|byte| byte != b':' && !word_byte(byte))) || (hash && bytes[at] == b'#' && before.is_none_or(|byte| byte.is_ascii_whitespace())) {
            line_end(at)
        } else {
            at
        };
        if end > at {
            parts.push((at..end, Paint::Comment));
            at = end;
            continue;
        }
        match bytes[at] {
            quote @ (b'"' | b'\'' | b'`') => {
                let mut end = at + 1;
                while end < bytes.len() && bytes[end] != quote && (quote == b'`' || bytes[end] != b'\n') {
                    end += if bytes[end] == b'\\' { 2 } else { 1 };
                }
                // An apostrophe in a comment or in text opens nothing.
                if bytes.get(end) == Some(&quote) {
                    parts.push((at..end + 1, Paint::String));
                    at = end + 1;
                } else {
                    at += 1;
                }
            }
            byte if byte.is_ascii_digit() => {
                let end = (at..bytes.len()).find(|at| !(word_byte(bytes[*at]) || bytes[*at] == b'.')).unwrap_or(bytes.len());
                parts.push((at..end, Paint::Number));
                at = end;
            }
            byte if word_byte(byte) => {
                let end = (at..bytes.len()).find(|at| !(word_byte(bytes[*at]) || bytes[*at] == b'-')).unwrap_or(bytes.len());
                let word = code[at..end].to_ascii_lowercase();
                if WORDS.binary_search(&word.as_str()).is_ok() {
                    parts.push((at..end, Paint::Keyword));
                } else if code[end..].trim_start_matches([' ', '\t']).starts_with('(') {
                    parts.push((at..end, Paint::Call));
                }
                at = end;
            }
            _ => at += rest.chars().next().map_or(1, char::len_utf8),
        }
    }
    parts
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Sign {
    Same,
    Added,
    Removed,
}

pub type Change = (Sign, String);

/// The changed lines between two texts, with what they share at both ends left out but two lines around.
pub fn changes(from: &str, to: &str) -> Vec<Change> {
    fn split(text: &str) -> Vec<&str> {
        if text.is_empty() { Vec::new() } else { text.strip_suffix('\n').unwrap_or(text).split('\n').map(|line| line.strip_suffix('\r').unwrap_or(line)).collect() }
    }
    let (a, b) = (split(from), split(to));
    let start = a.iter().zip(&b).take_while(|(a, b)| a == b).count();
    let end = a[start..].iter().rev().zip(b[start..].iter().rev()).take_while(|(a, b)| a == b).count();
    let sign = |sign: Sign, lines: &[&str]| lines.iter().map(|line| (sign, (*line).to_owned())).collect::<Vec<_>>();
    let tail = a.len() - end;
    [sign(Sign::Same, &a[start.saturating_sub(2)..start]), sign(Sign::Removed, &a[start..tail]), sign(Sign::Added, &b[start..b.len() - end]), sign(Sign::Same, &a[tail..(tail + 2).min(a.len())])].concat()
}

/// The language of a file by its extension.
pub fn language_of(file: Option<&str>) -> String {
    file.and_then(|file| super::tools::base(file).rsplit_once('.')).map(|(_, extension)| extension.to_lowercase()).unwrap_or_default()
}
