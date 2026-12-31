# DESIGN.md

How Bloub looks and moves. The values live in `src/ui/theme.css`. If that file
and this one disagree, ask which one is right, then fix the other.

## Design language

- **Feel**: a quiet dark room with one lively character in it. The app steps back, Bloub does the acting.
- **Surface**: things stand out by a lighter grey fill. No outlines and no lines: no borders around cards, buttons, inputs, menus or dialogs, no rings around what is selected, no rules between rows.
- **Shape**: soft corners, so that rows and cards can be told apart at a glance. Cards, menus and dialogs have 16 px corners. Blocks inside them, buttons, inputs, tabs and menu entries have 10 px, small things in a line 6 px. Only Bloub, switches, sliders, dots and progress bars are fully round.
- **Colour**: neutral greys, one text colour at four strengths, one blue accent for the main action and the "on" state. Red only for errors and for what destroys something or opens a lot.
- **Type**: Segoe UI, 13 px in the windows, 14 px for chat text. Weights 400 to 650. Sentence case, never all caps.
- **Motion**: like something with weight. Hover and fades are quick, whatever moves lands on a soft spring. Nothing is linear, nothing jumps, buttons give a little when pressed.
- **Words**: short and plain, as if said to a friend. The person never needs to know a technical term.
- **Signature**: Bloub itself. It waves on start, laughs at jokes, throws confetti and yawns before it sleeps. The windows never compete with it.
- **Never**: outlines, lines, square corners, gradients, glows, all caps, taglines and helper lines that repeat the title.

## Tokens

| Group | Token | Value | Use |
|---|---|---|---|
| Surface | `--bg` | `#181818` | window background |
| | `--surface` | `#212121` | cards, sidebar, composer |
| | `--raised` | `#2a2a2a` | menus, buttons, inputs on a card |
| | `--hover` | `#343434` | hover |
| | `--active` | `#404040` | selected, switched off track |
| Text | `--text` | `#eeeeee` | main text |
| | `--text-2` / `-3` / `-4` | 72 / 56 / 36 % | labels / hints / disabled, scrollbar |
| Accent | `--accent` | `#2563eb` | main action, switch on |
| | `--accent-hover`, `-soft`, `-tint`, `-bubble` | derived | hover, links and focus ring, tinted fill, own chat bubble |
| Status | `--danger` | `#ef4444` | risky actions and settings, errors |
| | `--danger-hover`, `-soft`, `-tint` | derived | hover, red text, tinted fill |
| | `--ok`, `--warn` | `#3fa37c`, `#cf9a48` | saved or connected, partial problem |
| Radius | `--round` | 999 px | circles and thin tracks: switches, sliders, dots |
| | `--radius`, `--radius-sm` | 16 px, 10 px | cards, menus, dialogs / blocks and rows inside them |
| | `--control`, `--radius-xs` | 10 px, 6 px | buttons, fields, tabs / inline code, small buttons in a row |
| Floating | `--shadow`, `--scrim` | | menus and dialogs, dimmed page behind a dialog |
| Motion | `--t-fast`, `--t-fade`, `--t-move` | 120, 180, 260 ms | hover, fade, leaving |
| | `--t-spring` | 420 ms | everything that arrives or changes its size |
| | `--ease` | `cubic-bezier(0.2, 0.8, 0.2, 1)` | hover and fades |
| | `--spring` | 4 % past the goal | surfaces: bar, menus, cards, dialogs |
| | `--bounce` | 16 % past the goal | small round things: switch knob, buttons, swatches |
| | `--ease-loop` | slow at both ends | things that repeat |
| Type | `--font`, `--mono` | Segoe UI, Consolas | text, code |

Components use tokens only. `src/style.css` adds one for the pet window, because
nothing is behind it but the user's desktop: `--glass` (96 % surface). Text there
always sits on it. A shadow around loose letters looks like an outline.

Spacing steps: 4, 8, 12, 16, 24, 32 px. Click targets are at least 32 px; smaller
glyphs get padding, not a bigger icon.

## Components

| Component | Where |
|---|---|
| Buttons, icon button, select, segmented control, switch, dialog | `src/ui/kit.css`, `src/ui/kit.ts` |
| Menu and right-click menu | `src/ui/context-menu.ts`, look in `src/ui/chrome.css` |
| Scrollbars, scroll-edge fades | `src/ui/chrome.css`, see "Scroll areas" |
| Red sign and words for risky things | `sayRisky()` in `src/ui/kit.ts` |
| Focus ring, only while someone moves with Tab | `src/ui/chrome.css`, `src/ui/keyboard.ts` |
| Bar under Bloub | `src/chat.ts`, `src/live-voice.ts`, look in `src/style.css` |
| Fades | `src/ui/motion.css`, `src/ui/motion.ts` |
| Icons, icon swap | `src/ui/icons.ts`, rules in [docs/ICONS.md](docs/ICONS.md) |

