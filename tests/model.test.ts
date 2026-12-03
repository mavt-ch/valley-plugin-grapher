import { describe, expect, it } from 'vitest'
import { COLORS, createRow, defaultDocument, moveRow, normalizeDocument, readColorOrder, scaleOf, unitsOf, withTrailingRow, type Bookmarks, type Row } from '../src/model'
import { deleteGroup, definedByText, filedIn, folderMode, groupCount, moveBookmark, moveGroup, sameExpression } from '../src/bookmarks'
import { holdsLegacyViews } from '../src/model'
import { modeOf, nameDefinedBy, renameIn } from '../src/legacyViews'
import { parseMath, tokenizeMath } from '../src/MathText'
import { MODES, viewOf } from '../src/views'
import { parseBound, sliderText } from '../src/Sidebar'
import { rgb, shaded } from '../src/Space'

describe('sheets', () => {
  it('always end in exactly one empty row', () => {
    const typed = { ...createRow([]), text: 'x' }
    expect(withTrailingRow([typed]).map((row) => row.text)).toEqual(['x', ''])
    const empty = (): Row => createRow([])
    expect(withTrailingRow([typed, empty(), empty(), empty()]).map((row) => row.text)).toEqual(['x', ''])
    expect(withTrailingRow([])).toHaveLength(1)
  })

  it('gives each new graph the next free colour', () => {
    const first = { ...createRow([]), text: 'x' }
    expect(createRow([first]).color).not.toBe(first.color)
  })

  it('repairs stored rows and refuses foreign files', () => {
    const tabs = normalizeDocument({ version: 1, mode: 'space', graphs: { second: { mode: 'polar', sheets: { polar: [{ id: 'p', text: 'r = 3' }] } }, main: { mode: 'complex' }, bad: 7 } })
    expect(tabs.mode).toBe('space')
    expect(Object.keys(tabs.graphs)).toEqual(['second'])
    expect(tabs.graphs.second.sheets.polar.map((row) => row.text)).toEqual(['r = 3', ''])
    expect(tabs.graphs.second.sheets.cartesian.length).toBeGreaterThan(1)
    expect(() => normalizeDocument({ version: 2 })).toThrow()
    expect(() => normalizeDocument('nope')).toThrow()
    const document = normalizeDocument({ version: 1, mode: 'polar', sheets: { polar: [{ id: 'a', text: 'r = 2', color: 'palette:blue', slider: { min: 5, max: 1 } }, { id: 'a', text: 7 }, null] } })
    expect(document.mode).toBe('polar')
    expect(document.sheets.polar.map((row) => row.text)).toEqual(['r = 2', ''])
    expect(document.sheets.polar[0].slider).toEqual({ min: -10, max: 10, step: 0.1 })
    expect(new Set(document.sheets.polar.map((row) => row.id)).size).toBe(2)
    expect(document.sheets.cartesian).toEqual(expect.any(Array))
    expect(defaultDocument().sheets.complex.map((row) => row.text)).toEqual(['w = 2e^(iπ/3)', 'cos(φ) + i sin(φ)', 'φ = 0.8', '|z + 2| < 3', ''])
    expect(defaultDocument().sheets.space.map((row) => row.text)).toEqual(['z = (x^2 + y^2) / 5 - 6', '(6cos t, 6sin t, t / 2)', ''])
  })

  it('moves rows into the gap they are dropped in', () => {
    const rows = ['a', 'b', 'c', 'd'].map((text) => ({ ...createRow([]), text }))
    const texts = (list: Row[]): string[] => list.map((row) => row.text)
    expect(texts(moveRow(rows, 0, 3))).toEqual(['b', 'c', 'a', 'd'])
    expect(texts(moveRow(rows, 3, 0))).toEqual(['d', 'a', 'b', 'c'])
    expect(texts(moveRow(rows, 1, 4))).toEqual(['a', 'c', 'd', 'b'])
    expect(texts(moveRow(rows, 1, 1))).toEqual(['a', 'b', 'c', 'd'])
    expect(texts(moveRow(rows, 1, 2))).toEqual(['a', 'b', 'c', 'd'])
  })

  it('keeps one folder per view, each with its own kernel mode', () => {
    expect(MODES).toEqual(['cartesian', 'polar', 'space', 'complex', 'complexSpace'])
    expect(new Set(MODES.map((mode) => viewOf(mode).kernel)).size).toBe(MODES.length)
    expect(defaultDocument().sheets.complexSpace.map((row) => row.text)).toEqual(['w = (z^2 - 4) / 4', 'Re(z^2) / 5', '1 + 2i', ''])
    expect(normalizeDocument({ version: 1, sheets: {} }).sheets.complexSpace).toHaveLength(4)
  })

  it('loads files written before the second range', () => {
    const older = normalizeDocument({ version: 1, mode: 'space', sheets: { space: [{ id: 'a', text: 'z = x y', color: 'palette:red', hidden: false, from: '', to: '', slider: { min: -10, max: 10, step: 0.1 } }] }, units: { space: 'pi' }, graphs: { tab: { mode: 'polar', sheets: {} } } })
    expect(older.mode).toBe('space')
    expect(older.sheets.space[0]).toMatchObject({ id: 'a', text: 'z = x y', from: '', to: '', from2: '', to2: '' })
    expect(unitsOf(older, 'space')).toBe('pi')
    const labelled = normalizeDocument({ version: 1, mode: 'cartesian', sheets: {}, units: { cartesian: 'degrees', polar: 'scientific', space: 'furlongs' } })
    expect([unitsOf(labelled, 'cartesian'), unitsOf(labelled, 'polar'), unitsOf(labelled, 'space')]).toEqual(['degrees', 'scientific', 'decimal'])
    // Logarithmic axes are kept on the views that offer them only.
    const scaled = normalizeDocument({ version: 1, mode: 'cartesian', sheets: {}, scales: { cartesian: 'log-y', parametric: 'log', polar: 'log', complex: 'log-x' }, graphs: { tab: { mode: 'cartesian', sheets: {}, scales: { cartesian: 'spiral' } } } })
    expect([scaleOf(scaled, 'cartesian'), scaleOf(scaled, 'polar'), scaleOf(scaled, 'complex')]).toEqual(['log-y', 'linear', 'linear'])
    expect(scaled.scales).toEqual({ cartesian: 'log-y' })
    expect(scaleOf(scaled.graphs.tab, 'cartesian')).toBe('linear')
  })

  it('keeps the vector field shading choice only where it was made', () => {
    const document = normalizeDocument({ version: 1, sheets: { cartesian: [{ id: 'a', text: '(-y, x)', magnitude: false }, { id: 'b', text: '(y, x)', magnitude: 'no' }, { id: 'c', text: 'x' }] } })
    expect(document.sheets.cartesian[0].magnitude).toBe(false)
    expect('magnitude' in document.sheets.cartesian[1]).toBe(false)
    expect('magnitude' in document.sheets.cartesian[2]).toBe(false)
    expect(parseMath('F(x, y) = (-y, x)')).toMatchObject({ k: 'seq', items: [{ k: 'var', text: 'F', vector: true }, { k: 'group' }, { k: 'op', text: '=' }, { k: 'group' }] })
    const named = (text: string): boolean => { const node = parseMath(text); return node.k === 'seq' && node.items[0].k === 'var' && node.items[0].vector === true }
    expect(named('F(x, y, z) = (y, z, x)')).toBe(true)
    expect(named('f(x) = (x + 1)')).toBe(false)
    expect(named('f(x, y) = x y')).toBe(false)
    expect(named('F(x, y) = (-y, x) + 1')).toBe(false)
  })

  it('keeps a flowing vector field only where it was switched on', () => {
    const document = normalizeDocument({ version: 1, sheets: { cartesian: [{ id: 'a', text: '(-y, x)', flow: true }, { id: 'b', text: '(y, x)', flow: false }, { id: 'c', text: '(1, x)', flow: 'yes' }] } })
    expect(document.sheets.cartesian[0].flow).toBe(true)
    expect('flow' in document.sheets.cartesian[1]).toBe(false)
    expect('flow' in document.sheets.cartesian[2]).toBe(false)
    const speeds = normalizeDocument({ version: 1, sheets: { cartesian: [2, 0.5, 1, 7, '2'].map((flowSpeed, at) => ({ id: `s${at}`, text: '(-y, x)', flow: true, flowSpeed })) } })
    expect(speeds.sheets.cartesian.slice(0, 5).map((row) => row.flowSpeed)).toEqual([2, 0.5, undefined, undefined, undefined])
  })

  it('typesets double and triple integrals with one sign and one differential per variable', () => {
    expect(parseMath('int(x y, 0, 1, 0, x)')).toMatchObject({ k: 'integral', from: { k: 'num', text: '0' }, to: { k: 'num', text: '1' }, inner: [{ from: { k: 'num', text: '0' }, to: { k: 'var', text: 'x' } }] })
    const triple = parseMath('∫(1, 0, 2, 0, 3, 0, 4)')
    expect(triple).toMatchObject({ k: 'integral', inner: [{ to: { k: 'num', text: '3' } }, { to: { k: 'num', text: '4' } }] })
    expect(parseMath('int(x, 0, 1, 2)')).toMatchObject({ k: 'fn', text: '∫' })
  })

  it('keeps the normal-vector choice of a tangent plane only where it was made', () => {
    const document = normalizeDocument({ version: 1, sheets: { space: [{ id: 'a', text: 'tangent(f, a, b)', normal: false }, { id: 'b', text: 'tangent(f, 1, 2)', normal: 'off' }, { id: 'c', text: 'z = x y' }] } })
    expect(document.sheets.space[0].normal).toBe(false)
    expect('normal' in document.sheets.space[1]).toBe(false)
    expect('normal' in document.sheets.space[2]).toBe(false)
    expect(viewOf('space').placeholder).toBe('tangent((x^2 + y^2) / 5 - 6, 3, 2)')
  })

  it('typesets primes, integrals with their limits and tangents', () => {
    expect(parseMath("f'(x)")).toMatchObject({ k: 'seq', items: [{ k: 'post', base: { k: 'var', text: 'f' }, text: '′' }, { k: 'group' }] })
    expect(parseMath("f''(x)")).toMatchObject({ items: [{ k: 'post', text: '″' }, { k: 'group' }] })
    expect(parseMath('g‴(x) + h’(x)')).toMatchObject({ items: [{ k: 'post', text: '‴' }, { k: 'group' }, { k: 'op', text: '+' }, { k: 'post', text: '′' }, { k: 'group' }] })
    expect(parseMath('int(f, 0, 1)')).toMatchObject({ k: 'integral', body: { k: 'var', text: 'f' }, from: { k: 'num', text: '0' }, to: { k: 'num', text: '1' } })
    expect(parseMath('∫(x^2 + 1, a, π)')).toMatchObject({ k: 'integral', body: { k: 'group', open: '(' }, from: { k: 'var', text: 'a' }, to: { k: 'sym', text: 'π' } })
    expect(parseMath("integral(f', -1, b)")).toMatchObject({ k: 'integral', body: { k: 'post', text: '′' } })
    expect(parseMath('int(x^2, 0')).toMatchObject({ k: 'fn', text: '∫' })
    expect(parseMath('sum(n, 0, N, x^n / n!)')).toMatchObject({ k: 'series', sign: 'Σ', index: { k: 'var', text: 'n' }, from: { k: 'num', text: '0' }, to: { k: 'var', text: 'N' }, body: { k: 'frac' } })
    expect(parseMath('Σ(k, 1, n, k + 1)')).toMatchObject({ k: 'series', sign: 'Σ', body: { k: 'group', open: '(' } })
    expect(parseMath('∏(k, 1, 5, k)')).toMatchObject({ k: 'series', sign: '∏' })
    expect(parseMath('Product(k, 1, 5, k)')).toMatchObject({ k: 'series', sign: '∏' })
    expect(parseMath('2xΣ(k, 1, 3, k)')).toMatchObject({ k: 'seq', items: [{ k: 'num' }, { k: 'var', text: 'x' }, { k: 'series' }] })
    expect(parseMath('sum(k, 1')).toMatchObject({ k: 'fn', text: 'sum' })
    expect(parseMath('{x < 0: −x, x ≥ 0: x^2}')).toMatchObject({ k: 'cases', closed: true, branches: [{ condition: { k: 'seq', items: [{ text: 'x' }, { text: '<', relation: true }, { text: '0' }] } }, { condition: { k: 'seq' }, value: { k: 'pow' } }] })
    expect(parseMath('y = {x < 0: -x, x^2')).toMatchObject({ k: 'seq', items: [{ text: 'y' }, { text: '=' }, { k: 'cases', closed: false, branches: [{ condition: {} }, { value: { k: 'pow' } }] }] })
    const joined = parseMath('{0 <= x < 1 and x != 0.5 or x > 2: 1, 0}')
    expect(joined).toMatchObject({ k: 'cases', branches: [{ condition: { k: 'seq' } }, { value: { k: 'num', text: '0' } }] })
    const condition = joined.k === 'cases' ? joined.branches[0].condition : undefined
    expect(condition?.k === 'seq' ? condition.items.filter((item) => item.k === 'op').map((item) => item.k === 'op' && item.text) : []).toEqual(['≤', '<', 'and', '≠', 'or', '>'])
    const plain = parseMath('{x + 1}')
    expect(plain.k === 'seq' ? plain.items[0] : plain).toMatchObject({ k: 'sym', text: '{' })
    expect(tokenizeMath('x!=3').map((token) => token.v)).toEqual(['x', '!', '=', '3'])
    expect(parseMath('tangent(f, a)')).toMatchObject({ k: 'fn', text: 'tangent', arg: { k: 'group' } })
    expect(tokenizeMath('tangent tan')).toEqual([{ t: 'fn', v: 'tangent' }, { t: 'fn', v: 'tan' }])
  })

  it('reads level-curve settings additively and starts the 3D paraboloid with its floor curves', () => {
    const document = normalizeDocument({ version: 1, sheets: { cartesian: [{ id: 'a', text: 'f(x, y) = x y', levels: 12, step: '0.5', labels: false }, { id: 'b', text: 'g(x, y) = x', levels: 0, step: 3 }, { id: 'c', text: 'z' }], space: [{ id: 'd', text: 'x y', floor: true }] } })
    expect(document.sheets.cartesian[0]).toMatchObject({ levels: 12, step: '0.5', labels: false })
    expect(['levels', 'step', 'labels', 'floor'].some((key) => key in document.sheets.cartesian[1])).toBe(false)
    expect(['levels', 'step', 'labels', 'floor'].some((key) => key in document.sheets.cartesian[2])).toBe(false)
    expect(document.sheets.space[0].floor).toBe(true)
    const fresh = defaultDocument()
    expect(fresh.sheets.space[0]).toMatchObject({ text: 'z = (x^2 + y^2) / 5 - 6', floor: true })
    expect('floor' in fresh.sheets.space[1]).toBe(false)
  })

  it('turns the old trigonometric sheet into Cartesian with π axes', () => {
    const row = (id: string, text: string) => ({ id, text, color: 'palette:red' })
    const examples = normalizeDocument({ version: 1, mode: 'trig', sheets: { cartesian: [row('a', 'y = x')], trig: ['sin(x)', 'cos(x)', 'y = A sin(k x)', 'A = 2', 'k = 0.5'].map((text, at) => row(`t${at}`, text)) } })
    expect(examples.mode).toBe('cartesian')
    expect(unitsOf(examples, 'cartesian')).toBe('pi')
    expect(examples.sheets.cartesian.map((entry) => entry.text)).toEqual(['y = x', ''])
    const own = normalizeDocument({ version: 1, mode: 'polar', units: { polar: 'decimal' }, sheets: { cartesian: [row('a', 'y = x')], trig: [row('a', 'tan x'), row('b', '')] } })
    expect(own.mode).toBe('polar')
    expect(unitsOf(own, 'cartesian')).toBe('decimal')
    expect(unitsOf(own, 'polar')).toBe('decimal')
    expect(unitsOf(own, 'space')).toBe('decimal')
    expect(own.sheets.cartesian.map((entry) => entry.text)).toEqual(['y = x', 'tan x', ''])
    expect(new Set(own.sheets.cartesian.map((entry) => entry.id)).size).toBe(3)
  })

  it('typesets input the way it is read', () => {
    expect(tokenizeMath('2\\pi \\cdot \\sin t').map((token) => token.v)).toEqual(['2', 'π', '·', 'sin', 't'])
    expect(tokenizeMath('\\frac').map((token) => token.v)[0]).toBe('\\')
    expect(tokenizeMath('2xsin theta')).toEqual([{ t: 'num', v: '2' }, { t: 'id', v: 'x' }, { t: 'fn', v: 'sin' }, { t: 'id', v: 'θ' }])
    expect(tokenizeMath('log_2 x <= Re z')).toEqual([{ t: 'fn', v: 'log', sub: '2' }, { t: 'id', v: 'x' }, { t: 'op', v: '<=' }, { t: 'fn', v: 'real' }, { t: 'id', v: 'z' }])
    expect(parseMath('x^2/3')).toMatchObject({ k: 'frac', top: { k: 'pow', exp: { k: 'num', text: '2' } }, bottom: { k: 'num', text: '3' } })
    expect(parseMath('sqrt(x+1)')).toMatchObject({ k: 'root', body: { k: 'seq' } })
    expect(parseMath('e^(i π/3)')).toMatchObject({ k: 'pow', exp: { k: 'frac', bottom: { k: 'num', text: '3' } } })
    expect(parseMath('|z + 2')).toMatchObject({ k: 'group', open: '|', closed: false })
    expect(() => parseMath(')) ^^ ,, (( sin^ |')).not.toThrow()
    expect(tokenizeMath('rho = 1 + cos(Phi)')).toEqual([{ t: 'id', v: 'ρ' }, { t: 'op', v: '=' }, { t: 'num', v: '1' }, { t: 'op', v: '+' }, { t: 'fn', v: 'cos' }, { t: 'op', v: '(' }, { t: 'id', v: 'φ' }, { t: 'op', v: ')' }])
    expect(parseMath('z = phi / 2')).toMatchObject({ k: 'seq', items: [{ k: 'var', text: 'z' }, { k: 'op', relation: true }, { k: 'frac', top: { k: 'var', text: 'φ' }, bottom: { k: 'num', text: '2' } }] })
    expect(tokenizeMath('(ucos v, u sin v, v)').filter((token) => token.t !== 'op')).toEqual([{ t: 'id', v: 'u' }, { t: 'fn', v: 'cos' }, { t: 'id', v: 'v' }, { t: 'id', v: 'u' }, { t: 'fn', v: 'sin' }, { t: 'id', v: 'v' }, { t: 'id', v: 'v' }])
    expect(parseMath('A = -1.3')).toMatchObject({ k: 'seq', items: [{ k: 'var' }, { k: 'op', relation: true }, { k: 'op', text: '−', sign: true }, { k: 'num', text: '1.3' }] })
  })

  it('writes slider values at the precision of their step', () => {
    expect(sliderText('a', 1.2300000001, 0.1)).toBe('a = 1.2')
    expect(sliderText('k', -0.456, 0.01)).toBe('k = -0.46')
    expect(sliderText('n', 3, 1)).toBe('n = 3')
  })

  it('shades resolved surface colours', () => {
    expect(rgb('#d33542')).toEqual([211, 53, 66])
    expect(rgb('#fff')).toEqual([255, 255, 255])
    expect(rgb('rgb(10, 20, 30)')).toEqual([10, 20, 30])
    expect(rgb('var(--color-red)')).toBeNull()
    expect(shaded('#ffffff', 0.5)).toBe('rgb(128, 128, 128)')
    expect(shaded('var(--color-red)', 0.5)).toBe('var(--color-red)')
  })
})


