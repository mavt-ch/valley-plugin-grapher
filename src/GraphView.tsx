import { React } from './runtime'
import type { KeyboardEvent, PointerEvent, ReactElement } from 'react'
import { colorOf, axisX, axisY, drawHover, drawLabel, drawMarkers, findHit, formatPoint, paintPlane, pixelsX, pixelsY, readTheme, toScreenX, toScreenY, type Hover, type Size, type Theme } from './draw'
import { NOTICE_SECONDS, onExportNotice, registerExporter, renderPng, renderSvg, type ExportNotice } from './exporting'
import { MARKER, type Marker, type PlotEngine, type RowAnalysis, type SamplePath, type Viewport } from './engine'
import { Fit, Minus, Plus } from './icons'
import { uiText } from './localization'
import { MAIN_GRAPH, SCALE_AXES, graphIdOf, scaleOf, unitsOf, type AxisScale, type AxisUnits, type Row } from './model'
import { getStore, useGrapher } from './store'
import { noteCanvas } from './details'
import { StillLayer, drawFlow, planeStreams, prefersStill, runFlow, type FlowStyle, type Stream } from './flow'
import { SpaceCanvas } from './Space'
import { AxisControls } from './AxisControls'
import { viewOf, type PlaneView } from './views'

const MIN_SCALE = 1e-3
const MAX_SCALE = 1e7
/** Pointer distance in pixels within which a marker is hovered or clicked, and how far a pinned marker may move between frames
 * (a slider step, a zoom) and still keep its label. */
const MARKER_REACH = 7
const PIN_FOLLOW = 24
const MAX_PINS = 12

/** What a marker is, in words: “Zero”, “Maximum”, “Zero · Minimum” for a touching root, “Intersection”. */
export function markerKind(kind: number): string {
  return (['zero', 'minimum', 'maximum', 'intersection'] as const).filter((name) => kind & MARKER[name]).map((name) => uiText(`marker.${name}`)).join(' · ')
}

/** A pinned marker: its curve and, for an intersection, the other curve by row id, so it survives rows moving; x and y
 * follow the marker as the view or a slider changes. */
interface Pin {
  id: string
  kind: number
  other: string | null
  x: number
  y: number
}

interface Placed {
  row: number
  marker: Marker
  sx: number
  sy: number
  pinned: boolean
}

/** The axis coordinate a fresh logarithmic axis is centred on: 10, so a fresh view runs from about 0.03 to 3000. */
const LOG_HOME = 1

/** A fresh view; `axes` (the kernel's bits) makes x and y logarithmic, each centred on 10. */
export function homeView(view: PlaneView, size: Size, axes = 0): Viewport {
  const span = view.homeSpan
  const scale = Math.max(MIN_SCALE, Math.min(size.width / span, size.height / (span * 0.6)))
  return { cx: axes & 1 ? LOG_HOME : 0, cy: axes & 2 ? LOG_HOME : 0, scale, ...(axes ? { axes } : {}) }
}

/** The view zoomed by `factor` about the screen point (px, py), which stays over the same value (in axis coordinates,
 * so a logarithmic axis zooms about the decade under the pointer). */
function zoomed(view: Viewport, size: Size, factor: number, px: number, py: number): Viewport {
  const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, view.scale * factor))
  const ax = axisX(view, size, px)
  const ay = axisY(view, size, py)
  const next = { ...view, scale }
  return { ...next, cx: ax - (px - size.width / 2) / pixelsX(next), cy: ay + (py - size.height / 2) / pixelsY(next) }
}

interface CanvasProps {
  view: PlaneView
  units: AxisUnits
  /** Linear or logarithmic axes; a saved view drawn for other axes starts afresh. */
  scale?: AxisScale
  rows: readonly Row[]
  analyses: readonly RowAnalysis[]
  engine: PlotEngine | null
  /** The graph (tab) this canvas draws; each keeps its own view per sheet. */
  graph: string
  /** The camera slot (`graph:mode`, or the bookmark view's own). */
  slot: string
  /** A ```grapher``` block in a note: its camera is never saved, it offers no export, the plain wheel scrolls the note
   * (a pinch zooms) and the view opens on `home` when given. */
  embedded?: { home?: (size: Size) => Viewport }
}

