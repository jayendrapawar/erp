import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ALL_PICKS, NO_PICKS, cardLayout, cleanGroups, isGroupId, phoneTarget, cleanPicks, isNewOrChanged, matchesPicks, pickMenu, picksText, sigOf, sortItems,
  type StockPhotoItem,
} from '../../lib/stock-photos/model'
import { cleanPhotoSettings, normalizePhotoSettings, photoDue, photoDues } from '../../lib/stock-photos/settings'

const item = (o: Partial<StockPhotoItem> & { key: string }): StockPhotoItem => ({
  name: o.key, color: 'Black', division: 'Sparx', photo: 'https://x.test/p.webp', photoW: 800, photoH: 600, discountPct: null,
  ranges: [{ code: 'C1', segment: 'Gents', type: 'Sandal', mrp: 499, inStock: ['6', '7'], arriving: [], oldMrp: [], stock: [] }],
  ...o,
})

const a = item({ key: 'A' })
const b = item({ key: 'B', division: 'Flite', ranges: [{ code: 'C2', segment: 'Ladies', type: 'Slipper', mrp: 199, inStock: ['5'], arriving: [], oldMrp: [], stock: [] }], discountPct: 10 })
const c = item({ key: 'C', division: 'Flite', ranges: [{ code: 'C3', segment: 'Ladies', type: null, mrp: 299, inStock: [], arriving: ['4', '5'], oldMrp: [], stock: [] }] })

test('choice: one quick choice, narrowed by division / segment / type on the same range, minus left-out photos', () => {
  const old = item({ key: 'D', ranges: [{ code: 'C4', segment: 'Gents', type: 'Shoes', mrp: 999, inStock: ['8'], arriving: [], oldMrp: [{ mrp: 899, sizes: ['8'] }], stock: [] }] })
  const items = [a, b, c, old]
  const pick = (p: Partial<typeof ALL_PICKS>) => items.filter((i) => matchesPicks(i, { ...ALL_PICKS, ...p })).map((i) => i.key)
  assert.deepEqual(pick({}), ['A', 'B', 'C', 'D'])
  assert.deepEqual(pick({ show: 'discounted' }), ['B'])
  assert.deepEqual(pick({ show: 'oldMrp' }), ['D'])
  assert.deepEqual(pick({ show: 'arriving' }), ['C'])
  assert.deepEqual(pick({ divisions: ['Flite'] }), ['B', 'C'])
  assert.deepEqual(pick({ segments: ['Gents'] }), ['A', 'D'])
  assert.deepEqual(pick({ segments: ['Gents'], types: ['Shoes'] }), ['D'])
  assert.deepEqual(pick({ segments: ['Ladies'], types: ['Sandal'] }), []) // never mixes ranges
  assert.deepEqual(pick({ exclude: ['A', 'B'] }), ['C', 'D'])
  assert.equal(picksText({ ...ALL_PICKS, show: 'oldMrp', divisions: ['Sparx'], segments: ['Gents'], types: ['Shoes'], exclude: ['x'] }), 'Old MRP · Sparx · Gents · Shoes (1 left out)')
  assert.equal(NO_PICKS, ALL_PICKS)
})

test('menu counts follow the current choice (faceted)', () => {
  const m = pickMenu([a, b, c], { ...ALL_PICKS, divisions: ['Flite'] })
  assert.deepEqual(m.shows, { all: 2, discounted: 1, oldMrp: 0, arriving: 1 })
  assert.deepEqual(m.divisions, [{ name: 'Flite', count: 2 }, { name: 'Sparx', count: 1 }])
  assert.deepEqual(m.segments, [{ name: 'Gents', count: 0 }, { name: 'Ladies', count: 2 }])
  assert.deepEqual(m.types, [{ name: 'Sandal', count: 0 }, { name: 'Slipper', count: 1 }])
  assert.equal(m.noType, 1)
})

