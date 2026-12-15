// Shayona WhatsApp sender — runs on the office PC (owner, 10 Dec 2026).
//
// Sends the app's WhatsApp receipts and bills (PDF, 14 Dec 2026) from the shop's WhatsApp, as a linked device (QR scanned once,
// the way the old ERP sends bills). The app itself never talks to WhatsApp; see
// lib/payments/whatsapp.ts, lib/settings/messages.ts and app/api/whatsapp/*.
//
//   When to look:  a "wake" email in the shop's Gmail (IMAP IDLE: arrives within seconds of a Collect
//                  or a change in Master → Settings), at start, and at the start of sending hours.
//                  Never on a timer, so the database (Neon) can sleep. Only while Gmail cannot be
//                  reached: once an hour in sending hours.
//   What to send:  GET  /api/whatsapp/outbox  → messages [{ id, to, text, bill? }] (to = 10 digits or 'self')
//                  GET  /api/whatsapp/bill?id=<id> → the PDF of a bill message (sent with text as caption)
//                                               + config (hours, daily limit, Link again, Gmail changed)
//   What happened: POST /api/whatsapp/outbox  { id, result: sent | retry | failed, error, sentTo }
//   Which Gmail:   GET  /api/whatsapp/config  — the app's bill-email Gmail (at start / when it changed)
//   Its state:     POST /api/whatsapp/status  — connected / linking + QR / logged out, only on a change
//   Link again:    an admin presses it in Master → Settings: this program logs WhatsApp out and shows
//                  a new QR there (and here) for 3 minutes.
//   Gently:        one message every 20–40 s, only in sending hours (India time), at most the daily
//                  limit — WhatsApp bans numbers that behave like bulk senders.
//   Never twice:   sent.json remembers what went out, in case the app could not be told.
//   Stock photos:  the outbox also says when photos are due for the retailers' WhatsApp groups
//                  (lib/stock-photos; Inventory → Stock photos): GET /api/whatsapp/stock-photos?id=
//                  gives the list, each photo gets its strip drawn here (sharp), goes to every chosen
//                  group 4–8 s apart within the photos-a-day limit, and POST /api/whatsapp/stock-photos
//                  says it is done. Runs beside the receipts (they never wait behind photos). Besides
//                  the start of sending hours it looks once more at 15:00 for new arrivals.
//   Groups:        the groups this number is in go to the app with the "connected" status, so an admin
//                  can choose them.
//
// Setup and everyday use: README.md in this folder.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import makeWASocket, { Browsers, DisconnectReason, fetchLatestBaileysVersion, jidNormalizedUser, useMultiFileAuthState as loadAuthState } from 'baileys'
import { ImapFlow } from 'imapflow'
import pino from 'pino'
import QRCode from 'qrcode'
import sharp from 'sharp'
import qrTerminal from 'qrcode-terminal'

const DIR = path.dirname(fileURLToPath(import.meta.url))
const file = (name) => path.join(DIR, name)
if (fs.existsSync(file('.env'))) process.loadEnvFile(file('.env'))

const WAKE_SUBJECT = 'Shayona WhatsApp sender: new messages' // = lib/payments/whatsapp.ts
const LINK_FOR_MS = 3 * 60_000
const GAP_MIN = 20_000
const GAP_MAX = 40_000
const once = process.argv.includes('--once') // send what is waiting now, then stop (for testing)

// ── log ───────────────────────────────────────────────────────────────────────
const logFile = file('sender.log')
function log(...a) {
  const line = `${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}  ${a.join(' ')}`
  console.log(line)
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2_000_000) fs.renameSync(logFile, file('sender.old.log'))
    fs.appendFileSync(logFile, line + '\n')
  } catch { /* a log problem never stops sending */ }
}

const appUrl = (process.env.APP_URL ?? '').replace(/\/+$/, '')
const token = process.env.SENDER_TOKEN ?? ''
if (!appUrl || !token) {
  log('Missing APP_URL or SENDER_TOKEN in tools/whatsapp-sender/.env — see README.md.')
  process.exit(1)
}