describe('expression folders of older files', () => {
  it('leave every expression in place on the top level, hidden with a hidden folder, and drop the folder rows', () => {
    const document = defaultDocument()
    const stored = JSON.parse(JSON.stringify(document))
    stored.sheets.cartesian = [
      { id: 'f1', text: 'Trig', folder: { collapsed: true }, hidden: true },
      { id: 'a', text: 'sin(x)', parent: 'f1' },
      { id: 'f2', text: 'Other', folder: { collapsed: false } },
      { id: 'b', text: 'x^2', parent: 'f2' },
      { id: 'c', text: 'x^3' }
    ]
    const rows = normalizeDocument(stored).sheets.cartesian
    expect(rows.map((row) => row.text)).toEqual(['sin(x)', 'x^2', 'x^3', ''])
    expect(rows.map((row) => row.hidden)).toEqual([true, false, false, false])
    expect(rows.some((row) => 'folder' in row || 'parent' in row)).toBe(false)
  })
})

describe('bookmarks', () => {
  const row = (text: string): Row => ({ ...createRow([]), text })
  const tree = (): Bookmarks => ({
    groups: [{ id: 'g1', name: 'Calculus' }, { id: 's1', name: 'Integrals', parent: 'g1' }, { id: 'g2', name: 'Trig' }],
    items: [
      { id: 'b1', mode: 'cartesian', row: row('x^2'), group: 'g1' },
      { id: 'b2', mode: 'cartesian', row: row('int(x, 0, 1)'), group: 's1' },
      { id: 'b3', mode: 'polar', row: row('r = 1 + cos(θ)') }
    ]
  })

  it('survive a save and reload, keep groups two levels deep and drop what does not fit', () => {
    const document = defaultDocument()
    const stored = JSON.parse(JSON.stringify({ ...document, bookmarks: tree() }))
    stored.bookmarks.groups.push({ id: 'deep', name: 'Too deep', parent: 's1' }, { id: 'g2', name: 'Duplicate' })
    stored.bookmarks.items.push({ id: 'lost', mode: 'cartesian', row: row('x'), group: 'missing' }, { id: 'bad', mode: 'nowhere', row: row('x') }, { id: 'empty', mode: 'cartesian', row: row('  ') })
    const back = normalizeDocument(stored).bookmarks!
    expect(back.groups.map((group) => [group.id, group.parent ?? null])).toEqual([['g1', null], ['s1', 'g1'], ['g2', null], ['deep', null]])
    expect(back.items.map((item) => [item.id, item.group ?? null])).toEqual([['b1', 'g1'], ['b2', 's1'], ['b3', null], ['lost', null]])
    expect(back.items[2].row.text).toBe('r = 1 + cos(θ)')
    expect(normalizeDocument(JSON.parse(JSON.stringify(document))).bookmarks).toBeUndefined()
  })

  it('count a group with its subgroups and recognise an expression already filed', () => {
    const bookmarks = tree()
    expect(groupCount(bookmarks, 'g1')).toBe(2)
    expect(groupCount(bookmarks, 's1')).toBe(1)
    const copy = { ...bookmarks.items[0].row, id: 'other', color: 'palette:blue', hidden: true }
    expect(sameExpression(copy, bookmarks.items[0].row)).toBe(true)
    expect(sameExpression({ ...copy, from: '1' }, bookmarks.items[0].row)).toBe(false)
    expect([...filedIn(bookmarks, 'cartesian', copy)]).toEqual(['g1'])
    expect(filedIn(bookmarks, 'polar', copy).size).toBe(0)
  })

  it('move groups without a third level and bookmarks into groups or beside each other', () => {
    const { groups, items } = tree()
    expect(moveGroup(groups, 'g1', { kind: 'group', id: 'g2', position: 'inside' })).toBeNull()
    expect(moveGroup(groups, 'g2', { kind: 'group', id: 's1', position: 'inside' })).toBeNull()
    expect(moveGroup(groups, 'g2', { kind: 'group', id: 'g1', position: 'inside' })?.map((group) => `${group.id}:${group.parent ?? ''}`)).toEqual(['g1:', 's1:g1', 'g2:g1'])
    expect(moveGroup(groups, 's1', { kind: 'root' })?.map((group) => `${group.id}:${group.parent ?? ''}`)).toEqual(['g1:', 'g2:', 's1:'])
    expect(moveGroup(groups, 'g2', { kind: 'group', id: 'g1', position: 'before' })?.map((group) => group.id)).toEqual(['g2', 'g1', 's1'])
    expect(moveBookmark(items, groups, 'b3', { kind: 'group', id: 'g2', position: 'inside' })?.find((item) => item.id === 'b3')?.group).toBe('g2')
    expect(moveBookmark(items, groups, 'b1', { kind: 'bookmark', id: 'b3', position: 'after' })?.map((item) => `${item.id}:${item.group ?? ''}`)).toEqual(['b2:s1', 'b3:', 'b1:'])
    expect(moveBookmark(items, groups, 'b3', { kind: 'root' })).toBeNull()
  })

  it('keep their bookmarks when a group is deleted', () => {
    const next = deleteGroup(tree(), 'g1')
    expect(next.groups.map((group) => `${group.id}:${group.parent ?? ''}`)).toEqual(['s1:', 'g2:'])
    expect(next.items.map((item) => `${item.id}:${item.group ?? ''}`)).toEqual(['b1:', 'b2:s1', 'b3:'])
    expect(deleteGroup(tree(), 's1').items.find((item) => item.id === 'b2')?.group).toBe('g1')
  })
})

