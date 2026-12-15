import { requirePageUser } from '@/lib/authz'
import { retailerColumns, toBillingVendor } from '@/lib/retailer-columns'
import { db } from '@/lib/db'
import { vendors } from '@/lib/db/schema'
import { eq, asc } from 'drizzle-orm'
import { getBillerQueue } from '@/app/actions/orders'
import { getCatalogueVersion } from '@/lib/catalog/version'
import { BillerWithCatalogue } from '@/components/orders/with-catalogue'
import { listPickerChoices } from '@/lib/orders/pickers'
import type { BillingVendor } from '@/components/billing-scanner-page'

export const metadata = { title: 'Biller — Orders & Billing | Shayona' }

export default async function BillerPage() {
  let currentBillerId = ''
  const me = await requirePageUser({ anyRole: ['biller', 'admin'], elseTo: '/orders' })
  currentBillerId = me.id

  // Catalogue version only; the phone keeps the catalogue (audit PERF-02).
  const [billerOrders, vendorRows, catalogueVersion, pickers] = await Promise.all([
    getBillerQueue(),
    db.select(retailerColumns).from(vendors).where(eq(vendors.status, 'active')).orderBy(asc(vendors.partyName)),
    getCatalogueVersion(db),
    listPickerChoices(db),
  ])

  const billingVendors: BillingVendor[] = vendorRows.map(toBillingVendor)

  return <BillerWithCatalogue orders={billerOrders} currentBillerId={currentBillerId} vendors={billingVendors} catalogueVersion={catalogueVersion} pickers={pickers} />
}
