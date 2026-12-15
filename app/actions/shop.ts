'use server'

// Retailer shop (owner, 21 Nov 2026): sign in with phone + PIN, place orders that wait for staff
// ("to_confirm"), see own orders. Queries per action are noted.

import { revalidatePath } from 'next/cache'
import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { placeShopOrderFor, type ShopLine } from '@/lib/shop/place-order'
import {
  PIN_LOCK_MINUTES, PIN_MAX_TRIES, clearShopSession, getShopSession, normalizeShopPhone, setShopSession, verifyPin,
} from '@/lib/shop/auth'
import { finishPinAttempt, isAttempt, reservePinAttempt } from '@/lib/shop/pin-attempts'

/**
 * Sign in. An attempt is reserved before the PIN is checked, so guesses sent all at once cannot get past the
 * 5-try lockout (lib/shop/pin-attempts.ts, audit SEC-02). 2 statements; same message for any failure.
 */
export async function shopSignIn(phoneInput: string, pin: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const phone = normalizeShopPhone(phoneInput)
  const generic = { ok: false as const, message: 'Phone number or PIN is not right.' }
  if (!phone || !/^\d{4,6}$/.test(pin)) return generic
  const a = await reservePinAttempt(db, phone, PIN_MAX_TRIES, PIN_LOCK_MINUTES)
  if (!isAttempt(a)) {
    return a.locked
      ? { ok: false, message: `Too many wrong PINs. Try again in ${a.minutes} minute${a.minutes === 1 ? '' : 's'}, or ask the shop for a new PIN.` }
      : generic
  }
  const ok = await verifyPin(pin, a.shopPinHash)
  const { lockedNow } = await finishPinAttempt(db, a, ok, PIN_MAX_TRIES, PIN_LOCK_MINUTES)
  if (!ok) return lockedNow ? { ok: false, message: `Too many wrong PINs. Sign-in is locked for ${PIN_LOCK_MINUTES} minutes.` } : generic
  await setShopSession(a.id, a.partyName, a.shopPinSetAt ? new Date(a.shopPinSetAt) : null)
  return { ok: true }
}

export async function shopSignOut(): Promise<void> {
  await clearShopSession()
}

/** Place an order (see lib/shop/place-order.ts): 1 transaction, 5 statements. */
export async function placeShopOrder(input: { lines: ShopLine[]; notes?: string }): Promise<{ orderNumber: string; pairs: number }> {
  const s = await getShopSession()
  if (!s) throw new Error('Please sign in again.')
  const r = await placeShopOrderFor(db, s, input)
  revalidatePath('/orders/admin')
  revalidatePath('/orders')
  return { orderNumber: r.orderNumber, pairs: r.pairs }
}

export interface MyShopOrder { orderNumber: string; status: string; orderedAt: string; lines: number; pairs: number }

/** The signed-in retailer's last 30 shop orders. 1 query. */
export async function getMyShopOrders(): Promise<MyShopOrder[]> {
  const s = await getShopSession()
  if (!s) throw new Error('Please sign in again.')
  const r = await db.execute<{ orderNumber: string; status: string; orderedAt: string; lines: number; pairs: number }>(sql`
    SELECT o."orderNumber", o.status, o."orderedAt", count(i.id)::int AS lines, coalesce(sum(i."quantityOrdered"), 0)::int AS pairs
    FROM orders o LEFT JOIN order_items i ON i."orderId" = o.id
    WHERE o."retailerId" = ${s.retailerId} AND o.source = 'retailer'
    GROUP BY o.id ORDER BY o."orderedAt" DESC LIMIT 30`)
  return r.rows.map((x) => ({ ...x, orderedAt: new Date(x.orderedAt).toISOString() }))
}
