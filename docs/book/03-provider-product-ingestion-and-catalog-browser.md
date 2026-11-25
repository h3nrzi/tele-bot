# Chapter 03: Provider Product Ingestion & Admin Catalog Browser (`/provider_catalog`)

## 1. The Goal & Big Picture

### What we are building
In Chapters 01 and 02, we stored encrypted Provider credentials (`providers`), shared an authenticated HTTP transport (`ProviderHttpClient`), and connected both **ProdSeller** and **PixVerify** behind `ProviderRegistry` so Admins can inspect live balances. In this chapter, we extend our reseller foundation from *account health* to *product catalog ingestion* and *interactive Admin browsing*:

1. **Cached Provider Product Storage (`provider_products`) & Nullable Catalog Link (`catalog_items.provider_product_id`)**: Adds the `provider_products` table with a composite `UNIQUE(provider_id, external_product_id)` constraint to cache supplier catalogs locally, and adds a nullable `provider_product_id` foreign key on `catalog_items` so existing internal items continue working untouched while future chapters can link internal listings to Provider Products.
2. **Normalized `fetchCatalog()` Adapters**: Extends `ProviderClient` with `fetchCatalog(): Promise<ProviderProductDto[]>` and extracts a pure `normalizeProviderCatalog` module (`src/modules/provider/clients/catalog-normalizer.ts`) shared by `ProdSellerClient` and `PixVerifyClient` (`GET /products`) to convert heterogeneous payloads, stock flags, USD prices, and provider metadata into typed `ProviderProductDto` entries.
3. **Cache-First `ProviderCatalogService` & Transactional Upsert Repository**: Introduces `ProviderProduct`, `DrizzleProviderProductRepository`, and `ProviderCatalogService` (`getCatalog(slug, { refresh })`, `getProductById`, `getProductWithProvider`), wired into `tsyringe` DI.
4. **Interactive Admin Catalog Browser (`/provider_catalog`)**: Adds the `/provider_catalog [<SLUG>] [refresh]` Admin command, a provider-picker fallback when no slug is supplied, paginated inline keyboards (5 items per page) displaying name, description, wholesale USD price, and stock status (`✅ موجود` / `❌ ناموجود`), detailed per-product cards with external ID and technical metadata, and one-tap live refresh (`pcat:refresh:<SLUG>`).

### Where it fits
This slice bridges raw external Provider APIs (Chapters 01–02) and opt-in catalog mapping / automated synchronization (Chapters 04–06). Provider Products remain completely invisible to Buyers in `/shop`; only Admins inspect them via `/provider_catalog`.

```mermaid
sequenceDiagram
    autonumber
    actor Admin as System Admin
    participant Bot as Admin Composer (/provider_catalog, pcat:*)
    participant CatSvc as ProviderCatalogService
    participant ProvSvc as ProviderService
    participant Repo as DrizzleProviderProductRepository
    participant Client as ProdSellerClient / PixVerifyClient
    participant Norm as normalizeProviderCatalog

    Admin->>Bot: /provider_catalog PRODSELLER
    Bot->>CatSvc: getCatalog("PRODSELLER", { refresh: false })
    CatSvc->>ProvSvc: getBySlugOrThrow("PRODSELLER")
    ProvSvc-->>CatSvc: Provider (id, isEnabled, baseUrl, ...)
    CatSvc->>Repo: listByProviderId(provider.id)
    alt Cache populated and refresh = false
        Repo-->>CatSvc: ProviderProduct[] (fromCache: true)
    else Cache empty or refresh = true
        CatSvc->>ProvSvc: getClient("PRODSELLER")
        ProvSvc-->>CatSvc: ProdSellerClient
        CatSvc->>Client: fetchCatalog() [GET /products]
        Client->>Norm: normalizeProviderCatalog("ProdSeller", json)
        Norm-->>Client: ProviderProductDto[]
        Client-->>CatSvc: ProviderProductDto[]
        CatSvc->>Repo: upsertCatalog(provider.id, dtos, syncedAt)
        Repo-->>CatSvc: ProviderProduct[] (fromCache: false)
    end
    CatSvc-->>Bot: ProviderCatalogResult
    Bot-->>Admin: Paginated Inline Keyboard (✅ موجود / ❌ ناموجود)

    Admin->>Bot: Tap product button (pcat:view:<id>:<page>)
    Bot->>CatSvc: getProductWithProvider(id)
    CatSvc-->>Bot: { product, provider }
    Bot-->>Admin: Detailed Product Card + [🔙 بازگشت به لیست]
```

### Prerequisites
This chapter builds directly on Chapters 01 and 02 and expects:
- **`providers` table, `Provider` entity, and `DrizzleProviderRepository`** (`src/modules/provider/provider.schema.ts`, `provider.entity.ts`, `provider.repository.ts`).
- **`ProviderHttpClient` and `ProviderRegistry`** (`src/modules/provider/clients/provider-http.ts`, `provider.registry.ts`).
- **`catalog_items` schema and `CatalogService`** (`src/modules/catalog/catalog.schema.ts`, `catalog.entity.ts`, `catalog.repository.ts`, `catalog.service.ts`).
- **`UsdAmount` value object** (`src/core/shared/money.vo.ts`) and **`isAdmin` middleware** (`src/bot/middleware/admin.middleware.ts`).

---

## 2. Architectural Deep Dive (The "Why")

### Separating Pure Catalog Normalization from HTTP Transport
In Chapter 02, `ProviderHttpClient` became the shared transport **module** for timeouts, headers, status mapping, and balance parsing. Adding multi-schema catalog array extraction, stock-flag parsing, price validation, and metadata mapping directly into `ProviderHttpClient` would give that class two unrelated reasons to change (**Divergent Change**): HTTP transport mechanics vs. catalog payload normalization.

Instead, we extract a pure, dependency-free normalization **module** (`normalizeProviderCatalog` in `src/modules/provider/clients/catalog-normalizer.ts`) while keeping `ProviderHttpClient` strictly focused on authenticated HTTP transport and balance parsing:
- **Small Interface, High Depth**: Both `ProdSellerClient.fetchCatalog()` and `PixVerifyClient.fetchCatalog()` stay 5 lines long, passing only their provider name and snake-to-camel `MetadataKeyRenames` map across the seam to `normalizeProviderCatalog`.
- **Leverage & Locality**: Envelope variations (`[...]`, `{ products: [...] }`, `{ services: [...] }`, `{ items: [...] }`, `{ data: [...] }`), stock encodings (`inStock`, `available: 0`, `status: "out_of_stock"`), and negative/NaN price guards live in one place.

### Cache-First Ingestion & Non-Destructive Sync (`ON CONFLICT DO UPDATE`)
`ProviderCatalogService` presents a deep **interface** (`getCatalog(slug, options)` and `getProductWithProvider(id)`) that hides cache lookup, disabled-provider guards, client resolution, and transactional persistence behind one call:
- **Why `upsertCatalog` uses `ON CONFLICT (provider_id, external_product_id) DO UPDATE` instead of delete-and-reinsert**: `catalog_items.provider_product_id` holds a PostgreSQL foreign key referencing `provider_products.id`. Deleting and re-inserting cached rows on refresh would either fail with a foreign-key violation or break mapped `CatalogItem` references! Updating in place preserves every row's UUID `id`.
- **Why absent products are marked `inStock = false` rather than deleted**: If a Provider removes a SKU during a full catalog refresh, keeping the row while flipping `inStock = false` preserves FK integrity for any `CatalogItem` pointing to it and immediately flags `❌ ناموجود` in the Admin browser.
- **Deduplicating incoming DTOs before batch `INSERT`**: If an upstream response accidentally repeats an `externalProductId` inside the same JSON array, PostgreSQL rejects `INSERT ... ON CONFLICT DO UPDATE` with `ON CONFLICT DO UPDATE command cannot affect row a second time`. Deduplicating by `externalProductId` (last-wins) inside `upsertCatalog` eliminates this failure mode before hitting SQL.
- **Disabled-Provider Seam Rule**: Consistent with Chapter 02, disabled providers (`!provider.isEnabled`) never trigger outbound HTTP calls. `ProviderCatalogService.getCatalog()` serves existing cached rows if available and throws `ProviderDisabledError` if a live refresh is requested or the cache is empty.

### Lessons from Real-DB TDD & Two-Axis Code Review
Running real PostgreSQL tests and a two-axis code review (**Standards** + **Spec**) uncovered five subtle traps that shaped the final code:

1. **PostgreSQL Enum Cast Crash (`22P02`) on Unknown Slugs**:
   Because `providers.slug` is a PostgreSQL `provider_slug` enum (`PRODSELLER`, `PIXVERIFY`), executing `WHERE slug = 'UNKNOWN_SLUG'` throws a raw Postgres `22P02: invalid input value for enum provider_slug` error instead of returning `null`! Normalizing `slug.trim().toUpperCase()` and checking `providerSlugEnum.enumValues.includes(...)` inside `DrizzleProviderRepository.findBySlug()` turns unknown `/provider_catalog NONEXISTENT` commands into clean `ProviderNotFoundError` responses.
