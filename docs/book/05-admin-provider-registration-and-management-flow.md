# Chapter 05: Admin Provider Registration & Configuration Management Flow

## 1. The Goal & Big Picture

### What we are building
In Chapters 01–04, our external **Providers** (`PRODSELLER` and `PIXVERIFY`) had to be seeded manually in PostgreSQL before Admins could inspect live **Provider Balances** (`/providers`, `/provider_balance`), browse catalogs (`/provider_catalog`), or create **Provider Catalog Mappings**. In this chapter, we remove that operational bottleneck by building full Telegram-native Provider onboarding, per-provider configuration management, and optional idempotent `.env` startup bootstrap:

1. **Shared Provider Validation, Masking & Defaults (`src/modules/provider/provider-config.ts`, `provider.service.ts`, `provider.repository.ts`)**: Pure configuration parsers (`validateProviderName`, `validateProviderBaseUrl`, `parseResellerMarginInput`, `parseBalanceThresholdInput`, `parseRateLimitRpmInput`), secret masking (`maskApiKey`), per-slug default profiles (`PRODSELLER`, `PIXVERIFY`), UUID guards in `DrizzleProviderRepository`, immediate encryption (`ProviderService.encryptApiKeyPayload()`), slug availability queries (`listAvailableSlugs()`), enable/disable toggling (`toggleEnabled()`), masked key previews (`getMaskedApiKey()`), and idempotent `.env` bootstrap (`bootstrapFromEnv()`).
2. **Enhanced `/providers` & `/provider_balance` Dashboard + Per-Provider Management Hub (`src/bot/admin/keyboards/provider.keyboards.ts`, `src/bot/admin/handlers/providers.handler.ts`)**: When zero Providers exist, `/providers` and `/provider_balance` present an actionable setup prompt with `[➕ افزودن ارائه‌دهنده]`. When Providers are registered, each receives a `[⚙️ مدیریت <Name>]` button alongside `[➕ افزودن ارائه‌دهنده]` (while unregistered slugs remain) and `[🔄 به‌روزرسانی موجودی]`. Tapping a Provider opens its management card showing its masked API key, status toggle (`✅ فعال‌سازی` / `⏸️ غیرفعال‌سازی`), field-edit buttons, and a back navigation button.
3. **Interactive Provider Registration Conversation (`src/bot/admin/conversations/provider-register.conversation.ts`)**: Walks an Admin through selecting an unregistered slug, choosing or customizing display name and Base URL, submitting an API key (immediately deleted from Telegram chat history best-effort, encrypted at rest with AES-256-GCM, and masked in all previews), setting default **Reseller Margin**, **Provider Balance** alert threshold, and rate limit (`rateLimitRpm`), reviewing a masked summary preview, and persisting via `ProviderService.registerProvider()`.
4. **Data-Driven Per-Provider Field Editor & Startup Bootstrap (`src/bot/admin/conversations/provider-edit.conversation.ts`, `src/index.ts`, `.env.example`)**: A single parameterized conversation handles rotating the API key (with best-effort chat deletion + masking), updating the Base URL, updating the default Reseller Margin, and updating the Provider Balance threshold via `ProviderService.updateProvider()`. On application startup, `src/index.ts` invokes `providerService.bootstrapFromEnv()` so `.env`-configured Providers register automatically without overwriting Admin-edited database rows.

### Where it fits
This slice completes the Admin configuration plane of the Multi-Provider Reseller Engine. Once an Admin registers `PRODSELLER` or `PIXVERIFY` via Telegram (or `.env` bootstrap), the Provider becomes immediately usable in `/providers`, `/provider_balance`, `/provider_catalog`, and downstream sync/fulfillment workers (Chapters 06–13).

```mermaid
sequenceDiagram
    autonumber
    actor Admin as System Admin
    participant Boot as Startup (src/index.ts)
    participant Bot as AdminComposer & Conversations
    participant Keyboards as provider.keyboards.ts
    participant Svc as ProviderService
    participant Crypto as CredentialCryptoService
    participant DB as PostgreSQL (providers)

    opt Optional .env Startup Bootstrap
        Boot->>Svc: bootstrapFromEnv(process.env)
        Svc->>DB: findBySlug(slug)
        alt Missing row & <SLUG>_API_KEY present
            Svc->>Crypto: encrypt(apiKey)
            Svc->>DB: INSERT INTO providers
        else Row already exists
            Svc-->>Boot: Skip (preserve Admin DB edits)
        end
    end

    Admin->>Bot: /providers or /provider_balance
    Bot->>Svc: getProvidersOverview()
    Bot->>Keyboards: buildProvidersOverviewView(overviews)
    Bot-->>Admin: Setup prompt [➕ افزودن ارائه‌دهنده] or [⚙️ مدیریت <Name>] list

    Admin->>Bot: Tap [➕ افزودن ارائه‌دهنده] (provider:add)
    Bot->>Svc: listAvailableSlugs()
    Admin->>Bot: Choose slug, name, baseUrl
    Admin->>Bot: Send plaintext API key
    Bot->>Bot: tryDeleteMessage(ctx) best-effort
    Bot->>Svc: encryptApiKeyPayload(rawKey)
    Svc->>Crypto: encrypt(rawKey) (AES-256-GCM)
    Bot-->>Admin: Masked preview (e.g. psk_••••9876)
    Admin->>Bot: Set margin, threshold, rateLimitRpm & confirm
    Bot->>Svc: registerProvider({ encryptedApiKey, ... })
    Svc->>DB: INSERT INTO providers
    Bot-->>Admin: Registered (immediately live in /providers & /provider_catalog)

    Admin->>Bot: Tap [⚙️ مدیریت <Name>] -> toggle or edit field
    Bot->>Svc: toggleEnabled(id) / updateProvider(id, dto)
    Svc->>DB: UPDATE providers
    Bot-->>Admin: Updated management card (masked key preserved)
```

### Prerequisites
This chapter builds directly on Chapters 01–04 and assumes:
- **`providers` table, `providerSlugEnum`, `Provider` entity, and `DrizzleProviderRepository`** (`src/modules/provider/provider.schema.ts`, `provider.entity.ts`, `provider.repository.ts`).
- **`ProviderService` core CRUD and balance overview** (`src/modules/provider/provider.service.ts`) backed by `CredentialCryptoService` (`ADR-0012`) and `ProviderRegistry` (Chapter 02).
- **Existing `/providers` & `/provider_balance` baseline command and `/provider_catalog` picker** (`src/bot/admin/handlers/providers.handler.ts`, `provider-catalog.handler.ts`).
- **`@grammyjs/conversations` v2 registration & `createAdminMiddleware` / `isAdmin`** (`src/bot/conversations.ts`, `src/bot/middleware/admin.middleware.ts`).

---

## 2. Architectural Deep Dive (The "Why")

### 1. Deep Modules, Seams, and Interface Boundaries
Following the repo's **codebase-design** discipline, we avoid putting validation rules, secret masking, `.env` parsing, and SQL error guards inside Telegram handlers:

- **`provider-config.ts` (Pure Configuration & Masking Module)**: Centralizes slug defaults (`PROVIDER_DEFAULTS`), `maskApiKey()`, URL/name validation (`validateProviderBaseUrl`, `validateProviderName`), and localized number parsers (`parseResellerMarginInput`, `parseBalanceThresholdInput`, `parseRateLimitRpmInput`). Moving `parseResellerMarginInput` here and re-exporting it from `provider-mapping.service.ts` prevents circular dependencies while giving both Telegram conversations and `ProviderService` identical validation rules (**locality** and **leverage**).
- **`ProviderService` (Deep Lifecycle Module)**: Exposes a compact **interface** (`registerProvider`, `updateProvider`, `toggleEnabled`, `listAvailableSlugs`, `encryptApiKeyPayload`, `getMaskedApiKey`, `bootstrapFromEnv`) that hides validation, AES-256-GCM encryption/verification, duplicate checks, and per-provider `.env` error isolation behind one **seam**.
- **Shared Conversation & Auth Primitives (`conversation.utils.ts`, `admin.middleware.ts`, `telegram.utils.ts`)**: `ensureAdminCallback()`, `tryDeleteMessage()`, and `waitForInputOrCancel()` eliminate duplicated boilerplate across admin handlers and conversations while enforcing per-turn authorization even in shared chats.
- **Data-Driven Field Editor (`FIELD_EDIT_SPECS`)**: Rather than writing four separate conversations for updating API key, Base URL, Reseller Margin, and Balance Threshold, `createProviderEditConversation()` drives a single uniform `while` loop from a `Record<EditableProviderField, FieldEditSpec>` lookup table.

### 2. Invariants & Edge Cases Enforced by the Code
- **Immediate Encryption & Replay Hygiene**: In `@grammyjs/conversations` v2, local variables inside a conversation survive across `conversation.wait()` turns via serialized replay state. Rather than keeping the Admin's plaintext API key in memory across four subsequent prompts, `promptApiKeyStep()` deletes the incoming message best-effort (`tryDeleteMessage()`), encrypts the key immediately inside `conversation.external(() => providerService.encryptApiKeyPayload(trimmed))`, and stores only `{ encryptedApiKey, maskedKey }` for the remaining steps. `RegisterProviderDto` uses a discriminated union (`{ apiKey } | { encryptedApiKey }`) so existing callers stay strongly typed while `registerProvider()` verifies the pre-encrypted payload can be decrypted before inserting.
- **Slash-Command Guard on Secret Prompts**: When an Admin accidentally sends `/providers` or another bot command during an API-key prompt, both `provider-register.conversation.ts` and `provider-edit.conversation.ts` reject `trimmed.startsWith("/")` *before* calling `tryDeleteMessage()`, avoiding silently swallowing a command or saving it as an API key.
- **Best-Effort Chat Deletion**: Telegram rejects `deleteMessage` in certain client contexts or when permissions are restricted. `tryDeleteMessage()` wraps deletion in `try/catch` so registration and key rotation never crash when deletion is unsupported.
- **Short-Key Masking Safety**: `maskApiKey()` returns `"••••"` for keys of length ≤ 8 (never echoing short test keys), `3••••2` for length 9–12, and `4••••4` for longer keys, guaranteeing the full plaintext secret never appears in previews, management cards, or confirmation replies.
- **Non-Admin Callback Feedback vs. Silent Middleware**: `createAdminMiddleware()` silently drops unauthorized commands/updates. For inline buttons (`providers:refresh`, `providers:list`, `provider:manage:*`, `provider:toggle:*`, `provider:add`, `provider:edit:*`), handlers use `ensureAdminCallback()` so non-Admin clicks receive an explicit alert (`⛔ دسترسی غیرمجاز.`) instead of hanging Telegram's spinner, while `waitForInputOrCancel(..., { requireAdmin: true, adminIds })` blocks non-Admin mid-conversation injections in shared chats.
- **UUID Validation at the Repository Seam**: `DrizzleProviderRepository.findById()` and `update()` guard against malformed IDs with `isValidUuid(id)` so invalid callback payloads return `null` / `ProviderNotFoundError` rather than throwing PostgreSQL `22P02` (`invalid input syntax for type uuid`).
- **Non-Destructive, Isolated `.env` Bootstrap**: `ProviderService.bootstrapFromEnv()` checks `findBySlug(slug)` first; existing rows (whether created by Admin or seeded) are skipped untouched. Per-provider `try/catch` ensures a malformed URL or threshold on `PRODSELLER` logs and records a `failed` entry without preventing `PIXVERIFY` from bootstrapping.

### 3. Lessons from Two-Axis Code Review (Standards + Spec)
Running parallel **Standards** and **Spec** code reviews on the initial feature commit (`b7d1efe`) uncovered and fixed nine concrete improvements baked into `HEAD` (`dec1cc6`):

1. **Immediate Key Encryption vs. Deferred Encryption (Spec)**: The initial implementation held `rawKey` in conversation state across four prompts until final confirmation. Adding `encryptApiKeyPayload()` and the discriminated union on `RegisterProviderDto` moved AES-256-GCM encryption directly into `promptApiKeyStep()`, failing fast on crypto misconfiguration and removing plaintext from replay state.
2. **PostgreSQL UUID `22P02` Crash on Malformed Callbacks (Spec)**: `DrizzleProviderRepository.findById()` initially queried Postgres directly without `isValidUuid()`, which would crash on malformed callback payloads. Adding `isValidUuid(id)` in `findById()` and `update()` prevents unhandled SQL errors.
3. **Per-Provider Isolation in `bootstrapFromEnv()` (Spec)**: An invalid `PRODSELLER_BASE_URL` originally aborted the loop before `PIXVERIFY` could register. Wrapping each slug in its own `try/catch` and returning `{ registered, skipped, failed }` isolates failures cleanly.
4. **Mid-Conversation Auth & Slash-Command Guard (Spec)**: Added `requireAdmin` turn filtering inside `waitForInputOrCancel()` and rejected leading `/` commands before message deletion in API key prompts.
5. **Removed Undocumented `.env` Overrides (Spec Scope Creep)**: Removed unrequested `*_NAME` and `*_RATE_LIMIT_RPM` env overrides from `bootstrapFromEnv()`, keeping only the ticket's documented `*_API_KEY`, `*_BASE_URL`, `*_DEFAULT_MARGIN_PCT`, and `*_BALANCE_THRESHOLD_USD`.
6. **`CONTEXT.md` Vocabulary Alignment (Standards)**: Renamed `deleteUserMessage` → `deleteIncomingMessage` in `provider-edit.conversation.ts` and updated `tryDeleteMessage` JSDoc from `user/admin` to `Buyer or Admin`.
7. **Eliminated Duplicated Logic & Hardcoded Slugs (Standards)**: Extracted `parseDecimalRangeInput()` in `provider-config.ts`, `formatProviderConfigLines()` and `ProviderManageViewData` in `provider.keyboards.ts`, `safeEditMarkdown()` and `enterFreshConversation()` in `providers.handler.ts`, derived slug callbacks dynamically from `ALL_PROVIDER_SLUGS`, and removed the thin `waitForInputOrCancel` **Middle Man** wrapper from `provider-mapping.conversation.ts`.

---

## 3. File Map (Build Order)

Every file added or modified across `git diff 13bbf604fd338c7cbb1bd836d74fa49ade8defb1...HEAD`, ordered cleanly for manual implementation:

1. **Domain Errors, Pure Config Helpers, Repository Guard & Service Layer**
   - [ ] `src/modules/provider/provider.errors.ts` — Add `InvalidProviderConfigError`.
   - [ ] `src/modules/provider/provider-config.ts` — Pure slug defaults, `maskApiKey()`, name/URL validators, and localized decimal/integer parsers.
   - [ ] `src/modules/provider/provider-mapping.service.ts` — Re-export `parseResellerMarginInput` from `provider-config.ts` to avoid duplication and cycles.
   - [ ] `src/modules/provider/provider.repository.ts` — Add `isValidUuid(id)` guards to `findById()` and `update()`.
   - [ ] `src/modules/provider/provider.service.ts` — Add input validation, `encryptApiKeyPayload()`, `listAvailableSlugs()`, `getMaskedApiKey()`, `toggleEnabled()`, and `bootstrapFromEnv()`.
   - [ ] `src/modules/provider/index.ts` — Export `./provider-config`.
2. **Shared Telegram & Admin Authorization Utilities**
   - [ ] `src/core/shared/telegram.utils.ts` — Add best-effort `tryDeleteMessage()`.
   - [ ] `src/bot/middleware/admin.middleware.ts` — Add shared `ensureAdminCallback()` helper.
   - [ ] `src/bot/admin/handlers/provider-catalog.handler.ts` — Reuse shared `ensureAdminCallback()`.
3. **Telegram Keyboards, Conversations & Handlers**
   - [ ] `src/bot/admin/keyboards/provider.keyboards.ts` — Add `formatProviderConfigLines()`, `buildProvidersOverviewView()`, `buildProviderManageView()`, and registration prompt keyboards.
   - [ ] `src/bot/admin/conversations/conversation.utils.ts` — Shared `answerCallbackSafely()`, `getFlowCancelKeyboard()`, and admin-checked `waitForInputOrCancel()`.
   - [ ] `src/bot/admin/conversations/provider-mapping.conversation.ts` — Reuse `conversation.utils.ts` directly.
   - [ ] `src/bot/admin/conversations/provider-register.conversation.ts` — Interactive `register_provider` setup conversation.
   - [ ] `src/bot/admin/conversations/provider-edit.conversation.ts` — Data-driven `edit_provider_field` conversation.
   - [ ] `src/bot/admin/handlers/providers.handler.ts` — Enhance `/providers` / `/provider_balance` and add `list`, `manage`, `toggle`, `add`, and `edit` callback handlers.
4. **Composer, Conversation Registration & Startup Bootstrap**
   - [ ] `src/bot/admin/admin.composer.ts` — Mount `providers:list`, `provider:manage:*`, `provider:toggle:*`, `provider:add`, `provider:edit:*`, and align `providers:refresh` alert handling.
   - [ ] `src/bot/admin/index.ts` — Re-export new provider keyboards, handlers, and conversations.
   - [ ] `src/bot/conversations.ts` — Register `register_provider` and `edit_provider_field` (bringing total to 13) and pass optional `adminIds`.
   - [ ] `src/bot/bot.ts` — Pass `options?.adminIds` to `registerConversations()`.
   - [ ] `src/index.ts` & `.env.example` — Call `providerService.bootstrapFromEnv()` on startup and document optional env vars.
5. **Automated Tests & Ticket Tracking**
   - [ ] `tests/modules/provider/provider-config-and-bootstrap.test.ts` — Service/DB tests for helpers, masking, UUID guards, validation, toggles, immediate encryption, and `.env` bootstrap.
   - [ ] `tests/bot/admin/providers.test.ts` — Bot tests for empty-state add button, per-provider management buttons, toggles, back navigation, non-admin denials, and malformed UUID safety.
   - [ ] `tests/bot/admin/provider-registration-and-edit.test.ts` — End-to-end bot tests for registration, chat deletion & failure tolerance, masking, mid-conversation auth, slash-command rejection, field updates, and `/provider_catalog` integration.
   - [ ] `tests/bot/conversations.test.ts` — Update expected conversation count from 11 to 13 and verify `ProviderService` resolution.
   - [ ] `.scratch/10-multi-provider-reseller-engine/issues/05-admin-provider-registration-and-management-flow.md` — Ticket status marked `complete`.

