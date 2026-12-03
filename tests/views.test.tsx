import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { UiMenuItem } from '@valley/plugin-sdk'
import { createMockValleyApi, loadPackageWasm, type PackageWasmModule } from '@valley/plugin-testkit'
import { LEGACY_FILE, getStore } from '../src/store'
import { SCALE_AXES, graphOf } from '../src/model'
import { pluginDataDirectoryPath } from '@valley/plugin-sdk/paths'
import type { ValleyPluginManifest } from '@valley/plugin-sdk/types'
import * as plugin from '../src/index'
import { Sidebar } from '../src/Sidebar'
import { GraphTab } from '../src/GraphView'
import { Reference } from '../src/Reference'
import manifest from '../manifest.json'
import config from '../config.json'

const declared = { ...manifest, ...config } as unknown as ValleyPluginManifest
const FILE = `${pluginDataDirectoryPath('grapher')}/graphs.json`
let module: PackageWasmModule
let disposers: (() => Promise<void>)[] = []

beforeAll(async () => { module = await loadPackageWasm(process.cwd(), 'plot') })
afterEach(async () => {
  await Promise.all(disposers.splice(0).map((dispose) => dispose()))
  document.head.querySelectorAll('style[id]').forEach((style) => style.remove())
})

type Mock = ReturnType<typeof createMockValleyApi>

/** Opens the view list from the header's view button and picks a view by name. */
async function pick(name: string): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: /^View:/ }))
  fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Coordinate system' })).getByRole('radio', { name: new RegExp(`^${name}`) }))
}

function mount(files: Record<string, string> = {}) {
  const mock = createMockValleyApi({ manifest: declared, wasm: { modules: [module] }, files })
  disposers.push(plugin.register(mock.api))
  return mock
}

