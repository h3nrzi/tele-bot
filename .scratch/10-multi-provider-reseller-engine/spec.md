# Feature: Multi-Provider Reseller Engine

Status: ready-for-agent

## Problem Statement

Currently, the marketplace bot only supports internally-sourced, Admin-managed Catalog Items where delivery is handled manually by an Admin operator typing credentials (`Delivery Content`) or confirming activation.

This architecture restricts catalog growth:
1. **Catalog Scalability**: Admins cannot automatically resell digital subscriptions, licenses, and accounts from established wholesale providers (e.g. ProdSeller, PixVerify) without tedious manual re-entry and constant manual delivery.
2. **Delivery Timing & Synchronization**: External suppliers operate under heterogeneous fulfillment models:
   - Instant synchronous key delivery (ProdSeller instant keys, PixVerify Shop accounts).
   - Asynchronous manual/email activation (ProdSeller Canva/email activation).
   - Asynchronous credential verification jobs (PixVerify Google One VIP verification).
   Manual processing of these flows causes significant delays, stock de-synchronization, and financial risk if supplier prices or stock fluctuate.
3. **Buyer Privacy & Branding**: Raw provider payloads (such as `email:pass` or `user@gmail.com|pass|TOTP`) look unpolished, expose vendor formatting, and leak raw provider idiosyncrasies directly to Buyers if not filtered.
4. **Credential Security**: Third-party verification services require Buyer account credentials (email, password, TOTP). Without dedicated at-rest encryption and guaranteed terminal-state purging, handling these inputs poses severe security risks.
5. **Provider Balance Depletion**: If our reseller credit at an external supplier is exhausted, incoming purchases will fail silently or leave orders stranded without automated alerting or defensive checks.

## Solution

Introduce a **Multi-Provider Reseller Engine** that enables the bot to connect concurrently to multiple external digital goods APIs, synchronizes provider catalogs, isolates supplier products from internal stock, automates immediate and async order execution, safeguards reseller balances, and pipes all deliveries through customizable, branded Delivery Templates.

1. **Provider Data Model & Product Ingestion**:
   - `providers`: Stores registered providers (slugs: `PRODSELLER`, `PIXVERIFY`), encrypted API credentials, default Reseller Margins, balance thresholds, and rate limits.
   - `provider_products`: Caches supplier catalogs locally (raw price, availability, provider-side product IDs, supplier metadata).
   - Decoupled Catalog Item Mapping: An Admin inspects cached supplier products and creates an opt-in `CatalogItem` with an FK to `provider_products`. The buyer-facing USD price is calculated dynamically as `rawPriceUsd × (1 + margin / 100)`.
2. **Automatic Stock & Price Synchronization**:
   - Background sync worker polls provider catalogs periodically (every 15 min for stock; every 60 min for prices).
   - If a provider marks an item out of stock (`inStock: false` or `available: 0`), the linked `CatalogItem` is deactivated (`isActive = false`) and an Admin notification is dispatched. Once stock is replenished, it is reactivated automatically.
   - If a provider updates prices, the buyer-facing price is recalculated automatically via the configured Reseller Margin.
3. **Unified `PROVIDER_FULFILLMENT` Strategy**:
   - Extends the `FulfillmentStrategy` enum with `PROVIDER_FULFILLMENT`.
   - Bypasses manual Admin claiming. Order placement immediately triggers a supplier purchase call.
   - **Synchronous Path**: When the supplier immediately delivers keys or accounts, the engine parses the payload, applies the per-item Delivery Template, transitions the Order to `FULFILLED`, stores the rendered payload in `delivery_content`, and notifies the Buyer.
   - **Asynchronous Path**: When the supplier returns a job ID (e.g., pending activation or verification), the Order advances to `PROCESSING`. A dedicated Provider Poller cron worker evaluates the job state every 10 seconds.
4. **Provider Poller & Automated Failure Handling**:
   - Periodically queries external supplier order/verification endpoints for all in-flight orders with `PROVIDER_FULFILLMENT`.
   - On terminal success: parses credentials, renders the Delivery Template, marks the Order `FULFILLED`, and pushes delivery text to the Buyer.
   - On terminal supplier failure or budget exhaustion (10 retry attempts over 30 minutes): transitions Order to `REJECTED`, executes an atomic wallet refund via double-entry ledger, alerts Admins, and sends a user-friendly failure notice to the Buyer without exposing raw provider errors.
5. **Pre-Purchase Provider Balance Guard**:
   - Queries the provider's available API balance before executing purchases. If the balance is below the configured threshold, the purchase is halted, the Buyer receives a temporary unavailability message, and Admins receive an alert.
6. **Delivery Template & Provider Response Parsers**:
   - Provider-specific parsers decompose raw provider formats into canonical fields (`email`, `password`, `totp`, `key`, `result_url`).
   - Admins define a `Delivery Template` with `{{field}}` placeholders on each mapped Catalog Item. The parsed variables are cleanly rendered into the template before sending to the Buyer.