// ── what this PC remembers (state.json: settings from the app, the Gmail, Link again handled) ──
const stateFile = file('state.json')
const state = {
  sendFrom: Number(process.env.SEND_FROM ?? 9),
  sendTo: Number(process.env.SEND_TO ?? 21),
  dailyLimit: Number(process.env.DAILY_LIMIT ?? 300),
  /** The Gmail to watch: from the app (Master → Settings); .env is only the first-run fallback. */
  gmail: process.env.GMAIL_USER ? { user: process.env.GMAIL_USER, password: (process.env.GMAIL_APP_PASSWORD ?? '').replace(/\s+/g, ''), gmailAt: '' } : null,
  /** The last Link again this PC acted on. */
  linkHandledAt: '',
  /** When a QR was last scanned here (ISO): a Link again asked before that is already done. */
  linkedAt: '',
  /** Stock photos: the run in progress ({ id, done: ['<key>@<group>'] }) and photos sent today. */
  photoRun: null,
  photoDay: { day: '', count: 0 },
}
try { Object.assign(state, JSON.parse(fs.readFileSync(stateFile, 'utf8'))) } catch { /* first run */ }
// For a test run, SEND_FROM / SEND_TO in the environment win over what the app said.
const hoursOverride = process.env.SEND_FROM !== undefined && process.env.SEND_TO !== undefined
  ? { sendFrom: Number(process.env.SEND_FROM), sendTo: Number(process.env.SEND_TO) } : null
const saveState = () => { try { fs.writeFileSync(stateFile, JSON.stringify(state)) } catch (e) { log('Could not save state.json:', e.message) } }
const hours = () => hoursOverride ?? state

// ── one copy only (two copies would send everything twice) ──────────────────────
const lockFile = file('sender.lock')
try {
  const pid = Number(fs.readFileSync(lockFile, 'utf8'))
  if (pid && pid !== process.pid) {
    try { process.kill(pid, 0); log(`Already running (process ${pid}). This copy stops.`); process.exit(0) } catch { /* old lock: that process is gone */ }
  }
} catch { /* no lock yet */ }
fs.writeFileSync(lockFile, String(process.pid))
const unlock = () => { try { if (fs.readFileSync(lockFile, 'utf8') === String(process.pid)) fs.unlinkSync(lockFile) } catch { /* gone */ } }
process.on('exit', unlock)
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(sig, () => { log('Stopped.'); process.exit(0) })

// ── India time ──────────────────────────────────────────────────────────────────
const ist = (ms = Date.now()) => new Date(ms + 5.5 * 3600_000) // read with getUTC*
const istDay = () => ist().toISOString().slice(0, 10)
const inHours = () => { const h = ist().getUTCHours(); return h >= hours().sendFrom && h < hours().sendTo }
/** Milliseconds until the next hh:00 India time (default: the start of sending hours). */
function msUntilOpen(hour = hours().sendFrom) {
  const now = ist()
  const open = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, 0, 30))
  if (open <= now) open.setUTCDate(open.getUTCDate() + 1)
  return open - now
}

// ── what already went (never send twice) ────────────────────────────────────────
const sentFile = file('sent.json')
let sent = { day: istDay(), today: 0, ids: [] }
try { sent = { ...sent, ...JSON.parse(fs.readFileSync(sentFile, 'utf8')) } } catch { /* first run */ }
function markSent(id) {
  if (sent.day !== istDay()) { sent.day = istDay(); sent.today = 0 }
  sent.today++
  sent.ids = [...sent.ids, id].slice(-2000)
  fs.writeFileSync(sentFile, JSON.stringify(sent))
}
const sentToday = () => (sent.day === istDay() ? sent.today : 0)

