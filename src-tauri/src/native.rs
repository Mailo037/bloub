// Everything of Windows that is not a window: screens, mouse, shortcuts, tray, dialogs, secrets.
use crate::backend;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FilePath};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};
use windows::core::{w, HSTRING, PCWSTR};
use windows::Win32::Foundation::{LocalFree, ERROR_FILE_NOT_FOUND, HLOCAL, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Registry::{RegDeleteKeyValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ};
use windows::Win32::System::RemoteDesktop::{WTSRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION};
use windows::Win32::UI::Shell::{SetCurrentProcessExplicitAppUserModelID, ShellExecuteW};
use windows::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, GetWindowLongPtrW, RegisterClassW, SetWindowPos, SystemParametersInfoW, GWL_EXSTYLE, HWND_MESSAGE, HWND_TOP, HWND_TOPMOST, MSG,
    SPI_GETCLIENTAREAANIMATION, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_SHOWNORMAL, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, WINDOW_EX_STYLE, WINDOW_STYLE, WM_WTSSESSION_CHANGE, WNDCLASSW, WS_EX_TOPMOST,
    MessageBoxW, IDOK, MB_ICONINFORMATION, MB_OKCANCEL,
    ASFW_ANY, WTS_SESSION_LOCK, WTS_SESSION_UNLOCK,
};

pub fn is_topmost(window: &WebviewWindow) -> bool {
    let Ok(handle) = window.hwnd() else { return false };
    unsafe { GetWindowLongPtrW(HWND(handle.0 as _), GWL_EXSTYLE) as u32 & WS_EX_TOPMOST.0 != 0 }
}

/// In front of the others of its kind, without taking the focus.
pub fn bring_to_front(window: &WebviewWindow) {
    let after = if is_topmost(window) { HWND_TOPMOST } else { HWND_TOP };
    if let Ok(handle) = window.hwnd() {
        let _ = unsafe { SetWindowPos(HWND(handle.0 as _), Some(after), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE) };
    }
}

fn animations() -> bool {
    let mut on = windows::core::BOOL(1);
    let _ = unsafe { SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, Some(&mut on as *mut _ as _), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0)) };
    on.as_bool()
}

/// Windows encrypts for the person who is signed in. Nobody else on this PC can read it.
fn secret(data: &[u8], protect: bool) -> Result<Vec<u8>, String> {
    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        if protect {
            CryptProtectData(&input, PCWSTR::null(), None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        } else {
            CryptUnprotectData(&input, None, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        }
        .map_err(|error| error.to_string())?;
        let result = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(output.pbData as _)));
        Ok(result)
    }
}

/// Opens an address, a file or a folder with the program for it. The backend checks what it is first.
fn open(target: &str, args: &str) -> Result<(), String> {
    let result = unsafe { ShellExecuteW(None, w!("open"), &HSTRING::from(target), &HSTRING::from(args), PCWSTR::null(), SW_SHOWNORMAL) };
    if result.0 as usize > 32 { Ok(()) } else { Err(format!("Windows could not open it ({})", result.0 as usize)) }
}

/// Windows 11 has WebView2. On an older PC it can be missing, and then there would be no window to say so.
pub fn needs_webview() -> bool {
    if tauri::webview_version().is_ok() {
        return false;
    }
    let text = w!("Bloub needs Microsoft Edge WebView2. It is free and made by Microsoft.\n\nOpen the download page now? Start Bloub again when it is installed.");
    if unsafe { MessageBoxW(None, text, w!("Bloub"), MB_OKCANCEL | MB_ICONINFORMATION) } == IDOK {
        let _ = open("https://go.microsoft.com/fwlink/p/?LinkId=2124703", "");
    }
    true
}

/// The name Windows knows Bloub by. The installer gives it to the shortcuts, so the taskbar keeps them together.
const APP_ID: PCWSTR = w!("com.bloub.pet");

pub fn say_who_we_are() {
    let _ = unsafe { SetCurrentProcessExplicitAppUserModelID(APP_ID) };
}

