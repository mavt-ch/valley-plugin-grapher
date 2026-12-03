import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockValleyApi, loadPackageWasm } from '@valley/plugin-testkit'
import { decodeMarkers, decodeOutcomes, encodeRows, loadPlotEngine, MARKER, SPACE, STRIDE, type PlotEngine } from '../src/engine'
import { markerKind } from '../src/GraphView'
import { createRow, type Row } from '../src/model'

let engine: PlotEngine
let module: Awaited<ReturnType<typeof loadPackageWasm>>

beforeAll(async () => {
  module = await loadPackageWasm(process.cwd(), 'plot')
  engine = await loadPlotEngine(createMockValleyApi({ manifest: { id: 'grapher' }, wasm: { modules: [module] } }).api)
})

/** Rows of the 3D view, all in one system. */
const inSystem = (system: Row['system'], ...entries: (string | Partial<Row>)[]): Row[] => sheet(...entries).map((row) => ({ ...row, system }))

function sheet(...entries: (string | Partial<Row>)[]): Row[] {
  const rows: Row[] = []
  for (const entry of entries) rows.push({ ...createRow(rows), ...(typeof entry === 'string' ? { text: entry } : entry) })
  return rows
}

describe('the plot kernel through api.wasm', () => {
  it('classifies every kind of row', () => {
    const analyses = engine.analyze('cartesian', sheet('y = a x + b', 'a = 2', 'b = a + 1', 'k x', '2 + 3', '(1, 2)', 'x^2 + y^2 = 4', 'x = y^2', 'f(u) = u^2', ''))
    expect(analyses.map((analysis) => analysis.kind)).toEqual(['function', 'param', 'param', 'error', 'value', 'point', 'implicit', 'function', 'definition', 'empty'])
    expect(analyses[0].axis).toBe('x')
    expect(analyses[1]).toMatchObject({ name: 'a', value: 2, slider: true })
    expect(analyses[2]).toMatchObject({ name: 'b', value: 3, slider: false })
    expect(analyses[3].error).toEqual({ key: 'error.unknown', param: 'k', missing: ['k'] })
    expect(analyses[4].value).toBe(5)
    expect(analyses[5]).toMatchObject({ x: 1, y: 2 })
    expect(analyses[7].axis).toBe('y')
    expect(analyses[8].name).toBe('f')
  })

  it('samples and marks on logarithmic axes as the canvas maps them', async () => {
    const { toScreenX, toScreenY } = await import('../src/draw')
    const view = { cx: 1, cy: 1, scale: 20, axes: 3 }
    const size = { width: 400, height: 300 }
    const paths = engine.sample('cartesian', sheet('y = x^2'), size.width, size.height, view)
    expect(paths).toHaveLength(1)
    const { points } = paths[0]
    for (let i = 0; i < points.length; i += STRIDE) {
      expect(points[i]).toBeCloseTo(toScreenX(view, size, points[i + 2]), 6)
      expect(points[i + 1]).toBeCloseTo(toScreenY(view, size, points[i + 3]), 6)
    }
    // y = x² meets y = 4x at x = 4 on log–log axes; x = 0 is off the scale.
    const crossing = engine.markers('cartesian', sheet('y = x^2', 'y = 4x'), 0, size.width, size.height, { ...view, cx: 0.5 })
    expect(crossing.filter((marker) => marker.kind & MARKER.intersection).map((marker) => marker.x)).toEqual([expect.closeTo(4, 9)])
  })

  it('samples a function in screen and world coordinates and traces it exactly', () => {
    const rows = sheet('y = x^2')
    const paths = engine.sample('cartesian', rows, 400, 300, { cx: 0, cy: 0, scale: 20 })
    expect(paths).toHaveLength(1)
    const { points } = paths[0]
    expect(points.length % STRIDE).toBe(0)
    for (let i = 0; i < points.length; i += STRIDE) {
      expect(points[i + 3]).toBeCloseTo(points[i + 2] ** 2, 9)
      expect(points[i]).toBeCloseTo((points[i + 2] * 20) + 200, 9)
    }
    expect(engine.evaluate('cartesian', rows, 0, 3)).toBe(9)
  })

  it('reads polar and parametric ranges', () => {
    const polar = engine.analyze('polar', sheet({ text: 'r = θ', from: '0', to: '4π' }, 'r = 1 + cos(t)', { text: 'r = 2', to: 'q' }))
    expect(polar[0]).toMatchObject({ kind: 'polar', from: 0 })
    expect(polar[0].to).toBeCloseTo(4 * Math.PI, 12)
    expect(polar[1].kind).toBe('polar')
    // A wrong bound keeps the row's kind, so its range fields stay, but nothing is drawn over it.
    expect(polar[2]).toMatchObject({ kind: 'polar', faults: [{ field: 'to', key: 'error.unknown', param: 'q', missing: ['q'] }] })
    expect(polar[0].faults).toBeUndefined()
    expect(engine.sample('polar', sheet({ text: 'r = 2', to: 'q' }), 400, 300, { cx: 0, cy: 0, scale: 20 })).toEqual([])
    expect(engine.analyze('polar', sheet({ text: 'r = 2', from: 'p', to: '2*' }))[0].faults?.map((fault) => [fault.field, fault.key])).toEqual([['from', 'error.unknown'], ['to', 'error.incomplete']])
    const curves = engine.analyze('cartesian', sheet('(cos t, sin t)', 'cos t'))
    expect(curves[0]).toMatchObject({ kind: 'curve', from: 0 })
    expect(curves[1].error?.key).toBe('error.pair')
  })

  it('analyses hidden rows but draws only visible ones', () => {
    const rows = sheet({ text: 'y = c', hidden: true }, 'c = 1', 'y = -c')
    expect(engine.analyze('cartesian', rows)[0].kind).toBe('function')
    const paths = engine.sample('cartesian', rows, 200, 100, { cx: 0, cy: 0, scale: 10 })
    expect(paths.map((path) => path.row)).toEqual([2])
  })

  it('keeps row text from breaking the separators', () => {
    expect(encodeRows(sheet('a\u001eb\u001fc')).split('\u001e')).toHaveLength(1)
    expect(decodeOutcomes('', 0)).toEqual([])
    expect(engine.analyze('cartesian', sheet('y = x\u001e2')).map((analysis) => analysis.kind)).toEqual(['function'])
  })

  it('retries the module after a failed first attempt', async () => {
    // A frame learns its declared modules from the host's first snapshot; an early request must not stick.
    const { api } = createMockValleyApi({ manifest: { id: 'grapher' }, wasm: { modules: [module] } })
    const instantiate = vi.fn(api.wasm.instantiate).mockRejectedValueOnce(new Error('WebAssembly module "plot" is not declared in config.runtime.wasm'))
    const flaky = { runtime: api.runtime, wasm: { ...api.wasm, instantiate } }
    await expect(loadPlotEngine(flaky)).rejects.toThrow('not declared')
    const retried = await loadPlotEngine(flaky)
    expect(retried.analyze('cartesian', sheet('x'))[0].kind).toBe('function')
    expect(await loadPlotEngine(flaky)).toBe(retried)
    expect(instantiate).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['sin(x°)', 30, 0.5],
    ['sin(x', Math.PI / 2, 1],
    ['y = (x+1)(x-1', 3, 8],
    ['y = |x - 2', 0, 2],
    ['x^2)', 3, 9],
    ['log_2 x', 8, 3],
    ['sqrt x', 9, 3],
    ['ln x', Math.E, 1],
    ['∛x', -8, -2],
    ['root(x, 3)', 27, 3],
    ['0,5x', 4, 2],
    ['x2 + 1', 3, 10],
    ['e^x', 0, 1],
    ['x⁻¹', 4, 0.25],
    ['Sin(x) + PI', 0, Math.PI],
    ['2^x^2', 2, 16],
    ['x/inf', 5, 0],
    ['f(x) := x^2', 3, 9]
  ] as const)('plots forgiving input %s', (text, x, expected) => {
    const rows = sheet(text)
    expect(engine.analyze('cartesian', rows)[0]).toMatchObject({ kind: 'function', axis: 'x' })
    expect(engine.evaluate('cartesian', rows, 0, x)).toBeCloseTo(expected, 9)
  })

  it('reads Greek letter names and loose pairs on every sheet', () => {
    expect(engine.analyze('polar', sheet('r = theta / 2', 'r = 1 + Cos(Theta'))).toMatchObject([{ kind: 'polar' }, { kind: 'polar' }])
    expect(engine.analyze('cartesian', sheet('(cos t, sin t'))[0].kind).toBe('curve')
    expect(engine.analyze('cartesian', sheet('y = phi x'))[0].error).toMatchObject({ key: 'error.unknown', missing: ['φ'] })
  })

  it('analyses and renders 3D sheets', () => {
    const rows = sheet('y^2 + x^2 + y^2', { text: '(5cos t, 5sin t, t/2)', to: '4π' }, '(1, 2, 3)', 'x = y z', '(1, 2)')
    expect(engine.analyze('space', rows).map((row) => row.kind)).toEqual(['surface', 'curve3', 'point3', 'surface', 'error'])
    expect(engine.analyze('space', rows)[3].axis).toBe('x')
    const records = engine.space('space', rows, 600, 400, { yaw: -0.6, pitch: 0.45, range: 10 })
    const complex = sheet('w = z^2 / 4', 'f(z) = 1 / z', 'Im(z^2)', '1 + i', 'z > 1')
    expect(engine.analyze('complexSpace', complex).map((row) => row.kind)).toEqual(['csurface', 'csurface', 'csurface', 'cpoint', 'error'])
    const coloured = engine.space('complexSpace', complex, 600, 400, { yaw: -0.6, pitch: 0.45, range: 10 })
    expect(coloured.filter((record) => record.kind === SPACE.huePolygon).length).toBeGreaterThan(1000)
    expect(coloured.filter((record) => record.kind === SPACE.point).map((record) => record.row)).toEqual([3])
    const kinds = new Map<number, number>()
    for (const record of records) kinds.set(record.kind, (kinds.get(record.kind) ?? 0) + 1)
    expect(kinds.get(SPACE.box)).toBe(12)
    expect(kinds.get(SPACE.axisName)).toBe(3)
    expect(kinds.get(SPACE.polygon)).toBeGreaterThan(1000)
    expect(kinds.get(SPACE.segment)).toBeGreaterThan(300)
    expect(kinds.get(SPACE.point)).toBe(1)
    const firstItem = records.findIndex((record) => record.kind < SPACE.box)
    expect(records.slice(firstItem).every((record) => record.kind < SPACE.box)).toBe(true)
    for (const record of records) for (let i = 0; i < record.points.length; i += 2) {
      expect(record.points[i]).toBeGreaterThanOrEqual(0)
      expect(record.points[i]).toBeLessThanOrEqual(600)
    }
  })

  it('reads triples in u and v as parametric surfaces and keeps every other triple as it was', () => {
    const torus = '((2 + cos v) cos u, (2 + cos v) sin u, sin v)'
    const mobius = { text: '((1 + v/2 cos(u/2)) cos u, (1 + v/2 cos(u/2)) sin u, v/2 sin(u/2))', from2: '-1', to2: '1' }
    const rows = sheet(torus, mobius, { text: '(u cos v, u sin v, v)', from: '-2', to: '2' }, '(u cos v, u sin v, u)', '(cos t, sin t, t)', '(1, 2, 3)', '(u, 1, 2)', { text: torus, to2: 'q' })
    const analyses = engine.analyze('space', rows)
    expect(analyses.map((row) => row.kind)).toEqual(['psurface', 'psurface', 'psurface', 'psurface', 'curve3', 'point3', 'error', 'psurface'])
    expect(analyses[0]).toMatchObject({ over: ['u', 'v'], from: 0, from2: 0 })
    expect(analyses[0].to2).toBeCloseTo(2 * Math.PI, 12)
    expect(analyses[1]).toMatchObject({ from2: -1, to2: 1 })
    expect(analyses[2]).toMatchObject({ from: -2, to: 2 })
    expect(analyses[6].error).toMatchObject({ key: 'error.unknown', missing: ['u'] })
    expect(analyses[7].faults).toMatchObject([{ field: 'to2', key: 'error.unknown', missing: ['q'] }])
    // A sheet that defines u and v keeps the triple a point at their values.
    expect(engine.analyze('space', sheet('(u cos v, u sin v, v)', 'u = 2', 'v = 0'))[0]).toMatchObject({ kind: 'point3', x: 2, y: 0, z: 0 })
    const records = engine.space('space', rows, 600, 400, { yaw: -0.6, pitch: 0.45, range: 4 })
    for (const row of [0, 1, 2, 3]) expect(records.filter((record) => record.kind === SPACE.polygon && record.row === row).length).toBeGreaterThan(1000)
    for (const record of records) for (let i = 0; i < record.points.length; i += 2) {
      expect(record.points[i]).toBeGreaterThanOrEqual(0)
      expect(record.points[i]).toBeLessThanOrEqual(600)
    }
  })

  it('reads other equations in x, y and z as implicit surfaces and keeps explicit ones on the grid', () => {
    const rows = sheet('x^2 + y^2 + z^2 = 4', 'x^2 + y^2 = z^2', 'x^2/4 + y^2 + z^2/9 = 1', 'x^2 + y^2 - z^2 = 1', 'z^2 - x^2 - y^2 = 1', 'z = x y / 4', 'x^2 + y^2 + z^2 < 4', 'x^2 + y^2 = k')
    const analyses = engine.analyze('space', rows)
    expect(analyses.map((row) => row.kind)).toEqual(['implicit3', 'implicit3', 'implicit3', 'implicit3', 'implicit3', 'surface', 'error', 'error'])
    expect(analyses[7].error).toMatchObject({ key: 'error.unknown', missing: ['k'] })
    const camera = { yaw: -0.6, pitch: 0.45, range: 4 }
    const records = engine.space('space', rows, 600, 400, camera)
    for (const row of [0, 1, 2, 3, 4]) expect(records.filter((record) => record.kind === SPACE.polygon && record.row === row).length).toBeGreaterThan(300)
    expect(records.filter((record) => record.kind === SPACE.polygon && record.row === 5).length).toBe(64 * 64)
    for (const record of records) for (let i = 0; i < record.points.length; i += 2) {
      expect(record.points[i]).toBeGreaterThanOrEqual(0)
      expect(record.points[i]).toBeLessThanOrEqual(600)
    }
    // Orbiting projects the same surfaces again; depth order puts the far side first.
    const orbited = engine.space('space', rows, 600, 400, { ...camera, yaw: 0.9 })
    expect(orbited.filter((record) => record.kind === SPACE.polygon).length).toBe(records.filter((record) => record.kind === SPACE.polygon).length)
  })

  it('reads cylindrical rows with two ranges and draws them inside the cube', () => {
    const rows = inSystem('cylindrical', 'r = 2', 'z = r^2', { text: 'r = 1 + cos(phi)', from: '0', to: 'π', from2: '-1', to2: '2' }, 'z = φ / 2', 'rho = theta', '(1, 0, 2)', 'a = 3', 'x = 1', { text: 'r = 2', from2: 'q' })
    const analyses = engine.analyze('space', rows)
    expect(analyses.map((row) => row.kind)).toEqual(['coords', 'coords', 'coords', 'coords', 'coords', 'point3', 'param', 'implicit3', 'coords'])
    expect(analyses[0]).toMatchObject({ given: 'r', over: ['φ', 'z'], from: 0, from2: -Infinity, to2: Infinity })
    expect(analyses[0].to).toBeCloseTo(2 * Math.PI, 12)
    expect(analyses[1]).toMatchObject({ given: 'z', over: ['φ', 'r'], from2: 0, to2: Infinity })
    expect(analyses[2]).toMatchObject({ given: 'r', from: 0, from2: -1, to2: 2 })
    expect(analyses[2].to).toBeCloseTo(Math.PI, 12)
    expect(analyses[4]).toMatchObject({ given: 'r', over: ['φ', 'z'] })
    expect(analyses[5]).toMatchObject({ x: 1, y: 0, z: 2 })
    expect(analyses[8].faults).toMatchObject([{ field: 'from2', key: 'error.unknown', missing: ['q'] }])
    const records = engine.space('space', rows, 600, 400, { yaw: -0.6, pitch: 0.45, range: 5 })
    for (const row of [0, 1, 2, 3, 4]) expect(records.filter((record) => record.kind === SPACE.polygon && record.row === row).length).toBeGreaterThan(500)
    expect(records.filter((record) => record.kind === SPACE.point).map((record) => record.row)).toEqual([5])
    for (const record of records) for (let i = 0; i < record.points.length; i += 2) {
      expect(record.points[i]).toBeGreaterThanOrEqual(0)
      expect(record.points[i]).toBeLessThanOrEqual(600)
    }
  })

  it('reads spherical rows in the mathematics convention and draws them inside the cube', () => {
    const rows = inSystem('spherical', 'ρ = 2', 'rho = 1 + cos(theta)', { text: 'φ = π/4', from2: '0', to2: '2' }, 'θ = π/3', 'r = 1', '(1, 0, 0)', 'z = 1', { text: 'ρ = 2', to2: '4' })
    const analyses = engine.analyze('space', rows)
    expect(analyses.map((row) => row.kind)).toEqual(['coords', 'coords', 'coords', 'coords', 'coords', 'point3', 'implicit3', 'coords'])
    expect(analyses[0]).toMatchObject({ given: 'ρ', over: ['θ', 'φ'], from: 0, from2: 0 })
    expect(analyses[0].to2).toBeCloseTo(Math.PI, 12)
    expect(analyses[2]).toMatchObject({ given: 'φ', over: ['θ', 'ρ'], from2: 0, to2: 2 })
    expect(analyses[3]).toMatchObject({ given: 'θ', over: ['φ', 'ρ'], to2: Infinity })
    expect(analyses[4].given).toBe('ρ')
    expect(analyses[5]).toMatchObject({ x: 0, y: 0, z: 1 })
    expect(analyses[7]).toMatchObject({ from2: 0, to2: 4 })
    const records = engine.space('space', rows, 600, 400, { yaw: -0.6, pitch: 0.45, range: 3 })
    for (const row of [0, 1, 2, 3, 4]) expect(records.filter((record) => record.kind === SPACE.polygon && record.row === row).length).toBeGreaterThan(500)
    expect(records.filter((record) => record.kind === SPACE.point).map((record) => record.row)).toEqual([5])
  })

  it('draws rows in different coordinates on one sheet, with shared sliders', () => {
    const rows = [...sheet('z = a x / 4', 'a = 2'), ...inSystem('cylindrical', 'r = a', '(a, t, t / 4)', 'r^2 + z^2 = 9'), ...inSystem('spherical', 'ρ = a', 'φ = π/4', '(1, 0, 0)')]
    expect(engine.analyze('space', rows).map((row) => row.kind)).toEqual(['surface', 'param', 'coords', 'curve3', 'implicit3', 'coords', 'coords', 'point3'])
    const records = engine.space('space', rows, 600, 400, { yaw: -0.6, pitch: 0.45, range: 4 })
    for (const row of [0, 2, 4, 5, 6]) expect(records.filter((record) => record.kind === SPACE.polygon && record.row === row).length, `row ${row}`).toBeGreaterThan(500)
    expect(records.filter((record) => record.kind === SPACE.segment && record.row === 3).length).toBeGreaterThan(50)
    // The same text is read in each row's own coordinates.
    const [plain, cylindrical, spherical] = engine.analyze('space', [...sheet('r = 2'), ...inSystem('cylindrical', 'r = 2'), ...inSystem('spherical', 'r = 2')])
    expect([plain.kind, cylindrical.given, spherical.given]).toEqual(['error', 'r', 'ρ'])
    // Only the 3D view knows the systems.
    expect(engine.analyze('cartesian', inSystem('spherical', 'y = φ x', 'φ = 2')).map((row) => row.kind)).toEqual(['function', 'param'])
  })

  it('reads complex numbers in every notation and draws relations as regions', () => {
    const rows = sheet('w = 2e^(iπ/3)', 'cos(φ) + i sin(φ)', 'φ = 0.8', '3 - 2i', '|z + 2| < 3', '|z - w| = 1', 'Re(z) ≥ 1', 'z^2')
    const analyses = engine.analyze('complex', rows)
    expect(analyses.map((row) => row.kind)).toEqual(['cpoint', 'cpoint', 'param', 'cpoint', 'region', 'implicit', 'region', 'error'])
    expect(analyses[0].name).toBe('w')
    expect(analyses[0].x).toBeCloseTo(1, 12)
    expect(analyses[0].y).toBeCloseTo(Math.sqrt(3), 12)
    expect(analyses[3]).toMatchObject({ x: 3, y: -2 })
    expect(analyses[4].strict).toBe(true)
    expect(analyses[6].strict).toBe(false)
    expect(analyses[7].error?.key).toBe('error.relation')
    const paths = engine.sample('complex', rows, 400, 300, { cx: 0, cy: 0, scale: 20 })
    const disk = paths.filter((path) => path.row === 4)
    expect(disk.some((path) => path.kind === 'region')).toBe(true)
    expect(disk.filter((path) => path.kind === 'line')).toHaveLength(1)
    for (const path of disk.filter((path) => path.kind === 'region')) {
      for (let i = 0; i < path.points.length; i += STRIDE) expect(Math.hypot(path.points[i + 2] + 2, path.points[i + 3])).toBeLessThan(3.3)
    }
  })

  it('draws vector fields as centred arrows in the plane and in space', () => {
    const rows = sheet('F(x, y) = (-y, x)', '(y, -x)', '(1, 2)', '(x, t)', 'G(x) = (x, 1)', 'f(x, y) = x y', 'f(2, 3)')
    expect(engine.analyze('cartesian', rows).map((row) => row.kind)).toEqual(['field', 'field', 'point', 'error', 'error', 'contour', 'value'])
    expect(engine.analyze('cartesian', rows)[4].error?.key).toBe('error.field')
    expect(engine.analyze('cartesian', rows)[6].value).toBe(6)
    const paths = engine.sample('cartesian', rows, 400, 300, { cx: 0, cy: 0, scale: 20 }).filter((path) => path.row === 0)
    expect(paths.length).toBeGreaterThan(250)
    for (const path of paths) {
      expect(path.kind).toBe('arrow')
      expect(path.points.length).toBe(2 * STRIDE)
      const [tx, ty, hx, hy] = [path.points[0], path.points[1], path.points[STRIDE], path.points[STRIDE + 1]]
      expect(Math.hypot(hx - tx, hy - ty)).toBeLessThanOrEqual(0.9 * 20 + 1e-9)
      expect(path.points[STRIDE + 4]).toBeGreaterThan(0)
      expect(path.points[STRIDE + 4]).toBeLessThanOrEqual(1)
    }
    const space = sheet('F(x, y, z) = (-y, x, z / 4)', '(0, 0, 1 + 0z)', 'F(x, y) = (1, 2)')
    expect(engine.analyze('space', space).map((row) => row.kind)).toEqual(['field3', 'field3', 'error'])
    const records = engine.space('space', space, 600, 400, { yaw: -0.6, pitch: 0.45, range: 10 })
    expect(records.filter((record) => record.kind === SPACE.arrow && record.row === 0)).toHaveLength(342)
    expect(records.filter((record) => record.kind === SPACE.arrow && record.row === 1).every((record) => record.value === 1 && record.points.length === 4)).toBe(true)
  })

  it('gives a flowing field the ways of its particles and leaves a still field alone', () => {
    const view = { cx: 0, cy: 0, scale: 20 }
    const plane = (flow: boolean) => engine.sample('cartesian', sheet({ text: 'F(x, y) = (-y, x)', ...(flow ? { flow: true } : {}) }), 400, 300, view)
    const of = (paths: ReturnType<typeof plane>, kind: string) => paths.filter((path) => path.kind === kind)
    expect(of(plane(false), 'stream')).toEqual([])
    expect(of(plane(true), 'arrow')).toEqual(of(plane(false), 'arrow'))
    const streams = of(plane(true), 'stream')
    expect(streams.length).toBeGreaterThan(200)
    for (const { points } of streams) {
      expect(points[2]).toBeGreaterThanOrEqual(0)
      expect(points[2]).toBeLessThan(1)
      const radius = (k: number): number => Math.hypot(points[k * STRIDE] - 200, points[k * STRIDE + 1] - 150)
      expect(radius(points.length / STRIDE - 1)).toBeCloseTo(radius(0), 0)
    }
    const camera = { yaw: -0.6, pitch: 0.45, range: 10 }
    const space = (flow: boolean) => engine.space('space', sheet({ text: '(-y, x, 1)', ...(flow ? { flow: true } : {}) }), 600, 400, camera).filter((record) => record.kind === SPACE.stream)
    expect(space(false)).toEqual([])
    expect(space(true).length).toBeGreaterThan(300)
    expect(space(true).every((record) => record.points.length % 4 === 0 && record.value >= 0 && record.value < 1)).toBe(true)
    // The ways do not depend on time, so a frame costs no evaluation.
    expect(space(true)).toEqual(space(true))
  })

  it('draws double and triple integrals as solids with their values', () => {
    const rows = sheet('int(4 - x^2 - y^2, -1, 1, -1, 1)', 'int(1, 0, 2, 0, 3, 0, 4)', 'int(1, -2, 2, -sqrt(4 - x^2), sqrt(4 - x^2), -sqrt(4 - x^2 - y^2), sqrt(4 - x^2 - y^2))', 'int(1, 0, a, 0, 1)', 'int(x, 0, 1, 2, 3)', 'int(x y, 0, 1, 0, x)', 'int(x y, 0, 1, 0, 1, 0)')
    const analyses = engine.analyze('space', rows)
    expect(analyses.map((row) => row.kind)).toEqual(['volume', 'volume', 'volume', 'error', 'volume', 'volume', 'error'])
    expect(analyses[0]).toMatchObject({ triple: false })
    expect(analyses[0].value).toBeCloseTo(40 / 3, 9)
    expect(analyses[1]).toMatchObject({ value: 24, triple: true })
    expect(analyses[2].value).toBeCloseTo(32 * Math.PI / 3, 3)
    expect(analyses[3].error).toEqual({ key: 'error.unknown', param: 'a', missing: ['a'] })
    expect(analyses[4].value).toBeCloseTo(0.5, 9)
    expect(analyses[5].value).toBeCloseTo(0.125, 9)
    expect(analyses[6].error?.key).toBe('error.arity')
    const records = engine.space('space', rows, 600, 400, { yaw: -0.6, pitch: 0.45, range: 10 })
    for (const row of [0, 1, 2]) {
      expect(records.filter((record) => record.kind === SPACE.polygon && record.row === row).length).toBeGreaterThanOrEqual(2 * 24 * 24)
      expect(records.filter((record) => record.kind === SPACE.segment && record.row === row).length).toBeGreaterThan(24)
    }
    // Cylindrical and spherical rows integrate over their own coordinates with the volume element.
    const cylindrical = inSystem('cylindrical', 'int(1, 0, 2, 0, 2π, 0, 3)', 'int(4 - r^2, 0, 2, 0, 2π)', 'int(1, 0, 2, 0, 2π, r, 2)')
    const round = engine.analyze('space', cylindrical)
    expect(round.map((row) => row.kind)).toEqual(['volume', 'volume', 'volume'])
    expect(round[0].value).toBeCloseTo(12 * Math.PI, 8)
    expect(round[1].value).toBeCloseTo(8 * Math.PI, 8)
    expect(round[2].value).toBeCloseTo(8 * Math.PI / 3, 8)
    expect(engine.space('space', cylindrical, 600, 400, { yaw: -0.6, pitch: 0.45, range: 4 }).filter((record) => record.kind === SPACE.polygon && record.row === 0).length).toBeGreaterThan(2000)
    const spherical = inSystem('spherical', 'int(1, 0, 2, 0, 2π, 0, π)', 'int(1, 0, 2, 0, 2π)')
    const ball = engine.analyze('space', spherical)
    expect(ball[0]).toMatchObject({ kind: 'volume', triple: true })
    expect(ball[0].value).toBeCloseTo(32 * Math.PI / 3, 8)
    expect(ball[1].error?.key).toBe('error.unsupported')
    expect(engine.space('space', spherical, 600, 400, { yaw: -0.6, pitch: 0.45, range: 4 }).filter((record) => record.kind === SPACE.polygon && record.row === 0).length).toBeGreaterThan(1000)
    // On a flat sheet the same rows are plain values.
    const flat = engine.analyze('cartesian', sheet('int(x y, 0, 1, 0, 2)', '2 int(1, 0, 1, 0, 1, 0, 1)'))
    expect(flat.map((row) => row.kind)).toEqual(['value', 'value'])
    expect(flat[0].value).toBeCloseTo(1, 12)
    expect(flat[1].value).toBeCloseTo(2, 12)
  })

  it('draws the level curves of f(x, y) with their levels and on the floor under a surface', () => {
    const rows = sheet('f(x, y) = x^2 + y^2', { text: 'g(x, y) = x', step: '2.5' }, { text: 'h(x, y) = y', step: '-1' }, { text: 'k(x, y) = x y', levels: 4 })
    const analyses = engine.analyze('cartesian', rows)
    expect(analyses.map((row) => row.kind)).toEqual(['contour', 'contour', 'contour', 'contour'])
    expect(analyses[0].name).toBe('f')
    expect(analyses[2].faults).toMatchObject([{ field: 'step', key: 'error.step' }])
    const paths = engine.sample('cartesian', rows, 400, 300, { cx: 0, cy: 0, scale: 20 })
    const circles = paths.filter((path) => path.row === 0)
    expect(circles.length).toBeGreaterThan(3)
    for (const path of circles) {
      expect(path.kind).toBe('contour')
      const level = path.points[4]
      expect(level % 20).toBe(0)
      for (let i = 0; i < path.points.length; i += STRIDE) expect(Math.abs(path.points[i + 2] ** 2 + path.points[i + 3] ** 2 - level)).toBeLessThan(0.5)
    }
    expect([...new Set(paths.filter((path) => path.row === 1).map((path) => path.points[4]))]).toEqual([-10, -7.5, -5, -2.5, 0, 2.5, 5, 7.5, 10])
    expect(new Set(paths.filter((path) => path.row === 3).map((path) => path.points[4])).size).toBeLessThanOrEqual(4)
    const space = sheet({ text: 'z = (x^2 + y^2) / 5 - 6', floor: true }, 'z = x y / 10', { text: 'f(x, y) = x - y', floor: true, levels: 3 })
    expect(engine.analyze('space', space).map((row) => row.kind)).toEqual(['surface', 'surface', 'surface'])
    const records = engine.space('space', space, 600, 400, { yaw: -0.6, pitch: 0.45, range: 10 })
    expect(records.filter((record) => record.kind === SPACE.contour && record.row === 0).length).toBeGreaterThan(200)
    expect(records.filter((record) => record.kind === SPACE.contour && record.row === 1)).toHaveLength(0)
    expect(new Set(records.filter((record) => record.kind === SPACE.contour && record.row === 2).map((record) => record.value)).size).toBeLessThanOrEqual(3)
  })

  it('differentiates defined functions exactly at every point and zoom', () => {
    const rows = sheet('f(x) = sin x', "f'(x)", "f''(x)", 'g(x) = x^3', "g'(x)", "y = f'(x) + 1", "g''(2)")
    expect(engine.analyze('cartesian', rows).map((row) => row.kind)).toEqual(['function', 'function', 'function', 'function', 'function', 'function', 'value'])
    expect(engine.analyze('cartesian', rows)[6].value).toBeCloseTo(12, 12)
    const expected: Record<number, (x: number) => number> = { 1: Math.cos, 2: (x) => -Math.sin(x), 4: (x) => 3 * x * x, 5: (x) => Math.cos(x) + 1 }
    for (const view of [{ cx: 0, cy: 0, scale: 20 }, { cx: 3, cy: 0, scale: 5000 }, { cx: 1e4, cy: 0, scale: 0.05 }, { cx: -2, cy: 1, scale: 1e6 }]) {
      const paths = engine.sample('cartesian', rows, 400, 300, view)
      for (const [row, derivative] of Object.entries(expected)) {
        const points = paths.filter((path) => path.row === Number(row)).flatMap((path) => Array.from({ length: path.points.length / STRIDE }, (_, k) => [path.points[k * STRIDE + 2], path.points[k * STRIDE + 3]]))
        for (const [x, y] of points) expect(Math.abs(y - derivative(x))).toBeLessThan(1e-9 * Math.max(1, Math.abs(y)))
      }
    }
    expect(engine.evaluate('cartesian', rows, 4, 2)).toBeCloseTo(12, 12)
    const errors = engine.analyze('cartesian', sheet("k'(x)", "f''''(x)", 'f(x) = x', 'p(x, y) = x', "p'(x)"))
    expect(errors.map((row) => row.error?.key)).toEqual(['error.derivative', 'error.prime', undefined, undefined, 'error.derivative'])
  })

  it('integrates to the signed value and shades the area between the curve and the axis', () => {
    const rows = sheet('f(x) = x^2 - 1', 'int(f, -2, 3)', '∫(sin x, 0, π)', 'integral(f, 1, 1)', 'int(f, 1, -1)', 'int(f, 0, b)', 'int(q, 0, 1)', 'int(e^(-x^2), -inf, inf)')
    const analyses = engine.analyze('cartesian', rows)
    expect(analyses.slice(1, 5).map((row) => row.kind)).toEqual(['integral', 'integral', 'integral', 'integral'])
    expect(analyses[1].value).toBeCloseTo(20 / 3, 12)
    expect(analyses[1]).toMatchObject({ from: -2, to: 3 })
    expect(analyses[2].value).toBeCloseTo(2, 12)
    expect(analyses[3].value).toBe(0)
    expect(analyses[4].value).toBeCloseTo(4 / 3, 12)
    expect(analyses[5].error).toEqual({ key: 'error.unknown', param: 'b', missing: ['b'] })
    expect(analyses[6].error?.key).toBe('error.function')
    expect(analyses[7].value).toBeCloseTo(Math.sqrt(Math.PI), 9)
    const regions = engine.sample('cartesian', rows, 400, 300, { cx: 0, cy: 0, scale: 20 }).filter((path) => path.row === 1)
    expect(regions.map((path) => path.kind)).toEqual(['region'])
    const { points } = regions[0]
    for (let i = STRIDE; i < points.length - STRIDE; i += STRIDE) {
      expect(points[i + 2]).toBeGreaterThanOrEqual(-2)
      expect(points[i + 2]).toBeLessThanOrEqual(3)
      expect(points[i + 3]).toBeCloseTo(points[i + 2] ** 2 - 1, 9)
    }
    expect([points[3], points[points.length - STRIDE + 3]]).toEqual([0, 0])
  })

  it('draws a tangent through its point and moves it with its slider', () => {
    const rows = (a: string) => sheet('f(x) = x^3', 'tangent(f, a)', `a = ${a}`, 'tangent(|x|, 0)')
    const analyses = engine.analyze('cartesian', rows('1'))
    expect(analyses[1]).toMatchObject({ kind: 'tangent', slope: 3, intercept: -2, x: 1, y: 1 })
    expect(analyses[3].error).toMatchObject({ key: 'error.tangent', param: 'x = 0' })
    expect(engine.analyze('cartesian', rows('-2'))[1]).toMatchObject({ slope: 12, intercept: 16, x: -2, y: -8 })
    const paths = engine.sample('cartesian', rows('0.5'), 400, 300, { cx: 0, cy: 0, scale: 20 }).filter((path) => path.row === 1)
    expect(paths.map((path) => path.kind)).toEqual(['line', 'point'])
    expect(Array.from(paths[1].points.slice(2, 4))).toEqual([0.5, 0.125])
    const line = paths[0].points
    expect((line[STRIDE + 3] - line[3]) / (line[STRIDE + 2] - line[2])).toBeCloseTo(0.75, 12)
    expect(engine.analyze('cartesian', sheet('tangent(g, 1)'))[0].error).toMatchObject({ key: 'error.function', param: 'g' })
  })

  it('draws a tangent plane with its point and normal in 3D and leaves the normal out when asked', () => {
    const rows = sheet('f(x, y) = x^2 - y^2', 'tangent(f, a, 1)', 'a = 2', { text: 'tangent(x y / 4, 1, -2)', normal: false }, 'tangent(f, 1)', 'tangent(sqrt(x^2 + y^2), 0, 0)')
    const analyses = engine.analyze('space', rows)
    expect(analyses[1]).toMatchObject({ kind: 'tplane', gradient: [4, -2], x: 2, y: 1, z: 3 })
    expect(analyses[3]).toMatchObject({ kind: 'tplane', gradient: [-0.5, 0.25], x: 1, y: -2, z: -0.5 })
    expect(analyses[4].error?.key).toBe('error.arity')
    expect(analyses[5].error).toMatchObject({ key: 'error.tangent', param: '(0, 0)' })
    const records = engine.space('space', rows, 600, 400, { yaw: -0.6, pitch: 0.45, range: 10 })
    expect(records.filter((record) => record.kind === SPACE.polygon && record.row === 1)).toHaveLength(144)
    expect(records.filter((record) => record.kind === SPACE.vector).map((record) => record.row)).toEqual([1])
    expect(records.filter((record) => record.kind === SPACE.point).map((record) => record.row).sort()).toEqual([1, 3])
    expect(encodeRows(rows).split('\u001e')[3].split('\u001f')[9]).toBe('0')
  })

  it('adds and multiplies over an index range with a slider for the last index', () => {
    const rows = (n: string) => sheet(`N = ${n}`, 'sum(n, 0, N, (-1)^n x^(2n+1) / (2n+1)!)', 'Σ(n, 0, N, x^n / n!)', '4/π · sum(k, 0, N, sin((2k+1)x) / (2k+1))', 'prod(k, 1, 5, k)', '∏(k, 1, N, k)', 'sum(k, 1, 10^6, k)', 'f(x) = sum(n, 0, N, x^n / n!)', "f'(x)", 'int(f, 0, 1)')
    const analyses = engine.analyze('cartesian', rows('12'))
    expect(analyses.map((row) => row.kind)).toEqual(['param', 'function', 'function', 'function', 'value', 'value', 'error', 'function', 'function', 'integral'])
    expect(analyses[4].value).toBe(120)
    expect(analyses[5].value).toBe(479001600)
    expect(analyses[6].error).toMatchObject({ key: 'error.terms', param: '1000000' })
    expect(analyses[9].value).toBeCloseTo(Math.E - 1, 9)
    expect(engine.evaluate('cartesian', rows('12'), 1, 2)).toBeCloseTo(Math.sin(2), 9)
    expect(engine.evaluate('cartesian', rows('12'), 2, 1.5)).toBeCloseTo(Math.exp(1.5), 6)
    expect(engine.evaluate('cartesian', rows('12'), 8, 1.5)).toBeCloseTo(Math.exp(1.5), 6)
    // Bounds are rounded: a slider at 2.4 sums three terms of e^x.
    expect(engine.evaluate('cartesian', rows('2.4'), 2, 1)).toBeCloseTo(2.5, 12)
    expect(engine.evaluate('cartesian', rows('200'), 3, 1)).toBeCloseTo(1, 2)
    const undefinedN = engine.analyze('cartesian', sheet('sum(n, 0, N, x^n / n!)'))
    expect(undefinedN[0].error).toEqual({ key: 'error.unknown', param: 'N', missing: ['N'] })
    const paths = engine.sample('cartesian', rows('5'), 400, 300, { cx: 0, cy: 0, scale: 40 }).filter((path) => path.row === 2)
    expect(paths.length).toBeGreaterThan(0)
  })

  it('draws piecewise functions branch by branch with clean breaks at jumps', () => {
    const rows = sheet('{x < 0: −x, x ≥ 0: x^2}', 'y = {x < 1: x, x + 3}', 'f(x) = {0 ≤ x < 2: x, 2 ≤ x <= 4: 4 - x}', "f'(x)", 'int(f, 0, 4)', '{x: 1}')
    const analyses = engine.analyze('cartesian', rows)
    expect(analyses.map((row) => row.kind)).toEqual(['function', 'function', 'function', 'function', 'integral', 'error'])
    expect(analyses[4].value).toBeCloseTo(4, 9)
    expect(analyses[5].error?.key).toBe('error.condition')
    expect(engine.evaluate('cartesian', rows, 0, -3)).toBe(3)
    expect(engine.evaluate('cartesian', rows, 1, 2)).toBe(5)
    expect(engine.evaluate('cartesian', rows, 3, 3)).toBe(-1)
    expect(engine.evaluate('cartesian', rows, 2, 5)).toBeNaN()
    const paths = engine.sample('cartesian', rows, 400, 300, { cx: 0, cy: 0, scale: 20 })
    expect(paths.filter((path) => path.row === 0)).toHaveLength(1)
    const jump = paths.filter((path) => path.row === 1)
    expect(jump).toHaveLength(2)
    const left = jump[0].points
    expect(left[left.length - STRIDE + 2]).toBeCloseTo(1, 3)
    expect(jump[1].points[2]).toBeCloseTo(1, 3)
    for (const path of jump) for (let i = STRIDE; i < path.points.length; i += STRIDE) expect(Math.abs(path.points[i + 1] - path.points[i + 1 - STRIDE])).toBeLessThan(8)
  })

  it('draws tables of points with an optional line and reports cells that are not numbers', () => {
    const table = { head: ['x', 'y'] as [string, string], cells: [['0', '1'], ['1,5', 'a'], ['', ''], ['3', 'q'], ['4', '6']] as [string, string][] }
    const rows = sheet('a = 2', { table, connect: true }, '[(1, 2), (3, 4)]', { table: { head: ['x', 'y'], cells: [] } })
    const encoded = encodeRows(rows).split('\u001e')[1].split('\u001f')
    expect(encoded.slice(10, 14)).toEqual(['1', '0\u001d1\u001d1.5\u001da\u001d\u001d\u001d3\u001dq\u001d4\u001d6', '1', '0'])
    const analyses = engine.analyze('cartesian', rows)
    expect(analyses[1]).toMatchObject({ kind: 'table', count: 3, bad: [7], missing: ['q'] })
    expect(analyses[2]).toMatchObject({ kind: 'table', count: 2, bad: [], missing: [] })
    expect(analyses[3]).toMatchObject({ kind: 'table', count: 0 })
    const paths = engine.sample('cartesian', rows, 400, 300, { cx: 0, cy: 0, scale: 20 }).filter((path) => path.row === 1)
    expect(paths.map((path) => path.kind)).toEqual(['line', 'point', 'point', 'point'])
    expect(Array.from(paths[0].points.filter((_, index) => index % STRIDE === 2))).toEqual([0, 1.5])
    expect(paths.slice(1).map((path) => [path.points[2], path.points[3], path.points[4]])).toEqual([[0, 1, 1], [1.5, 2, 2], [4, 6, 5]])
    expect(engine.analyze('space', rows)[1].error?.key).toBe('error.table')
    expect(engine.analyze('polar', rows)[1].kind).toBe('table')
  })

  it('finds zeros, extrema and intersections of a curve y = f(x), never across a jump or a pole', () => {
    const rows = sheet('y = x^2 - 2', 'y = x', '1/x', { text: 'y = 5', hidden: true }, 'x^2 + y^2 = 4', '{x < 1: -1, 1}')
    const view = { cx: 0, cy: 0, scale: 20 }
    const markers = engine.markers('cartesian', rows, 0, 400, 300, view)
    const xs = (kind: number, other: number | null = null) => markers.filter((marker) => marker.kind & kind && marker.other === other).map((marker) => marker.x)
    expect(xs(MARKER.zero).map((x) => x.toFixed(12))).toEqual([-Math.SQRT2, Math.SQRT2].map((x) => x.toFixed(12)))
    expect(markers.find((marker) => marker.kind === MARKER.minimum)).toMatchObject({ x: 0, y: -2 })
    expect(xs(MARKER.intersection, 1).map((x) => x.toFixed(12))).toEqual(['-1.000000000000', '2.000000000000'])
    // x² − 2 = 1/x: x³ − 2x − 1 = 0 at −1 and (1 ± √5)/2, one on each side of the pole and one beside it; none with the hidden row.
    expect(xs(MARKER.intersection, 2).map((x) => x.toFixed(9))).toEqual([-1, (1 - Math.sqrt(5)) / 2, (1 + Math.sqrt(5)) / 2].map((x) => x.toFixed(9)))
    expect(markers.some((marker) => marker.other === 3 || marker.other === 4)).toBe(false)
    expect(engine.markers('cartesian', rows, 2, 400, 300, view).filter((marker) => marker.kind & MARKER.zero)).toEqual([])
    expect(engine.markers('cartesian', rows, 5, 400, 300, view).filter((marker) => marker.kind & MARKER.zero)).toEqual([])
    expect(engine.markers('cartesian', rows, 4, 400, 300, view)).toEqual([])
    // Panning brings other zeros into view; a touching root is one marker, a zero and a minimum.
    const sine = engine.markers('cartesian', sheet('sin x'), 0, 400, 300, { cx: 100, cy: 0, scale: 20 })
    expect(sine.filter((marker) => marker.kind & MARKER.zero).every((marker) => Math.abs(Math.round(marker.x / Math.PI) * Math.PI - marker.x) < 1e-9 && marker.x > 89)).toBe(true)
    expect(engine.markers('cartesian', sheet('(x - 1)^2'), 0, 400, 300, view)).toEqual([{ x: expect.closeTo(1, 9), y: 0, kind: MARKER.zero | MARKER.minimum, other: null }])
    expect(markerKind(MARKER.zero | MARKER.minimum)).toBe('Zero · Minimum')
    expect(markerKind(MARKER.intersection)).toBe('Intersection')
    expect(decodeMarkers(new Float64Array([1, 2, 8, 3, 4, 5, 2, -1, 6, 4e-16, 1, -1]))).toEqual([{ x: 1, y: 2, kind: 8, other: 3 }, { x: 4, y: 5, kind: 2, other: null }, { x: 6, y: 0, kind: 1, other: null }])
  })

  it('shades inequalities on Cartesian sheets', () => {
    const rows = sheet('y > x^2', 'x^2 + y^2 ≤ 4')
    expect(engine.analyze('cartesian', rows)).toMatchObject([{ kind: 'region', strict: true }, { kind: 'region', strict: false }])
    expect(engine.sample('cartesian', rows, 400, 300, { cx: 0, cy: 0, scale: 20 }).filter((path) => path.kind === 'region').length).toBeGreaterThan(20)
  })
})