// ── the app ───────────────────────────────────────────────────────────────────
async function app(method, route, body) {
  const res = await fetch(`${appUrl}/api/whatsapp/${route}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw new Error(`App answered ${res.status}${res.status === 401 ? ' (SENDER_TOKEN does not match the app)' : res.status === 404 ? ' (WhatsApp is off in the app)' : ''}`)
  return res.json()
}
/** A bill message's PDF. A bill cancelled since it was queued answers 410/404: that one is given up. */
async function billPdf(id) {
  const res = await fetch(`${appUrl}/api/whatsapp/bill?id=${id}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60_000) })
  if (res.status === 404 || res.status === 410) {
    const why = await res.json().catch(() => ({}))
    return { gone: why.error || 'This bill can no longer be sent.' }
  }
  if (!res.ok) throw new Error(`App answered ${res.status} for the bill PDF`)
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? `Bill-${id}.pdf`
  return { pdf: Buffer.from(await res.arrayBuffer()), name }
}
async function report(id, result, extra = {}) {
  try { await app('POST', 'outbox', { id, result, ...extra }) } catch (e) { log(`Could not tell the app about message ${id}: ${e.message}`) }
}

/** Tell the app what WhatsApp is doing — only when it changed (each report is a database write). */
let lastStatus = ''
async function postStatus(s) {
  const body = { phone: '', qr: '', linkRequestedAt: state.linkHandledAt, ...s }
  const key = JSON.stringify(body)
  if (key === lastStatus) return
  lastStatus = key
  try { await app('POST', 'status', body) } catch (e) { lastStatus = ''; log('Could not tell the app the WhatsApp status:', e.message) }
}

// ── WhatsApp ────────────────────────────────────────────────────────────────────
let sock = null
let connected = false
let ownJid = ''
/** The WhatsApp groups this number is in ([{ id, name }]), sent to the app with "connected". */
let myGroups = []
const connectedStatus = () => ({ state: 'connected', phone: ownJid.split('@')[0], groups: myGroups })
/** Last group list read (ms): WhatsApp answers rate-overlimit when it is asked too often. */
let groupsReadAt = 0
async function loadGroups(s) {
  groupsReadAt = Date.now()
  try {
    const all = await s.groupFetchAllParticipating()
    myGroups = Object.values(all ?? {}).map((g) => ({ id: g.id, name: g.subject || g.id }))
      .sort((a, b) => a.name.localeCompare(b.name)).slice(0, 300)
  } catch (e) { log('Could not read the WhatsApp groups:', e.message) }
}
/** Linking: showing QRs until this time (0 = not linking). */
let linkUntil = 0
/** No socket on purpose (logged out / QR not scanned): wait for Link again. */
let idle = false
const quiet = pino({ level: 'silent' })
const authDir = file('auth')
const hasLogin = () => fs.existsSync(path.join(authDir, 'creds.json')) && Boolean(JSON.parse(fs.readFileSync(path.join(authDir, 'creds.json'), 'utf8')).me)

function forgetLogin() {
  try { fs.rmSync(authDir, { recursive: true, force: true }) } catch (e) { log('Could not delete the old login:', e.message) }
}

