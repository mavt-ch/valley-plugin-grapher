import { CurveIcon, CylinderIcon, FieldIcon, LevelsIcon, PlaneIcon, SphereIcon, SphericalIcon, SurfaceIcon, TableIcon, TangentIcon } from '../icons'
import type { Insert } from './types'

/** Insert-bar entries shared by the views; each view lists the ones its kernel mode accepts (`tests/inserts.test.tsx`). */
export const sum = (text: string, select: string, forms?: Insert['forms']): Insert => ({ id: 'sum', glyph: 'Σ', text, select, ...(forms ? { forms } : {}) })
export const prod = (text: string, select: string, forms?: Insert['forms']): Insert => ({ id: 'prod', glyph: '∏', text, select, ...(forms ? { forms } : {}) })
export const piecewise = (text: string, select: string, forms?: Insert['forms']): Insert => ({ id: 'piecewise', glyph: '{ }', text, select, ...(forms ? { forms } : {}) })
export const table: Insert = { id: 'table', glyph: TableIcon, text: 'table' }

export const curve: Insert = { id: 'curve', glyph: CurveIcon, text: '(cos t, sin(2t))', select: 'cos t, sin(2t)' }
export const integral: Insert = { id: 'int', glyph: '∫', text: 'int(sin(x), 0, π)', select: 'sin(x)' }
export const derivative: Insert = { id: 'derivative', glyph: 'f′', text: "f'(x)", needs: 'f(x) = x^3' }
export const tangent: Insert = { id: 'tangent', glyph: TangentIcon, text: 'tangent(x^2, 1)', select: 'x^2' }
export const field: Insert = { id: 'field', glyph: FieldIcon, text: 'F(x, y) = (-y, x)', select: '(-y, x)' }
export const levels: Insert = { id: 'levels', glyph: LevelsIcon, text: 'g(x, y) = x^2 - y^2', select: 'x^2 - y^2' }

export const psurface: Insert = { id: 'psurface', glyph: SurfaceIcon, text: '(u cos v, u sin v, v)', select: 'u cos v, u sin v, v' }
export const implicit3: Insert = { id: 'implicit3', glyph: SphereIcon, text: 'x^2 + y^2 + z^2 = 4', select: 'x^2 + y^2 + z^2' }
export const field3: Insert = { id: 'field3', glyph: FieldIcon, text: 'F(x, y, z) = (-y, x, 0)', select: '(-y, x, 0)' }
export const volume: Insert = {
  id: 'volume', glyph: '∬', text: 'int(6 - (x^2 + y^2) / 4, -3, 3, -3, 3)', select: '6 - (x^2 + y^2) / 4',
  forms: {
    cylindrical: { text: 'int(1, 0, 2, 0, 2π, r, 2)', select: '1' },
    spherical: { text: 'int(1, 0, 2, 0, 2π, 0, π/4)', select: '1' }
  }
}
export const cylinder: Insert = { id: 'cylindrical', glyph: CylinderIcon, text: 'r = 1 + cos(φ)', select: '1 + cos(φ)', system: 'cylindrical' }
export const sphere: Insert = { id: 'spherical', glyph: SphericalIcon, text: 'ρ = 1 + cos(θ)', select: '1 + cos(θ)', system: 'spherical' }
export const tplane: Insert = { id: 'tplane', glyph: PlaneIcon, text: 'tangent((x^2 + y^2) / 5 - 6, 3, 2)', select: '(x^2 + y^2) / 5 - 6' }