---

## 4. Step-by-Step Implementation

### Step 1: Domain Error & Pure Config/Masking Helpers (`src/modules/provider/provider.errors.ts`, `provider-config.ts`, `provider-mapping.service.ts`)

#### Context & Purpose
Before touching Telegram or `ProviderService`, we establish a single pure module for Provider defaults, secret masking, URL/name validation, and localized number parsing so both domain services and Telegram conversations enforce identical invariants.

#### Verified Code (Additions to `src/modules/provider/provider.errors.ts`)
```typescript
export class InvalidProviderConfigError extends ProviderError {
	constructor(message: string) {
		super(message, "INVALID_PROVIDER_CONFIG");
	}
}
```

#### Verified Code (`src/modules/provider/provider-config.ts`)
```typescript
import Decimal from "decimal.js";
import { normalizeLocalizedDigits } from "@/core/shared/currency.utils";
import { providerSlugEnum, type ProviderSlug } from "@/modules/provider/provider.schema";

export interface ProviderDefaults {
	slug: ProviderSlug;
	defaultName: string;
	defaultBaseUrl: string;
	defaultMarginPct: string;
	defaultBalanceThresholdUsd: string;
	defaultRateLimitRpm: number;
}

export const ALL_PROVIDER_SLUGS: readonly ProviderSlug[] = providerSlugEnum.enumValues;

export const PROVIDER_DEFAULTS: Record<ProviderSlug, ProviderDefaults> = {
	PRODSELLER: {
		slug: "PRODSELLER",
		defaultName: "ProdSeller",
		defaultBaseUrl: "https://prodseller.com/v1",
		defaultMarginPct: "20.00",
		defaultBalanceThresholdUsd: "50.00",
		defaultRateLimitRpm: 60,
	},
	PIXVERIFY: {
		slug: "PIXVERIFY",
		defaultName: "PixVerify",
		defaultBaseUrl: "https://pixverify.shop/api/v1",
		defaultMarginPct: "25.00",
		defaultBalanceThresholdUsd: "50.00",
		defaultRateLimitRpm: 60,
	},
};

/**
 * Returns default configuration suggestions for a registered provider slug.
 */
export function getProviderDefaults(slug: ProviderSlug): ProviderDefaults {
	return PROVIDER_DEFAULTS[slug];
}

/**
 * Masks a sensitive API key so the full secret is never echoed in Telegram messages or previews.
 */
export function maskApiKey(rawKey: string): string {
	const trimmed = rawKey.trim();
	if (!trimmed) {
		return "";
	}
	if (trimmed.length <= 8) {
		return "••••";
	}
	if (trimmed.length <= 12) {
		return `${trimmed.slice(0, 3)}••••${trimmed.slice(-2)}`;
	}
	return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

/**
 * Validates and trims a Provider display name (1..100 chars).
 */
export function validateProviderName(rawName: string): string | null {
	const trimmed = rawName.trim();
	if (!trimmed || trimmed.length > 100) {
		return null;
	}
	return trimmed;
}

/**
 * Validates an HTTP/HTTPS Provider Base URL, stripping trailing slashes (max 255 chars).
 */
export function validateProviderBaseUrl(rawUrl: string): string | null {
	const trimmed = rawUrl.trim();
	if (!trimmed || trimmed.length > 255) {
		return null;
	}
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return null;
		}
		if (!parsed.hostname) {
			return null;
		}
		const normalized = trimmed.replace(/\/+$/, "");
		return normalized.length <= 255 ? normalized : null;
	} catch {
		return null;
	}
}

function parseDecimalRangeInput(rawInput: string | number | Decimal, stripPattern: RegExp, max: string): string | null {
	const rawStr = typeof rawInput === "string" ? rawInput : rawInput.toString();
	const cleaned = normalizeLocalizedDigits(rawStr).trim().replace(stripPattern, "");

	if (!cleaned || !/^\d+(\.\d{1,2})?$/.test(cleaned)) {
		return null;
	}

	try {
		const dec = new Decimal(cleaned);
		if (!dec.isFinite() || dec.lt(0) || dec.gt(max)) {
			return null;
		}
		return dec.toFixed(2);
	} catch {
		return null;
	}
}

/**
 * Normalizes and validates a Reseller Margin percentage string (0 to 999.99, max 2 decimals).
 * Supports Persian/Arabic digits, `%` / `٪` signs, commas, and whitespace.
 */
export function parseResellerMarginInput(rawInput: string | number | Decimal): string | null {
	return parseDecimalRangeInput(rawInput, /[%٪,\s_]/g, "999.99");
}

/**
 * Normalizes and validates a non-negative USD balance alert threshold (0.00+, max 2 decimals).
 * Supports Persian/Arabic digits, `$`, commas, and whitespace.
 */
export function parseBalanceThresholdInput(rawInput: string | number | Decimal): string | null {
	return parseDecimalRangeInput(rawInput, /[$,\s_]/g, "9999999999999999.99");
}

/**
 * Normalizes and validates a positive integer rate limit in requests per minute (1..100000).
 */
export function parseRateLimitRpmInput(rawInput: string | number): number | null {
	const rawStr = typeof rawInput === "string" ? rawInput : String(rawInput);
	const cleaned = normalizeLocalizedDigits(rawStr)
		.trim()
		.replace(/[,\s_]/g, "");

	if (!cleaned || !/^\d+$/.test(cleaned)) {
		return null;
	}

	const num = Number(cleaned);
	if (!Number.isSafeInteger(num) || num < 1 || num > 100000) {
		return null;
	}
	return num;
}
```

#### Verified Code (Diff on `src/modules/provider/provider-mapping.service.ts`)
```diff
-import { normalizeLocalizedDigits } from "@/core/shared/currency.utils";
+import { parseResellerMarginInput } from "@/modules/provider/provider-config";
...
-export function parseResellerMarginInput(rawInput: string | number | Decimal): string | null { ... }
+export { parseResellerMarginInput };
```

#### Code Walkthrough
- `ALL_PROVIDER_SLUGS` derives directly from `providerSlugEnum.enumValues` so adding a third supplier to PostgreSQL automatically propagates to default checks, UI prompts, and `.env` bootstrap.
- `maskApiKey()` guarantees secrets of 8 characters or fewer collapse to `"••••"`, preventing short keys from ever being leaked even partially.
- `parseDecimalRangeInput()` centralizes digit normalization, regex validation, and `Decimal.js` bounds checking for both **Reseller Margin** and **Provider Balance** thresholds (`ADR-0004`).

---

### Step 2: Repository UUID Guards & Deep `ProviderService` Lifecycle (`src/modules/provider/provider.repository.ts`, `provider.service.ts`, `index.ts`)

#### Context & Purpose
`DrizzleProviderRepository` guards `uuid` lookups against invalid strings, while `ProviderService` becomes the single deep **module** for Provider registration, immediate encryption, masking previews, toggle transitions, and idempotent `.env` bootstrap.

#### Verified Code (`src/modules/provider/provider.repository.ts`)
```typescript
import { injectable, inject } from "tsyringe";
import { eq, asc } from "drizzle-orm";
import { providers, providerSlugEnum, type ProviderRow, type ProviderSlug } from "@/modules/provider/provider.schema";
import { getDefaultDb, type DbClient } from "@/core/database/client";
import type { DbExecutor } from "@/core/database/types";
import { Provider } from "@/modules/provider/provider.entity";
import type {
	IProviderRepository,
	CreateProviderData,
	UpdateProviderData,
} from "@/modules/provider/provider.repository.interface";
import { TOKENS } from "@/core/di/tokens";
import { isValidUuid } from "@/core/shared/telegram.utils";

@injectable()
export class DrizzleProviderRepository implements IProviderRepository<DbExecutor> {
	constructor(@inject(TOKENS.DbClient) private readonly defaultDb?: DbClient) {}

	private getDb(executor?: DbExecutor): DbExecutor {
		return executor ?? this.defaultDb ?? getDefaultDb();
	}

	public async findById(id: string, executor?: DbExecutor): Promise<Provider | null> {
		if (!isValidUuid(id)) {
			return null;
		}
		const db = this.getDb(executor);
		const [row] = await db.select().from(providers).where(eq(providers.id, id)).limit(1);

		if (!row) {
			return null;
		}

		return this.mapToEntity(row);
	}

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

	public async listAll(executor?: DbExecutor): Promise<Provider[]> {
		const db = this.getDb(executor);
		const rows = await db.select().from(providers).orderBy(asc(providers.createdAt));

		return rows.map((row) => this.mapToEntity(row));
	}

	public async listEnabled(executor?: DbExecutor): Promise<Provider[]> {
		const db = this.getDb(executor);
		const rows = await db
			.select()
			.from(providers)
			.where(eq(providers.isEnabled, true))
			.orderBy(asc(providers.createdAt));

		return rows.map((row) => this.mapToEntity(row));
	}

	public async insert(data: CreateProviderData, executor?: DbExecutor): Promise<Provider> {
		const db = this.getDb(executor);
		const [row] = await db
			.insert(providers)
			.values({
				slug: data.slug,
				name: data.name,
				encryptedApiKey: data.encryptedApiKey,
				baseUrl: data.baseUrl,
				defaultMarginPct: data.defaultMarginPct,
				balanceThresholdUsd: data.balanceThresholdUsd,
				rateLimitRpm: data.rateLimitRpm ?? 60,
				isEnabled: data.isEnabled ?? true,
			})
			.returning();

		if (!row) {
			throw new Error("Failed to insert provider: no row returned");
		}

		return this.mapToEntity(row);
	}

	public async update(id: string, data: UpdateProviderData, executor?: DbExecutor): Promise<Provider | null> {
		if (!isValidUuid(id)) {
			return null;
		}
		const db = this.getDb(executor);
		const updateValues: Partial<ProviderRow> = {
			...data,
			updatedAt: data.updatedAt ?? new Date(),
		};

		const [row] = await db.update(providers).set(updateValues).where(eq(providers.id, id)).returning();

		if (!row) {
			return null;
		}

		return this.mapToEntity(row);
	}

	private mapToEntity(row: ProviderRow): Provider {
		return Provider.fromRow(row);
	}
}
```