async function connectWhatsApp() {
  idle = false
  if (!hasLogin() && !linkUntil) linkUntil = Date.now() + LINK_FOR_MS // first run: show a QR
  const { state: auth, saveCreds } = await loadAuthState(authDir)
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }))
  const s = makeWASocket({
    auth,
    ...(version ? { version } : {}),
    logger: quiet,
    browser: Browsers.windows('Shayona sender'),
    markOnlineOnConnect: false, // the phone keeps getting notifications
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
  })
  sock = s
  s.ev.on('creds.update', saveCreds)
  // Added to (or removed from) a group: the app's list of groups follows. Group events come in bursts
  // (every subject or setting change of any group), so read the list again at most every 15 minutes.
  let groupsTimer = null
  const groupsChanged = () => {
    if (groupsTimer) return
    groupsTimer = setTimeout(async () => {
      groupsTimer = null
      if (s !== sock || !connected) return
      await loadGroups(s)
      await postStatus(connectedStatus())
    }, Math.max(60_000, groupsReadAt + 15 * 60_000 - Date.now()))
  }
  s.ev.on('groups.upsert', groupsChanged)
  s.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (s !== sock) return // an old socket
    if (qr) {
      if (!linkUntil || Date.now() > linkUntil) { expireLink(); return }
      log('Scan this QR on the shop phone: WhatsApp → Linked devices → Link a device. It is also in Master → Settings and qr.png.')
      qrTerminal.generate(qr, { small: true })
      await QRCode.toFile(file('qr.png'), qr, { width: 400 }).catch(() => {})
      await postStatus({ state: 'linking', qr })
    }
    if (connection === 'open') {
      connected = true
      if (linkUntil) { state.linkedAt = new Date().toISOString(); saveState() } // just scanned
      linkUntil = 0
      ownJid = jidNormalizedUser(s.user?.id)
      try { fs.unlinkSync(file('qr.png')) } catch { /* none */ }
      log(`WhatsApp connected as +${ownJid.split('@')[0]}.`)
      // A reconnect soon after the last read keeps the list it has (rate-overlimit otherwise).
      if (!myGroups.length || Date.now() - groupsReadAt > 15 * 60_000) await loadGroups(s)
      await postStatus(connectedStatus())
      drain('WhatsApp connected')
    }
    if (connection === 'close') {
      connected = false
      const code = lastDisconnect?.error?.output?.statusCode
      if (code === DisconnectReason.connectionReplaced) {
        log('Another copy of this sender took over the WhatsApp session. This copy stops.')
        process.exit(1)
      }
      if (code === DisconnectReason.loggedOut) {
        forgetLogin()
        if (linkUntil && Date.now() < linkUntil) {
          log('Logged out for Link again; showing a new QR.')
          setTimeout(() => connectWhatsApp().catch((e) => log('Reconnect failed:', e.message)), 1_000)
        } else {
          log('WhatsApp logged this PC out (removed from Linked devices). Press "Link WhatsApp" in Master → Settings to link it again.')
          idle = true
          await postStatus({ state: 'logged_out' })
        }
        return
      }
      if (idle) return
      // Just scanned (WhatsApp restarts the connection once after pairing): never cut that off.
      if (linkUntil && Date.now() > linkUntil && !hasLogin()) { expireLink(); return }
      log(`WhatsApp disconnected (${code ?? 'no code'}); reconnecting in 5 s.`)
      setTimeout(() => connectWhatsApp().catch((e) => log('Reconnect failed:', e.message)), 5_000)
    }
  })
}

/** Nobody scanned in time: stop showing QRs (each is a database write) until Link again. */
function expireLink() {
  if (idle) return
  idle = true
  linkUntil = 0
  try { sock?.end(undefined) } catch { /* closed */ }
  try { fs.unlinkSync(file('qr.png')) } catch { /* none */ }
  log('The QR was not scanned in time. Press "Link WhatsApp" in Master → Settings to try again.')
  postStatus({ state: 'link_expired' })
}

/** An admin pressed Link again: log out (if linked) and show a new QR for 3 minutes. */
async function startLink(requestedAt) {
  state.linkHandledAt = requestedAt
  saveState()
  linkUntil = Date.now() + LINK_FOR_MS
  log('Link again was pressed in the app.')
  if (connected && sock) {
    try { await sock.logout(); return } catch (e) { log('Logout failed:', e.message, '— starting a new link anyway.') }
  }
  try { sock?.end(undefined) } catch { /* closed */ }
  sock = null
  connected = false
  forgetLogin()
  await connectWhatsApp()
}

/** The chat for a message: the shop's own chat, or the party's number if it is on WhatsApp. */
async function chatFor(to) {
  if (to === 'self') return ownJid
  if (!/^[6-9]\d{9}$/.test(to)) return null
  const [r] = (await sock.onWhatsApp(`91${to}`)) ?? []
  return r?.exists ? r.jid : null
}

// ── settings from the app ───────────────────────────────────────────────────────
let morningTimer = null
async function applyConfig(c) {
  if (!c) return
  const changed = c.sendFrom !== state.sendFrom || c.sendTo !== state.sendTo || c.dailyLimit !== state.dailyLimit
  if (changed) {
    Object.assign(state, { sendFrom: c.sendFrom, sendTo: c.sendTo, dailyLimit: c.dailyLimit })
    saveState()
    log(`Settings from the app: ${c.sendFrom}:00–${c.sendTo}:00, at most ${c.dailyLimit} a day.`)
    scheduleMorning()
  }
  if (c.gmailAt && c.gmailAt !== state.gmail?.gmailAt) await loadGmail('the Gmail changed in the app')
  if (c.linkRequestedAt && c.linkRequestedAt !== state.linkHandledAt) {
    if (state.linkedAt && c.linkRequestedAt <= state.linkedAt) {
      // Asked before the last scan (e.g. pressed while this PC was off, then linked here): already done.
      state.linkHandledAt = c.linkRequestedAt
      saveState()
      if (connected) await postStatus(connectedStatus())
    } else {
      await startLink(c.linkRequestedAt)
    }
  }
}

