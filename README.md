# Bloub Pet 🐾

A little AI that lives on your Windows desktop. Bloub blinks, follows your cursor,
reacts to what happens and answers when you talk to it.

[Website](https://mailo037.github.io/bloub/) · [Download](https://github.com/Mailo037/bloub/releases/latest)

![Bloub's moves: bounce, spin, wave, dance, juggle, love, laugh, cry, celebrate, yawn, sneeze and melt](docs/images/moves.gif)

## What it does

- **Lives on your desktop.** Drag it across monitors, write to it in the small chat underneath, double-click it for the chat window, right-click it for the menu.
- **Has a character.** It waves hello, dances, juggles, laughs at jokes, throws confetti when something works out and yawns before it falls asleep. Stroke it with the mouse and it shows you a heart.
- **Looks how you like.** 19 shapes, 22 colors, many expressions and an adjustable size.
- **Easy to set up.** Every setting is explained in one plain sentence, and the search finds it, in English or German.
- **Works without a key.** It uses the [opencode](https://opencode.ai) on your PC, with its free models or a subscription you already pay for.
- **Or uses the model you choose.** OpenAI, Gemini, Claude, OpenRouter, or local models through Ollama and LM Studio.
- **Has a full chat window.** Search your chats, follow each work step, attach files and images, copy code, retry with one click.
- **Listens and speaks.** Dictate a message: speech becomes text on your PC, free and without internet once its model is there, or with Groq, OpenAI or Gemini. Or talk to it live with Gemini or OpenAI.
- **Uses your PC with you.** Ask it to do something, and it opens apps and web pages, clicks, types and scrolls while you watch. It asks before each task, and again before it sends, buys or deletes something. Take the mouse and it waits, press Esc and it stops.
- **Helps with your files.** It can read and edit files in folders you grant, search them, look at your screen and remember things. Terminal access is off until you allow it.

<p>
  <img src="docs/images/chat.png" alt="Chat window with an answer, a list and a table" height="420">
  <img src="docs/images/appearance.png" alt="Appearance settings with expressions and shapes" height="420">
</p>

## Install

Get the latest version from the [releases page](https://github.com/Mailo037/bloub/releases/latest):

- **Installer**: recommended, adds shortcuts.
- **Portable**: one file, starts without installing.
- **Portable ZIP**: unpack and run.

On the first start Bloub introduces itself: you pick its look, connect an AI and decide
what it may do. You can see it again in Settings → About.

## License

MIT. The avatar engine is based on [jeremy-prt/bloub](https://github.com/jeremy-prt/bloub) (MIT).

Speech to text on your PC uses [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache 2.0). The models are
[Parakeet Ultra](https://huggingface.co/moondream/parakeet-ultra) by Moondream, based on
[Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) by NVIDIA
([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), and [Whisper](https://github.com/openai/whisper) by OpenAI (MIT),
both converted by the sherpa-onnx project. Bloub only downloads a model when you ask for it.

Not affiliated with x.ai.

Want to build it yourself? See [BUILD.md](BUILD.md).