#### Verified Code (`src/modules/provider/provider.service.ts`)
```typescript
import { injectable, inject } from "tsyringe";
import Decimal from "decimal.js";
import { TOKENS } from "@/core/di/tokens";
import type { DbClient } from "@/core/database/client";
import type { DbExecutor } from "@/core/database/types";
import type { IProviderRepository } from "@/modules/provider/provider.repository.interface";
import type { ICredentialCryptoService, EncryptedCredential } from "@/core/crypto/credential-crypto.interface";
import type { Provider } from "@/modules/provider/provider.entity";
import type { ProviderSlug } from "@/modules/provider/provider.schema";
import type { ProviderClient } from "@/modules/provider/provider.client.interface";
import { ProviderRegistry } from "@/modules/provider/provider.registry";
import type { UsdAmount } from "@/core/shared/money.vo";
import {
	DuplicateProviderSlugError,
	InvalidProviderConfigError,
	ProviderCryptoError,
	ProviderNotFoundError,
} from "@/modules/provider/provider.errors";
import {
	ALL_PROVIDER_SLUGS,
	getProviderDefaults,
	maskApiKey,
	parseBalanceThresholdInput,
	parseRateLimitRpmInput,
	parseResellerMarginInput,
	validateProviderBaseUrl,
	validateProviderName,
} from "@/modules/provider/provider-config";

export type RegisterProviderDto = {
	slug: ProviderSlug;
	name: string;
	baseUrl: string;
	defaultMarginPct: number | string | Decimal;
	balanceThresholdUsd: number | string | Decimal;
	rateLimitRpm?: number;
	isEnabled?: boolean;
} & ({ apiKey: string; encryptedApiKey?: never } | { encryptedApiKey: string; apiKey?: never });

export interface UpdateProviderDto {
	name?: string;
	apiKey?: string;
	baseUrl?: string;
	defaultMarginPct?: number | string | Decimal;
	balanceThresholdUsd?: number | string | Decimal;
	rateLimitRpm?: number;
	isEnabled?: boolean;
}

export interface ProviderOverview {
	provider: Provider;
	balance?: UsdAmount | undefined;
	isLow?: boolean | undefined;
	error?: string | undefined;
}

export interface ProviderBootstrapFailure {
	slug: ProviderSlug;
	error: string;
}

export interface ProviderBootstrapResult {
	registered: ProviderSlug[];
	skipped: ProviderSlug[];
	failed: ProviderBootstrapFailure[];
}

export type ProviderClientFactory = (provider: Provider, decryptedApiKey: string) => ProviderClient;

@injectable()
export class ProviderService {
	private clientFactory?: ProviderClientFactory | undefined;
	private readonly registry: ProviderRegistry;

	constructor(
		@inject(TOKENS.DbClient) private readonly db: DbClient,
		@inject(TOKENS.ProviderRepository)
		private readonly providerRepo: IProviderRepository<DbExecutor>,
		@inject(TOKENS.CredentialCryptoService)
		private readonly cryptoService?: ICredentialCryptoService,
		@inject(TOKENS.ProviderRegistry)
		providerRegistry?: ProviderRegistry,
	) {
		this.registry = providerRegistry ?? new ProviderRegistry();
	}

	/**
	 * Allows overriding the client factory (e.g. for testing with mock clients or mock fetch).
	 */
	public setClientFactory(factory: ProviderClientFactory): void {
		this.clientFactory = factory;
	}

	/**
	 * Immediately encrypts a raw provider API key with AES-256-GCM into a JSON ciphertext payload.
	 */
	public encryptApiKeyPayload(rawKey: string): string {
		return this.encryptApiKey(rawKey);
	}

	/**
	 * Registers a new external digital goods provider with encrypted API key at rest.
	 */
	public async registerProvider(dto: RegisterProviderDto, executor?: DbExecutor): Promise<Provider> {
		const existing = await this.providerRepo.findBySlug(dto.slug, executor);
		if (existing) {
			throw new DuplicateProviderSlugError(dto.slug);
		}

		const name = this.requireValidName(dto.name);
		const baseUrl = this.requireValidBaseUrl(dto.baseUrl);
		const marginPctStr = this.requireValidMargin(dto.defaultMarginPct);
		const thresholdStr = this.requireValidThreshold(dto.balanceThresholdUsd);
		const rateLimitRpm = this.requireValidRateLimitRpm(dto.rateLimitRpm ?? 60);
		const encryptedApiKey =
			dto.encryptedApiKey !== undefined
				? this.validateEncryptedPayload(dto.encryptedApiKey)
				: this.encryptApiKey(dto.apiKey);

		return this.providerRepo.insert(
			{
				slug: dto.slug,
				name,
				encryptedApiKey,
				baseUrl,
				defaultMarginPct: marginPctStr,
				balanceThresholdUsd: thresholdStr,
				rateLimitRpm,
				isEnabled: dto.isEnabled ?? true,
			},
			executor,
		);
	}

	/**
	 * Retrieves and decrypts the provider's API key.
	 * Fails safely with ProviderCryptoError if ciphertext is corrupted or decryption fails.
	 */
	public getDecryptedApiKey(provider: Provider): string {
		if (!this.cryptoService) {
			throw new ProviderCryptoError("Credential crypto service is not configured.");
		}

		const payload = this.parseEncryptedPayload(provider.encryptedApiKey);

		try {
			return this.cryptoService.decrypt(payload);
		} catch (error) {
			throw new ProviderCryptoError("Failed to decrypt provider API key: corrupted ciphertext or invalid key/tag.", {
				cause: error,
			});
		}
	}

	public async findBySlug(slug: ProviderSlug | string, executor?: DbExecutor): Promise<Provider | null> {
		return this.providerRepo.findBySlug(slug, executor);
	}

	public async getBySlugOrThrow(slug: ProviderSlug | string, executor?: DbExecutor): Promise<Provider> {
		const provider = await this.findBySlug(slug, executor);
		if (!provider) {
			throw new ProviderNotFoundError(slug);
		}
		return provider;
	}

	public async findById(id: string, executor?: DbExecutor): Promise<Provider | null> {
		return this.providerRepo.findById(id, executor);
	}

	public async listAll(executor?: DbExecutor): Promise<Provider[]> {
		return this.providerRepo.listAll(executor);
	}

	public async listEnabled(executor?: DbExecutor): Promise<Provider[]> {
		return this.providerRepo.listEnabled(executor);
	}

	/**
	 * Lists supported Provider slugs that are not yet registered in the database.
	 */
	public async listAvailableSlugs(executor?: DbExecutor): Promise<ProviderSlug[]> {
		const registered = await this.listAll(executor);
		const registeredSlugs = new Set(registered.map((p) => p.slug));
		return ALL_PROVIDER_SLUGS.filter((slug) => !registeredSlugs.has(slug));
	}

	/**
	 * Returns a masked preview of the provider's encrypted API key without exposing plaintext.
	 */
	public getMaskedApiKey(provider: Provider): string {
		try {
			return maskApiKey(this.getDecryptedApiKey(provider));
		} catch {
			return "••••";
		}
	}

	/**
	 * Toggles the enabled status of an existing Provider.
	 */
	public async toggleEnabled(id: string, executor?: DbExecutor): Promise<Provider> {
		const existing = await this.providerRepo.findById(id, executor);
		if (!existing) {
			throw new ProviderNotFoundError(id);
		}
		return this.updateProvider(id, { isEnabled: !existing.isEnabled }, executor);
	}

	/**
	 * Idempotently bootstraps Providers configured via environment variables (<SLUG>_API_KEY)
	 * without overwriting existing Admin-managed rows. Isolates per-provider configuration errors.
	 */
	public async bootstrapFromEnv(
		env: NodeJS.ProcessEnv = process.env,
		executor?: DbExecutor,
	): Promise<ProviderBootstrapResult> {
		const registered: ProviderSlug[] = [];
		const skipped: ProviderSlug[] = [];
		const failed: ProviderBootstrapFailure[] = [];

		for (const slug of ALL_PROVIDER_SLUGS) {
			const apiKey = env[`${slug}_API_KEY`]?.trim();
			if (!apiKey) {
				continue;
			}

			try {
				const existing = await this.findBySlug(slug, executor);
				if (existing) {
					skipped.push(slug);
					continue;
				}

				const defaults = getProviderDefaults(slug);
				const baseUrl = env[`${slug}_BASE_URL`]?.trim() || defaults.defaultBaseUrl;
				const defaultMarginPct = env[`${slug}_DEFAULT_MARGIN_PCT`]?.trim() || defaults.defaultMarginPct;
				const balanceThresholdUsd = env[`${slug}_BALANCE_THRESHOLD_USD`]?.trim() || defaults.defaultBalanceThresholdUsd;

				await this.registerProvider(
					{
						slug,
						name: defaults.defaultName,
						apiKey,
						baseUrl,
						defaultMarginPct,
						balanceThresholdUsd,
						rateLimitRpm: defaults.defaultRateLimitRpm,
						isEnabled: true,
					},
					executor,
				);
				registered.push(slug);
			} catch (error) {
				if (error instanceof DuplicateProviderSlugError) {
					skipped.push(slug);
					continue;
				}
				const message = error instanceof Error ? error.message : String(error);
				console.error(`Failed to bootstrap provider '${slug}' from environment:`, error);
				failed.push({ slug, error: message });
			}
		}

		return { registered, skipped, failed };
	}

	public async updateProvider(id: string, dto: UpdateProviderDto, executor?: DbExecutor): Promise<Provider> {
		const existing = await this.providerRepo.findById(id, executor);
		if (!existing) {
			throw new ProviderNotFoundError(id);
		}

		const updateData: Parameters<typeof this.providerRepo.update>[1] = {};

		if (dto.name !== undefined) updateData.name = this.requireValidName(dto.name);
		if (dto.baseUrl !== undefined) updateData.baseUrl = this.requireValidBaseUrl(dto.baseUrl);
		if (dto.defaultMarginPct !== undefined) {
			updateData.defaultMarginPct = this.requireValidMargin(dto.defaultMarginPct);
		}
		if (dto.balanceThresholdUsd !== undefined) {
			updateData.balanceThresholdUsd = this.requireValidThreshold(dto.balanceThresholdUsd);
		}
		if (dto.rateLimitRpm !== undefined) {
			updateData.rateLimitRpm = this.requireValidRateLimitRpm(dto.rateLimitRpm);
		}
		if (dto.isEnabled !== undefined) updateData.isEnabled = dto.isEnabled;
		if (dto.apiKey !== undefined) {
			updateData.encryptedApiKey = this.encryptApiKey(dto.apiKey);
		}

		const updated = await this.providerRepo.update(id, updateData, executor);
		if (!updated) {
			throw new ProviderNotFoundError(id);
		}
		return updated;
	}

	/**
	 * Resolves a ProviderClient adapter instance for the given provider slug via ProviderRegistry.
	 */
	public async getClient(slug: ProviderSlug | string, executor?: DbExecutor): Promise<ProviderClient> {
		const provider = await this.getBySlugOrThrow(slug, executor);
		return this.buildClientForProvider(provider);
	}

	/**
	 * Retrieves operational overview and live balance for a single provider.
	 */
	public async getProviderOverview(slug: ProviderSlug | string, executor?: DbExecutor): Promise<ProviderOverview> {
		const provider = await this.getBySlugOrThrow(slug, executor);
		return this.fetchOverviewForProvider(provider);
	}

	/**
	 * Retrieves operational overview and live balances concurrently across all registered providers.
	 * Disabled providers are listed with their status without making outbound API calls.
	 */
	public async getProvidersOverview(executor?: DbExecutor): Promise<ProviderOverview[]> {
		const allProviders = await this.listAll(executor);
		return Promise.all(
			allProviders.map((provider) => {
				if (!provider.isEnabled) {
					return Promise.resolve({ provider });
				}
				return this.fetchOverviewForProvider(provider);
			}),
		);
	}

	private buildClientForProvider(provider: Provider): ProviderClient {
		const decryptedKey = this.getDecryptedApiKey(provider);

		if (this.clientFactory) {
			return this.clientFactory(provider, decryptedKey);
		}

		return this.registry.resolve(provider.slug, {
			apiKey: decryptedKey,
			baseUrl: provider.baseUrl,
		});
	}

	private async fetchOverviewForProvider(provider: Provider): Promise<ProviderOverview> {
		try {
			const client = this.buildClientForProvider(provider);
			const balance = await client.getBalance();
			const isLow = provider.isBalanceLow(balance);
			return {
				provider,
				balance,
				isLow,
			};
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : String(error);
			return {
				provider,
				error: errorMessage,
			};
		}
	}

	private encryptApiKey(rawKey: string): string {
		if (!this.cryptoService) {
			throw new ProviderCryptoError("Credential crypto service is not configured.");
		}
		if (!rawKey || rawKey.trim() === "") {
			throw new ProviderCryptoError("Provider API key cannot be empty.");
		}

		try {
			const encrypted = this.cryptoService.encrypt(rawKey.trim());
			return JSON.stringify(encrypted);
		} catch (error) {
			throw new ProviderCryptoError("Failed to encrypt provider API key.", { cause: error });
		}
	}

	private parseEncryptedPayload(serialized: string): EncryptedCredential {
		let payload: EncryptedCredential;
		try {
			payload = JSON.parse(serialized) as EncryptedCredential;
		} catch (error) {
			throw new ProviderCryptoError("Provider API key ciphertext is malformed JSON.", { cause: error });
		}

		if (!payload || !payload.ciphertext || !payload.iv || !payload.tag) {
			throw new ProviderCryptoError("Provider encrypted API key missing required fields (ciphertext, iv, tag).");
		}
		return payload;
	}

	private validateEncryptedPayload(serialized: string): string {
		const payload = this.parseEncryptedPayload(serialized);
		if (!this.cryptoService) {
			throw new ProviderCryptoError("Credential crypto service is not configured.");
		}
		try {
			const decrypted = this.cryptoService.decrypt(payload);
			if (!decrypted || decrypted.trim() === "") {
				throw new ProviderCryptoError("Provider API key cannot be empty.");
			}
		} catch (error) {
			if (error instanceof ProviderCryptoError) {
				throw error;
			}
			throw new ProviderCryptoError("Failed to verify encrypted provider API key.", { cause: error });
		}
		return serialized;
	}

	private requireValidName(rawName: string): string {
		const valid = validateProviderName(rawName);
		if (!valid) {
			throw new InvalidProviderConfigError("Provider display name must be between 1 and 100 characters.");
		}
		return valid;
	}

	private requireValidBaseUrl(rawUrl: string): string {
		const valid = validateProviderBaseUrl(rawUrl);
		if (!valid) {
			throw new InvalidProviderConfigError("Provider base URL must be a valid HTTP or HTTPS URL (max 255 chars).");
		}
		return valid;
	}

	private requireValidMargin(rawMargin: number | string | Decimal): string {
		const valid = parseResellerMarginInput(rawMargin);
		if (valid === null) {
			throw new InvalidProviderConfigError("Provider default margin percentage must be between 0 and 999.99.");
		}
		return valid;
	}

	private requireValidThreshold(rawThreshold: number | string | Decimal): string {
		const valid = parseBalanceThresholdInput(rawThreshold);
		if (valid === null) {
			throw new InvalidProviderConfigError("Provider balance threshold must be a non-negative USD amount.");
		}
		return valid;
	}

	private requireValidRateLimitRpm(rawRpm: string | number): number {
		const valid = parseRateLimitRpmInput(rawRpm);
		if (valid === null) {
			throw new InvalidProviderConfigError("Provider rate limit RPM must be a positive integer (1..100000).");
		}
		return valid;
	}
}
```

#### Verified Code (Addition to `src/modules/provider/index.ts`)
```diff
 export * from "./provider-product.repository.interface";
 export * from "./provider-product.repository";
+export * from "./provider-config";
 export * from "./provider.service";
```

#### Code Walkthrough
- `RegisterProviderDto` enforces compile-time mutual exclusion between plaintext `apiKey` and pre-encrypted `encryptedApiKey`, while `validateEncryptedPayload()` verifies decryption succeeds before persistence.
- `bootstrapFromEnv()` iterates `ALL_PROVIDER_SLUGS`, skips any slug missing `<SLUG>_API_KEY` or already present in PostgreSQL, applies optional `*_BASE_URL`, `*_DEFAULT_MARGIN_PCT`, and `*_BALANCE_THRESHOLD_USD` overrides, and records per-slug failures without aborting sibling Providers.

---

### Step 3: Shared Telegram Message Cleanup & Admin Callback Guard (`src/core/shared/telegram.utils.ts`, `src/bot/middleware/admin.middleware.ts`, `provider-catalog.handler.ts`)

#### Context & Purpose
Shared bot utilities avoid duplicating secret-message cleanup and Admin callback alert handling across handlers and conversations.

#### Verified Code (Additions to `src/core/shared/telegram.utils.ts` and `src/bot/middleware/admin.middleware.ts`)
```typescript
// src/core/shared/telegram.utils.ts
/**
 * Best-effort deletion of the incoming Buyer or Admin message (e.g., plaintext API keys or passwords).
 * Silently ignores failures when Telegram rejects deletion due to chat permissions or unsupported clients.
 */
export async function tryDeleteMessage(ctx: Context): Promise<void> {
	if (!ctx.message) {
		return;
	}
	try {
		if (typeof ctx.deleteMessage === "function") {
			await ctx.deleteMessage();
		} else if (ctx.chat?.id && ctx.message.message_id) {
			await ctx.api.deleteMessage(ctx.chat.id, ctx.message.message_id);
		}
	} catch {
		// Best-effort deletion: ignore unsupported/permission errors
	}
}
```

```typescript
// src/bot/middleware/admin.middleware.ts
/**
 * Verifies Admin privilege for a callback query, answering with an alert if unauthorized.
 */
export async function ensureAdminCallback(ctx: Context, options?: AdminMiddlewareOptions): Promise<boolean> {
	if (isAdmin(ctx.from?.id, options?.adminIds)) {
		return true;
	}
	try {
		await ctx.answerCallbackQuery({
			text: "⛔ دسترسی غیرمجاز.",
			show_alert: true,
		});
	} catch {}
	return false;
}
```

```diff
// src/bot/admin/handlers/provider-catalog.handler.ts
-import { isAdmin } from "@/bot/middleware/admin.middleware";
+import { ensureAdminCallback, isAdmin } from "@/bot/middleware/admin.middleware";
...
-async function ensureAdminCallback(ctx: Context, options?: ProviderCatalogHandlerOptions): Promise<boolean> { ... }
```

---

### Step 4: Provider Views, Management Card & Registration Keyboards (`src/bot/admin/keyboards/provider.keyboards.ts`)

#### Context & Purpose
Isolates all Markdown escaping, overview button generation, management cards, and registration prompt keyboards behind pure view-builder functions.

#### Verified Code (`src/bot/admin/keyboards/provider.keyboards.ts`)
```typescript
import { InlineKeyboard } from "grammy";
import type Decimal from "decimal.js";
import type { UsdAmount } from "@/core/shared/money.vo";
import type { Provider } from "@/modules/provider/provider.entity";
import type { ProviderSlug } from "@/modules/provider/provider.schema";
import type { ProviderOverview } from "@/modules/provider/provider.service";
import { ALL_PROVIDER_SLUGS, getProviderDefaults } from "@/modules/provider/provider-config";
import { escapeMarkdown, escapeMarkdownCode } from "@/core/shared/telegram.utils";

export interface ProviderViewResult {
	messageText: string;
	keyboard: InlineKeyboard;
}

export interface ProviderManageViewData {
	id: string;
	slug: ProviderSlug;
	name: string;
	baseUrl: string;
	defaultMarginPct: Decimal | string;
	balanceThresholdUsd: UsdAmount | Decimal | string;
	rateLimitRpm: number;
	isEnabled: boolean;
}

export interface ProviderConfigLinesInput {
	baseUrl: string;
	maskedApiKey: string;
	defaultMarginPct: Decimal | string;
	balanceThresholdUsd: UsdAmount | Decimal | string;
	rateLimitRpm: number;
}

/**
 * Formats the shared 5-line Markdown configuration block used across preview, confirmation, and management views.
 */
export function formatProviderConfigLines(config: ProviderConfigLinesInput): string {
	const marginStr =
		typeof config.defaultMarginPct === "string" ? config.defaultMarginPct : config.defaultMarginPct.toFixed(2);
	const thresholdStr =
		typeof config.balanceThresholdUsd === "string" ? config.balanceThresholdUsd : config.balanceThresholdUsd.toFixed(2);
	const keyPreview = config.maskedApiKey || "••••";

	return (
		`🌐 آدرس وب‌سرویس: \`${escapeMarkdownCode(config.baseUrl)}\`\n` +
		`🔑 کلید API: \`${escapeMarkdownCode(keyPreview)}\` _(رمزنگاری AES-256-GCM)_\n` +
		`📊 مارجین پیش‌فرض: \`${marginStr}%\`\n` +
		`💵 آستانه هشدار موجودی: \`$${thresholdStr}\`\n` +
		`⏱ سقف درخواست: \`${config.rateLimitRpm} RPM\``
	);
}

/**
 * Computes unregistered provider slugs from a list of registered providers or overviews.
 */
export function getRemainingProviderSlugs(overviews: readonly ProviderOverview[]): ProviderSlug[] {
	const registered = new Set(overviews.map((item) => item.provider.slug));
	return ALL_PROVIDER_SLUGS.filter((slug) => !registered.has(slug));
}

/**
 * Builds the inline keyboard for the /providers and /provider_balance views.
 */
export function getProvidersKeyboard(
	overviews: readonly ProviderOverview[] = [],
	availableSlugs: readonly ProviderSlug[] = getRemainingProviderSlugs(overviews),
): InlineKeyboard {
	const keyboard = new InlineKeyboard();

	if (overviews.length === 0) {
		if (availableSlugs.length > 0) {
			keyboard.text("➕ افزودن ارائه‌دهنده", "provider:add");
		}
		return keyboard;
	}

	for (const { provider } of overviews) {
		keyboard.text(`⚙️ مدیریت ${provider.name}`, `provider:manage:${provider.id}`).row();
	}

	if (availableSlugs.length > 0) {
		keyboard.text("➕ افزودن ارائه‌دهنده", "provider:add").row();
	}

	keyboard.text("🔄 به‌روزرسانی موجودی", "providers:refresh");
	return keyboard;
}

/**
 * Formats a list of provider overviews and balances into an informative Telegram message.
 */
export function formatProviderOverviewMessage(overviews: readonly ProviderOverview[]): string {
	if (overviews.length === 0) {
		const supportedNames = ALL_PROVIDER_SLUGS.map((slug) => getProviderDefaults(slug).defaultName).join("، ");
		return (
			"🔌 هیچ ارائه‌دهنده‌ای (Provider) در سیستم ثبت نشده است.\n\n" +
			`برای اتصال به وب‌سرویس‌های تامین کالا (${supportedNames}) و شروع فروش خودکار، روی دکمه زیر کلیک کنید:`
		);
	}

	let message = "🔌 *وضعیت و موجودی ارائه‌دهندگان کالا*\n\n";

	for (const item of overviews) {
		const { provider, balance, isLow, error } = item;
		const statusIcon = provider.isEnabled ? "✅" : "⏸️";
		const statusText = provider.isEnabled ? "فعال" : "غیرفعال";

		message += `🏢 *${escapeMarkdown(provider.name)}* (\`${provider.slug}\`)\n`;
		message += `• وضعیت: ${statusIcon} ${statusText}\n`;
		message += `• آدرس وب‌سرویس: \`${escapeMarkdownCode(provider.baseUrl)}\`\n`;
		message += `• مارجین پیش‌فرض: ${provider.defaultMarginPct.toFixed(2)}%\n`;
		message += `• آستانه هشدار موجودی: $${provider.balanceThresholdUsd.toFixed(2)}\n`;
		message += `• سقف درخواست: ${provider.rateLimitRpm} RPM\n`;

		if (error) {
			message += `• موجودی زنده: ❌ خطا در دریافت (${escapeMarkdown(error)})\n`;
		} else if (balance) {
			message += `• موجودی زنده: 💰 *$${balance.toFixed(2)}*\n`;
			if (isLow) {
				message += `⚠️ *هشدار: موجودی ($${balance.toFixed(2)}) کمتر از حداقل مجاز ($${provider.balanceThresholdUsd.toFixed(2)}) است!*\n`;
			}
		} else {
			message += `• موجودی زنده: —\n`;
		}
		message += "\n";
	}

	return message.trim();
}

/**
 * Builds both message text and inline keyboard for /providers and /provider_balance views.
 */
export function buildProvidersOverviewView(overviews: readonly ProviderOverview[]): ProviderViewResult {
	const availableSlugs = getRemainingProviderSlugs(overviews);
	return {
		messageText: formatProviderOverviewMessage(overviews),
		keyboard: getProvidersKeyboard(overviews, availableSlugs),
	};
}

/**
 * Builds the inline keyboard for managing a single registered Provider.
 */
export function getProviderManageKeyboard(provider: Provider | ProviderManageViewData): InlineKeyboard {
	const toggleLabel = provider.isEnabled ? "⏸️ غیرفعال‌سازی" : "✅ فعال‌سازی";
	return new InlineKeyboard()
		.text(toggleLabel, `provider:toggle:${provider.id}`)
		.row()
		.text("🔑 تغییر کلید API", `provider:edit:apiKey:${provider.id}`)
		.text("🌐 تغییر Base URL", `provider:edit:baseUrl:${provider.id}`)
		.row()
		.text("📊 تغییر مارجین پیش‌فرض", `provider:edit:margin:${provider.id}`)
		.text("💵 تغییر آستانه موجودی", `provider:edit:threshold:${provider.id}`)
		.row()
		.text("🔙 بازگشت به لیست ارائه‌دهندگان", "providers:list");
}

