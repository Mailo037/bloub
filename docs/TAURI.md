# Moving from Electron to Tauri

Since 1.5.0 Bloub ships without Electron. Both still run from the same source: what people get is the
Tauri version, and Electron stays for work on a system other than Windows and for the tests.

## How it works

```
page ── window.bloubPet ── electron/preload.cjs        the same bridge in both versions
  │
  ├─ Electron:  ipcRenderer ── electron/main.cjs ── Electron
  │
  └─ Tauri:     backend/page.js ── src-tauri (Rust) ── Node ── backend/electron.cjs ── electron/main.cjs
```

`src-tauri` is a small Rust program that owns what belongs to Windows: windows, tray, shortcuts,
dialogs, encryption. It knows nothing about Bloub. It starts Node with `backend/start.cjs`, which
runs the normal `electron/main.cjs`. Where that asks for `electron` it gets `backend/electron.cjs`,
which passes each call on to the Rust program.

So nothing has to be rewritten at once. A piece moves from Node to Rust when that is worth it, and
the stand-in gets shorter each time.

| File | Job |
|---|---|
| `src-tauri/src/main.rs` | start, messages from pages |
| `src-tauri/src/backend.rs` | the Node process, one JSON message per line on stdin and stdout |
| `src-tauri/src/windows_ops.rs` | creates, moves and watches windows |
| `src-tauri/src/native.rs` | screens, mouse, shortcuts, tray, dialogs, encryption, start with Windows, lock |
| `src-tauri/src/webview.rs` | what only WebView2 can do: places of files, microphone, crashes, DevTools |
| `src-tauri/src/picture.rs` | pictures of the screens, JPEG and PNG |
| `src-tauri/backend/electron.cjs` | the part of Electron that Bloub uses |
| `src-tauri/backend/host.cjs` | the other end of the line to Rust |
| `src-tauri/backend/displays.cjs` | real pixels (Tauri) to scaled ones (Electron) and back |
| `src-tauri/backend/pictures.cjs`, `input.cjs` | `nativeImage` and `desktopCapturer`, and the input events of tests |
| `src-tauri/backend/page.js`, `wire.js` | give `preload.cjs` what it needs inside a page |

Rules that keep this simple:

- Rust counts in real pixels, Node in Electron's scaled ones. Only `displays.cjs` converts.
- Rust never waits for Node. Node may wait for Rust, because Electron answers many calls on the spot.
- stdout of the backend is the line to Rust. `start.cjs` sends every `console.log` to stderr.
- A new use of Electron in `main.cjs` needs its counterpart in `backend/electron.cjs`.
  `node tools/test-tauri-backend.cjs` fails if one is missing.

## Run it

You need Rust, Node in the `PATH`, and a linker: either the Visual Studio C++ build tools, or MinGW
with the Rust toolchain `stable-x86_64-pc-windows-gnu`. WebView2 is part of Windows 11.

```bash
pnpm run build
cargo run --manifest-path src-tauri/Cargo.toml
# with MinGW:
cargo +stable-x86_64-pc-windows-gnu run --manifest-path src-tauri/Cargo.toml
```

It uses the data of the installed Bloub, `%APPDATA%\bloub-pet`. `BLOUB_USER_DATA` picks another folder.

The first build is slow and fills several gigabytes in `src-tauri/target`. On a small PC let GitHub
build it instead.

Keys are stored the way Electron does it (`Local State` and DPAPI), so this version reads the keys
of an older Bloub. Nobody has to enter them again.

## Phases

1. **Shell** (done): all windows, tray, shortcuts, dialogs and keys work with the old backend.
2. **The same as before** (done): every test below passes in both versions, on a real Windows.
3. **Packaging** (done): `tools/pack.cjs` makes a folder with Node inside, `electron-builder` only the
   installer, the portable file and the zip out of it.
4. **Switch** (done with 1.5.0): same name, same id and same data folder as before, so the installer goes
   over an Electron version and its own update finds it. Still to go: Electron in development, and the stand-in.
5. **Less Node**: move pieces to Rust where it saves memory or start time. Candidates are
   the cursor watch, screen pictures, `computer/Host.cs` and speech (`sherpa-onnx` has a Rust API).

## How the harder parts are done

| What | Electron | Here |
|---|---|---|
| Pictures of the screen | `desktopCapturer`, `nativeImage` | GDI in `picture.rs`. Protected windows stay out, as before |
| Where a dropped or pasted file lies | `webUtils.getPathForFile` | the page sends the file to the host, which asks WebView2. `page.js` holds the drop back until then |
| Microphone | permission handler | `webview.rs` allows it, and nothing else |
| Start with Windows | `setLoginItemSettings` | the same entry in the registry. The portable Bloub enters the file people have, not where it unpacks |
| A locked PC | `powerMonitor` | a hidden window that hears session messages |
| A page that crashed | `render-process-gone` | `ProcessFailed` of WebView2 |
| Code in a page, input in tests, pictures of a page | `webContents` | the DevTools protocol, without an open port |

Updates work as before: `electron/main.cjs` loads the installer of the newest release and starts it. So its
name has to contain `Setup`, and `appId` and `productName` in `package.json` must never change.

## Tests

`node tools/run-tauri.cjs <tests>` runs tests inside the built program, on Windows. `BLOUB_MAIN` tells
`start.cjs` to run a test in place of the main process, and the test starts that one itself. That is how
tests for Electron work here unchanged. `test-tauri-app` covers what only this version does.

GitHub builds the downloads with every change (`.github/workflows/tauri.yml`) and runs
`tools/test-release.cjs`: it starts them, and updates from 1.3.1 and from the new version inside the app.
All the other tests run when somebody starts the workflow by hand.

## What we get, and what not

- The download and the installed app get smaller, because Chromium is no longer inside.
- As long as Node is needed it has to be shipped too. The big saving comes with phase 5, not with the switch.
- Memory: pages still run in Chromium (WebView2), so a window costs about the same. What goes away is
  Electron's main process. Measure before promising anything.
- WebView2 updates itself with Windows. Bloub can no longer rely on one fixed version.
