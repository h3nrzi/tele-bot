# 09: Synchronous PixVerify Shop Account Fulfillment & Multi-Field Parser

**What to build:** Extend synchronous `PROVIDER_FULFILLMENT` to support PixVerify Shop account orders returning multi-variable pipe-separated credentials (`email|password|totp`).

- Implement the purchase method on `PixVerifyClient` targeting the PixVerify Shop endpoint.
- Enhance `ProviderResponseParser` with a dedicated PixVerify Shop parser that decomposes pipe strings (e.g. `buyer@gmail.com|secretPass123|JBSWY3DPEHPK3PXP`) into discrete named fields: `email`, `password`, and `totp`.
- Extend `DeliveryTemplateRenderer` to safely interpolate multi-variable templates, handling optional or missing fields gracefully (e.g. products without TOTP).
- Hook PixVerify Shop items into the instant fulfillment pipeline: Buyer places order → Provider Balance checked → `PixVerifyClient.purchase()` called → credentials parsed and injected into the custom Delivery Template → Order marked `FULFILLED` → formatted account credentials delivered to Buyer via Telegram push message.

**Blocked by:** 08 (Synchronous ProdSeller Key Fulfillment & Template Delivery)

**Status:** ready-for-agent

- [ ] `PixVerifyClient.purchase()` executes correctly against mock PixVerify Shop API endpoints.
- [ ] Multi-field pipe parser extracts `email`, `password`, and optional `totp` without leaking raw pipe formatting.
- [ ] Multi-field Delivery Template interpolates all placeholders cleanly and sanitizes unmapped variables.
- [ ] Buyer purchasing a PixVerify Shop account receives the rendered template in Telegram immediately after placement.
- [ ] `orders.delivery_content` stores the rendered account information for administrative audit.
- [ ] Comprehensive unit and integration tests cover various pipe formats (with and without TOTP) and end-to-end bot delivery.
