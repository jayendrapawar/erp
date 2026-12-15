import { redirect } from 'next/navigation'
import { asc } from 'drizzle-orm'
import { db } from '@/lib/db'
import { user } from '@/lib/db/schema'
import { getSessionUser } from '@/lib/authz'
import { hasPermission } from '@/lib/permissions'
import { listStock, stockSummary } from '@/lib/inventory/stock-queries'
import { inventoryInsights } from '@/lib/inventory/insights'
import { InventoryPage } from '@/components/inventory/inventory-page'

export const metadata = {
  title: 'Inventory - Shayona Inventory',
  description: 'Stock on hand, value and every stock movement',
}

// First paint: 3 queries in parallel (header figures, first page of stock, staff names for the filter).
// The Overview figures (2 queries) start at the same moment and stream into the same response, so the
// phone does not ask for them after the page arrives (owner: Inventory took 7 s, 15 Dec 2026).
export default async function Inventory() {
  const u = await getSessionUser()
  if (!u) redirect('/sign-in')
  if (!hasPermission(u.roles, 'inventory.view.all')) redirect('/home')

  const insights = inventoryInsights(db, null).catch(() => null) // null: the Overview loads them itself
  const [summary, firstPage, staff] = await Promise.all([
    stockSummary(db),
    listStock(db, {}),
    db.select({ id: user.id, name: user.name }).from(user).orderBy(asc(user.name)),
  ])

  return (
    <InventoryPage
      initialSummary={summary}
      initialStock={firstPage}
      initialInsights={insights}
      staff={staff.map((s) => ({ id: s.id, name: s.name ?? s.id }))}
      canAdjust={hasPermission(u.roles, 'inventory.adjust')}
      canStocktake={hasPermission(u.roles, 'scan.record')}
      canStockPhotos={hasPermission(u.roles, 'stockphotos.share')}
    />
  )
}
