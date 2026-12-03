import type { ValleyPluginApi } from '@valley/plugin-sdk'
import { STRIDE } from './draw'
import type { Row } from './model'
import { cellText } from './table'
import { viewOf, type Mode } from './views'

export { STRIDE }

/** The Rust kernel (`src/wasm`, declared as `plot` in config.json): parsing, analysis and sampling. */
const MODULE_ID = 'plot'
const RECORD = '\u001e'
const FIELD = '\u001f'
const CELL = '\u001d'
export type RowKind = 'empty' | 'error' | 'param' | 'value' | 'function' | 'definition' | 'polar' | 'curve' | 'point' | 'implicit' | 'surface' | 'curve3' | 'point3' | 'region' | 'cpoint' | 'csurface' | 'coords' | 'psurface' | 'implicit3' | 'field' | 'field3' | 'contour' | 'integral' | 'volume' | 'tangent' | 'tplane' | 'table'

export interface RowError {
  key: string
  param: string
  /** Undefined names the sidebar offers sliders for. */
  missing: string[]
}

/** The fields under a row that hold an expression of their own. */
export type RowField = 'from' | 'to' | 'from2' | 'to2' | 'step'

/** What is wrong with one of a row's fields; the row keeps its kind. A row with a wrong range is not drawn. */
export interface RowFault extends RowError {
  field: RowField
}

export interface RowAnalysis {
  kind: RowKind
  error?: RowError
  faults?: RowFault[]
  /** Parameter or function name; for `contour` rows the function whose level curves they are. */
  name?: string
  value?: number
  slider?: boolean
  /** `function` rows: the independent variable; `surface` rows: the coordinate the expression gives. */
  axis?: 'x' | 'y' | 'z'
  from?: number
  to?: number
  /** Coordinates of a point; real and imaginary part of a `cpoint`. */
  x?: number
  y?: number
  z?: number
  /** `region` rows: a strict inequality, drawn with a dashed boundary. */
  strict?: boolean
  /** `coords` rows: the coordinate the expression gives and the two it runs over (`from`/`to`, then `from2`/`to2`); `psurface` rows run over u and v. */
  given?: string
  over?: [string, string]
  from2?: number
  to2?: number
  /** `volume` rows (a double or triple integral drawn as a solid on the 3D sheet): whether it is a triple integral. */
  triple?: boolean
  /** `tangent` rows: the line y = slope · x + intercept, touching at (x, y). */
  slope?: number
  intercept?: number
  /** `tplane` rows: the partial derivatives of the surface at the point of contact (x, y, z). */
  gradient?: [number, number]
  /** `table` rows: how many points they draw, the cells that did not evaluate (2 · row + column) and the undefined names those read. */
  count?: number
  bad?: number[]
  missing?: string[]
}

/** `contour` paths are level curves whose points carry their level as the parameter; `arrow` paths are a vector field's arrows: tail and head, the tail's parameter |F|, the head's |F| relative to the view's reference (0–1); `stream` paths are the ways of a flowing field's particles (see `flow.ts`), their particle's start in the cycle in place of the world x. */
export type PathKind = 'line' | 'point' | 'region' | 'arrow' | 'contour' | 'stream'

export interface SamplePath {
  row: number
  kind: PathKind
  points: Float64Array
}

export interface Viewport {
  /** The centre in axis coordinates: the value on a linear axis, its base-10 logarithm on a logarithmic one. */
  cx: number
  cy: number
  /** Pixels per unit on both axes; a logarithmic axis spans `scale · LOG_DECADE` pixels per decade. */
  scale: number
  /** Logarithmic axes as bits, as the kernel takes them: 1 for x, 2 for y; absent means both linear. */
  axes?: number
}

/** The orbiting camera of a 3D sheet: the visible world is the cube [-range, range]³. */
export interface Camera {
  yaw: number
  pitch: number
  range: number
}

/** One record of a rendered 3D sheet (see the kernel's `space` module): frame lines and labels, then items back to front. */
export interface SpaceRecord {
  kind: number
  /** Row index for items, axis index (0 x, 1 y, 2 z) for axes and labels. */
  row: number
  /** Shade for items, tick value for labels. */
  value: number
  /** Screen points as x, y pairs. */
  points: Float64Array
}

/** A point of interest on a curve y = f(x): `kind` holds the `MARKER` bits it is, `other` the row of the other curve of an intersection. */
export interface Marker {
  x: number
  y: number
  kind: number
  other: number | null
}

export const MARKER = { zero: 1, minimum: 2, maximum: 4, intersection: 8 } as const

export const SPACE = { polygon: 0, segment: 1, point: 2, huePolygon: 3, arrow: 4, contour: 5, vector: 6, stream: 7, box: 10, grid: 11, gridMajor: 12, axis: 13, tick: 14, axisName: 15 } as const

