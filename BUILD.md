# BUILD.md

Setup, commands, tests and releases. What the app does is in [README.md](README.md),
how it looks in [DESIGN.md](DESIGN.md).

## Setup

Node 22 and pnpm 10.

```bash
pnpm install
pnpm run dev        # Vite dev server and Electron together
```

## Commands

| Command | Does |
|---|---|
| `pnpm run dev` | app with live reload |
| `pnpm run start` | build once, then start the app |
| `pnpm run build` | renderer build into `dist-renderer/` |
| `pnpm exec tsc --noEmit -p .` | type check |
| `pnpm run pack` | the finished app as a folder, `release/app`. Needs Windows and Rust |
| `pnpm run dist` | installer, portable exe and zip in `release/` |
| `pnpm run website:dev`, `website:build`, `website:preview` | landing page |

## Structure

| Path | Holds |
|---|---|
| `electron/` | main process, preload, chat agent and tools, activity recall |
| `src-tauri/` | the program around it that people get, see [docs/TAURI.md](docs/TAURI.md) |
| `electron/computer/` | using mouse, keyboard and windows, see [docs/COMPUTER.md](docs/COMPUTER.md) |
| `src/` | the windows: pet (`index.html`), chat (`chat.html`), settings (`settings.html`), introduction (`onboarding.html`), the bar while Bloub uses the PC (`control.html`) |
| `src/ui/` | design tokens and shared components |
| `vendor/bot/` | avatar engine, shapes, colours, animations |
| `website/` | landing page |
| `tools/` | tests and helper scripts |

## Tests

Each test is one file and exits with an error code when it fails.

Plain Node:

```bash
node tools/test-animations.cjs            # every avatar state and every change between two: no jumps, no standstill
node tools/test-turns.cjs                 # stopping, queuing and restarting an answer
node tools/test-persistent-chats.cjs
node tools/test-opencode.cjs              # opencode with a fake program: models, streaming, tools, rights
node tools/test-live-voice.cjs
node tools/test-backend-credentials.cjs
node tools/test-transcription.cjs        # speech to text over the internet: Groq, OpenAI, own server
node tools/test-speech.cjs               # speech to text on this PC, with a stand-in for the model
node tools/test-recall-pause.cjs          # nothing is recorded while it is off or paused
node tools/test-tauri-backend.cjs        # the Tauri side: screens, messages, the stand-in for Electron
node tools/run-tauri.cjs test-tauri-app  # the built program, on Windows. Runs the Electron tests too
node tools/test-recall-index.cjs          # the search index of the activity
node tools/test-search-stop.cjs           # a long file search can be stopped
node tools/test-chat-tools.cjs            # expects Windows paths
node tools/test-computer.cjs              # using the PC: rules, steps, questions, Stop. Mouse and windows are replaced
node tools/test-computer-host.cjs         # the helper with real windows, only on Windows
```

Electron, after `pnpm run build`:

```bash
pnpm exec electron tools/test-ui-motion.cjs        # fades and right-click menus
pnpm exec electron tools/test-chat-experience.cjs
pnpm exec electron tools/test-chat-activity.cjs
pnpm exec electron tools/test-chat-scroll.cjs      # the chat follows its end until someone goes up
pnpm exec electron tools/test-pet-controls.cjs     # the bar under Bloub, every state
pnpm exec electron tools/test-pet-toolbar.cjs      # opens the chat window, chat composer
pnpm exec electron tools/test-dictation.cjs        # microphone to message in the whole app, stand-in for the model
pnpm exec electron tools/test-chat-list.cjs        # chat list: mouse, search, names, working time
pnpm exec electron tools/test-model-selector.cjs   # model and thinking: mouse, keyboard, small window
pnpm exec electron tools/test-pet-composer-repro.cjs
pnpm exec electron tools/test-onboarding.cjs       # first start, every step of the introduction, the jumps
pnpm exec electron tools/test-check-in.cjs         # check-ins, drawings and dropped drives across the windows
pnpm exec electron tools/test-settings-layout.cjs      # plain texts, nothing cut off, no lines
pnpm exec electron tools/test-settings-search.cjs      # every setting can be found
pnpm exec electron tools/test-settings-controls.cjs    # shortcuts, speech models, folders, recordings
pnpm exec electron tools/test-settings-sidebar.cjs
pnpm exec electron tools/test-settings-credentials.cjs   # needs the system's encryption
pnpm exec electron tools/test-computer-bar.cjs        # the bar while Bloub uses the PC
pnpm exec electron tools/test-computer-app.cjs        # the whole app moves the real mouse, only on Windows
```

Against a running app (`pnpm exec electron . --remote-debugging-port=9222`):

```bash
node tools/test-drag-smoothing.cjs
node tools/test-pet-recovery.cjs
```

`.github/workflows/computer.yml` runs the four `test-computer` files on real Windows.

With a real speech model (several hundred MB to download) and a recording of your own, mono
WAV with 16 kHz:

```bash
pnpm exec electron tools/test-speech-model.cjs speech.wav "the words in it"
```

On Linux without a display, put `xvfb-run -a` in front of the Electron tests.

## Speech to text

`electron/speech/index.cjs` decides who turns a recording into text. "On this PC" uses
[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) and never falls back to the internet.

| Model | For | Download |
|---|---|---|
| Parakeet Ultra 0.6B, INT8 | recommended, 25 European languages | 671 MB |
| Whisper small, INT8 | about 100 languages, makes more mistakes | 375 MB |

- `models.cjs` is the list of models. Every file has a fixed revision, size and checksum.
- `store.cjs` downloads them to `speech-models/` in the user data folder and goes on after a break.
- `worker.cjs` holds the model in its own process. `engine.cjs` starts it when somebody talks and
  ends it after five quiet minutes, because the whole model stays in memory.
- `decode.cjs` lets the window that recorded turn its WebM into samples, so no ffmpeg is needed.

The engine is a native module for Node.
Groq, OpenAI and a Whisper server of your own are in `electron/chat/transcription.cjs`.

## Release

1. Raise `version` in `package.json` on `main`.
2. Start the workflow "Release" on GitHub with the release notes. It builds everything on Windows,
   starts each download, updates an installed Bloub from the app (`tools/test-release.cjs`), and
   then publishes at once. Everybody gets the update from then on. If a test fails, nothing goes out.

By hand it has to be Windows (x64) with Rust, because pnpm only installs the speech engine for the system it runs on.

`pnpm run dist` writes to `release/`:

- `Bloub Pet Setup <version>.exe`: installer
- `Bloub Pet <version>.exe`: portable
- `Bloub Pet-<version>-win.zip`: portable zip

## Website

The landing page is live at https://mailo037.github.io/bloub/.
`.github/workflows/website.yml` builds it and publishes it to the `gh-pages`
branch. Version and download links come from the latest GitHub release. The rules
for changing it are in [AGENTS.md](AGENTS.md).
