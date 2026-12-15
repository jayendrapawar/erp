import { test } from 'node:test'
import assert from 'node:assert/strict'
import { liveRefreshDue, LIVE_TIMING, type LiveTrigger } from '../../lib/use-auto-refresh'

// Audit PERF-01 (15 Dec 2026): the salesman list refreshes only its orders, while visible and in use.
const MIN = 60_000
const base = { now: 100 * MIN, lastRun: 100 * MIN - 2 * MIN, lastActivity: 100 * MIN - 1_000, hidden: false, enabled: true, busy: false }
const due = (trigger: LiveTrigger, over: Partial<typeof base> = {}) => liveRefreshDue({ trigger, ...base, ...over })

test('a tick refreshes about once a minute while the list is visible and in use', () => {
  assert.equal(LIVE_TIMING.intervalMs, MIN)
  assert.equal(due('tick'), true)
  assert.equal(due('tick', { lastRun: base.now - 30_000 }), false, 'not twice within a minute')
  assert.equal(due('tick', { lastRun: base.now - 59_500 }), true, 'timer drift of a few hundred ms is allowed')
})

test('nothing runs while the list is hidden, another view is open, or a load is still running', () => {
  assert.equal(due('tick', { hidden: true }), false)
  assert.equal(due('tick', { enabled: false }), false)
  assert.equal(due('visible', { enabled: false }), false)
  assert.equal(due('tick', { busy: true }), false)
  assert.equal(due('manual', { busy: true }), false)
})

test('a phone left alone for 10 minutes stops refreshing (the database can sleep)', () => {
  assert.equal(due('tick', { lastActivity: base.now - 10 * MIN }), false)
  assert.equal(due('tick', { lastActivity: base.now - 9 * MIN }), true)
  // The first tap after that refreshes at once.
  assert.equal(due('active-again', { lastActivity: base.now - 30 * MIN, lastRun: base.now - 30 * MIN }), true)
})

test('coming back to the screen refreshes, but not twice within 15 s', () => {
  assert.equal(due('visible'), true)
  assert.equal(due('shown'), true)
  assert.equal(due('visible', { lastRun: base.now - 10_000 }), false)
  assert.equal(due('shown', { lastRun: base.now - 16_000 }), true)
})

test('the Refresh button always runs, even hidden or idle', () => {
  assert.equal(due('manual', { hidden: true, enabled: false, lastRun: base.now, lastActivity: 0 }), true)
})
