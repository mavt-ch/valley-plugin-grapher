import { describe, expect, it, vi } from 'vitest'
import { FLOW_CYCLE, STREAM_STEP, drawFlow, headColor, particleAt, planeStreams, prefersStill, runFlow, spaceStreams, type Stream } from '../src/flow'
import { SPACE, type SamplePath } from '../src/engine'

const theme = { background: '#111111', minor: '', major: '', axis: '#ffffff', label: '', font: '' }

/** A way of `count` points going right by ten pixels a step. */
const way = (count: number, phase = 0, nearness = 1): Stream => ({ row: 0, phase, points: Float64Array.from(Array.from({ length: count }, (_, k) => [k * 10, 50, 1, nearness]).flat()) })

function recorder() {
  const strokes: { alpha: number; segments: number[][] }[] = []
  const fills: { alpha: number; style: string; points: number[][] }[] = []
  let path: number[][] = []
  const state = { globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: 'butt', lineJoin: 'round' }
  const ctx = Object.assign(state, {
    save: () => {}, restore: () => {}, beginPath: () => { path = [] }, closePath: () => {},
    moveTo: (x: number, y: number) => { path.push([x, y]) }, lineTo: (x: number, y: number) => { path.push([x, y]) },
    stroke: () => { strokes.push({ alpha: state.globalAlpha, segments: path }) },
    fill: () => { fills.push({ alpha: state.globalAlpha, style: state.fillStyle, points: path }) }
  })
  return { ctx: ctx as unknown as CanvasRenderingContext2D, strokes, fills }
}

const draw = (streams: Stream[], seconds: number, shaded = false, speed = 1) => {
  const { ctx, strokes, fills } = recorder()
  drawFlow(ctx, streams, () => ({ color: '#ff0000', shaded, speed }), theme, seconds)
  return { strokes, fills }
}

describe('the particles of a flowing field', () => {
  it('read their ways from flat paths and 3D records', () => {
    const paths: SamplePath[] = [{ row: 2, kind: 'stream', points: Float64Array.from([1, 2, 0.25, 0, 0.5, 3, 4, 0.25, 0, 0.75]) }, { row: 1, kind: 'arrow', points: new Float64Array(10) }]
    expect(planeStreams(paths)).toEqual([{ row: 2, phase: 0.25, points: Float64Array.from([1, 2, 0.5, 1, 3, 4, 0.75, 1]) }])
    const points = Float64Array.from([1, 2, 0.5, -0.4])
    expect(spaceStreams([{ kind: SPACE.stream, row: 3, value: 0.5, points }, { kind: SPACE.arrow, row: 3, value: 1, points }])).toEqual([{ row: 3, phase: 0.5, points }])
  })

  it('run in real time, come and go softly, and start again after a cycle', () => {
    const stream = way(49)
    expect(particleAt(stream, 0)).toEqual({ head: 0, strength: 0 })
    expect(particleAt(stream, 1).head).toBeCloseTo(1 / STREAM_STEP, 9)
    expect(particleAt(stream, 1).strength).toBe(1)
    expect(particleAt(stream, FLOW_CYCLE - 0.05).strength).toBeLessThan(0.1)
    expect(particleAt(stream, 1 + 3 * FLOW_CYCLE).head).toBeCloseTo(particleAt(stream, 1).head, 6)
    expect(particleAt(way(49, 0.5), 0).head).toBeCloseTo(24, 9)
    // A short way is run once per cycle and then rests.
    expect(particleAt(way(7), 1).strength).toBe(0)
    // Between two frames a particle moves a little, never jumps.
    for (let t = 0.5; t < 2.5; t += 1 / 60) expect(particleAt(stream, t + 1 / 60).head - particleAt(stream, t).head).toBeCloseTo(0.2, 6)
  })

  it('draw a trail that grows towards the head, and an arrowhead along the way', () => {
    const { strokes, fills } = draw([way(49)], 1.5)
    const alphas = strokes.map((stroke) => stroke.alpha)
    expect(alphas).toEqual([...alphas].sort((a, b) => a - b))
    const xs = strokes.map((stroke) => Math.max(...stroke.segments.map(([x]) => x)))
    expect(xs).toEqual([...xs].sort((a, b) => a - b))
    expect(fills).toHaveLength(1)
    const [tip, left, right] = fills[0].points
    expect(tip[0]).toBeGreaterThan(left[0])
    expect(left[0]).toBeCloseTo(right[0], 9)
    expect((left[1] + right[1]) / 2).toBeCloseTo(50, 9)
    expect(tip[0] - 1.5 / STREAM_STEP * 10).toBeLessThan(6)
    // Twice the speed is twice as far.
    expect(draw([way(49)], 0.75, false, 2).fills[0].points).toEqual(fills[0].points)
  })

  it('stay hidden behind a face and fade where the field is weak', () => {
    expect(draw([way(49, 0, -0.8)], 1.5)).toEqual({ strokes: [], fills: [] })
    const weak = way(49)
    for (let k = 0; k < 49; k++) weak.points[k * 4 + 2] = 0.05
    expect(Math.max(...draw([weak], 1.5, true).strokes.map((stroke) => stroke.alpha))).toBeLessThan(0.5)
    expect(Math.max(...draw([weak], 1.5, false).strokes.map((stroke) => stroke.alpha))).toBeGreaterThan(0.8)
    expect(draw([], 1).strokes).toEqual([])
  })

  it('carry a head that stands out on either ground', () => {
    expect(headColor('#ff0000', { background: '#111111' })).toBe('rgb(255, 115, 115)')
    expect(headColor('#ff0000', { background: '#ffffff' })).toBe('rgb(140, 0, 0)')
    expect(headColor('var(--x)', { background: '#fff' })).toBe('var(--x)')
  })

  it('run on every frame while in sight and rest otherwise', () => {
    const frames: FrameRequestCallback[] = []
    let notice: (entries: { isIntersecting: boolean }[]) => void = () => {}
    const view = {
      requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback), cancelAnimationFrame: vi.fn(),
      IntersectionObserver: class { constructor(callback: typeof notice) { notice = callback } observe(): void {} disconnect(): void {} }
    }
    const canvas = { ownerDocument: { defaultView: view } } as unknown as HTMLCanvasElement
    const seen: number[] = []
    const stop = runFlow(canvas, (seconds) => { seen.push(seconds) })
    expect(frames).toHaveLength(0)
    notice([{ isIntersecting: true }])
    frames.shift()!(1000)
    frames.shift()!(1016)
    expect(seen).toEqual([1, 1.016])
    notice([{ isIntersecting: false }])
    expect(view.cancelAnimationFrame).toHaveBeenCalled()
    stop()
    expect(prefersStill({ matchMedia: () => ({ matches: true }) } as unknown as Window)).toBe(true)
    expect([prefersStill(null), prefersStill({} as Window)]).toEqual([false, false])
  })
})
