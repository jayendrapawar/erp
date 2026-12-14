import { NextResponse } from 'next/server'
import { AuthError, requirePermission } from '@/lib/authz'
import { db } from '@/lib/db'
import { applyCartonFixes, CartonListError, removeCartonList } from '@/lib/inventory/carton-lists'

export const runtime = 'nodejs'

// POST /api/carton-lists/fix  { action: 'apply' }                    post every fix the check shows (1 transaction)
//                             { action: 'remove', cartonKey: string }  reverse one carton's fixes and forget its list
// Admin only (owner, 14 Dec 2026).

export async function POST(req: Request) {
  try {
    const u = await requirePermission('cartons.lists.fix')
    const body = (await req.json().catch(() => ({}))) as { action?: string; cartonKey?: unknown }
    const actor = { id: u.id, name: u.name }
    if (body.action === 'apply') return NextResponse.json(await applyCartonFixes(db, actor))
    if (body.action === 'remove' && typeof body.cartonKey === 'string' && body.cartonKey) {
      return NextResponse.json(await removeCartonList(db, actor, body.cartonKey))
    }
    return NextResponse.json({ error: 'Unknown action.' }, { status: 400 })
  } catch (err) {
    if (err instanceof AuthError) return NextResponse.json({ error: err.message }, { status: err.code === 'UNAUTHENTICATED' ? 401 : 403 })
    if (err instanceof CartonListError) return NextResponse.json({ error: err.message }, { status: 400 })
    console.error('[POST /api/carton-lists/fix]', err)
    const detail = process.env.NODE_ENV === 'development' && err instanceof Error ? ` (${err.message})` : ''
    return NextResponse.json({ error: `Could not save the fixes.${detail}` }, { status: 500 })
  }
}
