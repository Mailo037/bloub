# Icons

One line style everywhere, so the icons look like they come from one hand.

- 24 x 24 grid, centred, `viewBox="0 0 24 24"`.
- Stroke 1.8, round caps, round joins, `currentColor`, no fill.
- Small solid parts (dots, the microphone body) may be filled.
- Sizes: 14 px in dense rows, 16 px in menus and buttons, 18 px in toolbars.
- Never text glyphs such as ✕ or ▾ and never emoji.
- Decorative icons get `aria-hidden="true"`; the button carries the label.

Icons built in code come from `uiIcon(name)` in `src/ui/icons.ts`. Add a new one to
its `PATHS` table. `chrome.css` sets the stroke for inline icons in the HTML files.
An icon that changes state uses `iconSwap(first, second)`, or `iconStack(names)` for
more than two.

The app, tray and website icon all come from `electron/assets`, made by
`tools/make-icon.mjs`.