2. **Underscore Mangling Inside Telegram Markdown `code` Spans**:
   Our existing `escapeMarkdown()` escapes `_`, `*`, `[`, `` ` ``, and `\`. When applied inside inline backticks (`` `ps_03` `` or `` `GOOGLE_ONE` ``), Telegram Markdown v1 renders the backslash literally (`ps\_03`), because underscores inside backticks are already literal! Adding `escapeMarkdownCode()` (escaping only `` ` `` and `\`) in `src/core/shared/telegram.utils.ts` ensures external IDs and metadata flags render cleanly.
3. **Numeric `0`/`1` on Boolean Stock Keys (`{ in_stock: 0 }`)**:
   An early `parseStockFlag()` checked only `typeof val === "boolean"` and `typeof val === "string"` on `BOOLEAN_STOCK_KEYS`, allowing `{ in_stock: 0 }` to fall through to `return true`! Unifying boolean, numeric, and string handling in `parseStockValue()` guarantees `0` and `"0"` normalize to `inStock: false`.
4. **Top-Level Provider Metadata Whitelist Loss**:
   Mapping only three fixed keys (`requiresEmailActivation`, `deliveryType`, `category`) silently dropped any other supplier flags (e.g., `durationDays`, `region`) not wrapped in a nested `metadata` object. Iterating over non-core keys via `CONSUMED_CORE_KEYS` while applying `MetadataKeyRenames` preserves all provider-specific metadata automatically.
5. **DRY Telegram Markdown Fallback Helpers**:
   Both `providers.handler.ts` and `provider-catalog.handler.ts` duplicated `withMarkdownFallback()` and plain-text regex stripping (`replace(/[*_`\\]/g, "")`). Moving `stripTelegramMarkdown()`, `withMarkdownFallback()`, `replyWithMarkdownFallback()`, and `editWithMarkdownFallback()` into `src/core/shared/telegram.utils.ts` removes the duplication across both handlers.

---

## 3. File Map (Build Order)

Every source, migration, configuration, and test file created or modified since `ad1f1947c05ff6febb9172843990dd2d3b66d0d1` (`git diff ad1f1947c05ff6febb9172843990dd2d3b66d0d1...HEAD`):

1. **Database Schemas, Entities & Drizzle Migration**
   - [ ] `src/modules/provider/provider.schema.ts` — Define `providerProducts` table (`UNIQUE(provider_id, external_product_id)`), relations, and row types.
   - [ ] `src/modules/catalog/catalog.schema.ts` — Add nullable `providerProductId` FK column and relation on `catalogItems`.
   - [ ] `drizzle/0009_provider_products_schema.sql`, `drizzle/meta/0009_snapshot.json`, `drizzle/meta/_journal.json` — Generated PostgreSQL migration and snapshot.
   - [ ] `src/modules/catalog/catalog.entity.ts` — Add optional `providerProductId` property to `CatalogItem` and `CatalogItemProps`.
   - [ ] `src/modules/catalog/dtos/create-catalog-item.dto.ts` & `src/modules/catalog/dtos/edit-catalog-item.dto.ts` — Support optional `providerProductId` in catalog DTOs.
   - [ ] `src/modules/catalog/catalog.repository.interface.ts`, `src/modules/catalog/catalog.repository.ts`, `src/modules/catalog/catalog.service.ts` — Persist and map `providerProductId`.
   - [ ] `src/modules/provider/provider-product.entity.ts` — Domain entity `ProviderProduct` (`fromRow` + typed getters).
2. **Provider Client Catalog Adapters & Normalization**
   - [ ] `src/modules/provider/provider.client.interface.ts` — Define `ProviderProductDto` and `ProviderClient.fetchCatalog()`.
   - [ ] `src/modules/provider/clients/catalog-normalizer.ts` — Pure catalog envelope, stock, price, and metadata normalizer (`normalizeProviderCatalog`).
   - [ ] `src/modules/provider/clients/prodseller.client.ts` — Implement `ProdSellerClient.fetchCatalog()` (`GET /products`).
   - [ ] `src/modules/provider/clients/pixverify.client.ts` — Implement `PixVerifyClient.fetchCatalog()` (`GET /products`).
3. **Repositories, Caching Service, Errors & DI Wiring**
   - [ ] `src/modules/provider/provider.errors.ts` — Add `ProviderDisabledError`.
   - [ ] `src/modules/provider/provider.repository.ts` — Guard `findBySlug()` against invalid `provider_slug` enum values (`22P02`) and normalize case.
   - [ ] `src/modules/provider/provider-product.repository.interface.ts` & `src/modules/provider/provider-product.repository.ts` — Transactional `upsertCatalog()`, `findById()`, and `listByProviderId()`.
   - [ ] `src/modules/provider/provider-catalog.service.ts` — Cache-first `ProviderCatalogService` orchestrating live sync, cache hits, and product lookups.
   - [ ] `src/core/di/tokens.ts`, `src/modules/provider/provider.module.ts`, `src/modules/provider/index.ts` — Register and export new repository and service tokens.
4. **Shared Telegram Utilities & Admin Browser UI**
   - [ ] `src/core/shared/telegram.utils.ts` — Add `escapeMarkdownCode`, `stripTelegramMarkdown`, `withMarkdownFallback`, `replyWithMarkdownFallback`, and `editWithMarkdownFallback`.
   - [ ] `src/bot/admin/handlers/providers.handler.ts` — Refactor `/providers` to reuse shared Markdown fallback helpers.
   - [ ] `src/bot/admin/keyboards/provider-catalog.keyboards.ts` — Build provider picker, paginated catalog list (5/page), and detailed product card views.
   - [ ] `src/bot/admin/handlers/provider-catalog.handler.ts` — Handle `/provider_catalog` command plus `pcat:list:*`, `pcat:refresh:*`, and `pcat:view:*` callbacks.
   - [ ] `src/bot/admin/admin.composer.ts` & `src/bot/commands/bot-commands.ts` — Mount `/provider_catalog` routes and command menu entry.
5. **Automated Tests & Ticket Tracking**
   - [ ] `tests/core/database/migrations.test.ts` — Verify `provider_products`, composite unique constraint, and `catalog_items.provider_product_id` FK.
   - [ ] `tests/core/di/container.test.ts` — Assert `TOKENS.ProviderProductRepository` and `TOKENS.ProviderCatalogService` resolution.
   - [ ] `tests/modules/provider/prodseller.client.test.ts` & `tests/modules/provider/pixverify.client.test.ts` — Unit tests for `fetchCatalog()` normalization and errors.
   - [ ] `tests/modules/provider/provider.registry.test.ts` & `tests/modules/provider/provider.service.test.ts` — Update inline `ProviderClient` mocks to include `fetchCatalog`.
   - [ ] `tests/modules/provider/provider-catalog.service.test.ts` — Real-DB integration tests for caching, live refresh upsert, FK preservation, and disabled providers.
   - [ ] `tests/bot/admin/provider-catalog.test.ts` — End-to-end Telegram tests for `/provider_catalog`, pagination, detail card, out-of-stock UI, and live refresh.
   - [ ] `.scratch/10-multi-provider-reseller-engine/issues/03-provider-product-ingestion-and-catalog-browser.md` — Ticket status marked `complete`.

---

## 4. Step-by-Step Implementation

### Step 1: Provider Products & Catalog Link Schemas (`src/modules/provider/provider.schema.ts`, `src/modules/catalog/catalog.schema.ts`, `drizzle/0009_provider_products_schema.sql`)

#### Context & Purpose
Creates the local cache table `provider_products` and adds the nullable `provider_product_id` foreign key on `catalog_items` without disturbing internal items.

#### Verified Code (`src/modules/provider/provider.schema.ts`)
```typescript
import {
	pgTable,
	uuid,
	varchar,
	text,
	numeric,
	integer,
	boolean,
	timestamp,
	pgEnum,
	jsonb,
	unique,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";

export const providerSlugEnum = pgEnum("provider_slug", ["PRODSELLER", "PIXVERIFY"]);

export type ProviderSlug = (typeof providerSlugEnum.enumValues)[number];

export const providers = pgTable("providers", {
	id: uuid("id").defaultRandom().primaryKey(),
	slug: providerSlugEnum("slug").notNull().unique(),
	name: varchar("name", { length: 100 }).notNull(),
	encryptedApiKey: text("encrypted_api_key").notNull(),
	baseUrl: varchar("base_url", { length: 255 }).notNull(),
	defaultMarginPct: numeric("default_margin_pct", { precision: 5, scale: 2 }).notNull(),
	balanceThresholdUsd: numeric("balance_threshold_usd", { precision: 18, scale: 2 }).notNull(),
	rateLimitRpm: integer("rate_limit_rpm").notNull().default(60),
	isEnabled: boolean("is_enabled").notNull().default(true),
	createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
});

export const providerProducts = pgTable(
	"provider_products",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		providerId: uuid("provider_id")
			.notNull()
			.references(() => providers.id),
		externalProductId: varchar("external_product_id", { length: 255 }).notNull(),
		name: varchar("name", { length: 255 }).notNull(),
		description: text("description"),
		rawPriceUsd: numeric("raw_price_usd", { precision: 18, scale: 2 }).notNull(),
		inStock: boolean("in_stock").notNull().default(true),
		metadata: jsonb("metadata").$type<Record<string, unknown> | null>(),
		lastSyncedAt: timestamp("last_synced_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
		createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
	},
	(table) => [
		unique("provider_products_provider_id_external_product_id_unique").on(table.providerId, table.externalProductId),
	],
);

export const providersRelations = relations(providers, ({ many }) => ({
	products: many(providerProducts),
}));

export const providerProductsRelations = relations(providerProducts, ({ one }) => ({
	provider: one(providers, {
		fields: [providerProducts.providerId],
		references: [providers.id],
	}),
}));

export type ProviderSchema = typeof providers.$inferSelect;
export type NewProviderSchema = typeof providers.$inferInsert;

export type ProviderRow = ProviderSchema;
export type NewProviderRow = NewProviderSchema;

export type ProviderProductSchema = typeof providerProducts.$inferSelect;
export type NewProviderProductSchema = typeof providerProducts.$inferInsert;

export type ProviderProductRow = ProviderProductSchema;
export type NewProviderProductRow = NewProviderProductSchema;
```

#### Verified Code (`src/modules/catalog/catalog.schema.ts`)
```typescript
import { pgTable, uuid, varchar, text, numeric, boolean, timestamp, pgEnum, jsonb } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { orders } from "@/modules/order/order.schema";
import { providerProducts } from "@/modules/provider/provider.schema";

export const catalogTypeEnum = pgEnum("catalog_type", [
	"STATIC_DELIVERY",
	"DIRECT_ACCOUNT",
	"IDENTITY_HANDLE",
	"CONFIG_VPN",
]);

export const fulfillmentStrategyEnum = pgEnum("fulfillment_strategy", [
	"PAYLOAD_DELIVERY",
	"ACTIVATION",
	"AUTOMATED_PANEL",
]);

export const catalogItems = pgTable("catalog_items", {
	id: uuid("id").defaultRandom().primaryKey(),
	name: varchar("name", { length: 255 }).notNull(),
	description: text("description"),
	usdPrice: numeric("usd_price", { precision: 18, scale: 2 }).notNull(),
	isActive: boolean("is_active").notNull().default(true),
	catalogType: catalogTypeEnum("catalog_type").notNull().default("STATIC_DELIVERY"),
	fulfillmentStrategy: fulfillmentStrategyEnum("fulfillment_strategy").notNull().default("PAYLOAD_DELIVERY"),
	requirementConfig: jsonb("requirement_config").$type<Record<string, unknown> | null>(),
	providerProductId: uuid("provider_product_id").references(() => providerProducts.id),
	createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
});

export const catalogItemsRelations = relations(catalogItems, ({ one, many }) => ({
	providerProduct: one(providerProducts, {
		fields: [catalogItems.providerProductId],
		references: [providerProducts.id],
	}),
	orders: many(orders),
}));

export type CatalogItemSchema = typeof catalogItems.$inferSelect;
export type NewCatalogItemSchema = typeof catalogItems.$inferInsert;

export type CatalogItemRow = CatalogItemSchema;
export type NewCatalogItemRow = NewCatalogItemSchema;
```

#### Verified Code (`drizzle/0009_provider_products_schema.sql`)
```sql
CREATE TABLE "provider_products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_id" uuid NOT NULL,
	"external_product_id" varchar(255) NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"raw_price_usd" numeric(18, 2) NOT NULL,
	"in_stock" boolean DEFAULT true NOT NULL,
	"metadata" jsonb,
	"last_synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_products_provider_id_external_product_id_unique" UNIQUE("provider_id","external_product_id")
);
--> statement-breakpoint
ALTER TABLE "catalog_items" ADD COLUMN "provider_product_id" uuid;--> statement-breakpoint
ALTER TABLE "provider_products" ADD CONSTRAINT "provider_products_provider_id_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_provider_product_id_provider_products_id_fk" FOREIGN KEY ("provider_product_id") REFERENCES "public"."provider_products"("id") ON DELETE no action ON UPDATE no action;
```

#### Code Walkthrough
- `unique("provider_products_provider_id_external_product_id_unique").on(table.providerId, table.externalProductId)` enforces uniqueness per Provider rather than globally, allowing ProdSeller and PixVerify to share overlapping IDs like `"prod_1"` while guaranteeing idempotent upserts per Provider.
- Keeping `providerProductId` nullable on `catalogItems` means all existing internal items have `provider_product_id = NULL`, preserving backwards compatibility across `/shop` and `/catalog`.
- Run `npx drizzle-kit generate --name=provider_products_schema` after editing the two schema files to generate `0009_provider_products_schema.sql`, `drizzle/meta/0009_snapshot.json`, and the `idx: 9` entry in `drizzle/meta/_journal.json`.

---

### Step 2: Catalog Entity, DTOs, Repository & Service Updates

#### Context & Purpose
Threads optional `providerProductId` through the `Catalog` module so mapped items created in future chapters round-trip cleanly without breaking internal items.

#### Verified Code (`src/modules/catalog/catalog.entity.ts`)
```typescript
import { UsdAmount } from "@/core/shared/money.vo";

export type CatalogType = "STATIC_DELIVERY" | "DIRECT_ACCOUNT" | "IDENTITY_HANDLE" | "CONFIG_VPN";
export type FulfillmentStrategy = "PAYLOAD_DELIVERY" | "ACTIVATION" | "AUTOMATED_PANEL";

export const DEFAULT_CATALOG_STRATEGY: Record<CatalogType, FulfillmentStrategy> = {
	STATIC_DELIVERY: "PAYLOAD_DELIVERY",
	DIRECT_ACCOUNT: "ACTIVATION",
	IDENTITY_HANDLE: "ACTIVATION",
	CONFIG_VPN: "PAYLOAD_DELIVERY",
};

export interface VpnRequirementConfig {
	allowedRegions: string[];
}

export interface CatalogItemProps {
	id: string;
	name: string;
	description: string | null;
	usdPrice: string | UsdAmount;
	isActive: boolean;
	catalogType?: CatalogType | undefined;
	fulfillmentStrategy?: FulfillmentStrategy | undefined;
	requirementConfig?: Record<string, unknown> | null | undefined;
	providerProductId?: string | null | undefined;
	createdAt: Date;
	updatedAt: Date;
}

/**
 * CatalogItem Domain Entity.
 * Represents an Admin-configured purchasable item with a fixed USD price and optional description.
 */
export class CatalogItem {
	public readonly id: string;
	public readonly name: string;
	public readonly description: string | null;
	private readonly _usdPrice: UsdAmount;
	public readonly isActive: boolean;
	public readonly catalogType: CatalogType;
	public readonly fulfillmentStrategy: FulfillmentStrategy;
	public readonly requirementConfig: Record<string, unknown> | null;
	public readonly providerProductId: string | null;
	public readonly createdAt: Date;
	public readonly updatedAt: Date;

	constructor(props: CatalogItemProps) {
		this.id = props.id;
		this.name = props.name;
		this.description = props.description;
		this._usdPrice = props.usdPrice instanceof UsdAmount ? props.usdPrice : new UsdAmount(props.usdPrice);
		this.isActive = props.isActive;
		this.catalogType = props.catalogType ?? "STATIC_DELIVERY";
		this.fulfillmentStrategy = props.fulfillmentStrategy ?? "PAYLOAD_DELIVERY";
		this.requirementConfig = props.requirementConfig ?? null;
		this.providerProductId = props.providerProductId ?? null;
		this.createdAt = props.createdAt;
		this.updatedAt = props.updatedAt;
	}

	public get usdPrice(): string {
		return this._usdPrice.toFixed(2);
	}

	public get usdAmountVo(): UsdAmount {
		return this._usdPrice;
	}
}
```

#### Verified Code (`src/modules/catalog/dtos/create-catalog-item.dto.ts` & `edit-catalog-item.dto.ts`)
```typescript
// src/modules/catalog/dtos/create-catalog-item.dto.ts
import type Decimal from "decimal.js";
import type { UsdAmount } from "@/core/shared/money.vo";
import type { CatalogType, FulfillmentStrategy } from "@/modules/catalog/catalog.entity";

export interface CreateCatalogItemInput {
	name: string;
	description?: string | null | undefined;
	usdPrice: string | number | Decimal | UsdAmount;
	isActive?: boolean | undefined;
	catalogType?: CatalogType | undefined;
	fulfillmentStrategy?: FulfillmentStrategy | undefined;
	requirementConfig?: Record<string, unknown> | null | undefined;
	providerProductId?: string | null | undefined;
}
```

```typescript
// src/modules/catalog/dtos/edit-catalog-item.dto.ts
import type Decimal from "decimal.js";
import type { UsdAmount } from "@/core/shared/money.vo";
import type { CatalogType, FulfillmentStrategy } from "@/modules/catalog/catalog.entity";

export interface EditCatalogItemInput {
	name?: string | undefined;
	description?: string | null | undefined;
	usdPrice?: string | number | Decimal | UsdAmount | undefined;
	isActive?: boolean | undefined;
	catalogType?: CatalogType | undefined;
	fulfillmentStrategy?: FulfillmentStrategy | undefined;
	requirementConfig?: Record<string, unknown> | null | undefined;
	providerProductId?: string | null | undefined;
}
```

#### Verified Code (`src/modules/catalog/catalog.repository.interface.ts`)
```typescript
import type { CatalogItem, CatalogType, FulfillmentStrategy } from "@/modules/catalog/catalog.entity";

/**
 * Domain Repository Interface for CatalogItem.
 */
export interface ICatalogRepository<TExecutor = unknown> {
	findById(id: string, executor?: TExecutor): Promise<CatalogItem | null>;
	listAll(executor?: TExecutor): Promise<CatalogItem[]>;
	listActive(executor?: TExecutor): Promise<CatalogItem[]>;
	insert(
		data: {
			name: string;
			description: string | null;
			usdPrice: string;
			isActive: boolean;
			catalogType?: CatalogType | undefined;
			fulfillmentStrategy?: FulfillmentStrategy | undefined;
			requirementConfig?: Record<string, unknown> | null | undefined;
			providerProductId?: string | null | undefined;
		},
		executor?: TExecutor,
	): Promise<CatalogItem>;
	update(
		id: string,
		data: Partial<{
			name: string;
			description: string | null;
			usdPrice: string;
			isActive: boolean;
			catalogType: CatalogType;
			fulfillmentStrategy: FulfillmentStrategy;
			requirementConfig: Record<string, unknown> | null;
			providerProductId: string | null;
			updatedAt: Date;
		}>,
		executor?: TExecutor,
	): Promise<CatalogItem | null>;
}
```

#### Verified Code (`src/modules/catalog/catalog.repository.ts`)
```typescript
import { injectable, inject } from "tsyringe";
import { eq, asc } from "drizzle-orm";
import { catalogItems } from "@/modules/catalog/catalog.schema";
import { getDefaultDb, type DbClient } from "@/core/database/client";
import type { DbExecutor } from "@/core/database/types";
import { CatalogItem, type CatalogType, type FulfillmentStrategy } from "@/modules/catalog/catalog.entity";
import type { ICatalogRepository } from "@/modules/catalog/catalog.repository.interface";
import { TOKENS } from "@/core/di/tokens";

@injectable()
export class DrizzleCatalogRepository implements ICatalogRepository<DbExecutor> {
	constructor(@inject(TOKENS.DbClient) private readonly defaultDb?: DbClient) {}

	private getDb(executor?: DbExecutor): DbExecutor {
		return executor ?? this.defaultDb ?? getDefaultDb();
	}

	public async findById(id: string, executor?: DbExecutor): Promise<CatalogItem | null> {
		const db = this.getDb(executor);
		const [row] = await db.select().from(catalogItems).where(eq(catalogItems.id, id)).limit(1);

		if (!row) {
			return null;
		}

		return this.mapToEntity(row);
	}

	public async listAll(executor?: DbExecutor): Promise<CatalogItem[]> {
		const db = this.getDb(executor);
		const rows = await db.select().from(catalogItems).orderBy(asc(catalogItems.createdAt));

		return rows.map((row) => this.mapToEntity(row));
	}

	public async listActive(executor?: DbExecutor): Promise<CatalogItem[]> {
		const db = this.getDb(executor);
		const rows = await db
			.select()
			.from(catalogItems)
			.where(eq(catalogItems.isActive, true))
			.orderBy(asc(catalogItems.createdAt));

		return rows.map((row) => this.mapToEntity(row));
	}

	public async insert(
		data: {
			name: string;
			description: string | null;
			usdPrice: string;
			isActive: boolean;
			catalogType?: CatalogType | undefined;
			fulfillmentStrategy?: FulfillmentStrategy | undefined;
			requirementConfig?: Record<string, unknown> | null | undefined;
			providerProductId?: string | null | undefined;
		},
		executor?: DbExecutor,
	): Promise<CatalogItem> {
		const db = this.getDb(executor);
		const [row] = await db
			.insert(catalogItems)
			.values({
				name: data.name,
				description: data.description,
				usdPrice: data.usdPrice,
				isActive: data.isActive,
				...(data.catalogType !== undefined ? { catalogType: data.catalogType } : {}),
				...(data.fulfillmentStrategy !== undefined ? { fulfillmentStrategy: data.fulfillmentStrategy } : {}),
				...(data.requirementConfig !== undefined ? { requirementConfig: data.requirementConfig } : {}),
				...(data.providerProductId !== undefined ? { providerProductId: data.providerProductId } : {}),
			})
			.returning();

		if (!row) {
			throw new Error("Failed to insert catalog item");
		}

		return this.mapToEntity(row);
	}

	public async update(
		id: string,
		data: Partial<{
			name: string;
			description: string | null;
			usdPrice: string;
			isActive: boolean;
			catalogType: CatalogType;
			fulfillmentStrategy: FulfillmentStrategy;
			requirementConfig: Record<string, unknown> | null;
			providerProductId: string | null;
			updatedAt: Date;
		}>,
		executor?: DbExecutor,
	): Promise<CatalogItem | null> {
		const db = this.getDb(executor);
		const updateValues: Record<string, unknown> = {
			updatedAt: data.updatedAt ?? new Date(),
		};

		if (data.name !== undefined) {
			updateValues.name = data.name;
		}
		if (data.description !== undefined) {
			updateValues.description = data.description;
		}
		if (data.usdPrice !== undefined) {
			updateValues.usdPrice = data.usdPrice;
		}
		if (data.isActive !== undefined) {
			updateValues.isActive = data.isActive;
		}
		if (data.catalogType !== undefined) {
			updateValues.catalogType = data.catalogType;
		}
		if (data.fulfillmentStrategy !== undefined) {
			updateValues.fulfillmentStrategy = data.fulfillmentStrategy;
		}
		if (data.requirementConfig !== undefined) {
			updateValues.requirementConfig = data.requirementConfig;
		}
		if (data.providerProductId !== undefined) {
			updateValues.providerProductId = data.providerProductId;
		}

		const [row] = await db.update(catalogItems).set(updateValues).where(eq(catalogItems.id, id)).returning();

		if (!row) {
			return null;
		}

		return this.mapToEntity(row);
	}

	private mapToEntity(row: typeof catalogItems.$inferSelect): CatalogItem {
		return new CatalogItem({
			id: row.id,
			name: row.name,
			description: row.description,
			usdPrice: row.usdPrice,
			isActive: row.isActive,
			catalogType: row.catalogType as CatalogType,
			fulfillmentStrategy: row.fulfillmentStrategy as FulfillmentStrategy,
			requirementConfig: row.requirementConfig as Record<string, unknown> | null,
			providerProductId: row.providerProductId,
			createdAt: row.createdAt,
			updatedAt: row.updatedAt,
		});
	}
}

export const CatalogRepository = DrizzleCatalogRepository;
```

#### Verified Code (`src/modules/catalog/catalog.service.ts` — modified hunks)
```typescript
		return await repo.insert(
			{
				name,
				description,
				usdPrice: usdPriceStr,
				isActive,
				catalogType: input.catalogType,
				fulfillmentStrategy: input.fulfillmentStrategy,
				requirementConfig: input.requirementConfig,
				providerProductId: input.providerProductId,
			},
			client,
		);
```
And inside `editCatalogItem`:
```typescript
		if (input.providerProductId !== undefined) {
			updatePayload.providerProductId = input.providerProductId;
		}
```

#### Code Walkthrough
- `exactOptionalPropertyTypes: true` in `tsconfig.json` requires `| undefined` alongside `?` on optional DTO and entity properties (`providerProductId?: string | null | undefined`).

---

### Step 3: `ProviderProduct` Entity (`src/modules/provider/provider-product.entity.ts`)

#### Context & Purpose
Encapsulates a cached `provider_products` row in the domain layer, converting numeric DB strings into `UsdAmount` value objects (ADR-0004).

#### Verified Code
```typescript
import { UsdAmount } from "@/core/shared/money.vo";
import type { ProviderProductRow } from "@/modules/provider/provider.schema";

export interface ProviderProductProps {
	id: string;
	providerId: string;
	externalProductId: string;
	name: string;
	description: string | null;
	rawPriceUsd: UsdAmount;
	inStock: boolean;
	metadata: Record<string, unknown> | null;
	lastSyncedAt: Date;
	createdAt: Date;
	updatedAt: Date;
}

/**
 * Domain entity representing a cached Provider Product.
 */
export class ProviderProduct {
	private constructor(private readonly props: ProviderProductProps) {}

	public static fromRow(row: ProviderProductRow): ProviderProduct {
		return new ProviderProduct({
			id: row.id,
			providerId: row.providerId,
			externalProductId: row.externalProductId,
			name: row.name,
			description: row.description,
			rawPriceUsd: new UsdAmount(row.rawPriceUsd),
			inStock: row.inStock,
			metadata: row.metadata ?? null,
			lastSyncedAt: row.lastSyncedAt,
			createdAt: row.createdAt,
			updatedAt: row.updatedAt,
		});
	}

	public get id(): string {
		return this.props.id;
	}

	public get providerId(): string {
		return this.props.providerId;
	}

	public get externalProductId(): string {
		return this.props.externalProductId;
	}

	public get name(): string {
		return this.props.name;
	}

	public get description(): string | null {
		return this.props.description;
	}

	public get rawPriceUsd(): UsdAmount {
		return this.props.rawPriceUsd;
	}

	public get inStock(): boolean {
		return this.props.inStock;
	}

	public get metadata(): Record<string, unknown> | null {
		return this.props.metadata;
	}

	public get lastSyncedAt(): Date {
		return this.props.lastSyncedAt;
	}

	public get createdAt(): Date {
		return this.props.createdAt;
	}

	public get updatedAt(): Date {
		return this.props.updatedAt;
	}
}
```

#### Code Walkthrough
- `fromRow` hydrates `rawPriceUsd` into `UsdAmount` so downstream formatters and future margin calculators (`Chapter 04` and `Chapter 06`) always operate on `Decimal.js`-backed value objects.

---

### Step 4: `ProviderClient.fetchCatalog()` & Pure Catalog Normalizer

#### Context & Purpose
Defines the `ProviderProductDto` contract on `ProviderClient`, implements pure normalization in `catalog-normalizer.ts`, and wires `GET /products` into `ProdSellerClient` and `PixVerifyClient`.

#### Verified Code (`src/modules/provider/provider.client.interface.ts`)
```typescript
import type { UsdAmount } from "@/core/shared/money.vo";

/**
 * Common configuration required to instantiate a ProviderClient adapter.
 */
export interface ProviderClientConfig {
	apiKey: string;
	baseUrl?: string | undefined;
	timeoutMs?: number | undefined;
}

/**
 * Normalized product entry returned by ProviderClient.fetchCatalog().
 */
export interface ProviderProductDto {
	externalProductId: string;
	name: string;
	description: string | null;
	rawPriceUsd: UsdAmount;
	inStock: boolean;
	metadata: Record<string, unknown> | null;
}

/**
 * Common contract for external wholesale digital goods provider clients.
 */
export interface ProviderClient {
	/**
	 * Fetches the provider's current account balance in USD / USDT.
	 */
	getBalance(): Promise<UsdAmount>;

	/**
	 * Fetches and normalizes the provider's available product catalog.
	 */
	fetchCatalog(): Promise<ProviderProductDto[]>;
}
```

#### Verified Code (`src/modules/provider/clients/catalog-normalizer.ts`)
```typescript
import Decimal from "decimal.js";
import { UsdAmount } from "@/core/shared/money.vo";
import type { ProviderProductDto } from "@/modules/provider/provider.client.interface";
import { ProviderBadResponseError } from "@/modules/provider/provider.errors";

export type MetadataKeyRenames = Record<string, string>;

const PRODUCT_ID_KEYS = ["id", "productId", "product_id", "serviceId", "service_id", "code"] as const;
const PRODUCT_NAME_KEYS = ["name", "title", "productName", "product_name"] as const;
const PRODUCT_DESC_KEYS = ["description", "desc", "details"] as const;
const PRODUCT_PRICE_KEYS = ["price", "priceUsd", "price_usd", "rawPriceUsd", "raw_price_usd", "cost", "rate"] as const;
const BOOLEAN_STOCK_KEYS = ["inStock", "in_stock", "isAvailable", "is_available"] as const;
const NUMERIC_STOCK_KEYS = ["stock", "quantity", "stockCount", "stock_count"] as const;

const CONSUMED_CORE_KEYS = new Set<string>([
	...PRODUCT_ID_KEYS,
	...PRODUCT_NAME_KEYS,
	...PRODUCT_DESC_KEYS,
	...PRODUCT_PRICE_KEYS,
	...BOOLEAN_STOCK_KEYS,
	...NUMERIC_STOCK_KEYS,
	"available",
	"status",
	"metadata",
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function findRawField(record: Record<string, unknown>, keys: readonly string[]): unknown {
	for (const key of keys) {
		const val = record[key];
		if (val !== undefined && val !== null && val !== "") {
			return val;
		}
	}
	return undefined;
}

function extractArrayEnvelope(data: unknown): unknown[] | undefined {
	if (Array.isArray(data)) {
		return data;
	}
	const root = asRecord(data);
	if (!root) {
		return undefined;
	}
	const nestedData = asRecord(root.data);
	const candidates = [
		root.products,
		root.services,
		root.items,
		root.data,
		root.result,
		nestedData?.products,
		nestedData?.services,
		nestedData?.items,
	];
	return candidates.find(Array.isArray);
}

function parseStockValue(val: unknown, allowNumericStrings: boolean): boolean | undefined {
	if (typeof val === "boolean") {
		return val;
	}
	if (typeof val === "number" && Number.isFinite(val)) {
		return val > 0;
	}
	if (typeof val === "string") {
		const lower = val.trim().toLowerCase();
		if (lower === "true") return true;
		if (lower === "false") return false;
		if (allowNumericStrings && lower !== "") {
			const parsed = Number(lower);
			if (!Number.isNaN(parsed)) {
				return parsed > 0;
			}
		}
	}
	return undefined;
}

function parseStockFlag(raw: Record<string, unknown>): boolean {
	for (const key of BOOLEAN_STOCK_KEYS) {
		const parsed = parseStockValue(raw[key], true);
		if (parsed !== undefined) {
			return parsed;
		}
	}

	const available = parseStockValue(raw.available, true);
	if (available !== undefined) {
		return available;
	}

	for (const key of NUMERIC_STOCK_KEYS) {
		const parsed = parseStockValue(raw[key], true);
		if (parsed !== undefined) {
			return parsed;
		}
	}

	if (typeof raw.status === "string") {
		const status = raw.status.trim().toLowerCase();
		if (status === "out_of_stock" || status === "unavailable" || status === "inactive" || status === "disabled") {
			return false;
		}
		if (status === "in_stock" || status === "available" || status === "active") {
			return true;
		}
	}

	return true;
}

function extractProductMetadata(
	raw: Record<string, unknown>,
	keyRenames: MetadataKeyRenames,
): Record<string, unknown> | null {
	const result: Record<string, unknown> = {};
	const explicitMetadata = asRecord(raw.metadata);
	if (explicitMetadata) {
		Object.assign(result, explicitMetadata);
	}

	for (const [key, value] of Object.entries(raw)) {
		if (CONSUMED_CORE_KEYS.has(key) || value === undefined || value === null || value === "") {
			continue;
		}
		const targetKey = keyRenames[key] ?? key;
		if (!(targetKey in result)) {
			result[targetKey] = value;
		}
	}

	return Object.keys(result).length > 0 ? result : null;
}

function normalizeCatalogItem(
	providerName: string,
	entry: unknown,
	index: number,
	metadataKeyRenames: MetadataKeyRenames,
): ProviderProductDto {
	const raw = asRecord(entry);
	if (!raw) {
		throw new ProviderBadResponseError(`${providerName} catalog item at index ${index} is not an object.`);
	}

	const rawId = findRawField(raw, PRODUCT_ID_KEYS);
	const externalProductId =
		typeof rawId === "string" ? rawId.trim() : typeof rawId === "number" && Number.isFinite(rawId) ? String(rawId) : "";
	if (!externalProductId) {
		throw new ProviderBadResponseError(
			`${providerName} catalog item at index ${index} missing valid product identifier.`,
		);
	}

	const rawName = findRawField(raw, PRODUCT_NAME_KEYS);
	const name = typeof rawName === "string" ? rawName.trim() : "";
	if (!name) {
		throw new ProviderBadResponseError(
			`${providerName} catalog item '${externalProductId}' missing valid product name.`,
		);
	}

	const rawDesc = findRawField(raw, PRODUCT_DESC_KEYS);
	const description = typeof rawDesc === "string" && rawDesc.trim() !== "" ? rawDesc.trim() : null;

	const rawPrice = findRawField(raw, PRODUCT_PRICE_KEYS);
	if (rawPrice === undefined || (typeof rawPrice !== "number" && typeof rawPrice !== "string")) {
		throw new ProviderBadResponseError(
			`${providerName} catalog item '${externalProductId}' missing valid price field.`,
		);
	}

	let rawPriceUsd: UsdAmount;
	try {
		const parsed = new Decimal(rawPrice);
		if (!parsed.isFinite() || parsed.lt(0)) {
			throw new Error("Invalid negative or non-finite price");
		}
		rawPriceUsd = new UsdAmount(parsed);
	} catch {
		throw new ProviderBadResponseError(
			`${providerName} catalog item '${externalProductId}' has invalid price '${rawPrice}'.`,
		);
	}

	return {
		externalProductId,
		name,
		description,
		rawPriceUsd,
		inStock: parseStockFlag(raw),
		metadata: extractProductMetadata(raw, metadataKeyRenames),
	};
}

/**
 * Extracts and normalizes a Provider catalog response payload into typed ProviderProductDto entries.
 */
export function normalizeProviderCatalog(
	providerName: string,
	data: unknown,
	metadataKeyRenames: MetadataKeyRenames = {},
): ProviderProductDto[] {
	const rawItems = extractArrayEnvelope(data);
	if (!rawItems) {
		throw new ProviderBadResponseError(
			`${providerName} catalog response missing product list array: ${JSON.stringify(data)}`,
		);
	}

	return rawItems.map((entry, index) => normalizeCatalogItem(providerName, entry, index, metadataKeyRenames));
}
```

#### Verified Code (`src/modules/provider/clients/prodseller.client.ts`)
```typescript
import type { UsdAmount } from "@/core/shared/money.vo";
import type {
	ProviderClient,
	ProviderClientConfig,
	ProviderProductDto,
} from "@/modules/provider/provider.client.interface";
import { ProviderHttpClient } from "@/modules/provider/clients/provider-http";
import { normalizeProviderCatalog, type MetadataKeyRenames } from "@/modules/provider/clients/catalog-normalizer";

export type ProdSellerClientConfig = ProviderClientConfig;

const PRODSELLER_METADATA_RENAMES: MetadataKeyRenames = {
	requires_email_activation: "requiresEmailActivation",
	delivery_type: "deliveryType",
};

export class ProdSellerClient implements ProviderClient {
	private static readonly DEFAULT_BASE_URL = "https://prodseller.com/v1";
	private readonly http: ProviderHttpClient;

	constructor(config: ProdSellerClientConfig, fetchFn?: typeof fetch) {
		this.http = new ProviderHttpClient({
			...config,
			providerName: "ProdSeller",
			defaultBaseUrl: ProdSellerClient.DEFAULT_BASE_URL,
			fetchFn,
		});
	}

	/**
	 * Fetches the current live balance in USD/USDT from ProdSeller (GET /balance).
	 */
	public async getBalance(): Promise<UsdAmount> {
		const data = await this.http.requestJson("/balance", {
			method: "GET",
		});
		return this.http.extractUsdBalance(data);
	}

	/**
	 * Fetches and normalizes the ProdSeller product catalog (GET /products).
	 */
	public async fetchCatalog(): Promise<ProviderProductDto[]> {
		const data = await this.http.requestJson("/products", {
			method: "GET",
		});
		return normalizeProviderCatalog("ProdSeller", data, PRODSELLER_METADATA_RENAMES);
	}
}
```

#### Verified Code (`src/modules/provider/clients/pixverify.client.ts`)
```typescript
import type { UsdAmount } from "@/core/shared/money.vo";
import type {
	ProviderClient,
	ProviderClientConfig,
	ProviderProductDto,
} from "@/modules/provider/provider.client.interface";
import { ProviderHttpClient } from "@/modules/provider/clients/provider-http";
import { normalizeProviderCatalog, type MetadataKeyRenames } from "@/modules/provider/clients/catalog-normalizer";

export type PixVerifyClientConfig = ProviderClientConfig;

const PIXVERIFY_METADATA_RENAMES: MetadataKeyRenames = {
	service_type: "serviceType",
	type: "serviceType",
	verification_type: "verificationType",
};

export class PixVerifyClient implements ProviderClient {
	private static readonly DEFAULT_BASE_URL = "https://pixverify.shop/api/v1";
	private readonly http: ProviderHttpClient;

	constructor(config: PixVerifyClientConfig, fetchFn?: typeof fetch) {
		this.http = new ProviderHttpClient({
			...config,
			providerName: "PixVerify",
			defaultBaseUrl: PixVerifyClient.DEFAULT_BASE_URL,
			fetchFn,
		});
	}

	/**
	 * Fetches the current live balance in USD/USDT from PixVerify (GET /profile).
	 */
	public async getBalance(): Promise<UsdAmount> {
		const data = await this.http.requestJson("/profile", {
			method: "GET",
		});
		return this.http.extractUsdBalance(data);
	}

	/**
	 * Fetches and normalizes the PixVerify shop & verification catalog (GET /products).
	 */
	public async fetchCatalog(): Promise<ProviderProductDto[]> {
		const data = await this.http.requestJson("/products", {
			method: "GET",
		});
		return normalizeProviderCatalog("PixVerify", data, PIXVERIFY_METADATA_RENAMES);
	}
}
```

#### Code Walkthrough
- `extractArrayEnvelope()` locates the product array across top-level arrays, `{ products }`, `{ services }`, `{ items }`, `{ data }`, `{ result }`, and nested `data.{products,services,items}` while throwing `ProviderBadResponseError` if no array exists.
- `parseStockFlag()` checks boolean/numeric stock fields (`inStock`, `in_stock`, `available`, `stock`, `quantity`) plus string statuses (`out_of_stock`, `unavailable`, `inactive`, `disabled`).
- `extractProductMetadata()` copies nested `raw.metadata` and any non-core top-level keys (renaming provider-specific snake_case keys via `MetadataKeyRenames`), returning `null` if no extra flags exist.

---

### Step 5: Errors, Safe Enum Lookup, Repository & `ProviderCatalogService`

#### Context & Purpose
Implements cache-first catalog lookup, transactional upsert persistence, enum-safe slug resolution, and DI wiring.

#### Verified Code (`src/modules/provider/provider.errors.ts` — addition)
```typescript
export class ProviderDisabledError extends ProviderError {
	constructor(slug: string) {
		super(`Provider '${slug}' is currently disabled.`, "PROVIDER_DISABLED");
	}
}
```

#### Verified Code (`src/modules/provider/provider.repository.ts` — modified `findBySlug`)
```typescript
	public async findBySlug(slug: ProviderSlug | string, executor?: DbExecutor): Promise<Provider | null> {
		const normalized = slug.trim().toUpperCase();
		if (!providerSlugEnum.enumValues.includes(normalized as ProviderSlug)) {
			return null;
		}
		const db = this.getDb(executor);
		const [row] = await db
			.select()
			.from(providers)
			.where(eq(providers.slug, normalized as ProviderSlug))
			.limit(1);

		if (!row) {
			return null;
		}

		return this.mapToEntity(row);
	}
```

#### Verified Code (`src/modules/provider/provider-product.repository.interface.ts`)
```typescript
import type { ProviderProduct } from "@/modules/provider/provider-product.entity";
import type { ProviderProductDto } from "@/modules/provider/provider.client.interface";

export interface IProviderProductRepository<TExecutor = unknown> {
	findById(id: string, executor?: TExecutor): Promise<ProviderProduct | null>;
	listByProviderId(providerId: string, executor?: TExecutor): Promise<ProviderProduct[]>;
	upsertCatalog(
		providerId: string,
		items: ProviderProductDto[],
		syncedAt?: Date,
		executor?: TExecutor,
	): Promise<ProviderProduct[]>;
}
```

#### Verified Code (`src/modules/provider/provider-product.repository.ts`)
```typescript
import { injectable, inject } from "tsyringe";
import { and, asc, eq, notInArray, sql } from "drizzle-orm";
import { getDefaultDb, type DbClient } from "@/core/database/client";
import type { DbExecutor } from "@/core/database/types";
import { TOKENS } from "@/core/di/tokens";
import { providerProducts, type ProviderProductRow } from "@/modules/provider/provider.schema";
import { ProviderProduct } from "@/modules/provider/provider-product.entity";
import type { ProviderProductDto } from "@/modules/provider/provider.client.interface";
import type { IProviderProductRepository } from "@/modules/provider/provider-product.repository.interface";

@injectable()
export class DrizzleProviderProductRepository implements IProviderProductRepository<DbExecutor> {
	constructor(@inject(TOKENS.DbClient) private readonly defaultDb?: DbClient) {}

	private getDb(executor?: DbExecutor): DbExecutor {
		return executor ?? this.defaultDb ?? getDefaultDb();
	}

	public async findById(id: string, executor?: DbExecutor): Promise<ProviderProduct | null> {
		const db = this.getDb(executor);
		const [row] = await db.select().from(providerProducts).where(eq(providerProducts.id, id)).limit(1);
		return row ? this.mapToEntity(row) : null;
	}

	public async listByProviderId(providerId: string, executor?: DbExecutor): Promise<ProviderProduct[]> {
		const db = this.getDb(executor);
		const rows = await db
			.select()
			.from(providerProducts)
			.where(eq(providerProducts.providerId, providerId))
			.orderBy(asc(providerProducts.name), asc(providerProducts.externalProductId));
		return rows.map((row) => this.mapToEntity(row));
	}

	public async upsertCatalog(
		providerId: string,
		items: ProviderProductDto[],
		syncedAt: Date = new Date(),
		executor?: DbExecutor,
	): Promise<ProviderProduct[]> {
		const executeUpsert = async (tx: DbExecutor): Promise<ProviderProduct[]> => {
			// Deduplicate by externalProductId (last entry wins) to avoid ON CONFLICT affecting the same row twice
			const dedupedByExternalId = new Map<string, ProviderProductDto>();
			for (const item of items) {
				dedupedByExternalId.set(item.externalProductId, item);
			}
			const uniqueItems = Array.from(dedupedByExternalId.values());
			const externalIds = uniqueItems.map((item) => item.externalProductId);

			if (uniqueItems.length > 0) {
				await tx
					.insert(providerProducts)
					.values(
						uniqueItems.map((item) => ({
							providerId,
							externalProductId: item.externalProductId,
							name: item.name,
							description: item.description,
							rawPriceUsd: item.rawPriceUsd.toFixed(2),
							inStock: item.inStock,
							metadata: item.metadata,
							lastSyncedAt: syncedAt,
							updatedAt: syncedAt,
						})),
					)
					.onConflictDoUpdate({
						target: [providerProducts.providerId, providerProducts.externalProductId],
						set: {
							name: sql`excluded.name`,
							description: sql`excluded.description`,
							rawPriceUsd: sql`excluded.raw_price_usd`,
							inStock: sql`excluded.in_stock`,
							metadata: sql`excluded.metadata`,
							lastSyncedAt: sql`excluded.last_synced_at`,
							updatedAt: sql`excluded.updated_at`,
						},
					});
			}

			// Mark cached products absent from this full sync as out-of-stock without violating catalog_items FKs
			const absentFilter =
				externalIds.length > 0
					? and(
							eq(providerProducts.providerId, providerId),
							notInArray(providerProducts.externalProductId, externalIds),
						)
					: eq(providerProducts.providerId, providerId);

			await tx
				.update(providerProducts)
				.set({
					inStock: false,
					lastSyncedAt: syncedAt,
					updatedAt: syncedAt,
				})
				.where(absentFilter);

			return this.listByProviderId(providerId, tx);
		};

		if (executor) {
			return executeUpsert(executor);
		}

		const db = this.getDb();
		if ("transaction" in db && typeof db.transaction === "function") {
			return db.transaction((tx) => executeUpsert(tx));
		}
		return executeUpsert(db);
	}

	private mapToEntity(row: ProviderProductRow): ProviderProduct {
		return ProviderProduct.fromRow(row);
	}
}
```

#### Verified Code (`src/modules/provider/provider-catalog.service.ts`)
```typescript
import { injectable, inject } from "tsyringe";
import { TOKENS } from "@/core/di/tokens";
import type { DbClient } from "@/core/database/client";
import type { DbExecutor } from "@/core/database/types";
import type { Provider } from "@/modules/provider/provider.entity";
import type { ProviderSlug } from "@/modules/provider/provider.schema";
import type { ProviderProduct } from "@/modules/provider/provider-product.entity";
import type { IProviderProductRepository } from "@/modules/provider/provider-product.repository.interface";
import { ProviderService } from "@/modules/provider/provider.service";
import { ProviderDisabledError } from "@/modules/provider/provider.errors";
import { isValidUuid } from "@/core/shared/telegram.utils";

export interface GetProviderCatalogOptions {
	refresh?: boolean | undefined;
}

export interface ProviderCatalogResult {
	provider: Provider;
	products: ProviderProduct[];
	fromCache: boolean;
	syncedAt: Date | null;
}

export interface ProviderProductWithProvider {
	product: ProviderProduct;
	provider: Provider;
}

@injectable()
export class ProviderCatalogService {
	constructor(
		@inject(TOKENS.DbClient) private readonly db: DbClient,
		@inject(TOKENS.ProviderService) private readonly providerService: ProviderService,
		@inject(TOKENS.ProviderProductRepository)
		private readonly providerProductRepo: IProviderProductRepository<DbExecutor>,
	) {}

	/**
	 * Retrieves a provider's catalog from local cache, or performs a live API fetch & upsert
	 * when the cache is empty or `options.refresh` is true.
	 */
	public async getCatalog(
		slug: ProviderSlug | string,
		options?: GetProviderCatalogOptions,
		executor?: DbExecutor,
	): Promise<ProviderCatalogResult> {
		const normalizedSlug = slug.trim().toUpperCase();
		const provider = await this.providerService.getBySlugOrThrow(normalizedSlug, executor);
		const dbExecutor = executor ?? this.db;

		if (!options?.refresh) {
			const cached = await this.providerProductRepo.listByProviderId(provider.id, dbExecutor);
			if (cached.length > 0) {
				const latestSync = cached.reduce<Date>(
					(latest, item) => (item.lastSyncedAt.getTime() > latest.getTime() ? item.lastSyncedAt : latest),
					cached[0]!.lastSyncedAt,
				);
				return {
					provider,
					products: cached,
					fromCache: true,
					syncedAt: latestSync,
				};
			}
		}

		if (!provider.isEnabled) {
			throw new ProviderDisabledError(provider.slug);
		}

		const client = await this.providerService.getClient(provider.slug, dbExecutor);
		const incomingProducts = await client.fetchCatalog();
		const syncedAt = new Date();
		const persistedProducts = await this.providerProductRepo.upsertCatalog(
			provider.id,
			incomingProducts,
			syncedAt,
			executor,
		);

		return {
			provider,
			products: persistedProducts,
			fromCache: false,
			syncedAt,
		};
	}

	/**
	 * Looks up a cached ProviderProduct by UUID.
	 */
	public async getProductById(id: string, executor?: DbExecutor): Promise<ProviderProduct | null> {
		if (!isValidUuid(id)) {
			return null;
		}
		return this.providerProductRepo.findById(id, executor ?? this.db);
	}

	/**
	 * Looks up a cached ProviderProduct along with its parent Provider entity.
	 */
	public async getProductWithProvider(id: string, executor?: DbExecutor): Promise<ProviderProductWithProvider | null> {
		const dbExecutor = executor ?? this.db;
		const product = await this.getProductById(id, dbExecutor);
		if (!product) {
			return null;
		}
		const provider = await this.providerService.findById(product.providerId, dbExecutor);
		if (!provider) {
			return null;
		}
		return { product, provider };
	}
}
```

#### Verified Code (`src/core/di/tokens.ts`, `src/modules/provider/provider.module.ts`, `src/modules/provider/index.ts`)
```typescript
// Added to TOKENS in src/core/di/tokens.ts:
	ProviderRepository: Symbol("ProviderRepository"),
	ProviderProductRepository: Symbol("ProviderProductRepository"),
	ProviderRegistry: Symbol("ProviderRegistry"),
...
	ProviderService: Symbol("ProviderService"),
	ProviderCatalogService: Symbol("ProviderCatalogService"),
```

```typescript
// src/modules/provider/provider.module.ts
import type { DependencyContainer } from "tsyringe";
import { TOKENS } from "@/core/di/tokens";
import { DrizzleProviderRepository } from "./provider.repository";
import { DrizzleProviderProductRepository } from "./provider-product.repository";
import { ProviderRegistry } from "./provider.registry";
import { ProviderService } from "./provider.service";
import { ProviderCatalogService } from "./provider-catalog.service";

export function registerProviderModule(container: DependencyContainer): void {
	container.register(TOKENS.ProviderRepository, {
		useClass: DrizzleProviderRepository,
	});
	container.register(TOKENS.ProviderProductRepository, {
		useClass: DrizzleProviderProductRepository,
	});
	container.register(TOKENS.ProviderRegistry, {
		useValue: new ProviderRegistry(),
	});
	container.register(ProviderRegistry, {
		useToken: TOKENS.ProviderRegistry,
	});
	container.register(TOKENS.ProviderService, {
		useClass: ProviderService,
	});
	container.register(ProviderService, {
		useToken: TOKENS.ProviderService,
	});
	container.register(TOKENS.ProviderCatalogService, {
		useClass: ProviderCatalogService,
	});
	container.register(ProviderCatalogService, {
		useToken: TOKENS.ProviderCatalogService,
	});
}
```

```typescript
// src/modules/provider/index.ts
export * from "./provider.schema";
export * from "./provider.entity";
export * from "./provider-product.entity";
export * from "./provider.errors";
export * from "./provider.repository.interface";
export * from "./provider.repository";
export * from "./provider-product.repository.interface";
export * from "./provider-product.repository";
export * from "./provider.service";
export * from "./provider-catalog.service";
export * from "./provider.client.interface";
export * from "./provider.registry";
export * from "./provider.module";
export * from "./clients/prodseller.client";
export * from "./clients/pixverify.client";
```

#### Code Walkthrough
- `getProductById` validates UUID syntax with `isValidUuid(id)` before querying PostgreSQL so malformed callback payloads return `null` instead of throwing `22P02`.
- Registering `{ useToken: TOKENS.ProviderService }` and `{ useToken: TOKENS.ProviderCatalogService }` ensures resolving either the Symbol token or the class returns the exact same DI-wired graph (including any test `ProviderRegistry` override).

---

### Step 6: Shared Telegram Helpers & Admin Catalog Browser (`/provider_catalog`)

#### Context & Purpose
Centralizes Telegram Markdown fallback helpers in `telegram.utils.ts`, builds the paginated inline keyboards and product detail cards in `provider-catalog.keyboards.ts`, implements the `/provider_catalog` command and callbacks in `provider-catalog.handler.ts`, and mounts everything in `admin.composer.ts` and `bot-commands.ts`.

#### Verified Code (`src/core/shared/telegram.utils.ts` — added helpers)
```typescript
/**
 * Escapes characters that break Telegram legacy Markdown inside inline `code` spans.
 * Underscores and asterisks inside backticks are rendered literally by Telegram.
 */
export function escapeMarkdownCode(text: string): string {
	if (!text) {
		return "";
	}
	return text.replace(/([\\`])/g, "\\$1");
}
```
```typescript
/**
 * Strips legacy Telegram Markdown formatting characters for plain-text fallback delivery.
 */
