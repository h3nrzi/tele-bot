# Multi-Provider Reseller Engine

We introduce a Multi-Provider Reseller Engine that connects the bot simultaneously to multiple external digital goods APIs (Providers), enables opt-in catalog mapping, automates price/stock synchronisation, and fulfils orders via a new `PROVIDER_FULFILLMENT` strategy — while keeping Provider Products completely invisible to Buyers and routing all delivery output through a per-item Delivery Template before it reaches the Buyer.

## Context & Rationale

The current system supports only Admin-managed, manually-fulfilled Catalog Items. Scaling product volume requires integrating external reseller APIs (initially ProdSeller and PixVerify) that can deliver keys, accounts, and verification services automatically. Several constraints shape the design:

- **Two delivery timing models exist across providers**: synchronous (key returned in the same HTTP response) and asynchronous (a job ID is returned; the credential arrives after background processing). A single fulfillment strategy must handle both without exposing the distinction to Admins configuring the catalog.
- **Raw provider output must never reach Buyers directly**: credential formats (`email:pass`, `email|pass|TOTP`) are provider-internal and must be transformed via a Delivery Template before dispatch.
- **Provider Products must stay completely decoupled from internal Catalog Items**: a Provider outage, out-of-stock event, or price change must not corrupt the internal catalog; it should only affect the availability flag on the mapped Catalog Item.
- **PixVerify offers a qualitatively different service** (Verification) that requires the Buyer to supply their own account credentials — a data-sensitivity profile that demands its own CatalogType and purge lifecycle, distinct from buying a pre-stocked account.
- **Financial integrity**: the system's reseller balance at each Provider must be monitored; a purchase must be blocked (not silently failed) when balance is insufficient.

## Decisions

### 1. Provider & Provider Product data model
A `providers` table stores per-provider configuration: `slug` (enum: `PRODSELLER | PIXVERIFY`), `apiKey` (encrypted, same scheme as ADR-0012), `defaultMarginPct`, `isEnabled`, `baseUrl`, `rateLimitRpm`, `balanceThresholdUsd`.

A `provider_products` table caches the provider's catalog locally: `providerProductId` (provider-side ID), `providerId` (FK), `name`, `description`, `rawPriceUsd`, `inStock`, `metadata` (JSONB for provider-specific fields such as `requiresEmailActivation`), `lastSyncedAt`.

`catalog_items` gains an optional `providerProductId` FK to `provider_products`. When this FK is set, the item is Provider-backed; when null, it is Internal. No separate table is added.

### 2. Opt-in catalog mapping (Admin UX)
Admins browse a provider's live catalog via a Telegram command (`/provider_catalog <SLUG>`). Selecting a Provider Product triggers auto-creation of a Catalog Item with:
- `name` = Provider Product name (Admin may override)
- `usdPrice` = `rawPriceUsd × (1 + defaultMarginPct / 100)`, rounded to 2 dp
- `fulfillmentStrategy` = `PROVIDER_FULFILLMENT`
- `deliveryTemplate` stored in `requirementConfig` (Admin must supply before the item goes live)

### 3. Price & stock synchronisation
A periodic sync job (every 15 minutes for stock, every 60 minutes for price) fetches the provider catalog and updates `provider_products`. When `inStock` becomes false the linked Catalog Item is set `isActive = false` automatically and an Admin alert is dispatched. When `inStock` returns true the item is reactivated. When `rawPriceUsd` changes, the Catalog Item's `usdPrice` is recalculated with the same margin formula and updated; Admins receive an alert listing the old and new prices.

### 4. PROVIDER_FULFILLMENT strategy (new enum value)
A new `PROVIDER_FULFILLMENT` value is added to the `fulfillment_strategy` enum. `AUTOMATED_PANEL` is preserved exclusively for VPN panel workers (Marzban/Sanaei) as stated in ADR-0011. The new strategy covers both synchronous and asynchronous provider delivery; the runtime path is determined by the provider response, not by catalog configuration.

Fulfillment flow:
1. Buyer confirms Order → wallet debited → Order created (`PLACED`)
2. System calls the Provider's purchase API immediately (no Admin Claim step)
3. **Synchronous path**: Provider returns credentials in the response → credentials parsed by `ProviderResponseParser` → Delivery Template rendered → Order → `FULFILLED` → Buyer notified
4. **Asynchronous path**: Provider returns a job ID → Order → `PROCESSING` → Provider Poller picks it up

