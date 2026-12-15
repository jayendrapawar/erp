// The QR popup's reads (owner, 15 Dec 2026): lib/settings/messages.ts whatsappLinked + loadWhatsAppLink.
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { loadWhatsAppLink, requestLink, saveStatus, shouldAskForQr, whatsappLinked } from '../../lib/settings/messages'

describe('WhatsApp QR popup (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  before(async () => {
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-admin','Admin','a@test.local','admin')`)
  })
  after(async () => { await h?.close() })

  test('never reported: not linked, a QR may be asked for', async () => {
    assert.equal(await whatsappLinked(h.db), false)
    const l = await loadWhatsAppLink(h.db)
    assert.equal(l.status, null)
    assert.equal(shouldAskForQr(null), true)
  })

  test('logged out → link asked → QR on show → connected', async () => {
    await saveStatus(h.db, { state: 'logged_out' })
    assert.equal(await whatsappLinked(h.db), false)
    const at = await requestLink(h.db, { id: 'u-admin', name: 'Admin' })
    let l = await loadWhatsAppLink(h.db)
    assert.equal(l.linkRequestedAt, at)
    assert.equal(shouldAskForQr(l.status?.state), true)

    await saveStatus(h.db, { state: 'linking', qr: '2@abc,def,ghi', linkRequestedAt: at })
    l = await loadWhatsAppLink(h.db)
    assert.deepEqual([l.status?.state, l.status?.qr, l.status?.linkRequestedAt], ['linking', '2@abc,def,ghi', at])
    assert.equal(shouldAskForQr(l.status?.state), false, 'a QR on show is not replaced')
    assert.ok(l.status?.at, 'when the PC said it')

    await saveStatus(h.db, { state: 'connected', phone: '919662581704', qr: 'ignored' })
    assert.equal(await whatsappLinked(h.db), true)
    l = await loadWhatsAppLink(h.db)
    assert.deepEqual([l.status?.state, l.status?.phone, l.status?.qr], ['connected', '919662581704', ''])
    assert.equal(shouldAskForQr(l.status?.state), false, 'a connected WhatsApp is never logged out from the popup')
  })
})