export function stripTelegramMarkdown(text: string): string {
	return text.replace(/[*_`\\]/g, "");
}

/**
 * Executes a Telegram send/edit call with legacy Markdown formatting, falling back to plain text
 * if Telegram rejects entity parsing.
 */
export async function withMarkdownFallback(
	send: (parseMode: "Markdown" | undefined) => Promise<unknown>,
): Promise<void> {
	try {
		await send("Markdown");
	} catch (err: unknown) {
		if (err instanceof Error && err.message.includes("can't parse entities")) {
			await send(undefined);
			return;
		}
		throw err;
	}
}

/**
 * Replies to a context using Markdown formatting with automatic plain-text fallback on entity errors.
 */
export async function replyWithMarkdownFallback(
	ctx: Context,
	messageText: string,
	options?: {
		reply_markup?: Parameters<Context["reply"]>[1] extends infer O
			? O extends { reply_markup?: infer R }
				? R
				: never
			: never;
	},
): Promise<void> {
	await withMarkdownFallback((parseMode) =>
		parseMode
			? ctx.reply(messageText, { parse_mode: parseMode, ...options })
			: ctx.reply(stripTelegramMarkdown(messageText), options),
	);
}

/**
 * Edits a context's message using Markdown formatting with automatic plain-text fallback on entity errors.
 */
export async function editWithMarkdownFallback(
	ctx: Context,
	messageText: string,
	options?: {
		reply_markup?: Parameters<Context["editMessageText"]>[1] extends infer O
			? O extends { reply_markup?: infer R }
				? R
				: never
			: never;
	},
): Promise<void> {
	await withMarkdownFallback((parseMode) =>
		parseMode
			? ctx.editMessageText(messageText, { parse_mode: parseMode, ...options })
			: ctx.editMessageText(stripTelegramMarkdown(messageText), options),
	);
}
```

#### Verified Code (`src/bot/admin/handlers/providers.handler.ts` — simplified call sites)
```typescript
	await replyWithMarkdownFallback(ctx, messageText, { reply_markup: keyboard });
```
```typescript
	try {
		await editWithMarkdownFallback(ctx, messageText, { reply_markup: keyboard });
	} catch {
		// Ignore identical message ("message is not modified") or transient edit failures
	}
```

#### Verified Code (`src/bot/admin/keyboards/provider-catalog.keyboards.ts`)
```typescript
import { InlineKeyboard } from "grammy";
import type { Provider } from "@/modules/provider/provider.entity";
import type { ProviderProduct } from "@/modules/provider/provider-product.entity";
import type { ProviderCatalogResult } from "@/modules/provider/provider-catalog.service";
import { escapeMarkdown, escapeMarkdownCode } from "@/core/shared/telegram.utils";
import { formatPersianDateTime } from "@/core/shared/date.utils";

export const PROVIDER_CATALOG_PAGE_SIZE = 5;

export interface ProviderCatalogViewResult {
	messageText: string;
	keyboard: InlineKeyboard;
}

function truncateText(text: string, maxLength: number): string {
	if (text.length <= maxLength) {
		return text;
	}
	return `${text.slice(0, maxLength - 3)}...`;
}

/**
 * Builds the provider selection prompt shown when /provider_catalog is invoked without a slug argument.
 */
export function buildProviderCatalogPickerView(providers: Provider[]): ProviderCatalogViewResult {
	const keyboard = new InlineKeyboard();

	if (providers.length === 0) {
		return {
			messageText: "🔌 هیچ ارائه‌دهنده‌ای (Provider) در سیستم ثبت نشده است.",
			keyboard,
		};
	}

	for (const provider of providers) {
		const statusIcon = provider.isEnabled ? "✅" : "⏸️";
		keyboard.text(`${statusIcon} ${provider.name} (${provider.slug})`, `pcat:list:${provider.slug}:1`).row();
	}

	const sampleSlug = providers[0]!.slug;
	const messageText =
		`📦 *مرورگر کاتالوگ ارائه‌دهندگان*\n\n` +
		`لطفاً یکی از ارائه‌دهندگان زیر را انتخاب کنید یا دستور را به شکل زیر ارسال نمایید:\n` +
		`\`/provider_catalog ${sampleSlug}\``;

	return { messageText, keyboard };
}

/**
 * Builds the paginated list view and inline keyboard for a provider's catalog.
 */
export function buildProviderCatalogListView(result: ProviderCatalogResult, targetPage = 1): ProviderCatalogViewResult {
	const { provider, products, fromCache, syncedAt } = result;
	const totalCount = products.length;
	const totalPages = Math.max(1, Math.ceil(totalCount / PROVIDER_CATALOG_PAGE_SIZE));
	const page = Math.max(1, Math.min(targetPage, totalPages));
	const startIndex = (page - 1) * PROVIDER_CATALOG_PAGE_SIZE;
	const itemsOnPage = products.slice(startIndex, startIndex + PROVIDER_CATALOG_PAGE_SIZE);

	const sourceLabel = fromCache ? "کش محلی" : "دریافت زنده";
	let header =
		`📦 *کاتالوگ ارائه‌دهنده: ${escapeMarkdown(provider.name)}* (\`${provider.slug}\`)\n` +
		`🔄 منبع: ${sourceLabel} | صفحه ${page} از ${totalPages} (${totalCount} محصول)`;

	if (syncedAt) {
		header += `\n🕒 آخرین همگام‌سازی: ${formatPersianDateTime(syncedAt)}`;
	}
	if (!provider.isEnabled) {
		header += `\n⚠️ *این ارائه‌دهنده در حال حاضر غیرفعال است.*`;
	}

	const keyboard = new InlineKeyboard();

	if (totalCount === 0) {
		keyboard.text("🔄 به‌روزرسانی زنده", `pcat:refresh:${provider.slug}`);
		return {
			messageText: `${header}\n\nهیچ محصولی در کاتالوگ این ارائه‌دهنده یافت نشد.`,
			keyboard,
		};
	}

	const lines = itemsOnPage.map((product, index) => {
		const itemNumber = startIndex + index + 1;
		const stockLabel = product.inStock ? "✅ موجود" : "❌ ناموجود";
		const rawDesc = product.description ? truncateText(product.description, 100) : "—";
		const descText = rawDesc === "—" ? "—" : escapeMarkdown(rawDesc);

		return (
			`${itemNumber}. ${stockLabel} | *${escapeMarkdown(product.name)}*\n` +
			`   💵 قیمت عمده: \`$${product.rawPriceUsd.toFixed(2)}\`\n` +
			`   📝 توضیحات: ${descText}`
		);
	});

	for (const product of itemsOnPage) {
		const stockIcon = product.inStock ? "✅" : "❌";
		const buttonTitle = truncateText(product.name, 28);
		keyboard
			.text(`${stockIcon} ${buttonTitle} — $${product.rawPriceUsd.toFixed(2)}`, `pcat:view:${product.id}:${page}`)
			.row();
	}

	if (totalPages > 1) {
		if (page > 1) {
			keyboard.text("← صفحه قبل", `pcat:list:${provider.slug}:${page - 1}`);
		}
		if (page < totalPages) {
			keyboard.text("صفحه بعد →", `pcat:list:${provider.slug}:${page + 1}`);
		}
		keyboard.row();
	}

	keyboard.text("🔄 به‌روزرسانی زنده", `pcat:refresh:${provider.slug}`);

	return {
		messageText: `${header}\n\n${lines.join("\n\n")}`,
		keyboard,
	};
}

/**
 * Builds the detailed card view and inline keyboard for a single ProviderProduct.
 */
export function buildProviderProductDetailView(
	product: ProviderProduct,
	provider: Provider,
	page = 1,
): ProviderCatalogViewResult {
	const stockLabel = product.inStock ? "✅ موجود" : "❌ ناموجود";
	const descText = product.description ? escapeMarkdown(product.description) : "ندارد";

	let metadataBlock = "";
	if (product.metadata && Object.keys(product.metadata).length > 0) {
		const entries = Object.entries(product.metadata).map(([key, value]) => {
			const formattedValue = typeof value === "boolean" ? (value ? "بله" : "خیر") : String(value);
			return `• ${escapeMarkdown(key)}: \`${escapeMarkdownCode(formattedValue)}\``;
		});
		metadataBlock = `\n⚙️ *مشخصات فنی:*\n${entries.join("\n")}`;
	}

	const messageText =
		`📦 *جزئیات محصول ارائه‌دهنده*\n\n` +
		`🏢 ارائه‌دهنده: ${escapeMarkdown(provider.name)} (\`${provider.slug}\`)\n` +
		`🏷 نام محصول: *${escapeMarkdown(product.name)}*\n` +
		`🆔 شناسه خارجی: \`${escapeMarkdownCode(product.externalProductId)}\`\n` +
		`💵 قیمت عمده (دلار): *$${product.rawPriceUsd.toFixed(2)}*\n` +
		`📊 وضعیت موجودی: ${stockLabel}\n` +
		`📝 توضیحات: ${descText}` +
		metadataBlock +
		`\n🕒 آخرین همگام‌سازی: ${formatPersianDateTime(product.lastSyncedAt)}`;

	const keyboard = new InlineKeyboard().text("🔙 بازگشت به لیست", `pcat:list:${provider.slug}:${page}`);

	return { messageText, keyboard };
}
```

#### Verified Code (`src/bot/admin/handlers/provider-catalog.handler.ts`)
```typescript
import type { Context, InlineKeyboard } from "grammy";
import type { ProviderService } from "@/modules/provider/provider.service";
import type { ProviderCatalogService } from "@/modules/provider/provider-catalog.service";
import { ProviderDisabledError, ProviderError, ProviderNotFoundError } from "@/modules/provider/provider.errors";
import { isAdmin } from "@/bot/middleware/admin.middleware";
import { editWithMarkdownFallback, replyWithMarkdownFallback } from "@/core/shared/telegram.utils";
import {
	buildProviderCatalogListView,
	buildProviderCatalogPickerView,
	buildProviderProductDetailView,
} from "@/bot/admin/keyboards/provider-catalog.keyboards";

export interface ProviderCatalogHandlerOptions {
	adminIds?: string | Set<bigint> | undefined;
}

async function ensureAdminCallback(ctx: Context, options?: ProviderCatalogHandlerOptions): Promise<boolean> {
	if (isAdmin(ctx.from?.id, options?.adminIds)) {
		return true;
	}
	await ctx.answerCallbackQuery({
		text: "⛔ دسترسی غیرمجاز.",
		show_alert: true,
	});
	return false;
}

async function safeEditMarkdown(ctx: Context, messageText: string, keyboard: InlineKeyboard): Promise<void> {
	try {
		await editWithMarkdownFallback(ctx, messageText, { reply_markup: keyboard });
	} catch {
		// Ignore identical message ("message is not modified") or transient Telegram edit failures
	}
}

function formatCatalogFetchError(error: unknown, slug: string): string {
	if (error instanceof ProviderNotFoundError) {
		return `❌ ارائه‌دهنده‌ای با شناسه '${slug}' یافت نشد.`;
	}
	if (error instanceof ProviderDisabledError) {
		return `⛔ ارائه‌دهنده '${slug}' در حال حاضر غیرفعال است و دریافت زنده امکان‌پذیر نیست.`;
	}
	const message = error instanceof Error ? error.message : String(error);
	return `❌ خطا در دریافت کاتالوگ ارائه‌دهنده: ${message}`;
}

/**
 * Handles the /provider_catalog [<SLUG>] [refresh] Admin command.
 */
export async function handleProviderCatalogCommand(
	ctx: Context,
	providerCatalogService: ProviderCatalogService,
	providerService: ProviderService,
	options?: ProviderCatalogHandlerOptions,
): Promise<void> {
	if (!isAdmin(ctx.from?.id, options?.adminIds)) {
		await ctx.reply("⛔ دسترسی غیرمجاز. این دستور فقط برای مدیران سیستم قابل استفاده است.");
		return;
	}

	const rawArg =
		typeof ctx.match === "string" ? ctx.match : (ctx.message?.text ?? "").replace(/^\/provider_catalog(@\w+)?/i, "");
	const tokens = rawArg.trim().split(/\s+/).filter(Boolean);

	if (tokens.length === 0) {
		const providers = await providerService.listAll();
		const { messageText, keyboard } = buildProviderCatalogPickerView(providers);
		await replyWithMarkdownFallback(ctx, messageText, { reply_markup: keyboard });
		return;
	}

	const slug = tokens[0]!.toUpperCase();
	const refreshFlag = tokens[1]?.toLowerCase();
	const refresh = refreshFlag === "refresh" || refreshFlag === "--refresh";

	try {
		const result = await providerCatalogService.getCatalog(slug, { refresh });
		const { messageText, keyboard } = buildProviderCatalogListView(result, 1);
		await replyWithMarkdownFallback(ctx, messageText, { reply_markup: keyboard });
	} catch (error) {
		await ctx.reply(formatCatalogFetchError(error, slug));
	}
}

/**
 * Handles pagination / provider selection callbacks: pcat:list:<SLUG>:<page>.
 */
export async function handleProviderCatalogListCallback(
	ctx: Context,
	providerCatalogService: ProviderCatalogService,
	options?: ProviderCatalogHandlerOptions,
): Promise<void> {
	if (!(await ensureAdminCallback(ctx, options))) {
		return;
	}

	const match = ctx.callbackQuery?.data?.match(/^pcat:list:([^:]+):(\d+)$/);
	if (!match || !match[1] || !match[2]) {
		await ctx.answerCallbackQuery({ text: "⚠️ درخواست نامعتبر است.", show_alert: true });
		return;
	}

	const slug = match[1].toUpperCase();
	const page = parseInt(match[2], 10);

	try {
		const result = await providerCatalogService.getCatalog(slug);
		const { messageText, keyboard } = buildProviderCatalogListView(result, page);
		await safeEditMarkdown(ctx, messageText, keyboard);
		await ctx.answerCallbackQuery();
	} catch (error) {
		await ctx.answerCallbackQuery({
			text: formatCatalogFetchError(error, slug),
			show_alert: true,
		});
	}
}

/**
 * Handles live refresh callbacks: pcat:refresh:<SLUG>.
 */
export async function handleProviderCatalogRefreshCallback(
	ctx: Context,
	providerCatalogService: ProviderCatalogService,
	options?: ProviderCatalogHandlerOptions,
): Promise<void> {
	if (!(await ensureAdminCallback(ctx, options))) {
		return;
	}

	const match = ctx.callbackQuery?.data?.match(/^pcat:refresh:([^:]+)$/);
	if (!match || !match[1]) {
		await ctx.answerCallbackQuery({ text: "⚠️ درخواست نامعتبر است.", show_alert: true });
		return;
	}

	const slug = match[1].toUpperCase();

	try {
		const result = await providerCatalogService.getCatalog(slug, { refresh: true });
		const { messageText, keyboard } = buildProviderCatalogListView(result, 1);
		await safeEditMarkdown(ctx, messageText, keyboard);
		await ctx.answerCallbackQuery({
			text: "✅ کاتالوگ از وب‌سرویس به‌روزرسانی شد.",
		});
	} catch (error) {
		const alertMessage =
			error instanceof ProviderError
				? formatCatalogFetchError(error, slug)
				: "❌ خطا در ارتباط با وب‌سرویس ارائه‌دهنده.";
		await ctx.answerCallbackQuery({
			text: alertMessage.slice(0, 190),
			show_alert: true,
		});
	}
}

/**
 * Handles product detail card callbacks: pcat:view:<productId>[:<page>].
 */
export async function handleProviderCatalogViewCallback(
	ctx: Context,
	providerCatalogService: ProviderCatalogService,
	options?: ProviderCatalogHandlerOptions,
): Promise<void> {
	if (!(await ensureAdminCallback(ctx, options))) {
		return;
	}

	const match = ctx.callbackQuery?.data?.match(/^pcat:view:([^:]+)(?::(\d+))?$/);
	if (!match || !match[1]) {
		await ctx.answerCallbackQuery({ text: "⚠️ شناسه محصول نامعتبر است.", show_alert: true });
		return;
	}

	const productId = match[1];
	const page = match[2] ? parseInt(match[2], 10) : 1;

	const found = await providerCatalogService.getProductWithProvider(productId);
	if (!found) {
		await ctx.answerCallbackQuery({
			text: "⚠️ محصول مورد نظر یافت نشد.",
			show_alert: true,
		});
		return;
	}

	const { messageText, keyboard } = buildProviderProductDetailView(found.product, found.provider, page);
	await safeEditMarkdown(ctx, messageText, keyboard);
	await ctx.answerCallbackQuery();
}
```

#### Verified Code (`src/bot/admin/admin.composer.ts` & `src/bot/commands/bot-commands.ts` — additions)
```typescript
// In AdminComposerOptions & createAdminComposer():
	providerCatalogService?: ProviderCatalogService | undefined;
```
```typescript
	const providerService =
		options?.providerService ??
		(container?.isRegistered(TOKENS.ProviderService) || container?.isRegistered(ProviderService)
			? container.resolve<ProviderService>(
					container.isRegistered(TOKENS.ProviderService) ? TOKENS.ProviderService : ProviderService,
				)
			: undefined);
	const providerCatalogService =
		options?.providerCatalogService ??
		(container?.isRegistered(TOKENS.ProviderCatalogService) || container?.isRegistered(ProviderCatalogService)
			? container.resolve<ProviderCatalogService>(
					container.isRegistered(TOKENS.ProviderCatalogService)
						? TOKENS.ProviderCatalogService
						: ProviderCatalogService,
				)
			: undefined);
```
```typescript
	composer.command("provider_catalog", async (ctx) => {
		if (providerCatalogService && providerService) {
			await handleProviderCatalogCommand(ctx, providerCatalogService, providerService, {
				adminIds: options?.adminIds,
			});
		}
	});
```
```typescript
	composer.callbackQuery(/^pcat:list:([^:]+):(\d+)$/, adminAuth, async (ctx) => {
		if (providerCatalogService) {
			await handleProviderCatalogListCallback(ctx, providerCatalogService, {
				adminIds: options?.adminIds,
			});
		}
	});

	composer.callbackQuery(/^pcat:refresh:([^:]+)$/, adminAuth, async (ctx) => {
		if (providerCatalogService) {
			await handleProviderCatalogRefreshCallback(ctx, providerCatalogService, {
				adminIds: options?.adminIds,
			});
		}
	});

	composer.callbackQuery(/^pcat:view:([^:]+)(?::(\d+))?$/, adminAuth, async (ctx) => {
		if (providerCatalogService) {
			await handleProviderCatalogViewCallback(ctx, providerCatalogService, {
				adminIds: options?.adminIds,
			});
		}
	});
```
```typescript
// Added to ADMIN_BOT_COMMANDS in src/bot/commands/bot-commands.ts:
	{
		command: "provider_catalog",
		description: "📋 مرور کاتالوگ محصولات ارائه‌دهنده",
	},
```

#### Code Walkthrough
- **64-byte Telegram callback budget**: Callback prefixes use short `pcat:` namespaces (`pcat:view:<uuid>:<page>` is ~48 bytes, safely below Telegram's 64-byte callback limit), while passing `<page>` so `[🔙 بازگشت به لیست]` returns the Admin to the exact page they tapped from.
- **No-arg discoverability**: Running `/provider_catalog` without a slug renders `buildProviderCatalogPickerView`, letting Admins tap `PRODSELLER` or `PIXVERIFY` directly.

---

## 5. Verification & Testing (TDD Walkthrough)

### Seam & Test Strategy
We verified each slice at its public seam:
1. **PostgreSQL Migration Seam (`tests/core/database/migrations.test.ts`)**: Runs real Drizzle migrations against PostgreSQL and verifies `provider_products` columns/defaults/FK, composite `UNIQUE(provider_id, external_product_id)` enforcement (rejecting duplicates within one provider while allowing identical external IDs across providers), and nullable `catalog_items.provider_product_id` preserving internal items.
2. **HTTP Adapter Seam (`prodseller.client.test.ts` & `pixverify.client.test.ts`)**: Injects `mockFetch` at the HTTP boundary to verify `GET /products`, `X-API-Key`, envelope/stock/price/metadata normalization (including numeric `0`/`1` stock flags), and `ProviderBadResponseError` / HTTP error mappings.
3. **Caching Service Seam (`provider-catalog.service.test.ts`)**: Wires `ProviderCatalogService` against real PostgreSQL and a mocked `ProviderRegistry` client to assert cache-miss ingestion, cache-hit zero-HTTP reuse, transactional refresh upserts, FK-safe out-of-stock deactivation of removed items, enum-safe unknown-slug handling, and disabled-provider isolation.
4. **Telegram Bot Seam (`tests/bot/admin/provider-catalog.test.ts`)**: Uses `createBot()` with mocked Telegram `fetch` and mocked upstream provider `fetch` over real PostgreSQL to verify Admin RBAC, provider picker, paginated inline keyboard navigation, out-of-stock indicators (`❌ ناموجود`), detailed product card rendering, and live refresh error handling.

### Verified Test Code

#### Migration Tests (`tests/core/database/migrations.test.ts` — additions)
```typescript
		expect(tableNames).toContain("provider_products");
```
```typescript
	it("creates the provider_products table with required columns, FK, and unique (provider_id, external_product_id) constraint", async () => {
		const res = await pool.query(`
      SELECT column_name, data_type, udt_name, is_nullable, column_default
      FROM information_schema.columns
      WHERE table_name = 'provider_products'
    `);
		const cols = Object.fromEntries(
			res.rows.map((r) => [
				r.column_name,
				{
					type: r.data_type,
					udt: r.udt_name,
					nullable: r.is_nullable,
					default: r.column_default,
				},
			]),
		);

		expect(cols["id"]).toEqual({
			type: "uuid",
			udt: "uuid",
			nullable: "NO",
			default: "gen_random_uuid()",
		});
		expect(cols["provider_id"]).toEqual({
			type: "uuid",
			udt: "uuid",
			nullable: "NO",
			default: null,
		});
		expect(cols["external_product_id"]).toEqual({
			type: "character varying",
			udt: "varchar",
			nullable: "NO",
			default: null,
		});
		expect(cols["name"]).toEqual({
			type: "character varying",
			udt: "varchar",
			nullable: "NO",
			default: null,
		});
		expect(cols["description"]).toEqual({
			type: "text",
			udt: "text",
			nullable: "YES",
			default: null,
		});
		expect(cols["raw_price_usd"]).toEqual({
			type: "numeric",
			udt: "numeric",
			nullable: "NO",
			default: null,
		});
		expect(cols["in_stock"]).toEqual({
			type: "boolean",
			udt: "bool",
			nullable: "NO",
			default: "true",
		});
		expect(cols["metadata"]).toEqual({
			type: "jsonb",
			udt: "jsonb",
			nullable: "YES",
			default: null,
		});
		expect(cols["last_synced_at"]?.type).toBe("timestamp with time zone");
		expect(cols["last_synced_at"]?.nullable).toBe("NO");
		expect(cols["created_at"]?.type).toBe("timestamp with time zone");
		expect(cols["created_at"]?.nullable).toBe("NO");
		expect(cols["updated_at"]?.type).toBe("timestamp with time zone");
		expect(cols["updated_at"]?.nullable).toBe("NO");

		// Verify FK to providers.id
		const fks = await pool.query(`
      SELECT
        kcu.column_name,
        ccu.table_name AS foreign_table_name,
        ccu.column_name AS foreign_column_name
      FROM information_schema.table_constraints AS tc
      JOIN information_schema.key_column_usage AS kcu
        ON tc.constraint_name = kcu.constraint_name
        AND tc.table_schema = kcu.table_schema
      JOIN information_schema.constraint_column_usage AS ccu
        ON ccu.constraint_name = tc.constraint_name
        AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY'
        AND tc.table_name = 'provider_products'
    `);
		const fkMap = Object.fromEntries(
			fks.rows.map((r) => [r.column_name, { table: r.foreign_table_name, col: r.foreign_column_name }]),
		);
		expect(fkMap["provider_id"]).toEqual({ table: "providers", col: "id" });

		// Verify composite UNIQUE constraint on (provider_id, external_product_id)
		const p1Res = await pool.query(`
      INSERT INTO providers (slug, name, encrypted_api_key, base_url, default_margin_pct, balance_threshold_usd)
      VALUES ('PRODSELLER', 'ProdSeller', '{}', 'https://prodseller.com/v1', 20.00, 50.00)
      RETURNING id
    `);
		const p1Id = p1Res.rows[0].id;

		const p2Res = await pool.query(`
      INSERT INTO providers (slug, name, encrypted_api_key, base_url, default_margin_pct, balance_threshold_usd)
      VALUES ('PIXVERIFY', 'PixVerify', '{}', 'https://pixverify.shop/api/v1', 25.00, 40.00)
      RETURNING id
    `);
		const p2Id = p2Res.rows[0].id;

		await pool.query(`
      INSERT INTO provider_products (provider_id, external_product_id, name, raw_price_usd)
      VALUES ('${p1Id}', 'prod_1', 'Canva Pro', 3.50)
    `);

		// Duplicate (provider_id, external_product_id) must fail
		await expect(
			pool.query(`
        INSERT INTO provider_products (provider_id, external_product_id, name, raw_price_usd)
        VALUES ('${p1Id}', 'prod_1', 'Canva Pro Duplicate', 4.00)
      `),
		).rejects.toThrow();

		// Same external_product_id for a different provider must succeed
		await expect(
			pool.query(`
        INSERT INTO provider_products (provider_id, external_product_id, name, raw_price_usd)
        VALUES ('${p2Id}', 'prod_1', 'PixVerify Item', 5.00)
      `),
		).resolves.toBeDefined();
	});

	it("adds nullable provider_product_id FK on catalog_items without breaking existing items", async () => {
		const res = await pool.query(`
      SELECT column_name, data_type, udt_name, is_nullable
      FROM information_schema.columns
      WHERE table_name = 'catalog_items'
    `);
		const cols = Object.fromEntries(
			res.rows.map((r) => [r.column_name, { type: r.data_type, udt: r.udt_name, nullable: r.is_nullable }]),
		);

		expect(cols["provider_product_id"]).toEqual({
			type: "uuid",
			udt: "uuid",
			nullable: "YES",
		});

		const fks = await pool.query(`
      SELECT
        kcu.column_name,
        ccu.table_name AS foreign_table_name,
        ccu.column_name AS foreign_column_name
      FROM information_schema.table_constraints AS tc
      JOIN information_schema.key_column_usage AS kcu
        ON tc.constraint_name = kcu.constraint_name
        AND tc.table_schema = kcu.table_schema
      JOIN information_schema.constraint_column_usage AS ccu
        ON ccu.constraint_name = tc.constraint_name
        AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY'
        AND tc.table_name = 'catalog_items'
    `);
		const fkMap = Object.fromEntries(
			fks.rows.map((r) => [r.column_name, { table: r.foreign_table_name, col: r.foreign_column_name }]),
		);
		expect(fkMap["provider_product_id"]).toEqual({ table: "provider_products", col: "id" });

		// Existing internal catalog item (provider_product_id = NULL) continues to work cleanly
		const internalItemRes = await pool.query(`
      INSERT INTO catalog_items (name, usd_price)
      VALUES ('Internal Gift Card', 10.00)
      RETURNING id, provider_product_id
    `);
		expect(internalItemRes.rows[0].provider_product_id).toBeNull();

		// Linked provider catalog item also inserts cleanly
		const provRes = await pool.query(`
      INSERT INTO providers (slug, name, encrypted_api_key, base_url, default_margin_pct, balance_threshold_usd)
      VALUES ('PRODSELLER', 'ProdSeller', '{}', 'https://prodseller.com/v1', 20.00, 50.00)
      RETURNING id
    `);
		const ppRes = await pool.query(`
      INSERT INTO provider_products (provider_id, external_product_id, name, raw_price_usd)
      VALUES ('${provRes.rows[0].id}', 'canva_1y', 'Canva 1Y', 4.00)
      RETURNING id
    `);
		const linkedItemRes = await pool.query(`
      INSERT INTO catalog_items (name, usd_price, provider_product_id)
      VALUES ('Canva Pro 1Y', 4.80, '${ppRes.rows[0].id}')
      RETURNING id, provider_product_id
    `);
		expect(linkedItemRes.rows[0].provider_product_id).toBe(ppRes.rows[0].id);
	});
```

#### ProdSeller & PixVerify Catalog Tests (`prodseller.client.test.ts` & `pixverify.client.test.ts` — `Slice 3`)
```typescript
// tests/modules/provider/prodseller.client.test.ts (Slice 3)
	describe("Slice 3: fetchCatalog()", () => {
		it("fetches GET /products with X-API-Key and normalizes ProdSeller catalog entries into ProviderProductDto[]", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						products: [
							{
								id: "ps_win11_pro",
								name: "Windows 11 Pro Retail Key",
								description: "Instant license key delivery",
								price: 4.5,
								inStock: true,
								requiresEmailActivation: false,
								category: "licenses",
							},
							{
								product_id: 204,
								title: "Canva Pro 1 Year",
								price_usd: "3.25",
								available: 0,
								requires_email_activation: true,
								delivery_type: "async_activation",
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);

			const client = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			const catalog = await client.fetchCatalog();

			expect(mockFetch).toHaveBeenCalledTimes(1);
			const [url, init] = mockFetch.mock.calls[0]!;
			expect(url).toBe("https://prodseller.com/v1/products");
			expect(init?.method).toBe("GET");
			expect((init?.headers as Headers).get("X-API-Key")).toBe(dummyApiKey);

			expect(catalog).toHaveLength(2);
			expect(catalog[0]!.externalProductId).toBe("ps_win11_pro");
			expect(catalog[0]!.name).toBe("Windows 11 Pro Retail Key");
			expect(catalog[0]!.description).toBe("Instant license key delivery");
			expect(catalog[0]!.rawPriceUsd).toBeInstanceOf(UsdAmount);
			expect(catalog[0]!.rawPriceUsd.toFixed(2)).toBe("4.50");
			expect(catalog[0]!.inStock).toBe(true);
			expect(catalog[0]!.metadata).toEqual({
				requiresEmailActivation: false,
				category: "licenses",
			});

			expect(catalog[1]!.externalProductId).toBe("204");
			expect(catalog[1]!.name).toBe("Canva Pro 1 Year");
			expect(catalog[1]!.description).toBeNull();
			expect(catalog[1]!.rawPriceUsd.toFixed(2)).toBe("3.25");
			expect(catalog[1]!.inStock).toBe(false);
			expect(catalog[1]!.metadata).toEqual({
				requiresEmailActivation: true,
				deliveryType: "async_activation",
			});
		});

		it("supports top-level array, { data: [...] } envelope, and empty catalogs", async () => {
			const arrayFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify([
						{
							id: "sku-1",
							name: "Office 365",
							description: "  ",
							rawPriceUsd: "12.00",
							stock: 15,
						},
					]),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);
			const client1 = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, arrayFetch);
			const items1 = await client1.fetchCatalog();
			expect(items1).toHaveLength(1);
			expect(items1[0]!.description).toBeNull();
			expect(items1[0]!.inStock).toBe(true);
			expect(items1[0]!.metadata).toBeNull();

			const emptyFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ data: [] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
			const client2 = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, emptyFetch);
			expect(await client2.fetchCatalog()).toEqual([]);
		});

		it("propagates HTTP error mappings and rejects malformed catalog entries with ProviderBadResponseError", async () => {
			const authFetch = vi.fn().mockResolvedValue(new Response("Unauthorized", { status: 401 }));
			const authClient = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, authFetch);
			await expect(authClient.fetchCatalog()).rejects.toThrow(ProviderAuthError);

			const badEnvelopeFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ status: "ok" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
			const badEnvelopeClient = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, badEnvelopeFetch);
			await expect(badEnvelopeClient.fetchCatalog()).rejects.toThrow(ProviderBadResponseError);

			const badPriceFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ products: [{ id: "p1", name: "Broken", price: -1 }] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
			const badPriceClient = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, badPriceFetch);
			await expect(badPriceClient.fetchCatalog()).rejects.toThrow(ProviderBadResponseError);

			const missingIdFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ products: [{ name: "No ID", price: 5 }] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
			const missingIdClient = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, missingIdFetch);
			await expect(missingIdClient.fetchCatalog()).rejects.toThrow(ProviderBadResponseError);
		});
	});
