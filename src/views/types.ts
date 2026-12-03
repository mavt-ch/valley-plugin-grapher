import type { ReactElement } from 'react'
import type { System } from '../coordinates'
import type { AxisUnits, GridPainter } from '../draw'

export type { AxisUnits }

/**
 * Every view of Grapher, one folder each under `src/views/<id>/`. A new view adds its id here, its folder with a
 * `ViewDefinition`, an entry in `src/views/index.ts`, a kernel mode in `src/wasm/src/sheet.rs` and its locale keys
 * (`mode.<id>`, `mode.<id>.hint`). Coordinates of the 3D view are a matter of each row (`src/coordinates.ts`).
 */
export type Mode = 'cartesian' | 'polar' | 'space' | 'complex' | 'complexSpace'

/** An example row of a fresh sheet: its text, or its text with a parameter range (and a second one for a surface), or its
 * text with options such as level curves on the floor. */
export type Example =
  | string
  | readonly [text: string, from: string, to: string]
  | readonly [text: string, from: string, to: string, from2: string, to2: string]
  | { readonly text: string; readonly floor?: boolean }

/** A button of the sidebar's insert bar: a template typed into the edited row at the caret, or the table row. */
export interface Insert {
  /** Locale key `insert.<id>` names the feature in the tooltip. */
  id: string
  /** A text glyph such as Σ, or a small icon. */
  glyph: string | ((props: { className?: string }) => ReactElement)
  /** The template, or `table` for a table of points. */
  text: string
  /** The part of the template typing replaces; the caret goes to the end when absent. */
  select?: string
  /** A row the template refers to, added above it when the sheet has no row starting with its text up to `=`. */
  needs?: string
  /** The coordinates the template is written in; it sets them on the row it starts. */
  system?: System
  /** The template in a row written in other coordinates. */
  forms?: Readonly<Partial<Record<System, { text: string; select?: string }>>>
}

interface CommonView {
  id: Mode
  /** The kernel's mode number (`plot_analyze`). */
  kernel: number
  icon: (props: { className?: string }) => ReactElement
  /** Shown in the empty last row. */
  placeholder: string
  examples: readonly Example[]
  /** The insert bar's buttons, each accepted by this view's kernel mode; no bar when absent. */
  inserts?: readonly Insert[]
}

/** A flat view: pan and zoom over a grid. */
export interface PlaneView extends CommonView {
  canvas: 'plane'
  /** Units across the width of a fresh view. */
  homeSpan: number
  grid: GridPainter
  /** The axis labels a fresh sheet uses; the labels button under the zoom buttons picks another. */
  units: AxisUnits
  /** Complex numbers as arrows from 0 and readouts as `a + bi`. */
  complex?: boolean
  /** The header's scale menu offers logarithmic axes (semi-log and log–log). */
  logAxes?: boolean
}

/** An orbiting 3D view inside a cube. */
export interface SpaceView extends CommonView {
  canvas: 'space'
  axisNames: readonly [string, string, string]
  /** Half the edge of the cube a fresh or reset view shows; 10 when not given. */
  homeRange?: number
  /** Rows may be written in cylindrical or spherical coordinates. */
  systems?: boolean
}

export type ViewDefinition = PlaneView | SpaceView
