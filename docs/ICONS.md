# Icons

One line style everywhere, so the icons look like they come from one hand.

- 24 x 24 grid, centred, `viewBox="0 0 24 24"`. The drawing fills about 4 to 20.
- Stroke 2, round caps, round joins, `currentColor`, no fill.
- Soft like the rest of the UI: boxes have a corner of 3.5 to 4.5, and where two lines meet
  (an arrow, a tick, a chevron) a small curve joins them. No sharp corners.
- Small solid parts (dots, the microphone body, stop) may be filled, without a stroke.
- Sizes: 14 px in dense rows, 16 px in menus and buttons, 18 px in toolbars.
- Drawn for Bloub. Nothing from an icon set, no logos of others.
- Never text glyphs such as ✕ or ▾ and never emoji.
- Decorative icons are hidden from screen readers; the button carries the label.

Every drawing is in `PATHS` in `src/ui/icon-paths.ts`, and only there. There are three ways to use one:

| Where | How |
|---|---|
| An HTML file, also of the website | `<svg data-icon="edit" width="16" height="16"></svg>`, filled by `tools/vite-icons.ts` while building |
| Code | `uiIcon('edit')` from `src/ui/icons.ts` |
| A template in code | `iconMarkup('edit')` |

An icon that changes state uses `iconSwap(first, second)`, or `iconStack(names)` for more than two.

The app, tray and website icon all come from `electron/assets`, made by
`tools/make-icon.mjs`.
