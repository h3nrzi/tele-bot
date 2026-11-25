# Chapter 04: Admin Provider Product Mapping & Delivery Template Configuration Flow

## 1. The Goal & Big Picture

### What we are building
In Chapter 03, we ingested external supplier catalogs into `provider_products` and built the interactive `/provider_catalog` Admin browser so operators can inspect wholesale names, USD prices, metadata, and stock state. However, cached Provider Products are completely invisible to Buyers in `/shop`. In this chapter, we build the opt-in **Provider Catalog Mapping** pipeline that turns any cached **Provider Product** into an active internal **Catalog Item** backed by the `PROVIDER_FULFILLMENT` strategy:

1. **PostgreSQL `PROVIDER_FULFILLMENT` Enum Extension (`drizzle/0010_provider_fulfillment_strategy.sql`)**: Extends the `fulfillment_strategy` enum with `'PROVIDER_FULFILLMENT'` and adds a typed `ProviderRequirementConfig` interface (`deliveryTemplate`, `marginOverridePct?: number`) for `catalog_items.requirement_config`.
2. **Delivery Template & Product Profile Engine (`src/modules/provider/delivery-template.ts`)**: Resolves product delivery profiles (`LICENSE_KEY`, `EMAIL_ACTIVATION`, `SHOP_ACCOUNT`, `VERIFICATION`), enforces placeholder validation against the chosen product type (`{{key}}`, `{{email}}`, `{{password}}`, `{{totp}}`, `{{result_url}}`), and renders sanitized sample previews via `renderDeliveryTemplate()`.
3. **Deep Mapping Service & Pricing Rules (`src/modules/provider/provider-mapping.service.ts`)**: Computes buyer-facing USD prices via `Decimal.js` (`rawPriceUsd × (1 + margin / 100)`, half-up rounded to 2 decimal places), normalizes localized Persian/Arabic margin inputs, validates previews, and creates linked `CatalogItem` rows (`providerProductId`, `fulfillmentStrategy = 'PROVIDER_FULFILLMENT'`, `isActive = product.inStock`).
4. **Interactive Telegram Setup Conversation (`/provider_catalog` -> `[🔗 نگاشت به کاتالوگ]`)**: Launches a multi-step grammY conversation from the Provider Product detail card where the Admin reviews the wholesale price, accepts or overrides the **Reseller Margin**, optionally switches product type, supplies and validates a custom Markdown **Delivery Template**, optionally customizes the display name on the summary preview card, and confirms to publish the item immediately to `/shop`.

### Where it fits
This slice connects the read-only supplier browser (Chapter 03) with the automated stock/price sync workers (Chapters 05–06) and automated fulfillment engine (Chapters 07–12). Buyers never see the upstream **Provider** or wholesale price; they simply browse and purchase an internal **Catalog Item** in `/shop`.

```mermaid
sequenceDiagram
    autonumber
    actor Admin as System Admin
    actor Buyer as Buyer
    participant Bot as Admin Composer & ProviderMappingConversation
    participant MapSvc as ProviderMappingService
    participant Tpl as delivery-template.ts
    participant CatSvc as CatalogService
    participant DB as PostgreSQL (catalog_items)

    Admin->>Bot: Tap [🔗 نگاشت به کاتالوگ] (pcat:map:<productId>)
    Bot->>MapSvc: Fetch ProviderProduct + Provider snapshot
    Bot-->>Admin: Show rawPriceUsd, defaultMarginPct, suggested buyer price
    Admin->>Bot: Accept default margin OR enter custom override %
    Bot->>Tpl: resolveProviderProductTemplateProfile(slug, metadata)
    Bot-->>Admin: Prompt Delivery Template + product-type switch buttons
    opt Admin overrides product type
        Admin->>Bot: Tap pmap:profile:<KIND>
        Bot-->>Admin: Refresh prompt with new allowed placeholders
    end
    Admin->>Bot: Send custom Markdown Delivery Template
    Bot->>Tpl: validateDeliveryTemplate(text, allowedPlaceholders)
    Bot->>MapSvc: buildMappingPreview(...)
    MapSvc->>Tpl: renderDeliveryTemplate(template, sampleFields)
    Bot-->>Admin: Summary Preview Card (name, price, margin, PROVIDER_FULFILLMENT, sample)
    Admin->>Bot: Tap [✓ تایید و ثبت نهایی] (flow:confirm)
    Bot->>MapSvc: mapProductToCatalog(...)
    MapSvc->>CatSvc: createCatalogItem(providerProductId, PROVIDER_FULFILLMENT, requirementConfig)
    CatSvc->>DB: INSERT INTO catalog_items
    Bot-->>Admin: Confirmation (active in /shop if inStock)
    Buyer->>Bot: /shop
    Bot-->>Buyer: Newly mapped Catalog Item at calculated USD price
```

### Prerequisites
This chapter builds directly on Chapters 01–03 and expects:
- **`providers` and `provider_products` tables, `Provider`, and `ProviderProduct`** (`src/modules/provider/provider.schema.ts`, `provider.entity.ts`, `provider-product.entity.ts`).
- **`ProviderCatalogService.getProductWithProvider()`** (`src/modules/provider/provider-catalog.service.ts`) and **`/provider_catalog` detail view** (`src/bot/admin/keyboards/provider-catalog.keyboards.ts`).
- **`CatalogService` and `catalog_items.provider_product_id` FK** (`src/modules/catalog/catalog.service.ts`, `catalog.schema.ts`).
- **`UsdAmount` and `replyWithMarkdownFallback` / `escapeMarkdown`** (`src/core/shared/money.vo.ts`, `telegram.utils.ts`).

---

## 2. Architectural Deep Dive (The "Why")

### 1. Separating Pure Template & Pricing Logic from Conversation State (`ProviderMappingService` + `delivery-template.ts`)
Implementing price arithmetic, placeholder parsing, sample rendering, and `CatalogItem` construction inside the grammY conversation function would create a shallow, untestable handler tightly coupled to Telegram updates (**Divergent Change**). Instead, we place two deep **modules** behind clean **interfaces**:
- **`delivery-template.ts`** encapsulates product-profile resolution (`LICENSE_KEY`, `EMAIL_ACTIVATION`, `SHOP_ACCOUNT`, `VERIFICATION`), placeholder extraction (`/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g`), strict validation against the chosen product type, and sanitized variable substitution (`renderDeliveryTemplate`). Both Chapter 04 previews and Chapters 07–09 runtime fulfillment cross this single seam.
- **`ProviderMappingService`** exposes `buildMappingPreview()` and `mapProductToCatalog()`, hiding `Decimal.js` pricing math (`calculateResellerPrice`), localized digit parsing (`parseResellerMarginInput`), template validation, `requirementConfig` construction, and `CatalogService.createCatalogItem()` persistence.

### 2. Invariants & Subtle Design Choices
- **Non-Negative `Decimal.js` Pricing (`ADR-0004`)**: Buyer-facing USD prices are computed via `raw.times(new Decimal(1).plus(margin.div(100))).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)` and validated with `Decimal.gt(0)`. We also reuse `normalizeLocalizedDigits()` in `src/core/shared/currency.utils.ts` so Persian (`۳۵٪`) and Arabic (`٣٥`) numerals parse identically to ASCII digits.
- **Default Margin vs. Per-Item Override in `requirementConfig`**: When the Admin accepts the Provider's default margin (`pmap:margin:default`), `requirementConfig.marginOverridePct` is omitted—so Chapter 06's price-sync worker automatically inherits future updates to `providers.default_margin_pct`. When the Admin inputs a custom percentage, `marginOverridePct` is stored as a JSON `number` (`new Decimal(preview.marginPct).toNumber()`) so per-item overrides stay pinned.
- **Stock-Aware Activation (`isActive: product.inStock`)**: Consistent with the spec requirement that out-of-stock supplier items stay hidden from `/shop`, `mapProductToCatalog()` sets `isActive: product.inStock`. In-stock items immediately appear in `/shop`, while out-of-stock items remain inactive until Chapter 05's stock sync detects restocking.
- **Serializable Snapshots Across `@grammyjs/conversations` Replay**: Because `@grammyjs/conversations` replays conversation history from serialized JSON state, `ProviderProduct` (`UsdAmount`) and `Provider` (`Decimal`) class instances would lose prototype methods across turns. Converting them to plain `SerializedProduct` / `SerializedProvider` objects inside `conversation.external()` keeps replay deterministic.

### 3. Lessons from Two-Axis Code Review (Standards + Spec)
Running parallel **Standards** and **Spec** code reviews after initial TDD surfaced six important improvements baked into `HEAD`:

1. **Eliminating `Number(suggestedPriceUsd)` (`ADR-0004` Violation)**: An initial guard wrote `Number(suggestedPriceUsd) <= 0`, converting a USD string into an IEEE 754 `number`. Keeping `suggestedPrice` as `UsdAmount` and asserting `suggestedPrice.toDecimal().lte(0)` restores strict `Decimal.js` hygiene.
2. **Escaping `{{result_url}}` Underscores in Telegram Legacy Markdown**: When an Admin entered `🔗 لینک نتیجه: {{result_url}}` (without backticks), `buildMappingPreviewView()` interpolated the template raw under `parse_mode: "Markdown"`. Telegram treats a single `_` as an unclosed italic entity, rejecting the message and forcing `replyWithMarkdownFallback` to strip all formatting! Escaping the echoed template via `escapeMarkdown(preview.deliveryTemplate)` preserves the Admin's Markdown in the rendered sample while preventing entity-parse crashes.
3. **Allowing Admin Product-Type Override (`pmap:profile:<KIND>`)**: Inferring product type solely from `providerSlug` and `metadata` fails when a supplier omits metadata flags on an untagged SKU. Adding inline profile-switch buttons directly on the Delivery Template prompt lets the Admin switch among `LICENSE_KEY`, `EMAIL_ACTIVATION`, `SHOP_ACCOUNT`, and `VERIFICATION` with zero extra steps on the default path.
4. **Requiring Admin-Authored Delivery Templates**: An early draft included a one-tap `"استفاده از قالب پیش‌فرض"` button. Removing it enforces `ADR-0014` (`"Admin must supply before the item goes live"`) while still showing a concrete example in the prompt text.
5. **Storing `marginOverridePct` as a JSON Number**: Storing `marginOverridePct` as `"35.00"` contradicted `spec.md` (`"Optional numeric override"`). Converting via `new Decimal(preview.marginPct).toNumber()` persists a clean JSON number (`35`).
6. **Removing Middle-Man Wrapper & Duplicated Guards**: Deleting an unused `DeliveryTemplateRenderer` wrapper class (pure **Middle Man**), sharing `ProviderProductMappingSource` / `ProviderMappingSource` across keyboards and services, and extracting `waitForInputOrCancel()` eliminated four identical cancel-handling loops in the conversation.

---

## 3. File Map (Build Order)

Every source, migration, ticket, and test file added or modified in `git diff 231b283c9b6a4f50fd77f115579c0ca55cce1592...HEAD`:

1. **Database Schema, Entity & Migration**
   - [ ] `src/modules/catalog/catalog.schema.ts` — Add `"PROVIDER_FULFILLMENT"` to `fulfillmentStrategyEnum`.
   - [ ] `drizzle/0010_provider_fulfillment_strategy.sql`, `drizzle/meta/0010_snapshot.json`, `drizzle/meta/_journal.json` — Generated PostgreSQL `ALTER TYPE` migration and Drizzle snapshot.
   - [ ] `src/modules/catalog/catalog.entity.ts` — Extend `FulfillmentStrategy` with `"PROVIDER_FULFILLMENT"` and define `ProviderRequirementConfig`.
2. **Shared Utilities, Domain Errors, Template Engine & Mapping Service**
   - [ ] `src/core/shared/currency.utils.ts` — Add `normalizeLocalizedDigits()` for Persian/Arabic numeral normalization.
   - [ ] `src/modules/provider/provider.errors.ts` — Add `ProviderProductNotFoundError`, `InvalidResellerMarginError`, and `InvalidDeliveryTemplateError`.
   - [ ] `src/modules/provider/delivery-template.ts` — Pure product-profile resolver, placeholder validator, and sanitized `renderDeliveryTemplate()`.
   - [ ] `src/modules/provider/provider-mapping.service.ts` — `calculateResellerPrice()`, `parseResellerMarginInput()`, and `ProviderMappingService` (`buildMappingPreview`, `mapProductToCatalog`).
   - [ ] `src/core/di/tokens.ts`, `src/modules/provider/provider.module.ts`, `src/modules/provider/index.ts` — Register and export `ProviderMappingService` and template helpers.
