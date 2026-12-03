import { STRIDE, rgb, type Theme } from './draw'
import { SPACE, type SamplePath, type SpaceRecord } from './engine'

/** Seconds between the points of a stream, and of one run of its particle (`STREAM_STEP` and `STREAM_POINTS` in the kernel). */
export const STREAM_STEP = 1 / 12
export const FLOW_CYCLE = 48 * STREAM_STEP
/** Seconds of its way a particle's trail shows, and over which it comes and goes at the ends. */
const TRAIL = 1.15
const APPEAR = 0.45
const VANISH = 0.6
/** Shades a trail is drawn in: segments of one shade go into one stroke, so a frame takes a few strokes per field. */
const SHADES = 9

/** The way of one particle: x, y, the magnitude relative to the field's reference and the nearness (1 on a flat sheet, at most
 * 0 where a face lies in front of it) per point, one point every {@link STREAM_STEP} seconds. */
export interface Stream {
  row: number
  /** Where in the cycle its particle starts, in [0, 1). */
  phase: number
  points: Float64Array
}

const VALUES = 4

/** The streams of a flat sheet's sampled paths. */
export function planeStreams(paths: readonly SamplePath[]): Stream[] {
  return paths.filter((path) => path.kind === 'stream').map(({ row, points }) => {
    const count = Math.floor(points.length / STRIDE)
    const own = new Float64Array(count * VALUES)
    for (let k = 0; k < count; k++) own.set([points[k * STRIDE], points[k * STRIDE + 1], points[k * STRIDE + 4], 1], k * VALUES)
    return { row, phase: points[2] ?? 0, points: own }
  })
}

/** The streams of a 3D frame's records. */
export function spaceStreams(records: readonly SpaceRecord[]): Stream[] {
  return records.filter((record) => record.kind === SPACE.stream).map((record) => ({ row: record.row, phase: record.value, points: record.points }))
}

export interface FlowStyle {
  color: string
  /** Faint where the field is weak. */
  shaded: boolean
  /** 1 is real time. */
  speed: number
}

/** A particle's head in the row's colour, moved towards the foreground so it stands out from its trail. */
export function headColor(color: string, theme: Pick<Theme, 'background'>): string {
  const own = rgb(color)
  const ground = rgb(theme.background)
  if (!own) return color
  const dark = !ground || ground[0] * 0.299 + ground[1] * 0.587 + ground[2] * 0.114 < 128
  return `rgb(${own.map((channel) => Math.round(channel + ((dark ? 255 : 0) - channel) * 0.45)).join(', ')})`
}

const smooth = (t: number): number => {
  const clamped = Math.max(0, Math.min(1, t))
  return clamped * clamped * (3 - 2 * clamped)
}

/** How far along its way a particle is at `seconds` (in points, possibly past its end) and how visible it is. */
export function particleAt(stream: Pick<Stream, 'phase' | 'points'>, seconds: number): { head: number; strength: number } {
  const time = (((seconds / FLOW_CYCLE + stream.phase) % 1) + 1) % 1 * FLOW_CYCLE
  const own = (stream.points.length / VALUES - 1) * STREAM_STEP
  if (time >= own) return { head: own / STREAM_STEP, strength: 0 }
  return { head: time / STREAM_STEP, strength: smooth(time / APPEAR) * smooth((own - time) / Math.min(VANISH, own / 2)) }
}

/**
 * Draws every particle at `seconds`: a trail along the way it came, growing from nothing to full width and strength, with
 * an arrowhead in front. `styleOf` gives a row's look, null for a row that does not flow.
 */
export function drawFlow(ctx: CanvasRenderingContext2D, streams: readonly Stream[], styleOf: (row: number) => FlowStyle | null, theme: Theme, seconds: number): void {
  const rows = new Map<number, Stream[]>()
  for (const stream of streams) {
    const own = rows.get(stream.row)
    if (own) own.push(stream)
    else rows.set(stream.row, [stream])
  }
  ctx.save()
  ctx.lineCap = 'butt'
  ctx.lineJoin = 'round'
  for (const [row, own] of rows) {
    const style = styleOf(row)
    if (!style) continue
    const trails: number[][] = Array.from({ length: SHADES }, () => [])
    const heads: number[][] = Array.from({ length: SHADES }, () => [])
    for (const stream of own) {
      const { head, strength } = particleAt(stream, seconds * style.speed)
      if (strength > 0.01) trace(stream.points, head, strength, style.shaded, trails, heads)
    }
    ctx.strokeStyle = style.color
    trails.forEach((segments, shade) => {
      if (!segments.length) return
      const strong = (shade + 1) / SHADES
      ctx.globalAlpha = strong
      ctx.lineWidth = 0.8 + 1.6 * strong
      ctx.beginPath()
      for (let k = 0; k < segments.length; k += 4) {
        ctx.moveTo(segments[k], segments[k + 1])
        ctx.lineTo(segments[k + 2], segments[k + 3])
      }
      ctx.stroke()
    })
    ctx.fillStyle = headColor(style.color, theme)
    heads.forEach((corners, shade) => {
      if (!corners.length) return
      ctx.globalAlpha = (shade + 1) / SHADES
      ctx.beginPath()
      for (let k = 0; k < corners.length; k += 6) {
        ctx.moveTo(corners[k], corners[k + 1])
        ctx.lineTo(corners[k + 2], corners[k + 3])
        ctx.lineTo(corners[k + 4], corners[k + 5])
        ctx.closePath()
      }
      ctx.fill()
    })
  }
  ctx.restore()
}

