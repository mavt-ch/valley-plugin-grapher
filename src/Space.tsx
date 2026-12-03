import { React } from './runtime'
import type { KeyboardEvent, PointerEvent, ReactElement } from 'react'
import { arrowShape, colorOf, fieldArrow, magnitudeOpacity, readTheme, rgb, type Size, type Theme } from './draw'
import { SPACE, type Camera, type PlotEngine, type SpaceRecord } from './engine'
import { Fit, Minus, Plus } from './icons'
import { uiText } from './localization'
import type { Row } from './model'
import { getStore } from './store'
import { noteCanvas } from './details'
import { StillLayer, drawFlow, prefersStill, runFlow, spaceStreams, type FlowStyle, type Stream } from './flow'
import { registerExporter, renderPng } from './exporting'
import { degreeTicks, formatNumber, formatScientific, piTicks } from './ticks'
import type { AxisUnits } from './model'
import { AxisControls } from './AxisControls'
import type { SpaceView } from './views'

export { rgb }

/** x towards the lower right, y towards the upper right, z up, the cube [-10, 10]³ in view. */
export const HOME_CAMERA: Camera = { yaw: -0.6, pitch: 0.45, range: 10 }
const MIN_RANGE = 1e-3
const MAX_RANGE = 1e5
const MAX_PITCH = Math.PI / 2 - 0.01

/** `color` darkened to `shade` (0–1), in 32 steps so a surface reuses a few fill styles. */
export function shaded(color: string, shade: number): string {
  const channels = rgb(color)
  if (!channels) return color
  const level = Math.round(Math.max(0, Math.min(1, shade)) * 32) / 32
  return `rgb(${channels.map((channel) => Math.round(channel * level)).join(', ')})`
}

function trace(ctx: CanvasRenderingContext2D, points: Float64Array): void {
  ctx.beginPath()
  for (let i = 0; i < points.length; i += 2) {
    if (i === 0) ctx.moveTo(points[i], points[i + 1])
    else ctx.lineTo(points[i], points[i + 1])
  }
}

/** A domain-coloured cell: the record's value is `32 · shade` rounded plus the hue in [0, 1); red is a positive real value. */
export function hueFill(value: number): string {
  const shade = Math.max(0, Math.min(1, Math.floor(value) / 32))
  const hue = value - Math.floor(value)
  return `hsl(${Math.round(hue * 360)}, 70%, ${Math.round(18 + shade * 46)}%)`
}