```

```typescript
// tests/modules/provider/pixverify.client.test.ts (Slice 3)
	describe("Slice 3: fetchCatalog()", () => {
		it("fetches GET /products with X-API-Key and normalizes PixVerify shop & verification entries", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						products: [
							{
								id: "pv_chatgpt_acc",
								name: "ChatGPT Plus Account",
								description: "Pre-stocked email|password|totp account",
								price_usd: "6.50",
								in_stock: true,
								service_type: "shop",
							},
							{
								service_id: "pv_google_one_vip",
								name: "Google One 2TB VIP Verification",
								details: "Requires buyer Gmail credentials",
								price: 4.0,
								available: 0,
								type: "verification",
								verification_type: "GOOGLE_ONE",
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey }, mockFetch);
			const catalog = await client.fetchCatalog();

			expect(mockFetch).toHaveBeenCalledTimes(1);
			const [url, init] = mockFetch.mock.calls[0]!;
			expect(url).toBe("https://pixverify.shop/api/v1/products");
			expect(init?.method).toBe("GET");
			expect((init?.headers as Headers).get("X-API-Key")).toBe(dummyApiKey);

			expect(catalog).toHaveLength(2);
			expect(catalog[0]!.externalProductId).toBe("pv_chatgpt_acc");
			expect(catalog[0]!.name).toBe("ChatGPT Plus Account");
			expect(catalog[0]!.description).toBe("Pre-stocked email|password|totp account");
			expect(catalog[0]!.rawPriceUsd).toBeInstanceOf(UsdAmount);
			expect(catalog[0]!.rawPriceUsd.toFixed(2)).toBe("6.50");
			expect(catalog[0]!.inStock).toBe(true);
			expect(catalog[0]!.metadata).toEqual({
				serviceType: "shop",
			});

			expect(catalog[1]!.externalProductId).toBe("pv_google_one_vip");
			expect(catalog[1]!.name).toBe("Google One 2TB VIP Verification");
			expect(catalog[1]!.description).toBe("Requires buyer Gmail credentials");
			expect(catalog[1]!.rawPriceUsd.toFixed(2)).toBe("4.00");
			expect(catalog[1]!.inStock).toBe(false);
			expect(catalog[1]!.metadata).toEqual({
				serviceType: "verification",
				verificationType: "GOOGLE_ONE",
			});
		});

		it("supports { services: [...] } envelope and status-based out-of-stock indicators", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						services: [
							{
								code: "PV-YT-FAM",
								title: "YouTube Premium Invite",
								cost: "2.25",
								status: "out_of_stock",
							},
							{
								code: "PV-SPOTIFY",
								title: "Spotify Duo",
								rate: 3.1,
								status: "active",
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			const catalog = await client.fetchCatalog();

			expect(catalog).toHaveLength(2);
			expect(catalog[0]!.externalProductId).toBe("PV-YT-FAM");
			expect(catalog[0]!.inStock).toBe(false);
			expect(catalog[1]!.externalProductId).toBe("PV-SPOTIFY");
			expect(catalog[1]!.rawPriceUsd.toFixed(2)).toBe("3.10");
			expect(catalog[1]!.inStock).toBe(true);
		});

		it("handles numeric 0/1 boolean stock flags and preserves arbitrary top-level provider metadata flags", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						products: [
							{
								id: "pv_num_zero",
								name: "Out of stock numeric flag",
								price: 5.0,
								in_stock: 0,
								durationDays: 30,
								region: "US",
							},
							{
								id: "pv_num_one",
								name: "In stock numeric flag",
								price: 5.0,
								inStock: 1,
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			const catalog = await client.fetchCatalog();

			expect(catalog[0]!.inStock).toBe(false);
			expect(catalog[0]!.metadata).toEqual({
				durationDays: 30,
				region: "US",
			});
			expect(catalog[1]!.inStock).toBe(true);
			expect(catalog[1]!.metadata).toBeNull();
		});

		it("throws appropriate ProviderError subclasses on HTTP 403/429/500 and malformed catalog responses", async () => {
			const forbiddenFetch = vi.fn().mockResolvedValue(new Response("Forbidden", { status: 403 }));
			const client1 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, forbiddenFetch);
			await expect(client1.fetchCatalog()).rejects.toThrow(ProviderAuthError);

			const rateLimitFetch = vi.fn().mockResolvedValue(new Response("Too Many Requests", { status: 429 }));
			const client2 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, rateLimitFetch);
			await expect(client2.fetchCatalog()).rejects.toThrow(ProviderRateLimitError);

			const serverErrorFetch = vi.fn().mockResolvedValue(new Response("Error", { status: 500 }));
			const client3 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, serverErrorFetch);
			await expect(client3.fetchCatalog()).rejects.toThrow(ProviderServerError);

			const badCatalogFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ products: [{ id: "p1", name: "Bad", price: "not-num" }] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
			const client4 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, badCatalogFetch);
			await expect(client4.fetchCatalog()).rejects.toThrow(ProviderBadResponseError);
		});
	});
