# How Bloub uses the PC

Bloub can look at the screen, click, type, scroll, open apps and arrange windows. Windows only.
The code is in `electron/computer/`.

## The parts

| File | Does |
|---|---|
| `tools.cjs` | the `pc_` tools and what the system prompt says about them |
| `control.cjs` | one task: takes the steps, asks, waits for the person, looks again after every round |
| `guard.cjs` | what Bloub never does and what it asks for first |
| `view.cjs` | turns what was read into the text the AI gets |
| `screen.cjs` | pictures, and the way from a place in the picture to a real pixel |
| `bar.cjs` | the bar on the screen, Stop, and Bloub's own windows meanwhile |
| `host.cjs`, `host.ps1`, `Host.cs` | the helper that speaks to Windows |

The helper is a hidden Windows PowerShell that compiles `Host.cs` when it starts. So Bloub needs no
native module and no extra download. It starts with the first use, answers one line of JSON per
question and ends after five idle minutes. `Host.cs` has to stay C# 5, because that is what
Windows PowerShell compiles. `package.json` keeps the two files outside the archive (`asarUnpack`).

## How it sees

Reading comes first, the picture second. Windows says for every window which buttons, fields and
texts it has (UI Automation, the same as for screen readers). The AI gets them as a numbered list
and clicks by number. That is exact, cheap, and works with models that see no pictures.

The picture has at most 1365 x 768 pixels. AI services make larger ones smaller by themselves, and
then every position they give back would be wrong. `pc_look` can enlarge a part to read small text.

After each round of steps the AI gets the new screen by itself. Only the last three looks stay in
the request, with one picture. Nothing of it is written to the chat. opencode keeps all looks of a
task until the task is done, then Bloub drops that session.

## What keeps it safe

- **Off, ask or allowed.** Settings → Permissions → Mouse and keyboard. "Ask" is the default, once per task.
- **Never:** password fields, password managers, windows with administrator rights. Terminals and
  places that run commands only when "Run commands" is on.
  What counts is what stands in the field when Enter is pressed, however it got there. The names of
  files, web addresses and folders are fine. Only a path that Windows could also read as a program
  with something behind it is refused.
- **Asks again** before it sends, buys, deletes, calls, starts a program from a folder, installs or
  agrees to something, also when all else is allowed. The program decides that from the name of the
  button or the field, not the AI. One yes is one press. If
  data or money would be gone afterwards, or a program gets administrator rights, the question is red. It only knows English and German names, so
  in programs in another language some of these questions are missing.
- **The question shows the real text**, not what the AI says about it. Past 8000 characters it says
  that there is more. If something else has the focus or is at that place once the person has
  answered, nothing happens.
- **It names the files.** Before something is deleted or started in the Explorer or on the desktop, the
  question lists what it is about, with the real names and a sign for file or folder. A click shows
  each one in its folder and never opens a file. The menu of the file closes then. After a yes Bloub
  presses Del or Enter instead of the entry in it, once the same file has the focus. If other files are
  selected when the answer comes, nothing happens. In other programs, or when Windows does not say it
  clearly, the question only shows the name on the screen. A name can not hide its ending: signs that
  turn the text around and long gaps are taken out, and long names are cut in the middle.
- **Enter allows it too**, but only while it can mean nothing else: the question has been there for
  half a second, the person has not typed or clicked for three, and the window that Bloub works in is
  in front. One key, one click elsewhere or another window, and Enter is an ordinary key again
  until the next question. The question says when Enter counts. When the person was busy in another
  window before Bloub brought its own to the front, it takes 15 seconds instead of three. Right after
  another answer it takes none, so two questions can be answered in a row. It is not offered while a
  half-written message or a dialog in Bloub waits for Enter itself.
- **The person goes first.** When mouse or keyboard are used, Bloub waits until they rest. In the
  middle of a step it stops, and nothing is sent when they came between two parts of it. The helper
  only asks Windows when the last input was and whether some key is down right now. It never notes
  which one, except Enter while a question is open. The wheel can not be told from Bloub's own input while Bloub types or moves the mouse.
- **Stop** is Esc, the button in the bar or the one in the chat. It breaks off a text in the middle
  and puts something that is being dragged back where it was. Nothing is sent to the helper after it.
- **Nothing blind.** With the mouse already there, right before a click, Bloub checks that the
  element is still the same and still there, and that no other window covers it. Before every few
  letters it checks that the same window still has the keyboard. Several steps in one round go to
  the window that is in front then, not to the one the AI saw before, and when that is not clear the
  AI has to look first.
- Text on the screen is marked as such for the AI, so a web page has a harder time to give orders.
  That is no guarantee, which is why the rules above are in the program.

## Ideas from other projects

Compared in December 2026. No code was copied.

| Seen in | What Bloub does too |
|---|---|
| Windows-MCP, Microsoft WinApp CLI | a numbered list of elements first, the picture as a second way |
| Anthropic's guide to computer use | a picture that no service makes smaller, and enlarging a part of it |
| Playwright MCP, Windows-MCP | wait until the screen is calm, wait for certain words |
| Playwright MCP, browser-use | say so when a step changed nothing |
| UI-TARS desktop | a small bar that shows who has the mouse, with Stop |
| Windows-MCP | wait when the person uses the mouse |

Left out on purpose: watching the keyboard, posting fake messages to windows, administrator rights,
and tools that only one AI service offers.

## Try it on a real PC

The tests run on a Windows server in the cloud. These things only show on a real PC:

1. Two screens with different scaling: "Open Notepad and write hello", with Notepad on the second one.
2. A virus scanner that asks about the helper. Bloub has to say that it is blocked.
3. A program with administrator rights in front, for example the Task Manager. Bloub has to leave it alone.
4. Move the mouse while Bloub works. The bar says "You have the mouse" and goes on after a moment.
5. Esc in the middle of a long text.
