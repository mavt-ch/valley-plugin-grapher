import { React } from '../../runtime'
import type { ReactElement } from 'react'
import { Svg, type IconProps } from '../../icons'
import type { SpaceView } from '../types'
import { cylinder, field3, implicit3, piecewise, prod, psurface, sphere, sum, tplane, volume } from '../inserts'

/** A cube in perspective. */
const Icon = (p: IconProps): ReactElement => (
  <Svg {...p}><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" /><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" /></Svg>
)

/**
 * Surfaces z = f(x, y), x = f(y, z), y = f(x, z), parametric surfaces, space curves and points in an orbiting cube, each
 * row in x, y and z or in cylindrical or spherical coordinates (`src/coordinates.ts`), so they meet in one picture. A
 * triple names what it is by its variables: u and v make a surface, t a curve, numbers a point. The fresh paraboloid shows
 * its level curves on the floor of the cube, and the empty row suggests its tangent plane at (3, 2) with the normal.
 */
export const space: SpaceView = {
  id: 'space',
  kernel: 4,
  canvas: 'space',
  icon: Icon,
  placeholder: 'tangent((x^2 + y^2) / 5 - 6, 3, 2)',
  examples: [{ text: 'z = (x^2 + y^2) / 5 - 6', floor: true }, ['(6cos t, 6sin t, t / 2)', '0', '6π']],
  inserts: [
    sum('sum(n, 1, 3, (x + y)^n / 20)', '(x + y)^n / 20', {
      cylindrical: { text: 'z = sum(n, 1, 3, r^n / 5)', select: 'r^n / 5' },
      spherical: { text: 'ρ = 2 + sum(n, 1, 3, cos(n θ) / n)', select: 'cos(n θ) / n' }
    }),
    prod('prod(n, 1, 2, x - n)', 'x - n', {
      cylindrical: { text: 'z = prod(n, 1, 2, r / n)', select: 'r / n' },
      spherical: { text: 'ρ = prod(n, 1, 2, 1 + φ / n)', select: '1 + φ / n' }
    }),
    cylinder, sphere, psurface, implicit3, field3, tplane, volume,
    piecewise('{x < 0: -x, x^2 / 5}', 'x < 0', {
      cylindrical: { text: 'r = {φ < π: 1, 2}', select: 'φ < π' },
      spherical: { text: 'ρ = {θ < π: 1, 2}', select: 'θ < π' }
    })
  ],
  systems: true,
  axisNames: ['x', 'y', 'z']
}