/** `uniform` marks vector fields whose arrows are not shaded by magnitude, `flowing` those whose arrows give way to particles. */
export function drawSpace(ctx: CanvasRenderingContext2D, records: readonly SpaceRecord[], colors: readonly string[], size: Size, theme: Theme, axisNames: readonly string[] = ['x', 'y', 'z'], units: AxisUnits = 'decimal', range = HOME_CAMERA.range, uniform: readonly boolean[] = [], flowing: readonly boolean[] = []): void {
  ctx.fillStyle = theme.background
  ctx.fillRect(0, 0, size.width, size.height)
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  const frame: Partial<Record<number, string>> = { [SPACE.box]: theme.major, [SPACE.grid]: theme.minor, [SPACE.gridMajor]: theme.major }
  for (const record of records) {
    const stroke = frame[record.kind]
    if (!stroke) continue
    ctx.lineWidth = 1
    ctx.strokeStyle = stroke
    trace(ctx, record.points)
    ctx.stroke()
  }
  for (const record of records) {
    const color = colors[record.row] ?? theme.axis
    if (record.kind === SPACE.polygon || record.kind === SPACE.huePolygon) {
      const fill = record.kind === SPACE.huePolygon ? hueFill(record.value) : shaded(color, record.value)
      ctx.fillStyle = fill
      // A hairline in the same colour closes the seams between neighbouring cells.
      ctx.strokeStyle = fill
      ctx.lineWidth = 0.75
      trace(ctx, record.points)
      ctx.closePath()
      ctx.fill()
      ctx.stroke()
    } else if (record.kind === SPACE.segment) {
      ctx.strokeStyle = color
      ctx.lineWidth = 2.5
      trace(ctx, record.points)
      ctx.stroke()
    } else if (record.kind === SPACE.contour) {
      ctx.strokeStyle = color
      ctx.lineWidth = 1.25
      trace(ctx, record.points)
      ctx.stroke()
    } else if (record.kind === SPACE.arrow && record.points.length >= 4) {
      // In space the particles of a flowing field stand for its arrows, which would clutter them.
      if (flowing[record.row]) continue
      const [ax, ay, bx, by] = record.points
      fieldArrow(ctx, ax, ay, bx, by, color, uniform[record.row] ? 1 : magnitudeOpacity(record.value))
    } else if (record.kind === SPACE.vector && record.points.length >= 4) {
      const [ax, ay, bx, by] = record.points
      const head = Math.min(10, Math.hypot(bx - ax, by - ay) * 0.4)
      ctx.strokeStyle = color
      ctx.fillStyle = color
      arrowShape(ctx, ax, ay, bx, by, head, head * 0.45, 2)
    } else if (record.kind === SPACE.point) {
      ctx.beginPath()
      ctx.arc(record.points[0], record.points[1], 4.5, 0, Math.PI * 2)
      ctx.fillStyle = color
      ctx.fill()
      ctx.lineWidth = 1.5
      ctx.strokeStyle = theme.background
      ctx.stroke()
    }
  }
  ctx.font = theme.font
  const label = (text: string, x: number, y: number, name: boolean): void => {
    ctx.font = name ? `600 13px ${theme.font.replace(/^\S+\s+/, '')}` : theme.font
    ctx.textAlign = name ? 'center' : 'left'
    ctx.textBaseline = name ? 'middle' : 'top'
    ctx.lineWidth = 3
    ctx.strokeStyle = theme.background
    ctx.strokeText(text, x, y)
    ctx.fillStyle = theme.label
    ctx.fillText(text, x, y)
  }
  // The projection is orthographic, so a value's place on an axis is a straight interpolation between its ends.
  const decimalSpacing = records.filter((record) => record.kind === SPACE.tick && record.value > 0).reduce((least, record) => Math.min(least, record.value), Infinity)
  const spacing = Number.isFinite(decimalSpacing) ? decimalSpacing : range / 2
  const pi = units === 'pi' ? piTicks(range, spacing) : units === 'degrees' ? degreeTicks(range, spacing) : null
  for (const record of records) {
    if (record.kind === SPACE.axis && pi && record.points.length >= 4) {
      const [ax, ay, bx, by] = record.points
      for (const tick of pi) {
        const t = (tick.value + range) / (2 * range)
        label(tick.text, ax + (bx - ax) * t + 4, ay + (by - ay) * t + 3, false)
      }
    }
  }
  for (const record of records) {
    if (record.kind === SPACE.tick && pi) continue
    if (record.kind === SPACE.axis) {
      ctx.lineWidth = 1.5
      ctx.strokeStyle = theme.axis
      trace(ctx, record.points)
      ctx.stroke()
    } else if (record.kind === SPACE.tick || record.kind === SPACE.axisName) {
      const name = record.kind === SPACE.axisName
      const text = name ? axisNames[record.row] ?? '' : units === 'scientific' ? formatScientific(record.value) : formatNumber(record.value, 6)
      label(text, record.points[0] + (name ? 0 : 4), record.points[1] + (name ? 0 : 3), name)
    }
  }
}

interface SpaceProps {
  view: SpaceView
  rows: readonly Row[]
  engine: PlotEngine | null
  graph: string
  /** The camera slot (`graph:mode`, or the bookmark view's own). */
  slot: string
  units: AxisUnits
  /** A ```grapher``` block in a note: its camera is never saved, it offers no export and the plain wheel scrolls the note
   * (a pinch zooms). */
  embedded?: boolean
}

