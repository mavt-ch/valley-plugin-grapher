import type { IntegralAxes } from './MathText'

/** The coordinates a row of the 3D view is written in, unless it is written in x, y and z. */
export type System = 'cylindrical' | 'spherical'

export interface Coordinates {
  /** The three letters, as the row's tag shows them. */
  tag: string
  /** Shown in the empty last row. */
  placeholder: string
  /** The placeholders of each coordinate's empty range fields. */
  ranges: Readonly<Record<string, readonly [from: string, to: string]>>
  /** The variables of a double or triple integral and its volume element. */
  axes: IntegralAxes
}

export const XYZ = { tag: 'xyz' } as const

export const SYSTEMS: Readonly<Record<System, Coordinates>> = {
  cylindrical: {
    tag: 'rφz',
    placeholder: 'z = r^2',
    ranges: { r: ['0', '∞'], φ: ['0', '2π'], z: ['−∞', '∞'] },
    axes: { names: ['r', 'φ', 'z'], element: 'r' }
  },
  spherical: {
    tag: 'ρθφ',
    placeholder: 'ρ = 1 + cos(θ)',
    ranges: { θ: ['0', '2π'], φ: ['0', 'π'], ρ: ['0', '∞'] },
    axes: { names: ['ρ', 'θ', 'φ'], element: 'ρ² sin φ' }
  }
}

export const SYSTEM_IDS = Object.keys(SYSTEMS) as System[]

export const isSystem = (value: unknown): value is System => typeof value === 'string' && Object.hasOwn(SYSTEMS, value)