describe('slider bounds', () => {
  it('accept partial typing only once it is a number', () => {
    expect(['', '-', '.', '0.', '-.', 'e'].map(parseBound)).toEqual([null, null, null, 0, null, null])
    expect(['pi', '2pi', '-π/2', '2 * pi', '1/2', 'PI'].map(parseBound)).toEqual([Math.PI, 2 * Math.PI, -Math.PI / 2, 2 * Math.PI, 0.5, Math.PI])
    expect(['p', '2p', '2*', '1/', '1/0', '*pi', 'pi2', '3 4'].map(parseBound)).toEqual(Array(8).fill(null))
    expect(['0.5', '-3', '−2', '1,5', '.25', '1e3'].map(parseBound)).toEqual([0.5, -3, -2, 1.5, 0.25, 1000])
  })
})

describe('saved bookmarks and colours', () => {
  it('read the definitions saved with a bookmark and the notes of a folder, and drop what is not one', () => {
    const row = createRow([], 'y = m x + c')
    const stored = {
      ...defaultDocument(),
      bookmarks: {
        groups: [{ id: 'group-a', name: 'Lines', note: 'Slope form' }, { id: 'group-b', name: 'Empty', note: 7 }],
        items: [
          { id: 'b-1', mode: 'cartesian', row, needs: [createRow([], 'm = 2'), createRow([], ''), 'junk', createRow([], 'c = 0')], group: 'group-a' },
          { id: 'b-2', mode: 'polar', row: createRow([], 'r = 1'), group: 'group-a' }
        ]
      }
    }
    const read = normalizeDocument(JSON.parse(JSON.stringify(stored))).bookmarks!
    expect(read.items[0].needs?.map((need) => need.text)).toEqual(['m = 2', 'c = 0'])
    expect(read.items[1].needs).toBeUndefined()
    expect(read.groups.map((group) => group.note ?? null)).toEqual(['Slope form', null])
    expect(folderMode(read, 'group-a')).toBeNull()
    expect(folderMode({ ...read, items: [read.items[0]] }, 'group-a')).toBe('cartesian')
    expect(folderMode(read, 'group-b')).toBeNull()
  })

  it('name definitions from their text and keep only palette ids in the colour order', () => {
    expect(['m = 1', 'f(x, y) = x y', 'y = 2x', 'r = 2', 'θ0 = 1', 'a == 1'].map((text) => definedByText(createRow([], text)))).toEqual(['m', 'f', null, null, 'θ0', null])
    expect(readColorOrder(['cyan', 'cyan', 'Red!', 3, 'pink'])).toEqual(['cyan', 'pink'])
    expect(readColorOrder([])).toEqual([...COLORS])
    expect(readColorOrder('red')).toEqual([...COLORS])
  })
})