3. **Telegram Keyboards, Conversation & Route Wiring**
   - [ ] `src/bot/admin/keyboards/catalog.keyboards.ts` — Add `PROVIDER_FULFILLMENT` label to `FULFILLMENT_STRATEGY_LABELS`.
   - [ ] `src/bot/admin/keyboards/provider-catalog.keyboards.ts` — Add `[🔗 نگاشت به کاتالوگ]` (`pcat:map:<productId>`) button to product detail card.
   - [ ] `src/bot/admin/keyboards/provider-mapping.keyboards.ts` — Build Margin prompt, Delivery Template prompt (with product-type switches), and Preview card views.
   - [ ] `src/bot/admin/conversations/provider-mapping.conversation.ts` — Multi-step `map_provider_product` grammY conversation.
   - [ ] `src/bot/admin/handlers/provider-catalog.handler.ts`, `src/bot/admin/admin.composer.ts`, `src/bot/conversations.ts`, `src/bot/admin/index.ts` — Register conversation and mount `pcat:map:*` callback route.
4. **Automated Tests & Ticket Tracking**
   - [ ] `tests/core/database/migrations.test.ts` — Assert `PROVIDER_FULFILLMENT` enum value and linked `catalog_items` insertion.
   - [ ] `tests/modules/catalog/catalog-polymorphic.test.ts` — Verify `CatalogService` persists `PROVIDER_FULFILLMENT` and `requirementConfig.deliveryTemplate`.
   - [ ] `tests/modules/provider/delivery-template.test.ts` — Unit tests for profile resolution, template validation, and sanitized rendering.
   - [ ] `tests/core/di/container.test.ts` — Assert `TOKENS.ProviderMappingService` resolution.
   - [ ] `tests/modules/provider/provider-mapping.service.test.ts` — Real-DB integration tests for pricing, overrides, out-of-stock items, and validation errors.
   - [ ] `tests/bot/conversations.test.ts` & `tests/bot/admin/provider-catalog.test.ts` — Verify 11th conversation registration and `pcat:map:` button presence.
   - [ ] `tests/bot/admin/provider-mapping.test.ts` — End-to-end Telegram conversation tests including `/shop` visibility.
   - [ ] `.scratch/10-multi-provider-reseller-engine/issues/04-admin-provider-mapping-and-delivery-template.md` — Ticket status marked `complete`.

---

## 4. Step-by-Step Implementation

### Step 1: Extend `fulfillment_strategy` Enum & Catalog Entity (`src/modules/catalog/catalog.schema.ts`, `drizzle/0010_provider_fulfillment_strategy.sql`, `src/modules/catalog/catalog.entity.ts`)

#### Context & Purpose
PostgreSQL enforces enum values at the column level. Before any `CatalogItem` can be persisted with `fulfillmentStrategy = 'PROVIDER_FULFILLMENT'`, both Drizzle's schema definition and a PostgreSQL migration must register the new enum value, and the domain entity must declare the typed `ProviderRequirementConfig` shape stored inside `requirement_config`.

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
	"PROVIDER_FULFILLMENT",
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

#### Verified Code (`drizzle/0010_provider_fulfillment_strategy.sql`)
```sql
ALTER TYPE "public"."fulfillment_strategy" ADD VALUE 'PROVIDER_FULFILLMENT';
```

#### Verified Code (`src/modules/catalog/catalog.entity.ts`)
```typescript
import { UsdAmount } from "@/core/shared/money.vo";

export type CatalogType = "STATIC_DELIVERY" | "DIRECT_ACCOUNT" | "IDENTITY_HANDLE" | "CONFIG_VPN";
export type FulfillmentStrategy = "PAYLOAD_DELIVERY" | "ACTIVATION" | "AUTOMATED_PANEL" | "PROVIDER_FULFILLMENT";

export const DEFAULT_CATALOG_STRATEGY: Record<CatalogType, FulfillmentStrategy> = {
	STATIC_DELIVERY: "PAYLOAD_DELIVERY",
	DIRECT_ACCOUNT: "ACTIVATION",
	IDENTITY_HANDLE: "ACTIVATION",
	CONFIG_VPN: "PAYLOAD_DELIVERY",
};

export interface VpnRequirementConfig {
	allowedRegions: string[];
}

export interface ProviderRequirementConfig {
	deliveryTemplate: string;
	marginOverridePct?: number | undefined;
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

#### Code Walkthrough
- `fulfillmentStrategyEnum` adds `"PROVIDER_FULFILLMENT"` after `"AUTOMATED_PANEL"`, preserving `AUTOMATED_PANEL` exclusively for future VPN panel workers (`ADR-0011` and `ADR-0014`).
- `ProviderRequirementConfig` documents the two JSONB keys stored inside `catalog_items.requirement_config` for provider-backed items (`deliveryTemplate` and optional numeric `marginOverridePct`).

---

### Step 2: Shared Digit Normalization & Provider Mapping Errors (`src/core/shared/currency.utils.ts`, `src/modules/provider/provider.errors.ts`)

#### Context & Purpose
Admins operating Telegram in Persian often submit numeric overrides with Persian (`۰-۹`) or Arabic (`٠-٩`) numerals. Centralizing `normalizeLocalizedDigits()` in `currency.utils.ts` prevents duplicating character maps, while explicit `ProviderError` subclasses keep domain validation failures distinguishable from infrastructure errors.

#### Verified Code (Diff on `src/core/shared/currency.utils.ts`)
```typescript
import Decimal from "decimal.js";
import { UsdAmount, IrrAmount } from "@/core/shared/money.vo";

const PERSIAN_DIGITS = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"] as const;
const ARABIC_DIGITS = ["٠", "١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩"] as const;

/**
 * Normalizes Persian (۰-۹) and Arabic (٠-٩) digits in a string to ASCII digits (0-9).
 */
export function normalizeLocalizedDigits(text: string): string {
	let normalized = text;
	for (let i = 0; i < 10; i++) {
		const p = PERSIAN_DIGITS[i];
		const a = ARABIC_DIGITS[i];
		if (p) normalized = normalized.replaceAll(p, String(i));
		if (a) normalized = normalized.replaceAll(a, String(i));
	}
	return normalized;
}
```

#### Verified Code (Additions to `src/modules/provider/provider.errors.ts`)
```typescript
export class ProviderProductNotFoundError extends ProviderError {
	constructor(productId: string) {
		super(`Provider product '${productId}' not found.`, "PROVIDER_PRODUCT_NOT_FOUND");
	}
}

export class InvalidResellerMarginError extends ProviderError {
	constructor(message = "Reseller margin percentage must be a valid number between 0 and 999.99.") {
		super(message, "INVALID_RESELLER_MARGIN");
	}
}

export class InvalidDeliveryTemplateError extends ProviderError {
	constructor(message = "Delivery template is invalid or missing required placeholders.") {
		super(message, "INVALID_DELIVERY_TEMPLATE");
	}
}
```

---

### Step 3: Delivery Template & Product Profile Engine (`src/modules/provider/delivery-template.ts`)

#### Context & Purpose
Provides a pure, dependency-free **module** for mapping supplier metadata to a product delivery profile, validating Admin-supplied templates against allowed placeholders for that product type, and rendering templates cleanly with sample or runtime fields.

#### Verified Code (`src/modules/provider/delivery-template.ts`)
```typescript
import type { ProviderSlug } from "@/modules/provider/provider.schema";

export const KNOWN_DELIVERY_PLACEHOLDERS = ["key", "email", "password", "totp", "result_url"] as const;

export type DeliveryPlaceholder = (typeof KNOWN_DELIVERY_PLACEHOLDERS)[number];

export type ProviderProductProfileKind = "LICENSE_KEY" | "EMAIL_ACTIVATION" | "SHOP_ACCOUNT" | "VERIFICATION";

export interface ProviderProductTemplateProfile {
	kind: ProviderProductProfileKind;
	label: string;
	allowedPlaceholders: readonly DeliveryPlaceholder[];
	sampleFields: Partial<Record<DeliveryPlaceholder, string>>;
	defaultTemplate: string;
}

export type ValidateDeliveryTemplateResult =
	| { valid: true; normalizedTemplate: string; placeholders: DeliveryPlaceholder[] }
	| {
			valid: false;
			reason: "EMPTY" | "MISSING_PLACEHOLDER" | "UNSUPPORTED_PLACEHOLDERS";
			unsupportedPlaceholders?: string[] | undefined;
			message: string;
	  };

const PLACEHOLDER_REGEX = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

const PRODUCT_PROFILES: Record<ProviderProductProfileKind, ProviderProductTemplateProfile> = {
	LICENSE_KEY: {
		kind: "LICENSE_KEY",
		label: "لایسنس / کد فعال‌سازی",
		allowedPlaceholders: ["key"],
		sampleFields: {
			key: "XXXX-YYYY-ZZZZ-1234",
		},
		defaultTemplate: "🎉 سرویس تحویل شد:\nکد فعال‌سازی: `{{key}}`",
	},
	EMAIL_ACTIVATION: {
		kind: "EMAIL_ACTIVATION",
		label: "فعال‌سازی روی ایمیل",
		allowedPlaceholders: ["email", "key", "result_url"],
		sampleFields: {
			email: "buyer@example.com",
			key: "ACT-9F2A-7C1E",
			result_url: "https://prodseller.com/activate/sample",
		},
		defaultTemplate: "🎉 اشتراک شما فعال شد:\n📧 ایمیل: {{email}}\n🔑 کد پیگیری: `{{key}}`",
	},
	SHOP_ACCOUNT: {
		kind: "SHOP_ACCOUNT",
		label: "اکانت آماده",
		allowedPlaceholders: ["email", "password", "totp", "key"],
		sampleFields: {
			email: "account@example.com",
			password: "SamplePassword123!",
			totp: "JBSWY3DPEHPK3PXP",
			key: "account@example.com|SamplePassword123!|JBSWY3DPEHPK3PXP",
		},
		defaultTemplate:
			"🎉 اکانت شما آماده تحویل است:\n📧 ایمیل: {{email}}\n🔑 رمز عبور: {{password}}\n🔐 کد تایید: {{totp}}",
	},
	VERIFICATION: {
		kind: "VERIFICATION",
		label: "تایید حساب (Verification)",
		allowedPlaceholders: ["result_url", "email", "key"],
		sampleFields: {
			result_url: "https://pixverify.shop/verify/sample-123",
			email: "user@example.com",
			key: "VERIFIED-OK",
		},
		defaultTemplate: "✅ سرویس با موفقیت تایید شد:\n📧 ایمیل: {{email}}\n🔗 لینک نتیجه: `{{result_url}}`",
	},
};

export const ALL_PRODUCT_PROFILE_KINDS: readonly ProviderProductProfileKind[] = [
	"LICENSE_KEY",
	"EMAIL_ACTIVATION",
	"SHOP_ACCOUNT",
	"VERIFICATION",
];

/**
 * Returns the Delivery Template profile for an explicit product profile kind.
 */
export function getProviderProductTemplateProfile(kind: ProviderProductProfileKind): ProviderProductTemplateProfile {
	return PRODUCT_PROFILES[kind];
}

function readNormalizedStringFlag(
	metadata: Record<string, unknown> | null | undefined,
	key: string,
): string | undefined {
	const raw = metadata?.[key];
	return typeof raw === "string" ? raw.trim().toLowerCase() : undefined;
}

/**
 * Resolves the Delivery Template profile (allowed placeholders, sample preview data, default template)
 * from a Provider's slug and cached ProviderProduct metadata.
 */
