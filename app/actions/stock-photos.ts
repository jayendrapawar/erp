'use server'

// WhatsApp stock photos (owner, 15 Dec 2026; docs/architecture/stock-photos.md).
//
//   getStockPhotos          the list for the tick menu: 2 queries in parallel (+ 1 for an admin's
//                           office-PC panel). The ticks filter in the browser, with no more queries.
//   savePhotoSettingsAction office PC: groups, every N days, new arrivals, photos a day. 1 transaction.
//   sendPhotosNowAction     office PC: send these ticks to the groups now. 1 transaction.
//   cancelPhotosNowAction   take that back while it is waiting. 1 transaction.
//   getPhotoPanelAction     just the office-PC status (waiting / sending / last sent): 1 small query, for
//                           the screen to refresh while a "Send now" is on its way.
// A change wakes the office PC by email after the answer (next/server after), so nothing polls.
// Problems come back as { ok: false, error }: production builds hide a thrown error's text.

import { after } from 'next/server'
import { db, withDbRetry } from '@/lib/db'
import { AuthError, requirePermission } from '@/lib/authz'
import { hasPermission } from '@/lib/permissions'
import { wakeWhatsAppSender, whatsappEnabled } from '@/lib/payments/whatsapp'
import { buildStockPhotoList } from '@/lib/stock-photos/list'
import { cancelPhotoRequest, loadPhotoPanel, requestPhotoSend, savePhotoSettings, type PhotoPanel, type PhotoRequest, type PhotoSettings } from '@/lib/stock-photos/settings'
import type { PhotoPicks, StockPhotoItem } from '@/lib/stock-photos/model'
import { PRODUCTION_DB_ENDPOINT } from '@/lib/dev-login'

/** The office PC reads only the LIVE site; on the test site nothing pressed here reaches WhatsApp. */
const isLiveDb = () => (process.env.DATABASE_URL ?? '').includes(PRODUCTION_DB_ENDPOINT)

type Result<T> = ({ ok: true } & T) | { ok: false; error: string }

function failure(e: unknown, fallback: string): { ok: false; error: string } {
  if (e instanceof AuthError) throw e
  if (e instanceof Error && e.message && !/database|connect|timeout|ECONN|relation|column/i.test(e.message)) return { ok: false, error: e.message }
  console.error(fallback, e)
  return { ok: false, error: fallback }
}

export interface StockPhotosData {
  items: StockPhotoItem[]
  /** Only for an admin, and only when the office PC's WhatsApp is set up (WHATSAPP_SENDER_TOKEN). */
  panel: PhotoPanel | null
}

export async function getStockPhotos(): Promise<Result<StockPhotosData>> {
  const u = await requirePermission('stockphotos.share')
  try {
    const withPanel = hasPermission(u.roles, 'stockphotos.groups') && whatsappEnabled()
    const [items, panel] = await withDbRetry(() => Promise.all([buildStockPhotoList(db), withPanel ? loadPhotoPanel(db) : Promise.resolve(null)]))
    return { ok: true, items, panel: panel && { ...panel, live: isLiveDb() } }
  } catch (e) {
    return failure(e, 'Could not load the stock photos. Check the connection and try again.')
  }
}

export async function savePhotoSettingsAction(input: PhotoSettings): Promise<Result<{ settings: PhotoSettings }>> {
  const u = await requirePermission('stockphotos.groups')
  try {
    const settings = await savePhotoSettings(db, { id: u.id, name: u.name }, input)
    after(() => wakeWhatsAppSender(db))
    return { ok: true, settings }
  } catch (e) {
    return failure(e, 'Not saved. Try again.')
  }
}

export async function sendPhotosNowAction(picks: PhotoPicks): Promise<Result<{ request: PhotoRequest }>> {
  const u = await requirePermission('stockphotos.groups')
  try {
    if (!whatsappEnabled()) return { ok: false, error: 'The office PC WhatsApp is not set up on this site.' }
    const request = await requestPhotoSend(db, { id: u.id, name: u.name }, picks)
    after(() => wakeWhatsAppSender(db))
    return { ok: true, request }
  } catch (e) {
    return failure(e, 'Not sent to the office PC. Try again.')
  }
}

export async function cancelPhotosNowAction(): Promise<Result<object>> {
  const u = await requirePermission('stockphotos.groups')
  try {
    await cancelPhotoRequest(db, { id: u.id, name: u.name })
    return { ok: true }
  } catch (e) {
    return failure(e, 'Not taken back. Try again.')
  }
}

export async function getPhotoPanelAction(): Promise<Result<{ panel: PhotoPanel | null }>> {
  await requirePermission('stockphotos.groups')
  try {
    if (!whatsappEnabled()) return { ok: true, panel: null }
    const panel = await withDbRetry(() => loadPhotoPanel(db))
    return { ok: true, panel: { ...panel, live: isLiveDb() } }
  } catch (e) {
    return failure(e, 'Could not check the office PC. Check the connection.')
  }
}