A new variant is a class on the existing component, not a new component.

**Under the mouse.** Every state can be told apart from the next one, also when two meet.

- Rows: `--hover` under the mouse, `--active` when selected or open. A filled button gets one
  step lighter: the accent goes to `--accent-hover`, `--active` gets 12 % of the text colour.
- What does nothing on a click does not react to the mouse. What is disabled is dimmed.
- One lit row per menu or list. The mouse and the arrow keys move the same highlight.
- A row stays lit while its menu is open.
- Buttons give a little when pressed. Rows as wide as their card and links inside a text do not.
- What appears or changes its words never moves the button under the mouse.

**Menus.** Bloub, chats, messages, attachments and granted folders have a right-click
menu. In the chat and settings windows a long press (480 ms) opens it on touch. A
"..." button opens the same menu. New rows and cards get one through `attachMenu()`.
Destructive entries are red, last, and ask before they act.

**Scroll areas.** Whatever scrolls fades at the edge where more content waits, up and down as
well as sideways. A new one goes into one of the two lists under "scroll fade" in `chrome.css`,
`tools/test-ui-motion.cjs` fails without it. A surface with a colour of its own does not scroll
itself, it holds the area that does. Its scrollbar ends before the round corners begin.

**Risky.** What destroys something, costs money or opens a lot is red and has an exclamation
mark in front, so that it does not depend on the colour alone.

- Actions: "Delete everything", the question before something is deleted or bought. The
  button that does it is red, everything else in the question stays as always.
- Settings: "The whole C: drive", "Run commands", "Secret files", "Always allow" for the mouse.
  `risky: true` in `createSwitch` or in an option of `createSelect`. The switch is red when on.
- Rows in a menu are red too, with the icon of what they do (a bin) or the mark.
- Not for things that are only important, such as sending a message. Red everywhere warns of nothing.

**The bar under Bloub.** One bar does everything and never moves. Files, notes and
the answer appear below it.

- The field is always there. The button on its right does what fits: talk while the
  field is empty, send when there is text, stop while Bloub answers.
- Recording and live voice replace the row inside the bar, not the bar.
- Esc goes one step back: end the talk, stop the answer, hide the answer, shrink.
- A click that comes just after Stop has turned into Talk was meant for Stop and does nothing.
- A recording can be thrown away with the X on its left, with Esc too.
- Read aloud and hide sit below the answer, so they never cover its text.
- An attached file or folder is a chip with an X. The shield of a folder is red while secret files are allowed.
- One note at a time says what Bloub is doing. It makes room when there is an answer and a
  draft, and the rows below follow with a curve.
- With the mouse away it shrinks to a grip, but not while Bloub answers, a draft is
  being written or a fresh answer has not had time to be read. It never disappears.
- Beside the bar the desktop gets the clicks. A new part goes into `DOCK_PARTS` in `src/pet.ts`.

**The bar while Bloub uses the PC** (`src/control.*`). It stands at the top of the screen and
says who has the mouse.

- One line for the state, one for the step, in the words of the AI. Stop is always in the same place.
- A question opens the bar into a card and may take three lines. The buttons do nothing for the first moment, so a
  click that was meant for something else does not answer it. No answer means no.
- What will be sent or typed stands in its own block, word for word. A long text scrolls. A
  line below says when there is more than Bloub could read. What the AI says about the step comes after it, quieter.
- Files stand there as rows with a file or a folder icon. A click leads to the folder.
- "Enter to allow" fades in on the left while Enter counts. The buttons never move, so nobody hits the wrong one.
- When something would be gone afterwards, data or money, the question and its button are red.
- It never takes the focus, and beside it the desktop gets the clicks.
- Bloub sits on a lighter circle, because it can be black.

**The chat list.** A card that grows out of its button, like a menu. It is as tall as its
chats, stays above the message field and dims nothing. The button turns into an X.

- One line per chat: its name, and when it was used. On hover the time makes room for "...".
- A chat without a title goes by its first message. A search adds the line it found.
- Typing filters, Enter opens the first hit, the arrows walk, Esc closes.

**The model selector.** The button in the message field names the model and how long it thinks.
One click opens a small card with both: a row with the current model, and the slider "Thinking".

- The models are folded away. A click on the row unfolds them above it, so the row stays under
  the mouse and a second click folds them again. For a model without a slider they show at once.
- As long as nobody has set the slider it says "Automatic".
- Picking a model closes the card, the slider leaves it open. Afterwards one goes on writing.
- Models are grouped by service when there is more than one. From nine models on there is a search.
- Without a model the card has a button that leads to the settings.