export function resolveProviderProductTemplateProfile(
	providerSlug: ProviderSlug,
	metadata?: Record<string, unknown> | null,
): ProviderProductTemplateProfile {
	const serviceType = readNormalizedStringFlag(metadata, "serviceType");
	const deliveryType = readNormalizedStringFlag(metadata, "deliveryType");
	const verificationType = readNormalizedStringFlag(metadata, "verificationType");
	const requiresEmailActivation = metadata?.requiresEmailActivation === true;

	if (serviceType === "verification" || Boolean(verificationType)) {
		return PRODUCT_PROFILES.VERIFICATION;
	}

	if (requiresEmailActivation || deliveryType === "async_activation") {
		return PRODUCT_PROFILES.EMAIL_ACTIVATION;
	}

	if (serviceType === "shop" || deliveryType === "account" || providerSlug === "PIXVERIFY") {
		return PRODUCT_PROFILES.SHOP_ACCOUNT;
	}

	return PRODUCT_PROFILES.LICENSE_KEY;
}

/**
 * Extracts unique normalized placeholder names from a template in order of appearance.
 */
export function extractTemplatePlaceholders(template: string): string[] {
	const found: string[] = [];
	const seen = new Set<string>();

	for (const match of template.matchAll(PLACEHOLDER_REGEX)) {
		const rawName = match[1];
		if (!rawName) continue;
		const normalized = rawName.toLowerCase();
		if (!seen.has(normalized)) {
			seen.add(normalized);
			found.push(normalized);
		}
	}

	return found;
}

/**
 * Formats an allowed placeholder list for Admin prompts (e.g. "`{{email}}`, `{{password}}`").
 */
export function formatAllowedPlaceholdersList(allowedPlaceholders: readonly DeliveryPlaceholder[]): string {
	return allowedPlaceholders.map((tag) => `\`{{${tag}}}\``).join("، ");
}

/**
 * Validates that a custom Delivery Template is non-empty, includes at least one allowed placeholder
 * for the target product type, and contains no unrecognized `{{...}}` tags.
 */
export function validateDeliveryTemplate(
	template: string,
	allowedPlaceholders: readonly DeliveryPlaceholder[],
): ValidateDeliveryTemplateResult {
	const trimmed = template.trim();
	if (!trimmed) {
		return {
			valid: false,
			reason: "EMPTY",
			message: "❌ قالب تحویل نمی‌تواند خالی باشد. لطفاً متن قالب را ارسال کنید.",
		};
	}

	const placeholders = extractTemplatePlaceholders(trimmed);
	const allowedSet = new Set<string>(allowedPlaceholders);
	const unsupported = placeholders.filter((tag) => !allowedSet.has(tag));

	if (unsupported.length > 0) {
		const badTags = unsupported.map((tag) => `\`{{${tag}}}\``).join("، ");
		return {
			valid: false,
			reason: "UNSUPPORTED_PLACEHOLDERS",
			unsupportedPlaceholders: unsupported,
			message:
				`❌ متغیرهای ${badTags} برای این نوع محصول مجاز نیستند.\n` +
				`متغیرهای مجاز: ${formatAllowedPlaceholdersList(allowedPlaceholders)}`,
		};
	}

	if (placeholders.length === 0) {
		return {
			valid: false,
			reason: "MISSING_PLACEHOLDER",
			message:
				`❌ قالب تحویل باید حداقل شامل یکی از متغیرهای مجاز این محصول باشد:\n` +
				`${formatAllowedPlaceholdersList(allowedPlaceholders)}`,
		};
	}

	return {
		valid: true,
		normalizedTemplate: trimmed,
		placeholders: placeholders as DeliveryPlaceholder[],
	};
}

function buildNormalizedFieldMap(fields: Record<string, string | undefined | null>): Record<string, string> {
	const map: Record<string, string> = {};
	for (const [key, value] of Object.entries(fields)) {
		if (typeof value !== "string") continue;
		const trimmed = value.trim();
		if (!trimmed) continue;
		const normalizedKey = key.toLowerCase();
		map[normalizedKey] = trimmed;
		if (key === "resultUrl" && !map.result_url) {
			map.result_url = trimmed;
		}
	}
	return map;
}

/**
 * Substitutes parsed Provider response fields into a Delivery Template and sanitizes unmapped variables.
 */
export function renderDeliveryTemplate(template: string, fields: Record<string, string | undefined | null>): string {
	const normalizedFields = buildNormalizedFieldMap(fields);

	const replaced = template.replace(PLACEHOLDER_REGEX, (_fullMatch, rawName: string) => {
		const key = rawName.toLowerCase();
		return normalizedFields[key] ?? "";
	});

	return replaced
		.split("\n")
		.map((line) => line.replace(/[ \t]+$/g, ""))
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}
```

#### Code Walkthrough
- `PRODUCT_PROFILES` maps each `ProviderProductProfileKind` uniformly to its Persian label, `allowedPlaceholders`, sample fields for preview generation, and a valid Markdown example (`{{result_url}}` wrapped in backticks).
- `validateDeliveryTemplate()` enforces two invariants: at least one allowed tag must appear, and **any** `{{tag}}` outside `allowedPlaceholders` fails immediately with `UNSUPPORTED_PLACEHOLDERS` so typos like `{{emial}}` or mismatched tags never sneak into production.
- `renderDeliveryTemplate()` normalizes whitespace inside braces (`{{ key }}`), maps `resultUrl` to `{{result_url}}`, strips missing placeholders cleanly without leaving `"undefined"` or raw `{{...}}`, and trims trailing whitespace per line.

---

### Step 4: `ProviderMappingService` & DI Wiring (`src/modules/provider/provider-mapping.service.ts`, `src/core/di/tokens.ts`, `src/modules/provider/provider.module.ts`, `src/modules/provider/index.ts`)

#### Context & Purpose
`ProviderMappingService` is the deep application **module** that validates mapping configurations, computes Reseller Margin pricing, builds preview cards, and creates linked `CatalogItem` records inside PostgreSQL.

#### Verified Code (`src/modules/provider/provider-mapping.service.ts`)
```typescript
import { injectable, inject } from "tsyringe";
import Decimal from "decimal.js";
import { TOKENS } from "@/core/di/tokens";
import type { DbExecutor } from "@/core/database/types";
import { UsdAmount } from "@/core/shared/money.vo";
import { normalizeLocalizedDigits } from "@/core/shared/currency.utils";
import type { CatalogItem, ProviderRequirementConfig } from "@/modules/catalog/catalog.entity";
import { CatalogService } from "@/modules/catalog/catalog.service";
import { InvalidCatalogItemNameError } from "@/modules/catalog/catalog.errors";
import type { ProviderSlug } from "@/modules/provider/provider.schema";
import type { Provider } from "@/modules/provider/provider.entity";
import type { ProviderProduct } from "@/modules/provider/provider-product.entity";
import { ProviderCatalogService } from "@/modules/provider/provider-catalog.service";
import {
	InvalidDeliveryTemplateError,
	InvalidResellerMarginError,
	ProviderProductNotFoundError,
} from "@/modules/provider/provider.errors";
import {
	getProviderProductTemplateProfile,
	renderDeliveryTemplate,
	resolveProviderProductTemplateProfile,
	validateDeliveryTemplate,
	type ProviderProductProfileKind,
	type ProviderProductTemplateProfile,
} from "@/modules/provider/delivery-template";

export interface ProviderProductMappingSource {
	id: string;
	externalProductId: string;
	name: string;
	description: string | null;
	rawPriceUsd: UsdAmount | string;
	inStock: boolean;
	metadata: Record<string, unknown> | null;
}

export interface ProviderMappingSource {
	id: string;
	slug: ProviderSlug;
	name: string;
	defaultMarginPct: Decimal | string;
}

export interface BuildMappingPreviewInput {
	product: ProviderProductMappingSource;
	provider: ProviderMappingSource;
	customName?: string | undefined;
	marginOverridePct?: string | number | Decimal | undefined;
	productType?: ProviderProductProfileKind | undefined;
	deliveryTemplate: string;
}

export interface ProviderMappingPreview {
	providerProductId: string;
	externalProductId: string;
	providerId: string;
	providerSlug: ProviderSlug;
	providerName: string;
	name: string;
	description: string | null;
	rawPriceUsd: UsdAmount;
	marginPct: string;
	isMarginOverride: boolean;
	buyerPriceUsd: UsdAmount;
	inStock: boolean;
	catalogType: "STATIC_DELIVERY";
	fulfillmentStrategy: "PROVIDER_FULFILLMENT";
	deliveryTemplate: string;
	renderedSample: string;
	profile: ProviderProductTemplateProfile;
}

export interface MapProviderProductInput {
	providerProductId: string;
	customName?: string | undefined;
	marginOverridePct?: string | number | Decimal | undefined;
	productType?: ProviderProductProfileKind | undefined;
	deliveryTemplate: string;
}

export interface MapProviderProductResult {
	catalogItem: CatalogItem;
	product: ProviderProduct;
	provider: Provider;
	preview: ProviderMappingPreview;
}

/**
 * Calculates buyer-facing USD price from raw wholesale price and Reseller Margin percentage:
 * `rawPriceUsd * (1 + marginPct / 100)`, rounded to 2 decimal places (ROUND_HALF_UP).
 */
export function calculateResellerPrice(
	rawPriceUsd: UsdAmount | Decimal | string,
	marginPct: Decimal | string | number,
): UsdAmount {
	const raw = rawPriceUsd instanceof UsdAmount ? rawPriceUsd.toDecimal() : new Decimal(rawPriceUsd);
	const margin = marginPct instanceof Decimal ? marginPct : new Decimal(marginPct);
	const multiplier = new Decimal(1).plus(margin.div(100));
	const buyerPrice = raw.times(multiplier).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
	return new UsdAmount(buyerPrice);
}

/**
 * Normalizes and validates a Reseller Margin percentage string (0 to 999.99, max 2 decimals).
 * Supports Persian/Arabic digits, `%` / `٪` signs, commas, and whitespace.
 */
export function parseResellerMarginInput(rawInput: string | number | Decimal): string | null {
	const rawStr = typeof rawInput === "string" ? rawInput : rawInput.toString();
	const cleaned = normalizeLocalizedDigits(rawStr)
		.trim()
		.replace(/[%٪,\s_]/g, "");

	if (!cleaned || !/^\d+(\.\d{1,2})?$/.test(cleaned)) {
		return null;
	}

	try {
		const dec = new Decimal(cleaned);
		if (!dec.isFinite() || dec.lt(0) || dec.gt("999.99")) {
			return null;
		}
		return dec.toFixed(2);
	} catch {
		return null;
	}
}

@injectable()
export class ProviderMappingService {
	constructor(
		@inject(TOKENS.ProviderCatalogService)
		private readonly providerCatalogService: ProviderCatalogService,
		@inject(TOKENS.CatalogService)
		private readonly catalogService: CatalogService,
	) {}

	/**
	 * Validates mapping configuration (name, margin, Delivery Template) and computes
	 * the buyer-facing USD price and rendered template sample without persisting anything.
	 */
	public buildMappingPreview(input: BuildMappingPreviewInput): ProviderMappingPreview {
		const { product, provider } = input;
		const name = (input.customName ?? product.name).trim();
		if (!name) {
			throw new InvalidCatalogItemNameError("Catalog item name cannot be empty.");
		}

		let marginPct: string;
		let isMarginOverride: boolean;
		if (input.marginOverridePct !== undefined) {
			const parsedMargin = parseResellerMarginInput(input.marginOverridePct);
			if (parsedMargin === null) {
				throw new InvalidResellerMarginError();
			}
			marginPct = parsedMargin;
			isMarginOverride = true;
		} else {
			marginPct = new Decimal(provider.defaultMarginPct).toFixed(2);
			isMarginOverride = false;
		}

		const rawPriceUsd =
			product.rawPriceUsd instanceof UsdAmount ? product.rawPriceUsd : new UsdAmount(product.rawPriceUsd);
		const buyerPriceUsd = calculateResellerPrice(rawPriceUsd, marginPct);

		if (buyerPriceUsd.toDecimal().lte(0)) {
			throw new InvalidResellerMarginError("Calculated buyer-facing USD price must be greater than $0.00.");
		}

		const profile = input.productType
			? getProviderProductTemplateProfile(input.productType)
			: resolveProviderProductTemplateProfile(provider.slug, product.metadata);
		const templateCheck = validateDeliveryTemplate(input.deliveryTemplate, profile.allowedPlaceholders);
		if (!templateCheck.valid) {
			throw new InvalidDeliveryTemplateError(templateCheck.message);
		}

		const renderedSample = renderDeliveryTemplate(templateCheck.normalizedTemplate, profile.sampleFields);

		return {
			providerProductId: product.id,
			externalProductId: product.externalProductId,
			providerId: provider.id,
			providerSlug: provider.slug,
			providerName: provider.name,
			name,
			description: product.description,
			rawPriceUsd,
			marginPct,
			isMarginOverride,
			buyerPriceUsd,
			inStock: product.inStock,
			catalogType: "STATIC_DELIVERY",
			fulfillmentStrategy: "PROVIDER_FULFILLMENT",
			deliveryTemplate: templateCheck.normalizedTemplate,
			renderedSample,
			profile,
		};
	}

