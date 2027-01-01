// What only WebView2 itself can do: where a file lies, the microphone, a page that crashed,
// and the DevTools protocol, which also runs code in a page.
use crate::backend;
use serde_json::{json, Value};
use tauri::{Manager, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{take_pwstr, CallDevToolsProtocolMethodCompletedHandler, NavigationCompletedEventHandler, PermissionRequestedEventHandler, ProcessFailedEventHandler, WebMessageReceivedEventHandler};
use windows::core::{Interface, Result, HSTRING, PWSTR};

/// Where the files lie that a page sends along. A page can only send what a person gave it.
unsafe fn paths(args: &ICoreWebView2WebMessageReceivedEventArgs) -> Result<Vec<String>> {
    let files = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>()?.AdditionalObjects()?;
    let mut count = 0;
    files.Count(&mut count)?;
    (0..count)
        .map(|i| {
            let mut path = PWSTR::null();
            files.GetValueAtIndex(i)?.cast::<ICoreWebView2File>()?.Path(&mut path)?;
            Ok(take_pwstr(path))
        })
        .collect()
}

unsafe fn prepare(core: &ICoreWebView2, window: WebviewWindow) -> Result<()> {
    let settings = core.Settings()?;
    settings.SetAreDefaultContextMenusEnabled(false)?;
    if let Ok(settings) = settings.cast::<ICoreWebView2Settings3>() {
        settings.SetAreBrowserAcceleratorKeysEnabled(false)?; // F5 would load the page again
    }
    let mut token = 0;
    core.add_WebMessageReceived(
        &WebMessageReceivedEventHandler::create(Box::new(|page, args| {
            let (Some(page), Some(args)) = (page, args) else { return Ok(()) };
            let mut text = PWSTR::null();
            args.WebMessageAsJson(&mut text)?;
            let message: Value = serde_json::from_str(&take_pwstr(text)).unwrap_or_default();
            if let Some(id) = message["files"].as_u64() {
                let paths = Value::from(paths(&args).unwrap_or_default());
                page.ExecuteScript(&HSTRING::from(format!("__bloub.files({id}, {paths})")), None)?;
            }
            Ok(())
        })),
        &mut token,
    )?;
    // Tauri says nothing about `data:` pages, so this comes from here for all of them.
    let label = window.label().to_string();
    core.add_NavigationCompleted(
        &NavigationCompletedEventHandler::create(Box::new(move |page, _| {
            let Some(page) = page else { return Ok(()) };
            let mut url = PWSTR::null();
            page.Source(&mut url)?;
            backend::tell(json!({ "ev": "window", "win": label, "what": "loaded", "url": take_pwstr(url) }));
            Ok(())
        })),
        &mut token,
    )?;
    core.add_PermissionRequested(
        &PermissionRequestedEventHandler::create(Box::new(|_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            args.PermissionKind(&mut kind)?;
            // Only Bloub's own pages get into these windows. They may listen, and nothing else.
            args.SetState(if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE { COREWEBVIEW2_PERMISSION_STATE_ALLOW } else { COREWEBVIEW2_PERMISSION_STATE_DENY })
        })),
        &mut token,
    )?;
    core.add_ProcessFailed(
        &ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            args.ProcessFailedKind(&mut kind)?;
            let what = match kind {
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => "gone",
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => "unresponsive",
                COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => {
                    // Nothing can be loaded into this window any more. The backend makes a new one.
                    let _ = window.destroy();
                    return Ok(());
                }
                _ => return Ok(()),
            };
            backend::tell(json!({ "ev": "window", "win": window.label(), "what": what }));
            Ok(())
        })),
        &mut token,
    )
}

pub fn setup(window: &WebviewWindow) -> tauri::Result<()> {
    let own = window.clone();
    window.with_webview(move |view| unsafe {
        if let Err(error) = view.controller().CoreWebView2().and_then(|core| prepare(&core, own)) {
            eprintln!("[host] webview: {error}");
        }
    })
}

/// A page nobody sees draws nothing and lets its timers sleep.
pub fn visible(window: &WebviewWindow, on: bool) -> tauri::Result<()> {
    window.with_webview(move |view| {
        let _ = unsafe { view.controller().SetIsVisible(on) };
    })
}

/// One command of the DevTools protocol. The answer comes later.
pub fn devtools(app: &tauri::AppHandle, label: &str, message: &Value) -> std::result::Result<(), String> {
    let window = app.get_webview_window(label).ok_or_else(|| format!("devtools: no window {label}"))?;
    let id = message["id"].clone();
    let method = HSTRING::from(message["method"].as_str().unwrap_or_default());
    let params = HSTRING::from(message["params"].to_string());
    let call = move |view: tauri::webview::PlatformWebview| unsafe {
        let late = id.clone();
        let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, text| {
            let value = || serde_json::from_str(&text).unwrap_or_default();
            backend::answer(&late, result.map(|_| value()).map_err(|error| if text.is_empty() { error.to_string() } else { text.clone() }));
            Ok(())
        }));
        if let Err(error) = view.controller().CoreWebView2().and_then(|core| core.CallDevToolsProtocolMethod(&method, &params, &done)) {
            backend::answer(&id, Err(error.to_string()));
        }
    };
    window.with_webview(call).map_err(|error| error.to_string())
}
