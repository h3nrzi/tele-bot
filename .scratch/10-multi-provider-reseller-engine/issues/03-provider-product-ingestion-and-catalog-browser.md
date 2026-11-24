# 03: Provider Product Ingestion & Admin Catalog Browser (`/provider_catalog`)

**What to build:** Introduce cached Provider Product storage and an interactive Telegram Admin catalog browser to inspect available products from any external supplier.

- Create the `provider_products` table to cache supplier catalogs locally (`providerId` FK, `externalProductId`, `name`, `description`, `rawPriceUsd`, `inStock`, `metadata` JSONB, `lastSyncedAt`), with a unique constraint on `(providerId, externalProductId)`.
- Add a nullable `providerProductId` foreign key column on `catalog_items`.
- Implement `fetchCatalog()` on `ProdSellerClient` and `PixVerifyClient` to normalize raw supplier catalog responses into typed `ProviderProductDto` entries.
- Add an interactive Admin Telegram command `/provider_catalog <SLUG>` that retrieves the provider's catalog (cached with optional live refresh) and renders an inline keyboard with paginated items showing product name, description, raw wholesale price in USD, and stock status (`✅ موجود` / `❌ ناموجود`).

**Blocked by:** 02 (PixVerify Client Adapter & Multi-Provider Balance Inspection)

**Status:** ready-for-agent

- [ ] Database schema includes `provider_products` table and the nullable `provider_product_id` column on `catalog_items`.
- [ ] Database migrations execute cleanly without breaking existing catalog items or relations.
- [ ] `fetchCatalog()` correctly extracts and normalizes catalog entries from ProdSeller and PixVerify mock APIs.
- [ ] Admin running `/provider_catalog PRODSELLER` or `/provider_catalog PIXVERIFY` receives a clean, paginated inline keyboard list of supplier products.
- [ ] Tapping a provider product displays a detailed card with external ID, description, price, and stock status.
- [ ] Out-of-stock provider products are clearly indicated.
- [ ] Automated tests verify catalog fetching, caching, and bot inline browser interaction.
