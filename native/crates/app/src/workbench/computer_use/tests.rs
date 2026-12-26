use std::path::Path;

use gpui::TestAppContext;
use serde_json::{Value, json};

use super::*;

#[gpui::test]
fn nothing_happens_while_the_setting_is_off(cx: &mut TestAppContext) {
    let app_root = Path::new(env!("VSCODE_SRC")).to_path_buf();
    let themes = exthost::scan::scan_extension(&app_root.join("extensions/theme-defaults"), true).unwrap();
    let theme = crate::theme::load_theme(&[themes], "Dark Modern").unwrap();
    let (workbench, cx) =
        cx.add_window_view(|_, cx| Workbench::new(theme, app_root.clone(), None, crate::languages::Languages::new(&[]), crate::default_settings(), crate::host_sync::HostSync::new(std::sync::mpsc::channel().0), cx));
    let asked = workbench.update_in(cx, |workbench, window, cx| workbench.use_computer(json!({ "action": "picture", "allow": ["*screen*"] }), window, cx));
    let Outcome::Ready(Ok(answer)) = asked else { panic!("answered at once") };
    assert!(answer["error"].as_str().unwrap().starts_with("Computer use is off."), "{answer}");
    cx.run_until_parked();
    assert!(cx.update(|_, cx| bars(cx).is_empty()));
    // A run that never used the computer ends too.
    let ended = workbench.update_in(cx, |workbench, window, cx| workbench.use_computer(json!({ "action": "end" }), window, cx));
    assert!(matches!(ended, Outcome::Ready(Ok(Value::Null))));
}
