# 06: Automated Stock Synchronization & Catalog Item Availability Worker

**What to build:** Build the background stock synchronization worker that polls provider catalogs, automatically deactivates out-of-stock items so Buyers cannot purchase them, reactivates them when restocked, and alerts Admins.

- Implement a background periodic worker (interval: 15 minutes) that iterates over all enabled providers and queries their current catalog stock status via `fetchCatalog()`.
- Update `inStock` on cached `provider_products` rows.
- For each mapped `CatalogItem` (where `providerProductId IS NOT NULL`):
  - If the supplier product transitions to out of stock (`inStock = false`), automatically update the `CatalogItem` to `isActive = false`, hiding it immediately from the Buyer `/shop` menu.
  - Dispatch a Telegram notification to all Admins informing them that the item has been marked out of stock by the provider and temporarily hidden from the shop.
  - If a previously out-of-stock supplier product becomes available again (`inStock = true`), automatically update the `CatalogItem` to `isActive = true` and alert Admins that the item has been reactivated.

**Blocked by:** 04 (Admin Provider Product Mapping & Delivery Template Configuration Flow), 05 (Admin Provider Registration & Configuration Management Flow)

**Status:** ready-for-agent

- [ ] Background sync worker runs on the scheduled 15-minute interval without blocking the main event loop.
- [ ] Supplier stock dropouts update `provider_products.inStock = false` and flip mapped `catalog_items.isActive = false`.
- [ ] Out-of-stock items immediately disappear from Buyer `/shop` queries.
- [ ] An alert message is dispatched to Admins detailing which product ran out of stock.
- [ ] Restocked supplier products automatically restore `catalog_items.isActive = true` and notify Admins.
- [ ] Automated integration tests verify stock transitions, database updates, Admin notifications, and Buyer `/shop` visibility.