export interface PlotEngine {
  analyze(mode: Mode, rows: readonly Row[]): RowAnalysis[]
  space(mode: Mode, rows: readonly Row[], width: number, height: number, camera: Camera): SpaceRecord[]
  sample(mode: Mode, rows: readonly Row[], width: number, height: number, view: Viewport): SamplePath[]
  /** `f(value)` of a function row, for tracing under the pointer. */
  evaluate(mode: Mode, rows: readonly Row[], row: number, value: number): number
  /** Zeros, extrema and intersections of a `y = f(x)` row in the viewport. */
  markers(mode: Mode, rows: readonly Row[], row: number, width: number, height: number, view: Viewport): Marker[]
}

interface PlotExports {
  plot_input(len: number): number
  plot_analyze(mode: number): number
  plot_text(): number
  plot_sample(width: number, height: number, cx: number, cy: number, scale: number, axes: number): number
  plot_samples(): number
  plot_eval(row: number, value: number): number
  plot_space(width: number, height: number, yaw: number, pitch: number, range: number): number
  plot_markers(row: number, width: number, height: number, cx: number, cy: number, scale: number, axes: number): number
}

const EXPORTS: (keyof PlotExports)[] = ['plot_input', 'plot_analyze', 'plot_text', 'plot_sample', 'plot_samples', 'plot_eval', 'plot_space', 'plot_markers']
const clean = (value: string): string => value.replace(/[\u001d\u001e\u001f]/g, ' ')

/** One record per row; a table sends its cells (decimal commas read as points) instead of the text. The last fields mark a
 * vector field whose arrows flow and the coordinates a row of the 3D view is written in. */
export function encodeRows(rows: readonly Row[]): string {
  return rows.map((row) => {
    const cells = row.table ? row.table.cells.flatMap(([x, y]) => [clean(cellText(x)), clean(cellText(y))]).join(CELL) : ''
    return [row.table ? '' : clean(row.text), clean(row.from), clean(row.to), row.hidden ? '1' : '0', clean(row.from2), clean(row.to2), row.levels === undefined ? '' : String(row.levels), clean(row.step ?? ''), row.floor ? '1' : '0', row.normal === false ? '0' : '1', row.table ? '1' : '', cells, row.connect ? '1' : '0', row.flow ? '1' : '0', row.system ?? ''].join(FIELD)
  }).join(RECORD)
}

export function decodeOutcomes(text: string, count: number): RowAnalysis[] {
  const records = count ? text.split(RECORD) : []
  return Array.from({ length: count }, (_, index): RowAnalysis => {
  const [record = 'empty', ...faults] = (records[index] ?? 'empty').split(CELL)
  const analysis = decodeOutcome(record)
  if (!faults.length) return analysis
  return {
    ...analysis,
    faults: faults.map((fault): RowFault => {
      const [field = '', key = '', param = '', missing = ''] = fault.split(FIELD)
      return { field: field as RowField, key, param, missing: missing ? missing.split(',') : [] }
    })
  }
  })
}

function decodeOutcome(record: string): RowAnalysis {
  const [kind = 'empty', a = '', b = '', c = '', ...rest] = record.split(FIELD)
  switch (kind) {
    case 'error': return { kind, error: { key: a, param: b, missing: c ? c.split(',') : [] } }
    case 'param': return { kind, name: a, value: Number(b), slider: c === '1' }
    case 'value': return { kind, value: Number(a) }
    case 'function': return { kind, axis: a === 'y' ? 'y' : 'x' }
    case 'surface': return { kind, axis: a === 'x' ? 'x' : a === 'y' ? 'y' : 'z' }
    case 'curve3': return { kind, from: Number(a), to: Number(b) }
    case 'point3': return { kind, x: Number(a), y: Number(b), z: Number(c) }
    case 'region': return { kind, strict: a === 'strict' }
    case 'cpoint': return { kind, x: Number(a), y: Number(b), ...(c ? { name: c } : {}) }
    case 'csurface': return { kind }
    case 'coords': return { kind, given: a, over: [b, c], from: Number(rest[0]), to: Number(rest[1]), from2: Number(rest[2]), to2: Number(rest[3]) }
    case 'psurface': return { kind, over: ['u', 'v'], from: Number(a), to: Number(b), from2: Number(c), to2: Number(rest[0]) }
    case 'definition':
    case 'contour': return { kind, name: a }
    case 'polar':
    case 'curve': return { kind, from: Number(a), to: Number(b) }
    case 'point': return { kind, x: Number(a), y: Number(b) }
    case 'integral': return { kind, value: Number(a), from: Number(b), to: Number(c) }
    case 'volume': return { kind, value: Number(a), triple: b === '3' }
    case 'tangent': return { kind, slope: Number(a), intercept: Number(b), x: Number(c), y: Number(rest[0]) }
    case 'table': return { kind, count: Number(a), bad: b ? b.split(',').map(Number) : [], missing: c ? c.split(',') : [] }
    case 'tplane': return { kind, gradient: [Number(a), Number(b)], x: Number(c), y: Number(rest[0]), z: Number(rest[1]) }
    case 'implicit':
    case 'implicit3':
    case 'field':
    case 'field3': return { kind }
    default: return { kind: 'empty' }
  }
}