describe('the sidebar', () => {
  it('picks the view from a list in place of the expressions', async () => {
    mount()
    render(<Sidebar />)
    expect(await screen.findByRole('button', { name: 'View: Cartesian' })).toBeTruthy()
    expect(screen.getByDisplayValue('y = x^2 - 2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'View: Cartesian' }))
    const options = within(screen.getByRole('radiogroup', { name: 'Coordinate system' })).getAllByRole('radio')
    expect(options.map((option) => option.querySelector('.grapher-view-option-name')?.textContent)).toEqual(['Cartesian', 'Polar', '3D', 'Complex', 'Complex 3D'])
    expect(options[0].getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByDisplayValue('y = x^2 - 2')).toBeNull()
    fireEvent.keyDown(options[0], { key: 'Escape' })
    expect(await screen.findByDisplayValue('y = x^2 - 2')).toBeTruthy()
    // The axis labels moved out of the header into the graph's control stack.
    expect(screen.queryByRole('radio', { name: 'Axes in real numbers' })).toBeNull()
  })

  it('picks the axis labels and scale from round buttons under the zoom buttons, like Map\'s layer picker', async () => {
    const mock = mount()
    render(<><Sidebar /><GraphTab /></>)
    await screen.findByDisplayValue('y = x^2 - 2')
    const labels = await screen.findByRole('button', { name: 'Axis labels: Axes in real numbers' })
    expect(labels.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('group', { name: 'Axis labels' })).toBeNull()
    fireEvent.click(labels)
    const choices = within(screen.getByRole('group', { name: 'Axis labels' })).getAllByRole('button')
    expect(choices.map((choice) => choice.textContent)).toEqual(['ℝ', 'π', '°', '10ⁿ'])
    expect(choices[0].getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(choices[1])
    await waitFor(async () => expect(await mock.api.data.files.readText('graphs.json')).toContain('"cartesian": "pi"'), { timeout: 2000 })
    // Picking keeps the choices open; Escape closes them.
    expect(within(screen.getByRole('group', { name: 'Axis labels' })).getByRole('button', { name: /^Axes in multiples of π/ }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'Axis labels' })).toBeNull()
    // The scale picker: opening it closes the labels; lin, log_y, log_x and log_xy.
    fireEvent.click(screen.getByRole('button', { name: /^Axis labels/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Axis scale: Linear' }))
    expect(screen.queryByRole('group', { name: 'Axis labels' })).toBeNull()
    const scales = within(screen.getByRole('group', { name: 'Axis scale' })).getAllByRole('button')
    expect(scales.map((choice) => choice.getAttribute('aria-label'))).toEqual(['Linear', 'Logarithmic y', 'Logarithmic x', 'Log–log'])
    expect(scales.map((choice) => choice.textContent)).toEqual(['lin', 'logy', 'logx', 'logxy'])
    fireEvent.click(scales[1])
    expect(screen.getByRole('button', { name: 'Axis scale: Logarithmic y' })).toBeTruthy()
    await waitFor(async () => expect(JSON.parse((await mock.api.data.files.readText('graphs.json')) ?? '{}').scales).toEqual({ cartesian: 'log-y' }), { timeout: 2000 })
    // A click outside closes it; back to linear is stored as no entry.
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('group', { name: 'Axis scale' })).toBeNull()
    act(() => getStore().setScale('main', 'cartesian', 'linear'))
    await waitFor(async () => expect(JSON.parse((await mock.api.data.files.readText('graphs.json')) ?? '{}').scales).toBeUndefined(), { timeout: 2000 })
    // Polar has labels but no scale; 3D keeps the labels picker.
    await pick('Polar')
    expect(await screen.findByDisplayValue('r = 1 + cos(θ)')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Axis labels/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Axis scale/ })).toBeNull()
    await pick('3D')
    expect(await screen.findByRole('button', { name: 'Axis labels: Axes in real numbers' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Axis labels: Axes in real numbers' }))
    fireEvent.click(within(screen.getByRole('group', { name: 'Axis labels' })).getByRole('button', { name: /^Axes in multiples of π/ }))
    await waitFor(async () => expect(await mock.api.data.files.readText('graphs.json')).toContain('"space": "pi"'), { timeout: 2000 })
    expect(screen.queryByRole('button', { name: /^Axis scale/ })).toBeNull()
    expect(SCALE_AXES.log).toBe(3)
  })

  it('offers sliders for undefined names and saves the sheet', async () => {
    const mock = mount()
    render(<Sidebar />)
    const inputs = await screen.findAllByRole('textbox', { name: /Expression/ })
    const trailing = inputs[inputs.length - 1]
    fireEvent.change(trailing, { target: { value: 'y = m x' } })
    const add = await screen.findByRole('button', { name: 'Add slider m' })
    fireEvent.click(add)
    expect(await screen.findByDisplayValue('m = 1')).toBeTruthy()
    expect(await screen.findByRole('slider', { name: 'Value of m' })).toBeTruthy()
    await waitFor(async () => expect(await mock.api.data.files.readText('graphs.json')).toContain('"m = 1"'), { timeout: 2000 })
  })

  const ranged = (text: string, mode = 'parametric', row: Record<string, unknown> = {}): Record<string, string> => ({ [FILE]: JSON.stringify({ version: 1, mode, sheets: { [mode]: [{ id: 'a', text, ...row }] } }) })
  /** Types a text into a field one character at a time, the field keeping its place in the document throughout. */
  const type = (field: HTMLElement, text: string): void => {
    act(() => field.focus())
    for (let end = 1; end <= text.length; end++) {
      fireEvent.change(field, { target: { value: text.slice(0, end) } })
      expect(field.isConnected).toBe(true)
      expect(document.activeElement).toBe(field)
    }
  }

  it('takes pi in a range field one letter at a time and keeps the last range meanwhile', async () => {
    mount(ranged('(prod(n, 1, 2, t/n), sin t)', 'parametric', { to: '5' }))
    render(<Sidebar />)
    const field = await screen.findByRole('textbox', { name: 'End of t' }) as HTMLInputElement
    type(field, 'p')
    expect(screen.queryByRole('button', { name: /Add slider/ })).toBeNull()
    expect(field.value).toBe('p')
    const saved = (): string => graphOf(getStore().getSnapshot().document, getStore().getSnapshot().active).sheets.cartesian[0].to
    expect(saved()).toBe('5')
    type(field, '-2pi/3')
    expect(saved()).toBe('-2pi/3')
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(saved()).toBe('5')
    expect(field.value).toBe('5')
  })

  it('keeps the range fields of a row whose bound is wrong and names the fault once the field is left', async () => {
    mount(ranged('(cos t, sin t)'))
    render(<Sidebar />)
    const field = await screen.findByRole('textbox', { name: 'End of t' }) as HTMLInputElement
    type(field, 'p')
    act(() => field.blur())
    expect(await screen.findByRole('button', { name: 'Add slider p' })).toBeTruthy()
    expect(screen.getByText('“p” is not defined')).toBeTruthy()
    expect(field.isConnected).toBe(true)
    expect(field.value).toBe('p')
    expect(field.getAttribute('aria-invalid')).toBe('true')
    type(field, 'pi')
    expect(screen.queryByRole('button', { name: 'Add slider p' })).toBeNull()
    expect(field.getAttribute('aria-invalid')).toBeNull()
  })

  it('keeps the step and count fields of level curves while they are typed into', async () => {
    mount(ranged('f(x, y) = x y', 'cartesian'))
    render(<Sidebar />)
    type(await screen.findByRole('textbox', { name: 'Step between levels' }), 'pi/4')
    expect(screen.queryByRole('button', { name: /Add slider/ })).toBeNull()
    type(screen.getByRole('textbox', { name: 'Step between levels' }), 'q')
    act(() => screen.getByRole('textbox', { name: 'Step between levels' }).blur())
    expect(screen.getByRole('button', { name: 'Add slider q' })).toBeTruthy()
    const step = screen.getByRole('textbox', { name: 'Step between levels' })
    act(() => step.focus())
    fireEvent.change(step, { target: { value: '' } })
    act(() => step.blur())
    const count = screen.getByRole('spinbutton', { name: 'Number of levels' }) as HTMLInputElement
    act(() => count.focus())
    fireEvent.change(count, { target: { value: '' } })
    expect(count.value).toBe('')
    fireEvent.change(count, { target: { value: '12' } })
    expect(graphOf(getStore().getSnapshot().document, getStore().getSnapshot().active).sheets.cartesian[0].levels).toBe(12)
    fireEvent.change(count, { target: { value: '' } })
    act(() => count.blur())
    expect(count.value).toBe('12')
  })

  it('waits for a pause in typing before it offers a slider for a half-typed word', async () => {
    mount()
    render(<Sidebar />)
    const inputs = await screen.findAllByRole('textbox', { name: /Expression/ })
    const input = inputs[inputs.length - 1]
    type(input, 'y = p')
    expect(screen.queryByRole('button', { name: 'Add slider p' })).toBeNull()
    expect(input.getAttribute('aria-invalid')).toBeNull()
    expect(await screen.findByRole('button', { name: 'Add slider p' }, { timeout: 3000 })).toBeTruthy()
    fireEvent.change(input, { target: { value: 'y = pi' } })
    expect(screen.queryByRole('button', { name: 'Add slider p' })).toBeNull()
    fireEvent.change(input, { target: { value: 'y = k' } })
    act(() => input.blur())
    expect(screen.getByRole('button', { name: 'Add slider k' })).toBeTruthy()
  })

  it('reads pi in a slider bound and pulls the value in only once the bound is typed', async () => {
    mount(ranged('a = 8', 'cartesian'))
    render(<Sidebar />)
    const max = await screen.findByRole('textbox', { name: 'Maximum of a' }) as HTMLInputElement
    type(max, '30')
    act(() => max.blur())
    expect(screen.getByDisplayValue('a = 8')).toBeTruthy()
    type(max, '2pi')
    act(() => max.blur())
    expect(max.value).toBe('6.2831853')
    expect(screen.getByDisplayValue('a = 6.2831853')).toBeTruthy()
  })

  it('gives a written multiple of π a slider and shows its value', async () => {
    mount(ranged('a = pi/2', 'cartesian'))
    render(<Sidebar />)
    const slider = await screen.findByRole('slider', { name: 'Value of a' })
    expect(screen.getByText('= 1.57079633')).toBeTruthy()
    expect(screen.getByDisplayValue('a = pi/2')).toBeTruthy()
    fireEvent.change(slider, { target: { value: '2.5' } })
    expect(screen.getByDisplayValue('a = 2.5')).toBeTruthy()
    expect(screen.queryByText(/^= /)).toBeNull()
  })

  it('keeps a slider bound it cannot read and says why, and leaves the value alone without an edit', async () => {
    mount(ranged('a = 20', 'cartesian'))
    render(<Sidebar />)
    const max = await screen.findByRole('textbox', { name: 'Maximum of a' }) as HTMLInputElement
    act(() => { max.focus(); max.blur() })
    expect(screen.getByDisplayValue('a = 20')).toBeTruthy()
    type(max, 'abc')
    expect(screen.queryByText(/^A slider bound is/)).toBeNull()
    act(() => max.blur())
    expect(max.value).toBe('abc')
    expect(max.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText(/^A slider bound is/)).toBeTruthy()
    type(max, '-30')
    act(() => max.blur())
    expect(max.value).toBe('-30')
    expect(screen.getByDisplayValue('a = 20')).toBeTruthy()
    expect(screen.getByText(/^A slider bound is/)).toBeTruthy()
    type(max, '30')
    act(() => max.blur())
    expect(max.value).toBe('30')
    expect(max.getAttribute('aria-invalid')).toBeNull()
    expect(screen.queryByText(/^A slider bound is/)).toBeNull()
    type(max, '3')
    fireEvent.keyDown(max, { key: 'Escape' })
    expect(max.value).toBe('30')
    expect(screen.getByDisplayValue('a = 20')).toBeTruthy()
    type(max, 'x')
    act(() => max.blur())
    act(() => max.focus())
    fireEvent.keyDown(max, { key: 'Escape' })
    expect(max.value).toBe('30')
    expect(screen.queryByText(/^A slider bound is/)).toBeNull()
  })

  it('puts back the bound it had when a half-typed one was applied on the way to one it cannot read', async () => {
    mount(ranged('a = 2', 'cartesian'))
    render(<Sidebar />)
    const max = await screen.findByRole('textbox', { name: 'Maximum of a' }) as HTMLInputElement
    type(max, '-3x')
    act(() => max.blur())
    expect(max.value).toBe('-3x')
    expect(screen.getByText(/^A slider bound is/)).toBeTruthy()
    expect((screen.getByRole('slider', { name: 'Value of a' }) as HTMLInputElement).max).toBe('10')
    expect(screen.getByDisplayValue('a = 2')).toBeTruthy()
  })

  it('picks the coordinates of a 3D row from the letters at its end and carries on in them', async () => {
    const mock = mount(ranged('z = x y', 'space'))
    const openMenu = vi.spyOn(mock.api.ui, 'openMenu').mockResolvedValue(null)
    render(<><Sidebar /><GraphTab /></>)
    await screen.findByDisplayValue('z = x y')
    const tag = (row: number): HTMLElement => within(screen.getAllByRole('listitem')[row]).getByRole('button', { name: /^Coordinates/ })
    expect(tag(0).textContent).toBe('xyz')
    expect(tag(0).hasAttribute('data-quiet')).toBe(true)
    fireEvent.click(tag(1))
    const items = openMenu.mock.calls.at(-1)![0] as UiMenuItem[]
    expect(items.map((item) => [item.label, item.checked])).toEqual([['Cartesian (x, y, z)', true], ['Cylindrical (r, φ, z)', false], ['Spherical (ρ, θ, φ)', false]])
    act(() => { void items[1].onSelect!() })
    expect(tag(1).textContent).toBe('rφz')
    const second = screen.getAllByRole('textbox', { name: /Expression/ })[1] as HTMLInputElement
    expect(second.placeholder).toBe('z = r^2')
    fireEvent.change(second, { target: { value: 'r = 2' } })
    await waitFor(() => expect(screen.getAllByRole('listitem')[1].getAttribute('data-kind')).toBe('coords'))
    // The next row starts in the same coordinates; a slider has none and leaves them alone.
    expect(tag(2).textContent).toBe('rφz')
    fireEvent.change(screen.getAllByRole('textbox', { name: /Expression/ })[2], { target: { value: 'a = 1' } })
    await waitFor(() => expect(screen.getAllByRole('listitem')[2].getAttribute('data-kind')).toBe('param'))
    expect(within(screen.getAllByRole('listitem')[2]).queryByRole('button', { name: /^Coordinates/ })).toBeNull()
    expect(tag(3).textContent).toBe('rφz')
    await waitFor(async () => expect(await mock.api.data.files.readText('graphs.json')).toContain('"system": "cylindrical"'), { timeout: 2000 })
  })

  it('offers the coordinates an expression would read in', async () => {
    mount(ranged('ρ = 1 + cos(θ)', 'space'))
    render(<Sidebar />)
    const row = (await screen.findAllByRole('listitem'))[0]
    const read = await within(row).findByRole('button', { name: 'Read as Spherical (ρ, θ, φ)' })
    // ρ is a spherical letter first; cylindrical coordinates read it as r.
    expect(within(row).getAllByRole('button', { name: /^Read as/ }).map((button) => button.textContent)).toEqual(['Read as Spherical (ρ, θ, φ)', 'Read as Cylindrical (r, φ, z)'])
    fireEvent.click(read)
    await waitFor(() => expect(row.getAttribute('data-kind')).toBe('coords'))
    expect(within(row).getByRole('textbox', { name: 'End of φ' }).getAttribute('placeholder')).toBe('π')
    expect(within(row).queryByRole('button', { name: /^Read as/ })).toBeNull()
    // The empty last row follows.
    expect(within(screen.getAllByRole('listitem')[1]).getByRole('button', { name: /^Coordinates/ }).textContent).toBe('ρθφ')
    fireEvent.change(within(row).getByRole('textbox', { name: /Expression/ }), { target: { value: 'x y' } })
    fireEvent.click(await within(row).findByRole('button', { name: 'Read as Cartesian (x, y, z)' }))
    await waitFor(() => expect(row.getAttribute('data-kind')).toBe('surface'))
  })

  it('types a template in the coordinates of the row, or starts one in its own', async () => {
    mount(ranged('r = 2', 'space', { system: 'cylindrical' }))
    render(<Sidebar />)
    const bar = await screen.findByRole('toolbar', { name: 'Insert' })
    const text = (row: number): string => (screen.getAllByRole('textbox', { name: /Expression/ })[row] as HTMLInputElement).value
    const system = (row: number): unknown => graphOf(getStore().getSnapshot().document, getStore().getSnapshot().active).sheets.space[row].system
    fireEvent.click(within(bar).getByRole('button', { name: 'Insert a double integral with its solid' }))
    expect([text(1), system(1)]).toEqual(['int(1, 0, 2, 0, 2π, r, 2)', 'cylindrical'])
    act(() => (document.activeElement as HTMLElement).blur())
    fireEvent.click(within(bar).getByRole('button', { name: 'Insert a surface in spherical coordinates' }))
    expect([text(2), system(2)]).toEqual(['ρ = 1 + cos(θ)', 'spherical'])
    act(() => (document.activeElement as HTMLElement).blur())
    fireEvent.click(within(bar).getByRole('button', { name: 'Insert a vector field in space' }))
    expect([text(3), system(3)]).toEqual(['F(x, y, z) = (-y, x, 0)', undefined])
  })

  it('opens a file of the old views on the view they joined and keeps the file as it was', async () => {
    const old = JSON.stringify({ version: 1, mode: 'parametric', sheets: { parametric: [{ id: 'a', text: '(2 cos t, sin t + 1)', to: 'pi' }, { id: 'b', text: 'm = 2' }] } })
    const mock = mount({ [FILE]: old })
    render(<Sidebar />)
    expect(await screen.findByRole('button', { name: 'View: Cartesian' })).toBeTruthy()
    expect(screen.getByDisplayValue('(2 cos t, sin t + 1)')).toBeTruthy()
    expect(screen.queryByDisplayValue('y = x^2 - 2')).toBeNull()
    expect(await mock.api.data.files.readText(LEGACY_FILE)).toBeNull()
    fireEvent.change(screen.getByDisplayValue('m = 2'), { target: { value: 'm = 3' } })
    await waitFor(async () => expect(await mock.api.data.files.readText('graphs.json')).toContain('m = 3'), { timeout: 2000 })
    expect(await mock.api.data.files.readText(LEGACY_FILE)).toBe(old)
    expect(JSON.parse((await mock.api.data.files.readText('graphs.json'))!).sheets.parametric).toBeUndefined()
  })

  it('typesets rows that are not being edited', async () => {
    mount()
    const { container } = render(<Sidebar />)
    await screen.findByDisplayValue('y = x^2 - 2')
    const first = container.querySelector('.grapher-typeset')
    expect(first?.textContent).toBe('y=x2−2')
    expect(first?.querySelector('.gm-sup')?.textContent).toBe('2')
    const input = screen.getAllByRole('textbox', { name: /Expression/ })[0]
    fireEvent.focus(input)
    expect(input.closest('.grapher-field')?.querySelector('.grapher-typeset')).toBeNull()
  })

  it('moves a row by dragging its handle', async () => {
    mount()
    const { container } = render(<Sidebar />)
    await screen.findByDisplayValue('y = x^2 - 2')
    const list = container.querySelector<HTMLElement>('.grapher-list')!
    const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-row-index]'))
    rows.forEach((row, index) => {
      row.getBoundingClientRect = () => ({ top: index * 40, bottom: index * 40 + 40, height: 40, left: 0, right: 200, width: 200, x: 0, y: index * 40, toJSON: () => ({}) })
    })
    list.getBoundingClientRect = () => ({ top: -100, bottom: 1000, height: 1100, left: 0, right: 200, width: 200, x: 0, y: -100, toJSON: () => ({}) })
    const grips = screen.getAllByRole('button', { name: 'Drag to move' })
    expect(grips).toHaveLength(4)
    fireEvent.pointerDown(grips[0], { button: 0, pointerId: 1, clientY: 20 })
    fireEvent.pointerMove(list, { pointerId: 1, clientY: 150 })
    expect(container.querySelector('.grapher-drop-marker')).toBeTruthy()
    fireEvent.pointerUp(list, { pointerId: 1, clientY: 150 })
    await waitFor(() => expect(screen.getAllByRole('textbox', { name: /Expression/ }).map((input) => (input as HTMLInputElement).value)).toEqual(['y = a x + b', 'a = 1', 'b = 0', 'y = x^2 - 2', '']))
  })

  it('turns the empty row into a table of points by typing table, by its button or by pasting a spreadsheet block', async () => {
    const mock = mount()
    render(<><Sidebar /><GraphTab /></>)
    await screen.findByDisplayValue('y = x^2 - 2')
    let inputs = screen.getAllByRole('textbox', { name: /Expression/ })
    const typed = inputs[inputs.length - 1]
    fireEvent.change(typed, { target: { value: 'table' } })
    fireEvent.keyDown(typed, { key: 'Enter' })
    const grid = await screen.findByRole('group', { name: 'Table 5' })
    expect(within(grid).getAllByRole('textbox')).toHaveLength(2 + 4 * 2)
    fireEvent.change(within(grid).getByRole('textbox', { name: 'x in row 1' }), { target: { value: '1' } })
    fireEvent.change(within(grid).getByRole('textbox', { name: 'y in row 1' }), { target: { value: '2,5' } })
    fireEvent.change(within(grid).getByRole('textbox', { name: 'y in row 2' }), { target: { value: 'k' } })
    const row = screen.getAllByRole('listitem')[4]
    await waitFor(() => expect(row.getAttribute('data-kind')).toBe('table'))
    await waitFor(() => expect(row.querySelector('.grapher-value')?.textContent).toBe('Points: 1'))
    // The cell being typed into holds its message back until typing pauses or the cell is left.
    act(() => (document.activeElement as HTMLElement).blur())
    expect(within(row).getByRole('button', { name: 'Add slider k' })).toBeTruthy()
    expect(within(row).getByRole('button', { name: 'Hide graph' })).toBeTruthy()
    fireEvent.click(within(row).getByRole('switch', { name: 'Connect points' }))
    await waitFor(async () => {
      const saved = JSON.parse((await mock.api.data.files.readText('graphs.json')) ?? '{}')
      expect(saved.sheets.cartesian[4]).toMatchObject({ text: '', connect: true, table: { head: ['x', 'y'], cells: [['1', '2,5'], ['', 'k']] } })
    }, { timeout: 2000 })
    // The quiet button in the new empty row adds another table; a spreadsheet block pasted into the empty row makes one too.
    fireEvent.click(screen.getByRole('button', { name: 'Add table of points' }))
    expect(await screen.findByRole('group', { name: 'Table 6' })).toBeTruthy()
    inputs = screen.getAllByRole('textbox', { name: /Expression/ })
    const block = ['t;s', ...Array.from({ length: 1003 }, (_, index) => `${index};${index},5`)].join('\n')
    fireEvent.paste(inputs[inputs.length - 1], { clipboardData: { getData: () => block } })
    const pasted = await screen.findByRole('group', { name: 'Table 7' })
    expect((within(pasted).getByRole('textbox', { name: 'Name of column y' }) as HTMLInputElement).value).toBe('s')
    expect((within(pasted).getByRole('textbox', { name: 's in row 2' }) as HTMLInputElement).value).toBe('1.5')
    expect(screen.getAllByRole('listitem')[6].querySelector('.grapher-notice')?.textContent).toBe('Kept 1000 of 1003 rows: a table holds at most 1000 rows.')
    await waitFor(() => expect(screen.getAllByRole('listitem')[6].querySelector('.grapher-value')?.textContent).toBe('Points: 1000'))
  })

  it('leaves a file it cannot read untouched', async () => {
    const mock = mount({ [FILE]: '{"version": 9}' })
    render(<Sidebar />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    const inputs = await screen.findAllByRole('textbox', { name: /Expression/ })
    fireEvent.change(inputs[0], { target: { value: 'y = 3' } })
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)))
    expect(await mock.api.data.files.readText('graphs.json')).toBe('{"version": 9}')
  })
})

describe('the graph tab', () => {
  it('switches to the 3D sheet and its orbit canvas', async () => {
    const mock = mount()
    render(<><Sidebar /><GraphTab /></>)
    await pick('3D')
    expect(await screen.findByDisplayValue('z = (x^2 + y^2) / 5 - 6')).toBeTruthy()
    expect(await screen.findByLabelText(/^3D graph/)).toBeTruthy()
    expect(screen.getByDisplayValue('6π')).toBeTruthy()
  })

  it('draws a parametric surface typed in u and v with a range row for each', async () => {
    const mock = mount()
    const { container } = render(<><Sidebar /><GraphTab /></>)
    await pick('3D')
    await screen.findByDisplayValue('z = (x^2 + y^2) / 5 - 6')
    const inputs = screen.getAllByRole('textbox', { name: /Expression/ })
    const trailing = inputs[inputs.length - 1]
    fireEvent.change(trailing, { target: { value: '((2 + cos v) cos u, (2 + cos v) sin u, sin v)' } })
    const torus = (await screen.findAllByRole('listitem'))[2]
    await waitFor(() => expect(torus.getAttribute('data-kind')).toBe('psurface'))
    expect(within(torus).getByRole('textbox', { name: 'Start of u' }).getAttribute('placeholder')).toBe('0')
    expect(within(torus).getByRole('textbox', { name: 'End of v' }).getAttribute('placeholder')).toBe('2π')
    fireEvent.change(within(torus).getByRole('textbox', { name: 'End of u' }), { target: { value: 'π' } })
    await waitFor(async () => expect(await mock.api.data.files.readText('graphs.json')).toContain('"to": "π"'), { timeout: 2000 })
  })

  it('draws an equation in x, y and z as an implicit surface with a colour swatch and no range rows', async () => {
    mount()
    const { container } = render(<><Sidebar /><GraphTab /></>)
    await pick('3D')
    await screen.findByDisplayValue('z = (x^2 + y^2) / 5 - 6')
    const inputs = screen.getAllByRole('textbox', { name: /Expression/ })
    fireEvent.change(inputs[inputs.length - 1], { target: { value: 'x^2 + y^2 + z^2 = 16' } })
    const sphere = (await screen.findAllByRole('listitem'))[2]
    await waitFor(() => expect(sphere.getAttribute('data-kind')).toBe('implicit3'))
    expect(within(sphere).getByRole('button', { name: 'Hide graph' })).toBeTruthy()
    expect(within(sphere).queryByRole('textbox', { name: /^Start of/ })).toBeNull()
  })

  it('draws a vector field typed as F(x, y) = (…) and saves whether it is shaded by magnitude', async () => {
    const mock = mount()
    const { container } = render(<><Sidebar /><GraphTab /></>)
    await screen.findByDisplayValue('y = x^2 - 2')
    const inputs = screen.getAllByRole('textbox', { name: /Expression/ })
    const trailing = inputs[inputs.length - 1]
    fireEvent.change(trailing, { target: { value: 'F(x, y) = (-y, x)' } })
    const field = (await screen.findAllByRole('listitem'))[4]
    await waitFor(() => expect(field.getAttribute('data-kind')).toBe('field'))
    expect(field.querySelector('.gm-vec')?.textContent).toBe('F')
    const shading = within(field).getByRole('switch', { name: 'Shade by magnitude' })
    expect(shading.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(shading)
    expect(within(field).getByRole('switch', { name: 'Shade by magnitude' }).getAttribute('aria-checked')).toBe('false')
    await waitFor(async () => expect(await mock.api.data.files.readText('graphs.json')).toContain('"magnitude": false'), { timeout: 2000 })
    // The arrows flow once switched on, and a field switched back keeps no trace of it.
    const flow = within(field).getByRole('switch', { name: 'Animate flow' })
    expect(flow.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(flow)
    expect(within(field).getByRole('switch', { name: 'Animate flow' }).getAttribute('aria-checked')).toBe('true')
    const speeds = within(field).getByRole('radiogroup', { name: 'Flow speed' })
    expect(within(speeds).getAllByRole('radio').map((radio) => [radio.textContent, radio.getAttribute('aria-checked')])).toEqual([['½×', 'false'], ['1×', 'true'], ['2×', 'false']])
    fireEvent.click(within(speeds).getByRole('radio', { name: '2× speed' }))
    await waitFor(async () => expect(await mock.api.data.files.readText('graphs.json')).toContain('"flowSpeed": 2'), { timeout: 2000 })
    fireEvent.click(within(speeds).getByRole('radio', { name: '1× speed' }))
    // (The example bookmarks carry flowing fields of their own, so only the sheets are looked at.)
    const sheets = async (): Promise<string> => JSON.stringify(JSON.parse((await mock.api.data.files.readText('graphs.json')) ?? '{}').sheets)
    await waitFor(async () => expect(await sheets()).toContain('"flow":true'), { timeout: 2000 })
    fireEvent.click(within(field).getByRole('switch', { name: 'Animate flow' }))
    await waitFor(async () => expect(await sheets()).not.toContain('"flow"'), { timeout: 2000 })
  })

  it('shows a double integral on the 3D sheet with its value and typesets both integral signs', async () => {
    mount({ [FILE]: JSON.stringify({ version: 1, mode: 'space', sheets: { space: [{ id: 'a', text: 'int(4 - x^2 - y^2, -1, 1, -1, 1)' }, { id: 'b', text: 'int(1, 0, 2, 0, 3, 0, 4)' }] } }) })
    render(<Sidebar />)
    const rows = await screen.findAllByRole('listitem')
    await waitFor(() => expect(rows[0].getAttribute('data-kind')).toBe('volume'))
    expect(rows[0].querySelector('.grapher-value')?.textContent).toBe('= 13.33333333')
    expect(rows[0].querySelectorAll('.gm-int-sign')).toHaveLength(2)
    expect([...rows[0].querySelectorAll('.gm-dx')].map((node) => node.textContent)).toEqual(['dy', 'dx'])
    expect(rows[1].querySelector('.grapher-value')?.textContent).toBe('= 24')
    expect(rows[1].querySelectorAll('.gm-int-sign')).toHaveLength(3)
  })

  it('shows a triple integral in spherical coordinates with its volume element', async () => {
    mount({ [FILE]: JSON.stringify({ version: 1, mode: 'spherical', sheets: { spherical: [{ id: 'a', text: 'int(1, 0, 2, 0, 2π, 0, π)' }] } }) })
    render(<Sidebar />)
    const rows = await screen.findAllByRole('listitem')
    await waitFor(() => expect(rows[0].getAttribute('data-kind')).toBe('volume'))
    expect(rows[0].querySelector('.grapher-value')?.textContent).toBe('= 33.51032164')
    expect([...rows[0].querySelectorAll('.gm-dx')].map((node) => node.textContent)).toEqual(['ρ² sin φ', 'dφ', 'dθ', 'dρ'])
  })

  it('draws the level curves of f(x, y) with a level count, a step and labels, and floor curves under a 3D surface', async () => {
    const mock = mount()
    const { container } = render(<><Sidebar /><GraphTab /></>)
    await screen.findByDisplayValue('y = x^2 - 2')
    const inputs = screen.getAllByRole('textbox', { name: /Expression/ })
    fireEvent.change(inputs[inputs.length - 1], { target: { value: 'f(x, y) = x^2 - y^2' } })
    const contour = (await screen.findAllByRole('listitem'))[4]
    await waitFor(() => expect(contour.getAttribute('data-kind')).toBe('contour'))
    const count = within(contour).getByRole('spinbutton', { name: 'Number of levels' })
    expect((count as HTMLInputElement).value).toBe('10')
    fireEvent.change(count, { target: { value: '6' } })
    await waitFor(async () => expect(await mock.api.data.files.readText('graphs.json')).toContain('"levels": 6'), { timeout: 2000 })
    fireEvent.change(within(contour).getByRole('textbox', { name: 'Step between levels' }), { target: { value: '5' } })
    expect((within(contour).getByRole('spinbutton', { name: 'Number of levels' }) as HTMLInputElement).disabled).toBe(true)
    const labels = within(contour).getByRole('switch', { name: 'Label values' })
    expect(labels.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(labels)
    await waitFor(async () => expect(await mock.api.data.files.readText('graphs.json')).toMatch(/"step": "5",\s*"labels": false/), { timeout: 2000 })
    await pick('3D')
    const paraboloid = (await screen.findAllByRole('listitem'))[0]
    await waitFor(() => expect(paraboloid.getAttribute('data-kind')).toBe('surface'))
    expect(within(paraboloid).getByRole('switch', { name: 'Level curves on the floor' }).getAttribute('aria-checked')).toBe('true')
    expect(within(paraboloid).getByRole('spinbutton', { name: 'Number of levels' })).toBeTruthy()
    fireEvent.click(within(paraboloid).getByRole('switch', { name: 'Level curves on the floor' }))
    await waitFor(() => expect(within(paraboloid).queryByRole('spinbutton', { name: 'Number of levels' })).toBeNull())
  })

  it('suggests an integral, shades it with its value and draws a tangent with a slider and its equation', async () => {
    mount()
    render(<><Sidebar /><GraphTab /></>)
    await screen.findByDisplayValue('y = x^2 - 2')
    const inputs = screen.getAllByRole('textbox', { name: /Expression/ })
    const trailing = inputs[inputs.length - 1]
    expect(trailing.getAttribute('placeholder')).toBe('int(sin(x), 0, π)')
    fireEvent.change(trailing, { target: { value: 'int(sin(x), 0, π)' } })
    const integral = (await screen.findAllByRole('listitem'))[4]
    await waitFor(() => expect(integral.getAttribute('data-kind')).toBe('integral'))
    expect(integral.querySelector('.grapher-value')?.textContent).toBe('= 2')
    expect(integral.querySelector('.gm-int-sign')?.textContent).toBe('∫')
    expect(integral.querySelector('.gm-int-to')?.textContent).toBe('π')
    expect(integral.querySelector('.gm-dx')?.textContent).toBe('dx')
    expect(within(integral).getByRole('button', { name: 'Hide graph' })).toBeTruthy()
    const more = screen.getAllByRole('textbox', { name: /Expression/ })
    fireEvent.change(more[more.length - 1], { target: { value: 'f(x) = x^2' } })
    await waitFor(() => expect(screen.getAllByRole('textbox', { name: /Expression/ })).toHaveLength(7))
    const last = screen.getAllByRole('textbox', { name: /Expression/ })
    fireEvent.change(last[last.length - 1], { target: { value: "tangent(f, c)" } })
    const tangent = (await screen.findAllByRole('listitem'))[6]
    await waitFor(() => expect(tangent.getAttribute('data-kind')).toBe('error'))
    fireEvent.click(within(tangent).getByRole('button', { name: 'Add slider c' }))
    await waitFor(() => expect(screen.getAllByRole('listitem')[6].getAttribute('data-kind')).toBe('tangent'))
    expect(screen.getAllByRole('listitem')[6].querySelector('.grapher-value')?.textContent).toBe('y = 2x − 1')
    fireEvent.change(screen.getByRole('slider', { name: 'Value of c' }), { target: { value: '-1.5' } })
    await waitFor(() => expect(screen.getAllByRole('listitem')[6].querySelector('.grapher-value')?.textContent).toBe('y = −3x − 2.25'))
    expect(screen.getAllByRole('listitem')[6].querySelector('.gm-fn')?.textContent).toBe('tangent')
  })

  it('suggests the tangent plane of the fresh paraboloid with its equation, normal and a switch for the normal', async () => {
    const mock = mount()
    const { container } = render(<><Sidebar /><GraphTab /></>)
    await pick('3D')
    await screen.findByDisplayValue('z = (x^2 + y^2) / 5 - 6')
    const inputs = screen.getAllByRole('textbox', { name: /Expression/ })
    const trailing = inputs[inputs.length - 1]
    expect(trailing.getAttribute('placeholder')).toBe('tangent((x^2 + y^2) / 5 - 6, 3, 2)')
    fireEvent.change(trailing, { target: { value: 'tangent((x^2 + y^2) / 5 - 6, a, b)' } })
    const plane = (await screen.findAllByRole('listitem'))[2]
    await waitFor(() => expect(plane.getAttribute('data-kind')).toBe('error'))
    fireEvent.click(within(plane).getByRole('button', { name: 'Add slider a' }))
    fireEvent.click(within(screen.getAllByRole('listitem')[2]).getByRole('button', { name: 'Add slider b' }))
    await waitFor(() => expect(screen.getAllByRole('listitem')[2].getAttribute('data-kind')).toBe('tplane'))
    const values = () => [...screen.getAllByRole('listitem')[2].querySelectorAll('.grapher-value')].map((value) => value.textContent)
    // At (1, 1): z = 0.4 − 6 + 0.4 (x − 1) + 0.4 (y − 1), normal (−0.4, −0.4, 1).
    expect(values()).toEqual(['z = 0.4x + 0.4y − 6.4', 'n = (−0.4, −0.4, 1)'])
    fireEvent.change(screen.getByRole('slider', { name: 'Value of a' }), { target: { value: '3' } })
    await waitFor(() => expect(values()).toEqual(['z = 1.2x + 0.4y − 8', 'n = (−1.2, −0.4, 1)']))
    const normal = within(screen.getAllByRole('listitem')[2]).getByRole('switch', { name: 'Normal vector' })
    expect(normal.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(normal)
    await waitFor(async () => expect(await mock.api.data.files.readText('graphs.json')).toContain('"normal": false'), { timeout: 2000 })
  })

  it('draws cylindrical surfaces with a range row for each of their two coordinates', async () => {
    const mock = mount({ [FILE]: JSON.stringify({ version: 1, mode: 'space', sheets: { space: [{ id: 'a', text: 'r = 1 + cos(φ)', system: 'cylindrical', from2: '-4', to2: '0' }] } }) })
    const { container } = render(<><Sidebar /><GraphTab /></>)
    expect(await screen.findByDisplayValue('r = 1 + cos(φ)')).toBeTruthy()
    expect(await screen.findByLabelText(/^3D graph/)).toBeTruthy()
    const first = (await screen.findAllByRole('listitem'))[0]
    await waitFor(() => expect(first.getAttribute('data-kind')).toBe('coords'))
    expect(within(first).getByRole('textbox', { name: 'Start of φ' }).getAttribute('placeholder')).toBe('0')
    expect(within(first).getByRole('textbox', { name: 'End of φ' }).getAttribute('placeholder')).toBe('2π')
    expect((within(first).getByRole('textbox', { name: 'Start of z' }) as HTMLInputElement).value).toBe('-4')
    fireEvent.change(within(first).getByRole('textbox', { name: 'End of z' }), { target: { value: '2' } })
    await waitFor(async () => expect(await mock.api.data.files.readText('graphs.json')).toContain('"to2": "2"'), { timeout: 2000 })
    expect(within(first).getByRole('textbox', { name: 'End of z' }).closest('.grapher-domain')?.textContent).toContain('≤ z ≤')
  })

  it('draws spherical surfaces and states the convention in the reference', async () => {
    mount({ [FILE]: JSON.stringify({ version: 1, mode: 'space', sheets: { space: [{ id: 'a', text: 'ρ = 2', system: 'spherical', from2: '0', to2: 'π/4' }, { id: 'b', text: 'φ = π/4', system: 'spherical', from2: '0', to2: '2' }] } }) })
    const { container } = render(<><Sidebar /><GraphTab /><Reference /></>)
    expect(await screen.findByDisplayValue('ρ = 2')).toBeTruthy()
    expect(await screen.findByLabelText(/^3D graph/)).toBeTruthy()
    const [sphere, cone] = await screen.findAllByRole('listitem')
    await waitFor(() => expect(cone.getAttribute('data-kind')).toBe('coords'))
    expect(within(sphere).getByRole('textbox', { name: 'End of φ' }).getAttribute('value')).toBe('π/4')
    expect(within(sphere).getByRole('textbox', { name: 'Start of θ' }).getAttribute('placeholder')).toBe('0')
    expect(within(cone).getByRole('textbox', { name: 'End of ρ' }).getAttribute('value')).toBe('2')
    expect(within(cone).getByRole('textbox', { name: 'End of θ' }).getAttribute('placeholder')).toBe('2π')
    expect(sphere.querySelector('.grapher-typeset')?.textContent).toBe('ρ=2')
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-group="spherical"] .grapher-ref-heading')!)
    const reference = container.querySelector('.grapher-reference')?.textContent ?? ''
    expect(reference).toContain('θ the azimuth from the x-axis')
    expect(reference).toContain('φ the polar angle from the z-axis')
  })

  it('draws w = f(z) over the complex plane in the complex 3D view', async () => {
    const mock = mount()
    render(<><Sidebar /><GraphTab /></>)
    await pick('Complex 3D')
    expect(await screen.findByDisplayValue('w = (z^2 - 4) / 4')).toBeTruthy()
    expect(await screen.findByLabelText(/^Complex 3D graph/)).toBeTruthy()
  })

  it('keeps each tab on its own graph and edits the focused one in the sidebar', async () => {
    const mock = mount()
    render(<><Sidebar /><GraphTab /><GraphTab instanceId="second" /></>)
    await screen.findByDisplayValue('y = x^2 - 2')
    await waitFor(() => expect(screen.getAllByText('Cartesian').length).toBeGreaterThanOrEqual(2))
    act(() => { mock.emitState({ activePluginTab: { pluginId: mock.api.pluginId, instanceId: 'second' } }) })
    await pick('Polar')
    expect(await screen.findByDisplayValue('r = 1 + cos(θ)')).toBeTruthy()
    expect(await screen.findByLabelText(/^Polar graph/)).toBeTruthy()
    expect(screen.getByLabelText(/^Cartesian graph/)).toBeTruthy()
    // A tab without an instance id is re-keyed in place to a tab with its own copy of the main graph.
    act(() => { mock.emitState({ activePluginTab: { pluginId: mock.api.pluginId } }) })
    expect(await screen.findByDisplayValue('y = x^2 - 2')).toBeTruthy()
    const open = mock.api.workspace.openMainTab as unknown as { mock: { calls: [{ instanceId?: string; newTab?: boolean; title?: string }][] } }
    const adopted = open.mock.calls[open.mock.calls.length - 1][0]
    expect(adopted.instanceId).toMatch(/^g-/)
    expect(adopted.newTab).toBeUndefined()
    expect(adopted.title).toBe('Grapher')
    await waitFor(async () => {
      const saved = JSON.parse(await mock.api.data.files.readText('graphs.json') ?? '{}') as { mode: string; graphs: Record<string, { mode: string }>; tabs: Record<string, string> }
      expect(saved.mode).toBe('cartesian')
      expect(saved.graphs.second.mode).toBe('polar')
      expect(saved.graphs[adopted.instanceId!].mode).toBe('cartesian')
      expect(saved.tabs).toBeUndefined()
    }, { timeout: 2000 })
  })

  it('opens a fresh graph from the tab strip and from the open button with the modifier', async () => {
    const mock = mount()
    render(<Sidebar />)
    await screen.findByDisplayValue('y = x^2 - 2')
    act(() => { void mock.newTabHandlers[0]({ paneId: 'pane-1' }) })
    const open = mock.api.workspace.openMainTab as unknown as { mock: { calls: [{ instanceId?: string; newTab?: boolean; paneId?: string }][] } }
    const first = open.mock.calls[0][0]
    expect(first).toMatchObject({ newTab: true, paneId: 'pane-1' })
    expect(first.instanceId).toMatch(/^g-/)
    fireEvent.click(screen.getByRole('button', { name: 'Open graph' }), { metaKey: true, ctrlKey: true })
    const second = open.mock.calls[1][0]
    expect(second.newTab).toBe(true)
    expect(second.instanceId).not.toBe(first.instanceId)
  })

  it('names the active coordinate system and offers zoom controls', async () => {
    mount()
    render(<GraphTab />)
    expect(await screen.findByText('Cartesian')).toBeTruthy()
    for (const name of ['Zoom in', 'Zoom out', 'Reset view']) expect(screen.getByRole('button', { name })).toBeTruthy()
  })
})
