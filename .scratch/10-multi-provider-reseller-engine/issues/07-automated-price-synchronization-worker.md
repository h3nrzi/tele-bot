# 07: Automated Wholesale Price Synchronization & Margin Repricing Worker

**What to build:** Build the background price synchronization worker that monitors supplier wholesale price changes, recalculates internal Catalog Item prices preserving configured margins, and alerts Admins.

- Implement a background periodic worker (interval: 60 minutes) that fetches wholesale prices across all enabled providers via `fetchCatalog()`.
- Compare incoming raw prices with cached `provider_products.rawPriceUsd`.
- When a price discrepancy is detected:
  - Update `rawPriceUsd` and `lastSyncedAt` in `provider_products`.
  - For each mapped `CatalogItem`, recalculate the buyer-facing price: `newRawPriceUsd × (1 + margin / 100)`, respecting any per-item margin override stored in `requirementConfig` (or falling back to the Provider default margin).
  - Update `catalog_items.usdPrice` atomically.
  - Dispatch a Telegram notification to all Admins listing the affected Catalog Item, the old wholesale and retail prices, and the updated wholesale and retail prices.

**Blocked by:** 04 (Admin Provider Product Mapping & Delivery Template Configuration Flow), 05 (Admin Provider Registration & Configuration Management Flow)

**Status:** ready-for-agent

- [ ] Background price worker runs on the scheduled 60-minute interval.
- [ ] Supplier wholesale price changes update `provider_products.rawPriceUsd`.
- [ ] Mapped `catalog_items.usdPrice` recalculates automatically using the configured margin formula.
- [ ] Decimal precision is maintained with 2 decimal places using Decimal.js without floating-point rounding errors.
- [ ] An alert message is sent to all Admins detailing the old retail price vs. the new retail price.
- [ ] Unchanged wholesale prices do not trigger spurious updates or notifications.
- [ ] Automated tests verify wholesale price ingestion, margin formula calculation, and Admin alert formatting.