/**
 * The graph: drag to pan, scroll or pinch to zoom about the pointer, hover a graph to trace it. Sampling runs
 * in the Rust kernel whenever the view or the rows change; drawing reads colours from the theme each frame.
 */
export const GraphCanvas = ({ view: plane, units, scale = 'linear', rows, analyses, engine, graph, slot, embedded }: CanvasProps): ReactElement => {
  const axes = SCALE_AXES[scale]
  const mode = plane.id
  const store = getStore()
  const wrapRef = React.useRef<HTMLDivElement>(null)
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const sizeRef = React.useRef<Size>({ width: 0, height: 0 })
  const viewRef = React.useRef<Viewport | null>(embedded ? null : store.viewports[slot] ?? null)
  const pathsRef = React.useRef<SamplePath[]>([])
  /** The particles of flowing vector fields: their ways, sampled with the paths, and the time they are drawn at, in seconds. */
  const flowRef = React.useRef<{ streams: Stream[]; seconds: number; running: boolean }>({ streams: [], seconds: 0, running: false })
  const layerRef = React.useRef(new StillLayer())
  const pointerRef = React.useRef<{ x: number; y: number } | null>(null)
  const dragRef = React.useRef<{ id: number; x: number; y: number; view: Viewport } | null>(null)
  const frameRef = React.useRef<{ id: number | null; resample: boolean; repaint: boolean }>({ id: null, resample: true, repaint: true })
  const inputs = React.useRef({ plane, units, axes, mode, slot, rows, analyses, engine, embedded })
  inputs.current = { plane, units, axes, mode, slot, rows, analyses, engine, embedded }
  /** Markers: computed per row on demand and kept until the next resample (pan, zoom, any row or slider change). */
  const generationRef = React.useRef(0)
  const markersRef = React.useRef<{ generation: number; rows: Map<number, Marker[]> }>({ generation: -1, rows: new Map() })
  const selectedRef = React.useRef<string | null>(null)
  const pinsRef = React.useRef<Pin[]>([])
  const placedRef = React.useRef<Placed[]>([])

  /** Visible curves y = f(x) on the Cartesian sheet carry markers. */
  const markable = React.useCallback((row: number): boolean => {
    const { mode, rows, analyses } = inputs.current
    const analysis = analyses[row]
    return mode === 'cartesian' && analysis?.kind === 'function' && analysis.axis === 'x' && rows[row] !== undefined && !rows[row].hidden
  }, [])

  const markersOf = React.useCallback((row: number): Marker[] => {
    const { mode, rows, engine } = inputs.current
    const cache = markersRef.current
    if (cache.generation !== generationRef.current) {
      cache.generation = generationRef.current
      cache.rows.clear()
    }
    const cached = cache.rows.get(row)
    if (cached) return cached
    const view = viewRef.current
    const size = sizeRef.current
    let found: Marker[] = []
    try {
      if (engine && view) found = engine.markers(mode, rows, row, size.width, size.height, view)
    } catch {
      found = []
    }
    cache.rows.set(row, found)
    return found
  }, [])

  /** The markers to draw: every marker of the selected curve and of the curve under the pointer, and each pinned marker
   * matched again to the nearest marker of its kind (it hides while none is near, as when a slider moves it off). */
  const placeMarkers = React.useCallback((hovered: number | null): Placed[] => {
    const { rows } = inputs.current
    const view = viewRef.current
    const size = sizeRef.current
    if (!view) return []
    const indexOf = (id: string | null): number => (id === null ? -1 : rows.findIndex((row) => row.id === id))
    const place = (row: number, marker: Marker, pinned: boolean): Placed => ({ row, marker, sx: toScreenX(view, size, marker.x), sy: toScreenY(view, size, marker.y), pinned })
    const active = new Set<number>()
    const selected = indexOf(selectedRef.current)
    if (selected < 0) selectedRef.current = null
    else if (markable(selected)) active.add(selected)
    if (hovered !== null && markable(hovered)) active.add(hovered)
    const placed: Placed[] = []
    for (const row of active) for (const marker of markersOf(row)) placed.push(place(row, marker, false))
    for (const pin of pinsRef.current) {
      const row = indexOf(pin.id)
      const other = pin.other === null ? null : indexOf(pin.other)
      if (row < 0 || other === -1 || !markable(row)) continue
      let best: Marker | null = null
      let distance = PIN_FOLLOW
      for (const marker of markersOf(row)) {
        if (marker.kind !== pin.kind || marker.other !== other) continue
        const away = Math.hypot(toScreenX(view, size, marker.x) - toScreenX(view, size, pin.x), toScreenY(view, size, marker.y) - toScreenY(view, size, pin.y))
        if (away < distance) [best, distance] = [marker, away]
      }
      if (!best) continue
      pin.x = best.x
      pin.y = best.y
      const shown = placed.find((entry) => entry.row === row && entry.marker === best)
      if (shown) shown.pinned = true
      else placed.push(place(row, best, true))
    }
    placedRef.current = placed
    return placed
  }, [markable, markersOf])

  const hoverAt = React.useCallback((x: number, y: number): Hover | null => {
    const { mode, rows, analyses, engine } = inputs.current
    const view = viewRef.current
    const hit = findHit(pathsRef.current, x, y)
    if (!hit || !view) return null
    const analysis = analyses[hit.row]
    const size = sizeRef.current
    if (analysis?.kind === 'function' && engine) {
      // Trace the function itself rather than the chord between two samples.
      if (analysis.axis === 'x') {
        const wy = engine.evaluate(mode, rows, hit.row, hit.wx)
        if (Number.isFinite(wy)) return { row: hit.row, sx: hit.sx, sy: toScreenY(view, size, wy), wx: hit.wx, wy, parameter: null }
      } else {
        const wx = engine.evaluate(mode, rows, hit.row, hit.wy)
        if (Number.isFinite(wx)) return { row: hit.row, sx: toScreenX(view, size, wx), sy: hit.sy, wx, wy: hit.wy, parameter: null }
      }
    }
    const parameter = analysis?.kind === 'polar' ? { name: 'θ', value: hit.parameter }
      : analysis?.kind === 'curve' ? { name: 't', value: hit.parameter }
        : analysis?.kind === 'contour' ? { name: `${analysis.name ?? 'f'}(x, y)`, value: hit.parameter } : null
    return { row: hit.row, sx: hit.sx, sy: hit.sy, wx: hit.wx, wy: hit.wy, parameter }
  }, [])

  /** Paints what rests: the grid, the graphs and the arrows. */
  const paintStill = React.useCallback((ctx: CanvasRenderingContext2D, theme: Theme): void => {
    const { plane, units, rows, analyses } = inputs.current
    if (viewRef.current) paintPlane(ctx, plane, units, rows, analyses, pathsRef.current, viewRef.current, sizeRef.current, theme, flowRef.current.running)
  }, [])

  /** Paints what moves on top of it: the particles, then the markers and the pointer's readout. An export paints the same
   * frame without the pointer: no readout, no hover or selection markers, only the pinned markers with their labels. */
  const paintMoving = React.useCallback((ctx: CanvasRenderingContext2D, theme: Theme, exporting: boolean): void => {
    const { plane, rows } = inputs.current
    const size = sizeRef.current
    if (!viewRef.current) return
    const colors = rows.map((row) => colorOf(row.color))
    const { streams, seconds, running } = flowRef.current
    if (running) drawFlow(ctx, streams, (index): FlowStyle => ({ color: colors[index] ?? theme.axis, shaded: rows[index]?.magnitude !== false, speed: rows[index]?.flowSpeed ?? 1 }), theme, seconds)
    // While the button is down, markers and the readout stay until the pointer moves: a click must not make them blink.
    const drag = dragRef.current
    const pointer = !exporting && pointerRef.current && !(drag && Math.hypot(pointerRef.current.x - drag.x, pointerRef.current.y - drag.y) >= 4) ? pointerRef.current : null
    const placed = placeMarkers(pointer ? findHit(pathsRef.current, pointer.x, pointer.y)?.row ?? null : null).filter((entry) => !exporting || entry.pinned)
    drawMarkers(ctx, placed, theme)
    for (const entry of placed) if (entry.pinned) drawLabel(ctx, entry.sx, entry.sy, [markerKind(entry.marker.kind), formatPoint(entry.marker.x, entry.marker.y)], size, theme)
    const onMarker = pointer ? placed.find((entry) => Math.hypot(entry.sx - pointer.x, entry.sy - pointer.y) <= MARKER_REACH) : undefined
    const hover: Hover | null = onMarker
      ? { row: onMarker.row, sx: onMarker.sx, sy: onMarker.sy, wx: onMarker.marker.x, wy: onMarker.marker.y, parameter: null, label: markerKind(onMarker.marker.kind) }
      : pointer ? hoverAt(pointer.x, pointer.y) : null
    if (hover && !onMarker?.pinned) drawHover(ctx, hover, colors[hover.row] ?? theme.axis, size, theme, plane.complex)
  }, [hoverAt, placeMarkers])

  const paint = React.useCallback((ctx: CanvasRenderingContext2D, theme: Theme, exporting: boolean): void => {
    paintStill(ctx, theme)
    paintMoving(ctx, theme, exporting)
  }, [paintStill, paintMoving])

  /** The view and the sampled paths for the current size, resampled when the view or the rows changed since the last frame. */
  const prepare = React.useCallback((): void => {
    const frame = frameRef.current
    const size = sizeRef.current
    const { plane, axes, mode, rows, engine, embedded } = inputs.current
    // A view saved for other axes (linear while the scale is now logarithmic, or the other way) starts afresh.
    if (viewRef.current && (viewRef.current.axes ?? 0) !== axes) viewRef.current = null
    const view = viewRef.current ?? (viewRef.current = embedded?.home?.(size) ?? homeView(plane, size, axes))
    if (!embedded) noteCanvas(inputs.current.slot, { size, view, pins: pinsRef.current.length })
    if (!frame.resample) return
    frame.resample = false
    generationRef.current += 1
    try {
      pathsRef.current = engine ? engine.sample(mode, rows, size.width, size.height, view) : []
    } catch {
      pathsRef.current = []
    }
    flowRef.current.streams = planeStreams(pathsRef.current)
  }, [])

  const draw = React.useCallback((): void => {
    const frame = frameRef.current
    frame.id = null
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    const size = sizeRef.current
    if (!canvas || !ctx || size.width <= 0 || size.height <= 0) return
    prepare()
    const dpr = canvas.ownerDocument.defaultView?.devicePixelRatio || 1
    const theme = readTheme(canvas)
    // While particles run, the rest of the frame is kept and only they are drawn anew.
    const still = flowRef.current.running ? layerRef.current.of(canvas, frame.repaint, (layer) => {
      layer.setTransform(dpr, 0, 0, dpr, 0, 0)
      paintStill(layer, theme)
    }) : null
    frame.repaint = false
    if (still) {
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.drawImage(still, 0, 0)
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    if (!still) paintStill(ctx, theme)
    paintMoving(ctx, theme, false)
  }, [paintMoving, paintStill, prepare])

  const invalidate = React.useCallback((resample: boolean, repaint = true): void => {
    const frame = frameRef.current
    frame.resample ||= resample
    frame.repaint ||= repaint
    const view = canvasRef.current?.ownerDocument.defaultView
    if (frame.id === null && view) frame.id = view.requestAnimationFrame(draw)
  }, [draw])

  const setView = React.useCallback((next: Viewport): void => {
    viewRef.current = next
    if (!inputs.current.embedded) {
      store.viewports[inputs.current.slot] = next
      store.noteCamera()
    }
    invalidate(true)
  }, [invalidate, store])

  // The tab's menu exports this frame: the paths sampled last, at the canvas's size, in the theme's colours.
  const exporting = !embedded
  React.useEffect(() => exporting ? registerExporter(graph, {
    mode: () => inputs.current.mode,
    formats: ['png', 'svg'],
    render: async (format) => {
      const canvas = canvasRef.current
      const size = sizeRef.current
      if (!canvas || size.width <= 0 || size.height <= 0) throw new Error(uiText('export.noCanvas'))
      prepare()
      const theme = readTheme(canvas)
      try {
        return format === 'svg' ? renderSvg(canvas.ownerDocument, size, (ctx) => paint(ctx, theme, true)) : await renderPng(canvas.ownerDocument, size, (ctx) => paint(ctx, theme, true))
      } finally {
        invalidate(false)
      }
    }
  }) : undefined, [exporting, graph, paint, prepare, invalidate])

  // A new sheet brings its own camera, and leaves the other sheet's selection and pins behind.
  React.useEffect(() => {
    viewRef.current = inputs.current.embedded ? null : store.viewports[slot] ?? null
    selectedRef.current = null
    pinsRef.current = []
    invalidate(true)
  }, [slot, store, invalidate])

  React.useEffect(() => { invalidate(true) }, [rows, engine, invalidate])
  React.useEffect(() => { invalidate(false) }, [units, invalidate])
  React.useEffect(() => { invalidate(true) }, [axes, invalidate])

  // A visible vector field set to flow runs its particles over the frame, for as long as one is shown.
  const flowing = rows.some((row, index) => row.flow === true && !row.hidden && analyses[index]?.kind === 'field')
  React.useEffect(() => {
    const canvas = canvasRef.current
    if (!flowing || !canvas || prefersStill(canvas.ownerDocument.defaultView)) return
    const flow = flowRef.current
    flow.running = true
    invalidate(false)
    const stop = runFlow(canvas, (seconds) => {
      flow.seconds = seconds
      // Drawn at once, in this frame, unless the frame is about to be drawn anyway.
      if (frameRef.current.id === null) draw()
    })
    return () => {
      flow.running = false
      stop()
      invalidate(false)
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
      const previous = sizeRef.current
      if (previous.width === rect.width && previous.height === rect.height) return
      sizeRef.current = { width: rect.width, height: rect.height }
      canvas.width = Math.max(1, Math.round(rect.width * dpr))
      canvas.height = Math.max(1, Math.round(rect.height * dpr))
      canvas.style.width = `${rect.width}px`
      canvas.style.height = `${rect.height}px`
      invalidate(true)
    }
    resize()
    const observer = new view.ResizeObserver(resize)
    observer.observe(wrap)
    // The host restyles the document when the appearance changes; repaint with the new tokens.
    const theme = new view.MutationObserver(() => invalidate(false))
    theme.observe(canvas.ownerDocument.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] })
    const onWheel = (event: WheelEvent): void => {
      // In a note only a pinch (the wheel with Control) zooms; the plain wheel scrolls the note past the graph.
      if (inputs.current.embedded && !event.ctrlKey) return
      event.preventDefault()
      const current = viewRef.current
      if (!current) return
      const rect = canvas.getBoundingClientRect()
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1
      const delta = Math.max(-300, Math.min(300, event.deltaY * unit))
      setView(zoomed(current, sizeRef.current, Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.002)), event.clientX - rect.left, event.clientY - rect.top))
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      observer.disconnect()
      theme.disconnect()
      canvas.removeEventListener('wheel', onWheel)
      const frame = frameRef.current
      if (frame.id !== null) view.cancelAnimationFrame(frame.id)
      frame.id = null
    }
  }, [invalidate, setView])

  const local = (event: { clientX: number; clientY: number }): { x: number; y: number } => {
    const rect = canvasRef.current?.getBoundingClientRect()
    return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) }
  }

  const onPointerDown = (event: PointerEvent<HTMLCanvasElement>): void => {
    if (event.button !== 0 || !viewRef.current) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const at = local(event)
    dragRef.current = { id: event.pointerId, x: at.x, y: at.y, view: viewRef.current }
    invalidate(false)
  }

  const onPointerMove = (event: PointerEvent<HTMLCanvasElement>): void => {
    const at = local(event)
    pointerRef.current = at
    const drag = dragRef.current
    if (drag && drag.id === event.pointerId) {
      const { view } = drag
      setView({ ...view, cx: view.cx - (at.x - drag.x) / pixelsX(view), cy: view.cy + (at.y - drag.y) / pixelsY(view) })
      return
    }
    invalidate(false, false)
  }

  /** A click (no drag) on a marker pins or unpins its label; on a curve y = f(x) it selects the curve, so its markers stay;
   * anywhere else it clears the selection. */
  const clickAt = (x: number, y: number): void => {
    const { rows } = inputs.current
    // Placed again for the point clicked: the frame drawn while the button was down shows no hover markers.
    const target = placeMarkers(findHit(pathsRef.current, x, y)?.row ?? null).find((entry) => Math.hypot(entry.sx - x, entry.sy - y) <= MARKER_REACH)
    if (target) {
      const id = rows[target.row]?.id
      if (!id) return
      const { kind, other: index, x: mx, y: my } = target.marker
      const other = index === null ? null : rows[index]?.id ?? null
      const same = (pin: Pin): boolean => pin.id === id && pin.kind === kind && pin.other === other && pin.x === mx && pin.y === my
      pinsRef.current = target.pinned ? pinsRef.current.filter((pin) => !same(pin)) : [...pinsRef.current, { id, kind, other, x: mx, y: my }].slice(-MAX_PINS)
    } else {
      const hit = findHit(pathsRef.current, x, y)
      const id = hit && markable(hit.row) ? rows[hit.row]?.id ?? null : null
      selectedRef.current = id !== null && selectedRef.current !== id ? id : null
    }
    invalidate(false)
  }

  const endDrag = (event: PointerEvent<HTMLCanvasElement>): void => {
    const drag = dragRef.current
    if (drag?.id === event.pointerId) {
      dragRef.current = null
      const at = local(event)
      if (event.type === 'pointerup' && Math.hypot(at.x - drag.x, at.y - drag.y) < 4) clickAt(at.x, at.y)
    }
    invalidate(false)
  }

  const zoomBy = (factor: number): void => {
    const current = viewRef.current
    const size = sizeRef.current
    if (current) setView(zoomed(current, size, factor, size.width / 2, size.height / 2))
  }

  const reset = (): void => {
    const { embedded, plane, slot, axes } = inputs.current
    if (!embedded) delete store.viewports[slot]
    setView(embedded?.home?.(sizeRef.current) ?? homeView(plane, sizeRef.current, axes))
  }

  const onKeyDown = (event: KeyboardEvent<HTMLCanvasElement>): void => {
    const current = viewRef.current
    if (!current) return
    const [panX, panY] = [60 / pixelsX(current), 60 / pixelsY(current)]
    const moves: Record<string, () => void> = {
      ArrowLeft: () => setView({ ...current, cx: current.cx - panX }),
      ArrowRight: () => setView({ ...current, cx: current.cx + panX }),
      ArrowUp: () => setView({ ...current, cy: current.cy + panY }),
      ArrowDown: () => setView({ ...current, cy: current.cy - panY }),
      '+': () => zoomBy(1.5),
      '=': () => zoomBy(1.5),
      '-': () => zoomBy(1 / 1.5),
      '0': reset,
      Escape: () => {
        selectedRef.current = null
        pinsRef.current = []
        invalidate(false)
      }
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
        className="grapher-canvas"
        tabIndex={0}
        aria-label={uiText(embedded ? 'graph.canvasEmbedded' : 'graph.canvas', { mode: uiText(`mode.${mode}`) })}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={() => { pointerRef.current = null; invalidate(false) }}
        onKeyDown={onKeyDown}
      />
      <div className="grapher-zoom" role="group" aria-label={uiText('zoom.group')}>
        <button type="button" className="grapher-zoom-button" onClick={() => zoomBy(1.5)} aria-label={uiText('zoom.in')} title={uiText('zoom.in')}><Plus /></button>
        <button type="button" className="grapher-zoom-button" onClick={() => zoomBy(1 / 1.5)} aria-label={uiText('zoom.out')} title={uiText('zoom.out')}><Minus /></button>
        <button type="button" className="grapher-zoom-button" onClick={reset} aria-label={uiText('zoom.reset')} title={uiText('zoom.reset')}><Fit /></button>
        {embedded ? null : <AxisControls graph={graph} mode={mode} units={units} scale={plane.logAxes ? scale : undefined} />}
      </div>
    </div>
  )
}