test('cleanPicks keeps only sane choices', () => {
  assert.deepEqual(cleanPicks({ show: 'nonsense', divisions: ['Sparx', 'Sparx', ''], segments: ['Gents'], types: 'Shoes', exclude: ['A'] }),
    { show: 'all', divisions: ['Sparx'], segments: ['Gents'], types: [], exclude: ['A'] })
  assert.deepEqual(cleanPicks({ show: 'oldMrp' }).show, 'oldMrp')
  assert.deepEqual(cleanPicks(null), ALL_PICKS)
})

test('new arrivals: new photo, a size back in stock, newly on order or a new MRP; a size selling out is not news', () => {
  const before = sigOf(a) // 6 7, MRP 499
  assert.equal(isNewOrChanged(a, undefined), true)
  assert.equal(isNewOrChanged(a, before), false)
  assert.equal(isNewOrChanged(item({ key: 'A', ranges: [{ ...a.ranges[0], inStock: ['6'] }] }), before), false)
  assert.equal(isNewOrChanged(item({ key: 'A', ranges: [{ ...a.ranges[0], inStock: ['6', '7', '8'] }] }), before), true)
  assert.equal(isNewOrChanged(item({ key: 'A', ranges: [{ ...a.ranges[0], arriving: ['9'] }] }), before), true)
  assert.equal(isNewOrChanged(item({ key: 'A', ranges: [{ ...a.ranges[0], mrp: 549 }] }), before), true)
  // Arrived: the sizes that were arriving are now in stock.
  const was = sigOf(c)
  assert.equal(isNewOrChanged(item({ key: 'C', ranges: [{ ...c.ranges[0], inStock: ['4', '5'], arriving: [], oldMrp: [], stock: [] }] }), was), true)
  assert.equal(isNewOrChanged(c, was), false)
})

test('the strip: name, colour, MRP, sizes; ARRIVING SOON when only on order; discount badge', () => {
  const texts = (i: StockPhotoItem) => cardLayout(i).texts.map((t) => t.text)
  assert.deepEqual(texts(a), ['A', 'Black', 'MRP ₹499', 'Sizes: 6  7'])
  assert.deepEqual(texts(c), ['C', 'Black', 'MRP ₹299', 'Arriving: 4  5', 'ARRIVING SOON'])
  assert.ok(texts(b).includes('EXTRA 10% OFF'))
  // Two codes with different MRPs: each its own MRP line.
  const two = item({ key: 'D', ranges: [{ code: 'K', segment: 'Kids', type: null, mrp: 399, inStock: ['11', '12'], arriving: [], oldMrp: [], stock: [] }, { code: 'G', segment: 'Gents', type: null, mrp: 499, inStock: ['6'], arriving: ['7'], oldMrp: [], stock: [] }] })
  assert.deepEqual(texts(two), ['D', 'Black', 'MRP ₹399', 'Sizes: 11  12', 'MRP ₹499', 'Sizes: 6', 'Arriving: 7'])
  const old = item({ key: 'E', ranges: [{ code: 'C', segment: 'Gents', type: null, mrp: 549, inStock: ['6', '7', '8'], arriving: [], oldMrp: [{ mrp: 499, sizes: ['6', '7'] }], stock: [] }] })
  assert.deepEqual(texts(old), ['E', 'Black', 'MRP ₹549', 'Sizes: 6  7  8', 'Old MRP ₹499: 6  7'])
  const L = cardLayout(a)
  assert.equal(L.width, 1080)
  assert.equal(L.photo.h, 810) // 800 × 600 photo
  assert.ok(L.height > L.photo.h && L.texts.every((t) => t.y < L.height))
})

test('order: division, Gents before Ladies, type, name', () => {
  assert.deepEqual(sortItems([c, b, a]).map((i) => i.key), ['B', 'C', 'A'])
})