```

#### `ProviderCatalogService` Integration Tests (`tests/modules/provider/provider-catalog.service.test.ts`)
```typescript
import { describe, it, expect, beforeEach, vi } from "vitest";
import { setupTestDatabase } from "@tests/helpers/test-db";
import { TOKENS } from "@/core/di/tokens";
import { createAppContainer } from "@/core/di/container";
import { ProviderService } from "@/modules/provider/provider.service";
import { ProviderCatalogService } from "@/modules/provider/provider-catalog.service";
import { ProviderRegistry } from "@/modules/provider/provider.registry";
import { ProviderDisabledError, ProviderNotFoundError } from "@/modules/provider/provider.errors";
import { providerProducts } from "@/modules/provider/provider.schema";
import { catalogItems } from "@/modules/catalog/catalog.schema";
import { UsdAmount } from "@/core/shared/money.vo";
import type { ProviderProductDto } from "@/modules/provider/provider.client.interface";
import { eq } from "drizzle-orm";

describe("ProviderCatalogService (Ingestion & Caching)", () => {
	const { db } = setupTestDatabase();

	let fetchCatalogMock: ReturnType<typeof vi.fn<() => Promise<ProviderProductDto[]>>>;
	let providerService: ProviderService;
	let catalogService: ProviderCatalogService;

	beforeEach(() => {
		fetchCatalogMock = vi.fn<() => Promise<ProviderProductDto[]>>();
		const registry = ProviderRegistry.createEmpty()
			.register("PRODSELLER", () => ({
				getBalance: async () => new UsdAmount("100.00"),
				fetchCatalog: fetchCatalogMock,
			}))
			.register("PIXVERIFY", () => ({
				getBalance: async () => new UsdAmount("80.00"),
				fetchCatalog: fetchCatalogMock,
			}));

		const container = createAppContainer({
			dbClient: db,
			providerRegistry: registry,
			child: true,
		});

		providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		catalogService = container.resolve<ProviderCatalogService>(TOKENS.ProviderCatalogService);
	});

	async function registerProdSeller(isEnabled = true) {
		return providerService.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller Wholesale",
			apiKey: "psk_test_123",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
			isEnabled,
		});
	}

	it("fetches and caches provider products on first lookup when cache is empty", async () => {
		const provider = await registerProdSeller();
		fetchCatalogMock.mockResolvedValueOnce([
			{
				externalProductId: "win11_pro",
				name: "Windows 11 Pro",
				description: "Retail key",
				rawPriceUsd: new UsdAmount("4.50"),
				inStock: true,
				metadata: { requiresEmailActivation: false },
			},
			{
				externalProductId: "canva_1y",
				name: "Canva Pro 1Y",
				description: null,
				rawPriceUsd: new UsdAmount("3.00"),
				inStock: false,
				metadata: { requiresEmailActivation: true },
			},
		]);

		const result = await catalogService.getCatalog("prodseller");

		expect(fetchCatalogMock).toHaveBeenCalledTimes(1);
		expect(result.fromCache).toBe(false);
		expect(result.provider.id).toBe(provider.id);
		expect(result.syncedAt).toBeInstanceOf(Date);
		expect(result.products).toHaveLength(2);

		// Sorted deterministically by name
		expect(result.products[0]!.externalProductId).toBe("canva_1y");
		expect(result.products[0]!.inStock).toBe(false);
		expect(result.products[0]!.rawPriceUsd.toFixed(2)).toBe("3.00");
		expect(result.products[0]!.metadata).toEqual({ requiresEmailActivation: true });

		expect(result.products[1]!.externalProductId).toBe("win11_pro");
		expect(result.products[1]!.inStock).toBe(true);

		// Verify DB persistence
		const rows = await db.select().from(providerProducts).where(eq(providerProducts.providerId, provider.id));
		expect(rows).toHaveLength(2);
	});

	it("returns cached products without calling external API on subsequent lookups", async () => {
		await registerProdSeller();
		fetchCatalogMock.mockResolvedValueOnce([
			{
				externalProductId: "sku_1",
				name: "Adobe CC",
				description: "1 month license",
				rawPriceUsd: new UsdAmount("9.99"),
				inStock: true,
				metadata: null,
			},
		]);

		const first = await catalogService.getCatalog("PRODSELLER");
		expect(first.fromCache).toBe(false);
		expect(fetchCatalogMock).toHaveBeenCalledTimes(1);

		const second = await catalogService.getCatalog("PRODSELLER");
		expect(second.fromCache).toBe(true);
		expect(second.products).toHaveLength(1);
		expect(second.products[0]!.id).toBe(first.products[0]!.id);
		expect(fetchCatalogMock).toHaveBeenCalledTimes(1);
	});

	it("updates existing rows, inserts new rows, deduplicates duplicates, and marks removed products out of stock on live refresh without breaking catalog_items FKs", async () => {
		const provider = await registerProdSeller();
		fetchCatalogMock.mockResolvedValueOnce([
			{
				externalProductId: "sku_keep",
				name: "Keep Item",
				description: "Old desc",
				rawPriceUsd: new UsdAmount("5.00"),
				inStock: true,
				metadata: null,
			},
			{
				externalProductId: "sku_removed",
				name: "Removed Item",
				description: "Will be omitted",
				rawPriceUsd: new UsdAmount("7.00"),
				inStock: true,
				metadata: null,
			},
		]);

		const initial = await catalogService.getCatalog("PRODSELLER");
		const keptProduct = initial.products.find((p) => p.externalProductId === "sku_keep")!;
		const removedProduct = initial.products.find((p) => p.externalProductId === "sku_removed")!;

		// Link a catalog_item to sku_removed to verify FK integrity is preserved on refresh
		await db.insert(catalogItems).values({
			name: "Mapped Removed Item",
			usdPrice: "8.40",
			isActive: true,
			providerProductId: removedProduct.id,
		});

		// Refresh returns updated sku_keep (with duplicate id in payload) + new sku_new, omitting sku_removed
		fetchCatalogMock.mockResolvedValueOnce([
			{
				externalProductId: "sku_keep",
				name: "Keep Item Stale",
				description: "Stale",
				rawPriceUsd: new UsdAmount("5.00"),
				inStock: true,
				metadata: null,
			},
			{
				externalProductId: "sku_keep",
				name: "Keep Item Updated",
				description: "New desc",
				rawPriceUsd: new UsdAmount("6.25"),
				inStock: false,
				metadata: { updated: true },
			},
			{
				externalProductId: "sku_new",
				name: "New Item",
				description: "Freshly added",
				rawPriceUsd: new UsdAmount("2.50"),
				inStock: true,
				metadata: null,
			},
		]);

		const refreshed = await catalogService.getCatalog("PRODSELLER", { refresh: true });

		expect(fetchCatalogMock).toHaveBeenCalledTimes(2);
		expect(refreshed.fromCache).toBe(false);
		expect(refreshed.products).toHaveLength(3);

		const updatedKeep = refreshed.products.find((p) => p.externalProductId === "sku_keep")!;
		expect(updatedKeep.id).toBe(keptProduct.id);
		expect(updatedKeep.name).toBe("Keep Item Updated");
		expect(updatedKeep.description).toBe("New desc");
		expect(updatedKeep.rawPriceUsd.toFixed(2)).toBe("6.25");
		expect(updatedKeep.inStock).toBe(false);
		expect(updatedKeep.metadata).toEqual({ updated: true });

		const markedOutOfStock = refreshed.products.find((p) => p.externalProductId === "sku_removed")!;
		expect(markedOutOfStock.id).toBe(removedProduct.id);
		expect(markedOutOfStock.inStock).toBe(false);

		const insertedNew = refreshed.products.find((p) => p.externalProductId === "sku_new")!;
		expect(insertedNew.name).toBe("New Item");
		expect(insertedNew.inStock).toBe(true);
	});

	it("throws ProviderNotFoundError for unknown slug and enforces disabled-provider policy", async () => {
		await expect(catalogService.getCatalog("UNKNOWN_SLUG")).rejects.toThrow(ProviderNotFoundError);

		await registerProdSeller(false);
		await expect(catalogService.getCatalog("PRODSELLER")).rejects.toThrow(ProviderDisabledError);
		await expect(catalogService.getCatalog("PRODSELLER", { refresh: true })).rejects.toThrow(ProviderDisabledError);
		expect(fetchCatalogMock).not.toHaveBeenCalled();
	});

	it("returns cached products for a disabled provider when cache exists, while blocking live refresh", async () => {
		const provider = await registerProdSeller(true);
		fetchCatalogMock.mockResolvedValueOnce([
			{
				externalProductId: "cached_1",
				name: "Cached Product",
				description: "Still readable",
				rawPriceUsd: new UsdAmount("8.00"),
				inStock: true,
				metadata: null,
			},
		]);
		const first = await catalogService.getCatalog("PRODSELLER");

		await providerService.updateProvider(provider.id, { isEnabled: false });

		const cached = await catalogService.getCatalog("PRODSELLER");
		expect(cached.fromCache).toBe(true);
		expect(cached.products).toHaveLength(1);
		expect(fetchCatalogMock).toHaveBeenCalledTimes(1);

		await expect(catalogService.getCatalog("PRODSELLER", { refresh: true })).rejects.toThrow(ProviderDisabledError);
		expect(fetchCatalogMock).toHaveBeenCalledTimes(1);

		const byId = await catalogService.getProductWithProvider(first.products[0]!.id);
		expect(byId?.product.externalProductId).toBe("cached_1");
		expect(byId?.provider.slug).toBe("PRODSELLER");

		expect(await catalogService.getProductWithProvider("not-a-uuid")).toBeNull();
	});
});
```

#### End-to-End Bot Browser Tests (`tests/bot/admin/provider-catalog.test.ts`)
```typescript
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setupTestDatabase } from "@tests/helpers/test-db";
import { createMockFetch, type MockEditedMessage, type MockAnsweredCallbackQuery } from "@tests/helpers/mock-context";
import { createBot } from "@/bot/bot";
import { TOKENS } from "@/core/di/tokens";
import { ProviderService } from "@/modules/provider/provider.service";