/** A main-workspace tab: its own graph (the main one without an instance id), edited in the sidebar while focused. */
export const GraphTab = ({ instanceId }: { instanceId?: string }): ReactElement => {
  const tab = instanceId || MAIN_GRAPH
  const { loaded, document, engine, problems } = useGrapher()
  const store = getStore()
  React.useEffect(() => { if (loaded) store.ensureGraph(tab) }, [loaded, tab])
  // The tab shows its own graph (or, for a tab from before, the graph it was pointed at); while the bookmark list is
  // open, that graph's bookmark view instead of its expressions.
  const id = graphIdOf(document, tab)
  const graph = store.shownGraph(id)
  const mode = graph.mode
  const slot = store.shownSlot(id, mode)
  const view = viewOf(mode)
  const rows = graph.sheets[mode]
  const analyses = React.useMemo(() => (engine ? engine.analyze(mode, rows) : []), [engine, mode, rows])
  const engineProblem = problems.find((problem) => problem.key === 'problem.engine')
  const tabRef = React.useRef<HTMLDivElement>(null)
  const [notice, setNotice] = React.useState<ExportNotice | null>(null)
  React.useEffect(() => onExportNotice(id, setNotice), [id])
  // The notice fades after a few seconds, timed in the tab's own window.
  React.useEffect(() => {
    const view = tabRef.current?.ownerDocument.defaultView
    if (!notice || !view) return
    const timer = view.setTimeout(() => setNotice(null), NOTICE_SECONDS * 1000)
    return () => view.clearTimeout(timer)
  }, [notice])
  return (
    <div className="grapher-tab" ref={tabRef}>
      <div className="grapher-topbar">
        <span className="grapher-topbar-title">{uiText(`mode.${mode}`)}</span>
      </div>
      {engineProblem ? <p role="alert" className="grapher-alert">{uiText('problem.engine', { message: engineProblem.message })}</p> : null}
      <div className="grapher-stage">
        {view.canvas === 'space' ? <SpaceCanvas key={slot} view={view} rows={rows} engine={engine} graph={id} slot={slot} units={unitsOf(graph, mode)} /> : <GraphCanvas key={slot} view={view} units={unitsOf(graph, mode)} scale={scaleOf(graph, mode)} rows={rows} analyses={analyses} engine={engine} graph={id} slot={slot} />}
      </div>
      {notice ? <p className={`grapher-export-notice${notice.ok ? '' : ' grapher-export-failed'}`} role="status">{notice.text}</p> : null}
    </div>
  )
}