/** The 3D graph: drag to orbit, scroll or pinch to zoom; the kernel projects and orders everything per frame. */
export const SpaceCanvas = ({ view, rows, engine, graph, slot, units, embedded = false }: SpaceProps): ReactElement => {
  const store = getStore()
  const wrapRef = React.useRef<HTMLDivElement>(null)
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const sizeRef = React.useRef<Size>({ width: 0, height: 0 })
  const home = React.useMemo((): Camera => ({ ...HOME_CAMERA, range: view.homeRange ?? HOME_CAMERA.range }), [view.homeRange])
  const cameraRef = React.useRef<Camera>((embedded ? undefined : store.cameras[slot]) ?? home)
  const dragRef = React.useRef<{ id: number; x: number; y: number; camera: Camera } | null>(null)
  const frameRef = React.useRef<number | null>(null)
  /** The particles of flowing vector fields: their ways in the frame painted last, and the time they are drawn at, in seconds. */
  const flowRef = React.useRef<{ streams: Stream[]; seconds: number; running: boolean }>({ streams: [], seconds: 0, running: false })
  const layerRef = React.useRef(new StillLayer())
  const repaintRef = React.useRef(true)
  const inputs = React.useRef({ view, slot, rows, engine, units, embedded })
  inputs.current = { view, slot, rows, engine, units, embedded }

  /** Projects and paints what rests in the current frame, for the camera at the canvas's size. */
  const paintStill = React.useCallback((ctx: CanvasRenderingContext2D, theme: Theme): void => {
    const size = sizeRef.current
    const { view, rows, engine, units } = inputs.current
    let records: SpaceRecord[] = []
    try {
      records = engine ? engine.space(view.id, rows, size.width, size.height, cameraRef.current) : []
    } catch {
      records = []
    }
    flowRef.current.streams = spaceStreams(records)
    drawSpace(ctx, records, rows.map((row) => colorOf(row.color)), size, theme, view.axisNames, units, cameraRef.current.range, rows.map((row) => row.magnitude === false), rows.map((row) => flowRef.current.running && row.flow === true))
  }, [])

  /** Paints the particles of flowing fields on top of it. */
  const paintMoving = React.useCallback((ctx: CanvasRenderingContext2D, theme: Theme): void => {
    const { rows } = inputs.current
    const { streams, seconds, running } = flowRef.current
    if (!running) return
    const colors = rows.map((row) => colorOf(row.color))
    drawFlow(ctx, streams, (index): FlowStyle => ({ color: colors[index] ?? theme.axis, shaded: rows[index]?.magnitude !== false, speed: rows[index]?.flowSpeed ?? 1 }), theme, seconds)
  }, [])

  /** The whole frame (on screen, or into an export). */
  const paint = React.useCallback((ctx: CanvasRenderingContext2D, theme: Theme): void => {
    paintStill(ctx, theme)
    paintMoving(ctx, theme)
  }, [paintStill, paintMoving])

  const draw = React.useCallback((): void => {
    frameRef.current = null
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    const size = sizeRef.current
    if (!canvas || !ctx || size.width <= 0 || size.height <= 0) return
    if (!inputs.current.embedded) noteCanvas(inputs.current.slot, { size, camera: cameraRef.current })
    const dpr = canvas.ownerDocument.defaultView?.devicePixelRatio || 1
    const theme = readTheme(canvas)
    // While particles run, the rest of the frame is kept and only they are drawn anew.
    const still = flowRef.current.running ? layerRef.current.of(canvas, repaintRef.current, (layer) => {
      layer.setTransform(dpr, 0, 0, dpr, 0, 0)
      paintStill(layer, theme)
    }) : null
    repaintRef.current = false
    if (still) {
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.drawImage(still, 0, 0)
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    if (!still) paintStill(ctx, theme)
    paintMoving(ctx, theme)
  }, [paintMoving, paintStill])

  const invalidate = React.useCallback((): void => {
    repaintRef.current = true
    const view = canvasRef.current?.ownerDocument.defaultView
    if (frameRef.current === null && view) frameRef.current = view.requestAnimationFrame(draw)
  }, [draw])

  // 3D exports as PNG only: its surfaces are thousands of depth-sorted polygons, which an SVG would carry as seams.
  React.useEffect(() => embedded ? undefined : registerExporter(graph, {
    mode: () => inputs.current.view.id,
    formats: ['png'],
    render: async () => {
      const canvas = canvasRef.current
      const size = sizeRef.current
      if (!canvas || size.width <= 0 || size.height <= 0) throw new Error(uiText('export.noCanvas'))
      const theme = readTheme(canvas)
      return renderPng(canvas.ownerDocument, size, (ctx) => paint(ctx, theme))
    }
  }), [embedded, graph, paint])

  const setCamera = React.useCallback((next: Camera): void => {
    const camera = { yaw: next.yaw, pitch: Math.max(-MAX_PITCH, Math.min(MAX_PITCH, next.pitch)), range: Math.max(MIN_RANGE, Math.min(MAX_RANGE, next.range)) }
    cameraRef.current = camera
    if (!inputs.current.embedded) {
      store.cameras[inputs.current.slot] = camera
      store.noteCamera()
    }
    invalidate()
  }, [invalidate, store])

  // Each 3D sheet keeps its own camera.
  React.useEffect(() => {
    cameraRef.current = (inputs.current.embedded ? undefined : store.cameras[slot]) ?? home
    invalidate()
  }, [slot, store, home, invalidate])

  React.useEffect(() => { invalidate() }, [rows, engine, units, invalidate])

  // A visible vector field set to flow runs its particles over the frame, for as long as one is shown.
  const flowing = React.useMemo(() => {
    if (!engine || !rows.some((row) => row.flow === true && !row.hidden)) return false
    const analyses = engine.analyze(view.id, rows)
    return rows.some((row, index) => row.flow === true && !row.hidden && analyses[index]?.kind === 'field3')
  }, [engine, rows, view.id])
  React.useEffect(() => {
    const canvas = canvasRef.current
    if (!flowing || !canvas || prefersStill(canvas.ownerDocument.defaultView)) return
    const flow = flowRef.current
    flow.running = true
    invalidate()
    const stop = runFlow(canvas, (seconds) => {
      flow.seconds = seconds
      // Drawn at once, in this frame, unless the frame is about to be drawn anyway.
      if (frameRef.current === null) draw()
    })
    return () => {
      flow.running = false
      stop()
      invalidate()
    }
  }, [draw, flowing, invalidate])

  React.useEffect(() => {
    const wrap = wrapRef.current
    const canvas = canvasRef.current
    if (!wrap || !canvas) return
    const view = canvas.ownerDocument.defaultView as Window & typeof globalThis
    const resize = (): void => {
      const rect = wrap.getBoundingClientRect()
      const dpr = view.devicePixelRatio || 1
      if (sizeRef.current.width === rect.width && sizeRef.current.height === rect.height) return
      sizeRef.current = { width: rect.width, height: rect.height }
      canvas.width = Math.max(1, Math.round(rect.width * dpr))
      canvas.height = Math.max(1, Math.round(rect.height * dpr))
      canvas.style.width = `${rect.width}px`
      canvas.style.height = `${rect.height}px`
      invalidate()
    }
    resize()
    const observer = new view.ResizeObserver(resize)
    observer.observe(wrap)
    const theme = new view.MutationObserver(invalidate)
    theme.observe(canvas.ownerDocument.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] })
    const onWheel = (event: WheelEvent): void => {
      // In a note only a pinch (the wheel with Control) zooms; the plain wheel scrolls the note past the graph.
      if (inputs.current.embedded && !event.ctrlKey) return
      event.preventDefault()
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? sizeRef.current.height : 1
      const delta = Math.max(-300, Math.min(300, event.deltaY * unit))
      const camera = cameraRef.current
      setCamera({ ...camera, range: camera.range * Math.exp(delta * (event.ctrlKey ? 0.01 : 0.002)) })
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      observer.disconnect()
      theme.disconnect()
      canvas.removeEventListener('wheel', onWheel)
      if (frameRef.current !== null) view.cancelAnimationFrame(frameRef.current)
      frameRef.current = null
    }
  }, [invalidate, setCamera])

  const onPointerDown = (event: PointerEvent<HTMLCanvasElement>): void => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, camera: cameraRef.current }
  }

  const onPointerMove = (event: PointerEvent<HTMLCanvasElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.id !== event.pointerId) return
    // Dragging right turns the front of the scene with the pointer; dragging down looks from higher up.
    setCamera({ ...drag.camera, yaw: drag.camera.yaw + (event.clientX - drag.x) * 0.008, pitch: drag.camera.pitch + (event.clientY - drag.y) * 0.008 })
  }

  const endDrag = (event: PointerEvent<HTMLCanvasElement>): void => {
    if (dragRef.current?.id === event.pointerId) dragRef.current = null
  }

  const zoomBy = (factor: number): void => setCamera({ ...cameraRef.current, range: cameraRef.current.range / factor })
  const reset = (): void => setCamera(home)

  const onKeyDown = (event: KeyboardEvent<HTMLCanvasElement>): void => {
    const camera = cameraRef.current
    const step = 0.1
    const moves: Record<string, () => void> = {
      ArrowLeft: () => setCamera({ ...camera, yaw: camera.yaw - step }),
      ArrowRight: () => setCamera({ ...camera, yaw: camera.yaw + step }),
      ArrowUp: () => setCamera({ ...camera, pitch: camera.pitch - step }),
      ArrowDown: () => setCamera({ ...camera, pitch: camera.pitch + step }),
      '+': () => zoomBy(1.5),
      '=': () => zoomBy(1.5),
      '-': () => zoomBy(1 / 1.5),
      '0': reset
    }
    const move = moves[event.key]
    if (move && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault()
      move()
    }
  }

  return (
    <div className="grapher-canvas-wrap" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        className="grapher-canvas grapher-canvas-space"
        tabIndex={0}
        aria-label={uiText(embedded ? 'graph.canvas3dEmbedded' : 'graph.canvas3d', { mode: uiText(`mode.${view.id}`) })}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={onKeyDown}
      />
      <div className="grapher-zoom" role="group" aria-label={uiText('zoom.group')}>
        <button type="button" className="grapher-zoom-button" onClick={() => zoomBy(1.5)} aria-label={uiText('zoom.in')} title={uiText('zoom.in')}><Plus /></button>
        <button type="button" className="grapher-zoom-button" onClick={() => zoomBy(1 / 1.5)} aria-label={uiText('zoom.out')} title={uiText('zoom.out')}><Minus /></button>
        <button type="button" className="grapher-zoom-button" onClick={reset} aria-label={uiText('zoom.reset')} title={uiText('zoom.reset')}><Fit /></button>
        {embedded ? null : <AxisControls graph={graph} mode={view.id} units={units} />}
      </div>
    </div>
  )
}