	/**
	 * Links a cached ProviderProduct to a newly created active CatalogItem with
	 * `PROVIDER_FULFILLMENT` strategy, margin-derived USD price, and persisted Delivery Template.
	 */
	public async mapProductToCatalog(
		input: MapProviderProductInput,
		executor?: DbExecutor,
	): Promise<MapProviderProductResult> {
		const found = await this.providerCatalogService.getProductWithProvider(input.providerProductId, executor);
		if (!found) {
			throw new ProviderProductNotFoundError(input.providerProductId);
		}

		const { product, provider } = found;
		const preview = this.buildMappingPreview({
			product,
			provider,
			customName: input.customName,
			marginOverridePct: input.marginOverridePct,
			productType: input.productType,
			deliveryTemplate: input.deliveryTemplate,
		});

		const requirementConfig: ProviderRequirementConfig = {
			deliveryTemplate: preview.deliveryTemplate,
			...(preview.isMarginOverride ? { marginOverridePct: new Decimal(preview.marginPct).toNumber() } : {}),
		};

		const catalogItem = await this.catalogService.createCatalogItem(
			{
				name: preview.name,
				description: preview.description,
				usdPrice: preview.buyerPriceUsd,
				isActive: product.inStock,
				catalogType: preview.catalogType,
				fulfillmentStrategy: preview.fulfillmentStrategy,
				requirementConfig: requirementConfig as unknown as Record<string, unknown>,
				providerProductId: product.id,
			},
			executor,
		);

		return {
			catalogItem,
			product,
			provider,
			preview,
		};
	}
}
```

#### Verified Code (DI Tokens, Provider Module, and Barrel Exports)
In `src/core/di/tokens.ts`:
```typescript
	ProviderService: Symbol("ProviderService"),
	ProviderCatalogService: Symbol("ProviderCatalogService"),
	ProviderMappingService: Symbol("ProviderMappingService"),
```
In `src/modules/provider/provider.module.ts`:
```typescript
	container.register(TOKENS.ProviderMappingService, {
		useClass: ProviderMappingService,
	});
	container.register(ProviderMappingService, {
		useToken: TOKENS.ProviderMappingService,
	});
```
In `src/modules/provider/index.ts`:
```typescript
export * from "./provider.service";
export * from "./provider-catalog.service";
export * from "./provider-mapping.service";
export * from "./delivery-template";
```

#### Code Walkthrough
- `ProviderProductMappingSource` and `ProviderMappingSource` accept either domain entities (`UsdAmount`, `Decimal`) or serialized string snapshots—giving both the service layer and Telegram keyboards one shared contract with zero duplication.
- `mapProductToCatalog()` validates all inputs through `buildMappingPreview()` before touching `CatalogService`, stores `marginOverridePct` as a JSON number only when customized, and sets `isActive: product.inStock`.

---

### Step 5: Admin Keyboards & Interactive Mapping Conversation (`src/bot/admin/keyboards/catalog.keyboards.ts`, `provider-catalog.keyboards.ts`, `provider-mapping.keyboards.ts`, `src/bot/admin/conversations/provider-mapping.conversation.ts`)

#### Context & Purpose
Connects the `/provider_catalog` detail view to an interactive multi-step Telegram conversation built on `@grammyjs/conversations`.

#### Verified Code (Modified Label & Button in `catalog.keyboards.ts` and `provider-catalog.keyboards.ts`)
In `src/bot/admin/keyboards/catalog.keyboards.ts`:
```typescript
export const FULFILLMENT_STRATEGY_LABELS: Record<FulfillmentStrategy, string> = {
	PAYLOAD_DELIVERY: "تحویل متن / لایسنس",
	ACTIVATION: "فعال‌سازی مستقیم",
	AUTOMATED_PANEL: "پنل خودکار",
	PROVIDER_FULFILLMENT: "تامین خودکار (ارائه‌دهنده)",
};
```
In `src/bot/admin/keyboards/provider-catalog.keyboards.ts` (`buildProviderProductDetailView`):
```typescript
	const keyboard = new InlineKeyboard()
		.text("🔗 نگاشت به کاتالوگ", `pcat:map:${product.id}`)
		.row()
		.text("🔙 بازگشت به لیست", `pcat:list:${provider.slug}:${page}`);

	return { messageText, keyboard };
```

#### Verified Code (`src/bot/admin/keyboards/provider-mapping.keyboards.ts`)
```typescript
import { InlineKeyboard } from "grammy";
import Decimal from "decimal.js";
import { UsdAmount } from "@/core/shared/money.vo";
import type {
	ProviderMappingPreview,
	ProviderMappingSource,
	ProviderProductMappingSource,
} from "@/modules/provider/provider-mapping.service";
import {
	ALL_PRODUCT_PROFILE_KINDS,
	formatAllowedPlaceholdersList,
	getProviderProductTemplateProfile,
	type ProviderProductProfileKind,
	type ProviderProductTemplateProfile,
} from "@/modules/provider/delivery-template";
import { escapeMarkdown, escapeMarkdownCode } from "@/core/shared/telegram.utils";

export interface ProviderMappingViewResult {
	messageText: string;
	keyboard: InlineKeyboard;
}

export function getCancelInlineKeyboard(): InlineKeyboard {
	return new InlineKeyboard().text("❌ انصراف", "flow:cancel");
}

export function getMarginSelectionKeyboard(defaultMarginPct: string, suggestedPriceUsd: string): InlineKeyboard {
	return new InlineKeyboard()
		.text(`✓ تایید پیش‌فرض (${defaultMarginPct}% — $${suggestedPriceUsd})`, "pmap:margin:default")
		.row()
		.text("❌ انصراف", "flow:cancel");
}

export function getDeliveryTemplateKeyboard(currentKind: ProviderProductProfileKind): InlineKeyboard {
	const keyboard = new InlineKeyboard();
	for (const kind of ALL_PRODUCT_PROFILE_KINDS) {
		if (kind !== currentKind) {
			const profile = getProviderProductTemplateProfile(kind);
			keyboard.text(`🔄 تغییر نوع به: ${profile.label}`, `pmap:profile:${kind}`).row();
		}
	}
	keyboard.text("❌ انصراف", "flow:cancel");
	return keyboard;
}

export function getMappingPreviewKeyboard(): InlineKeyboard {
	return new InlineKeyboard()
		.text("✓ تایید و ثبت نهایی", "flow:confirm")
		.text("❌ انصراف", "flow:cancel")
		.row()
		.text("✏️ تغییر نام نمایشی", "pmap:rename");
}

/**
 * Builds the Margin configuration prompt showing wholesale price, provider default margin, and suggested buyer price.
 */
export function buildMarginPromptView(
	product: ProviderProductMappingSource,
	provider: ProviderMappingSource,
	suggestedPriceUsd: string,
): ProviderMappingViewResult {
	const rawPriceStr =
		product.rawPriceUsd instanceof UsdAmount
			? product.rawPriceUsd.toFixed(2)
			: new UsdAmount(product.rawPriceUsd).toFixed(2);
	const defaultMarginStr = new Decimal(provider.defaultMarginPct).toFixed(2);
	const stockWarning = !product.inStock ? "\n⚠️ *توجه:* این محصول در حال حاضر نزد ارائه‌دهنده ناموجود است.\n" : "";

	const messageText =
		`🔗 *نگاشت محصول به کاتالوگ فروشگاه*\n\n` +
		`🏷 محصول: *${escapeMarkdown(product.name)}*\n` +
		`🏢 ارائه‌دهنده: ${escapeMarkdown(provider.name)} (\`${escapeMarkdownCode(provider.slug)}\`)\n` +
		`🆔 شناسه خارجی: \`${escapeMarkdownCode(product.externalProductId)}\`\n` +
		`💵 قیمت عمده (خام): \`$${rawPriceStr}\`\n` +
		`📊 حاشیه سود پیش‌فرض ارائه‌دهنده: \`${defaultMarginStr}%\`\n` +
		`💰 قیمت پیشنهادی برای خریدار: *$${suggestedPriceUsd}*\n` +
		`_(فرمول: قیمت عمده × (۱ + درصد سود / ۱۰۰))_` +
		stockWarning +
		`\n\nلطفاً حاشیه سود پیش‌فرض را تایید کنید یا درصد حاشیه سود دلخواه خود را وارد نمایید (مثال: \`25\` یا \`15.5\`):`;

	return {
		messageText,
		keyboard: getMarginSelectionKeyboard(defaultMarginStr, suggestedPriceUsd),
	};
}

/**
 * Builds the Delivery Template prompt showing allowed placeholders and an example template for the product profile.
 */
export function buildDeliveryTemplatePromptView(
	marginPct: string,
	buyerPriceUsd: string,
	profile: ProviderProductTemplateProfile,
): ProviderMappingViewResult {
	const allowedList = formatAllowedPlaceholdersList(profile.allowedPlaceholders);

	const messageText =
		`✅ حاشیه سود انتخاب‌شده: \`${marginPct}%\`\n` +
		`💰 قیمت نهایی برای خریدار: *$${buyerPriceUsd}*\n\n` +
		`📝 *تنظیم قالب تحویل (Delivery Template)*\n` +
		`📦 نوع محصول: *${escapeMarkdown(profile.label)}*\n` +
		`🏷 متغیرهای مجاز: ${allowedList}\n\n` +
		`لطفاً متن قالب تحویل خود را ارسال کنید (پشتیبانی از Markdown). این قالب پس از خرید با مقادیر واقعی پر شده و برای خریدار ارسال می‌شود.\n\n` +
		`💡 نمونه قالب:\n${profile.defaultTemplate}`;

	return {
		messageText,
		keyboard: getDeliveryTemplateKeyboard(profile.kind),
	};
}

/**
 * Builds the final mapping preview card summarizing all CatalogItem attributes and the rendered sample output.
 */
export function buildMappingPreviewView(preview: ProviderMappingPreview): ProviderMappingViewResult {
	const marginSourceLabel = preview.isMarginOverride ? "سفارشی" : "پیش‌فرض ارائه‌دهنده";

	const messageText =
		`📋 *پیش‌نمایش نهایی نگاشت محصول*\n\n` +
		`🏷 نام محصول در فروشگاه: *${escapeMarkdown(preview.name)}*\n` +
		`🏢 ارائه‌دهنده: ${escapeMarkdown(preview.providerName)} (\`${escapeMarkdownCode(preview.providerSlug)}\`)\n` +
		`💵 قیمت عمده: \`$${preview.rawPriceUsd.toFixed(2)}\`\n` +
		`📊 حاشیه سود: \`${preview.marginPct}%\` (${marginSourceLabel})\n` +
		`💰 قیمت فروش (دلار): *$${preview.buyerPriceUsd.toFixed(2)}*\n` +
		`⚙️ استراتژی تحویل: \`${preview.fulfillmentStrategy}\`\n\n` +
		`📝 *قالب تحویل:*\n${escapeMarkdown(preview.deliveryTemplate)}\n\n` +
		`👁 *نمونه خروجی برای خریدار:*\n${preview.renderedSample}\n\n` +
		`آیا اطلاعات فوق را برای ایجاد خدمت فعال در کاتالوگ تایید می‌کنید؟`;

	return {
		messageText,
		keyboard: getMappingPreviewKeyboard(),
	};
}
```

#### Verified Code (`src/bot/admin/conversations/provider-mapping.conversation.ts`)
```typescript
import type { Context } from "grammy";
import Decimal from "decimal.js";
import type { BotConversation } from "@/bot/context";
import type { ProviderCatalogService } from "@/modules/provider/provider-catalog.service";
import type { ProviderSlug } from "@/modules/provider/provider.schema";
import {
	ProviderMappingService,
	calculateResellerPrice,
	parseResellerMarginInput,
	type ProviderMappingSource,
	type ProviderProductMappingSource,
} from "@/modules/provider/provider-mapping.service";
import {
	getProviderProductTemplateProfile,
	resolveProviderProductTemplateProfile,
	validateDeliveryTemplate,
	type ProviderProductProfileKind,
	type ProviderProductTemplateProfile,
} from "@/modules/provider/delivery-template";
import { isCancelCommand, isConfirmCommand } from "@/bot/admin/conversations/catalog.conversation";
import { escapeMarkdown, replyWithMarkdownFallback } from "@/core/shared/telegram.utils";
import {
	buildDeliveryTemplatePromptView,
	buildMappingPreviewView,
	buildMarginPromptView,
	getCancelInlineKeyboard,
	getDeliveryTemplateKeyboard,
	getMarginSelectionKeyboard,
} from "@/bot/admin/keyboards/provider-mapping.keyboards";