describe('views that joined another one', () => {
  const texts = (rows: readonly Row[]): string[] => rows.filter((row) => row.text).map((row) => row.text)
  const read = (file: Record<string, unknown>) => normalizeDocument({ version: 1, ...file })
  const PARAMETRIC = [{ id: 'p1', text: '(cos(3t), sin(2t))' }, { id: 'p2', text: '(0.2t cos t, 0.2t sin t)', from: '0', to: '6π' }]
  const CYLINDRICAL = [{ id: 'c1', text: 'r = 1 + cos(φ)', from2: '-4', to2: '0' }, { id: 'c2', text: 'z = φ / 2', from2: '0', to2: '3' }]

  it('drop their examples, unless the graph showed them', () => {
    const fresh = read({ mode: 'cartesian', sheets: { parametric: PARAMETRIC, cylindrical: CYLINDRICAL } })
    expect(texts(fresh.sheets.cartesian)).toEqual(['y = x^2 - 2', 'y = a x + b', 'a = 1', 'b = 0'])
    expect(texts(fresh.sheets.space)).toEqual(texts(defaultDocument().sheets.space))
    expect(Object.keys(fresh.sheets)).toEqual([...MODES])
    const shown = read({ mode: 'cylindrical', sheets: { cylindrical: CYLINDRICAL } })
    expect(shown.mode).toBe('space')
    expect(shown.sheets.space.map((row) => [row.text, row.system, row.hidden, row.from2])).toEqual([['r = 1 + cos(φ)', 'cylindrical', false, '-4'], ['z = φ / 2', 'cylindrical', false, '0'], ['', 'cylindrical', false, '']])
    expect(shown.cameras).toEqual({ 'main:space': { yaw: -0.6, pitch: 0.45, range: 5 } })
  })

  it('keep the picture: what was shown stays, the rest comes below it hidden', () => {
    const document = read({
      mode: 'parametric',
      sheets: { cartesian: [{ id: 'a', text: 'y = m x' }, { id: 'b', text: 'm = 2' }], parametric: [{ id: 'a', text: '(m cos t, sin t)', to: 'pi' }, { id: 'c', text: 'm = 3' }, { id: 'd', text: 'f(x, y) = x y' }, { id: 'e', text: 'int(x, 0, 1)' }] },
      units: { cartesian: 'degrees', parametric: 'pi' }, scales: { cartesian: 'log', parametric: 'log-x' },
      cameras: { 'main:cartesian': { cx: 1, cy: 1, scale: 1 }, 'main:parametric': { cx: 7, cy: 8, scale: 9 } }
    })
    expect(document.mode).toBe('cartesian')
    // The curve keeps its slider; the line's own m, which is another number, is told apart by a subscript.
    expect(document.sheets.cartesian.map((row) => [row.text, row.hidden])).toEqual([
      ['(m cos t, sin t)', false], ['m = 3', false], ['f(x, y) = x y', true], ['int(x, 0, 1)', true], ['y = m_{1} x', true], ['m_{1} = 2', false], ['', false]
    ])
    expect(document.sheets.cartesian[0].to).toBe('pi')
    expect(new Set(document.sheets.cartesian.map((row) => row.id)).size).toBe(7)
    expect(unitsOf(document, 'cartesian')).toBe('pi')
    expect(scaleOf(document, 'cartesian')).toBe('log-x')
    expect(document.cameras).toEqual({ 'main:cartesian': { cx: 7, cy: 8, scale: 9 } })
    const other = read({ mode: 'cartesian', sheets: { cartesian: [{ id: 'a', text: 'y = x' }], parametric: [{ id: 'c', text: '(t, t)' }] }, units: { parametric: 'pi' }, cameras: { 'main:cartesian': { cx: 1, cy: 1, scale: 1 }, 'main:parametric': { cx: 7, cy: 8, scale: 9 } } })
    expect(other.sheets.cartesian.map((row) => [row.text, row.hidden])).toEqual([['y = x', false], ['(t, t)', true], ['', false]])
    expect(unitsOf(other, 'cartesian')).toBe('decimal')
    expect(other.cameras).toEqual({ 'main:cartesian': { cx: 1, cy: 1, scale: 1 } })
    // Examples give way to rows someone wrote.
    const elsewhere = read({ mode: 'polar', sheets: { parametric: [{ id: 'c', text: '(t, t)' }] } })
    expect(texts(elsewhere.sheets.cartesian)).toEqual(['(t, t)'])
    expect(elsewhere.sheets.cartesian[0].hidden).toBe(false)
  })

  it('join 3D in their own coordinates, with the names 3D takes told apart', () => {
    const document = read({
      mode: 'spherical',
      sheets: { space: [{ id: 'a', text: 'z = k x' }, { id: 'b', text: 'k = 2' }], spherical: [{ id: 'c', text: 'ρ = t + k' }, { id: 'd', text: 't = 1' }, { id: 'e', text: 'k = 2' }], cylindrical: [{ id: 'g', text: 'r = u', from2: 'u' }, { id: 'h', text: 'u = 5' }] }
    })
    expect(document.sheets.space.map((row) => [row.text, row.system, row.hidden])).toEqual([
      ['ρ = t_{1} + k', 'spherical', false], ['t_{1} = 1', 'spherical', false], ['k = 2', 'spherical', false], ['z = k x', undefined, true], ['r = u_{1}', 'cylindrical', true], ['u_{1} = 5', 'cylindrical', false], ['', 'spherical', false]
    ])
    expect(document.sheets.space[4].from2).toBe('u_{1}')
    expect(document.cameras).toEqual({ 'main:space': { yaw: -0.6, pitch: 0.45, range: 3 } })
  })

  it('carry their tabs, bookmarks and bookmark views along', () => {
    const document = read({
      mode: 'polar', graphs: { tab: { mode: 'cylindrical', sheets: { cylindrical: [{ id: 'a', text: 'r = 2' }] } } },
      bookmarks: { groups: [], items: [{ id: 'b1', mode: 'parametric', row: { id: 'x', text: '(t, t)' } }, { id: 'b2', mode: 'spherical', row: { id: 'y', text: 'ρ = t' }, needs: [{ id: 'z', text: 't = 2' }] }] },
      bookmarkViews: { main: { mode: 'spherical', shown: ['b2'] } }
    })
    expect(document.graphs.tab.mode).toBe('space')
    expect(document.graphs.tab.sheets.space[0]).toMatchObject({ text: 'r = 2', system: 'cylindrical' })
    expect(document.bookmarks?.items[0]).toMatchObject({ mode: 'cartesian', row: { text: '(t, t)' } })
    expect(document.bookmarks?.items[1]).toMatchObject({ mode: 'space', row: { text: 'ρ = t_{1}', system: 'spherical' }, needs: [{ text: 't_{1} = 2' }] })
    expect(document.bookmarkViews).toEqual({ main: { mode: 'space', shown: ['b2'] } })
    expect([modeOf('parametric'), modeOf('spherical'), modeOf('polar'), modeOf('toString'), modeOf(7)]).toEqual(['cartesian', 'space', 'polar', null, null])
    // A file in the new form is read as it is.
    const again = normalizeDocument(JSON.parse(JSON.stringify(document)))
    expect(again).toEqual(document)
    expect([holdsLegacyViews(JSON.parse(JSON.stringify(document))), holdsLegacyViews({ version: 1, sheets: { parametric: [] } }), holdsLegacyViews({ version: 1, graphs: { a: { mode: 'spherical' } } })]).toEqual([false, true, true])
  })

  it('renames a name where the kernel reads it and nowhere else', () => {
    expect(renameIn('2ax + sin a + atan(a) + a_2 + xay', 'a', 'a_1')).toBe('2a_{1}x + sin a_{1} + atan(a_{1}) + a_2 + xa_{1}y')
    expect(renameIn('alpha + α + beta', 'α', 'α_1')).toBe('alpha_{1} + α_{1} + beta')
    expect(renameIn('{x < 0 or x > r: r, o}', 'o', 'o_1')).toBe('{x < 0 or x > r: r, o_{1}}')
    expect(renameIn('a_1 + a_{1} + a', 'a_1', 'a_11')).toBe('a_{11} + a_{11} + a')
    expect(renameIn('Re(e) + exp e', 'e', 'e_1')).toBe('Re(e_{1}) + exp e_{1}')
    expect(['a = 2', 'f(x) = x', 'f(x, y) := x', 'y = x', 'φ = 2', 'a + 1', 'a < 2', 'x^2 = a', 'pi = 3', 'alpha = 1'].map((text) => nameDefinedBy({ ...createRow([]), text }))).toEqual(['a', 'f', 'f', null, 'φ', null, null, null, null, 'α'])
    expect(nameDefinedBy({ ...createRow([]), text: 'φ = 2', system: 'cylindrical' })).toBeNull()
  })
})
