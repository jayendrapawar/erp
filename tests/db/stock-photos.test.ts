import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { buildStockPhotoList } from '../../lib/stock-photos/list'
import { finishPhotoRun, loadPhotoPanel, markPhotoRequestPicked, photoRun, SETTING_PHOTOS, SETTING_PHOTOS_REQUEST, SETTING_PHOTOS_RUNS } from '../../lib/stock-photos/settings'

// WhatsApp stock photos (owner, 15 Dec 2026): article colours with a photo and pairs in stock or still
// to come on an open Relaxo bill; sizes in stock, sizes arriving; latest MRP; extra discount; and the
// office PC's runs (full list, new arrivals).
describe('stock photos (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  let loc = 0
  let mv = 0
  const ids: Record<string, number> = {}
  const sku: Record<string, number> = {}

  async function article(key: string, name: string, code: string, color: string, colorCode: string, sizes: string[], photo = true, extra: { segment?: string; type?: string; division?: string } = {}) {
    const a = await h.db.execute<{ id: number }>(sql`INSERT INTO articles ("artName","artCode",color,"colorCode",segment,"productType",division)
      VALUES (${name},${code},${color},${colorCode},${extra.segment ?? null},${extra.type ?? null},${extra.division ?? null}) RETURNING id`)
    ids[key] = Number(a.rows[0].id)
    let o = 0
    for (const s of sizes) {
      const r = await h.db.execute<{ id: number }>(sql`INSERT INTO article_sizes ("articleId","sizeLabel","sortOrder") VALUES (${ids[key]},${s},${++o}) RETURNING id`)
      sku[`${key}:${s}`] = Number(r.rows[0].id)
    }
    if (photo) await h.db.execute(sql`INSERT INTO article_photos ("articleId",url,pathname,width,height) VALUES (${ids[key]},${`https://x.test/${key}.webp#${code}`},${`${key}.webp`},800,600)`)
  }
  async function stock(key: string, size: string, q: number) {
    mv++
    await h.db.execute(sql`INSERT INTO stock_movements ("skuId","locationId",provenance,quantity,"movementType","sourceType","sourceId","idempotencyKey")
      VALUES (${sku[`${key}:${size}`]},${loc},'scanned',${q},'adjustment','test',${String(mv)},${`sp-${mv}`})`)
  }
  async function bill(ref: string, code: string, colour: string, from: string, to: string, mrp: number, status = 'expected') {
    const b = await h.db.execute<{ id: number }>(sql`INSERT INTO purchase_bills ("refNo","billDate","expectedOn","totalCartons","totalPairs","fileSha256",status)
      VALUES (${ref},'2026-12-10','2026-12-20',1,24,${`sha-${ref}`},${status}) RETURNING id`)
    await h.db.execute(sql`INSERT INTO purchase_bill_lines ("billId","lineNo","articleCode","colourCode","sizeFrom","sizeTo",cartons,"pairsPerCarton",pairs,mrp)
      VALUES (${Number(b.rows[0].id)},1,${code},${colour},${from},${to},1,24,24,${mrp})`)
  }

  before(async () => {
    h = await createHarness()
    loc = Number((await h.db.execute<{ id: number }>(sql`SELECT id FROM locations WHERE code = 'MAIN'`)).rows[0].id)
    // In stock, partly arriving: SS-101 Black 6–9, stock in 6 and 7 (8 sold out to 0), bill brings 6–9.
    await article('inStock', 'SS-101', 'SS0101G', 'Black', 'BKBK', ['6', '7', '8', '9'], true, { segment: 'Gents', type: 'Sandal', division: 'Sparx' })
    await stock('inStock', '6', 3); await stock('inStock', '7', 2); await stock('inStock', '8', 1); await stock('inStock', '8', -1)
    await bill('B1', 'SS0101G', 'BKBK', '6', '9', 549)
    // Only on order (children's 11–1): ARRIVING SOON.
    await article('arriving', 'PU-50', 'PUL050L', 'Pink', 'PKPK', ['11', '12', '13', '1'], true, { segment: 'Ladies', type: 'Slipper', division: 'Flite' })
    await bill('B2', 'PUL050L', 'PKPK', '11', '1', 199)
    // On a bill already received: not arriving, no stock → left out.
    await article('received', 'PU-60', 'PUL060L', 'Red', 'RDRD', ['4', '5'], true)
    await bill('B3', 'PUL060L', 'RDRD', '4', '5', 249, 'received')
    // Stock but no photo → left out.
    await article('noPhoto', 'SS-202', 'SS0202G', 'Navy', 'NBNB', ['6'], false)
    await stock('noPhoto', '6', 5)
    // Two codes of one name + colour (gents and kids) = one photo; the kids code has its own MRP.
    await article('gents', 'SS-303', 'SS0303G', 'White', 'WHWH', ['6', '7'], true, { segment: 'Gents', type: 'Shoes', division: 'Sparx' })
    await article('kids', 'SS-303', 'SS0303K', 'White', 'WHWH', ['11', '12'], true, { segment: 'Kids', type: 'Shoes', division: 'Sparx' })
    await stock('gents', '7', 4); await stock('kids', '12', 2)
    await h.db.execute(sql`INSERT INTO article_mrps ("artCode", mrp, "lastSeenAt") VALUES ('SS0303G', 899, now()), ('SS0303K', 699, now())`)
    // Extra discount on every colour of SS-303.
    await h.db.execute(sql`INSERT INTO shop_discounts ("artName", color, pct) VALUES ('SS-303', '', 10)`)
  })
  after(async () => { await h?.close() })

  test('in stock or arriving, with a photo; sizes, arriving sizes, MRP, discount', async () => {
    const list = await buildStockPhotoList(h.db)
    assert.deepEqual(list.map((i) => `${i.name} ${i.color}`), ['PU-50 Pink', 'SS-101 Black', 'SS-303 White'])
    const ss101 = list.find((i) => i.name === 'SS-101')!
    assert.deepEqual(ss101.ranges.map((r) => [r.inStock, r.arriving, r.mrp]), [[['6', '7'], ['8', '9'], 549]])
    assert.deepEqual(ss101.ranges[0].stock, [{ size: '6', pairs: 3, byMrp: [] }, { size: '7', pairs: 2, byMrp: [] }]) // hand counts: no label MRP
    assert.equal(ss101.photo, 'https://x.test/inStock.webp')
    assert.equal(ss101.discountPct, null)
    const pu50 = list.find((i) => i.name === 'PU-50')!
    assert.deepEqual(pu50.ranges[0].inStock, [])
    assert.deepEqual(pu50.ranges[0].arriving, ['11', '12', '13', '1'])
    const ss303 = list.find((i) => i.name === 'SS-303')!
    assert.deepEqual(ss303.ranges.map((r) => [r.code, r.inStock, r.mrp]), [['SS0303K', ['12'], 699], ['SS0303G', ['7'], 899]])
    assert.equal(ss303.discountPct, 10)
  })

  test('office PC: first full list, then only new arrivals / back in stock', async () => {
    await h.db.execute(sql`INSERT INTO app_settings (key, value) VALUES (${SETTING_PHOTOS}, ${JSON.stringify({ groups: [{ id: '120363042@g.us', name: 'Retailers' }], auto: true, everyDays: 3, autoPicks: { show: 'all' }, newArrivals: true, perDay: 800 })}::jsonb)`)
    const full = await photoRun(h.db, 'full:first')
    assert.equal(full?.kind, 'full')
    assert.equal(full?.items.length, 3)
    assert.equal(await photoRun(h.db, 'new:first'), null) // the full list comes first
    assert.equal(await finishPhotoRun(h.db, 'full:first', full!.items.map((i) => ({ key: i.key, sig: i.sig }))), true)
    assert.equal(await finishPhotoRun(h.db, 'full:first', []), false) // a second answer changes nothing

    // Four hours later: nothing new yet. Then SS-101 size 8 comes back and a new photo article arrives.
    const runs = (await h.db.execute<{ value: { fullAt: string } }>(sql`SELECT value FROM app_settings WHERE key = ${SETTING_PHOTOS_RUNS}`)).rows[0].value
    const earlier = new Date(Date.parse(runs.fullAt) - 4 * 3_600_000).toISOString()
    await h.db.execute(sql`UPDATE app_settings SET value = ${JSON.stringify({ fullAt: earlier, newAt: null })}::jsonb WHERE key = ${SETTING_PHOTOS_RUNS}`)
    assert.deepEqual((await photoRun(h.db, `new:${earlier}`))?.items, [])
    await stock('inStock', '8', 2)
    await article('fresh', 'SS-404', 'SS0404G', 'Grey', 'GYGY', ['7'], true)
    await stock('fresh', '7', 1)
    const fresh = await photoRun(h.db, `new:${earlier}`)
    assert.deepEqual(fresh?.items.map((i) => i.key).sort(), ['SS-101|black', 'SS-404|grey'])
    assert.ok(fresh!.items.every((i) => i.layout.width === 1080 && i.layout.texts.length >= 3))
  })

  test('old MRP: stock whose box label shows a lower MRP than the latest one', async () => {
    await article('old', 'SS-505', 'SS0505G', 'Black', 'BKBK', ['6', '7', '8'], true)
    await bill('B5', 'SS0505G', 'BKBK', '6', '8', 499, 'received') // latest MRP 499
    const box = async (size: string, mrp: number, y: number, m: number) => {
      mv++
      const e = await h.db.execute<{ id: number }>(sql`INSERT INTO scan_events ("clientEventId","entryType","rawInput",resolution,"articleId","skuId","locationId",mrp,"mfgYear","mfgMonth","dedupeKey")
        VALUES (gen_random_uuid(),'scan',${`box-${mv}`},'resolved',${ids.old},${sku[`old:${size}`]},${loc},${mrp},${y},${m},${`box-${mv}`}) RETURNING id`)
      await h.db.execute(sql`INSERT INTO stock_movements ("skuId","locationId",provenance,quantity,"movementType","sourceType","sourceId","idempotencyKey")
        VALUES (${sku[`old:${size}`]},${loc},'scanned',1,'stocktake_scan','scan_event',${String(e.rows[0].id)},${`sp-box-${mv}`})`)
    }
    await box('6', 449, 2026, 5); await box('6', 449, 2026, 5); await box('6', 499, 2026, 11)
    await box('7', 429, 2026, 3)
    await box('8', 499, 2026, 11)
    // One pair of size 6 and the only size 7 sold (stock reduced): the newest box goes first, so
    // size 6 keeps its two old-MRP pairs; size 7 has none left.
    await stock('old', '6', -1); await stock('old', '7', -1)
    const it = (await buildStockPhotoList(h.db)).find((i) => i.name === 'SS-505')!
    assert.deepEqual(it.ranges[0].inStock, ['6', '8'])
    assert.deepEqual(it.ranges[0].oldMrp, [{ mrp: 449, sizes: ['6'] }])
    // Pairs per size by label MRP (for the details sheet): size 6 = the two old boxes, size 8 = one new.
    assert.deepEqual(it.ranges[0].stock, [{ size: '6', pairs: 2, byMrp: [{ mrp: 449, pairs: 2 }] }, { size: '8', pairs: 1, byMrp: [{ mrp: 499, pairs: 1 }] }])
  })

  test('Send now: the screen sees asked → picked up by the office PC → last sent', async () => {
    const id = new Date().toISOString()
    await h.db.execute(sql`INSERT INTO app_settings (key, value) VALUES (${SETTING_PHOTOS_REQUEST}, ${JSON.stringify({ id, picks: { show: 'all' }, byName: 'Harsh' })}::jsonb)`)
    let panel = await loadPhotoPanel(h.db)
    assert.equal(panel.request?.id, id)
    assert.equal(panel.request?.pickedAt, null)
    assert.deepEqual(panel.hours, { from: 9, to: 21 }) // default sending hours

    const run = await photoRun(h.db, `manual:${id}`)
    assert.equal(run?.kind, 'manual')
    await markPhotoRequestPicked(h.db, run!.id)
    panel = await loadPhotoPanel(h.db)
    const picked = panel.request?.pickedAt
    assert.ok(picked && !Number.isNaN(Date.parse(picked)))
    await markPhotoRequestPicked(h.db, run!.id) // a resumed run keeps the first time
    assert.equal((await loadPhotoPanel(h.db)).request?.pickedAt, picked)

    assert.equal(await finishPhotoRun(h.db, run!.id, run!.items.map((i) => ({ key: i.key, sig: i.sig }))), true)
    panel = await loadPhotoPanel(h.db)
    assert.equal(panel.request, null)
    assert.equal(panel.last?.kind, 'manual')
    assert.equal(panel.last?.photos, run!.items.length)
    assert.deepEqual(panel.last?.groups, ['Retailers'])
    assert.equal(panel.last?.byName, 'Harsh')
  })
})