export type MapProviderProductConversation = BotConversation;
export const MAP_PROVIDER_PRODUCT_CONVERSATION_ID = "map_provider_product";

const CANCEL_MESSAGE = "❌ عملیات نگاشت محصول به کاتالوگ لغو شد.";
const PROFILE_CALLBACK_REGEX = /^pmap:profile:(LICENSE_KEY|EMAIL_ACTIVATION|SHOP_ACCOUNT|VERIFICATION)$/;

type SerializedProduct = Omit<ProviderProductMappingSource, "rawPriceUsd"> & { rawPriceUsd: string };
type SerializedProvider = Omit<ProviderMappingSource, "defaultMarginPct"> & {
	slug: ProviderSlug;
	defaultMarginPct: string;
};

type WaitOutcome = { cancelled: true } | { cancelled: false; ctx: Context; text: string; cb: string | undefined };

async function answerCallbackSafely(ctx: Context): Promise<void> {
	if (ctx.callbackQuery) {
		try {
			await ctx.answerCallbackQuery();
		} catch {}
	}
}

async function waitForInputOrCancel(conversation: BotConversation): Promise<WaitOutcome> {
	const nextCtx = await conversation.wait();
	const text = nextCtx.message?.text ?? "";
	const cb = nextCtx.callbackQuery?.data;

	if (cb === "flow:cancel" || isCancelCommand(text)) {
		await answerCallbackSafely(nextCtx);
		await nextCtx.reply(CANCEL_MESSAGE);
		return { cancelled: true };
	}

	return { cancelled: false, ctx: nextCtx, text, cb };
}

interface MarginSelectionResult {
	marginPct: string;
	marginOverridePct: string | undefined;
	buyerPriceUsd: string;
}

async function promptMarginStep(
	conversation: BotConversation,
	ctx: Context,
	product: SerializedProduct,
	provider: SerializedProvider,
): Promise<MarginSelectionResult | null> {
	const defaultMarginPct = new Decimal(provider.defaultMarginPct).toFixed(2);
	const suggestedPrice = calculateResellerPrice(product.rawPriceUsd, defaultMarginPct);
	const suggestedPriceUsd = suggestedPrice.toFixed(2);
	const initialView = buildMarginPromptView(product, provider, suggestedPriceUsd);

	await replyWithMarkdownFallback(ctx, initialView.messageText, {
		reply_markup: initialView.keyboard,
	});

	const retryKeyboard = getMarginSelectionKeyboard(defaultMarginPct, suggestedPriceUsd);

	while (true) {
		const outcome = await waitForInputOrCancel(conversation);
		if (outcome.cancelled) {
			return null;
		}

		const { ctx: nextCtx, text, cb } = outcome;

		if (cb === "pmap:margin:default" || isConfirmCommand(text)) {
			await answerCallbackSafely(nextCtx);
			if (suggestedPrice.toDecimal().lte(0)) {
				await replyWithMarkdownFallback(
					nextCtx,
					"❌ قیمت محاسبه‌شده با حاشیه سود پیش‌فرض باید بیشتر از $0.00 باشد. لطفاً حاشیه سود بالاتری وارد کنید:",
					{ reply_markup: retryKeyboard },
				);
				continue;
			}
			return {
				marginPct: defaultMarginPct,
				marginOverridePct: undefined,
				buyerPriceUsd: suggestedPriceUsd,
			};
		}

		const parsedMargin = parseResellerMarginInput(text);
		if (parsedMargin !== null) {
			const calculated = calculateResellerPrice(product.rawPriceUsd, parsedMargin);
			if (calculated.toDecimal().gt(0)) {
				return {
					marginPct: parsedMargin,
					marginOverridePct: parsedMargin,
					buyerPriceUsd: calculated.toFixed(2),
				};
			}
			await replyWithMarkdownFallback(
				nextCtx,
				"❌ قیمت نهایی برای خریدار باید بیشتر از $0.00 باشد. لطفاً درصد حاشیه سود بالاتری وارد کنید:",
				{ reply_markup: retryKeyboard },
			);
			continue;
		}

		await replyWithMarkdownFallback(
			nextCtx,
			"❌ درصد حاشیه سود نامعتبر است. لطفاً یک عدد معتبر بین ۰ تا ۹۹۹.۹۹ وارد کنید (مثال: `25` یا `15.5`) یا پیش‌فرض را تایید نمایید:",
			{ reply_markup: retryKeyboard },
		);
	}
}

interface DeliveryTemplateStepResult {
	deliveryTemplate: string;
	productType: ProviderProductProfileKind;
}

async function promptDeliveryTemplateStep(
	conversation: BotConversation,
	ctx: Context,
	marginPct: string,
	buyerPriceUsd: string,
	initialProfile: ProviderProductTemplateProfile,
): Promise<DeliveryTemplateStepResult | null> {
	let profile = initialProfile;
	const initialView = buildDeliveryTemplatePromptView(marginPct, buyerPriceUsd, profile);
	await replyWithMarkdownFallback(ctx, initialView.messageText, {
		reply_markup: initialView.keyboard,
	});

	while (true) {
		const outcome = await waitForInputOrCancel(conversation);
		if (outcome.cancelled) {
			return null;
		}

		const { ctx: nextCtx, text, cb } = outcome;
		const profileMatch = cb?.match(PROFILE_CALLBACK_REGEX);
		if (profileMatch && profileMatch[1]) {
			await answerCallbackSafely(nextCtx);
			profile = getProviderProductTemplateProfile(profileMatch[1] as ProviderProductProfileKind);
			const updatedView = buildDeliveryTemplatePromptView(marginPct, buyerPriceUsd, profile);
			await replyWithMarkdownFallback(nextCtx, updatedView.messageText, {
				reply_markup: updatedView.keyboard,
			});
			continue;
		}

		const validation = validateDeliveryTemplate(text, profile.allowedPlaceholders);
		if (validation.valid) {
			return {
				deliveryTemplate: validation.normalizedTemplate,
				productType: profile.kind,
			};
		}

		await replyWithMarkdownFallback(nextCtx, validation.message, {
			reply_markup: getDeliveryTemplateKeyboard(profile.kind),
		});
	}
}

async function promptRenameStep(conversation: BotConversation, ctx: Context): Promise<string | null> {
	await ctx.reply("🏷 لطفاً نام نمایشی جدید محصول را برای فروشگاه وارد کنید:", {
		reply_markup: getCancelInlineKeyboard(),
	});

	while (true) {
		const outcome = await waitForInputOrCancel(conversation);
		if (outcome.cancelled) {
			return null;
		}

		const trimmed = outcome.text.trim();
		if (trimmed.length > 0) {
			return trimmed;
		}

		await outcome.ctx.reply("❌ نام محصول نمی‌تواند خالی باشد. لطفاً نام نمایشی محصول را وارد کنید:", {
			reply_markup: getCancelInlineKeyboard(),
		});
	}
}

/**
 * Creates the grammY conversation for mapping a cached ProviderProduct into an active CatalogItem
 * with automated margin pricing, Delivery Template configuration, preview card, and persistence.
 */
export function createProviderMappingConversation(
	providerCatalogService: ProviderCatalogService,
	providerMappingService: ProviderMappingService,
) {
	return async function mapProviderProductConversation(
		conversation: MapProviderProductConversation,
		ctx: Context,
	): Promise<void> {
		const callbackData = ctx.callbackQuery?.data;
		const match = callbackData?.match(/^pcat:map:([^:]+)$/);
		await answerCallbackSafely(ctx);

		if (!match || !match[1]) {
			await ctx.reply("⚠️ شناسه محصول ارائه‌دهنده نامعتبر است.");
			return;
		}

		const productId = match[1];
		const snapshot = await conversation.external(async () => {
			const found = await providerCatalogService.getProductWithProvider(productId);
			if (!found) {
				return null;
			}
			return {
				product: {
					id: found.product.id,
					externalProductId: found.product.externalProductId,
					name: found.product.name,
					description: found.product.description,
					rawPriceUsd: found.product.rawPriceUsd.toFixed(2),
					inStock: found.product.inStock,
					metadata: found.product.metadata,
				} satisfies SerializedProduct,
				provider: {
					id: found.provider.id,
					slug: found.provider.slug,
					name: found.provider.name,
					defaultMarginPct: found.provider.defaultMarginPct.toFixed(2),
				} satisfies SerializedProvider,
			};
		});

		if (!snapshot) {
			await ctx.reply("⚠️ محصول ارائه‌دهنده مورد نظر یافت نشد.");
			return;
		}

		const marginSelection = await promptMarginStep(conversation, ctx, snapshot.product, snapshot.provider);
		if (!marginSelection) {
			return;
		}

		const initialProfile = resolveProviderProductTemplateProfile(snapshot.provider.slug, snapshot.product.metadata);
		const templateSelection = await promptDeliveryTemplateStep(
			conversation,
			ctx,
			marginSelection.marginPct,
			marginSelection.buyerPriceUsd,
			initialProfile,
		);
		if (!templateSelection) {
			return;
		}

		let customName: string | undefined;
		while (true) {
			const preview = providerMappingService.buildMappingPreview({
				product: snapshot.product,
				provider: snapshot.provider,
				customName,
				marginOverridePct: marginSelection.marginOverridePct,
				productType: templateSelection.productType,
				deliveryTemplate: templateSelection.deliveryTemplate,
			});

			const previewView = buildMappingPreviewView(preview);
			await replyWithMarkdownFallback(ctx, previewView.messageText, {
				reply_markup: previewView.keyboard,
			});

			const outcome = await waitForInputOrCancel(conversation);
			if (outcome.cancelled) {
				return;
			}

			const { ctx: confirmCtx, text: confirmText, cb: confirmCb } = outcome;

			if (confirmCb === "pmap:rename") {
				await answerCallbackSafely(confirmCtx);
				const renamed = await promptRenameStep(conversation, confirmCtx);
				if (!renamed) {
					return;
				}
				customName = renamed;
				continue;
			}

			if (confirmCb === "flow:confirm" || isConfirmCommand(confirmText)) {
				await answerCallbackSafely(confirmCtx);
				break;
			}

			await confirmCtx.reply("❌ لطفاً برای نهایی‌سازی از دکمه‌های زیر استفاده کنید.");
		}

		const created = await conversation.external(async () => {
			const result = await providerMappingService.mapProductToCatalog({
				providerProductId: snapshot.product.id,
				customName,
				marginOverridePct: marginSelection.marginOverridePct,
				productType: templateSelection.productType,
				deliveryTemplate: templateSelection.deliveryTemplate,
			});
			return {
				id: result.catalogItem.id,
				name: result.catalogItem.name,
				usdPrice: result.catalogItem.usdPrice,
				isActive: result.catalogItem.isActive,
				fulfillmentStrategy: result.catalogItem.fulfillmentStrategy,
			};
		});

		const visibilityNote = created.isActive
			? "این خدمت هم‌اکنون در فروشگاه (/shop) برای خریداران فعال است."
			: "⚠️ این خدمت به دلیل ناموجود بودن نزد ارائه‌دهنده به صورت غیرفعال ذخیره شد و پس از موجود شدن در فروشگاه (/shop) فعال خواهد شد.";

		await replyWithMarkdownFallback(
			ctx,
			`✅ *محصول با موفقیت به کاتالوگ فروشگاه نگاشت شد!*\n\n` +
				`🏷 نام خدمت: *${escapeMarkdown(created.name)}*\n` +
				`🆔 شناسه خدمت: \`${created.id}\`\n` +
				`💰 قیمت فروش: *$${created.usdPrice}*\n` +
				`⚙️ استراتژی تحویل: \`${created.fulfillmentStrategy}\`\n\n` +
				visibilityNote,
		);
	};
}
```

#### Verified Code (Handler, Composer, Conversation Registry, and Admin Exports)
In `src/bot/admin/handlers/provider-catalog.handler.ts`:
```typescript
/**
 * Handles tapping [🔗 نگاشت به کاتالوگ] (`pcat:map:<productId>`):
 * verifies Admin privilege and starts a fresh provider-mapping setup conversation.
 */