**Answers.** The line above an answer says how long Bloub worked ("Worked for 2 min") and
opens the steps.

**Settings.** Everybody has to find their way without help.

- Eight pages, named after what people look for: AI model, Appearance, Chat, Voice,
  Behavior, Permissions, Activity, About. Nothing is folded away.
- One child of `.well-body` is one setting: name on the left, one sentence on what it
  does, the control on the right (`.preference-row`). No sentence if the name says it all.
- Name a switch after what happens when it is on ("Read answers aloud").
- No technical words. If one can't be avoided, the sentence explains it.
- The search looks through every row of every page (`src/settings-search.ts`): names,
  sentences, options and `data-search`. Put other words people may type into `data-search`,
  in English and German. `tools/test-settings-search.cjs` fails for a setting that can't be found.
  The down arrow leads into the results. Enter changes nothing, so nobody flips a switch by accident.
- Changes save by themselves. Only keys and new models have a button.
- Shortcuts are recorded by pressing them (`createHotkey`), never typed.

**The introduction.** A small card (`src/onboarding.ts`) that comes up on the first start,
and again from Settings → About. The real Bloub stands on its upper edge and acts out every
step. `electron/onboarding.cjs` moves the two windows.

- Five steps, one question each: hello, look, AI, permissions, try it out. Bloub speaks: "I", not "Bloub".
- Nothing is required. "Later" and "Skip" always work, Esc and the arrow go one step back.
- Every choice works at once, so Bloub changes while people look at him.
- A key is tried first and only saved if it works.
- At the last step he jumps to his place on the desktop. The tasks there are done with him,
  not on the card, and tick themselves.
- Whoever closes the app before the end sees it again. An update never shows it.
- The main button stays in the same place on every step.

## Motion

- Toggle visibility with the `hidden` class, `motion.css` does the rest. Things that
  float fade both ways; add new ones to its first list. Blocks inside a page only
  fade in, because two fading at once would push each other around; give them the
  class `reveal`.
- What arrives or changes its size uses `--spring` or `--bounce` with `--t-spring`, what
  leaves uses `--t-fade`. `linear` is only for things that turn or fill at a steady pace.
- Things that follow the mouse use a spring from `src/spring.ts`, so they keep their
  speed when the target changes and never restart.
- To remove an element, call `leave(el)`. It adds `.leaving`, waits for the fade and
  then removes the node.
- An icon that changes its meaning uses `iconSwap()`: the old one blurs out while
  the new one blurs in.
- Reduced motion: in the interface only short fades stay, nothing moves or loops.
  Bloub's own animations keep playing.

### Bloub's animations

The states from the reference video are in `vendor/bot/states.ts`, our own moves in
`vendor/bot/states-extra.ts`. The rules for a pose are at the top of that file, the
curves in `vendor/bot/motion.ts`.

- **Never linear.** Weight goes up slower and falls faster, and it swings out at the end.
- **Never still.** Bloub breathes and glances around, also while it listens or thinks.
- **Never a jump.** Eyes and extras travel from one place to the next on a curve. Between
  two moves the engine carries on with the speed the body already has.
- **Everything follows something.** Eyes first, then the body, then what it carries.

`tools/test-animations.cjs` measures this for every move and every change between two
moves: the largest step per frame, sudden changes of speed, and whether the eyes stay inside the body.

| Trigger | Animation |
|---|---|
| App starts | wave |
| A step of the introduction | wave, spin, lookaround, nod |
| An AI is tried, works, does not work | thinking, celebrate, ohno |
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
| Check on the selected colour swatch | A lighter fill would change the colour that is being chosen. |
| Focus ring after Tab | Without a mouse there is no other way to see where you are. Clicks, Esc and scripts never show it. |
| Solid red | Only the last confirm button in a dialog or question, and the switch of a risky setting that is on. Everywhere else red is text or a tint. |
| Round voice orb | It is a level meter that grows with the sound, not a button. |
| Lines in Windows contrast themes | Such a theme replaces every fill, so without lines nothing could be told apart. One block in `src/ui/kit.css`, no other theme shows them. |
| The settings sidebar, the activity list, the chat list, the model selector with its button, the services of the introduction, the bar under Bloub and the bar while it uses the PC animate their size | The only layout animations, all on small trees. Heights, and the width of the model button, use `--t-move` with `--ease`, because a spring would cut off the last row for a moment. |
| Tray menu is native | The operating system draws it. |
| `accentColor` on the chat, settings and introduction window | Windows 11 draws a line around every window. In the background colour it cannot be seen. |
| `title` tooltips are native | The windows are small, a custom tooltip would be cut off at the edge. |
