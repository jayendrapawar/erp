import { requirePageUser } from '@/lib/authz'
import { hasPermission } from '@/lib/permissions'
import { CartonListsPage } from '@/components/carton-lists/carton-lists-page'

export const metadata = {
  title: 'Carton lists - Shayona Inventory',
  description: 'Relaxo box lists per carton, compared with stock',
}

// Stocktake → Reports → Carton lists. The check loads in the browser (GET /api/carton-lists), so the
// page itself costs no query.
export default async function CartonLists() {
  const u = await requirePageUser({ permission: 'cartons.lists' })
  return <CartonListsPage canFix={hasPermission(u.roles, 'cartons.lists.fix')} />
}