export async function handleProviderCatalogMapCallback(
	ctx: BotContext,
	options?: ProviderCatalogHandlerOptions,
): Promise<void> {
	if (!(await ensureAdminCallback(ctx, options))) {
		return;
	}

	try {
		await ctx.conversation.exit(MAP_PROVIDER_PRODUCT_CONVERSATION_ID);
	} catch {}

	await ctx.conversation.enter(MAP_PROVIDER_PRODUCT_CONVERSATION_ID);
}
```
In `src/bot/admin/admin.composer.ts`:
```typescript
	composer.callbackQuery(/^pcat:map:([^:]+)$/, async (ctx) => {
		await handleProviderCatalogMapCallback(ctx, {
			adminIds: options?.adminIds,
		});
	});
```
In `src/bot/conversations.ts`:
```typescript
	{
		id: MAP_PROVIDER_PRODUCT_CONVERSATION_ID,
		factory: (container) =>
			createProviderMappingConversation(
				container.resolve(ProviderCatalogService),
				container.resolve(ProviderMappingService),
			),
	},
```
In `src/bot/admin/index.ts`:
```typescript
export * from "@/bot/admin/conversations/provider-mapping.conversation";
export * from "@/bot/admin/keyboards/provider-mapping.keyboards";
```

#### Code Walkthrough
- `handleProviderCatalogMapCallback()` checks `ensureAdminCallback()` explicitly instead of silently returning through `adminAuth` middleware, guaranteeing non-Admins receive an immediate `"⛔ دسترسی غیرمجاز."` alert.
- Exiting any prior `MAP_PROVIDER_PRODUCT_CONVERSATION_ID` session before entering ensures tapping `[🔗 نگاشت به کاتالوگ]` on a new product cleanly restarts the conversation with the newly clicked `productId`.

---

## 5. Verification & Testing (TDD Walkthrough)

### Seam & Test Strategy
We test strictly at real public **seams** without mocking internal collaborators:
1. **Database Schema & Catalog Persistence Seam**: `tests/core/database/migrations.test.ts` and `tests/modules/catalog/catalog-polymorphic.test.ts` verify against PostgreSQL that `'PROVIDER_FULFILLMENT'` is accepted by `fulfillment_strategy` and persisted alongside `provider_product_id` and `requirement_config.deliveryTemplate`.
2. **Pure Template Engine Seam**: `tests/modules/provider/delivery-template.test.ts` verifies profile resolution, placeholder enforcement (including missing/unsupported tags), and sanitized rendering.
3. **Mapping Service Seam**: `tests/modules/provider/provider-mapping.service.test.ts` exercises `ProviderMappingService` + DI container against real PostgreSQL for default margin calculation, custom numeric overrides, Persian/Arabic digit parsing, out-of-stock inactive persistence, and typed error paths.
4. **End-to-End Telegram Bot Seam**: `tests/bot/admin/provider-mapping.test.ts` drives a full `createBot()` instance via `handleUpdate()` with `createMockFetch` and real PostgreSQL—walking from `/provider_catalog` -> product detail -> `[🔗 نگاشت به کاتالوگ]` -> margin acceptance/override -> product-type switch -> template rejection/acceptance -> optional rename -> summary preview -> confirmation -> Buyer `/shop` visibility.

### Verified Test Code (`tests/modules/provider/delivery-template.test.ts`)
```typescript
import { describe, it, expect } from "vitest";
import {
	KNOWN_DELIVERY_PLACEHOLDERS,
	getProviderProductTemplateProfile,
	renderDeliveryTemplate,
	resolveProviderProductTemplateProfile,
	validateDeliveryTemplate,
} from "@/modules/provider/delivery-template";

describe("DeliveryTemplate & Product Profile Engine", () => {
	describe("resolveProviderProductTemplateProfile()", () => {
		it("resolves PRODSELLER default products as LICENSE_KEY requiring {{key}}", () => {
			const profile = resolveProviderProductTemplateProfile("PRODSELLER", null);
			expect(profile.kind).toBe("LICENSE_KEY");
			expect(profile.allowedPlaceholders).toEqual(["key"]);
			expect(profile.defaultTemplate).toContain("{{key}}");
		});

		it("resolves PRODSELLER email-activation products as EMAIL_ACTIVATION", () => {
			const profile = resolveProviderProductTemplateProfile("PRODSELLER", {
				requiresEmailActivation: true,
			});
			expect(profile.kind).toBe("EMAIL_ACTIVATION");
			expect(profile.allowedPlaceholders).toContain("email");
			expect(profile.allowedPlaceholders).toContain("key");
		});

		it("resolves PIXVERIFY shop products as SHOP_ACCOUNT allowing {{email}}, {{password}}, {{totp}}", () => {
			const profile = resolveProviderProductTemplateProfile("PIXVERIFY", { serviceType: "shop" });
			expect(profile.kind).toBe("SHOP_ACCOUNT");
			expect(profile.allowedPlaceholders).toEqual(["email", "password", "totp", "key"]);
		});

		it("resolves PIXVERIFY verification products as VERIFICATION allowing {{result_url}} and {{email}}", () => {
			const profile = resolveProviderProductTemplateProfile("PIXVERIFY", {
				serviceType: "verification",
				verificationType: "GOOGLE_ONE",
			});
			expect(profile.kind).toBe("VERIFICATION");
			expect(profile.allowedPlaceholders).toContain("result_url");
			expect(profile.allowedPlaceholders).toContain("email");
			expect(profile.defaultTemplate).toContain("`{{result_url}}`");
		});

		it("retrieves explicit profile definitions via getProviderProductTemplateProfile()", () => {
			expect(getProviderProductTemplateProfile("SHOP_ACCOUNT").allowedPlaceholders).toContain("password");
			expect(getProviderProductTemplateProfile("LICENSE_KEY").allowedPlaceholders).toEqual(["key"]);
		});
	});

	describe("validateDeliveryTemplate()", () => {
		it("accepts custom markdown template containing recognized placeholders for LICENSE_KEY", () => {
			const result = validateDeliveryTemplate("🎉 *سرویس تحویل شد:*\nکد فعال‌سازی: `{{key}}`", ["key"]);
			expect(result).toEqual({
				valid: true,
				normalizedTemplate: "🎉 *سرویس تحویل شد:*\nکد فعال‌سازی: `{{key}}`",
				placeholders: ["key"],
			});
		});

		it("accepts multi-placeholder templates for SHOP_ACCOUNT even when optional {{totp}} is omitted", () => {
			const result = validateDeliveryTemplate("ایمیل: {{email}}\nرمز عبور: {{password}}", [
				"email",
				"password",
				"totp",
				"key",
			]);
			expect(result.valid).toBe(true);
			if (result.valid) {
				expect(result.placeholders).toEqual(["email", "password"]);
			}
		});

		it("rejects empty or whitespace-only templates", () => {
			const result = validateDeliveryTemplate("   \n  ", KNOWN_DELIVERY_PLACEHOLDERS);
			expect(result.valid).toBe(false);
			if (!result.valid) {
				expect(result.reason).toBe("EMPTY");
			}
		});

		it("rejects templates without any recognized placeholder", () => {
			const result = validateDeliveryTemplate("سفارش شما تکمیل شد!", ["key"]);
			expect(result.valid).toBe(false);
			if (!result.valid) {
				expect(result.reason).toBe("MISSING_PLACEHOLDER");
				expect(result.message).toContain("{{key}}");
			}
		});

		it("rejects templates containing unknown or unsupported placeholders for the product type", () => {
			const unknownTag = validateDeliveryTemplate("کد: {{key}} - {{bogus_var}}", ["key"]);
			expect(unknownTag.valid).toBe(false);
			if (!unknownTag.valid) {
				expect(unknownTag.reason).toBe("UNSUPPORTED_PLACEHOLDERS");
				expect(unknownTag.unsupportedPlaceholders).toEqual(["bogus_var"]);
			}

			const wrongTypeTag = validateDeliveryTemplate("ایمیل: {{email}}", ["key"]);
			expect(wrongTypeTag.valid).toBe(false);
			if (!wrongTypeTag.valid) {
				expect(wrongTypeTag.reason).toBe("UNSUPPORTED_PLACEHOLDERS");
				expect(wrongTypeTag.unsupportedPlaceholders).toEqual(["email"]);
			}
		});
	});

	describe("renderDeliveryTemplate()", () => {
		it("substitutes recognized placeholders including whitespace-padded tags", () => {
			const rendered = renderDeliveryTemplate("🎉 سرویس تحویل شد:\nکد فعال‌سازی: {{ key }}", {
				key: "WIN11-ABCD-1234",
			});
			expect(rendered).toBe("🎉 سرویس تحویل شد:\nکد فعال‌سازی: WIN11-ABCD-1234");
		});

		it("sanitizes missing optional variables without leaking raw {{...}} or undefined", () => {
			const rendered = renderDeliveryTemplate(
				"ایمیل: {{email}}\nرمز عبور: {{password}}\nکد تایید: {{totp}}\nلینک: {{result_url}}",
				{
					email: "buyer@example.com",
					password: "Secret#99",
				},
			);
			expect(rendered).toContain("ایمیل: buyer@example.com");
			expect(rendered).toContain("رمز عبور: Secret#99");
			expect(rendered).not.toContain("{{totp}}");
			expect(rendered).not.toContain("{{result_url}}");
			expect(rendered).not.toContain("undefined");
		});

		it("maps camelCase resultUrl onto {{result_url}} seamlessly", () => {
			const rendered = renderDeliveryTemplate("نتیجه: {{result_url}}", {
				resultUrl: "https://pixverify.shop/v/999",
			});
			expect(rendered).toBe("نتیجه: https://pixverify.shop/v/999");
		});
	});
});
```

### Verified Test Code (`tests/modules/provider/provider-mapping.service.test.ts`)
```typescript
import "reflect-metadata";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupTestDatabase } from "@tests/helpers/test-db";
import { TOKENS } from "@/core/di/tokens";
import { ProviderService } from "@/modules/provider/provider.service";
import type { IProviderProductRepository } from "@/modules/provider/provider-product.repository.interface";
import { CatalogService } from "@/modules/catalog/catalog.service";
import { UsdAmount } from "@/core/shared/money.vo";
import {
	InvalidDeliveryTemplateError,
	InvalidResellerMarginError,
	ProviderProductNotFoundError,
} from "@/modules/provider/provider.errors";
import {
	ProviderMappingService,
	calculateResellerPrice,
	parseResellerMarginInput,
} from "@/modules/provider/provider-mapping.service";

