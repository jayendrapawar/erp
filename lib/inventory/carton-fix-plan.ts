// What a Relaxo carton list says must change in stock (pure: no database; tested in
// tests/inventory/carton-fix-plan.test.ts). Owner, 14 Dec 2026; docs/architecture/carton-box-links.md.
//
// For every box of a carton we counted (Stocktake sealed carton or Purchases → Receive):
//   where it is counted now (the carton's +1, a Stocktake box scan, a box received on its own,
//   minus the stock its bill took)   vs   where it should be (sold → nowhere; scanned loose → one
//   'scanned' pair; else → one 'carton' pair inside the carton).
// The difference is the fix; what was already applied ("fixCarton"…) is taken off, so applying twice
// changes nothing and a later change (a scan undone, a bill made) shows up as a new fix.
// Per size, the carton's counted pairs are corrected to Relaxo's box count when the totals agree.
// A carton is held (no fix) when it is waiting for the master, a box is not in the master, or the
// list's pair count differs from the counted pairs: a person checks it.

export type Prov = 'carton' | 'scanned' | 'unscanned'
export interface Vec { carton: number; scanned: number; unscanned: number }
export type SoldFrom = 'scanned' | 'carton' | 'unscanned' | 'unscanned_dispatch'

export interface PlanBox {
  id: number
  cartonKey: string
  boxRaw: string
  sizeLabel: string
  sku: number | null
  /** An active Stocktake box scan of this label that is in stock. */
  scanned: boolean
  /** Received on its own in Purchases (single-pair box bill), in stock. */
  received: boolean
  /** The stock its bill took, when billed; null when not billed. */
  sold: SoldFrom | null
  /** On a bill being made (reserved, no stock taken yet). */
  onDraft: boolean
  applied: Vec
  seq: number
}

export interface PlanCarton {
  cartonKey: string
  receiptId: number | null
  /** Pairs in stock from it (postedAt set); false = waiting for the article master. */
  posted: boolean
  /** Pairs per SKU the count/receipt put in stock. */
  counted: Record<number, number>
  /** Size corrections already applied per SKU, and how many movements made them. */
  sizeFixed: Record<number, { qty: number; n: number }>
}

export type BoxState =
  | 'inside' | 'counted_twice' | 'sold' | 'sold_hand' | 'sold_not_taken' | 'sold_counted_twice'
  | 'received_twice' | 'on_bill' | 'not_in_master'

export interface PlannedMove {
  sku: number
  provenance: Prov
  qty: number
  sourceType: 'carton_box' | 'carton_list'
  sourceId: number
  key: string
  /** The box row this belongs to (null for a carton's size fix). */
  boxId: number | null
  cartonKey: string
}

export interface BoxPlan { id: number; state: BoxState; pending: Vec; next: Vec }
export interface CartonPlanResult {
  cartonKey: string
  held: string | null
  boxes: BoxPlan[]
  listPairs: number
  countedPairs: number
  /** Per SKU: counted vs list, only where they differ. */
  sizes: Array<{ sku: number; counted: number; list: number; pending: number }>
}

const ZERO: Vec = { carton: 0, scanned: 0, unscanned: 0 }
const PROVS: Prov[] = ['carton', 'scanned', 'unscanned']
const sub = (a: Vec, b: Vec): Vec => ({ carton: a.carton - b.carton, scanned: a.scanned - b.scanned, unscanned: a.unscanned - b.unscanned })
const isZero = (v: Vec) => !v.carton && !v.scanned && !v.unscanned

/** The fix a box of a counted carton needs in total (before what was already applied). */
export function boxNeed(b: Pick<PlanBox, 'scanned' | 'received' | 'sold'>): { state: BoxState; need: Vec } {
  const now: Vec = {
    carton: 1 + (b.received ? 1 : 0) - (b.sold === 'carton' ? 1 : 0),
    scanned: (b.scanned ? 1 : 0) - (b.sold === 'scanned' ? 1 : 0),
    unscanned: b.sold === 'unscanned' ? -1 : 0,
  }
  const should: Vec = b.sold ? ZERO : b.scanned ? { carton: 0, scanned: 1, unscanned: 0 } : { carton: 1, scanned: 0, unscanned: 0 }
  const state: BoxState =
    b.sold === 'scanned' || (b.sold && b.scanned) ? 'sold_counted_twice'
    : b.sold === 'unscanned' ? 'sold_hand'
    : b.sold === 'unscanned_dispatch' ? 'sold_not_taken'
    : b.sold === 'carton' ? (b.received ? 'received_twice' : 'sold')
    : b.scanned ? 'counted_twice'
    : b.received ? 'received_twice'
    : 'inside'
  return { state, need: sub(should, now) }
}

