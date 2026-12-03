/**
 * Views that became part of another one: Parametric joined Cartesian, Cylindrical and Spherical joined 3D, where each row
 * says which coordinates it is written in. Files, tabs and code blocks from before keep drawing what they drew.
 */
import type { System } from './coordinates'
import { WORDS } from './MathText'
import type { Row } from './model'
import { MODES, type Mode } from './views'

export interface LegacyView {
  into: Mode
  system?: System
  /** The rows of a sheet nobody had edited, as `text from to from2 to2`. */
  examples: readonly (readonly [text: string, from?: string, to?: string, from2?: string, to2?: string])[]
  /** Half the edge of the cube it opened with. */
  homeRange?: number
  /** Names that were free on it and mean something on the view it joined. */
  taken: readonly string[]
}

export const LEGACY_VIEWS: Readonly<Record<string, LegacyView>> = {
  parametric: { into: 'cartesian', examples: [['(cos(3t), sin(2t))'], ['(0.2t cos t, 0.2t sin t)', '0', '6π']], taken: [] },
  cylindrical: { into: 'space', system: 'cylindrical', examples: [['r = 1 + cos(φ)', '', '', '-4', '0'], ['z = φ / 2', '', '', '0', '3']], homeRange: 5, taken: ['t', 'u', 'v'] },
  spherical: { into: 'space', system: 'spherical', examples: [['ρ = 2', '', '', '0', 'π/4'], ['φ = π/4', '', '', '0', '2']], homeRange: 3, taken: ['t', 'u', 'v'] }
}

export const legacyView = (value: unknown): LegacyView | null => (typeof value === 'string' && Object.hasOwn(LEGACY_VIEWS, value) ? LEGACY_VIEWS[value] : null)

/** The view a saved view name stands for today. */
export function modeOf(value: unknown): Mode | null {
  if (MODES.includes(value as Mode)) return value as Mode
  return legacyView(value)?.into ?? null
}

/** A row of a sheet that joined another view, saying which coordinates it is written in. */
export const inSystem = (row: Row, system: System | undefined): Row => (system ? { ...row, system } : row)

interface Piece {
  start: number
  end: number
  /** The name as the kernel knows it, such as `a`, `α` or `a_1`. */
  name: string
}

const isLetter = (c: string | undefined): boolean => c !== undefined && c !== 'Σ' && /[A-Za-zΑ-ω]/.test(c)

/** The names an expression reads, and where: the kernel's lexer, which splits a run of letters into words and letters. */
function pieces(text: string): Piece[] {
  const found: Piece[] = []
  let at = 0
  while (at < text.length) {
    if (!isLetter(text[at])) { at++; continue }
    let end = at
    while (isLetter(text[end])) end++
    const run = text.slice(at, end)
    if (run === 'Re' || run === 'Im' || (/^(and|or)$/i.test(run) && text.slice(0, at).includes('{'))) { at = end; continue }
    while (at < end) {
      const rest = text.slice(at, end).toLowerCase()
      const word = WORDS.reduce<(typeof WORDS)[number] | null>((best, entry) => (rest.startsWith(entry[0]) && entry[0].length > (best?.[0].length ?? 0) ? entry : best), null)
      const length = word?.[0].length ?? 1
      if (!word || word[1].t === 'id') found.push({ start: at, end: at + length, name: word ? word[1].v : text[at] })
      at += length
    }
    const subscript = /^_(?:\{([A-Za-z0-9]+)\}|([A-Za-z0-9]+))/.exec(text.slice(end))
    const last = found[found.length - 1]
    if (subscript && last?.end === end) {
      last.end = end + subscript[0].length
      last.name += `_${subscript[1] ?? subscript[2]}`
    }
    at = subscript ? end + subscript[0].length : end
  }
  return found
}

/** Every name an expression reads. */
export const namesRead = (text: string): Set<string> => new Set(pieces(text).map((piece) => piece.name))

/** Gives a name another subscript wherever an expression reads it: `2ax` becomes `2a_{1}x`. */
export function renameIn(text: string, from: string, to: string): string {
  const subscript = to.slice(to.indexOf('_') + 1)
  return pieces(text).reverse().reduce((result, piece) => {
    if (piece.name !== from) return result
    const stem = text.slice(piece.start, piece.end).split('_')[0]
    return `${result.slice(0, piece.start)}${stem}_{${subscript}}${result.slice(piece.end)}`
  }, text)
}

export function renameInRow(row: Row, from: string, to: string): Row {
  const rename = (text: string): string => renameIn(text, from, to)
  return {
    ...row,
    text: rename(row.text),
    from: rename(row.from),
    to: rename(row.to),
    from2: rename(row.from2),
    to2: rename(row.to2),
    ...(row.step ? { step: rename(row.step) } : {}),
    ...(row.table ? { table: { ...row.table, cells: row.table.cells.map(([x, y]): [string, string] => [rename(x), rename(y)]) } } : {})
  }
}

const CONSTANTS = ['π', 'τ', 'e', '∞']
const COORDINATES = new Set(['x', 'y', 'z', 't', 'r', 'θ', ...CONSTANTS])
/** On a row in a system of its own φ and ρ are coordinates too; t was free on the views those rows come from. */
const SYSTEM_COORDINATES = new Set(['x', 'y', 'z', 'r', 'θ', 'ρ', 'φ', ...CONSTANTS])

/** The name a row defines (`a = 2`, `f(x) = x^2`), read from its text; a coordinate or a constant defines nothing. */
export function nameDefinedBy(row: Row): string | null {
  if (row.table) return null
  const [first] = pieces(row.text)
  if (!first || row.text.slice(0, first.start).trim() || (row.system ? SYSTEM_COORDINATES : COORDINATES).has(first.name)) return null
  return /^\s*(?:\([^()=<>≤≥]*\))?\s*:?=(?!=)/.test(row.text.slice(first.end)) ? first.name : null
}

/** A name with the first free subscript. */
function freeName(name: string, used: ReadonlySet<string>): string {
  const [stem, subscript = ''] = name.split('_')
  for (let k = 1; ; k++) {
    const candidate = `${stem}_${subscript}${k}`
    if (!used.has(candidate)) return candidate
  }
}

const namesIn = (rows: readonly Row[]): string[] => rows.flatMap((row) => [row.text, row.from, row.to, row.from2, row.to2, row.step ?? '', ...(row.table?.cells.flat() ?? [])].flatMap((text) => pieces(text).map((piece) => piece.name)))

/** The same definition, however it is spaced. */
const squeezed = (row: Row): string => row.text.replace(/\s+/g, '')

/**
 * `added` made ready to stand below `rows` on one sheet: a definition both hold word for word is kept once, and a name that
 * would collide (or that `taken` says means something there) gets a subscript wherever the added rows read it.
 */
export function withoutCollisions(rows: readonly Row[], added: readonly Row[], taken: readonly string[] = []): Row[] {
  const defined = new Map(rows.flatMap((row) => { const name = nameDefinedBy(row); return name ? [[name, row] as const] : [] }))
  const used = new Set([...namesIn(rows), ...namesIn(added)])
  let next = [...added]
  for (const row of added) {
    const name = nameDefinedBy(row)
    if (!name) continue
    const twin = defined.get(name)
    if (twin && squeezed(twin) === squeezed(row) && !taken.includes(name)) {
      next = next.filter((entry) => entry.id !== row.id)
    } else if (twin || taken.includes(name)) {
      const free = freeName(name, used)
      used.add(free)
      next = next.map((entry) => renameInRow(entry, name, free))
    }
  }
  return next
}