describe("ProviderMappingService (Integration & Pricing)", () => {
	const { container } = setupTestDatabase();
	const originalEnv = { ...process.env };
	const validCryptoKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

	let providerService: ProviderService;
	let providerProductRepo: IProviderProductRepository;
	let catalogService: CatalogService;
	let mappingService: ProviderMappingService;

	beforeEach(() => {
		process.env.CREDENTIALS_ENCRYPTION_KEY = validCryptoKey;
		providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		providerProductRepo = container.resolve<IProviderProductRepository>(TOKENS.ProviderProductRepository);
		catalogService = container.resolve<CatalogService>(TOKENS.CatalogService);
		mappingService = container.resolve<ProviderMappingService>(TOKENS.ProviderMappingService);
	});

	afterEach(() => {
		process.env = { ...originalEnv };
	});

	describe("Pricing & Margin Helpers", () => {
		it("calculates buyer price with Decimal precision and half-up rounding", () => {
			expect(calculateResellerPrice("9.50", "20.00").toFixed(2)).toBe("11.40");
			expect(calculateResellerPrice("3.33", "10.00").toFixed(2)).toBe("3.66");
			expect(calculateResellerPrice("3.35", "15.00").toFixed(2)).toBe("3.85");
			expect(calculateResellerPrice("10.00", "0").toFixed(2)).toBe("10.00");
		});

		it("parses localized Persian/Arabic digits and rejects invalid margins", () => {
			expect(parseResellerMarginInput("۲۵٪")).toBe("25.00");
			expect(parseResellerMarginInput(" 12.5 % ")).toBe("12.50");
			expect(parseResellerMarginInput("٠")).toBe("0.00");
			expect(parseResellerMarginInput("-5")).toBeNull();
			expect(parseResellerMarginInput("1000")).toBeNull();
			expect(parseResellerMarginInput("12.345")).toBeNull();
			expect(parseResellerMarginInput("abc")).toBeNull();
		});
	});

	describe("mapProductToCatalog()", () => {
		it("creates an active CatalogItem using provider default margin and persisted deliveryTemplate", async () => {
			const provider = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				apiKey: "psk_test_123",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});

			const [product] = await providerProductRepo.upsertCatalog(provider.id, [
				{
					externalProductId: "ps_win11_pro",
					name: "Windows 11 Pro Retail Key",
					description: "Instant license key",
					rawPriceUsd: new UsdAmount("4.50"),
					inStock: true,
					metadata: null,
				},
			]);

			const result = await mappingService.mapProductToCatalog({
				providerProductId: product!.id,
				deliveryTemplate: "🎉 سرویس تحویل شد:\nکد فعال‌سازی: {{key}}",
			});

			expect(result.catalogItem.id).toBeDefined();
			expect(result.catalogItem.name).toBe("Windows 11 Pro Retail Key");
			expect(result.catalogItem.usdPrice).toBe("5.40"); // 4.50 * 1.20
			expect(result.catalogItem.isActive).toBe(true);
			expect(result.catalogItem.providerProductId).toBe(product!.id);
			expect(result.catalogItem.fulfillmentStrategy).toBe("PROVIDER_FULFILLMENT");
			expect(result.catalogItem.catalogType).toBe("STATIC_DELIVERY");
			expect(result.catalogItem.requirementConfig).toEqual({
				deliveryTemplate: "🎉 سرویس تحویل شد:\nکد فعال‌سازی: {{key}}",
			});
			expect(result.preview.renderedSample).toContain("XXXX-YYYY-ZZZZ-1234");

			const activeItems = await catalogService.listActive();
			expect(activeItems.some((item) => item.id === result.catalogItem.id)).toBe(true);
		});

		it("applies custom marginOverridePct and custom display name when provided", async () => {
			const provider = await providerService.registerProvider({
				slug: "PIXVERIFY",
				name: "PixVerify",
				apiKey: "pk_live_123",
				baseUrl: "https://pixverify.shop/api/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "40.00",
			});

			const [product] = await providerProductRepo.upsertCatalog(provider.id, [
				{
					externalProductId: "pv_gpt_plus",
					name: "ChatGPT Plus Pre-stocked",
					description: "Monthly shared account",
					rawPriceUsd: new UsdAmount("8.00"),
					inStock: true,
					metadata: { serviceType: "shop" },
				},
			]);

			const result = await mappingService.mapProductToCatalog({
				providerProductId: product!.id,
				customName: "اکانت اختصاصی ChatGPT Plus",
				marginOverridePct: "35",
				deliveryTemplate: "ایمیل: {{email}}\nرمز عبور: {{password}}",
			});

			expect(result.catalogItem.name).toBe("اکانت اختصاصی ChatGPT Plus");
			expect(result.catalogItem.usdPrice).toBe("10.80"); // 8.00 * 1.35
			expect(result.catalogItem.requirementConfig).toEqual({
				deliveryTemplate: "ایمیل: {{email}}\nرمز عبور: {{password}}",
				marginOverridePct: 35,
			});
			expect(result.preview.isMarginOverride).toBe(true);
			expect(result.preview.marginPct).toBe("35.00");
			expect(result.preview.renderedSample).toContain("account@example.com");
		});

		it("creates out-of-stock provider items as inactive and supports explicit productType override", async () => {
			const provider = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				apiKey: "psk_test_123",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});

			const [product] = await providerProductRepo.upsertCatalog(provider.id, [
				{
					externalProductId: "ps_oos_acc",
					name: "Out of Stock Account",
					description: null,
					rawPriceUsd: new UsdAmount("5.00"),
					inStock: false,
					metadata: null,
				},
			]);

			const result = await mappingService.mapProductToCatalog({
				providerProductId: product!.id,
				productType: "SHOP_ACCOUNT",
				deliveryTemplate: "ایمیل: {{email}}\nرمز عبور: {{password}}",
			});

			expect(result.catalogItem.isActive).toBe(false);
			const activeItems = await catalogService.listActive();
			expect(activeItems.some((item) => item.id === result.catalogItem.id)).toBe(false);
		});

		it("rejects unknown productId, invalid margin overrides, and invalid delivery templates", async () => {
			await expect(
				mappingService.mapProductToCatalog({
					providerProductId: "00000000-0000-0000-0000-000000000099",
					deliveryTemplate: "{{key}}",
				}),
			).rejects.toThrow(ProviderProductNotFoundError);

			const provider = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				apiKey: "psk_test_123",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});
			const [product] = await providerProductRepo.upsertCatalog(provider.id, [
				{
					externalProductId: "ps_key",
					name: "Key Item",
					description: null,
					rawPriceUsd: new UsdAmount("5.00"),
					inStock: true,
					metadata: null,
				},
			]);

			await expect(
				mappingService.mapProductToCatalog({
					providerProductId: product!.id,
					marginOverridePct: "-10",
					deliveryTemplate: "Key: {{key}}",
				}),
			).rejects.toThrow(InvalidResellerMarginError);

			await expect(
				mappingService.mapProductToCatalog({
					providerProductId: product!.id,
					deliveryTemplate: "Plain text without placeholder",
				}),
			).rejects.toThrow(InvalidDeliveryTemplateError);
		});
	});
});
```

### Verified Test Code (`tests/bot/admin/provider-mapping.test.ts`)
```typescript
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDatabase } from "@tests/helpers/test-db";
import { createMockFetch, type MockEditedMessage, type MockAnsweredCallbackQuery } from "@tests/helpers/mock-context";
import { createBot } from "@/bot/bot";
import { TOKENS } from "@/core/di/tokens";
import { ProviderService } from "@/modules/provider/provider.service";
import type { IProviderProductRepository } from "@/modules/provider/provider-product.repository.interface";
import { UsdAmount } from "@/core/shared/money.vo";
import { catalogItems } from "@/modules/catalog/catalog.schema";
import { BuyerService } from "@/modules/buyer/buyer.service";
import type { IWalletRepository } from "@/modules/wallet/wallet.repository.interface";

