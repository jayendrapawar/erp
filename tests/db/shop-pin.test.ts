// Shop PIN lockout cannot be raced (audit SEC-02, 15 Dec 2026): lib/shop/pin-attempts.ts.

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { hashPin, verifyPin, PIN_LOCK_MINUTES, PIN_MAX_TRIES } from '../../lib/shop/auth'
import { finishPinAttempt, isAttempt, reservePinAttempt } from '../../lib/shop/pin-attempts'

describe('shop PIN attempts (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  let n = 0
  const row = async (phone: string) => (await h.db.execute<{ fails: number; locked: boolean }>(sql`
    SELECT "shopFailedPins" AS fails, coalesce("shopLockedUntil" > now(), false) AS locked FROM retailers WHERE "shopPhone" = ${phone}`)).rows[0]
  const shop = async () => {
    const phone = `98765${String(++n).padStart(5, '0')}`
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName", "shopPhone", "shopPinHash", "shopEnabled", "shopPinSetAt")
      VALUES (${`PIN${n}`}, ${`Pin Shop ${n}`}, ${phone}, ${await hashPin('4321')}, true, now())`)
    return phone
  }
  /** One sign-in as the action does it. */
  const signIn = async (phone: string, pin: string) => {
    const a = await reservePinAttempt(h.db, phone, PIN_MAX_TRIES, PIN_LOCK_MINUTES)
    if (!isAttempt(a)) return a.locked ? 'locked' : 'refused'
    const ok = await verifyPin(pin, a.shopPinHash)
    const { lockedNow } = await finishPinAttempt(h.db, a, ok, PIN_MAX_TRIES, PIN_LOCK_MINUTES)
    return ok ? 'ok' : lockedNow ? 'wrong+locked' : 'wrong'
  }

  before(async () => { h = await createHarness() })
  after(async () => { await h?.close() })

  test('20 wrong PINs sent at the same moment: only 5 are ever checked, then the shop is locked', async () => {
    const phone = await shop()
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => signIn(phone, String(1000 + i))))
    const checked = results.filter((r) => r.startsWith('wrong')).length
    assert.equal(checked, PIN_MAX_TRIES, `checked ${checked}: ${results.join(',')}`)
    assert.equal(results.filter((r) => r === 'wrong+locked').length, 1)
    assert.deepEqual(await row(phone), { fails: 0, locked: true })
    // Even the right PIN waits for the lock to end.
    assert.equal(await signIn(phone, '4321'), 'locked')
  })

  test('the right PIN signs in and clears earlier wrong tries', async () => {
    const phone = await shop()
    assert.equal(await signIn(phone, '1111'), 'wrong')
    assert.equal(await signIn(phone, '2222'), 'wrong')
    assert.equal((await row(phone)).fails, 2)
    assert.equal(await signIn(phone, '4321'), 'ok')
    assert.deepEqual(await row(phone), { fails: 0, locked: false })
  })

  test('5 wrong in a row lock it; after the lock ends there are 5 tries again', async () => {
    const phone = await shop()
    for (let i = 0; i < PIN_MAX_TRIES - 1; i++) assert.equal(await signIn(phone, '0000'), 'wrong')
    assert.equal(await signIn(phone, '0000'), 'wrong+locked')
    await h.db.execute(sql`UPDATE retailers SET "shopLockedUntil" = now() - interval '1 second' WHERE "shopPhone" = ${phone}`)
    assert.equal(await signIn(phone, '4321'), 'ok')
  })

  test('a count left at the limit without a lock (crash mid sign-in) locks instead of blocking forever', async () => {
    const phone = await shop()
    await h.db.execute(sql`UPDATE retailers SET "shopFailedPins" = ${PIN_MAX_TRIES}, "shopLockedUntil" = NULL WHERE "shopPhone" = ${phone}`)
    assert.equal(await signIn(phone, '4321'), 'locked')
    assert.deepEqual(await row(phone), { fails: 0, locked: true })
  })

  test('unknown phone and a shop that is switched off get the plain message', async () => {
    assert.equal(await signIn('9000000000', '4321'), 'refused')
    const phone = await shop()
    await h.db.execute(sql`UPDATE retailers SET "shopEnabled" = false WHERE "shopPhone" = ${phone}`)
    assert.equal(await signIn(phone, '4321'), 'refused')
  })
})
