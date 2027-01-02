# AGENTS.md

Notes for AI coding agents working in this repo.

- [BUILD.md](BUILD.md): setup, commands, tests, releases.
- [DESIGN.md](DESIGN.md): design language, tokens, motion and every exception. Read it before you touch a screen.
- [docs/ICONS.md](docs/ICONS.md): how icons are drawn.
- [docs/COMPUTER.md](docs/COMPUTER.md): how Bloub uses mouse, keyboard and windows.
- [docs/TAURI.md](docs/TAURI.md): how Bloub runs in Tauri without Electron, and what a change to `electron/` has to keep in mind.
- `README.md` describes the product only. Technical details go into `BUILD.md`.

## Ground rules

- **Stack**: Tauri around a Node main process written for Electron, with plain TypeScript and CSS, built by Vite. No UI framework, no new UI dependency.
- **Language**: UI text, code, comments, commits and docs in English. Older German or French comments may stay until you change that code.
- **Tokens only**: colours, radii, durations and fonts come from `src/ui/theme.css`. Never write a raw value in a component.
- **Shared components first**: use `src/ui/kit.ts`, `src/ui/context-menu.ts` and `src/ui/icons.ts`. Do not build a second select, menu or dialog.
- **Nothing pops**: show and hide with the `hidden` class, remove with `leave(el)`. See "Motion" in `DESIGN.md`.
- **Soft scroll edges**: whatever scrolls fades at its edges. Add it to the list in `src/ui/chrome.css`.
- **Risky is red**: what deletes, costs money or allows a lot is red with an exclamation mark, see "Risky" in `DESIGN.md`.
- **Right-click menus**: a new row, card or message gets one through `attachMenu()`.
- **Settings**: one row per setting in `src/settings.html`, saved through `updateConfig`, plain words, search words in English and German in `data-search`. See "Settings" in `DESIGN.md`.
- **Soft corners, no outlines**: `--control` for buttons and fields, `--radius` for surfaces, `--radius-sm` for what is inside them, `--round` only for real circles and thin tracks, no borders.
- **Before you finish**: type check, `pnpm run build`, the tests that cover your change, and a look at the real screens.

### Adding an animation

1. Add the id, a `StateDef` and its most readable frame to `vendor/bot/states-extra.ts`. The rules for poses are at the top of the file.
2. If the AI may play it, add it to `ANIMATIONS` in `electron/chat/tools.cjs`.
3. If Bloub should play it on its own, add a trigger in `src/pet.ts` and a row to the table in `DESIGN.md`.
4. Run `node tools/test-animations.cjs`. The landing page lists the move by itself.

### Changing how Bloub uses the PC

Read [docs/COMPUTER.md](docs/COMPUTER.md) first. Rules about what Bloub never does and what it
asks for belong into `electron/computer/guard.cjs`, never into a prompt alone.

## Landing page

The repo also contains the product landing page in `website/` (Vite + TypeScript,
no framework). It is built from the app's own styles and code, and copies several
screens on purpose:

| Landing section | Mirrors |
|---|---|
| Hero / Customize (live Bloub, shapes, colors, moves) | `vendor/bot/*` (engine, `skins.ts`, `states-extra.ts`), `src/shared.ts` (`makeBotSvg`, labels), `src/pet.ts` (gaze rule) |
| Desktop demo (pet, edit button, bar, context menu) | `src/index.html`, `src/style.css`, `src/chat.ts` |
| Chat window showcase | `src/chat.html`, `src/chat.css` |
| Models | `electron/chat/provider.cjs`, `electron/chat/protocols/*`, `electron/chat/opencode/` |
| Agent tools | `electron/chat/tools.cjs` |
| Agent tools, the bar while Bloub uses the PC | `src/control.html`, `src/control.css` |
| Menu | `src/ui/chrome.css` |
| Switches, buttons | `src/ui/kit.css` |
| Colors, radii, durations, fonts | imported from `src/ui/theme.css`, nothing to copy |

Files: `website/index.html` (markup), `website/style.css` (all styles),
`website/main.ts` (avatars, demos, live release), `website/release.ts` (GitHub
release fetch, shared by the page and the build).

```bash
pnpm run website:dev      # dev server
pnpm run website:build    # builds to website/dist
pnpm run website:preview  # serves the build
```

### Release data is never hardcoded

Don't edit the version number, release date or download links by hand. The page
loads the latest GitHub release (`/repos/Mailo037/bloub/releases/latest`) every
time it is opened (cached for 10 minutes per browser). The build also writes the
latest release into the HTML, so the page is right without JS too. The workflow
`.github/workflows/website.yml` rebuilds on every published release.

### Hosting

GitHub Pages serves the `gh-pages` branch at https://mailo037.github.io/bloub/.
That branch is build output only: the workflow overwrites it on every push to
`main` that touches the site and on every release. Don't commit to it by hand.
Shape and color counts come from `vendor/bot/skins.ts` at runtime, the list of moves from
`vendor/bot/states-extra.ts`.

### When you make a big UI change

If your change visibly alters any of the files above (new layout, new colors or
radii, renamed or new sections in chat/dock/menu, new shapes or colors in
`skins.ts`, new agent tools or providers):

1. Update the matching section of the landing page in the same change so it
   still matches the app.
2. Update its copy too if a feature was added, removed or renamed (providers,
   agent tools, release artifacts).
3. Run `pnpm run website:build` and check the page in a browser.
4. Open a pull request for the landing page update. Don't push straight to
   `main`. In the PR description, say which app change it follows and add a
   before/after screenshot of the affected section.

Small fixes (spacing tweaks, bug fixes, internal refactors with no visible
change) don't need a landing page update.
