'use client'

// The salesman and biller screens with the catalogue from the phone's saved copy (audit PERF-02,
// 15 Dec 2026). Before, every /orders visit put the whole catalogue (3,595 articles, 17,819 sizes,
// 905 retailers — about 2.6 MB of page, about 2 MB read from Neon) into the page itself. Now the page
// sends only the catalogue version (1 tiny query); the phone keeps one copy (Cache API,
// lib/use-catalogue-cache.ts) and downloads it again only when a Master edit changed the version — the
// same way the admin Orders hub has worked since 24 Nov 2026.

import { useMemo, type ComponentProps } from 'react'
import { useCatalogueCache } from '@/lib/use-catalogue-cache'
import { SalesmanDashboard } from '@/app/orders/salesman/salesman-dashboard'
import { BillerDashboard } from '@/app/orders/biller/biller-dashboard'

type SalesmanProps = Omit<ComponentProps<typeof SalesmanDashboard>, 'catalogue'>
export function SalesmanWithCatalogue({ catalogueVersion, ...props }: SalesmanProps & { catalogueVersion: string }) {
  const catalogue = useCatalogueCache(catalogueVersion)
  return <SalesmanDashboard {...props} catalogue={catalogue} />
}

type BillerProps = Omit<ComponentProps<typeof BillerDashboard>, 'articles'>
/** The biller needs only the article numbers. */
export function BillerWithCatalogue({ catalogueVersion, ...props }: BillerProps & { catalogueVersion: string }) {
  const catalogue = useCatalogueCache(catalogueVersion)
  const articles = useMemo(() => catalogue.articles.map((a) => a.artNumber), [catalogue])
  return <BillerDashboard {...props} articles={articles} />
}