7. **`PROVIDER_VERIFICATION` Catalog Type**:
   - Adds `PROVIDER_VERIFICATION` to `CatalogType`. Collects required account credentials (email, password, TOTP secret) from the Buyer.
   - All credentials are encrypted at rest using AES-256-GCM and purged completely from `orders.buyer_inputs` once the order terminates.

## User Stories

1. As an Admin, I want to configure external API providers with their respective API keys, base URLs, balance alert thresholds, and default profit margins, so that the system can authenticate and manage reselling rules per provider.
2. As an Admin, I want provider API keys to be encrypted at rest, so that database leaks do not expose supplier accounts.
3. As an Admin, I want to run a Telegram command (`/provider_catalog <SLUG>`) to browse available products from a provider's catalog.
4. As an Admin, I want to map a provider product into our store with one click, automatically creating an active Catalog Item with our margin formula applied.
5. As an Admin, I want to configure a custom Delivery Template with placeholders like `{{key}}`, `{{email}}`, and `{{password}}` for each mapped Catalog Item, so that the buyer receives a consistent and branded delivery message.
6. As a Buyer, I want provider products to appear seamlessly in `/shop` alongside standard products without exposing who the upstream supplier is.
7. As a Buyer, I want products that are out of stock at the supplier to be hidden from the store, so that I cannot place an order that cannot be fulfilled.
8. As a Buyer, I want to purchase an instant digital key or account and receive my formatted credentials in Telegram within seconds without waiting for an Admin to manually fulfill it.
9. As a Buyer, I want clear instructions and status updates when purchasing an async service (such as an email activation or Google One verification), so that I know my request is being processed.
10. As a Buyer purchasing a provider verification service, I want my submitted account credentials to be securely handled and purged after delivery, ensuring my private account data is not stored indefinitely.
11. As an Admin, I want the system to poll provider job endpoints in the background for async orders, so that I do not need to manually check third-party dashboards.
12. As an Admin, I want in-flight async orders that fail at the provider to be automatically rejected and refunded to the Buyer's wallet, reducing manual support workload.
13. As an Admin, I want to receive an alert if our balance at an external provider drops below a safe threshold, so that I can top up the provider account before orders fail.
14. As an Admin, I want to receive an alert when a provider alters their wholesale price or when an item goes out of stock, so that I am always aware of catalog changes.
15. As a Buyer, if an external provider order permanently fails or runs out of stock at checkout, I want my wallet balance refunded immediately with a clear explanatory message.

## Implementation Decisions

### Schema & Data Models

1. **`providers` table**:
   - `id`: UUID (Primary Key)
   - `slug`: String enum (`PRODSELLER`, `PIXVERIFY`) - Unique
   - `name`: Varchar(100)
   - `encryptedApiKey`: Text (AES-256-GCM encrypted)
   - `baseUrl`: Varchar(255)
   - `defaultMarginPct`: Numeric(5, 2) (e.g. 20.00 for 20%)
   - `balanceThresholdUsd`: Numeric(18, 2)
   - `rateLimitRpm`: Integer
   - `isEnabled`: Boolean (default true)
   - `createdAt`, `updatedAt`: Timestamps

