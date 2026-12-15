import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isAppWork } from '../../components/busy-bar'

// The busy bar (owner, 15 Dec 2026) counts only page changes and server actions on our own server.
const O = 'https://shayona-footwear.vercel.app'
const h = (o: Record<string, string>) => new Headers(o)

test('a page change (RSC) or a server action on our server counts', () => {
  assert.equal(isAppWork('/inventory?_rsc=abc', h({ RSC: '1' }), O), true)
  assert.equal(isAppWork(`${O}/orders`, h({ 'Next-Action': 'abc123' }), O), true)
})

test('other requests do not: plain API calls, other sites, images', () => {
  assert.equal(isAppWork('/api/catalogue', h({}), O), false)
  assert.equal(isAppWork('https://blob.vercel-storage.com/x.jpg', h({ RSC: '1' }), O), false)
  assert.equal(isAppWork('not a url ::', h({ RSC: '1' }), 'not an origin'), false)
})