/**
 * Builds the detailed per-provider management card with masked API key and action buttons.
 */
export function buildProviderManageView(
	provider: Provider | ProviderManageViewData,
	maskedApiKey: string,
): ProviderViewResult {
	const statusIcon = provider.isEnabled ? "✅" : "⏸️";
	const statusText = provider.isEnabled ? "فعال" : "غیرفعال";
	const configLines = formatProviderConfigLines({
		baseUrl: provider.baseUrl,
		maskedApiKey,
		defaultMarginPct: provider.defaultMarginPct,
		balanceThresholdUsd: provider.balanceThresholdUsd,
		rateLimitRpm: provider.rateLimitRpm,
	});

	const messageText =
		`⚙️ *مدیریت ارائه‌دهنده: ${escapeMarkdown(provider.name)}* (\`${provider.slug}\`)\n\n` +
		`🔘 وضعیت: ${statusIcon} ${statusText}\n` +
		`${configLines}\n\n` +
		`برای تغییر وضعیت یا ویرایش تنظیمات، از دکمه‌های زیر استفاده کنید:`;

	return {
		messageText,
		keyboard: getProviderManageKeyboard(provider),
	};
}

export function getProviderSlugSelectionKeyboard(availableSlugs: readonly ProviderSlug[]): InlineKeyboard {
	const keyboard = new InlineKeyboard();
	for (const slug of availableSlugs) {
		const defaults = getProviderDefaults(slug);
		keyboard.text(`🏢 ${defaults.defaultName} (${slug})`, `provider:reg:slug:${slug}`).row();
	}
	keyboard.text("❌ انصراف", "flow:cancel");
	return keyboard;
}

export function getProviderDefaultInputKeyboard(defaultLabel: string): InlineKeyboard {
	return new InlineKeyboard()
		.text(`✓ پیش‌فرض (${defaultLabel})`, "provider:reg:default")
		.row()
		.text("❌ انصراف", "flow:cancel");
}

export function getProviderRegistrationConfirmKeyboard(): InlineKeyboard {
	return new InlineKeyboard().text("✓ تایید و ثبت ارائه‌دهنده", "flow:confirm").text("❌ انصراف", "flow:cancel");
}

export interface ProviderRegistrationPreviewInput {
	slug: ProviderSlug;
	name: string;
	baseUrl: string;
	maskedApiKey: string;
	defaultMarginPct: string;
	balanceThresholdUsd: string;
	rateLimitRpm: number;
}

/**
 * Builds the masked registration summary preview card before persistence.
 */
export function buildProviderRegistrationPreviewView(input: ProviderRegistrationPreviewInput): ProviderViewResult {
	const configLines = formatProviderConfigLines({
		baseUrl: input.baseUrl,
		maskedApiKey: input.maskedApiKey,
		defaultMarginPct: input.defaultMarginPct,
		balanceThresholdUsd: input.balanceThresholdUsd,
		rateLimitRpm: input.rateLimitRpm,
	});

	const messageText =
		`📋 *پیش‌نمایش ثبت ارائه‌دهنده جدید*\n\n` +
		`🆔 شناسه سیستمی (Slug): \`${input.slug}\`\n` +
		`🏷 نام نمایشی: *${escapeMarkdown(input.name)}*\n` +
		`${configLines}\n\n` +
		`آیا اطلاعات فوق را برای ثبت تایید می‌کنید؟`;

	return {
		messageText,
		keyboard: getProviderRegistrationConfirmKeyboard(),
	};
}
```

#### Code Walkthrough
- `formatProviderOverviewMessage()` retains the exact string `"هیچ ارائه‌دهنده‌ای (Provider) در سیستم ثبت نشده است"` on empty state while expanding it into an actionable onboarding prompt listing `ALL_PROVIDER_SLUGS` names dynamically.
- `getProvidersKeyboard()` renders per-provider `[⚙️ مدیریت <Name>]` buttons and automatically omits `[➕ افزودن ارائه‌دهنده]` once every supported slug has been registered.
- `ProviderManageViewData` enables conversations to build management cards from plain JSON snapshots without rehydrating full `Provider` class instances across replay.

---

### Step 5: Shared Conversation Input Guard, Registration & Edit Conversations (`conversation.utils.ts`, `provider-register.conversation.ts`, `provider-edit.conversation.ts`, `provider-mapping.conversation.ts`)

#### Context & Purpose
Shared conversation helpers enforce per-turn Admin verification and uniform cancellation handling, while the two new conversations implement Provider onboarding and single-field editing.

#### Verified Code (`src/bot/admin/conversations/conversation.utils.ts`)
```typescript
import type { Context } from "grammy";
import { InlineKeyboard } from "grammy";
import type { BotConversation } from "@/bot/context";
import { isAdmin } from "@/bot/middleware/admin.middleware";
import { isCancelCommand } from "@/core/shared/telegram.utils";

export type ConversationWaitOutcome =
	{ cancelled: true } | { cancelled: false; ctx: Context; text: string; cb: string | undefined };

export interface WaitForInputOptions {
	requireAdmin?: boolean | undefined;
	adminIds?: string | Set<bigint> | undefined;
}

export function getFlowCancelKeyboard(): InlineKeyboard {
	return new InlineKeyboard().text("❌ انصراف", "flow:cancel");
}

export async function answerCallbackSafely(ctx: Context): Promise<void> {
	if (ctx.callbackQuery) {
		try {
			await ctx.answerCallbackQuery();
		} catch {}
	}
}

export async function waitForInputOrCancel(
	conversation: BotConversation,
	cancelMessage: string,
	options?: WaitForInputOptions,
): Promise<ConversationWaitOutcome> {
	while (true) {
		const nextCtx = await conversation.wait();

		if (options?.requireAdmin && !isAdmin(nextCtx.from?.id, options.adminIds)) {
			if (nextCtx.callbackQuery) {
				try {
					await nextCtx.answerCallbackQuery({
						text: "⛔ دسترسی غیرمجاز.",
						show_alert: true,
					});
				} catch {}
			}
			continue;
		}

		const text = nextCtx.message?.text ?? "";
		const cb = nextCtx.callbackQuery?.data;

		if (cb === "flow:cancel" || isCancelCommand(text)) {
			await answerCallbackSafely(nextCtx);
			await nextCtx.reply(cancelMessage);
			return { cancelled: true };
		}

		return { cancelled: false, ctx: nextCtx, text, cb };
	}
}
```

#### Verified Code (`src/bot/admin/conversations/provider-register.conversation.ts`)
```typescript
import type { Context } from "grammy";
import { InlineKeyboard } from "grammy";
import type { BotConversation } from "@/bot/context";
import type { ProviderService } from "@/modules/provider/provider.service";
import type { ProviderSlug } from "@/modules/provider/provider.schema";
import {
	ALL_PROVIDER_SLUGS,
	getProviderDefaults,
	maskApiKey,
	parseBalanceThresholdInput,
	parseRateLimitRpmInput,
	parseResellerMarginInput,
	validateProviderBaseUrl,
	validateProviderName,
} from "@/modules/provider/provider-config";
import { DuplicateProviderSlugError, ProviderError } from "@/modules/provider/provider.errors";
import { isAdmin } from "@/bot/middleware/admin.middleware";
import { isConfirmCommand } from "@/bot/admin/conversations/catalog.conversation";
import {
	answerCallbackSafely,
	getFlowCancelKeyboard,
	waitForInputOrCancel,
	type WaitForInputOptions,
} from "@/bot/admin/conversations/conversation.utils";
import {
	buildProviderRegistrationPreviewView,
	formatProviderConfigLines,
	getProviderDefaultInputKeyboard,
	getProviderSlugSelectionKeyboard,
} from "@/bot/admin/keyboards/provider.keyboards";
import {
	escapeMarkdown,
	escapeMarkdownCode,
	replyWithMarkdownFallback,
	tryDeleteMessage,
} from "@/core/shared/telegram.utils";

export type ProviderRegisterConversation = BotConversation;
export const REGISTER_PROVIDER_CONVERSATION_ID = "register_provider";

const CANCEL_MESSAGE = "❌ عملیات ثبت ارائه‌دهنده جدید لغو شد.";
const SLUG_CALLBACK_PREFIX = "provider:reg:slug:";

function parseSlugCallback(callbackData: string | undefined): ProviderSlug | null {
	if (!callbackData?.startsWith(SLUG_CALLBACK_PREFIX)) {
		return null;
	}
	const candidate = callbackData.slice(SLUG_CALLBACK_PREFIX.length) as ProviderSlug;
	return ALL_PROVIDER_SLUGS.includes(candidate) ? candidate : null;
}

async function promptSlugStep(
	conversation: BotConversation,
	ctx: Context,
	availableSlugs: readonly ProviderSlug[],
	waitOptions: WaitForInputOptions,
): Promise<ProviderSlug | null> {
	const keyboard = getProviderSlugSelectionKeyboard(availableSlugs);
	await replyWithMarkdownFallback(
		ctx,
		`➕ *افزودن ارائه‌دهنده جدید (Provider)*\n\nلطفاً ارائه‌دهنده‌ای که قصد اتصال به آن را دارید انتخاب کنید:`,
		{ reply_markup: keyboard },
	);

	while (true) {
		const outcome = await waitForInputOrCancel(conversation, CANCEL_MESSAGE, waitOptions);
		if (outcome.cancelled) {
			return null;
		}

		const { ctx: nextCtx, text, cb } = outcome;
		const callbackSlug = parseSlugCallback(cb);
		if (callbackSlug) {
			await answerCallbackSafely(nextCtx);
			if (availableSlugs.includes(callbackSlug)) {
				return callbackSlug;
			}
			await replyWithMarkdownFallback(nextCtx, "⚠️ این ارائه‌دهنده قبلاً ثبت شده است. لطفاً گزینه دیگری انتخاب کنید:", {
				reply_markup: keyboard,
			});
			continue;
		}

		await answerCallbackSafely(nextCtx);
		const normalized = text.trim().toUpperCase() as ProviderSlug;
		if (availableSlugs.includes(normalized)) {
			return normalized;
		}

		if (ALL_PROVIDER_SLUGS.includes(normalized)) {
			await replyWithMarkdownFallback(
				nextCtx,
				"⚠️ این ارائه‌دهنده قبلاً ثبت شده است. لطفاً یکی از گزینه‌های موجود را انتخاب کنید:",
				{
					reply_markup: keyboard,
				},
			);
			continue;
		}

		await replyWithMarkdownFallback(nextCtx, "❌ انتخاب نامعتبر است. لطفاً یکی از ارائه‌دهندگان زیر را انتخاب کنید:", {
			reply_markup: keyboard,
		});
	}
}

async function promptWithDefault<T>(
	conversation: BotConversation,
	ctx: Context,
	options: {
		promptText: string;
		defaultLabel: string;
		defaultValue: T;
		invalidMessage: string;
		parse: (raw: string) => T | null;
		waitOptions: WaitForInputOptions;
	},
): Promise<T | null> {
	const keyboard = getProviderDefaultInputKeyboard(options.defaultLabel);
	await replyWithMarkdownFallback(ctx, options.promptText, { reply_markup: keyboard });

	while (true) {
		const outcome = await waitForInputOrCancel(conversation, CANCEL_MESSAGE, options.waitOptions);
		if (outcome.cancelled) {
			return null;
		}

		const { ctx: nextCtx, text, cb } = outcome;
		if (cb === "provider:reg:default" || isConfirmCommand(text)) {
			await answerCallbackSafely(nextCtx);
			return options.defaultValue;
		}

		await answerCallbackSafely(nextCtx);
		const parsed = options.parse(text);
		if (parsed !== null) {
			return parsed;
		}

		await replyWithMarkdownFallback(nextCtx, options.invalidMessage, { reply_markup: keyboard });
	}
}

async function promptApiKeyStep(
	conversation: BotConversation,
	ctx: Context,
	providerService: ProviderService,
	waitOptions: WaitForInputOptions,
): Promise<{ encryptedApiKey: string; maskedKey: string } | null> {
	await replyWithMarkdownFallback(
		ctx,
		`🔑 *کلید دسترسی وب‌سرویس (API Key)*\n\n` +
			`لطفاً کلید API ارائه‌دهنده را ارسال کنید.\n` +
			`⚠️ جهت امنیت، پیام حاوی کلید بلافاصله پس از دریافت از تاریخچه چت پاک شده و با رمزنگاری AES-256-GCM ذخیره می‌شود:`,
		{ reply_markup: getFlowCancelKeyboard() },
	);

	while (true) {
		const outcome = await waitForInputOrCancel(conversation, CANCEL_MESSAGE, waitOptions);
		if (outcome.cancelled) {
			return null;
		}

		const { ctx: nextCtx, text } = outcome;
		await answerCallbackSafely(nextCtx);

		const trimmed = text.trim();
		if (trimmed.startsWith("/")) {
			await replyWithMarkdownFallback(
				nextCtx,
				"❌ کلید API نمی‌تواند یک دستور ربات باشد. لطفاً کلید معتبر را ارسال کنید:",
				{ reply_markup: getFlowCancelKeyboard() },
			);
			continue;
		}

		await tryDeleteMessage(nextCtx);

		if (trimmed.length === 0) {
			await replyWithMarkdownFallback(nextCtx, "❌ کلید API نمی‌تواند خالی باشد. لطفاً کلید معتبر را ارسال کنید:", {
				reply_markup: getFlowCancelKeyboard(),
			});
			continue;
		}

		try {
			return await conversation.external(async () => ({
				encryptedApiKey: providerService.encryptApiKeyPayload(trimmed),
				maskedKey: maskApiKey(trimmed),
			}));
		} catch (error) {
			const message = error instanceof ProviderError ? error.message : "خطا در رمزنگاری کلید API.";
			await replyWithMarkdownFallback(nextCtx, `❌ ${escapeMarkdown(message)}`, {
				reply_markup: getFlowCancelKeyboard(),
			});
			return null;
		}
	}
}

/**
 * Creates the grammY conversation for Admin registering a new external Provider (PRODSELLER / PIXVERIFY)
 * with immediate AES-256-GCM key encryption, chat message cleanup, and masked preview confirmation.
 */