2. **`provider_products` table**:
   - `id`: UUID (Primary Key)
   - `providerId`: UUID (FK referencing `providers.id`)
   - `externalProductId`: Varchar(255) (Supplier's identifier)
   - `name`: Varchar(255)
   - `description`: Text
   - `rawPriceUsd`: Numeric(18, 2)
   - `inStock`: Boolean (default true)
   - `metadata`: JSONB (captures provider-specific flags like `requiresEmailActivation`, `verificationType`, etc.)
   - `lastSyncedAt`: Timestamp
   - Unique constraint on `(providerId, externalProductId)`

3. **`catalog_items` modifications**:
   - Add column `providerProductId`: UUID (Nullable, FK referencing `provider_products.id`)
   - Extend `catalogTypeEnum` with `'PROVIDER_VERIFICATION'`
   - Extend `fulfillmentStrategyEnum` with `'PROVIDER_FULFILLMENT'`
   - Use existing `requirementConfig` JSONB column to store:
     - `deliveryTemplate`: String (e.g. `🎉 اشتراک شما فعال شد:\nنام کاربری: {{email}}\nرمز عبور: {{password}}`)
     - `marginOverridePct`: Optional numeric override

4. **`orders` modifications**:
   - Uses `fulfillmentStrategySnapshot = 'PROVIDER_FULFILLMENT'`
   - Uses `buyerInputs` JSONB to hold encrypted credentials when `catalogType = 'PROVIDER_VERIFICATION'`
   - `deliveryContent`: Holds the rendered delivery template string

### Module Boundaries & Interfaces

1. **`ProviderClient` Interface & Implementations**:
   - Contract:
     - `getBalance(): Promise<UsdAmount>`
     - `fetchCatalog(): Promise<ProviderProductDto[]>`
     - `purchase(request: ProviderPurchaseRequest): Promise<ProviderPurchaseResult>`
     - `checkOrderStatus(jobOrOrderId: string): Promise<ProviderJobStatusResult>`
   - `ProdSellerClient`: Connects to `https://prodseller.com/v1` using header `X-API-Key: psk_...`
   - `PixVerifyClient`: Connects to `https://pixverify.shop/api/v1` using header `X-API-Key: pk_live_...`

2. **`ProviderResponseParser`**:
   - Pure functions decomposing provider payloads into a normalized record:
     `Record<string, string>` (e.g. `{ email: "...", password: "...", key: "...", resultUrl: "..." }`).
   - ProdSeller Parser: Splits `deliveredKey` or handles `deliveredKeys`.
   - PixVerify Shop Parser: Splits `email|password|totp` pipe strings.
   - PixVerify Verification Parser: Extracts `result_url` and activation confirmation.

3. **`DeliveryTemplateRenderer`**:
   - Substitutes placeholders `{{key}}`, `{{email}}`, `{{password}}`, `{{totp}}`, `{{result_url}}` from the parsed payload into the template. Sanitizes unmapped variables.

4. **`ProviderSyncService`**:
   - Orchestrates periodic sync of `provider_products`.
   - Compares existing items against incoming provider items.
   - Updates stock and updates prices on linked `catalog_items`.
   - Sends Telegram alerts to Admins on price jumps or stock dropouts.

5. **`ProviderFulfillmentEngine`**:
   - Hooked directly into the order creation lifecycle when `fulfillmentStrategySnapshot === 'PROVIDER_FULFILLMENT'`.
   - Pre-flight check: Calls `client.getBalance()`. Aborts if balance is insufficient.
   - Purchases product from supplier.
   - If response is immediate (sync): parses payload, renders template, completes order as `FULFILLED`, notifies Buyer.
   - If response is a job/pending status (async): moves order to `PROCESSING`, records external job ID in order metadata.

6. **`ProviderPoller`**:
   - Periodic cron task (every 10 seconds).
   - Finds active orders with `PROCESSING` and `PROVIDER_FULFILLMENT`.
   - Queries provider client for status.
   - On success: marks `FULFILLED`, stores rendered `deliveryContent`, sends delivery notification to Buyer, purges sensitive `buyerInputs`.
   - On failure or timeout: marks `REJECTED`, issues automatic double-entry wallet refund, alerts Admins.

## Testing Decisions

- **Testing Principles**:
  - Seams must be at external boundaries: mock external HTTP responses via standard `fetch` mocks, verify end-to-end database state, wallet balances, ledger entries, and Telegram notifications.
  - No testing of internal mock implementations; assert state transitions (`PLACED` -> `FULFILLED` or `PLACED` -> `PROCESSING` -> `REJECTED`).
- **Seams**:
  - `ProviderClient` Seam: Mocked HTTP layer (`mockFetch`) testing error cases (HTTP 400, 401, 402 Insufficient Balance, 409 Out of Stock, 429 Rate Limit, 500).
  - `ProviderSyncService` Seam: Ingestion tests verifying that `catalog_items.isActive` flips to false when provider catalog reports out of stock, and recalculates price when wholesale price changes.
  - `ProviderFulfillmentEngine` + `OrderService` Seam: Full order placement flow for sync products verifying instant debit, provider call, template formatting, and notification.
  - `ProviderPoller` Seam: Async job progression verifying polling retry counters, timeout threshold, automatic ledger refund on failure, and sensitive credential purge.
- **Prior Art**:
  - `tests/modules/wallex/wallex.client.test.ts` for clean HTTP client isolation with custom `mockFetch`.
  - `tests/modules/order/` and `tests/modules/ledger/` for atomic order-wallet transactions.
  - `tests/modules/catalog/` for strategy and catalog type assertions.

## Out of Scope

1. Web dashboard for provider management (all management is performed via Telegram bot Admin commands).
2. Direct crypto deposit into provider balances (Admins must fund their provider accounts externally).
3. Webhook listener endpoints for providers (neither ProdSeller nor PixVerify supports outbound webhooks; polling is used).
4. Multi-item cart purchases in a single order (the bot maintains its 1:1 Order to CatalogItem model).

## Further Notes

- Provider API credentials must be encrypted using the existing `CREDENTIALS_ENCRYPTION_KEY` infrastructure.
- Double-entry ledger invariant holds: every refund on provider failure creates a balanced pair of `LedgerEntry` rows balancing `BUYER_WALLET` with `SYSTEM_CASH`.