/// What Windows starts when this person signs in. The versions with Electron used the same entry.
fn autostart(on: bool) -> Result<(), String> {
    let (key, name) = (w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run"), APP_ID);
    let result = if on {
        // The portable Bloub runs from a folder that is gone afterwards. This is the file people have.
        let exe = match std::env::var_os("PORTABLE_EXECUTABLE_FILE") {
            Some(file) => file.into(),
            None => std::env::current_exe().map_err(|error| error.to_string())?,
        };
        let command = HSTRING::from(format!("\"{}\" --autostart", exe.display()));
        unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, key, name, REG_SZ.0, Some(command.as_ptr() as _), (command.len() as u32 + 1) * 2) }
    } else {
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key, name) }
    };
    if on || result != ERROR_FILE_NOT_FOUND { result.ok().map_err(|error| error.to_string()) } else { Ok(()) }
}

unsafe extern "system" fn lock_changed(window: HWND, message: u32, what: WPARAM, more: LPARAM) -> LRESULT {
    if message == WM_WTSSESSION_CHANGE && matches!(what.0 as u32, WTS_SESSION_LOCK | WTS_SESSION_UNLOCK) {
        backend::tell(json!({ "ev": "lock", "on": what.0 as u32 == WTS_SESSION_LOCK }));
    }
    DefWindowProcW(window, message, what, more)
}

/// Windows tells only windows when the PC is locked, so this is one that nobody sees.
pub fn watch_lock() {
    std::thread::spawn(|| unsafe {
        let listen = || -> windows::core::Result<()> {
            let class = WNDCLASSW { lpfnWndProc: Some(lock_changed), hInstance: GetModuleHandleW(None)?.into(), lpszClassName: w!("BloubLock"), ..Default::default() };
            RegisterClassW(&class);
            let window = CreateWindowExW(WINDOW_EX_STYLE(0), class.lpszClassName, w!(""), WINDOW_STYLE(0), 0, 0, 0, 0, Some(HWND_MESSAGE), None, Some(class.hInstance), None)?;
            WTSRegisterSessionNotification(window, NOTIFY_FOR_THIS_SESSION)?;
            let mut message = MSG::default();
            while GetMessageW(&mut message, None, 0, 0).as_bool() {
                DispatchMessageW(&message);
            }
            Ok(())
        };
        if let Err(error) = listen() {
            eprintln!("[host] lock: {error}");
        }
    });
}

fn monitors(app: &AppHandle) -> tauri::Result<Value> {
    let primary = app.primary_monitor()?.map(|monitor| *monitor.position());
    let rect = |x: i32, y: i32, width: u32, height: u32| json!({ "x": x, "y": y, "width": width, "height": height });
    Ok(app
        .available_monitors()?
        .iter()
        .map(|monitor| {
            let (at, size, work) = (monitor.position(), monitor.size(), monitor.work_area());
            json!({
                "name": monitor.name(), "scale": monitor.scale_factor(), "primary": primary == Some(*at),
                "px": rect(at.x, at.y, size.width, size.height),
                "work": rect(work.position.x, work.position.y, work.size.width, work.size.height)
            })
        })
        .collect())
}

fn menu(app: &AppHandle, items: &Value) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    for item in items.as_array().into_iter().flatten() {
        let id = item["id"].as_str().unwrap_or_default();
        let label = item["label"].as_str().unwrap_or_default();
        let enabled = item["enabled"].as_bool().unwrap_or(true);
        match item["type"].as_str() {
            Some("separator") => menu.append(&PredefinedMenuItem::separator(app)?)?,
            Some("checkbox") => menu.append(&CheckMenuItem::with_id(app, id, label, enabled, item["checked"].as_bool().unwrap_or(false), None::<&str>)?)?,
            _ => menu.append(&MenuItem::with_id(app, id, label, enabled, None::<&str>)?)?,
        }
    }
    Ok(menu)
}