describe("Admin Provider Product Mapping & Delivery Template Conversation", () => {
	const { db, container } = setupTestDatabase();
	const adminChatId = 111222333;
	const buyerChatId = 444555666;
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

	function makeMessageUpdate(updateId: number, chatId: number, text: string) {
		const isCommand = text.startsWith("/");
		const commandLength = text.indexOf(" ") > 0 ? text.indexOf(" ") : text.length;

		const message: Record<string, unknown> = {
			message_id: updateId,
			date: Math.floor(Date.now() / 1000),
			chat: { id: chatId, type: "private", first_name: "User" },
			from: { id: chatId, is_bot: false, first_name: "User" },
			text,
		};

		if (isCommand) {
			message.entities = [{ offset: 0, length: commandLength, type: "bot_command" }];
		}

		return {
			update_id: updateId,
			message,
		} as any;
	}

	function makeCallbackQueryUpdate(updateId: number, chatId: number, data: string, messageId = 10) {
		return {
			update_id: updateId,
			callback_query: {
				id: `cq_${updateId}`,
				from: { id: chatId, is_bot: false, first_name: "User" },
				data,
				message: {
					message_id: messageId,
					date: Math.floor(Date.now() / 1000),
					chat: { id: chatId, type: "private" },
					text: "📦 جزئیات محصول ارائه‌دهنده",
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

	async function seedProdSellerAndPixVerifyProducts() {
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		const productRepo = container.resolve<IProviderProductRepository>(TOKENS.ProviderProductRepository);

		const prodseller = await providerService.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller Wholesale",
			apiKey: "psk_test_111",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
		});

		const pixverify = await providerService.registerProvider({
			slug: "PIXVERIFY",
			name: "PixVerify",
			apiKey: "pk_live_222",
			baseUrl: "https://pixverify.shop/api/v1",
			defaultMarginPct: "25.00",
			balanceThresholdUsd: "40.00",
		});

		const [psProduct] = await productRepo.upsertCatalog(prodseller.id, [
			{
				externalProductId: "ps_win11_pro",
				name: "Windows 11 Pro OEM",
				description: "Instant retail license key",
				rawPriceUsd: new UsdAmount("4.50"),
				inStock: true,
				metadata: null,
			},
		]);

		const [pvProduct] = await productRepo.upsertCatalog(pixverify.id, [
			{
				externalProductId: "pv_chatgpt_acc",
				name: "ChatGPT Plus Account",
				description: "Pre-stocked shared account",
				rawPriceUsd: new UsdAmount("8.00"),
				inStock: true,
				metadata: { serviceType: "shop" },
			},
		]);

		return { prodseller, pixverify, psProduct: psProduct!, pvProduct: pvProduct! };
	}

	it("blocks non-admin callback attempts on pcat:map:<productId>", async () => {
		const { psProduct } = await seedProdSellerAndPixVerifyProducts();
		const { bot, answeredCallbackQueries } = createTestBot();

		await bot.handleUpdate(makeCallbackQueryUpdate(1, nonAdminChatId, `pcat:map:${psProduct.id}`));

		expect(answeredCallbackQueries).toHaveLength(1);
		expect(answeredCallbackQueries[0]!.show_alert).toBe(true);
		expect(answeredCallbackQueries[0]!.text).toContain("دسترسی غیرمجاز");
	});

	it("completes end-to-end ProdSeller mapping with default margin, template validation, preview, persistence, and /shop visibility", async () => {
		const { psProduct } = await seedProdSellerAndPixVerifyProducts();
		const { bot, sentMessages, editedMessages } = createTestBot();

		// 1. Open /provider_catalog PRODSELLER -> view detail card -> tap [🔗 نگاشت به کاتالوگ]
		await bot.handleUpdate(makeMessageUpdate(1, adminChatId, "/provider_catalog PRODSELLER"));
		const listBtns = sentMessages[0]!.reply_markup.inline_keyboard.flat();
		const viewBtn = listBtns.find((b: any) => b.callback_data.startsWith("pcat:view:"));
		expect(viewBtn).toBeDefined();

		await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, viewBtn.callback_data));
		const detailBtns = editedMessages[0]!.reply_markup.inline_keyboard.flat();
		const mapBtn = detailBtns.find((b: any) => b.text.includes("نگاشت به کاتالوگ"));
		expect(mapBtn).toBeDefined();
		expect(mapBtn.callback_data).toBe(`pcat:map:${psProduct.id}`);

		// 2. Tap Map to Catalog -> shows raw price ($4.50), default margin (20.00%), suggested price ($5.40)
		await bot.handleUpdate(makeCallbackQueryUpdate(3, adminChatId, mapBtn.callback_data));
		const marginPrompt = sentMessages[1]!;
		expect(marginPrompt.text).toContain("4.50");
		expect(marginPrompt.text).toContain("20.00%");
		expect(marginPrompt.text).toContain("5.40");

		// 3. Accept default margin
		await bot.handleUpdate(makeCallbackQueryUpdate(4, adminChatId, "pmap:margin:default"));
		const templatePrompt = sentMessages[2]!;
		expect(templatePrompt.text).toContain("5.40");
		expect(templatePrompt.text).toContain("{{key}}");

		// 4. Reject invalid template without recognized placeholder and wrong placeholder
		await bot.handleUpdate(makeMessageUpdate(5, adminChatId, "سفارش شما آماده است بدون تگ"));
		expect(sentMessages[3]!.text).toContain("حداقل شامل یکی از متغیرهای مجاز");

		await bot.handleUpdate(makeMessageUpdate(6, adminChatId, "ایمیل: {{email}}"));
		expect(sentMessages[4]!.text).toContain("مجاز نیستند");

		// 5. Submit valid custom markdown template
		const customTemplate = "🎉 *سرویس تحویل شد:*\nکد فعال‌سازی: `{{key}}`";
		await bot.handleUpdate(makeMessageUpdate(7, adminChatId, customTemplate));

		// 6. Preview card displays internal name, USD price, margin, PROVIDER_FULFILLMENT, and rendered sample
		const previewMsg = sentMessages[5]!;
		expect(previewMsg.text).toContain("Windows 11 Pro OEM");
		expect(previewMsg.text).toContain("5.40");
		expect(previewMsg.text).toContain("20.00%");
		expect(previewMsg.text).toContain("PROVIDER_FULFILLMENT");
		expect(previewMsg.text).toContain("XXXX-YYYY-ZZZZ-1234");

		// 7. Confirm mapping -> creates active CatalogItem
		await bot.handleUpdate(makeCallbackQueryUpdate(8, adminChatId, "flow:confirm"));
		const successMsg = sentMessages[6]!;
		expect(successMsg.text).toContain("موفقیت");
		expect(successMsg.text).toContain("5.40");

		const rows = await db.select().from(catalogItems).where(eq(catalogItems.providerProductId, psProduct.id));
		expect(rows).toHaveLength(1);
		const item = rows[0]!;
		expect(item.name).toBe("Windows 11 Pro OEM");
		expect(item.usdPrice).toBe("5.40");
		expect(item.isActive).toBe(true);
		expect(item.fulfillmentStrategy).toBe("PROVIDER_FULFILLMENT");
		expect(item.providerProductId).toBe(psProduct.id);
		expect(item.requirementConfig).toEqual({
			deliveryTemplate: customTemplate,
		});

		// 8. Verify Buyer sees the newly mapped item immediately in /shop without exposing provider identity
		const buyerService = container.resolve<BuyerService>(TOKENS.BuyerService);
		const walletRepo = container.resolve<IWalletRepository>(TOKENS.WalletRepository);
		const { wallet } = await buyerService.register({ telegramChatId: buyerChatId, telegramUsername: "buyer" });
		await walletRepo.updateBalance(wallet.id, "20.00");

		await bot.handleUpdate(makeMessageUpdate(9, buyerChatId, "/shop"));
		const shopMsg = sentMessages[7]!;
		expect(shopMsg.text).toContain("فروشگاه خدمات");
		const shopButtons = shopMsg.reply_markup.inline_keyboard.flat();
		const mappedShopBtn = shopButtons.find((b: any) => b.callback_data === `shop:item:${item.id}`);
		expect(mappedShopBtn).toBeDefined();
		expect(mappedShopBtn.text).toContain("Windows 11 Pro OEM");
		expect(mappedShopBtn.text).toContain("$5.40");
		expect(JSON.stringify(shopMsg)).not.toContain("ProdSeller");

		// Buyer taps item -> reaches confirmation prompt cleanly
		await bot.handleUpdate(makeCallbackQueryUpdate(10, buyerChatId, mappedShopBtn.callback_data));
		const confirmView = editedMessages[1]!;
		expect(confirmView.text).toContain("Windows 11 Pro OEM");
		expect(confirmView.text).toContain("$5.40");
		expect(
			confirmView.reply_markup.inline_keyboard.flat().some((b: any) => b.callback_data === `shop:confirm:${item.id}`),
		).toBe(true);
	});

	it("supports custom Reseller Margin override, display name override, and multi-field PixVerify Shop templates", async () => {
		const { pvProduct } = await seedProdSellerAndPixVerifyProducts();
		const { bot, sentMessages } = createTestBot();

		await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, `pcat:map:${pvProduct.id}`));
		// Default margin is 25% -> $10.00
		expect(sentMessages[0]!.text).toContain("8.00");
		expect(sentMessages[0]!.text).toContain("25.00%");
		expect(sentMessages[0]!.text).toContain("10.00");

		// Enter invalid margin first, then valid Persian override margin "۳۵٪" -> $8.00 * 1.35 = $10.80
		await bot.handleUpdate(makeMessageUpdate(2, adminChatId, "not-a-number"));
		expect(sentMessages[1]!.text).toContain("نامعتبر");

		await bot.handleUpdate(makeMessageUpdate(3, adminChatId, "۳۵٪"));
		expect(sentMessages[2]!.text).toContain("35.00%");
		expect(sentMessages[2]!.text).toContain("10.80");
		expect(sentMessages[2]!.text).toContain("{{email}}");
		expect(sentMessages[2]!.text).toContain("{{password}}");
		expect(sentMessages[2]!.text).toContain("{{totp}}");

		// Enter multi-field template (email + password)
		const pvTemplate = "ایمیل: {{email}}\nرمز عبور: {{password}}";
		await bot.handleUpdate(makeMessageUpdate(4, adminChatId, pvTemplate));
		expect(sentMessages[3]!.text).toContain("10.80");
		expect(sentMessages[3]!.text).toContain("35.00%");
		expect(sentMessages[3]!.text).toContain("account@example.com");
		expect(sentMessages[3]!.text).toContain("SamplePassword123!");

		// Rename display name on preview card
		await bot.handleUpdate(makeCallbackQueryUpdate(5, adminChatId, "pmap:rename"));
		await bot.handleUpdate(makeMessageUpdate(6, adminChatId, "اکانت اختصاصی ChatGPT Plus"));

		const updatedPreview = sentMessages[5]!;
		expect(updatedPreview.text).toContain("اکانت اختصاصی ChatGPT Plus");
		expect(updatedPreview.text).toContain("10.80");

		// Confirm persistence
		await bot.handleUpdate(makeCallbackQueryUpdate(7, adminChatId, "flow:confirm"));

		const rows = await db.select().from(catalogItems).where(eq(catalogItems.providerProductId, pvProduct.id));
		expect(rows).toHaveLength(1);
		expect(rows[0]!.name).toBe("اکانت اختصاصی ChatGPT Plus");
		expect(rows[0]!.usdPrice).toBe("10.80");
		expect(rows[0]!.fulfillmentStrategy).toBe("PROVIDER_FULFILLMENT");
		expect(rows[0]!.requirementConfig).toEqual({
			deliveryTemplate: pvTemplate,
			marginOverridePct: 35,
		});
	});

	it("cancels cleanly at any step without creating a CatalogItem", async () => {
		const { psProduct } = await seedProdSellerAndPixVerifyProducts();
		const { bot, sentMessages } = createTestBot();

		await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, `pcat:map:${psProduct.id}`));
		await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, "pmap:margin:default"));
		await bot.handleUpdate(makeMessageUpdate(3, adminChatId, "کد: {{key}}"));
		await bot.handleUpdate(makeCallbackQueryUpdate(4, adminChatId, "flow:cancel"));

		expect(sentMessages[sentMessages.length - 1]!.text).toContain("لغو شد");

		const rows = await db.select().from(catalogItems).where(eq(catalogItems.providerProductId, psProduct.id));
		expect(rows).toHaveLength(0);
	});

	it("allows switching product type on template step, safely renders {{result_url}} in Markdown, and handles missing products", async () => {
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		const productRepo = container.resolve<IProviderProductRepository>(TOKENS.ProviderProductRepository);
		const prodseller = await providerService.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller",
			apiKey: "psk_live_333",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "40.00",
		});

		const [verifyLikeProduct] = await productRepo.upsertCatalog(prodseller.id, [
			{
				externalProductId: "ps_verify_untagged",
				name: "Google One Verification",
				description: "Untagged verification product",
				rawPriceUsd: new UsdAmount("4.00"),
				inStock: true,
				metadata: null,
			},
		]);

		const { bot, sentMessages } = createTestBot();

		// 1. Missing/non-existent product ID responds cleanly
		await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, "pcat:map:00000000-0000-0000-0000-000000000099"));
		expect(sentMessages[0]!.text).toContain("یافت نشد");

		// 2. Switch product type from LICENSE_KEY to VERIFICATION during template prompt
		await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, `pcat:map:${verifyLikeProduct!.id}`));
		await bot.handleUpdate(makeCallbackQueryUpdate(3, adminChatId, "pmap:margin:default"));
		expect(sentMessages[2]!.text).toContain("{{key}}");

		await bot.handleUpdate(makeCallbackQueryUpdate(4, adminChatId, "pmap:profile:VERIFICATION"));
		expect(sentMessages[3]!.text).toContain("{{result_url}}");

		// 3. Submit custom Markdown template containing unbackticked {{result_url}}
		const customVerifyTemplate = "✅ *تایید سرویس انجام شد:*\n🔗 لینک نتیجه: {{result_url}}";
		await bot.handleUpdate(makeMessageUpdate(5, adminChatId, customVerifyTemplate));
		// Preview keeps Markdown intact and escapes underscore in template echo while rendering sample URL
		expect(sentMessages[4]!.text).toContain("*تایید سرویس انجام شد:*");
		expect(sentMessages[4]!.text).toContain("{{result\\_url}}");
		expect(sentMessages[4]!.text).toContain("https://pixverify.shop/verify/sample-123");
		expect(sentMessages[4]!.text).toContain("4.80");

		await bot.handleUpdate(makeCallbackQueryUpdate(6, adminChatId, "flow:confirm"));
		const rows = await db.select().from(catalogItems).where(eq(catalogItems.providerProductId, verifyLikeProduct!.id));
		expect(rows).toHaveLength(1);
		expect(rows[0]!.usdPrice).toBe("4.80");
		expect(rows[0]!.requirementConfig).toEqual({
			deliveryTemplate: customVerifyTemplate,
		});
	});
});
```

### How to Verify Locally
```bash
# 1. Generate and verify database enum migration
npx drizzle-kit generate --name=provider_fulfillment_strategy
npx vitest run tests/core/database/migrations.test.ts tests/modules/catalog/catalog-polymorphic.test.ts

# 2. Verify Delivery Template validation, rendering, and ProviderMappingService
npx vitest run tests/modules/provider/delivery-template.test.ts tests/modules/provider/provider-mapping.service.test.ts tests/core/di/container.test.ts

# 3. Verify end-to-end Admin mapping conversation and Buyer /shop visibility
npx vitest run tests/bot/conversations.test.ts tests/bot/admin/provider-catalog.test.ts tests/bot/admin/provider-mapping.test.ts

# 4. Run Prettier, TypeScript compiler check, and full test suite
npx prettier --check "src/**/*.ts" "tests/**/*.ts"
npm run typecheck && npm test
```

### Acceptance Checklist
- [x] Tapping "Map to Catalog" on a provider product initiates the interactive setup conversation.
- [x] System automatically calculates the buyer-facing USD price according to the configured Reseller Margin.
- [x] Admin can accept the default margin or input an override percentage.
- [x] Delivery Template prompt accepts custom markdown text and validates known placeholder tags (`{{key}}`, `{{email}}`, `{{password}}`, `{{totp}}`).
- [x] Summary preview displays all attributes before final confirmation.
- [x] Confirming creates an active `CatalogItem` in the database with the linked `providerProductId` and persisted Delivery Template.
- [x] The newly mapped item immediately appears in `/shop` for Buyers.
- [x] End-to-end bot tests cover the entire mapping conversation and persistence.
