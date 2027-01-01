import type { Plugin } from 'vite'
import { fillIcons } from '../src/ui/icon-paths'

/** Puts the icons into the HTML files while building, so they are there from the first frame. */
export const icons = (): Plugin => ({ name: 'bloub-icons', transformIndexHtml: { order: 'pre', handler: fillIcons } })
