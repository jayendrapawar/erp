import { requirePageUser } from '@/lib/authz'
import { hasPermission } from '@/lib/permissions'
import { StockPhotosPage } from '@/components/stock-photos/stock-photos-page'

export const metadata = {
  title: 'Stock photos - Shayona Inventory',
  description: 'Photos of articles in stock for the WhatsApp groups',
}

// Inventory → Stock photos (owner, 15 Dec 2026). The list loads in the browser (getStockPhotos), so
// the page itself costs no query.
export default async function StockPhotos() {
  const u = await requirePageUser({ permission: 'stockphotos.share' })
  return <StockPhotosPage canGroups={hasPermission(u.roles, 'stockphotos.groups')} />
}