export function createProviderRegisterConversation(providerService: ProviderService, adminIds?: string | Set<bigint>) {
	return async function registerProviderConversation(
		conversation: ProviderRegisterConversation,
		ctx: Context,
	): Promise<void> {
		if (!isAdmin(ctx.from?.id, adminIds)) {
			return;
		}

		const waitOptions: WaitForInputOptions = { requireAdmin: true, adminIds };
		await answerCallbackSafely(ctx);

		const availableSlugs = await conversation.external(() => providerService.listAvailableSlugs());
		if (availableSlugs.length === 0) {
			await ctx.reply("✅ تمامی ارائه‌دهندگان پشتیبانی‌شده قبلاً در سیستم ثبت شده‌اند.");
			return;
		}

		const slug = await promptSlugStep(conversation, ctx, availableSlugs, waitOptions);
		if (!slug) {
			return;
		}

		const defaults = getProviderDefaults(slug);

		const name = await promptWithDefault(conversation, ctx, {
			promptText:
				`🏷 *نام نمایشی ارائه‌دهنده*\n\n` +
				`پیش‌فرض پیشنهادی: \`${defaults.defaultName}\`\n\n` +
				`لطفاً نام نمایشی دلخواه را وارد کنید یا از مقدار پیش‌فرض استفاده نمایید:`,
			defaultLabel: defaults.defaultName,
			defaultValue: defaults.defaultName,
			invalidMessage: "❌ نام نمایشی نامعتبر است (۱ تا ۱۰۰ کاراکتر). لطفاً دوباره وارد کنید:",
			parse: validateProviderName,
			waitOptions,
		});
		if (!name) {
			return;
		}

		const baseUrl = await promptWithDefault(conversation, ctx, {
			promptText:
				`🌐 *آدرس وب‌سرویس (API Base URL)*\n\n` +
				`پیش‌فرض: \`${escapeMarkdownCode(defaults.defaultBaseUrl)}\`\n\n` +
				`لطفاً آدرس پایه API را وارد کنید یا پیش‌فرض را انتخاب نمایید:`,
			defaultLabel: defaults.defaultBaseUrl,
			defaultValue: defaults.defaultBaseUrl,
			invalidMessage: "❌ آدرس وب‌سرویس نامعتبر است. لطفاً یک URL معتبر با http:// یا https:// وارد کنید:",
			parse: validateProviderBaseUrl,
			waitOptions,
		});
		if (!baseUrl) {
			return;
		}

		const apiKeyResult = await promptApiKeyStep(conversation, ctx, providerService, waitOptions);
		if (!apiKeyResult) {
			return;
		}

		const defaultMarginPct = await promptWithDefault(conversation, ctx, {
			promptText:
				`📊 *درصد حاشیه سود پیش‌فرض (Reseller Margin %)*\n\n` +
				`پیش‌فرض: \`${defaults.defaultMarginPct}%\`\n\n` +
				`لطفاً درصد سود پیش‌فرض را وارد کنید (۰ تا ۹۹۹.۹۹، مثال: \`20\` یا \`15.5\`) یا پیش‌فرض را انتخاب نمایید:`,
			defaultLabel: `${defaults.defaultMarginPct}%`,
			defaultValue: defaults.defaultMarginPct,
			invalidMessage: "❌ درصد حاشیه سود نامعتبر است. لطفاً عددی بین ۰ تا ۹۹۹.۹۹ وارد کنید (مثال: `20` یا `15.5`):",
			parse: parseResellerMarginInput,
			waitOptions,
		});
		if (defaultMarginPct === null) {
			return;
		}

		const balanceThresholdUsd = await promptWithDefault(conversation, ctx, {
			promptText:
				`💵 *آستانه هشدار موجودی (USD)*\n\n` +
				`پیش‌فرض: \`$${defaults.defaultBalanceThresholdUsd}\`\n\n` +
				`در صورت افت موجودی به کمتر از این مبلغ، هشدار برای مدیران ارسال می‌شود.\n` +
				`لطفاً مبلغ آستانه را به دلار وارد کنید یا پیش‌فرض را انتخاب نمایید:`,
			defaultLabel: `$${defaults.defaultBalanceThresholdUsd}`,
			defaultValue: defaults.defaultBalanceThresholdUsd,
			invalidMessage: "❌ مبلغ آستانه نامعتبر است. لطفاً یک عدد غیرمنفی به دلار وارد کنید (مثال: `50` یا `25.50`):",
			parse: parseBalanceThresholdInput,
			waitOptions,
		});
		if (balanceThresholdUsd === null) {
			return;
		}

		const rateLimitRpm = await promptWithDefault(conversation, ctx, {
			promptText:
				`⏱ *محدودیت نرخ درخواست (Rate Limit RPM)*\n\n` +
				`پیش‌فرض: \`${defaults.defaultRateLimitRpm} RPM\`\n\n` +
				`لطفاً سقف درخواست در دقیقه را وارد کنید یا پیش‌فرض را انتخاب نمایید:`,
			defaultLabel: `${defaults.defaultRateLimitRpm} RPM`,
			defaultValue: defaults.defaultRateLimitRpm,
			invalidMessage: "❌ مقدار سقف درخواست نامعتبر است. لطفاً یک عدد صحیح مثبت وارد کنید (مثال: `60`):",
			parse: parseRateLimitRpmInput,
			waitOptions,
		});
		if (rateLimitRpm === null) {
			return;
		}

		const previewView = buildProviderRegistrationPreviewView({
			slug,
			name,
			baseUrl,
			maskedApiKey: apiKeyResult.maskedKey,
			defaultMarginPct,
			balanceThresholdUsd,
			rateLimitRpm,
		});

		await replyWithMarkdownFallback(ctx, previewView.messageText, {
			reply_markup: previewView.keyboard,
		});

		while (true) {
			const confirmOutcome = await waitForInputOrCancel(conversation, CANCEL_MESSAGE, waitOptions);
			if (confirmOutcome.cancelled) {
				return;
			}

			const { ctx: confirmCtx, text: confirmText, cb: confirmCb } = confirmOutcome;
			await answerCallbackSafely(confirmCtx);

			if (confirmCb === "flow:confirm" || isConfirmCommand(confirmText)) {
				break;
			}

			await replyWithMarkdownFallback(confirmCtx, "❌ لطفاً برای نهایی‌سازی از دکمه‌های زیر استفاده کنید:", {
				reply_markup: previewView.keyboard,
			});
		}

		try {
			const created = await conversation.external(async () => {
				const provider = await providerService.registerProvider({
					slug,
					name,
					encryptedApiKey: apiKeyResult.encryptedApiKey,
					baseUrl,
					defaultMarginPct,
					balanceThresholdUsd,
					rateLimitRpm,
					isEnabled: true,
				});
				return {
					id: provider.id,
					slug: provider.slug,
					name: provider.name,
					baseUrl: provider.baseUrl,
					defaultMarginPct: provider.defaultMarginPct.toFixed(2),
					balanceThresholdUsd: provider.balanceThresholdUsd.toFixed(2),
					rateLimitRpm: provider.rateLimitRpm,
				};
			});

			const nextKeyboard = new InlineKeyboard()
				.text(`⚙️ مدیریت ${created.name}`, `provider:manage:${created.id}`)
				.row()
				.text("🔌 مشاهده لیست ارائه‌دهندگان", "providers:list");

			const summaryLines = formatProviderConfigLines({
				baseUrl: created.baseUrl,
				maskedApiKey: apiKeyResult.maskedKey,
				defaultMarginPct: created.defaultMarginPct,
				balanceThresholdUsd: created.balanceThresholdUsd,
				rateLimitRpm: created.rateLimitRpm,
			});

			await replyWithMarkdownFallback(
				ctx,
				`✅ *ارائه‌دهنده با موفقیت ثبت شد!*\n\n` +
					`🏢 نام: *${escapeMarkdown(created.name)}* (\`${created.slug}\`)\n` +
					`${summaryLines}\n\n` +
					`این ارائه‌دهنده هم‌اکنون در /providers، /provider\\_balance و /provider\\_catalog قابل مشاهده است.`,
				{ reply_markup: nextKeyboard },
			);
		} catch (error) {
			if (error instanceof DuplicateProviderSlugError) {
				await ctx.reply(`⚠️ ارائه‌دهنده '${slug}' قبلاً در سیستم ثبت شده است.`);
				return;
			}
			if (error instanceof ProviderError) {
				await ctx.reply(`❌ خطا در ثبت ارائه‌دهنده: ${error.message}`);
				return;
			}
			throw error;
		}
	};
}
```

#### Verified Code (`src/bot/admin/conversations/provider-edit.conversation.ts`)
```typescript
import type { Context } from "grammy";
import type { BotConversation } from "@/bot/context";
import type { ProviderService, UpdateProviderDto } from "@/modules/provider/provider.service";
import type { ProviderSlug } from "@/modules/provider/provider.schema";
import {
	maskApiKey,
	parseBalanceThresholdInput,
	parseResellerMarginInput,
	validateProviderBaseUrl,
} from "@/modules/provider/provider-config";
import { ProviderError } from "@/modules/provider/provider.errors";
import { isAdmin } from "@/bot/middleware/admin.middleware";
import {
	answerCallbackSafely,
	getFlowCancelKeyboard,
	waitForInputOrCancel,
	type WaitForInputOptions,
} from "@/bot/admin/conversations/conversation.utils";
import { buildProviderManageView, type ProviderManageViewData } from "@/bot/admin/keyboards/provider.keyboards";
import {
	escapeMarkdown,
	escapeMarkdownCode,
	replyWithMarkdownFallback,
	tryDeleteMessage,
} from "@/core/shared/telegram.utils";

export type ProviderEditConversation = BotConversation;
export const EDIT_PROVIDER_FIELD_CONVERSATION_ID = "edit_provider_field";

const CANCEL_MESSAGE = "❌ عملیات ویرایش تنظیمات ارائه‌دهنده لغو شد.";
const EDIT_CALLBACK_REGEX = /^provider:edit:(apiKey|baseUrl|margin|threshold):([^:]+)$/;

type EditableProviderField = "apiKey" | "baseUrl" | "margin" | "threshold";

interface ProviderSnapshot {
	id: string;
	slug: ProviderSlug;
	name: string;
	baseUrl: string;
	maskedApiKey: string;
	defaultMarginPct: string;
	balanceThresholdUsd: string;
}

type FieldParseOutcome =
	{ ok: true; dto: UpdateProviderDto; displayValue: string } | { ok: false; errorMessage: string };

interface FieldEditSpec {
	label: string;
	deleteIncomingMessage?: boolean;
	prompt: (snapshot: ProviderSnapshot) => string;
	parse: (rawText: string) => FieldParseOutcome;
}

const FIELD_EDIT_SPECS: Record<EditableProviderField, FieldEditSpec> = {
	apiKey: {
		label: "کلید API",
		deleteIncomingMessage: true,
		prompt: (snapshot) =>
			`🔑 *تغییر کلید API ارائه‌دهنده: ${escapeMarkdown(snapshot.name)}*\n\n` +
			`کلید فعلی: \`${escapeMarkdownCode(snapshot.maskedApiKey)}\`\n\n` +
			`لطفاً کلید API جدید را ارسال کنید.\n` +
			`⚠️ پیام حاوی کلید بلافاصله از چت پاک شده و با رمزنگاری AES-256-GCM ذخیره می‌شود:`,
		parse: (rawText) => {
			const trimmed = rawText.trim();
			if (!trimmed) {
				return {
					ok: false,
					errorMessage: "❌ کلید API نمی‌تواند خالی باشد. لطفاً کلید معتبر وارد کنید:",
				};
			}
			if (trimmed.startsWith("/")) {
				return {
					ok: false,
					errorMessage: "❌ کلید API نمی‌تواند یک دستور ربات باشد. لطفاً کلید معتبر وارد کنید:",
				};
			}
			return {
				ok: true,
				dto: { apiKey: trimmed },
				displayValue: maskApiKey(trimmed),
			};
		},
	},
	baseUrl: {
		label: "آدرس Base URL",
		prompt: (snapshot) =>
			`🌐 *تغییر آدرس وب‌سرویس: ${escapeMarkdown(snapshot.name)}*\n\n` +
			`آدرس فعلی: \`${escapeMarkdownCode(snapshot.baseUrl)}\`\n\n` +
			`لطفاً آدرس جدید (HTTP/HTTPS) را وارد کنید:`,
		parse: (rawText) => {
			const normalized = validateProviderBaseUrl(rawText);
			if (!normalized) {
				return {
					ok: false,
					errorMessage: "❌ آدرس وب‌سرویس نامعتبر است. لطفاً یک URL معتبر با http:// یا https:// وارد کنید:",
				};
			}
			return {
				ok: true,
				dto: { baseUrl: normalized },
				displayValue: normalized,
			};
		},
	},
	margin: {
		label: "درصد مارجین پیش‌فرض",
		prompt: (snapshot) =>
			`📊 *تغییر مارجین پیش‌فرض: ${escapeMarkdown(snapshot.name)}*\n\n` +
			`مقدار فعلی: \`${snapshot.defaultMarginPct}%\`\n\n` +
			`لطفاً درصد حاشیه سود جدید را وارد کنید (۰ تا ۹۹۹.۹۹، مثال: \`25\` یا \`15.5\`):`,
		parse: (rawText) => {
			const parsed = parseResellerMarginInput(rawText);
			if (parsed === null) {
				return {
					ok: false,
					errorMessage: "❌ درصد حاشیه سود نامعتبر است. لطفاً عددی بین ۰ تا ۹۹۹.۹۹ وارد کنید:",
				};
			}
			return {
				ok: true,
				dto: { defaultMarginPct: parsed },
				displayValue: `${parsed}%`,
			};
		},
	},
	threshold: {
		label: "آستانه هشدار موجودی",
		prompt: (snapshot) =>
			`💵 *تغییر آستانه هشدار موجودی: ${escapeMarkdown(snapshot.name)}*\n\n` +
			`مقدار فعلی: \`$${snapshot.balanceThresholdUsd}\`\n\n` +
			`لطفاً مبلغ آستانه جدید را به دلار وارد کنید (مثال: \`50\` یا \`25.50\`):`,
		parse: (rawText) => {
			const parsed = parseBalanceThresholdInput(rawText);
			if (parsed === null) {
				return {
					ok: false,
					errorMessage: "❌ مبلغ آستانه نامعتبر است. لطفاً یک عدد غیرمنفی به دلار وارد کنید (مثال: `50`):",
				};
			}
			return {
				ok: true,
				dto: { balanceThresholdUsd: parsed },
				displayValue: `$${parsed}`,
			};
		},
	},
};

/**
 * Creates the grammY conversation for editing a single field of an existing Provider
 * (API key with chat deletion & masking, Base URL, default Reseller Margin, or Balance threshold).
 */
export function createProviderEditConversation(providerService: ProviderService, adminIds?: string | Set<bigint>) {
	return async function editProviderFieldConversation(
		conversation: ProviderEditConversation,
		ctx: Context,
	): Promise<void> {
		if (!isAdmin(ctx.from?.id, adminIds)) {
			return;
		}

		const waitOptions: WaitForInputOptions = { requireAdmin: true, adminIds };
		const match = ctx.callbackQuery?.data?.match(EDIT_CALLBACK_REGEX);
		await answerCallbackSafely(ctx);

		if (!match || !match[1] || !match[2]) {
			await ctx.reply("⚠️ درخواست ویرایش نامعتبر است.");
			return;
		}

		const field = match[1] as EditableProviderField;
		const providerId = match[2];
		const spec = FIELD_EDIT_SPECS[field];

		const snapshot = await conversation.external(async (): Promise<ProviderSnapshot | null> => {
			const provider = await providerService.findById(providerId);
			if (!provider) {
				return null;
			}
			return {
				id: provider.id,
				slug: provider.slug,
				name: provider.name,
				baseUrl: provider.baseUrl,
				maskedApiKey: providerService.getMaskedApiKey(provider),
				defaultMarginPct: provider.defaultMarginPct.toFixed(2),
				balanceThresholdUsd: provider.balanceThresholdUsd.toFixed(2),
			};
		});

		if (!snapshot) {
			await ctx.reply("⚠️ ارائه‌دهنده مورد نظر یافت نشد.");
			return;
		}

		await replyWithMarkdownFallback(ctx, spec.prompt(snapshot), {
			reply_markup: getFlowCancelKeyboard(),
		});

		let parsedOutcome: Extract<FieldParseOutcome, { ok: true }>;
		while (true) {
			const outcome = await waitForInputOrCancel(conversation, CANCEL_MESSAGE, waitOptions);
			if (outcome.cancelled) {
				return;
			}

			const { ctx: nextCtx, text } = outcome;
			await answerCallbackSafely(nextCtx);

			if (spec.deleteIncomingMessage && !text.trim().startsWith("/")) {
				await tryDeleteMessage(nextCtx);
			}

			const check = spec.parse(text);
			if (check.ok) {
				parsedOutcome = check;
				break;
			}

			await replyWithMarkdownFallback(nextCtx, check.errorMessage, {
				reply_markup: getFlowCancelKeyboard(),
			});
		}

		try {
			const updated = await conversation.external(
				async (): Promise<{
					viewData: ProviderManageViewData;
					maskedApiKey: string;
				}> => {
					const entity = await providerService.updateProvider(snapshot.id, parsedOutcome.dto);
					return {
						viewData: {
							id: entity.id,
							slug: entity.slug,
							name: entity.name,
							baseUrl: entity.baseUrl,
							defaultMarginPct: entity.defaultMarginPct.toFixed(2),
							balanceThresholdUsd: entity.balanceThresholdUsd.toFixed(2),
							rateLimitRpm: entity.rateLimitRpm,
							isEnabled: entity.isEnabled,
						},
						maskedApiKey: providerService.getMaskedApiKey(entity),
					};
				},
			);

			const manageView = buildProviderManageView(updated.viewData, updated.maskedApiKey);

			await replyWithMarkdownFallback(
				ctx,
				`✅ *${spec.label} برای ${escapeMarkdown(updated.viewData.name)} با موفقیت به‌روزرسانی شد!*\n` +
					`مقدار جدید: \`${escapeMarkdownCode(parsedOutcome.displayValue)}\`\n\n` +
					manageView.messageText,
				{ reply_markup: manageView.keyboard },
			);
		} catch (error) {
			if (error instanceof ProviderError) {
				await ctx.reply(`❌ خطا در به‌روزرسانی ارائه‌دهنده: ${error.message}`);
				return;
			}
			throw error;
		}
	};
}
```

#### Verified Code (Diff on `src/bot/admin/conversations/provider-mapping.conversation.ts`)
```diff
-import { isCancelCommand, isConfirmCommand } from "@/bot/admin/conversations/catalog.conversation";
+import { isConfirmCommand } from "@/bot/admin/conversations/catalog.conversation";
+import { answerCallbackSafely, waitForInputOrCancel } from "@/bot/admin/conversations/conversation.utils";
...
-type WaitOutcome = { cancelled: true } | { cancelled: false; ctx: Context; text: string; cb: string | undefined };
-async function answerCallbackSafely(ctx: Context): Promise<void> { ... }
-async function waitForInputOrCancel(conversation: BotConversation): Promise<WaitOutcome> { ... }
...
-const outcome = await waitForInputOrCancel(conversation);
+const outcome = await waitForInputOrCancel(conversation, CANCEL_MESSAGE);
```

---

### Step 6: Provider Handlers, Route Wiring, Conversation Registry & Startup Bootstrap (`providers.handler.ts`, `admin.composer.ts`, `conversations.ts`, `bot.ts`, `src/index.ts`, `.env.example`)

#### Verified Code (`src/bot/admin/handlers/providers.handler.ts`)
```typescript
import type { Context, InlineKeyboard } from "grammy";
import type { BotContext } from "@/bot/context";
import type { ProviderService } from "@/modules/provider/provider.service";
import { ensureAdminCallback, isAdmin } from "@/bot/middleware/admin.middleware";
import { editWithMarkdownFallback, replyWithMarkdownFallback } from "@/core/shared/telegram.utils";
import {
	buildProviderManageView,
	buildProvidersOverviewView,
	formatProviderOverviewMessage,
} from "@/bot/admin/keyboards/provider.keyboards";
import { ProviderNotFoundError } from "@/modules/provider/provider.errors";
import { REGISTER_PROVIDER_CONVERSATION_ID } from "@/bot/admin/conversations/provider-register.conversation";
import { EDIT_PROVIDER_FIELD_CONVERSATION_ID } from "@/bot/admin/conversations/provider-edit.conversation";

export { formatProviderOverviewMessage };

export interface ProvidersHandlerOptions {
	adminIds?: string | Set<bigint> | undefined;
}

async function safeEditMarkdown(ctx: Context, messageText: string, keyboard: InlineKeyboard): Promise<void> {
	try {
		await editWithMarkdownFallback(ctx, messageText, { reply_markup: keyboard });
	} catch {
		// Ignore identical message ("message is not modified") or transient edit failures
	}
}

async function renderOverviewEdit(ctx: Context, providerService: ProviderService): Promise<void> {
	const overviews = await providerService.getProvidersOverview();
	const { messageText, keyboard } = buildProvidersOverviewView(overviews);
	await safeEditMarkdown(ctx, messageText, keyboard);
}

async function enterFreshConversation(
	ctx: BotContext,
	conversationId: string,
	options?: ProvidersHandlerOptions,
): Promise<void> {
	if (!(await ensureAdminCallback(ctx, options))) {
		return;
	}

	try {
		await ctx.conversation.exit(conversationId);
	} catch {}

	await ctx.conversation.enter(conversationId);
}

/**
 * Handles the /providers and /provider_balance Admin commands.
 */
