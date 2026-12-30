# DESIGN.md

How Bloub looks and moves. The values live in `src/ui/theme.css`. If that file
and this one disagree, ask which one is right, then fix the other.

## Design language

- **Feel**: a quiet dark room with one lively character in it. The app steps back, Bloub does the acting.
- **Surface**: things stand out by a lighter grey fill. No borders around cards, buttons or inputs.
- **Shape**: one radius, 12 px. 6 px for things nested in a rounded box. Fully round only for dots, knobs, swatches and meters.
- **Colour**: neutral greys, one text colour at four strengths, one blue accent for the main action and the "on" state. Red only for destructive actions and errors.
- **Type**: Segoe UI, 13 px in the windows, 14 px for chat text. Weights 400 to 650. Sentence case, never all caps.
- **Motion**: 120 to 260 ms, one ease-out curve. Everything fades in and out, buttons give a little when pressed.
- **Signature**: Bloub itself. It waves on start, laughs at jokes, throws confetti and yawns before it sleeps. The windows never compete with it.
- **Never**: pills, outlines around selected items, gradients, glows, all caps, taglines and helper lines that repeat the title.

## Tokens

| Group | Token | Value | Use |
|---|---|---|---|
| Surface | `--bg` | `#181818` | window background |
| | `--surface` | `#212121` | cards, sidebar, composer |
| | `--raised` | `#2a2a2a` | menus, buttons, inputs on a card |
| | `--hover` | `#343434` | hover |
| | `--active` | `#404040` | selected, switched off track |
| | `--line` | white 8 % | table rows, edge of floating menus |
| Text | `--text` | `#eeeeee` | main text |
| | `--text-2` / `-3` / `-4` | 72 / 56 / 36 % | labels / hints / disabled, scrollbar |
| Accent | `--accent` | `#2563eb` | main action, switch on |
| | `--accent-hover`, `-soft`, `-tint`, `-bubble` | derived | hover, links and focus ring, tinted fill, own chat bubble |
| Status | `--danger` | `#ef4444` | destructive actions, errors |
| | `--danger-hover`, `-soft`, `-tint` | derived | hover, red text, tinted fill |
| | `--ok`, `--warn` | `#3fa37c`, `#cf9a48` | saved or connected, partial problem |
| Radius | `--radius`, `--radius-sm` | 12 px, 6 px | everything, nested things |
| Floating | `--shadow`, `--scrim` | | menus and dialogs, dimmed page behind a dialog |
| Motion | `--t-fast`, `--t-fade`, `--t-move` | 120, 180, 260 ms | hover, fade, things that move |
| | `--ease` | `cubic-bezier(0.2, 0.8, 0.2, 1)` | all of them |
| Type | `--font`, `--mono` | Segoe UI, Consolas | text, code |

Components use tokens only. `src/style.css` adds two for the pet window, because
nothing is behind it but the user's desktop: `--glass` (96 % surface) and
`--on-desktop` (text shadow that keeps loose text readable on any wallpaper).

Spacing steps: 4, 8, 12, 16, 24, 32 px. Click targets are at least 32 px; smaller
glyphs get padding, not a bigger icon.

## Components

| Component | Where |
|---|---|
| Buttons, icon button, select, segmented control, switch, dialog | `src/ui/kit.css`, `src/ui/kit.ts` |
| Menu and right-click menu | `src/ui/context-menu.ts`, look in `src/ui/chrome.css` |
| Scrollbars, scroll-edge fades, focus ring | `src/ui/chrome.css` |
| Fades, icon swap | `src/ui/motion.css`, `src/ui/motion.ts` |
| Icons | `src/ui/icons.ts`, rules in [docs/ICONS.md](docs/ICONS.md) |

A new variant is a class on the existing component, not a new component.

**Menus.** Bloub, chats, messages, attachments and granted folders have a right-click
menu. In the chat and settings windows a long press (480 ms) opens it on touch. A
"..." button opens the same menu. New rows and cards get one through `attachMenu()`.
Destructive entries are red, last, and ask before they act.

## Motion

- Toggle visibility with the `hidden` class, `motion.css` does the rest. Things that
  float fade both ways; add new ones to its first list. Blocks inside a page only
  fade in, because two fading at once would push each other around; give them the
  class `reveal`.
- To remove an element, call `leave(el)`. It adds `.leaving`, waits for the fade and
  then removes the node.
- An icon that changes its meaning uses `iconSwap()`: the old one blurs out while
  the new one blurs in.
- Reduced motion: in the interface only short fades stay, nothing moves or loops.
  Bloub's own animations keep playing.

### Bloub's animations

The states from the reference video are in `vendor/bot/states.ts`, our own moves in
`vendor/bot/states-extra.ts`. The rules for a pose are at the top of that file.

| Trigger | Animation |
|---|---|
| App starts | wave |
| Click (double click bursts and opens the chat) | wink, exclaim, notify, wide, bounce, spin or laugh |
| Stroke with the mouse | love |
| Let go after dragging | jelly wobble |
| Answer finished | wink, nod or bounce |
| Words in the answer | celebrate, laugh, aha, ohno |
| About to fall asleep | yawn |
| Nothing happens for a while | a random one from the idle pool |
| The AI calls `pet_animate` | any of them |

## Exceptions

| Exception | Reason |
|---|---|
| Segoe UI instead of a shipped font | Bloub is a Windows app and should read like part of the system. |
| Ring around the selected colour swatch | A lighter fill would change the colour that is being chosen. It is the only ring. |
| Solid red button | Only the last confirm button in a dialog. Everywhere else red is text or a tint. |
| Round microphone and voice orb | They are level meters that grow with the sound, not buttons. |
| Dividers in the pet toolbar and between table rows | Fills cannot separate items that sit this close. |
| The sidebar, settings sections, the activity list and the pet dock animate their size | The only layout animations, all on small trees. |
| Tray menu is native | The operating system draws it. |
| `title` tooltips are native | The windows are small, a custom tooltip would be cut off at the edge. |
