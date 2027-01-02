// Bloub's windows without Electron. This program owns everything that belongs to Windows:
// windows, tray, shortcuts, dialogs. It starts the Node backend and does what that says.
// It knows nothing about Bloub itself, and it counts in real pixels only. See docs/TAURI.md.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backend;
mod native;
mod picture;
mod webview;
mod windows_ops;

use serde_json::{json, Value};
use tauri::{Manager, RunEvent, WebviewWindow};

/// Everything a page has to say goes through here. The backend decides what it may do.
#[tauri::command]
fn page(window: WebviewWindow, text: String) {
    backend::tell(json!({ "ev": "page", "win": window.label(), "text": text }));
}

fn main() {
    native::say_who_we_are();
    if native::needs_webview() {
        return;
    }
    let app = tauri::Builder::default()
        // Has to be the first one: a second Bloub ends here and wakes the one that runs.
        .plugin(tauri_plugin_single_instance::init(|_app, _args, _dir| {
            backend::tell(json!({ "ev": "second-instance" }));
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|_app, shortcut, event| {
                    if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        backend::tell(json!({ "ev": "shortcut", "id": shortcut.id() }));
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![page])
        .setup(|app| {
            native::watch_lock();
            backend::start(app.handle().clone())?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Bloub could not start");

    app.run(|app, event| match event {
        // Without a window the backend still decides when Bloub ends.
        RunEvent::ExitRequested { api, code: None, .. } => api.prevent_exit(),
        RunEvent::Exit => backend::stop(),
        RunEvent::WindowEvent { label, event, .. } => {
            if let Some(window) = app.get_webview_window(&label) {
                windows_ops::on_event(&window, &event);
            } else if matches!(event, tauri::WindowEvent::Destroyed) {
                backend::tell(json!({ "ev": "window", "win": label, "what": "closed" }));
            }
        }
        _ => {}
    });
}

/// One message from the backend. `Ok(None)`: the answer comes later, from somewhere else.
pub fn handle(app: &tauri::AppHandle, message: &Value) -> Result<Option<Value>, String> {
    let op = message["op"].as_str().unwrap_or_default();
    if op == "window.devtools" {
        return webview::devtools(app, message["win"].as_str().unwrap_or_default(), message).map(|_| None);
    }
    if op.starts_with("window.") {
        return windows_ops::handle(app, op, message).map(Some);
    }
    native::handle(app, op, message)
}