/** Sorts one particle's trail and head into shades. */
function trace(points: Float64Array, head: number, strength: number, shaded: boolean, trails: number[][], heads: number[][]): void {
  const last = points.length / VALUES - 1
  const length = TRAIL / STREAM_STEP
  const tail = Math.max(0, head - length)
  const at = (index: number, value: number): number => {
    const k = Math.min(last - 1, Math.max(0, Math.floor(index)))
    const from = points[k * VALUES + value]
    return from + (points[(k + 1) * VALUES + value] - from) * (index - k)
  }
  const seen = (index: number): number => {
    const near = points[Math.min(last, Math.max(0, Math.round(index))) * VALUES + 3]
    return near <= 0 ? 0 : near
  }
  const shade = (alpha: number): number => Math.min(SHADES - 1, Math.ceil(alpha * SHADES) - 1)
  let index = tail
  let [ax, ay] = [at(index, 0), at(index, 1)]
  while (index < head - 1e-9) {
    const next = Math.min(head, Math.floor(index + 1e-9) + 1)
    const [bx, by] = [at(next, 0), at(next, 1)]
    const along = ((index + next) / 2 - (head - length)) / length
    const level = shade(strength * along ** 1.35 * (shaded ? 0.25 + 0.75 * at(next, 2) : 1) * seen(next))
    if (level >= 0) trails[level].push(ax, ay, bx, by)
    ;[index, ax, ay] = [next, bx, by]
  }
  // The head points along the way it is going, which also holds where the trail has only begun.
  const before = Math.max(0, head - 0.6)
  const [dx, dy] = [at(Math.min(last, before + 1.2), 0) - at(before, 0), at(Math.min(last, before + 1.2), 1) - at(before, 1)]
  const size = Math.hypot(dx, dy)
  const relative = at(head, 2)
  const level = shade(strength * (shaded ? 0.22 + 0.78 * relative : 1) * seen(head))
  if (level < 0 || size < 1e-3) return
  const [ux, uy] = [dx / size, dy / size]
  const reach = 3 + 4.5 * relative
  const [tx, ty] = [ax + ux * reach * 0.6, ay + uy * reach * 0.6]
  const [cx, cy] = [tx - ux * reach, ty - uy * reach]
  heads[level].push(tx, ty, cx - uy * reach * 0.42, cy + ux * reach * 0.42, cx + uy * reach * 0.42, cy - ux * reach * 0.42)
}

/** Whether the person asked the system for less motion: fields then rest as arrows. */
export function prefersStill(view: Window | null | undefined): boolean {
  return view?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true
}

/**
 * Calls `frame` with the time in seconds on every animation frame of the window that draws the graph while the canvas is
 * in sight (a graph scrolled out of a note rests, and a hidden document gets no frames). Returns the function that stops it.
 */
export function runFlow(canvas: HTMLCanvasElement, frame: (seconds: number) => void): () => void {
  const view = canvas.ownerDocument.defaultView as (Window & typeof globalThis) | null
  if (!view) return () => {}
  let id: number | null = null
  const tick = (now: number): void => {
    id = view.requestAnimationFrame(tick)
    frame(now / 1000)
  }
  const start = (): void => { id ??= view.requestAnimationFrame(tick) }
  const stop = (): void => {
    if (id !== null) view.cancelAnimationFrame(id)
    id = null
  }
  const observer = view.IntersectionObserver ? new view.IntersectionObserver((entries) => {
    if (entries.at(-1)?.isIntersecting) start()
    else stop()
  }) : null
  if (observer) observer.observe(canvas)
  else start()
  return () => {
    observer?.disconnect()
    stop()
  }
}

/** A frame kept beside the canvas while particles run over it, so only they are drawn anew. */
export class StillLayer {
  private canvas: HTMLCanvasElement | null = null

  /** The kept frame as it is, or painted anew when `fresh` or the canvas's size changed; null where no canvas can be made. */
  of(target: HTMLCanvasElement, fresh: boolean, paint: (ctx: CanvasRenderingContext2D) => void): HTMLCanvasElement | null {
    const layer = this.canvas ??= target.ownerDocument.createElement('canvas')
    const resized = layer.width !== target.width || layer.height !== target.height
    if (resized) {
      layer.width = target.width
      layer.height = target.height
    }
    const ctx = layer.getContext('2d')
    if (!ctx) return null
    if (fresh || resized) paint(ctx)
    return layer
  }
}
