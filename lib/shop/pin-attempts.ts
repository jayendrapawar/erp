// Shop PIN attempts that cannot be raced (audit SEC-02, 15 Dec 2026). Server only.
//
// Before: the sign-in read the wrong-PIN count, checked the PIN, then wrote count + 1. Many guesses sent
// at the same moment all read the same count and all passed the "locked?" check, so the 5-try lockout
// could be skipped by guessing in bursts (a 4-digit PIN has 10,000 values).
//
// Now an attempt is RESERVED before the PIN is checked, in one atomic UPDATE: it only succeeds while
// the shop is not locked and fewer than PIN_MAX_TRIES attempts are open or failed. At most
// PIN_MAX_TRIES guesses can ever be checked per lock period, however many arrive at once.
//   right PIN  → count back to 0
//   wrong PIN  → the attempt that used the last try locks the shop for PIN_LOCK_MINUTES (count back to 0)
// Statements: sign-in 2 (reserve + reset); wrong PIN 1, or 2 on the last try; refused 2.

import { sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'

export type PinAttempt = { id: string; partyName: string; shopPinHash: string; shopPinSetAt: string | null; attempt: number }
export type Refusal = { locked: true; minutes: number } | { locked: false }

/** Reserve one attempt for this phone, or say why not. */
export async function reservePinAttempt(db: DbOrTx, phone: string, maxTries: number, lockMinutes: number): Promise<PinAttempt | Refusal> {
  const [row] = (await db.execute<PinAttempt>(sql`
    UPDATE retailers SET "shopFailedPins" = "shopFailedPins" + 1
    WHERE "shopPhone" = ${phone} AND "shopEnabled" AND "shopPinHash" IS NOT NULL
      AND ("shopLockedUntil" IS NULL OR "shopLockedUntil" <= now())
      AND "shopFailedPins" < ${maxTries}
    RETURNING id, "partyName", "shopPinHash", "shopPinSetAt", "shopFailedPins" AS attempt`)).rows
  if (row) return row
  // Not reserved: unknown phone, shop off, locked — or every try is in use. In the last case (also
  // after a crash between reserve and finish) lock now, so the count can never stay stuck.
  const [s] = (await db.execute<{ minutes: number | null }>(sql`
    UPDATE retailers SET
      "shopLockedUntil" = CASE WHEN ("shopLockedUntil" IS NULL OR "shopLockedUntil" <= now()) AND "shopFailedPins" >= ${maxTries}
                               THEN now() + make_interval(mins => ${lockMinutes}) ELSE "shopLockedUntil" END,
      "shopFailedPins" = CASE WHEN ("shopLockedUntil" IS NULL OR "shopLockedUntil" <= now()) AND "shopFailedPins" >= ${maxTries}
                              THEN 0 ELSE "shopFailedPins" END
    WHERE "shopPhone" = ${phone} AND "shopEnabled" AND "shopPinHash" IS NOT NULL
    RETURNING CASE WHEN "shopLockedUntil" > now() THEN ceil(extract(epoch FROM "shopLockedUntil" - now()) / 60)::int END AS minutes`)).rows
  return s?.minutes ? { locked: true, minutes: s.minutes } : { locked: false }
}

/** After the PIN was checked: reset on success; lock when this attempt used the last try. */
export async function finishPinAttempt(db: DbOrTx, a: PinAttempt, ok: boolean, maxTries: number, lockMinutes: number): Promise<{ lockedNow: boolean }> {
  if (ok) {
    await db.execute(sql`UPDATE retailers SET "shopFailedPins" = 0, "shopLockedUntil" = NULL WHERE id = ${a.id}`)
    return { lockedNow: false }
  }
  if (a.attempt < maxTries) return { lockedNow: false }
  await db.execute(sql`UPDATE retailers SET "shopFailedPins" = 0, "shopLockedUntil" = now() + make_interval(mins => ${lockMinutes}) WHERE id = ${a.id}`)
  return { lockedNow: true }
}

export function isAttempt(x: PinAttempt | Refusal): x is PinAttempt {
  return 'shopPinHash' in x
}
