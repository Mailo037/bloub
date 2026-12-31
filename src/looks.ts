/** Buttons to choose Bloub's face, shape and colour. Used by the settings and the introduction. */
import { EXPRESSIONS } from '../vendor/bot/expressions'
import { COLORS, SHAPES } from '../vendor/bot/skins'
import { COLOR_LABELS, EXPRESSION_LABELS, SHAPE_LABELS, frozenPreview, markOn, type PetConfigShape } from './shared'
import { uiIcon } from './ui/icons'

type Appearance = Pick<PetConfigShape, 'expression' | 'shape' | 'color'>
interface Look { id: string; button: HTMLButtonElement; draw?: (current: Appearance) => void }

/** A small still Bloub with its name. It wears the rest of the current look. */
function miniature(label: string, part: Parameters<typeof frozenPreview>[1]): Omit<Look, 'id'> {
  const button = document.createElement('button')
  button.className = 'pill'
  const name = document.createElement('span')
  name.textContent = label
  let drawn = ''
  return {
    button,
    draw: (current) => {
      const look = { expressionId: current.expression, shapeId: current.shape, colorId: current.color, ...part }
      const key = JSON.stringify(look)
      if (key === drawn) return
      drawn = key
      button.replaceChildren(frozenPreview(42, look), name)
    }
  }
}

function swatch(hex: string, label: string): Omit<Look, 'id'> {
  const button = document.createElement('button')
  button.className = 'swatch'
  button.style.background = hex
  button.style.color = markOn(hex)
  button.title = label
  button.setAttribute('aria-label', label)
  button.append(uiIcon('check', 16))
  return { button }
}

const LOOKS: Record<keyof Appearance, () => Look[]> = {
  expression: () => EXPRESSIONS.map(({ id }) => ({ id, ...miniature(EXPRESSION_LABELS[id] ?? id, { expressionId: id }) })),
  shape: () => SHAPES.map(({ id }) => ({ id, ...miniature(SHAPE_LABELS[id] ?? id, { shapeId: id }) })),
  color: () => COLORS.map(({ id, hex }) => ({ id, ...swatch(hex, COLOR_LABELS[id] ?? id) }))
}

/**
 * Fills `container` with one button per choice. They are built once, so the focus stays
 * where it is. Returns a function that shows the current look.
 */
export function addLooks(container: HTMLElement, kind: keyof Appearance, choose: (look: Partial<Appearance>) => void) {
  const looks = LOOKS[kind]()
  for (const { id, button } of looks) {
    button.type = 'button'
    button.dataset.id = id
    button.addEventListener('click', () => choose({ [kind]: id }))
  }
  container.replaceChildren(...looks.map((look) => look.button))
  return (current: Appearance) => {
    for (const { id, button, draw } of looks) {
      draw?.(current)
      button.classList.toggle('selected', id === current[kind])
      button.setAttribute('aria-pressed', String(id === current[kind]))
    }
  }
}
