// The Node process with all of Bloub's logic. One JSON message per line, both ways.
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex, OnceLock};

static OUT: OnceLock<Mutex<mpsc::Sender<String>>> = OnceLock::new();
static CHILD: Mutex<Option<Child>> = Mutex::new(None);

/// Never waits, so it is safe on the main thread: writing happens on its own one.
pub fn tell(message: Value) {
    if let Some(out) = OUT.get() {
        let _ = out.lock().unwrap().send(message.to_string());
    }
}

pub fn answer(id: &Value, result: Result<Value, String>) {
    if id.is_null() {
        if let Err(error) = result {
            eprintln!("[host] {error}");
        }
        return;
    }
    // `re` comes first on purpose: the backend recognises its answer by the start of the line.
    let line = match result {
        Ok(value) => format!("{{\"re\":{id},\"value\":{value}}}"),
        Err(error) => format!("{{\"re\":{id},\"error\":{}}}", Value::from(error)),
    };
    if let Some(out) = OUT.get() {
        let _ = out.lock().unwrap().send(line);
    }
}

/// What lies next to the program in a packed Bloub.
fn beside(name: &str) -> Option<PathBuf> {
    std::env::current_exe().ok()?.parent().map(|folder| folder.join(name)).filter(|path| path.exists())
}

fn root() -> PathBuf {
    std::env::var_os("BLOUB_ROOT").map(PathBuf::from).or_else(|| beside("app")).unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(".."))
}

pub fn start(app: tauri::AppHandle) -> std::io::Result<()> {
    let root = root();
    let mut command = Command::new(std::env::var_os("BLOUB_NODE").or_else(|| beside("node.exe").map(Into::into)).unwrap_or_else(|| "node".into()));
    command
        .arg(root.join("src-tauri/backend/start.cjs"))
        .args(std::env::args_os().skip(1))
        .current_dir(&root)
        .env("BLOUB_ROOT", &root)
        .env("BLOUB_HOST_PID", std::process::id().to_string())
        .env("BLOUB_HOST_VERSIONS", json!({ "tauri": tauri::VERSION, "webview": tauri::webview_version().unwrap_or_default() }).to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // no console window
    }
    let mut child = command.spawn()?;
    let mut stdin = child.stdin.take().expect("stdin");
    let stdout = child.stdout.take().expect("stdout");
    *CHILD.lock().unwrap() = Some(child);

    let (sender, lines) = mpsc::channel::<String>();
    let _ = OUT.set(Mutex::new(sender));
    std::thread::spawn(move || {
        for line in lines {
            if stdin.write_all(line.as_bytes()).and_then(|_| stdin.write_all(b"\n")).is_err() {
                break;
            }
        }
    });

    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            let message: Value = match serde_json::from_str(&line) {
                Ok(message) => message,
                Err(error) => {
                    eprintln!("[host] not a message: {error}");
                    continue;
                }
            };
            match crate::handle(&app, &message) {
                Ok(Some(value)) => answer(&message["id"], Ok(value)),
                Ok(None) => {}
                Err(error) => answer(&message["id"], Err(error)),
            }
        }
        // Without its backend Bloub is an empty shell.
        app.exit(1);
    });
    Ok(())
}

pub fn stop() {
    if let Some(mut child) = CHILD.lock().unwrap().take() {
        let _ = child.kill();
        let _ = child.wait();
    }
}
