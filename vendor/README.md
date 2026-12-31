# vendor

Enthält den Animationskern aus
https://github.com/jeremy-prt/bloub (MIT License, © Jeremy Perret):

- `bot/` – framework- und clock-freie Engine (`engine.sample(t)` ist eine reine
  Zeitfunktion), Zustände, Expressionen, Skins, Formen. Alle numerischen
  Konstanten sind Frame-für-Frame-Messungen des Referenzvideos und wurden
  **nicht** verändert.
- `ui/gaze.ts` – Blickregel für das Kurverfolgen; Import-Aliase wurden von
  `@/bot/…` auf relative Pfade umgeschrieben, sonst unangetastet.

Eigene Ergänzungen von Bloub, nicht aus dem Original:

- `bot/states-extra.ts` – 12 weitere Animationen (bounce, spin, wave, dance, juggle,
  love, laugh, cry, celebrate, yawn, sneeze, melt). `bot/states.ts` hängt sie an den
  Katalog an, die gemessenen Zustände bleiben unverändert.
- `bot/pose.ts` – die Pose-Typen und -Helfer aus `states.ts`, ausgelagert, damit beide
  Dateien sie nutzen können.
- `bot/face.ts` – der Blinzel-Kalender beginnt nach 15 Minuten von vorn. Im Original
  endet er dort, das Pet läuft aber tagelang.

Siehe LICENSE im Repo-Origin. Nicht mit x.ai verbunden.