export async function handleProvidersCommand(
	ctx: Context,
	providerService: ProviderService,
	options?: ProvidersHandlerOptions,
): Promise<void> {
	if (!isAdmin(ctx.from?.id, options?.adminIds)) {
		await ctx.reply("⛔ دسترسی غیرمجاز. این دستور فقط برای مدیران سیستم قابل استفاده است.");
		return;
	}

	const overviews = await providerService.getProvidersOverview();
	const { messageText, keyboard } = buildProvidersOverviewView(overviews);

	await replyWithMarkdownFallback(ctx, messageText, { reply_markup: keyboard });
}

/**
 * Handles the inline refresh callback 'providers:refresh'.
 */
export async function handleProvidersRefreshCallback(
	ctx: Context,
	providerService: ProviderService,
	options?: ProvidersHandlerOptions,
): Promise<void> {
	if (!(await ensureAdminCallback(ctx, options))) {
		return;
	}

	await renderOverviewEdit(ctx, providerService);

	await ctx.answerCallbackQuery({
		text: "موجودی ارائه‌دهندگان به‌روزرسانی شد.",
	});
}

/**
 * Handles returning to the /providers overview list via 'providers:list'.
 */
export async function handleProvidersListCallback(
	ctx: Context,
	providerService: ProviderService,
	options?: ProvidersHandlerOptions,
): Promise<void> {
	if (!(await ensureAdminCallback(ctx, options))) {
		return;
	}

	await renderOverviewEdit(ctx, providerService);
	await ctx.answerCallbackQuery();
}

/**
 * Handles tapping [⚙️ مدیریت <Name>] (`provider:manage:<providerId>`).
 */
export async function handleProviderManageCallback(
	ctx: Context,
	providerService: ProviderService,
	options?: ProvidersHandlerOptions,
): Promise<void> {
	if (!(await ensureAdminCallback(ctx, options))) {
		return;
	}

	const match = ctx.callbackQuery?.data?.match(/^provider:manage:([^:]+)$/);
	if (!match || !match[1]) {
		await ctx.answerCallbackQuery({ text: "⚠️ شناسه ارائه‌دهنده نامعتبر است.", show_alert: true });
		return;
	}

	const provider = await providerService.findById(match[1]);
	if (!provider) {
		await ctx.answerCallbackQuery({ text: "⚠️ ارائه‌دهنده مورد نظر یافت نشد.", show_alert: true });
		return;
	}

	const { messageText, keyboard } = buildProviderManageView(provider, providerService.getMaskedApiKey(provider));
	await safeEditMarkdown(ctx, messageText, keyboard);
	await ctx.answerCallbackQuery();
}

/**
 * Handles toggling a Provider's enabled state (`provider:toggle:<providerId>`).
 */
export async function handleProviderToggleCallback(
	ctx: Context,
	providerService: ProviderService,
	options?: ProvidersHandlerOptions,
): Promise<void> {
	if (!(await ensureAdminCallback(ctx, options))) {
		return;
	}

	const match = ctx.callbackQuery?.data?.match(/^provider:toggle:([^:]+)$/);
	if (!match || !match[1]) {
		await ctx.answerCallbackQuery({ text: "⚠️ شناسه ارائه‌دهنده نامعتبر است.", show_alert: true });
		return;
	}

	try {
		const updated = await providerService.toggleEnabled(match[1]);
		const { messageText, keyboard } = buildProviderManageView(updated, providerService.getMaskedApiKey(updated));
		await safeEditMarkdown(ctx, messageText, keyboard);
		await ctx.answerCallbackQuery({
			text: updated.isEnabled ? "✅ ارائه‌دهنده فعال شد." : "⏸️ ارائه‌دهنده غیرفعال شد.",
		});
	} catch (error) {
		if (error instanceof ProviderNotFoundError) {
			await ctx.answerCallbackQuery({ text: "⚠️ ارائه‌دهنده مورد نظر یافت نشد.", show_alert: true });
			return;
		}
		await ctx.answerCallbackQuery({ text: "❌ خطا در تغییر وضعیت ارائه‌دهنده.", show_alert: true });
	}
}

/**
 * Handles tapping [➕ افزودن ارائه‌دهنده] (`provider:add`).
 */
export async function handleProviderAddCallback(ctx: BotContext, options?: ProvidersHandlerOptions): Promise<void> {
	await enterFreshConversation(ctx, REGISTER_PROVIDER_CONVERSATION_ID, options);
}

/**
 * Handles tapping field edit actions (`provider:edit:<field>:<providerId>`).
 */
