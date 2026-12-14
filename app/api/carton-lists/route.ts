import { NextResponse } from 'next/server'
import { AuthError, requirePermission } from '@/lib/authz'
import { db, withDbRetry } from '@/lib/db'
import { readCartonList } from '@/lib/inventory/carton-list-read'
import { CartonListError, cartonListCheck, cartonsForRelaxo, cartonsWorkbook, saveCartonList, sheetsFromFile } from '@/lib/inventory/carton-lists'

export const runtime = 'nodejs'
export const maxDuration = 60

const MAX_BYTES = 15 * 1024 * 1024
const MAX_PROBLEMS = 200

// Carton lists from Relaxo (docs/architecture/carton-box-links.md). Admin, supervisor, accountant.
// GET  /api/carton-lists                    the check: every listed carton vs stock (3 statements, nothing written)
// GET  /api/carton-lists?cartons=1[&new=1]  Excel of our cartons to send to Relaxo (1 statement); new=1: only without a list
// POST /api/carton-lists (multipart "file", "save" = 0|1)
//      save=0: read the file only (nothing touches the database) · save=1: store its boxes (1 transaction, no stock change)
// Never cached: stock changes all day.

function fail(err: unknown, where: string) {
  if (err instanceof AuthError) return NextResponse.json({ error: err.message }, { status: err.code === 'UNAUTHENTICATED' ? 401 : 403 })
  if (err instanceof CartonListError) return NextResponse.json({ error: err.message }, { status: 400 })
  console.error(`[${where}]`, err)
  const detail = process.env.NODE_ENV === 'development' && err instanceof Error ? ` (${err.message})` : ''
  return NextResponse.json({ error: `Could not do that.${detail}` }, { status: 500 })
}

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams
  try {
    await requirePermission('cartons.lists')
    if (p.get('cartons') === '1') {
      const onlyNew = p.get('new') === '1'
      const rows = await withDbRetry(() => cartonsForRelaxo(db, onlyNew))
      const buf = await cartonsWorkbook(rows).xlsx.writeBuffer() as ArrayBuffer
      const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
      return new NextResponse(new Uint8Array(buf), {
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="Shayona cartons for Relaxo ${day}${onlyNew ? ' (new)' : ''}.xlsx"`,
          'Cache-Control': 'no-store',
        },
      })
    }
    return NextResponse.json(await withDbRetry(() => cartonListCheck(db)), { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    return fail(err, 'GET /api/carton-lists')
  }
}

export async function POST(req: Request) {
  try {
    const u = await requirePermission('cartons.lists')
    const form = await req.formData()
    const file = form.get('file')
    if (!(file instanceof File)) return NextResponse.json({ error: 'Choose the Excel file from Relaxo.' }, { status: 400 })
    if (file.size > MAX_BYTES) return NextResponse.json({ error: 'The file is too big (over 15 MB).' }, { status: 400 })
    const read = readCartonList(await sheetsFromFile(file.name, new Uint8Array(await file.arrayBuffer())))
    const summary = {
      boxes: read.links.length, cartons: read.cartons, repeats: read.repeats,
      problems: read.problems.slice(0, MAX_PROBLEMS), problemCount: read.problems.length,
    }
    if (form.get('save') !== '1') return NextResponse.json({ read: summary, saved: null })
    const saved = await saveCartonList(db, { id: u.id, name: u.name }, file.name, read)
    return NextResponse.json({ read: summary, saved })
  } catch (err) {
    return fail(err, 'POST /api/carton-lists')
  }
}