/** The app's bill-email Gmail (Master → Settings); watch it from now on. */
async function loadGmail(why) {
  try {
    const { gmail } = await app('GET', 'config')
    if (!gmail) { log('The app has no Gmail set up (Master → Settings); keeping', state.gmail?.user ?? 'none'); return }
    const moved = gmail.user !== state.gmail?.user || gmail.password !== state.gmail?.password
    state.gmail = gmail
    saveState()
    if (moved) { log(`Gmail (${why}): now watching ${gmail.user}.`); restartGmail() }
  } catch (e) { log('Could not get the Gmail from the app:', e.message) }
}

// ── sending ─────────────────────────────────────────────────────────────────────
let draining = false
let again = false
/** The stock-photo run the last outbox call said is due (null = none). */
let photosDue = null
const pause = (ms) => new Promise((r) => setTimeout(r, ms))
const gap = () => GAP_MIN + Math.random() * (GAP_MAX - GAP_MIN)

/**
 * Ask the app what is waiting (and its settings), then send in sending hours. Only ever called by
 * an event (wake email, start, WhatsApp connected, start of sending hours), never by a timer.
 */
async function drain(why) {
  if (draining) { again = true; return }
  draining = true
  again = false
  let count = 0
  let lastBatch = ''
  try {
    for (;;) {
      const { messages, config, stockPhotos } = await app('GET', 'outbox')
      photosDue = stockPhotos ?? null
      if (!lastStatus && connected) await postStatus(connectedStatus()) // an earlier report was lost
      await applyConfig(config)
      if (!connected) { if (messages.length) log(`(${why}) ${messages.length} waiting; WhatsApp is not connected.`); break }
      if (!inHours()) {
        if (messages.length) log(`(${why}) ${messages.length} waiting; outside sending hours (${hours().sendFrom}:00–${hours().sendTo}:00), they go at ${hours().sendFrom}:00.`)
        break
      }
      const batch = messages.map((m) => m.id).join(',')
      if (!batch || batch === lastBatch) break // nothing left, or the app did not take our answers
      lastBatch = batch
      let stop = false
      for (const m of messages) {
        if (sent.ids.includes(m.id)) { await report(m.id, 'sent', { sentTo: 'sent earlier' }); continue }
        if (!connected || !inHours()) { stop = true; break }
        if (sentToday() >= state.dailyLimit) { log(`Daily limit of ${state.dailyLimit} reached; the rest go tomorrow.`); stop = true; break }
        if (count > 0) await pause(gap())
        try {
          const jid = await chatFor(m.to)
          if (!jid) {
            log(`Message ${m.id}: +91 ${m.to} is not on WhatsApp.`)
            await report(m.id, 'failed', { error: 'This number is not on WhatsApp.' })
            continue
          }
          if (m.bill) {
            const f = await billPdf(m.id)
            if (f.gone) { log(`Message ${m.id}: ${f.gone}`); await report(m.id, 'failed', { error: f.gone }); continue }
            await sock.sendMessage(jid, { document: f.pdf, mimetype: 'application/pdf', fileName: f.name, caption: m.text })
          } else {
            await sock.sendMessage(jid, { text: m.text })
          }
          markSent(m.id)
          count++
          log(`Message ${m.id} sent to ${m.to === 'self' ? "the shop's own chat (test)" : `+91 ${m.to}`}.`)
          await report(m.id, 'sent', { sentTo: jid.split('@')[0] })
        } catch (e) {
          log(`Message ${m.id} not sent: ${e.message}`)
          await report(m.id, 'retry', { error: String(e.message).slice(0, 200) })
          stop = true // WhatsApp trouble: stop for now; the next wake / start tries again
          break
        }
      }
      if (stop) { again = false; break }
    }
  } catch (e) {
    log(`(${why}) could not reach the app: ${e.message}`)
  } finally {
    draining = false
  }
  if (count) log(`(${why}) ${count} sent.`)
  if (again) return drain('more arrived')
  if (photosDue) {
    if (once) await runPhotos(photosDue)
    else runPhotos(photosDue).catch((e) => log('Stock photos:', e.message))
  }
  if (once) { log('Done (--once).'); process.exit(0) }
}

