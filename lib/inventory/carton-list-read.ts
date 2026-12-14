// Reading a Relaxo carton → box list (pure: no database, safe in tests and the browser).
//
// Relaxo sends an Excel of the box labels inside each carton label (owner, 14 Dec 2026). The exact
// layout is not fixed yet, so every cell is read as a label and sorted by what the parser says it is:
//   - a row with one carton label and box labels: those boxes are in that carton;
//   - a row with box labels only: they belong to the last carton label above them in the same sheet
//     (a carton row followed by its box rows, or a carton cell merged down);
//   - a cell may hold several labels (one per line, or separated by commas);
//   - anything else (headers, names, numbers) is ignored; labels that can't be used are reported.
// Keys are the ones used everywhere else (scan_events, bill_scans, carton_receipts), so links are exact.

import { parseQr } from '@/lib/qr/parser'
import { normalizeArticleValue } from '@/lib/article-utils'

/** One cell: its shown text and, when it is a link, the link address. */
export type ListCell = string[]
export interface ListSheet { name: string; rows: ListCell[][] }

export interface ListLink {
  cartonKey: string
  cartonRaw: string
  boxKey: string
  boxRaw: string
  articleCode: string
  colourCode: string
  sizeLabel: string
  mrp: number | null
}

export interface ListProblem { where: string; text: string; message: string }

export interface ListReadResult {
  links: ListLink[]
  problems: ListProblem[]
  /** Distinct carton labels with at least one box. */
  cartons: number
  /** The same box listed again under the same carton (ignored). */
  repeats: number
}

interface Label { kind: 'box' | 'carton'; raw: string; key: string | null; p: ReturnType<typeof parseQr> }

const MAX_TEXT = 500

function labelsIn(cell: ListCell): { labels: Label[]; bad: string[] } {
  const labels: Label[] = []
  const bad: string[] = []
  const seen = new Set<string>()
  for (const text of cell) {
    const s = String(text ?? '').trim()
    if (!s || s.length > 20_000) continue
    for (const token of s.split(/[\s,;]+/)) {
      if (!token || token.length > MAX_TEXT) continue
      const p = parseQr(token)
      if (p.kind === 'unknown') {
        // Looks like a box label (A1… or a link to one) but can't be read: say so, don't drop it silently.
        if (/^(https?:\/\/)?a1[a-z]/i.test(token)) bad.push(token)
        continue
      }
      if (p.status === 'invalid' || p.status === 'unrecognised') { bad.push(token); continue }
      const key = p.kind === 'carton' ? (p.dedupeKey ?? `raw:${p.payload}`) : p.dedupeKey
      const id = key ?? `nokey:${p.payload}`
      if (seen.has(id)) continue
      seen.add(id)
      labels.push({ kind: p.kind, raw: token, key, p })
    }
  }
  return { labels, bad }
}

export function readCartonList(sheets: ListSheet[]): ListReadResult {
  const problems: ListProblem[] = []
  const byBox = new Map<string, ListLink>()
  const conflicted = new Set<string>()
  let repeats = 0

  for (const sheet of sheets) {
    let current: Label | null = null
    sheet.rows.forEach((row, i) => {
      const where = `${sheet.name} row ${i + 1}`
      const cartons: Label[] = []
      const boxes: Label[] = []
      for (const cell of row) {
        const { labels, bad } = labelsIn(cell)
        for (const t of bad) problems.push({ where, text: t, message: 'Not a readable box or carton label.' })
        for (const l of labels) (l.kind === 'carton' ? cartons : boxes).push(l)
      }
      const distinctCartons = [...new Map(cartons.map((c) => [c.key!, c])).values()]
      if (distinctCartons.length > 1) {
        current = null
        for (const b of boxes) problems.push({ where, text: b.raw, message: 'Two carton labels on this row: not sure which carton this box is in.' })
        return
      }
      if (distinctCartons.length === 1) current = distinctCartons[0]
      if (!boxes.length) return
      if (!current) {
        for (const b of boxes) problems.push({ where, text: b.raw, message: 'No carton label on this row or above it.' })
        return
      }
      const carton: Label = current
      for (const b of boxes) {
        if (!b.key) { problems.push({ where, text: b.raw, message: 'This box label has no serial number, so it cannot be matched.' }); continue }
        const f = b.p.fields
        const link: ListLink = {
          cartonKey: carton.key!, cartonRaw: carton.raw, boxKey: b.key, boxRaw: b.raw,
          articleCode: normalizeArticleValue(f.articleCode?.value ?? ''),
          colourCode: normalizeArticleValue(f.colourCode?.value ?? ''),
          sizeLabel: f.size?.value != null ? String(f.size.value) : '',
          mrp: f.mrp ? Number(f.mrp.value.toFixed(2)) : null,
        }
        if (conflicted.has(b.key)) continue
        const had = byBox.get(b.key)
        if (!had) { byBox.set(b.key, link); continue }
        if (had.cartonKey === link.cartonKey) { repeats++; continue }
        byBox.delete(b.key)
        conflicted.add(b.key)
        problems.push({ where, text: b.raw, message: 'This box is listed under two different cartons in the file: left out.' })
      }
    })
  }
  const links = [...byBox.values()]
  return { links, problems, cartons: new Set(links.map((l) => l.cartonKey)).size, repeats }
}