const PATH_KINDS: Partial<Record<number, PathKind>> = { 0: 'line', 1: 'point', 2: 'contour', 3: 'region', 4: 'arrow', 5: 'stream' }

export function decodePaths(data: Float64Array): SamplePath[] {
  const paths: SamplePath[] = []
  let at = 0
  while (at + 3 <= data.length) {
    const count = data[at + 2]
    const end = at + 3 + count * STRIDE
    if (!Number.isInteger(count) || end > data.length) break
    const kind: PathKind = PATH_KINDS[data[at + 1]] ?? 'line'
    paths.push({ row: data[at], kind, points: data.subarray(at + 3, end) })
    at = end
  }
  return paths
}

/** Marker records `x, y, kind, other`; a zero's y is 0 (the kernel reports f there, which carries rounding such as 4e-16). */
export function decodeMarkers(data: Float64Array): Marker[] {
  const markers: Marker[] = []
  for (let at = 0; at + 4 <= data.length; at += 4) {
    const kind = data[at + 2]
    markers.push({ x: data[at], y: kind & MARKER.zero ? 0 : data[at + 1], kind, other: data[at + 3] < 0 ? null : data[at + 3] })
  }
  return markers
}

export function decodeSpace(data: Float64Array): SpaceRecord[] {
  const records: SpaceRecord[] = []
  let at = 0
  while (at + 4 <= data.length) {
    const count = data[at + 3]
    const end = at + 4 + count * 2
    if (!Number.isInteger(count) || end > data.length) break
    records.push({ kind: data[at], row: data[at + 1], value: data[at + 2], points: data.subarray(at + 4, end) })
    at = end
  }
  return records
}

export class PlotEngineError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PlotEngineError'
  }
}

export function createPlotEngine(exports: PlotExports, memory: WebAssembly.Memory): PlotEngine {
  let key: string | null = null
  let analyses: RowAnalysis[] = []
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  const load = (mode: Mode, rows: readonly Row[]): RowAnalysis[] => {
    const input = encodeRows(rows)
    const kernel = viewOf(mode).kernel
    const next = `${kernel}${RECORD}${input}`
    if (next === key) return analyses
    const bytes = encoder.encode(input)
    // Every call may grow the memory and detach earlier buffers, so each view is taken after its call.
    const target = exports.plot_input(bytes.length)
    new Uint8Array(memory.buffer, target, bytes.length).set(bytes)
    const length = exports.plot_analyze(kernel)
    const text = decoder.decode(new Uint8Array(memory.buffer, exports.plot_text(), length).slice())
    analyses = decodeOutcomes(text, rows.length)
    key = next
    return analyses
  }
  return {
    analyze: load,
    sample(mode, rows, width, height, view) {
      load(mode, rows)
      const count = exports.plot_sample(width, height, view.cx, view.cy, view.scale, view.axes ?? 0)
      const at = exports.plot_samples()
      return decodePaths(new Float64Array(memory.buffer, at, count).slice())
    },
    space(mode, rows, width, height, camera) {
      load(mode, rows)
      const count = exports.plot_space(width, height, camera.yaw, camera.pitch, camera.range)
      const at = exports.plot_samples()
      return decodeSpace(new Float64Array(memory.buffer, at, count).slice())
    },
    evaluate(mode, rows, row, value) {
      load(mode, rows)
      return exports.plot_eval(row, value)
    },
    markers(mode, rows, row, width, height, view) {
      load(mode, rows)
      const count = exports.plot_markers(row, width, height, view.cx, view.cy, view.scale, view.axes ?? 0)
      return decodeMarkers(new Float64Array(memory.buffer, exports.plot_samples(), count).slice())
    }
  }
}

/**
 * Instantiates the declared module through `api.wasm` once per load session. A failed attempt is not kept, so a
 * later call retries: a frame learns its declared modules from the host's first snapshot, after `register()`.
 */
export function loadPlotEngine(api: Pick<ValleyPluginApi, 'wasm' | 'runtime'>): Promise<PlotEngine> {
  const holder = api.runtime.getOrCreate('grapher.engine', (): { loading: Promise<PlotEngine> | null } => ({ loading: null }))
  holder.loading ??= instantiate(api).catch((error: unknown) => {
    holder.loading = null
    throw error
  })
  return holder.loading
}

async function instantiate(api: Pick<ValleyPluginApi, 'wasm'>): Promise<PlotEngine> {
  const env: { memory?: WebAssembly.Memory } = {}
  const instance = await api.wasm.instantiate(MODULE_ID, { env })
  const exports = (instance as unknown as { exports: Record<string, unknown> }).exports
  for (const name of EXPORTS) if (typeof exports[name] !== 'function') throw new PlotEngineError(`plot module lacks ${name}`)
  if (!env.memory) throw new PlotEngineError('plot module memory was not handed over')
  return createPlotEngine(exports as unknown as PlotExports, env.memory)
}
