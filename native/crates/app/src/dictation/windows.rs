//! Windows' own dictation (`Windows.Media.SpeechRecognition`), in the language the person set for speech.

use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};

use windows::Foundation::{TimeSpan, TypedEventHandler};
use windows::Media::SpeechRecognition::{
    SpeechContinuousRecognitionCompletedEventArgs, SpeechContinuousRecognitionResultGeneratedEventArgs, SpeechContinuousRecognitionSession, SpeechRecognitionResultStatus,
    SpeechRecognitionScenario, SpeechRecognitionTopicConstraint, SpeechRecognizer,
};
use windows::core::{Error, HSTRING, Result};

use super::{Heard, Trouble};

/// Silence after which it stops by itself, in units of 100 ns.
const SILENCE: i64 = 12 * 10_000_000;

enum Event {
    /// The person stopped it.
    Stop,
    Completed(SpeechRecognitionResultStatus),
}

pub fn start(heard: impl Fn(Heard) + Send + 'static) -> Sender<()> {
    let (stop, stopped) = channel::<()>();
    std::thread::spawn(move || {
        let heard = Arc::new(Mutex::new(heard));
        let (events, happened) = channel();
        let person = events.clone();
        // It ends when `stop` is dropped.
        std::thread::spawn(move || {
            let _ = stopped.recv();
            let _ = person.send(Event::Stop);
        });
        let words = heard.clone();
        let result = listen(move |text| say(&words, Heard::Words(text)), events, || happened.recv().unwrap_or(Event::Stop));
        say(&heard, Heard::Over(result.unwrap_or_else(|error| Some(trouble(&error)))));
    });
    stop
}

fn say(heard: &Mutex<impl Fn(Heard)>, what: Heard) {
    if let Ok(heard) = heard.lock() {
        heard(what);
    }
}

fn listen(words: impl Fn(String) + Send + 'static, events: Sender<Event>, next: impl Fn() -> Event) -> Result<Option<Trouble>> {
    let recognizer = SpeechRecognizer::new()?;
    recognizer.Constraints()?.Append(&SpeechRecognitionTopicConstraint::Create(SpeechRecognitionScenario::Dictation, &HSTRING::from("dictation"))?)?;
    let ready = recognizer.CompileConstraintsAsync()?.join()?.Status()?;
    if ready != SpeechRecognitionResultStatus::Success {
        return Ok(Some(status(ready)));
    }
    let session = recognizer.ContinuousRecognitionSession()?;
    session.SetAutoStopSilenceTimeout(TimeSpan { Duration: SILENCE })?;
    session.ResultGenerated(&TypedEventHandler::<SpeechContinuousRecognitionSession, SpeechContinuousRecognitionResultGeneratedEventArgs>::new(move |_, result| {
        if let Some(result) = result.as_ref() {
            let text = result.Result()?.Text()?.to_string();
            if !text.trim().is_empty() {
                words(text);
            }
        }
        Ok(())
    }))?;
    session.Completed(&TypedEventHandler::<SpeechContinuousRecognitionSession, SpeechContinuousRecognitionCompletedEventArgs>::new(move |_, over| {
        if let Some(over) = over.as_ref() {
            let _ = events.send(Event::Completed(over.Status()?));
        }
        Ok(())
    }))?;
    session.StartAsync()?.join()?;
    let trouble = match next() {
        Event::Stop => {
            // The last words come before this ends.
            let _ = session.StopAsync().and_then(|stopping| stopping.join());
            None
        }
        Event::Completed(SpeechRecognitionResultStatus::Success | SpeechRecognitionResultStatus::TimeoutExceeded | SpeechRecognitionResultStatus::UserCanceled) => None,
        Event::Completed(other) => Some(status(other)),
    };
    let _ = recognizer.Close();
    Ok(trouble)
}

fn status(status: SpeechRecognitionResultStatus) -> Trouble {
    match status {
        SpeechRecognitionResultStatus::MicrophoneUnavailable => microphone(),
        SpeechRecognitionResultStatus::NetworkFailure => Trouble { words: "Windows needs the internet to understand speech, and could not reach it.".into(), settings: None },
        SpeechRecognitionResultStatus::TopicLanguageNotSupported | SpeechRecognitionResultStatus::GrammarLanguageMismatch => {
            Trouble { words: "Windows has no dictation for your speech language. Choose another in its settings.".into(), settings: Some("ms-settings:speech") }
        }
        SpeechRecognitionResultStatus(other) => Trouble { words: format!("Windows stopped listening (reason {other}). Try again."), settings: None },
    }
}

fn microphone() -> Trouble {
    Trouble { words: "Windows does not let apps use the microphone, or finds none. Turn on microphone access, also for desktop apps.".into(), settings: Some("ms-settings:privacy-microphone") }
}

fn trouble(error: &Error) -> Trouble {
    match error.code().0 as u32 {
        // SPERR_SPEECH_PRIVACY_POLICY_NOT_ACCEPTED
        0x8004_5509 => Trouble { words: "Turn on online speech recognition in the Windows settings that just opened, then press the microphone again.".into(), settings: Some("ms-settings:privacy-speech") },
        // E_ACCESSDENIED, and no capture device.
        0x8007_0005 | 0xC00D_ABE0 => microphone(),
        _ => Trouble { words: format!("Windows could not start listening: {}", error.message()), settings: None },
    }
}