describe("/provider_catalog Admin Command & Inline Browser", () => {
	const { db, container } = setupTestDatabase();
	const adminChatId = 111222333;
	const nonAdminChatId = 999888777;
	const validCryptoKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
	const originalEnv = { ...process.env };

	beforeEach(() => {
		process.env.ADMIN_IDS = `${adminChatId}`;
		process.env.CREDENTIALS_ENCRYPTION_KEY = validCryptoKey;
	});

	afterEach(() => {
		process.env = { ...originalEnv };
		vi.restoreAllMocks();
	});

	function makeCommandUpdate(updateId: number, chatId: number, text: string) {
		const commandLength = text.indexOf(" ") > 0 ? text.indexOf(" ") : text.length;
		return {
			update_id: updateId,
			message: {
				message_id: updateId,
				date: Math.floor(Date.now() / 1000),
				chat: { id: chatId, type: "private", first_name: "Admin" },
				from: { id: chatId, is_bot: false, first_name: "Admin" },
				text,
				entities: [{ offset: 0, length: commandLength, type: "bot_command" }],
			},
		} as any;
	}

	function makeCallbackQueryUpdate(updateId: number, chatId: number, data: string, messageId = 10) {
		return {
			update_id: updateId,
			callback_query: {
				id: `cq_${updateId}`,
				from: { id: chatId, is_bot: false, first_name: "Admin" },
				data,
				message: {
					message_id: messageId,
					date: Math.floor(Date.now() / 1000),
					chat: { id: chatId, type: "private" },
					text: "📦 کاتالوگ ارائه‌دهنده",
				},
			},
		} as any;
	}

	function createTestBot() {
		const repliedMessages: string[] = [];
		const editedMessages: MockEditedMessage[] = [];
		const answeredCallbackQueries: MockAnsweredCallbackQuery[] = [];
		const sentMessages: any[] = [];

		const { fetch: mockTelegramFetch } = createMockFetch(
			repliedMessages,
			[],
			editedMessages,
			answeredCallbackQueries,
			sentMessages,
		);

		const bot = createBot({
			token: "test_token",
			dbClient: db,
			adminIds: `${adminChatId}`,
			client: {
				fetch: mockTelegramFetch,
			},
			botInfo: {
				id: 1000,
				is_bot: true,
				first_name: "TeleBot",
				username: "tele_bot",
				can_join_groups: true,
				can_read_all_group_messages: false,
				supports_inline_queries: false,
			} as any,
		});

		return {
			bot,
			repliedMessages,
			editedMessages,
			answeredCallbackQueries,
			sentMessages,
		};
	}

	async function registerProviders() {
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		await providerService.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller Wholesale",
			apiKey: "psk_live_prod_111",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
			isEnabled: true,
		});

		await providerService.registerProvider({
			slug: "PIXVERIFY",
			name: "PixVerify",
			apiKey: "pk_live_pix_222",
			baseUrl: "https://pixverify.shop/api/v1",
			defaultMarginPct: "25.00",
			balanceThresholdUsd: "40.00",
			isEnabled: true,
		});
	}

	it("denies access to non-admin users running /provider_catalog", async () => {
		const { bot, repliedMessages } = createTestBot();

		await bot.handleUpdate(makeCommandUpdate(1, nonAdminChatId, "/provider_catalog PRODSELLER"));

		expect(repliedMessages).toHaveLength(1);
		expect(repliedMessages[0]).toContain("دسترسی غیرمجاز");
	});

	it("prompts with provider selector buttons when /provider_catalog is called without a slug", async () => {
		await registerProviders();
		const { bot, sentMessages } = createTestBot();

		await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/provider_catalog"));

		expect(sentMessages).toHaveLength(1);
		expect(sentMessages[0]!.text).toContain("/provider_catalog PRODSELLER");
		const buttons = sentMessages[0]!.reply_markup.inline_keyboard.flat();
		expect(buttons.map((b: any) => b.callback_data)).toEqual(["pcat:list:PRODSELLER:1", "pcat:list:PIXVERIFY:1"]);
	});

	it("returns friendly error for unknown provider slug", async () => {
		await registerProviders();
		const { bot, repliedMessages } = createTestBot();

		await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/provider_catalog NONEXISTENT"));

		expect(repliedMessages).toHaveLength(1);
		expect(repliedMessages[0]).toContain("NONEXISTENT");
		expect(repliedMessages[0]).toContain("یافت نشد");
	});

	it("fetches, caches, and paginates ProdSeller catalog with stock status and navigates to detail card & back", async () => {
		await registerProviders();

		const productsPayload = [
			{
				id: "ps_01",
				name: "Adobe Creative Cloud",
				description: "1 month team invite",
				price: 9.5,
				inStock: true,
				requiresEmailActivation: true,
			},
			{
				id: "ps_02",
				name: "Canva Pro 1 Year",
				description: "Team invite link",
				price: 3.2,
				inStock: true,
			},
			{
				id: "ps_03",
				name: "JetBrains All Products",
				description: "Annual license key",
				price: 18.0,
				available: 0,
			},
			{
				id: "ps_04",
				name: "Microsoft 365 Family",
				description: "Global activation key",
				price: 6.75,
				inStock: true,
			},
			{
				id: "ps_05",
				name: "NordVPN 2 Years",
				description: "Multi-device key",
				price: 11.0,
				inStock: false,
			},
			{
				id: "ps_06",
				name: "Windows 11 Pro OEM",
				description: "Instant retail key",
				price: 4.5,
				inStock: true,
			},
		];

		const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
			if (String(url) === "https://prodseller.com/v1/products") {
				return new Response(JSON.stringify({ products: productsPayload }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response("Not Found", { status: 404 });
		});

		const { bot, sentMessages, editedMessages, answeredCallbackQueries } = createTestBot();

		// 1. Initial command fetches live catalog and renders page 1 (5 items)
		await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/provider_catalog PRODSELLER"));

		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(sentMessages).toHaveLength(1);
		const page1Msg = sentMessages[0]!;
		expect(page1Msg.text).toContain("ProdSeller Wholesale");
		expect(page1Msg.text).toContain("صفحه 1 از 2");
		expect(page1Msg.text).toContain("Adobe Creative Cloud");
		expect(page1Msg.text).toContain("1 month team invite");
		expect(page1Msg.text).toContain("$9.50");
		expect(page1Msg.text).toContain("✅ موجود");
		expect(page1Msg.text).toContain("JetBrains All Products");
		expect(page1Msg.text).toContain("❌ ناموجود");
		expect(page1Msg.text).not.toContain("Windows 11 Pro OEM"); // on page 2

		const page1Buttons = page1Msg.reply_markup.inline_keyboard.flat();
		expect(page1Buttons.some((b: any) => b.callback_data === "pcat:list:PRODSELLER:2")).toBe(true);
		expect(page1Buttons.some((b: any) => b.callback_data === "pcat:refresh:PRODSELLER")).toBe(true);

		// 2. Second /provider_catalog PRODSELLER command hits cache (no extra fetch!)
		await bot.handleUpdate(makeCommandUpdate(2, adminChatId, "/provider_catalog prodseller"));
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(sentMessages[1]!.text).toContain("کش محلی");

		// 3. Navigate to page 2 via inline button
		await bot.handleUpdate(makeCallbackQueryUpdate(3, adminChatId, "pcat:list:PRODSELLER:2"));
		expect(editedMessages).toHaveLength(1);
		const page2Edit = editedMessages[0]!;
		expect(page2Edit.text).toContain("صفحه 2 از 2");
		expect(page2Edit.text).toContain("Windows 11 Pro OEM");
		expect(page2Edit.text).toContain("$4.50");
		const page2Buttons = page2Edit.reply_markup.inline_keyboard.flat();
		expect(page2Buttons.some((b: any) => b.callback_data === "pcat:list:PRODSELLER:1")).toBe(true);

		// 4. Tap an out-of-stock product on page 1 (JetBrains All Products) to view detail card
		const jetBrainsBtn = page1Buttons.find((b: any) => b.text.includes("JetBrains All Products"));
		expect(jetBrainsBtn).toBeDefined();
		await bot.handleUpdate(makeCallbackQueryUpdate(4, adminChatId, jetBrainsBtn.callback_data));

		expect(editedMessages).toHaveLength(2);
		const detailEdit = editedMessages[1]!;
		expect(detailEdit.text).toContain("جزئیات محصول ارائه‌دهنده");
		expect(detailEdit.text).toContain("JetBrains All Products");
		expect(detailEdit.text).toContain("ps_03");
		expect(detailEdit.text).toContain("Annual license key");
		expect(detailEdit.text).toContain("$18.00");
		expect(detailEdit.text).toContain("❌ ناموجود");

		const detailButtons = detailEdit.reply_markup.inline_keyboard.flat();
		expect(detailButtons.some((b: any) => b.callback_data === "pcat:list:PRODSELLER:1")).toBe(true);

		// 5. Refresh catalog via inline button updates cache with new price/stock
		productsPayload[2]!.available = 5; // JetBrains back in stock
		productsPayload[5]!.price = 5.25; // Windows 11 price updated
		await bot.handleUpdate(makeCallbackQueryUpdate(5, adminChatId, "pcat:refresh:PRODSELLER"));

		expect(fetchSpy).toHaveBeenCalledTimes(2);
		expect(editedMessages).toHaveLength(3);
		expect(editedMessages[2]!.text).toContain("دریافت زنده");
		expect(editedMessages[2]!.text).toContain("JetBrains All Products");
		expect(answeredCallbackQueries.some((q) => q.text?.includes("به‌روزرسانی شد"))).toBe(true);
	});

	it("renders PixVerify catalog including verification metadata and handles API failures gracefully", async () => {
		await registerProviders();

		vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
			if (String(url) === "https://pixverify.shop/api/v1/products") {
				return new Response(
					JSON.stringify({
						products: [
							{
								id: "pv_g1_vip",
								name: "Google One 2TB VIP",
								description: "Account verification service",
								price_usd: "4.00",
								in_stock: true,
								service_type: "verification",
								verification_type: "GOOGLE_ONE",
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response("Not Found", { status: 404 });
		});

		const { bot, sentMessages, editedMessages } = createTestBot();
		await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/provider_catalog PIXVERIFY"));

		expect(sentMessages).toHaveLength(1);
		expect(sentMessages[0]!.text).toContain("PixVerify");
		expect(sentMessages[0]!.text).toContain("Google One 2TB VIP");
		expect(sentMessages[0]!.text).toContain("$4.00");

		const itemBtn = sentMessages[0]!.reply_markup.inline_keyboard
			.flat()
			.find((b: any) => b.callback_data.startsWith("pcat:view:"));
		await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, itemBtn.callback_data));
		expect(editedMessages[0]!.text).toContain("pv_g1_vip");
		expect(editedMessages[0]!.text).toContain("GOOGLE_ONE");

		// Simulate live refresh failure (500) -> does not crash bot
		vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("Server Error", { status: 500 }));
		const { answeredCallbackQueries } = createTestBot();
		const bot2 = createBot({
			token: "test_token",
			dbClient: db,
			adminIds: `${adminChatId}`,
			client: {
				fetch: createMockFetch([], [], [], answeredCallbackQueries).fetch,
			},
			botInfo: {
				id: 1000,
				is_bot: true,
				first_name: "TeleBot",
				username: "tele_bot",
				can_join_groups: true,
				can_read_all_group_messages: false,
				supports_inline_queries: false,
			} as any,
		});

		await bot2.handleUpdate(makeCallbackQueryUpdate(3, adminChatId, "pcat:refresh:PIXVERIFY"));
		expect(answeredCallbackQueries).toHaveLength(1);
		expect(answeredCallbackQueries[0]!.show_alert).toBe(true);
		expect(answeredCallbackQueries[0]!.text).toContain("خطا");
	});
});
```

### How to Verify Locally
```bash
# 1. Generate and verify database migrations
npx drizzle-kit generate --name=provider_products_schema
npx vitest run tests/core/database/migrations.test.ts

