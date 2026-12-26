use super::*;

/// Two apps side by side, the left half `Notes` and the right half `front`; every step is written down.
struct Fake {
    front: App,
    steps: Vec<String>,
    /// Comes to the front after this many texts.
    intruder: Option<(usize, App)>,
}

fn app(name: &str) -> App {
    App { name: name.into(), own: false }
}

fn fake(front: App) -> Fake {
    Fake { front, steps: Vec::new(), intruder: None }
}

impl Desktop for Fake {
    fn screens(&mut self) -> Result<Vec<Area>, String> {
        Ok(vec![Area { x: 100., y: 0., width: 2560., height: 1600. }])
    }
    fn capture(&mut self, _: Area) -> Result<image::RgbaImage, String> {
        Ok(image::RgbaImage::new(2560, 1600))
    }
    fn app_at(&mut self, at: Point) -> Result<App, String> {
        Ok(if at.0 < 1380. { app("Notes") } else { self.front.clone() })
    }
    fn focused_app(&mut self) -> Result<App, String> {
        let texts = self.steps.iter().filter(|step| step.starts_with("text")).count();
        Ok(match &self.intruder {
            Some((after, app)) if texts >= *after => app.clone(),
            _ => self.front.clone(),
        })
    }
    fn windows(&mut self) -> Result<Vec<(App, String)>, String> {
        Ok(vec![(app("Notes"), "Shopping".into()), (self.front.clone(), String::new())])
    }
    fn installed(&mut self, name: &str) -> Option<String> {
        find_name(name, ["Visual Studio Code", "Code Insiders", "Calculator"].map(String::from).into_iter())
    }
    fn open(&mut self, name: &str, running: bool) -> Result<(), String> {
        self.steps.push(format!("open {name} {running}"));
        Ok(())
    }
    fn move_to(&mut self, at: Point) -> Result<(), String> {
        self.steps.push(format!("move {at:?}"));
        Ok(())
    }
    fn click(&mut self, at: Point, button: Button, count: u8, modifiers: &[Modifier]) -> Result<(), String> {
        self.steps.push(format!("click {at:?} {button:?} {count} {modifiers:?}"));
        Ok(())
    }
    fn drag(&mut self, from: Point, to: Point) -> Result<(), String> {
        self.steps.push(format!("drag {from:?} {to:?}"));
        Ok(())
    }
    fn scroll(&mut self, at: Point, steps: (i32, i32)) -> Result<(), String> {
        self.steps.push(format!("scroll {at:?} {steps:?}"));
        Ok(())
    }
    fn key(&mut self, modifiers: &[Modifier], key: Key) -> Result<(), String> {
        self.steps.push(format!("key {modifiers:?} {key:?}"));
        Ok(())
    }
    fn text(&mut self, text: &str) -> Result<(), String> {
        self.steps.push(format!("text {text}"));
        Ok(())
    }
}

fn go(desktop: &mut Fake, session: &mut Session, mut request: Value, allow: &[&str]) -> Result<Value, Refusal> {
    request["allow"] = json!(allow);
    perform(desktop, session, &request, &AtomicBool::new(false))
}

fn session_with_picture(desktop: &mut Fake) -> Session {
    let mut session = Session::default();
    go(desktop, &mut session, json!({ "action": "picture" }), &[SCREEN]).unwrap();
    session
}

#[test]
fn nothing_happens_before_the_person_allows_it() {
    let mut desktop = fake(app("Firefox"));
    let mut session = Session::default();
    for action in ["picture", "apps", "click", "type"] {
        assert_eq!(go(&mut desktop, &mut session, json!({ "action": action }), &["Firefox"]), Err(Refusal::Needs(SCREEN.into())), "{action}");
    }
    let mut session = session_with_picture(&mut desktop);
    let firefox = Err(Refusal::Needs("Firefox".into()));
    for request in [
        json!({ "action": "click", "x": 700, "y": 10 }),
        json!({ "action": "move", "x": 700, "y": 10 }),
        json!({ "action": "scroll", "x": 700, "y": 10 }),
        // From an allowed app into another one.
        json!({ "action": "drag", "x": 10, "y": 10, "to_x": 700, "to_y": 10 }),
        json!({ "action": "type", "text": "hi" }),
        json!({ "action": "key", "keys": "Enter" }),
        json!({ "action": "open", "app": "firefox" }),
    ] {
        assert_eq!(go(&mut desktop, &mut session, request.clone(), &[SCREEN, "Notes"]), firefox, "{request}");
    }
    assert!(desktop.steps.is_empty(), "{:?}", desktop.steps);
    // The question covered Firefox, so it comes back first.
    let click = json!({ "action": "click", "x": 700, "y": 10 });
    assert_eq!(go(&mut desktop, &mut session, click.clone(), &[SCREEN]), firefox);
    go(&mut desktop, &mut session, click, &[SCREEN, "Firefox"]).unwrap();
    assert_eq!(desktop.steps, ["open Firefox true", "click (1501.0, 21.0) Left 1 []"]);
}

