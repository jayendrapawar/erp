import { requirePageUser } from '@/lib/authz'
import { getSalesmanOrders } from '@/app/actions/orders'
import { db } from '@/lib/db'
import { getCatalogueVersion } from '@/lib/catalog/version'
import { getSets } from '@/app/actions/sets'
import { getPickersList } from '@/app/actions/users'
import { SalesmanWithCatalogue } from '@/components/orders/with-catalogue'

export const metadata = { title: 'Salesman — Orders & Billing | Shayona' }

export default async function SalesmanPage() {
  let sessionUser: { id: string; name?: string | null; email?: string } | null = null
  const me = await requirePageUser({ anyRole: ['salesman', 'admin'], elseTo: '/orders' })
  sessionUser = { id: me.id, name: me.name, email: me.email }

  // Load orders, catalogue, sets and pickers in parallel — one round-trip total
  // Catalogue version only; the phone keeps the catalogue (audit PERF-02).
  const [myOrders, catalogueVersion, sets, pickers] = await Promise.all([
    getSalesmanOrders(),
    getCatalogueVersion(db),
    getSets(),
    getPickersList(),
  ])

  return (
    <SalesmanWithCatalogue
      orders={myOrders}
      userName={sessionUser?.name ?? ''}
      userId={me.id}
      catalogueVersion={catalogueVersion}
      sets={sets}
      pickers={pickers}
    />
  )
}