/** Start of sending hours every day: anything queued at night or while the PC was off. */
function scheduleMorning() {
  clearTimeout(morningTimer)
  morningTimer = setTimeout(() => { drain('start of sending hours'); scheduleMorning() }, msUntilOpen())
}

/** 15:00 every day: one more look, so new arrivals received in the day go out the same day. */
const AFTERNOON = 15
function scheduleAfternoon() {
  setTimeout(() => { drain('afternoon check'); scheduleAfternoon() }, msUntilOpen(AFTERNOON))
}

// ── stock photos to the WhatsApp groups ───────────────────────────────────────────
// A pause between photos so WhatsApp does not see a robot. Kept at 4–8 s on purpose (owner, 15 Dec
// 2026: rather slower than risk the number being flagged). The next card is drawn during the pause,
// so a photo costs ~pause + upload (was pause + download + draw + upload, ~7.5 s).
const PHOTO_GAP_MIN = 4_000
const PHOTO_GAP_MAX = 8_000
let photoRunning = false
const photosToday = () => (state.photoDay?.day === istDay() ? state.photoDay.count : 0)
function markPhoto(key) {
  if (state.photoDay?.day !== istDay()) state.photoDay = { day: istDay(), count: 0 }
  state.photoDay.count++
  state.photoRun.done.push(key)
  saveState()
}

const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
/** The photo with its strip, as the app laid it out (lib/stock-photos/model.ts cardLayout). */
async function drawCard(item) {
  const L = item.layout
  const res = await fetch(item.photo, { signal: AbortSignal.timeout(30_000) })
  if (!res.ok) { const e = new Error(`photo answered ${res.status}`); e.photoGone = true; throw e }
  const photo = await sharp(Buffer.from(await res.arrayBuffer()))
    .resize({ width: L.photo.w, height: L.photo.h, fit: 'contain', background: '#ffffff' })
    .flatten({ background: '#ffffff' }).toBuffer()
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${L.width}" height="${L.height}">`
    + L.boxes.map((b) => `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${b.r}" fill="${esc(b.color)}"/>`).join('')
    + L.texts.map((t) => `<text x="${t.x}" y="${t.y}" font-family="Segoe UI, Arial, sans-serif" font-size="${t.size}" font-weight="${t.bold ? 700 : 400}" fill="${esc(t.color)}" text-anchor="${t.anchor}">${esc(t.text)}</text>`).join('')
    + '</svg>'
  return sharp({ create: { width: L.width, height: L.height, channels: 3, background: '#ffffff' } })
    .composite([{ input: photo, left: L.photo.x, top: L.photo.y }, { input: Buffer.from(svg), left: 0, top: 0 }])
    .jpeg({ quality: 86 }).toBuffer()
}

/**
 * Send the run that is due: every photo to every chosen group, gently, up to the photos-a-day limit.
 * Automatic runs only in sending hours; a "Send now" goes whatever the time (owner, 15 Dec 2026).
 * Stopped part-way (limit, evening, WhatsApp trouble) it carries on at the next look with the same
 * run (state.json remembers each photo + group sent). Finished: tell the app.
 */
