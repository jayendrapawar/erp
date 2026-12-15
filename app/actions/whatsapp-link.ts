'use server'

// The QR popup shown wherever the office PC's WhatsApp sends (owner, 15 Dec 2026): bills ("Send from
// office WhatsApp") and Stock photos ("Send now"). components/whatsapp-link-popup.tsx.
//   getWhatsAppLinkAction    the PC's state + QR (1 query; the popup asks every 5 s, ≤ 3 min, while open)
//   startWhatsAppLinkAction  ask the PC for a new QR when WhatsApp is logged out / the QR expired
//                            (1 read + 1 transaction + wake email). Refused while connected: only an
//                            admin's "Link again" in Master → Settings may log a working WhatsApp out.

import { after } from 'next/server'
import { db } from '@/lib/db'
import { AuthError, requireAnyRole } from '@/lib/authz'
import { wakeWhatsAppSender } from '@/lib/payments/whatsapp'
import { loadWhatsAppLink, requestLink, shouldAskForQr, type WhatsAppLink } from '@/lib/settings/messages'

/** The people who can send through the office PC (bills: biller, admin, accountant; stock photos: admin). */
const SENDERS = ['admin', 'accountant', 'biller'] as const

export async function getWhatsAppLinkAction(): Promise<WhatsAppLink> {
  await requireAnyRole(...SENDERS)
  return loadWhatsAppLink(db)
}

export async function startWhatsAppLinkAction(): Promise<({ ok: true } & WhatsAppLink) | { ok: false; error: string }> {
  const u = await requireAnyRole(...SENDERS)
  try {
    const now = await loadWhatsAppLink(db)
    if (!now.on) return { ok: false, error: 'The office PC WhatsApp is not set up on this site.' }
    // Connected, or a QR already on show: nothing to ask (never log out a working WhatsApp from here).
    if (!shouldAskForQr(now.status?.state)) return { ok: true, ...now }
    const requestedAt = await requestLink(db, { id: u.id, name: u.name })
    after(() => wakeWhatsAppSender(db))
    return { ok: true, ...now, linkRequestedAt: requestedAt }
  } catch (e) {
    if (e instanceof AuthError) throw e
    console.error('[whatsapp] start link', e)
    return { ok: false, error: 'Could not ask the office PC for a QR. Try again.' }
  }
}