# 2. Verify ProdSeller & PixVerify fetchCatalog() HTTP adapters
npx vitest run tests/modules/provider/prodseller.client.test.ts tests/modules/provider/pixverify.client.test.ts

# 3. Verify ProviderCatalogService caching, upserts, and DI container resolution
npx vitest run tests/modules/provider/provider-catalog.service.test.ts tests/core/di/container.test.ts

# 4. Verify Admin Telegram /provider_catalog interactive browser
npx vitest run tests/bot/admin/provider-catalog.test.ts

# 5. Run Prettier, TypeScript compiler check, and full test suite
npx prettier --check src/ tests/
npm run typecheck && npm test
```

### Acceptance Checklist
- [x] Database schema includes `provider_products` table and the nullable `provider_product_id` column on `catalog_items`.
- [x] Database migrations execute cleanly without breaking existing catalog items or relations.
- [x] `fetchCatalog()` correctly extracts and normalizes catalog entries from ProdSeller and PixVerify mock APIs.
- [x] Admin running `/provider_catalog PRODSELLER` or `/provider_catalog PIXVERIFY` receives a clean, paginated inline keyboard list of supplier products.
- [x] Tapping a provider product displays a detailed card with external ID, description, price, and stock status.
- [x] Out-of-stock provider products are clearly indicated.
- [x] Automated tests verify catalog fetching, caching, and bot inline browser interaction.