### 5. Provider Poller (async resolution)
A cron job runs every 10 seconds and queries `GET /provider-orders/:jobId` for each Order in `PROCESSING` with `fulfillmentStrategy = PROVIDER_FULFILLMENT`. Retry budget: 10 polls over 30 minutes. On terminal success: parse credentials → render template → `FULFILLED` → Buyer notified. On terminal failure or budget exhaustion: Order → `REJECTED` → wallet refunded atomically → Admin alert dispatched. The Poller never surfaces the provider error message to the Buyer.

### 6. Provider Balance guard
Before every provider-side purchase call the system fetches the Provider's current balance (`GET /balance` or `/profile`). If balance < `balanceThresholdUsd` the Order is immediately rejected with a Buyer-facing message ("سرویس موقتاً در دسترس نیست") and an Admin alert is sent. This check is non-atomic with the actual purchase; the threshold is a safety buffer, not a lock.

### 7. Delivery Template & Provider Response Parser
Each `ProviderResponseParser` (one per provider) knows the raw output schema of that provider and maps it to a canonical named-field map (e.g. `{ email, password, totp, key, result_url }`). The Delivery Template (stored in `catalog_items.requirementConfig.deliveryTemplate`) is a string with `{{field}}` placeholders. The system injects the parsed fields and sends the rendered string as the Buyer's fulfilment message. Raw provider output is stored in `orders.delivery_content` for audit but never shown to the Buyer directly.

### 8. PROVIDER_VERIFICATION CatalogType
A new `PROVIDER_VERIFICATION` value is added to the `catalog_type` enum. It signals that the Buyer must supply their own account credentials (email, password, TOTP secret) rather than receiving a pre-stocked one. These Buyer Inputs are:
- Encrypted at rest using the same key as ADR-0012
- Transmitted to the Provider API immediately upon Order placement
- Purged (set to null) from `orders.buyer_inputs` as soon as the Order reaches any terminal state (`FULFILLED`, `REJECTED`, `CANCELLED`)

PixVerify's Shop service (buying pre-stocked accounts) uses `STATIC_DELIVERY` or `DIRECT_ACCOUNT` CatalogType as appropriate. Only the Verification service uses `PROVIDER_VERIFICATION`.

## Considered Options

**Option A — Separate `provider_catalog_items` table**: A fully separate table for provider-backed items avoids touching `catalog_items`. Rejected because it duplicates the entire ordering pipeline (ledger integration, buyer-facing shop view, order FK) and complicates every query that presents the shop.

**Option B — `source` column on `catalog_items`**: Adding a `source` enum (`INTERNAL | PROVIDER`) with an optional `providerProductId` JSONB field. Rejected in favour of a typed FK to a dedicated `provider_products` table, which allows indexing, referential integrity, and clean join semantics.

**Option C — Repurpose `AUTOMATED_PANEL` for provider fulfillment**: Would avoid a new enum value. Rejected because `AUTOMATED_PANEL` is documented in ADR-0011 as the VPN panel worker strategy; conflating it with API reseller fulfillment would require distinguishing the two paths by inspecting `providerProductId` at runtime — invisible coupling that violates the intent of the strategy field.

**Option D — Two strategies `PROVIDER_INSTANT` / `PROVIDER_ASYNC`**: Gives compile-time clarity on delivery timing. Rejected because the timing is a provider runtime fact, not an admin decision; the wrong choice would silently break delivery. A single `PROVIDER_FULFILLMENT` strategy with runtime detection is more robust.

**Option E — No auto price-sync; Admin updates prices manually**: Simpler but introduces stale prices and potential margin erosion when providers change their prices. Rejected because margin is defined as a formula, so the formula must be re-evaluated whenever its inputs change.

## Consequences

- `catalog_type` enum gains `PROVIDER_VERIFICATION`
- `fulfillment_strategy` enum gains `PROVIDER_FULFILLMENT`
- New tables: `providers`, `provider_products`
- `catalog_items` gains nullable FK `provider_product_id`
- `catalog_items.requirement_config` stores `deliveryTemplate` for provider-backed items
- Two new background workers: a catalog sync cron (15 min / 60 min) and a Provider Poller cron (10 sec)
- Admin Claim step is skipped for `PROVIDER_FULFILLMENT` orders; the system auto-advances from `PLACED` to `PROCESSING`/`FULFILLED`
- `orders.buyer_inputs` purge lifecycle is enforced post-terminal for `PROVIDER_VERIFICATION` orders
- `ProviderResponseParser` interface must be implemented for each new Provider added