export async function handleProviderEditCallback(ctx: BotContext, options?: ProvidersHandlerOptions): Promise<void> {
	await enterFreshConversation(ctx, EDIT_PROVIDER_FIELD_CONVERSATION_ID, options);
}
```

#### Verified Code (Diffs on `admin.composer.ts`, `src/bot/admin/index.ts`, `conversations.ts`, `bot.ts`, `src/index.ts`, `.env.example`)
```diff
// src/bot/admin/admin.composer.ts
-import { handleProvidersCommand, handleProvidersRefreshCallback } from "@/bot/admin/handlers/providers.handler";
+import {
+	handleProvidersCommand,
+	handleProvidersRefreshCallback,
+	handleProvidersListCallback,
+	handleProviderManageCallback,
+	handleProviderToggleCallback,
+	handleProviderAddCallback,
+	handleProviderEditCallback,
+} from "@/bot/admin/handlers/providers.handler";
...
-	composer.callbackQuery("providers:refresh", adminAuth, async (ctx) => {
+	composer.callbackQuery("providers:refresh", async (ctx) => {
 		if (providerService) {
 			await handleProvidersRefreshCallback(ctx, providerService, {
 				adminIds: options?.adminIds,
 			});
 		}
 	});
+
+	composer.callbackQuery("providers:list", async (ctx) => {
+		if (providerService) {
+			await handleProvidersListCallback(ctx, providerService, {
+				adminIds: options?.adminIds,
+			});
+		}
+	});
+
+	composer.callbackQuery(/^provider:manage:([^:]+)$/, async (ctx) => {
+		if (providerService) {
+			await handleProviderManageCallback(ctx, providerService, {
+				adminIds: options?.adminIds,
+			});
+		}
+	});
+
+	composer.callbackQuery(/^provider:toggle:([^:]+)$/, async (ctx) => {
+		if (providerService) {
+			await handleProviderToggleCallback(ctx, providerService, {
+				adminIds: options?.adminIds,
+			});
+		}
+	});
+
+	composer.callbackQuery("provider:add", async (ctx) => {
+		await handleProviderAddCallback(ctx, {
+			adminIds: options?.adminIds,
+		});
+	});
+
+	composer.callbackQuery(/^provider:edit:(apiKey|baseUrl|margin|threshold):([^:]+)$/, async (ctx) => {
+		await handleProviderEditCallback(ctx, {
+			adminIds: options?.adminIds,
+		});
+	});
```

```diff
// src/bot/admin/index.ts
 export * from "@/bot/admin/conversations/provider-mapping.conversation";
+export * from "@/bot/admin/conversations/provider-register.conversation";
+export * from "@/bot/admin/conversations/provider-edit.conversation";
 export * from "@/bot/admin/keyboards/provider-mapping.keyboards";
+export * from "@/bot/admin/keyboards/provider.keyboards";
+export * from "@/bot/admin/handlers/providers.handler";
```

```diff
// src/bot/conversations.ts
+import {
+	createProviderRegisterConversation,
+	REGISTER_PROVIDER_CONVERSATION_ID,
+} from "@/bot/admin/conversations/provider-register.conversation";
+import {
+	createProviderEditConversation,
+	EDIT_PROVIDER_FIELD_CONVERSATION_ID,
+} from "@/bot/admin/conversations/provider-edit.conversation";
 import { ProviderCatalogService } from "@/modules/provider/provider-catalog.service";
 import { ProviderMappingService } from "@/modules/provider/provider-mapping.service";
+import { ProviderService } from "@/modules/provider/provider.service";

 interface ConversationDescriptor {
 	id: string;
-	factory: (container: DependencyContainer, limits?: TopUpLimits) => ConversationBuilder<BotContext, Context>;
+	factory: (
+		container: DependencyContainer,
+		limits?: TopUpLimits,
+		adminIds?: string | Set<bigint>,
+	) => ConversationBuilder<BotContext, Context>;
 }
...
+	{
+		id: REGISTER_PROVIDER_CONVERSATION_ID,
+		factory: (container, _limits, adminIds) =>
+			createProviderRegisterConversation(container.resolve(ProviderService), adminIds),
+	},
+	{
+		id: EDIT_PROVIDER_FIELD_CONVERSATION_ID,
+		factory: (container, _limits, adminIds) =>
+			createProviderEditConversation(container.resolve(ProviderService), adminIds),
+	},
 ];

 export function registerConversations(
 	bot: Bot<BotContext>,
 	container: DependencyContainer,
 	limits?: TopUpLimits,
+	adminIds?: string | Set<bigint>,
 ): void {
 	for (const descriptor of conversationDescriptors) {
 		bot.use(
-			createConversation<BotContext, Context>(descriptor.factory(container, limits), {
+			createConversation<BotContext, Context>(descriptor.factory(container, limits, adminIds), {
 				id: descriptor.id,
 			}),
 		);
 	}
 }
```

```diff
// src/bot/bot.ts
 	bot.use(conversations());
-	registerConversations(bot, appContainer, limits);
+	registerConversations(bot, appContainer, limits, options?.adminIds);
```

```diff
// src/index.ts
 import { BaselineRateSyncWorker } from "@/modules/exchange-rate/baseline-rate-sync.worker";
+import { ProviderService } from "@/modules/provider/provider.service";
 import { parseBotIdFromToken } from "@/core/shared/telegram.utils";
...
 	// Fail-fast validate critical security services
 	container.resolve(TOKENS.CredentialCryptoService);
 
+	// Bootstrap optional .env-configured providers idempotently without overwriting Admin DB edits
+	try {
+		const providerService = container.isRegistered(TOKENS.ProviderService)
+			? container.resolve<ProviderService>(TOKENS.ProviderService)
+			: container.resolve(ProviderService);
+		const bootstrapResult = await providerService.bootstrapFromEnv();
+		if (bootstrapResult.registered.length > 0) {
+			console.log(`Bootstrapped providers from environment: ${bootstrapResult.registered.join(", ")}`);
+		}
+	} catch (err) {
+		console.error("Failed to bootstrap providers from environment:", err);
+	}
+
 	const bot = createBot({ token, container });
```

```diff
// .env.example
 # Cryptographic Credentials Encryption Key (32-byte hex or base64)
 CREDENTIALS_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
+
+# Optional Provider Startup Bootstrap (idempotent; only inserts missing providers)
+# PRODSELLER_API_KEY=
+# PRODSELLER_BASE_URL=https://prodseller.com/v1
+# PRODSELLER_DEFAULT_MARGIN_PCT=20.00
+# PRODSELLER_BALANCE_THRESHOLD_USD=50.00
+# PIXVERIFY_API_KEY=
+# PIXVERIFY_BASE_URL=https://pixverify.shop/api/v1
+# PIXVERIFY_DEFAULT_MARGIN_PCT=25.00
+# PIXVERIFY_BALANCE_THRESHOLD_USD=50.00
```

---

## 5. Verification & Testing (TDD Walkthrough)

### Seam & Test Strategy
We tested strictly at public **seams** using real PostgreSQL (`setupTestDatabase()`) and grammY's `bot.handleUpdate()` with mocked HTTP boundaries (`createMockFetch()` for Telegram API calls and `vi.spyOn(globalThis, "fetch")` for supplier balance checks):

1. **`ProviderService` & `provider-config.ts` Seam (`tests/modules/provider/provider-config-and-bootstrap.test.ts`)**: Exercises pure validation/masking functions, `listAvailableSlugs()`, `toggleEnabled()`, `findById("not-a-uuid")`, `encryptApiKeyPayload()` + `registerProvider({ encryptedApiKey })`, `updateProvider()` key rotation, and `bootstrapFromEnv()` idempotency + per-slug error isolation.
2. **Admin Provider Dashboard & Management Seam (`tests/bot/admin/providers.test.ts`)**: Drives `/providers`, `/provider_balance`, `providers:refresh`, `providers:list`, `provider:manage:<id>`, and `provider:toggle:<id>` through `bot.handleUpdate()`, verifying button layouts, masked API key rendering, toggle persistence, malformed UUID safety, and non-Admin access denial alerts.
3. **Registration & Field-Edit Conversation Seam (`tests/bot/admin/provider-registration-and-edit.test.ts`)**: Drives multi-turn Telegram conversations end-to-end, asserting plaintext `deleteMessage` invocation (plus graceful failure tolerance), zero secret leakage across all outbound Telegram payloads, AES-256-GCM ciphertext persistence, mid-conversation non-Admin turn rejection, slash-command guard, field updates (`apiKey`, `baseUrl`, `margin`, `threshold`), and immediate visibility in `/providers`, `/provider_balance`, and `/provider_catalog`.
4. **Conversation Registry Seam (`tests/bot/conversations.test.ts`)**: Verifies all 13 conversation IDs and `ProviderService` DI resolution.

### Verified Test Code

#### `tests/modules/provider/provider-config-and-bootstrap.test.ts`
```typescript
import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDatabase } from "@tests/helpers/test-db";
import { CredentialCryptoService } from "@/core/crypto/credential-crypto.service";
import { DrizzleProviderRepository } from "@/modules/provider/provider.repository";
import { ProviderService } from "@/modules/provider/provider.service";
import { providers } from "@/modules/provider/provider.schema";
import { InvalidProviderConfigError, ProviderNotFoundError } from "@/modules/provider/provider.errors";
import {
	maskApiKey,
	validateProviderName,
	validateProviderBaseUrl,
	parseBalanceThresholdInput,
	parseRateLimitRpmInput,
	getProviderDefaults,
} from "@/modules/provider/provider-config";

describe("Provider Config Validation, Masking, Management & .env Bootstrap", () => {
	const { db } = setupTestDatabase();
	const validKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
	let cryptoService: CredentialCryptoService;
	let providerRepo: DrizzleProviderRepository;
	let providerService: ProviderService;

	beforeEach(() => {
		cryptoService = new CredentialCryptoService(validKey);
		providerRepo = new DrizzleProviderRepository(db);
		providerService = new ProviderService(db, providerRepo, cryptoService);
	});

	describe("Pure config & masking helpers", () => {
		it("masks API keys without exposing full plaintext for long, medium, and short keys", () => {
			expect(maskApiKey("psk_live_secret_key_9876")).toBe("psk_••••9876");
			expect(maskApiKey("pk_live_123")).toBe("pk_••••23");
			expect(maskApiKey("short")).toBe("••••");
			expect(maskApiKey("12345678")).toBe("••••");
			expect(maskApiKey("   ")).toBe("");
		});

		it("validates provider names and rejects empty or >100 char names", () => {
			expect(validateProviderName("  ProdSeller  ")).toBe("ProdSeller");
			expect(validateProviderName("   ")).toBeNull();
			expect(validateProviderName("a".repeat(101))).toBeNull();
		});

		it("validates http/https base URLs and strips trailing slashes", () => {
			expect(validateProviderBaseUrl("https://prodseller.com/v1///")).toBe("https://prodseller.com/v1");
			expect(validateProviderBaseUrl("http://localhost:3000/api")).toBe("http://localhost:3000/api");
			expect(validateProviderBaseUrl("ftp://example.com")).toBeNull();
			expect(validateProviderBaseUrl("not a url")).toBeNull();
		});

		it("parses non-negative USD balance thresholds including Persian/Arabic digits", () => {
			expect(parseBalanceThresholdInput("50")).toBe("50.00");
			expect(parseBalanceThresholdInput("$25.5")).toBe("25.50");
			expect(parseBalanceThresholdInput("۰")).toBe("0.00");
			expect(parseBalanceThresholdInput("۷۵.۲۵")).toBe("75.25");
			expect(parseBalanceThresholdInput("-5")).toBeNull();
			expect(parseBalanceThresholdInput("abc")).toBeNull();
		});

		it("parses positive integer rate limits including Persian digits", () => {
			expect(parseRateLimitRpmInput("60")).toBe(60);
			expect(parseRateLimitRpmInput("۱۲۰")).toBe(120);
			expect(parseRateLimitRpmInput("0")).toBeNull();
			expect(parseRateLimitRpmInput("-10")).toBeNull();
			expect(parseRateLimitRpmInput("12.5")).toBeNull();
		});

		it("returns defaults for PRODSELLER and PIXVERIFY", () => {
			const ps = getProviderDefaults("PRODSELLER");
			expect(ps.defaultName).toBe("ProdSeller");
			expect(ps.defaultBaseUrl).toBe("https://prodseller.com/v1");
			expect(ps.defaultRateLimitRpm).toBe(60);

			const pv = getProviderDefaults("PIXVERIFY");
			expect(pv.defaultName).toBe("PixVerify");
			expect(pv.defaultBaseUrl).toBe("https://pixverify.shop/api/v1");
			expect(pv.defaultRateLimitRpm).toBe(60);
		});
	});

	describe("ProviderService management & validation", () => {
		it("lists unregistered slugs and updates as providers are registered", async () => {
			expect(await providerService.listAvailableSlugs()).toEqual(["PRODSELLER", "PIXVERIFY"]);

			await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				apiKey: "psk_test_11112222",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});

			expect(await providerService.listAvailableSlugs()).toEqual(["PIXVERIFY"]);

			await providerService.registerProvider({
				slug: "PIXVERIFY",
				name: "PixVerify",
				apiKey: "pk_test_33334444",
				baseUrl: "https://pixverify.shop/api/v1",
				defaultMarginPct: "25.00",
				balanceThresholdUsd: "50.00",
			});

			expect(await providerService.listAvailableSlugs()).toEqual([]);
		});

		it("toggles isEnabled via toggleEnabled and rejects unknown IDs", async () => {
			const created = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				apiKey: "psk_live_secret_9876",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
				isEnabled: true,
			});

			const disabled = await providerService.toggleEnabled(created.id);
			expect(disabled.isEnabled).toBe(false);

			const reenabled = await providerService.toggleEnabled(created.id);
			expect(reenabled.isEnabled).toBe(true);

			await expect(providerService.toggleEnabled("00000000-0000-0000-0000-000000000099")).rejects.toThrow(
				ProviderNotFoundError,
			);
			expect(await providerService.findById("not-a-uuid")).toBeNull();
			await expect(providerService.toggleEnabled("not-a-uuid")).rejects.toThrow(ProviderNotFoundError);
		});

		it("supports immediate encryptApiKeyPayload registration and rejects invalid encrypted payloads", async () => {
			const encryptedPayload = providerService.encryptApiKeyPayload("psk_pre_encrypted_7788");
			const created = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				encryptedApiKey: encryptedPayload,
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});

			expect(providerService.getDecryptedApiKey(created)).toBe("psk_pre_encrypted_7788");

			await expect(
				providerService.registerProvider({
					slug: "PIXVERIFY",
					name: "PixVerify",
					encryptedApiKey: JSON.stringify({ ciphertext: "bad", iv: "bad", tag: "bad" }),
					baseUrl: "https://pixverify.shop/api/v1",
					defaultMarginPct: "25.00",
					balanceThresholdUsd: "50.00",
				}),
			).rejects.toThrow();
		});

		it("returns masked API key via getMaskedApiKey and validates register/update inputs", async () => {
			await expect(
				providerService.registerProvider({
					slug: "PRODSELLER",
					name: "ProdSeller",
					apiKey: "psk_live_key",
					baseUrl: "ftp://invalid.example.com",
					defaultMarginPct: "20.00",
					balanceThresholdUsd: "50.00",
				}),
			).rejects.toThrow(InvalidProviderConfigError);

			const created = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				apiKey: "psk_live_secret_9876",
				baseUrl: "https://prodseller.com/v1/",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});

			expect(created.baseUrl).toBe("https://prodseller.com/v1");
			expect(providerService.getMaskedApiKey(created)).toBe("psk_••••9876");

			// Re-encrypt new API key via updateProvider
			const updated = await providerService.updateProvider(created.id, {
				apiKey: "psk_rotated_key_1234",
				baseUrl: "https://alt.prodseller.com/v2/",
				defaultMarginPct: "32.5",
				balanceThresholdUsd: "80",
			});

			expect(updated.baseUrl).toBe("https://alt.prodseller.com/v2");
			expect(updated.defaultMarginPct.toFixed(2)).toBe("32.50");
			expect(updated.balanceThresholdUsd.toFixed(2)).toBe("80.00");
			expect(providerService.getDecryptedApiKey(updated)).toBe("psk_rotated_key_1234");
			expect(providerService.getMaskedApiKey(updated)).toBe("psk_••••1234");
		});
	});

	describe("Idempotent .env startup bootstrap", () => {
		it("does nothing when no provider API keys are present in env", async () => {
			const result = await providerService.bootstrapFromEnv({});
			expect(result).toEqual({ registered: [], skipped: [], failed: [] });
			expect(await providerService.listAll()).toHaveLength(0);
		});

		it("registers missing providers from env with defaults and optional overrides", async () => {
			const result = await providerService.bootstrapFromEnv({
				PRODSELLER_API_KEY: "psk_env_secret_1111",
				PIXVERIFY_API_KEY: "pk_env_secret_2222",
				PIXVERIFY_BASE_URL: "https://custom.pixverify.shop/api/v2/",
				PIXVERIFY_DEFAULT_MARGIN_PCT: "30",
				PIXVERIFY_BALANCE_THRESHOLD_USD: "75.50",
			});

			expect(result).toEqual({
				registered: ["PRODSELLER", "PIXVERIFY"],
				skipped: [],
				failed: [],
			});

			const ps = await providerService.getBySlugOrThrow("PRODSELLER");
			expect(ps.name).toBe("ProdSeller");
			expect(ps.baseUrl).toBe("https://prodseller.com/v1");
			expect(ps.defaultMarginPct.toFixed(2)).toBe("20.00");
			expect(ps.balanceThresholdUsd.toFixed(2)).toBe("50.00");
			expect(ps.rateLimitRpm).toBe(60);
			expect(providerService.getDecryptedApiKey(ps)).toBe("psk_env_secret_1111");

			const pv = await providerService.getBySlugOrThrow("PIXVERIFY");
			expect(pv.name).toBe("PixVerify");
			expect(pv.baseUrl).toBe("https://custom.pixverify.shop/api/v2");
			expect(pv.defaultMarginPct.toFixed(2)).toBe("30.00");
			expect(pv.balanceThresholdUsd.toFixed(2)).toBe("75.50");
			expect(providerService.getDecryptedApiKey(pv)).toBe("pk_env_secret_2222");

			// Verify encrypted at rest
			const [row] = await db.select().from(providers).where(eq(providers.id, pv.id));
			expect(row!.encryptedApiKey).not.toContain("pk_env_secret_2222");
		});

		it("is idempotent across restarts and never overwrites Admin-edited DB configurations", async () => {
			await providerService.bootstrapFromEnv({
				PRODSELLER_API_KEY: "psk_env_initial_1111",
				PRODSELLER_DEFAULT_MARGIN_PCT: "15",
			});

			// Simulate Admin editing PRODSELLER via Telegram
			const existing = await providerService.getBySlugOrThrow("PRODSELLER");
			await providerService.updateProvider(existing.id, {
				name: "Admin Custom ProdSeller",
				apiKey: "psk_admin_rotated_9999",
				baseUrl: "https://admin-edited.example.com/v1",
				defaultMarginPct: "42.00",
				balanceThresholdUsd: "120.00",
				isEnabled: false,
			});

			// Re-run bootstrap with old env values + newly added PIXVERIFY
			const secondRun = await providerService.bootstrapFromEnv({
				PRODSELLER_API_KEY: "psk_env_initial_1111",
				PRODSELLER_BASE_URL: "https://prodseller.com/v1",
				PRODSELLER_DEFAULT_MARGIN_PCT: "15",
				PRODSELLER_BALANCE_THRESHOLD_USD: "25",
				PIXVERIFY_API_KEY: "pk_env_new_5555",
			});

			expect(secondRun).toEqual({
				registered: ["PIXVERIFY"],
				skipped: ["PRODSELLER"],
				failed: [],
			});

			// Admin edits must remain completely untouched
			const afterRestart = await providerService.getBySlugOrThrow("PRODSELLER");
			expect(afterRestart.name).toBe("Admin Custom ProdSeller");
			expect(afterRestart.baseUrl).toBe("https://admin-edited.example.com/v1");
			expect(afterRestart.defaultMarginPct.toFixed(2)).toBe("42.00");
			expect(afterRestart.balanceThresholdUsd.toFixed(2)).toBe("120.00");
			expect(afterRestart.isEnabled).toBe(false);
			expect(providerService.getDecryptedApiKey(afterRestart)).toBe("psk_admin_rotated_9999");
		});

		it("isolates invalid env config on one provider so valid providers still bootstrap", async () => {
			const result = await providerService.bootstrapFromEnv({
				PRODSELLER_API_KEY: "psk_env_initial_1111",
				PRODSELLER_BASE_URL: "ftp://invalid-url",
				PIXVERIFY_API_KEY: "pk_env_valid_2222",
			});

			expect(result.registered).toEqual(["PIXVERIFY"]);
			expect(result.skipped).toEqual([]);
			expect(result.failed).toHaveLength(1);
			expect(result.failed[0]!.slug).toBe("PRODSELLER");

			expect(await providerService.findBySlug("PRODSELLER")).toBeNull();
			expect(await providerService.findBySlug("PIXVERIFY")).not.toBeNull();
		});
	});
});
```

#### `tests/bot/admin/providers.test.ts` (New Management & Access-Control Assertions)
```typescript
	describe("Enhanced /providers setup buttons & per-provider management actions", () => {
		it("shows [➕ افزودن ارائه‌دهنده] button on /providers and /provider_balance when zero providers exist", async () => {
			const { bot, sentMessages } = createTestBot();

			await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/providers"));
			await bot.handleUpdate(makeCommandUpdate(2, adminChatId, "/provider_balance"));

			expect(sentMessages).toHaveLength(2);
			for (const msg of sentMessages) {
				expect(msg.text).toContain("هیچ ارائه‌دهنده‌ای (Provider) در سیستم ثبت نشده است");
				const buttons = msg.reply_markup?.inline_keyboard?.flat() ?? [];
				const addBtn = buttons.find((b: any) => b.callback_data === "provider:add");
				expect(addBtn).toBeDefined();
				expect(addBtn.text).toContain("افزودن ارائه‌دهنده");
			}
		});

		it("shows management buttons, add button when slugs remain, and hides add button when all slugs registered", async () => {
			const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
			const ps = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller Wholesale",
				apiKey: "psk_live_only_one_1234",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});

			vi.spyOn(globalThis, "fetch").mockResolvedValue(
				new Response(JSON.stringify({ balance: 80.0 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);

			const { bot, sentMessages } = createTestBot();
			await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/providers"));

			const partialButtons = sentMessages[0]!.reply_markup.inline_keyboard.flat();
			expect(
				partialButtons.some(
					(b: any) => b.callback_data === `provider:manage:${ps.id}` && b.text.includes("مدیریت ProdSeller Wholesale"),
				),
			).toBe(true);
			expect(partialButtons.some((b: any) => b.callback_data === "provider:add")).toBe(true);
			expect(partialButtons.some((b: any) => b.callback_data === "providers:refresh")).toBe(true);

			// Register remaining slug (PIXVERIFY)
			const pv = await providerService.registerProvider({
				slug: "PIXVERIFY",
				name: "PixVerify",
				apiKey: "pk_live_second_5678",
				baseUrl: "https://pixverify.shop/api/v1",
				defaultMarginPct: "25.00",
				balanceThresholdUsd: "40.00",
			});

			await bot.handleUpdate(makeCommandUpdate(2, adminChatId, "/providers"));
			const fullButtons = sentMessages[1]!.reply_markup.inline_keyboard.flat();
			expect(fullButtons.some((b: any) => b.callback_data === `provider:manage:${ps.id}`)).toBe(true);
			expect(fullButtons.some((b: any) => b.callback_data === `provider:manage:${pv.id}`)).toBe(true);
			expect(fullButtons.some((b: any) => b.callback_data === "provider:add")).toBe(false);
			expect(fullButtons.some((b: any) => b.callback_data === "providers:refresh")).toBe(true);
		});

		it("opens management card with masked API key, toggles isEnabled, and navigates back to /providers", async () => {
			const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
			const ps = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller Wholesale",
				apiKey: "psk_live_secret_9876",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
				isEnabled: true,
			});

			const { bot, editedMessages, answeredCallbackQueries } = createTestBot();

			// 1. Open management card
			await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, `provider:manage:${ps.id}`));
			expect(editedMessages).toHaveLength(1);
			const manageMsg = editedMessages[0]!;
			expect(manageMsg.text).toContain("ProdSeller Wholesale");
			expect(manageMsg.text).toContain("psk_••••9876");
			expect(manageMsg.text).not.toContain("psk_live_secret_9876");
			expect(manageMsg.text).toContain("✅ فعال");

			const manageBtns = manageMsg.reply_markup.inline_keyboard.flat();
			expect(
				manageBtns.some((b: any) => b.callback_data === `provider:toggle:${ps.id}` && b.text.includes("غیرفعال‌سازی")),
			).toBe(true);
			expect(manageBtns.some((b: any) => b.callback_data === `provider:edit:apiKey:${ps.id}`)).toBe(true);
			expect(manageBtns.some((b: any) => b.callback_data === `provider:edit:baseUrl:${ps.id}`)).toBe(true);
			expect(manageBtns.some((b: any) => b.callback_data === `provider:edit:margin:${ps.id}`)).toBe(true);
			expect(manageBtns.some((b: any) => b.callback_data === `provider:edit:threshold:${ps.id}`)).toBe(true);
			expect(manageBtns.some((b: any) => b.callback_data === "providers:list")).toBe(true);

			// 2. Toggle isEnabled to false
			await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, `provider:toggle:${ps.id}`));
			const disabled = await providerService.findById(ps.id);
			expect(disabled?.isEnabled).toBe(false);
			expect(editedMessages[1]!.text).toContain("⏸️ غیرفعال");
			expect(
				editedMessages[1]!.reply_markup.inline_keyboard
					.flat()
					.some((b: any) => b.callback_data === `provider:toggle:${ps.id}` && b.text.includes("فعال‌سازی")),
			).toBe(true);
			expect(answeredCallbackQueries[1]?.text).toContain("غیرفعال شد");

			// 3. Toggle isEnabled back to true
			await bot.handleUpdate(makeCallbackQueryUpdate(3, adminChatId, `provider:toggle:${ps.id}`));
			const reenabled = await providerService.findById(ps.id);
			expect(reenabled?.isEnabled).toBe(true);
			expect(editedMessages[2]!.text).toContain("✅ فعال");
			expect(answeredCallbackQueries[2]?.text).toContain("فعال شد");

			// 4. Return to /providers list
			vi.spyOn(globalThis, "fetch").mockResolvedValue(
				new Response(JSON.stringify({ balance: 111.0 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
			await bot.handleUpdate(makeCallbackQueryUpdate(4, adminChatId, "providers:list"));
			expect(editedMessages[3]!.text).toContain("$111.00");
		});

		it("denies non-admin users on provider management, toggle, list, and refresh callbacks", async () => {
			const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
			const ps = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				apiKey: "psk_live_secret_9876",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});

			const { bot, answeredCallbackQueries, editedMessages } = createTestBot();
			const callbacks = ["providers:refresh", "providers:list", `provider:manage:${ps.id}`, `provider:toggle:${ps.id}`];

			for (let i = 0; i < callbacks.length; i++) {
				await bot.handleUpdate(makeCallbackQueryUpdate(i + 1, nonAdminChatId, callbacks[i]!));
			}

			expect(editedMessages).toHaveLength(0);
			expect(answeredCallbackQueries).toHaveLength(callbacks.length);
			for (const answer of answeredCallbackQueries) {
				expect(answer.show_alert).toBe(true);
				expect(answer.text).toContain("دسترسی غیرمجاز");
			}
		});

		it("handles malformed provider UUIDs in manage and toggle callbacks without crashing", async () => {
			const { bot, answeredCallbackQueries } = createTestBot();

			await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, "provider:manage:not-a-uuid"));
			await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, "provider:toggle:not-a-uuid"));

			expect(answeredCallbackQueries).toHaveLength(2);
			expect(answeredCallbackQueries[0]!.show_alert).toBe(true);
			expect(answeredCallbackQueries[0]!.text).toContain("یافت نشد");
			expect(answeredCallbackQueries[1]!.show_alert).toBe(true);
			expect(answeredCallbackQueries[1]!.text).toContain("یافت نشد");
		});
	});
```

#### `tests/bot/admin/provider-registration-and-edit.test.ts`
```typescript
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDatabase } from "@tests/helpers/test-db";
import {
	createMockFetch,
	type MockEditedMessage,
	type MockAnsweredCallbackQuery,
	type MockDeletedMessage,
} from "@tests/helpers/mock-context";
import { createBot } from "@/bot/bot";
import { TOKENS } from "@/core/di/tokens";
import { ProviderService } from "@/modules/provider/provider.service";
import { providers } from "@/modules/provider/provider.schema";