#[test]
fn the_ide_and_password_apps_stay_out_of_reach_even_when_allowed() {
    for front in [App { name: "PiPilot IDE".into(), own: true }, app("1Password"), app("KeePassXC"), app("SecurityAgent"), app("Polkit-gnome-authentication-agent-1"), app("Passwords")] {
        let mut desktop = fake(front.clone());
        let mut session = session_with_picture(&mut desktop);
        let allow = [SCREEN, front.name.as_str()];
        for request in [json!({ "action": "click", "x": 700, "y": 10 }), json!({ "action": "type", "text": "a" }), json!({ "action": "key", "keys": "Enter" }), json!({ "action": "open", "app": front.name })] {
            assert!(matches!(go(&mut desktop, &mut session, request, &allow), Err(Refusal::Error(_))), "{}", front.name);
        }
        assert!(desktop.steps.is_empty());
    }
}

#[test]
fn a_point_of_the_picture_is_the_same_point_of_the_screen() {
    let mut desktop = fake(app("Firefox"));
    let mut session = Session::default();
    assert!(matches!(go(&mut desktop, &mut session, json!({ "action": "click", "x": 1, "y": 1 }), &[SCREEN]), Err(Refusal::Error(_))), "no picture yet");
    let mut session = session_with_picture(&mut desktop);
    assert_eq!(session.view.unwrap(), View { area: Area { x: 100., y: 0., width: 2560., height: 1600. }, width: 1280., height: 800. });
    go(&mut desktop, &mut session, json!({ "action": "click", "x": 10, "y": 20, "count": 2, "keys": "ctrl" }), &[SCREEN, "Notes"]).unwrap();
    assert_eq!(desktop.steps, ["click (121.0, 41.0) Left 2 [Control]"]);
    for (x, y) in [(1280., 5.), (-1., 5.), (5., 800.)] {
        assert!(session.view.unwrap().point(x, y).is_err());
    }
    assert_eq!(fit(1920, 1080), (1280, 720));
    assert_eq!(fit(1080, 1920), (450, 800));
    assert_eq!(fit(800, 600), (800, 600));
}

#[test]
fn typing_stops_when_another_app_comes_to_the_front() {
    let mut desktop = fake(app("Notes"));
    let mut session = session_with_picture(&mut desktop);
    go(&mut desktop, &mut session, json!({ "action": "type", "text": "one\ttwo\r\nthree" }), &[SCREEN, "Notes"]).unwrap();
    assert_eq!(desktop.steps, ["text one", "key [] Tab", "text two", "key [] Enter", "text three"]);

    let mut desktop = Fake { intruder: Some((1, app("Mail"))), ..fake(app("Notes")) };
    let result = go(&mut desktop, &mut session, json!({ "action": "type", "text": "a text of more than one piece" }), &[SCREEN, "Notes", "Mail"]);
    assert_eq!(result, Err(error("Mail came to the front after 16 characters, so the typing stopped.")));
    assert_eq!(desktop.steps, ["text a text of more t"]);
}

#[test]
fn stop_ends_the_step_under_way() {
    let mut desktop = fake(app("Notes"));
    let mut session = session_with_picture(&mut desktop);
    let stopped = AtomicBool::new(true);
    let request = json!({ "action": "type", "text": "hello", "allow": [SCREEN, "Notes"] });
    assert_eq!(perform(&mut desktop, &mut session, &request, &stopped), Err(error("The person pressed Stop.")));
    assert!(desktop.steps.is_empty());
    let started = std::time::Instant::now();
    let stopped = AtomicBool::new(false);
    std::thread::scope(|scope| {
        let waiting = scope.spawn(|| rest(Duration::from_secs(15), &stopped));
        std::thread::sleep(Duration::from_millis(100));
        stopped.store(true, Ordering::SeqCst);
        assert!(waiting.join().unwrap().is_err());
    });
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[test]
fn keys_are_read_as_people_write_them() {
    use Modifier::{Alt, Control, Shift, System};
    for (keys, expected) in [
        ("Enter", (vec![], Key::Enter)),
        ("ctrl+shift+T", (vec![Control, Shift], Key::Char('t'))),
        ("cmd++", (vec![System], Key::Char('+'))),
        ("+", (vec![], Key::Char('+'))),
        ("A", (vec![], Key::Char('A'))),
        ("alt+F4", (vec![Alt], Key::Function(4))),
        ("space", (vec![], Key::Char(' '))),
        ("é", (vec![], Key::Char('é'))),
    ] {
        assert_eq!(parse_keys(keys), Ok(expected), "{keys}");
    }
    for keys in ["", "ctrl+", "f13", "hyper+a", "abc"] {
        assert!(parse_keys(keys).is_err(), "{keys}");
    }
}

#[test]
fn a_name_means_the_closest_app() {
    let mut desktop = fake(app("Firefox"));
    let mut session = Session::default();
    go(&mut desktop, &mut session, json!({ "action": "open", "app": "calc" }), &[SCREEN, "Calculator"]).unwrap();
    go(&mut desktop, &mut session, json!({ "action": "open", "app": "note" }), &[SCREEN, "Notes"]).unwrap();
    assert_eq!(desktop.steps, ["open Calculator false", "open Notes true"]);
    assert_eq!(desktop.installed("code"), Some("Code Insiders".into()));
    assert!(matches!(go(&mut desktop, &mut session, json!({ "action": "open", "app": "Photoshop" }), &[SCREEN]), Err(Refusal::Error(_))));
}