test('groups from the PC: only real group ids, once each', () => {
  assert.deepEqual(cleanGroups([{ id: '120363042@g.us', name: 'Retailers A' }, { id: '120363042@g.us', name: 'again' }, { id: '9198@s.whatsapp.net', name: 'person' }, null]),
    [{ id: '120363042@g.us', name: 'Retailers A' }])
})

test('settings: groups needed for automatic sending; limits checked', () => {
  const g = [{ id: '120363042@g.us', name: 'Retailers A' }]
  assert.throws(() => cleanPhotoSettings({ auto: true, everyDays: 3, perDay: 800, groups: [], autoPicks: { show: 'all' } }), /groups/)
  assert.throws(() => cleanPhotoSettings({ auto: true, everyDays: 0, perDay: 800, groups: g }), /Every/)
  assert.throws(() => cleanPhotoSettings({ auto: true, everyDays: 3, perDay: 5, groups: g }), /Photos a day/)
  assert.equal(cleanPhotoSettings({ auto: true, everyDays: 3, perDay: 800, groups: g, autoPicks: {} }).autoPicks.show, 'all')
  assert.equal(cleanPhotoSettings({ auto: true, everyDays: 2, perDay: 800, groups: g, autoPicks: { show: 'all' } }).everyDays, 2)
  assert.deepEqual(normalizePhotoSettings(null).groups, [])
})

test('what is due: Send now first, then the full list every N days, else new arrivals every 3 hours', () => {
  const H = 3_600_000, now = Date.parse('2026-12-15T04:00:00Z')
  const s = normalizePhotoSettings({ groups: [{ id: '120363042@g.us', name: 'A' }], auto: true, everyDays: 3, autoPicks: { show: 'all' }, newArrivals: true })
  const runs = (fullH: number | null, newH: number | null) => ({ fullAt: fullH == null ? null : new Date(now - fullH * H).toISOString(), newAt: newH == null ? null : new Date(now - newH * H).toISOString() })
  assert.equal(photoDue({ ...s, groups: [] }, runs(null, null), null, now), null)
  assert.equal(photoDue(s, runs(null, null), null, now)?.kind, 'full')
  assert.equal(photoDue(s, runs(72, null), null, now)?.kind, 'full')
  assert.equal(photoDue(s, runs(71.5, null), null, now)?.kind, 'full') // an hour of slack
  assert.equal(photoDue(s, runs(24, null), null, now)?.kind, 'new')
  assert.equal(photoDue(s, runs(24, 2), null, now), null)
  assert.equal(photoDue(s, runs(24, 4), null, now)?.kind, 'new')
  const req = { id: '2026-12-15T03:00:00.000Z', picks: ALL_PICKS, byName: 'Owner' }
  assert.deepEqual(photoDues(s, runs(80, null), req, now).map((d) => d.kind), ['manual', 'full'])
  // A run keeps its id until it is finished.
  assert.equal(photoDue(s, runs(24, 4), null, now)?.id, photoDue(s, runs(24, 4), null, now + H)?.id)
  assert.equal(photoDue({ ...s, auto: false, newArrivals: false }, runs(null, null), null, now), null)
})

test('recipients: a group, or any Indian mobile typed in any way', () => {
  assert.deepEqual(phoneTarget('9662581704'), { id: '919662581704@s.whatsapp.net', name: '+91 96625 81704' })
  assert.equal(phoneTarget('+91 96625-81704')?.id, '919662581704@s.whatsapp.net')
  assert.equal(phoneTarget('09662581704')?.id, '919662581704@s.whatsapp.net')
  assert.equal(phoneTarget('0261 2345678'), null) // landline
  assert.equal(phoneTarget('Retailers'), null)
  assert.deepEqual(cleanGroups([{ id: '919662581704@s.whatsapp.net', name: '+91 96625 81704' }, { id: '120363042@g.us', name: 'R' }]).map((g) => isGroupId(g.id)), [false, true])
})