fn tray(app: &AppHandle, message: &Value) -> tauri::Result<()> {
    let menu = menu(app, &message["items"])?;
    if let Some(tray) = app.tray_by_id("bloub") {
        return tray.set_menu(Some(menu));
    }
    let mut tray = TrayIconBuilder::with_id("bloub")
        .tooltip(message["tooltip"].as_str().unwrap_or("Bloub"))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|_app, event| backend::tell(json!({ "ev": "menu", "id": event.id().as_ref() })))
        .on_tray_icon_event(|_tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                backend::tell(json!({ "ev": "tray" }));
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app).map(|_| ())
}

/// Dialogs wait for a person, so their answer comes later and everything else goes on.
fn dialog(app: &AppHandle, op: &str, message: &Value) {
    let id = message["id"].clone();
    let title = message["title"].as_str().unwrap_or("Bloub");
    let paths = |files: Vec<FilePath>| Value::from(files.into_iter().map(|file| file.to_string()).collect::<Vec<_>>());
    if op == "dialog.message" {
        let text = message["text"].as_str().unwrap_or_default();
        return app.dialog().message(text).title(title).show(move |_| backend::answer(&id, Ok(Value::Null)));
    }
    let mut files = app.dialog().file().set_title(title);
    if let Some(name) = message["name"].as_str() {
        files = files.set_file_name(name);
    }
    for filter in message["filters"].as_array().into_iter().flatten() {
        let endings: Vec<&str> = filter["extensions"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        files = files.add_filter(filter["name"].as_str().unwrap_or_default(), &endings);
    }
    let many = move |picked: Option<Vec<FilePath>>| backend::answer(&id, Ok(paths(picked.unwrap_or_default())));
    match op {
        "dialog.save" => files.save_file(move |file| many(file.map(|file| vec![file]))),
        "dialog.folders" => files.pick_folders(many),
        _ => files.pick_files(many),
    }
}

pub fn handle(app: &AppHandle, op: &str, message: &Value) -> Result<Option<Value>, String> {
    let text = message["text"].as_str().unwrap_or_default();
    let said = |error: tauri::Error| error.to_string();
    let value = match op {
        "monitors" => monitors(app).map_err(said)?,
        "cursor" => app.cursor_position().map(|at| json!([at.x, at.y])).map_err(said)?,
        "animations" => animations().into(),
        "shortcut.add" => {
            let shortcut: Shortcut = text.parse().map_err(|error| format!("{error}"))?;
            app.global_shortcut().register(shortcut).map_err(|error| error.to_string())?;
            shortcut.id().into()
        }
        "shortcut.remove" => {
            let shortcut: Shortcut = text.parse().map_err(|error| format!("{error}"))?;
            app.global_shortcut().unregister(shortcut).map_err(|error| error.to_string())?;
            Value::Null
        }
        "tray" => tray(app, message).map(|_| Value::Null).map_err(said)?,
        "clipboard" => arboard::Clipboard::new().and_then(|mut clipboard| clipboard.set_text(text)).map(|_| Value::Null).map_err(|error| error.to_string())?,
        "open" => open(text, message["args"].as_str().unwrap_or_default()).map(|_| Value::Null)?,
        "secret" => {
            let data = STANDARD.decode(text).map_err(|error| error.to_string())?;
            STANDARD.encode(secret(&data, message["protect"].as_bool().unwrap_or(false))?).into()
        }
        "front" => {
            let _ = unsafe { AllowSetForegroundWindow(ASFW_ANY) }; // fails while another program is in front
            Value::Null
        }
        "autostart" => autostart(message["on"].as_bool().unwrap_or(false)).map(|_| Value::Null)?,
        "exit" if message["again"] == true => {
            app.request_restart();
            Value::Null
        }
        "exit" => {
            app.exit(message["code"].as_i64().unwrap_or(0) as i32);
            Value::Null
        }
        // A picture takes a moment, and the next message should not wait for it.
        _ if op.starts_with("picture.") => {
            let (app, op, message) = (app.clone(), op.to_string(), message.clone());
            std::thread::spawn(move || backend::answer(&message["id"], crate::picture::handle(&app, &op, &message)));
            return Ok(None);
        }
        _ if op.starts_with("dialog.") => {
            dialog(app, op, message);
            return Ok(None);
        }
        _ => return Err(format!("unknown: {op}")),
    };
    Ok(Some(value))
}
