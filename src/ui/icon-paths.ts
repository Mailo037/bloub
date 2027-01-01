/**
 * Every icon of Bloub, drawn for it. 24 grid, soft corners, no sharp joints: where two
 * lines meet, a small curve joins them. The HTML files of the app and the website get
 * them from here too, see tools/vite-icons.ts. Rules: docs/ICONS.md.
 */
const dot = (x: number, y: number, r = 1.3) => `<circle cx="${x}" cy="${y}" r="${r}" fill="currentColor" stroke="none"/>`
const ring = '<circle cx="12" cy="12" r="8.5"/>'
const page = '<path d="M12.5 3.5H9a4 4 0 0 0-4 4v9a4 4 0 0 0 4 4h6a4 4 0 0 0 4-4V10a3 3 0 0 0-.9-2.1l-3.5-3.5a3 3 0 0 0-2.1-.9Z"/><path d="M13 4v3a2.5 2.5 0 0 0 2.5 2.5h3"/>'
const micStand = '<path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5"/>'

export const PATHS = {
  // Signs
  check: '<path d="m5.5 12.6 3.3 3.3a1.7 1.7 0 0 0 2.4 0l7.3-7.3"/>',
  close: '<path d="m7 7 10 10M17 7 7 17"/>',
  plus: '<path d="M12 5.5v13M5.5 12h13"/>',
  minus: '<path d="M6.5 12h11"/>',
  menu: '<path d="M5 7h14M5 12h14M5 17h9"/>',
  more: dot(5.5, 12, 1.6) + dot(12, 12, 1.6) + dot(18.5, 12, 1.6),
  warn: ring + '<path d="M12 7.8v4.7"/>' + dot(12, 16),
  info: ring + '<path d="M12 11.5v4.7"/>' + dot(12, 8),
  // Directions
  chevron: '<path d="m6.5 9.8 4.1 4.1a2 2 0 0 0 2.8 0l4.1-4.1"/>',
  'chevron-right': '<path d="m9.8 6.5 4.1 4.1a2 2 0 0 1 0 2.8l-4.1 4.1"/>',
  'chevron-left': '<path d="m14.2 6.5-4.1 4.1a2 2 0 0 0 0 2.8l4.1 4.1"/>',
  send: '<path d="M12 19V6.5M6.3 11.2l4.3-4.3a2 2 0 0 1 2.8 0l4.3 4.3"/>',
  'arrow-down': '<path d="M12 5v12.5M6.3 12.8l4.3 4.3a2 2 0 0 0 2.8 0l4.3-4.3"/>',
  external: '<path d="M6.5 17.5 16.9 7.1M8.5 6.5h7a2 2 0 0 1 2 2v7"/>',
  undo: '<path d="M8.5 5.5 5.7 8.3a1 1 0 0 0 0 1.4l2.8 2.8M5.8 9H14a5 5 0 0 1 0 10h-3"/>',
  retry: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.3 8.8"/><path d="M19.5 4.8v2.7A1.5 1.5 0 0 1 18 9h-2.7"/>',
  history: '<path d="M4.5 12.8a7.5 7.5 0 1 0 2.2-6.1L4.7 8.8"/><path d="M4.5 4.8v2.7A1.5 1.5 0 0 0 6 9h2.7M12 8.5V12l2.3 1.5"/>',
  download: '<path d="M4.5 15v.5a4 4 0 0 0 4 4h7a4 4 0 0 0 4-4V15M12 4.5v9M7.9 10.4l2.7 2.7a2 2 0 0 0 2.8 0l2.7-2.7"/>',
  upload: '<path d="M4.5 15v.5a4 4 0 0 0 4 4h7a4 4 0 0 0 4-4V15M12 14.5v-9M7.9 8.6l2.7-2.7a2 2 0 0 1 2.8 0l2.7 2.7"/>',
  // Things to do
  copy: '<rect x="9" y="9" width="11" height="11" rx="4"/><path d="M15.2 5.6A4 4 0 0 0 12 4H8a4 4 0 0 0-4 4v4a4 4 0 0 0 1.6 3.2"/>',
  edit: '<path d="M15.2 5.3a2.5 2.5 0 0 1 3.5 3.5l-9.4 9.4a3 3 0 0 1-1.5.8l-2.3.5a.8.8 0 0 1-1-1l.5-2.3a3 3 0 0 1 .8-1.5ZM13.3 7.2l3.5 3.5"/>',
  compose: '<path d="M10.5 5h-2A4.5 4.5 0 0 0 4 9.5v6A4.5 4.5 0 0 0 8.5 20h6a4.5 4.5 0 0 0 4.5-4.5v-2"/><path d="M17 4.6a1.9 1.9 0 0 1 2.7 2.7l-6.3 6.3a2 2 0 0 1-1 .5l-1.6.4a.6.6 0 0 1-.7-.7l.4-1.6a2 2 0 0 1 .3-1.4Z"/>',
  archive: '<rect x="3.5" y="4.5" width="17" height="5" rx="2.5"/><path d="M5.5 9.5V15a4.5 4.5 0 0 0 4.5 4.5h4a4.5 4.5 0 0 0 4.5-4.5V9.5M10.2 13.3h3.6"/>',
  trash: '<path d="M4.5 7h15M9 7V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1M6.5 7l.6 9.2a4 4 0 0 0 4 3.8h1.8a4 4 0 0 0 4-3.8L17.5 7M10.3 11v4.5M13.7 11v4.5"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m15.8 15.8 3.7 3.7"/>',
  clip: '<path d="m18.7 11.3-6.6 6.6a4.2 4.2 0 0 1-6-6L13 5a2.9 2.9 0 0 1 4.1 4.1l-6.7 6.7a1.5 1.5 0 0 1-2.1-2.1l5.9-5.9"/>',
  maximize: '<rect x="6.5" y="6.5" width="11" height="11" rx="3.5"/>',
  sidebar: '<rect x="3.5" y="4.5" width="17" height="15" rx="4.5"/><path d="M9 4.5v15"/><path class="sidebar-chevron" d="m15.9 9.2-2.1 2.1a1 1 0 0 0 0 1.4l2.1 2.1"/>',
  // Things
  open: '<path d="M12 4.5c-4.7 0-8.5 3.2-8.5 7.2 0 2.2 1.1 4.1 2.9 5.4.3.2.4.6.3.9l-.5 1.6c-.2.6.4 1.1 1 .8l2.7-1.4c.7.2 1.4.2 2.1.2 4.7 0 8.5-3.2 8.5-7.3S16.7 4.5 12 4.5Z"/>',
  folder: '<path d="M3.5 9V8A3.5 3.5 0 0 1 7 4.5h1.9c1 0 1.9.4 2.5 1.2l.5.6c.4.5 1 .7 1.6.7H17a3.5 3.5 0 0 1 3.5 3.5V16a3.5 3.5 0 0 1-3.5 3.5H7A3.5 3.5 0 0 1 3.5 16Z"/>',
  file: page,
  pdf: page + '<path d="M9 13.3h6M9 16.7h3.5"/>',
  text: '<path d="M5 7h14M5 12h9M5 17h12"/>',
  image: '<rect x="4" y="4" width="16" height="16" rx="4.5"/>' + dot(9, 9.2, 1.5) + '<path d="m4.8 17.2 2.9-2.7a2.5 2.5 0 0 1 3.4 0l1.1 1 1.2-1.2a2.5 2.5 0 0 1 3.5 0l2.6 2.5"/>',
  tag: '<path d="M4 8v3.6a4 4 0 0 0 1.2 2.8l5 5a3 3 0 0 0 4.2 0l5-5a3 3 0 0 0 0-4.2l-5-5A4 4 0 0 0 11.6 4H8a4 4 0 0 0-4 4Z"/>' + dot(8.8, 8.8, 1.4),
  code: '<path d="m7.7 7.5-3.1 3.1a2 2 0 0 0 0 2.8l3.1 3.1M16.3 7.5l3.1 3.1a2 2 0 0 1 0 2.8l-3.1 3.1M13.3 6.5l-2.6 11"/>',
  face: ring + '<path d="M9.5 9.8v2.6M14.5 9.8v2.6"/>',
  bolt: '<path d="M12.6 4.2 6 12.4c-.5.7 0 1.6.8 1.6h3.7l-.9 5.2c-.2 1 1.1 1.6 1.8.8l6.6-8.2c.5-.7 0-1.6-.8-1.6h-3.7l.9-5.2c.2-1-1.1-1.6-1.8-.8Z"/>',
  shield: '<path d="M10.8 3.9 7 5.3a3 3 0 0 0-2 2.8v3.4c0 3.9 2.3 6.9 5.8 8.6.8.4 1.6.4 2.4 0 3.5-1.7 5.8-4.7 5.8-8.6V8.1a3 3 0 0 0-2-2.8l-3.8-1.4a3.4 3.4 0 0 0-2.4 0Z"/><path d="m9.2 11.9 1.6 1.6a.8.8 0 0 0 1.1 0l2.9-2.9"/>',
  settings: '<path d="M12 3.15C13.33 3.15 13.69 5.18 14.66 5.58C15.63 5.98 17.32 4.8 18.26 5.74C19.2 6.68 18.02 8.37 18.42 9.34C18.82 10.31 20.85 10.67 20.85 12C20.85 13.33 18.82 13.69 18.42 14.66C18.02 15.63 19.2 17.32 18.26 18.26C17.32 19.2 15.63 18.02 14.66 18.42C13.69 18.82 13.33 20.85 12 20.85C10.67 20.85 10.31 18.82 9.34 18.42C8.37 18.02 6.68 19.2 5.74 18.26C4.8 17.32 5.98 15.63 5.58 14.66C5.18 13.69 3.15 13.33 3.15 12C3.15 10.67 5.18 10.31 5.58 9.34C5.98 8.37 4.8 6.68 5.74 5.74C6.68 4.8 8.37 5.98 9.34 5.58C10.31 5.18 10.67 3.15 12 3.15Z"/><circle cx="12" cy="12" r="2.8"/>',
  sparkle: '<path d="M12 4.5c.5 0 .9.3 1 .8.7 3.4 2.3 5 5.7 5.7.5.1.8.5.8 1s-.3.9-.8 1c-3.4.7-5 2.3-5.7 5.7-.1.5-.5.8-1 .8s-.9-.3-1-.8c-.7-3.4-2.3-5-5.7-5.7-.5-.1-.8-.5-.8-1s.3-.9.8-1c3.4-.7 5-2.3 5.7-5.7.1-.5.5-.8 1-.8Z"/>',
  // Sound
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="3.5" fill="currentColor" stroke="none"/>',
  voice: '<path d="M4.5 10.5v3M8.25 7.5v9M12 5v14M15.75 8v8M19.5 10.5v3"/>',
  speaker: '<path d="M5.5 9.5h1.3a2 2 0 0 0 1.2-.4l2.4-1.8A1.6 1.6 0 0 1 13 8.6v6.8a1.6 1.6 0 0 1-2.6 1.3L8 14.9a2 2 0 0 0-1.2-.4H5.5a2 2 0 0 1-2-2v-1a2 2 0 0 1 2-2ZM16.3 9.3a3.8 3.8 0 0 1 0 5.4M18.8 6.8a7.3 7.3 0 0 1 0 10.4"/>',
  mic: '<rect x="8.75" y="3.5" width="6.5" height="10.5" rx="3.25" fill="currentColor" stroke="none"/>' + micStand,
  'mic-line': '<rect x="9" y="3.5" width="6" height="10.5" rx="3"/>' + micStand,
  'mic-off': '<path d="M9.1 5.8A3 3 0 0 1 15 6.5v3.8M9 10.6v.4a3 3 0 0 0 1.3 2.5M5.5 11.5a6.5 6.5 0 0 0 9.6 5.7M18.5 11.5c0 .8-.1 1.6-.4 2.3M12 18v2.5M4.5 4.5l15 15"/>'
} as const

export type IconName = keyof typeof PATHS

/** What every icon has in common. */
export const LINE = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }

const attributes = (all: object) => Object.entries(all).map(([key, value]) => `${key}="${value}"`).join(' ')

/** For a template in code. */
export const iconMarkup = (name: IconName, size = 16) => `<svg width="${size}" height="${size}" ${attributes(LINE)}>${PATHS[name]}</svg>`

/** Fills each `<svg data-icon="name" width="16" height="16"></svg>` in an HTML file. */
export const fillIcons = (html: string) => html.replace(/<svg data-icon="([^"]+)"([^>]*)><\/svg>/g, (_all, name: string, more: string) => {
  if (!(name in PATHS)) throw new Error(`There is no icon "${name}"`)
  return `<svg${more} ${attributes(LINE)}>${PATHS[name as IconName]}</svg>`
})