async function runPhotos(due) {
  const manual = due.kind === 'manual'
  const mayRun = () => manual || inHours()
  if (photoRunning || !connected || !mayRun()) return
  photoRunning = true
  let count = 0
  try {
    const res = await fetch(`${appUrl}/api/whatsapp/stock-photos?id=${encodeURIComponent(due.id)}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60_000) })
    if (res.status === 410) return // already done, or the "Send now" was taken back
    if (!res.ok) throw new Error(`App answered ${res.status} for the stock photos`)
    const run = await res.json()
    if (state.photoRun?.id !== run.id) { state.photoRun = { id: run.id, done: [] }; saveState() }
    const done = new Set(state.photoRun.done)
    const skipGroups = new Set()
    // Recipients are groups ("…@g.us") or people by mobile ("91…@s.whatsapp.net"): a person's chat is
    // looked up once per run (the shop's own number = its own chat).
    const chats = new Map()
    const chatOf = async (g) => {
      if (g.id.endsWith('@g.us')) return g.id
      if (!chats.has(g.id)) {
        const num = g.id.split('@')[0]
        let jid = null
        if (ownJid && ownJid.split('@')[0] === num) jid = ownJid
        else { const [r] = (await sock.onWhatsApp(num)) ?? []; jid = r?.exists ? r.jid : null }
        chats.set(g.id, jid)
      }
      return chats.get(g.id)
    }
    const left = () => run.items.reduce((n, i) => n + run.groups.filter((g) => !skipGroups.has(g.id) && !done.has(`${i.key}@${g.id}`)).length, 0)
    if (left()) log(`Stock photos (${run.kind}): ${run.items.length} photos to ${run.groups.map((g) => g.name).join(', ')}; ${left()} messages left.`)
    let stopped = false
    // Cards drawn one ahead: the next photo is downloaded + drawn while this one waits out its pause.
    const cards = new Map()
    const cardFor = (i) => {
      if (i >= run.items.length) return null
      if (!cards.has(i)) { const p = drawCard(run.items[i]); p.catch(() => {}); cards.set(i, p) }
      return cards.get(i)
    }
    const needs = (i) => run.groups.some((g) => !done.has(`${run.items[i].key}@${g.id}`) && !skipGroups.has(g.id))
    outer: for (const [idx, item] of run.items.entries()) {
      let card = null
      if (needs(idx)) { for (let j = idx + 1; j < run.items.length; j++) if (needs(j)) { cardFor(j); break } }
      for (const g of run.groups) {
        const k = `${item.key}@${g.id}`
        if (done.has(k) || skipGroups.has(g.id)) continue
        if (!connected || !mayRun()) { log('Stock photos: stopped (WhatsApp not connected or outside sending hours); carrying on at the next look.'); stopped = true; break outer }
        if (photosToday() >= run.perDay) { log(`Stock photos: ${run.perDay} photos sent today (the limit); the rest go tomorrow.`); stopped = true; break outer }
        try {
          card ??= await cardFor(idx)
        } catch (e) {
          log(`Stock photo ${item.key} left out: ${e.message}`)
          for (const x of run.groups) { const kk = `${item.key}@${x.id}`; if (!done.has(kk)) { done.add(kk); state.photoRun.done.push(kk) } }
          saveState()
          break
        }
        let chat
        try { chat = await chatOf(g) } catch (e) { log(`Stock photos: could not look up ${g.name} (${e.message}); trying again at the next look.`); stopped = true; break outer }
        if (!chat) { log(`Stock photos: ${g.name} is not on WhatsApp; skipping it for this run.`); skipGroups.add(g.id); continue }
        if (count > 0) await pause(PHOTO_GAP_MIN + Math.random() * (PHOTO_GAP_MAX - PHOTO_GAP_MIN))
        try {
          await sock.sendMessage(chat, { image: card, mimetype: 'image/jpeg' })
        } catch (e) {
          if (/not-authorized|forbidden|item-not-found|not.*participant/i.test(String(e.message))) {
            log(`Stock photos: this number cannot post in the group "${g.name}" (${e.message}); skipping that group for this run.`)
            skipGroups.add(g.id)
            continue
          }
          log(`Stock photos: not sent (${e.message}); trying again at the next look.`)
          stopped = true
          break outer
        }
        done.add(k)
        markPhoto(k)
        count++
      }
      cards.delete(idx)
    }
    if (!stopped) {
      const sent = run.items.map((i) => ({ key: i.key, sig: i.sig }))
      await fetch(`${appUrl}/api/whatsapp/stock-photos`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: run.id, sent }),
        signal: AbortSignal.timeout(60_000),
      }).then((r) => { if (!r.ok) throw new Error(`App answered ${r.status}`) })
      state.photoRun = null
      saveState()
      log(`Stock photos (${run.kind}) done: ${count} sent now${run.items.length === 0 ? ' (nothing new)' : ''}.`)
    } else if (count) log(`Stock photos: ${count} sent so far.`)
  } catch (e) {
    log('Stock photos:', e.message)
  } finally {
    photoRunning = false
  }
}

// ── Gmail: the wake email ───────────────────────────────────────────────────────
let imapUp = false
let imap = null
let lastHourly = 0

async function watchGmail() {
  const g = state.gmail
  if (!g?.user || !g.password) {
    log('No Gmail to watch yet (Master → Settings): checking once an hour in sending hours instead of on each receipt.')
    return
  }
  const client = new ImapFlow({
    host: 'imap.gmail.com', port: 993, secure: true, auth: { user: g.user, pass: g.password }, logger: false,
    // Re-issue IDLE every 5 minutes: after sleep or a dropped Wi-Fi a dead connection is noticed and reopened.
    maxIdleTime: 5 * 60_000,
  })
  imap = client
  // By subject only: after a Gmail change the wake comes from the new address to the old one.
  const check = async (why) => {
    try {
      const uids = await client.search({ subject: WAKE_SUBJECT }, { uid: true })
      if (uids && uids.length) {
        await client.messageDelete(uids, { uid: true })
        drain(why)
      }
    } catch (e) { log('Gmail check failed:', e.message) }
  }
  client.on('exists', () => check('wake email'))
  client.on('close', () => {
    if (imap !== client) return
    imapUp = false
    log('Gmail connection closed; reconnecting in 30 s.')
    setTimeout(() => { if (imap === client) watchGmail().catch(() => {}) }, 30_000)
  })
  client.on('error', (e) => log('Gmail error:', e.message))
  try {
    await client.connect()
    await client.mailboxOpen('INBOX')
    imapUp = true
    log(`Watching ${g.user} for new receipts.`)
    await check('wake emails while off')
  } catch (e) {
    // A wrong password: try again in 10 minutes (Google locks out fast retries). No internet: 30 s.
    const badLogin = Boolean(e.authenticationFailed)
    log(badLogin ? `Gmail refused the sign-in for ${g.user} — check the app password in Master → Settings. Trying again in 10 minutes.` : `Gmail not reachable (${e.message}); trying again in 30 s.`)
    client.removeAllListeners('close')
    try { await client.logout() } catch { /* closed */ }
    if (badLogin) setTimeout(() => loadGmail('retry after a refused sign-in').then(() => { if (imap === client) watchGmail() }).catch(() => {}), 600_000)
    else setTimeout(() => { if (imap === client) watchGmail().catch(() => {}) }, 30_000)
  }
}

function restartGmail() {
  const old = imap
  imap = null
  imapUp = false
  if (old) { old.removeAllListeners('close'); old.logout().catch(() => {}) }
  watchGmail().catch((e) => log('Gmail:', e.message))
}

/** Only while Gmail is down: once an hour in sending hours (each check can wake the database). */
setInterval(() => {
  if (once || imapUp || !inHours() || Date.now() - lastHourly < 3_600_000) return
  lastHourly = Date.now()
  drain('hourly (Gmail not connected)')
}, 60_000).unref()

// ── start ─────────────────────────────────────────────────────────────────────
log(`Starting. App: ${appUrl}. Sending hours ${hours().sendFrom}:00–${hours().sendTo}:00 India time, at most ${state.dailyLimit} a day.`)
if (!once) {
  if (!state.gmail?.gmailAt) await loadGmail('first start')
  scheduleMorning()
  scheduleAfternoon()
  watchGmail().catch((e) => log('Gmail:', e.message))
  lastHourly = Date.now() // the start already checks
}
// Not linked yet (first setup at this PC): connectWhatsApp shows a QR for 3 minutes, then waits for "Link WhatsApp".
await connectWhatsApp()
