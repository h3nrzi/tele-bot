# 04: Admin Provider Product Mapping & Delivery Template Configuration Flow

**What to build:** Build the interactive Telegram Admin conversation allowing an Admin to link a Provider Product into an internal Catalog Item with automated margin pricing and a custom Delivery Template.

- When an Admin selects a Provider Product in the `/provider_catalog` browser and taps `[🔗 نگاشت به کاتالوگ]` (Map to Catalog), launch a multi-step setup conversation:
  1. Display the raw wholesale price and suggest the buyer-facing price derived from the Provider's default Reseller Margin (`rawPriceUsd × (1 + margin / 100)`).
  2. Allow the Admin to accept or customize the Reseller Margin percentage for this item.
  3. Prompt the Admin to configure a custom Delivery Template (e.g. `🎉 سرویس تحویل شد:\nکد فعال‌سازی: {{key}}` or `ایمیل: {{email}}\nرمز عبور: {{password}}`), validating that the template contains at least one recognized placeholder for the chosen product type.
  4. Show a final preview card summarizing internal product name, calculated USD price, Reseller Margin, fulfillment strategy (`PROVIDER_FULFILLMENT`), and the rendered template sample.
- Upon Admin confirmation, insert a new row into `catalog_items` linked via `providerProductId` with `fulfillmentStrategy = 'PROVIDER_FULFILLMENT'` and the Delivery Template persisted in `requirementConfig.deliveryTemplate`.

**Blocked by:** 03 (Provider Product Ingestion & Admin Catalog Browser)

**Status:** ready-for-agent

- [ ] Tapping "Map to Catalog" on a provider product initiates the interactive setup conversation.
- [ ] System automatically calculates the buyer-facing USD price according to the configured Reseller Margin.
- [ ] Admin can accept the default margin or input an override percentage.
- [ ] Delivery Template prompt accepts custom markdown text and validates known placeholder tags (`{{key}}`, `{{email}}`, `{{password}}`, `{{totp}}`).
- [ ] Summary preview displays all attributes before final confirmation.
- [ ] Confirming creates an active `CatalogItem` in the database with the linked `providerProductId` and persisted Delivery Template.
- [ ] The newly mapped item immediately appears in `/shop` for Buyers.
- [ ] End-to-end bot tests cover the entire mapping conversation and persistence.