export function planCartonFixes(cartons: PlanCarton[], boxes: PlanBox[]): { cartons: CartonPlanResult[]; moves: PlannedMove[] } {
  const byCarton = new Map<string, PlanBox[]>()
  for (const b of boxes) {
    const l = byCarton.get(b.cartonKey) ?? []
    l.push(b)
    byCarton.set(b.cartonKey, l)
  }
  const receipt = new Map(cartons.map((c) => [c.cartonKey, c]))
  const out: CartonPlanResult[] = []
  const moves: PlannedMove[] = []

  for (const [cartonKey, list] of byCarton) {
    const c = receipt.get(cartonKey) ?? null
    const listPairs = list.length
    const countedPairs = c ? Object.values(c.counted).reduce((s, q) => s + q, 0) : 0
    const missingSku = list.filter((b) => b.sku == null).length
    const held =
      !c ? 'Carton not counted or received.'
      : !c.posted ? 'Carton is waiting for its article in the master.'
      : missingSku ? `${missingSku} box${missingSku === 1 ? '' : 'es'} not in the article master — add ${missingSku === 1 ? 'it' : 'them'} first.`
      : listPairs !== countedPairs ? `Relaxo lists ${listPairs} pairs, the carton was counted as ${countedPairs}. Check this carton by hand.`
      : null

    // Boxes: a held carton keeps what was applied (no movement); otherwise need − applied.
    const boxPlans: BoxPlan[] = list.map((b) => {
      if (b.sku == null) return { id: b.id, state: 'not_in_master', pending: ZERO, next: b.applied }
      const { state: s, need } = boxNeed(b)
      const state: BoxState = b.onDraft && s === 'inside' ? 'on_bill' : s
      if (held) return { id: b.id, state, pending: ZERO, next: b.applied }
      const pending = sub(need, b.applied)
      if (!isZero(pending)) {
        for (const prov of PROVS) {
          if (!pending[prov]) continue
          moves.push({ sku: b.sku, provenance: prov, qty: pending[prov], sourceType: 'carton_box', sourceId: b.id, key: `carton_box:${b.id}:${b.seq + 1}:${prov}`, boxId: b.id, cartonKey })
        }
      }
      return { id: b.id, state, pending, next: need }
    })

    // Sizes: Relaxo's boxes per SKU vs the pairs the carton put in stock (plus size fixes so far).
    const sizes: CartonPlanResult['sizes'] = []
    // A carton waiting for the master has nothing in stock yet: no size rows (it is held anyway).
    if (c && c.posted) {
      const listBySku = new Map<number, number>()
      for (const b of list) if (b.sku != null) listBySku.set(b.sku, (listBySku.get(b.sku) ?? 0) + 1)
      const skus = new Set<number>([...listBySku.keys(), ...Object.keys(c.counted).map(Number), ...Object.keys(c.sizeFixed).map(Number)])
      for (const sku of [...skus].sort((a, b) => a - b)) {
        const counted = c.counted[sku] ?? 0
        const listQ = listBySku.get(sku) ?? 0
        const fixed = c.sizeFixed[sku] ?? { qty: 0, n: 0 }
        const pending = held ? 0 : (listQ - counted) - fixed.qty
        if (counted !== listQ || pending) sizes.push({ sku, counted, list: listQ, pending })
        if (pending && c.receiptId != null) {
          moves.push({ sku, provenance: 'carton', qty: pending, sourceType: 'carton_list', sourceId: c.receiptId, key: `carton_list:${c.receiptId}:${sku}:${fixed.n + 1}`, boxId: null, cartonKey })
        }
      }
    }
    out.push({ cartonKey, held, boxes: boxPlans, listPairs, countedPairs, sizes })
  }
  return { cartons: out, moves }
}

/**
 * Leave out every move of a SKU whose stock would go below zero in some provenance (counted vs
 * what is in stock now). Returns the moves to post and the SKUs held back.
 */
export function guardNegative(moves: PlannedMove[], balance: (sku: number, prov: Prov) => number): { ok: PlannedMove[]; heldSkus: Set<number> } {
  const sum = new Map<string, number>()
  for (const m of moves) sum.set(`${m.sku}:${m.provenance}`, (sum.get(`${m.sku}:${m.provenance}`) ?? 0) + m.qty)
  const heldSkus = new Set<number>()
  for (const [k, q] of sum) {
    const [sku, prov] = k.split(':')
    if (balance(Number(sku), prov as Prov) + q < 0) heldSkus.add(Number(sku))
  }
  return { ok: moves.filter((m) => !heldSkus.has(m.sku)), heldSkus }
}
