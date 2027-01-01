// Creates and moves windows, and says what happens to them.
use crate::backend;
use serde_json::{json, Value};
use tauri::webview::{Color, NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

fn state(window: &WebviewWindow) -> tauri::Result<Value> {
    let at = window.outer_position()?;
    let size = window.inner_size()?;
    Ok(json!({
        "x": at.x, "y": at.y, "width": size.width, "height": size.height,
        "visible": window.is_visible()?, "minimized": window.is_minimized()?, "maximized": window.is_maximized()?,
        "focused": window.is_focused()?, "top": crate::native::is_topmost(window)
    }))
}

pub fn on_event(window: &WebviewWindow, event: &WindowEvent) {
    let what = match event {
        WindowEvent::Moved(_) => "move",
        WindowEvent::Resized(_) => "resize",
        WindowEvent::Focused(true) => "focus",
        WindowEvent::Focused(false) => "blur",
        WindowEvent::Destroyed => "closed",
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close(); // the backend may say no, and destroys the window if not
            "close"
        }
        _ => return,
    };
    let minimized = what == "resize" && window.is_minimized().unwrap_or(false);
    backend::tell(json!({ "ev": "window", "win": window.label(), "what": what, "minimized": minimized }));
}

fn number(value: &Value) -> i32 {
    value.as_f64().unwrap_or(0.0).round() as i32
}

fn flag(options: &Value, name: &str, otherwise: bool) -> bool {
    options[name].as_bool().unwrap_or(otherwise)
}

/// `#rrggbb`. Electron also knows `#aarrggbb`, which is only used for "nothing at all".
fn color(text: Option<&str>) -> Color {
    match text.and_then(|text| text.strip_prefix('#')).filter(|text| text.len() == 6).and_then(|text| u32::from_str_radix(text, 16).ok()) {
        Some(rgb) => Color((rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8, 255),
        None => Color(0, 0, 0, 0),
    }
}

fn create(app: &AppHandle, label: &str, message: &Value) -> Result<Value, String> {
    let options = &message["options"];
    let url = message["url"].as_str().unwrap_or("index.html");
    let page = match url.parse::<tauri::Url>() {
        Ok(url) => WebviewUrl::External(url),
        Err(_) => WebviewUrl::App(url.into()),
    };
    let name = label.to_string();
    let opened = label.to_string();
    let mut builder = WebviewWindowBuilder::new(app, label, page)
        .title("")
        .visible(false)
        .decorations(false)
        .transparent(flag(options, "transparent", false))
        .shadow(flag(options, "thickFrame", false))
        .resizable(flag(options, "resizable", true))
        .maximizable(flag(options, "maximizable", true))
        .minimizable(flag(options, "minimizable", true))
        .focusable(flag(options, "focusable", true))
        .focused(false)
        .always_on_top(flag(options, "alwaysOnTop", false))
        .skip_taskbar(flag(options, "skipTaskbar", false))
        .background_color(color(options["backgroundColor"].as_str()))
        // Bloub's pages take dropped files themselves.
        .disable_drag_drop_handler()
        .on_navigation(move |to| {
            // The backend opens every other address in the browser.
            let own = matches!(to.host_str(), Some("tauri.localhost")) || to.scheme() == "data" || to.scheme() == "about" || std::env::var("BLOUB_PET_DEV_URL").is_ok_and(|dev| !dev.is_empty() && to.as_str().starts_with(&dev));
            if !own {
                backend::tell(json!({ "ev": "navigate", "win": name, "url": to.as_str() }));
            }
            own
        })
        .on_new_window(move |to, _| {
            backend::tell(json!({ "ev": "open", "win": opened, "url": to.as_str() }));
            NewWindowResponse::Deny
        })
        .on_page_load(|window, load| {
            let what = match load.event() {
                PageLoadEvent::Started => "loading",
                PageLoadEvent::Finished => "loaded",
            };
            backend::tell(json!({ "ev": "window", "win": window.label(), "what": what, "url": load.url().as_str() }));
        });
    if let Some(script) = message["script"].as_str() {
        builder = builder.initialization_script(script);
    }
    if let Some(folder) = message["data"].as_str() {
        builder = builder.data_directory(folder.into());
    }
    if let Some(args) = message["args"].as_str() {
        builder = builder.additional_browser_args(args);
    }
    let window = builder.build().map_err(|error| error.to_string())?;
    crate::webview::setup(&window).map_err(|error| error.to_string())?;
    place(&window, message).map_err(|error| error.to_string())?;
    if let (Some(width), Some(height)) = (message["minWidth"].as_f64(), message["minHeight"].as_f64()) {
        window.set_min_size(Some(PhysicalSize::new(width, height))).map_err(|error| error.to_string())?;
    }
    Ok(Value::Null)
}

fn place(window: &WebviewWindow, message: &Value) -> tauri::Result<()> {
    if message["x"].is_number() {
        window.set_position(PhysicalPosition::new(number(&message["x"]), number(&message["y"])))?;
    }
    if message["width"].is_number() {
        window.set_size(PhysicalSize::new(number(&message["width"]).max(1) as u32, number(&message["height"]).max(1) as u32))?;
    }
    Ok(())
}

pub fn handle(app: &AppHandle, op: &str, message: &Value) -> Result<Value, String> {
    let label = message["win"].as_str().unwrap_or_default();
    if op == "window.create" {
        return create(app, label, message);
    }
    let window = app.get_webview_window(label).ok_or_else(|| format!("{op}: no window {label}"))?;
    let on = message["on"].as_bool().unwrap_or(true);
    let done = match op {
        "window.state" => return state(&window).map_err(|error| error.to_string()),
        "window.place" => place(&window, message),
        "window.show" => crate::webview::visible(&window, true).and_then(|_| window.show()),
        "window.hide" => window.hide().and_then(|_| if message["sleep"] == true { crate::webview::visible(&window, false) } else { Ok(()) }),
        "window.focus" => window.set_focus(),
        "window.front" => {
            crate::native::bring_to_front(&window);
            Ok(())
        }
        "window.minimize" => window.minimize(),
        "window.maximize" => if on { window.maximize() } else { window.unmaximize() },
        "window.restore" => window.unminimize(),
        "window.top" => window.set_always_on_top(on),
        "window.taskbar" => window.set_skip_taskbar(!on),
        "window.through" => window.set_ignore_cursor_events(on),
        "window.protect" => window.set_content_protected(on),
        "window.title" => window.set_title(message["text"].as_str().unwrap_or_default()),
        "window.destroy" => window.destroy(),
        "window.navigate" => match message["url"].as_str().unwrap_or_default().parse() {
            Ok(url) => window.navigate(url),
            Err(error) => return Err(format!("{op}: {error}")),
        },
        "window.reload" => window.reload(),
        // `text` is JSON in a string, so it can't break out of the call.
        "window.receive" => window.eval(format!("__bloub.receive({})", message["text"])),
        _ => return Err(format!("unknown: {op}")),
    };
    done.map(|_| Value::Null).map_err(|error| format!("{op} {label}: {error}"))
}