describe("Admin Provider Registration & Field Management Conversations", () => {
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

	function makeMessageUpdate(updateId: number, chatId: number, text: string) {
		const isCommand = text.startsWith("/");
		const commandLength = text.indexOf(" ") > 0 ? text.indexOf(" ") : text.length;

		const message: Record<string, unknown> = {
			message_id: updateId,
			date: Math.floor(Date.now() / 1000),
			chat: { id: chatId, type: "private", first_name: "Admin" },
			from: { id: chatId, is_bot: false, first_name: "Admin" },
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
				from: { id: chatId, is_bot: false, first_name: "Admin" },
				data,
				message: {
					message_id: messageId,
					date: Math.floor(Date.now() / 1000),
					chat: { id: chatId, type: "private" },
					text: "🔌 ارائه‌دهندگان",
				},
			},
		} as any;
	}

	function createTestBot(options?: { failDeleteMessage?: boolean }) {
		const repliedMessages: string[] = [];
		const editedMessages: MockEditedMessage[] = [];
		const answeredCallbackQueries: MockAnsweredCallbackQuery[] = [];
		const sentMessages: any[] = [];
		const deletedMessages: MockDeletedMessage[] = [];

		const { fetch: baseTelegramFetch } = createMockFetch(
			repliedMessages,
			[],
			editedMessages,
			answeredCallbackQueries,
			sentMessages,
			deletedMessages,
		);

		const telegramFetch: typeof fetch = async (url, init) => {
			if (options?.failDeleteMessage && String(url).endsWith("/deleteMessage")) {
				return new Response(
					JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: message can't be deleted" }),
					{ status: 400, headers: { "Content-Type": "application/json" } },
				);
			}
			return baseTelegramFetch(url, init);
		};

		const bot = createBot({
			token: "test_token",
			dbClient: db,
			adminIds: `${adminChatId}`,
			client: {
				fetch: telegramFetch,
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
			deletedMessages,
		};
	}

	it("blocks non-admin users from starting provider registration (provider:add)", async () => {
		const { bot, answeredCallbackQueries, sentMessages } = createTestBot();

		await bot.handleUpdate(makeCallbackQueryUpdate(1, nonAdminChatId, "provider:add"));

		expect(sentMessages).toHaveLength(0);
		expect(answeredCallbackQueries).toHaveLength(1);
		expect(answeredCallbackQueries[0]!.show_alert).toBe(true);
		expect(answeredCallbackQueries[0]!.text).toContain("دسترسی غیرمجاز");
	});

	it("completes full PRODSELLER registration, encrypts API key, deletes plaintext message, masks previews, and integrates with /providers, /provider_balance & /provider_catalog", async () => {
		const secretKey = "psk_live_ultra_secret_9876";
		const { bot, sentMessages, deletedMessages } = createTestBot();

		// 1. Tap [➕ افزودن ارائه‌دهنده] from empty /providers
		await bot.handleUpdate(makeMessageUpdate(1, adminChatId, "/providers"));
		const emptyButtons = sentMessages[0]!.reply_markup.inline_keyboard.flat();
		const addBtn = emptyButtons.find((b: any) => b.callback_data === "provider:add");
		expect(addBtn).toBeDefined();

		await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, "provider:add"));
		const slugPrompt = sentMessages[1]!;
		const slugButtons = slugPrompt.reply_markup.inline_keyboard.flat();
		expect(slugButtons.some((b: any) => b.callback_data === "provider:reg:slug:PRODSELLER")).toBe(true);
		expect(slugButtons.some((b: any) => b.callback_data === "provider:reg:slug:PIXVERIFY")).toBe(true);

		// 2. Select PRODSELLER -> prompts Display Name with default "ProdSeller"
		await bot.handleUpdate(makeCallbackQueryUpdate(3, adminChatId, "provider:reg:slug:PRODSELLER"));
		expect(sentMessages[2]!.text).toContain("ProdSeller");

		// 3. Accept default display name -> prompts Base URL with default "https://prodseller.com/v1"
		await bot.handleUpdate(makeCallbackQueryUpdate(4, adminChatId, "provider:reg:default"));
		expect(sentMessages[3]!.text).toContain("https://prodseller.com/v1");

		// 4. Reject invalid URL, then accept default Base URL
		await bot.handleUpdate(makeMessageUpdate(5, adminChatId, "not-a-valid-url"));
		expect(sentMessages[4]!.text).toContain("نامعتبر");

		await bot.handleUpdate(makeCallbackQueryUpdate(6, adminChatId, "provider:reg:default"));
		expect(sentMessages[5]!.text).toContain("API Key");

		// 5. Submit plaintext API key (message_id = 7) -> deleted immediately, never echoed in full
		await bot.handleUpdate(makeMessageUpdate(7, adminChatId, secretKey));
		expect(deletedMessages).toHaveLength(1);
		expect(deletedMessages[0]!.message_id).toBe(7);

		// Prompts Reseller Margin
		expect(sentMessages[6]!.text).toContain("20.00%");

		// 6. Enter custom margin with Persian digits "۲۲.۵٪"
		await bot.handleUpdate(makeMessageUpdate(8, adminChatId, "۲۲.۵٪"));
		expect(sentMessages[7]!.text).toContain("50.00");

		// 7. Enter custom balance threshold "$35.50"
		await bot.handleUpdate(makeMessageUpdate(9, adminChatId, "$35.50"));
		expect(sentMessages[8]!.text).toContain("60");

		// 8. Accept default rate limit (60 RPM) -> shows masked summary preview
		await bot.handleUpdate(makeCallbackQueryUpdate(10, adminChatId, "provider:reg:default"));
		const previewMsg = sentMessages[9]!;
		expect(previewMsg.text).toContain("PRODSELLER");
		expect(previewMsg.text).toContain("ProdSeller");
		expect(previewMsg.text).toContain("https://prodseller.com/v1");
		expect(previewMsg.text).toContain("psk_••••9876");
		expect(previewMsg.text).toContain("22.50%");
		expect(previewMsg.text).toContain("$35.50");
		expect(previewMsg.text).toContain("60 RPM");
		expect(previewMsg.text).not.toContain(secretKey);

		// 9. Confirm registration
		await bot.handleUpdate(makeCallbackQueryUpdate(11, adminChatId, "flow:confirm"));
		const confirmMsg = sentMessages[10]!;
		expect(confirmMsg.text).toContain("ثبت شد");
		expect(confirmMsg.text).toContain("psk_••••9876");
		expect(confirmMsg.text).not.toContain(secretKey);

		// Verify DB persistence & AES-256-GCM encryption
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		const [row] = await db.select().from(providers).where(eq(providers.slug, "PRODSELLER"));
		expect(row).toBeDefined();
		expect(row!.encryptedApiKey).not.toContain(secretKey);
		const ps = await providerService.getBySlugOrThrow("PRODSELLER");
		expect(providerService.getDecryptedApiKey(ps)).toBe(secretKey);
		expect(ps.defaultMarginPct.toFixed(2)).toBe("22.50");
		expect(ps.balanceThresholdUsd.toFixed(2)).toBe("35.50");
		expect(ps.rateLimitRpm).toBe(60);

		// Ensure NO outbound bot message ever leaked the plaintext API key
		for (const msg of sentMessages) {
			expect(JSON.stringify(msg)).not.toContain(secretKey);
		}

		// 10. Newly registered Provider immediately appears in /providers, /provider_balance, and /provider_catalog
		vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
			if (String(url) === "https://prodseller.com/v1/balance") {
				return new Response(JSON.stringify({ balance: 145.0 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response("Not Found", { status: 404 });
		});

		await bot.handleUpdate(makeMessageUpdate(12, adminChatId, "/providers"));
		const providersMsg = sentMessages[11]!;
		expect(providersMsg.text).toContain("ProdSeller");
		expect(providersMsg.text).toContain("$145.00");

		await bot.handleUpdate(makeMessageUpdate(13, adminChatId, "/provider_balance"));
		expect(sentMessages[12]!.text).toContain("$145.00");

		await bot.handleUpdate(makeMessageUpdate(14, adminChatId, "/provider_catalog"));
		const pickerBtns = sentMessages[13]!.reply_markup.inline_keyboard.flat();
		expect(pickerBtns.some((b: any) => b.callback_data === "pcat:list:PRODSELLER:1")).toBe(true);
	});

	it("registers PIXVERIFY with custom values and tolerates Telegram deleteMessage failure gracefully", async () => {
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		await providerService.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller",
			apiKey: "psk_existing_1234",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
		});

		const pixKey = "pk_live_pixverify_4321";
		const { bot, sentMessages } = createTestBot({ failDeleteMessage: true });

		await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, "provider:add"));
		// Only unregistered PIXVERIFY slug should be offered
		const slugBtns = sentMessages[0]!.reply_markup.inline_keyboard.flat();
		expect(slugBtns.some((b: any) => b.callback_data === "provider:reg:slug:PIXVERIFY")).toBe(true);
		expect(slugBtns.some((b: any) => b.callback_data === "provider:reg:slug:PRODSELLER")).toBe(false);

		await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, "provider:reg:slug:PIXVERIFY"));
		await bot.handleUpdate(makeMessageUpdate(3, adminChatId, "PixVerify Custom"));
		await bot.handleUpdate(makeMessageUpdate(4, adminChatId, "https://sandbox.pixverify.shop/api/v1/"));
		await bot.handleUpdate(makeMessageUpdate(5, adminChatId, pixKey)); // deleteMessage fails -> must not crash
		await bot.handleUpdate(makeMessageUpdate(6, adminChatId, "18"));
		await bot.handleUpdate(makeMessageUpdate(7, adminChatId, "10"));
		await bot.handleUpdate(makeMessageUpdate(8, adminChatId, "90"));
		await bot.handleUpdate(makeCallbackQueryUpdate(9, adminChatId, "flow:confirm"));

		const pv = await providerService.getBySlugOrThrow("PIXVERIFY");
		expect(pv.name).toBe("PixVerify Custom");
		expect(pv.baseUrl).toBe("https://sandbox.pixverify.shop/api/v1");
		expect(pv.defaultMarginPct.toFixed(2)).toBe("18.00");
		expect(pv.balanceThresholdUsd.toFixed(2)).toBe("10.00");
		expect(pv.rateLimitRpm).toBe(90);
		expect(providerService.getDecryptedApiKey(pv)).toBe(pixKey);
	});

	it("cancels registration cleanly without inserting any row", async () => {
		const { bot, sentMessages } = createTestBot();

		await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, "provider:add"));
		await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, "provider:reg:slug:PRODSELLER"));
		await bot.handleUpdate(makeCallbackQueryUpdate(3, adminChatId, "flow:cancel"));

		expect(sentMessages[sentMessages.length - 1]!.text).toContain("لغو شد");
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		expect(await providerService.listAll()).toHaveLength(0);
	});

	it("rejects slash commands as API keys and ignores non-admin mid-conversation turns", async () => {
		const { bot, sentMessages, deletedMessages, answeredCallbackQueries } = createTestBot();

		await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, "provider:add"));
		// Non-admin injects a callback in the same chat mid-conversation -> rejected without hijacking flow
		await bot.handleUpdate({
			update_id: 2,
			callback_query: {
				id: "cq_2",
				from: { id: nonAdminChatId, is_bot: false, first_name: "Attacker" },
				data: "provider:reg:slug:PRODSELLER",
				message: {
					message_id: 10,
					date: Math.floor(Date.now() / 1000),
					chat: { id: adminChatId, type: "group" },
					text: "➕ افزودن ارائه‌دهنده",
				},
			},
		} as any);
		expect(answeredCallbackQueries.some((q) => q.show_alert && q.text?.includes("دسترسی غیرمجاز"))).toBe(true);

		// Admin continues legitimately
		await bot.handleUpdate(makeCallbackQueryUpdate(3, adminChatId, "provider:reg:slug:PRODSELLER"));
		await bot.handleUpdate(makeCallbackQueryUpdate(4, adminChatId, "provider:reg:default"));
		await bot.handleUpdate(makeCallbackQueryUpdate(5, adminChatId, "provider:reg:default"));

		// Admin accidentally types slash command at API key prompt -> rejected without deletion
		await bot.handleUpdate(makeMessageUpdate(6, adminChatId, "/providers"));
		expect(deletedMessages).toHaveLength(0);
		expect(sentMessages[sentMessages.length - 1]!.text).toContain("دستور ربات");

		// Admin sends real API key -> deleted and accepted
		await bot.handleUpdate(makeMessageUpdate(7, adminChatId, "psk_valid_after_cmd_1234"));
		expect(deletedMessages).toHaveLength(1);
		expect(deletedMessages[0]!.message_id).toBe(7);

		// Cancel cleanly before finishing
		await bot.handleUpdate(makeCallbackQueryUpdate(8, adminChatId, "flow:cancel"));
	});

	describe("Per-provider field edit conversation (apiKey, baseUrl, margin, threshold)", () => {
		it("denies non-admin users on provider:edit:* callbacks", async () => {
			const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
			const ps = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				apiKey: "psk_initial_secret_1111",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});

			const { bot, answeredCallbackQueries, sentMessages } = createTestBot();
			await bot.handleUpdate(makeCallbackQueryUpdate(1, nonAdminChatId, `provider:edit:apiKey:${ps.id}`));

			expect(sentMessages).toHaveLength(0);
			expect(answeredCallbackQueries).toHaveLength(1);
			expect(answeredCallbackQueries[0]!.show_alert).toBe(true);
			expect(answeredCallbackQueries[0]!.text).toContain("دسترسی غیرمجاز");
		});

		it("rotates API key with chat message deletion, masking, and AES-256-GCM re-encryption", async () => {
			const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
			const oldKey = "psk_initial_secret_1111";
			const newKey = "psk_rotated_secret_5678";
			const ps = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				apiKey: oldKey,
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});

			const { bot, sentMessages, deletedMessages } = createTestBot();

			await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, `provider:edit:apiKey:${ps.id}`));
			expect(sentMessages[0]!.text).toContain("psk_••••1111");
			expect(sentMessages[0]!.text).not.toContain(oldKey);

			await bot.handleUpdate(makeMessageUpdate(2, adminChatId, newKey));
			expect(deletedMessages).toHaveLength(1);
			expect(deletedMessages[0]!.message_id).toBe(2);

			const confirmMsg = sentMessages[1]!;
			expect(confirmMsg.text).toContain("به‌روزرسانی شد");
			expect(confirmMsg.text).toContain("psk_••••5678");
			expect(confirmMsg.text).not.toContain(newKey);
			expect(
				confirmMsg.reply_markup.inline_keyboard.flat().some((b: any) => b.callback_data === `provider:toggle:${ps.id}`),
			).toBe(true);

			const updated = await providerService.findById(ps.id);
			expect(providerService.getDecryptedApiKey(updated!)).toBe(newKey);
			for (const msg of sentMessages) {
				expect(JSON.stringify(msg)).not.toContain(newKey);
			}
		});

		it("updates baseUrl, defaultMarginPct, and balanceThresholdUsd with validation and cancel safety", async () => {
			const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
			const pv = await providerService.registerProvider({
				slug: "PIXVERIFY",
				name: "PixVerify",
				apiKey: "pk_live_11112222",
				baseUrl: "https://pixverify.shop/api/v1",
				defaultMarginPct: "25.00",
				balanceThresholdUsd: "40.00",
			});

			const { bot, sentMessages } = createTestBot();

			// 1. Update Base URL (reject invalid first, then accept valid)
			await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, `provider:edit:baseUrl:${pv.id}`));
			await bot.handleUpdate(makeMessageUpdate(2, adminChatId, "ftp://bad-url"));
			expect(sentMessages[1]!.text).toContain("نامعتبر");
			await bot.handleUpdate(makeMessageUpdate(3, adminChatId, "https://v2.pixverify.shop/api/v1/"));
			expect(sentMessages[2]!.text).toContain("https://v2.pixverify.shop/api/v1");

			// 2. Update Reseller Margin (reject >999.99, then accept Persian digits "۲۷.۵٪")
			await bot.handleUpdate(makeCallbackQueryUpdate(4, adminChatId, `provider:edit:margin:${pv.id}`));
			await bot.handleUpdate(makeMessageUpdate(5, adminChatId, "1500"));
			expect(sentMessages[4]!.text).toContain("نامعتبر");
			await bot.handleUpdate(makeMessageUpdate(6, adminChatId, "۲۷.۵٪"));
			expect(sentMessages[5]!.text).toContain("27.50%");

			// 3. Update Balance Threshold (reject negative, then accept "$125.5")
			await bot.handleUpdate(makeCallbackQueryUpdate(7, adminChatId, `provider:edit:threshold:${pv.id}`));
			await bot.handleUpdate(makeMessageUpdate(8, adminChatId, "-20"));
			expect(sentMessages[7]!.text).toContain("نامعتبر");
			await bot.handleUpdate(makeMessageUpdate(9, adminChatId, "$125.5"));
			expect(sentMessages[8]!.text).toContain("$125.50");

			// 4. Start editing margin then cancel -> must preserve 27.50
			await bot.handleUpdate(makeCallbackQueryUpdate(10, adminChatId, `provider:edit:margin:${pv.id}`));
			await bot.handleUpdate(makeCallbackQueryUpdate(11, adminChatId, "flow:cancel"));
			expect(sentMessages[sentMessages.length - 1]!.text).toContain("لغو شد");

			const updated = await providerService.findById(pv.id);
			expect(updated!.baseUrl).toBe("https://v2.pixverify.shop/api/v1");
			expect(updated!.defaultMarginPct.toFixed(2)).toBe("27.50");
			expect(updated!.balanceThresholdUsd.toFixed(2)).toBe("125.50");
		});
	});
});
```

#### `tests/bot/conversations.test.ts` (Diff)
```diff
+import { REGISTER_PROVIDER_CONVERSATION_ID } from "@/bot/admin/conversations/provider-register.conversation";
+import { EDIT_PROVIDER_FIELD_CONVERSATION_ID } from "@/bot/admin/conversations/provider-edit.conversation";
 import { ProviderCatalogService } from "@/modules/provider/provider-catalog.service";
 import { ProviderMappingService } from "@/modules/provider/provider-mapping.service";
+import { ProviderService } from "@/modules/provider/provider.service";
...
 	const expectedConversationIds = [
 		SETRATE_CONVERSATION_ID,
 		SPREAD_CONVERSATION_ID,
 		SETCARD_CONVERSATION_ID,
 		TOPUP_CONVERSATION_ID,
 		REJECT_CONVERSATION_ID,
 		ADD_CATALOG_ITEM_CONVERSATION_ID,
 		EDIT_CATALOG_ITEM_CONVERSATION_ID,
 		FULFIL_ORDER_CONVERSATION_ID,
 		REJECT_ORDER_CONVERSATION_ID,
 		COLLECT_ORDER_REQUIREMENTS_CONVERSATION_ID,
 		MAP_PROVIDER_PRODUCT_CONVERSATION_ID,
+		REGISTER_PROVIDER_CONVERSATION_ID,
+		EDIT_PROVIDER_FIELD_CONVERSATION_ID,
 	];
...
+			[ProviderService, {}],
...
-	it("calls bot.use eleven times with handlers bearing expected conversation IDs", () => {
+	it("calls bot.use thirteen times with handlers bearing expected conversation IDs", () => {
 		registerConversations(mockBot, mockContainer, mockLimits);
-		expect(useSpy).toHaveBeenCalledTimes(11);
+		expect(useSpy).toHaveBeenCalledTimes(13);
...
+		expect(mockContainer.resolve).toHaveBeenCalledWith(ProviderService);
 	});
```

### How to Verify Locally
```bash
# 1. Typecheck and build
npm run typecheck
npm run build

# 2. Run the targeted Provider registration, management, and bootstrap test files
npx vitest run \
  tests/modules/provider/provider-config-and-bootstrap.test.ts \
  tests/bot/admin/providers.test.ts \
  tests/bot/admin/provider-registration-and-edit.test.ts \
  tests/bot/conversations.test.ts

# 3. Run the entire test suite (observed: 88 test files, 807 tests passing)
npm test
```

### Acceptance Checklist
- [x] Running `/providers` when zero Providers exist displays `[➕ افزودن ارائه‌دهنده]` so Admins can onboard suppliers from Telegram.
- [x] Admin can complete the interactive conversation to register `PRODSELLER` or `PIXVERIFY` with AES-256-GCM encrypted API keys.
- [x] Plaintext API key messages are deleted from Telegram chat history (best-effort) and never echoed in full in confirmation/preview messages.
- [x] Admin can toggle `isEnabled` and update API key, Base URL, default Reseller Margin, and Provider Balance threshold for existing Providers.
- [x] Newly registered Providers immediately appear in `/providers`, `/provider_balance`, and `/provider_catalog`.
- [x] Optional `.env` bootstrap registers configured Providers idempotently on boot without overwriting existing rows.
- [x] Non-Admin users are denied access to all provider registration and management commands/callbacks.
- [x] End-to-end bot and service tests cover registration, key masking/encryption, updates, toggles, `.env` bootstrap, and `/provider_catalog` integration.
