# Chapter 01: Provider Data Model, Encrypted Key Storage & ProdSeller Client Adapter

## 1. The Goal & Big Picture

### What we are building
In this chapter, we lay the operational foundation for the **Multi-Provider Reseller Engine**. Rather than relying solely on manually-fulfilled catalog inventory, our bot connects directly to external digital goods wholesale APIs (beginning with **ProdSeller**). 

We deliver three core capabilities:
1. **The Provider Data Model & At-Rest Encryption**: A PostgreSQL schema (`providers`) to store external supplier metadata, profit margins, balance alert thresholds, and rate limits. Upstream API keys are secured at rest using **AES-256-GCM authenticated encryption** via our cryptographic service.
2. **The ProdSeller HTTP Client Adapter**: A resilient HTTP adapter implementing a clean `ProviderClient` interface. It handles outbound authentication via the `X-API-Key` header, manages network timeouts via `AbortController`, translates HTTP error codes (401, 429, 500) into typed domain errors, and fetches live USDT/credit account balances (`getBalance()`).
3. **The Admin Balance & Monitoring Seam**: Telegram bot commands (`/providers` and `/provider_balance`) that enable system administrators to inspect the health and real-time balance of upstream suppliers from Telegram, complete with automated warning alerts if the supplier's balance drops below a defensive threshold.

### Where it fits
This slice establishes the external integration seam between our internal marketplace bot and third-party wholesalers. Subsequent chapters will introduce catalog ingestion, price/stock synchronization, and automated order fulfillment on top of these foundations.

```mermaid
sequenceDiagram
    autonumber
    actor Admin as System Admin
    participant Bot as Telegram Bot (Admin Composer)
    participant Svc as ProviderService
    participant Crypto as CredentialCryptoService
    participant Repo as ProviderRepository (PostgreSQL)
    participant Client as ProdSellerClient
    participant API as ProdSeller API (https://prodseller.com/v1)

    Admin->>Bot: /providers or /provider_balance
    Bot->>Svc: getProvidersOverview()
    Svc->>Repo: listAll()
    Repo-->>Svc: Provider entity (with encryptedApiKey)
    Svc->>Crypto: decrypt(encryptedApiKey)
    Crypto-->>Svc: plainApiKey (psk_live_...)
    Svc->>Client: getBalance()
    Client->>API: GET /balance (Header: X-API-Key)
    API-->>Client: 200 OK {"balance": 150.75, "currency": "USDT"}
    Client-->>Svc: UsdAmount(150.75)
    Svc-->>Bot: ProviderOverview { balance: $150.75, isLow: false }
    Bot-->>Admin: Telegram Card (Status, Balance, Threshold)
```

### Prerequisites
Before implementing this chapter, ensure the following core utilities and libraries exist in your codebase:
- **`CredentialCryptoService`** (`src/core/crypto/credential-crypto.service.ts`): NIST SP 800-38D compliant AES-256-GCM encryption service returning `{ ciphertext, iv, tag }`.
- **`UsdAmount`** (`src/core/shared/money.vo.ts`): Money Value Object encapsulating `Decimal.js` calculations with 2 decimal places precision.
- **`DomainError`** (`src/core/shared/domain.error.ts`): Base class for application domain errors.
- **`Drizzle ORM` & `PostgreSQL`**: Relational persistence and migration tooling.
- **`grammY`**: Telegram bot framework with session and middleware capabilities.
- **`tsyringe`**: Lightweight dependency injection container.

---

## 2. Architectural Deep Dive (The "Why")

### Deep Modules vs. Shallow Wrappers
A shallow module simply passes calls through to an underlying library with little value added. In contrast, our `ProviderService` and `ProdSellerClient` are designed as **deep modules**:
- **ProdSellerClient**: The external seam is a single, concise method: `getBalance(): Promise<UsdAmount>`. Behind this small interface sits request construction, `X-API-Key` injection, timeout management via `AbortController`, JSON parsing resilience (handling `{ balance }`, `{ data: { balance } }`, or `{ result: { balance } }`), and granular HTTP status classification into explicit domain errors (`ProviderAuthError`, `ProviderRateLimitError`, `ProviderServerError`, `ProviderNetworkError`).
- **ProviderService**: Hides the complexity of credential cryptography and client instantiation. Callers do not know or care that the API key is stored as a serialized JSON string containing an initialization vector, ciphertext, and authentication tag; they simply ask for an overview or client instance.

### At-Rest Authenticated Encryption (AES-256-GCM)
Raw external API keys grant wholesale purchase capability. Storing them in plaintext in PostgreSQL exposes the entire business to catastrophic supply-chain drain if a read-replica or database backup is compromised. 
- API keys are encrypted at rest using a 256-bit application master key (`CREDENTIALS_ENCRYPTION_KEY`).
- Each encryption operation generates a cryptographically random 12-byte initialization vector (`iv`).
- The Galois/Counter Mode (GCM) authentication tag (`tag`) ensures integrity: if an attacker modifies even a single bit of the stored ciphertext, decryption fails immediately with `ProviderCryptoError`.

### Pre-Purchase Balance Guard
Wholesale suppliers will reject orders if our credit balance is depleted. Rather than discovering insufficient balance during a buyer's checkout (which leads to stranded orders and poor user experience), we introduce a defensive buffer: `balanceThresholdUsd`. 
- The Admin Telegram overview checks `provider.isBalanceLow(balance)` and surfaces high-visibility warning alerts before the account hits zero.
- The balance inspection is decoupled from the transaction path, providing observability without locking database rows.

### Lessons from Code Review & Edge Cases
During implementation and type checking, two subtle edge cases were resolved that you should keep in mind:
1. **TypeScript `exactOptionalPropertyTypes`**: When `tsconfig.json` enables `exactOptionalPropertyTypes: true`, declaring `statusCode?: number` on an error class prevents assigning `undefined` to it in constructors. Explicitly type optional properties as `statusCode?: number | undefined`.
2. **`tsyringe` Reflection Polyfill in Tooling Scripts**: Any standalone script (such as database seeders or migration runners) that imports `@injectable()` services must include `import "reflect-metadata";` at the very top of its entry point to avoid runtime reflection initialization errors.

---

## 3. File Map (Build Order)

Follow this order when implementing the files:

- [ ] `drizzle/0008_provider_schema.sql` — PostgreSQL migration creating the `provider_slug` enum and `providers` table.
- [ ] `src/modules/provider/provider.schema.ts` — Drizzle ORM schema definition and schema types.
- [ ] `src/core/database/schema.ts` — Re-exports provider schema in the central database barrel.
- [ ] `src/modules/provider/provider.errors.ts` — Domain error hierarchy extending `DomainError`.
- [ ] `src/modules/provider/provider.entity.ts` — Domain entity representing the external provider and balance checks.
- [ ] `src/modules/provider/provider.repository.interface.ts` — Provider repository contract.
- [ ] `src/modules/provider/provider.repository.ts` — Drizzle repository implementation for provider persistence.
- [ ] `src/modules/provider/provider.client.interface.ts` — Provider HTTP client contract.
- [ ] `src/modules/provider/clients/prodseller.client.ts` — HTTP client adapter for ProdSeller.
- [ ] `src/modules/provider/provider.service.ts` — Core service handling encrypted key storage, client resolution, and overviews.
- [ ] `src/modules/provider/provider.module.ts` — Dependency injection container bindings for provider module.
- [ ] `src/modules/provider/index.ts` — Provider module public barrel export.
- [ ] `src/core/di/tokens.ts` — DI tokens for ProviderRepository and ProviderService.
- [ ] `src/core/di/container.ts` — DI container bootstrap hook.
- [ ] `src/core/database/seed.ts` — Seeding `PRODSELLER` as a default development provider.
- [ ] `src/bot/admin/keyboards/provider.keyboards.ts` — Inline refresh keyboard for Telegram admin view.
- [ ] `src/bot/admin/handlers/providers.handler.ts` — Command and callback handlers for `/providers` and `/provider_balance`.
- [ ] `src/bot/admin/admin.composer.ts` — Admin composer routing for provider commands.
- [ ] `src/bot/commands/bot-commands.ts` — Command menu definitions for Telegram.
- [ ] `tests/core/database/migrations.test.ts` — Database schema verification tests.
- [ ] `tests/core/di/container.test.ts` — Container token resolution tests.
- [ ] `tests/modules/provider/prodseller.client.test.ts` — HTTP client adapter unit tests.
- [ ] `tests/modules/provider/provider.service.test.ts` — Provider service & encryption unit tests.
- [ ] `tests/bot/admin/providers.test.ts` — End-to-end Admin Telegram command tests.

---

## 4. Step-by-Step Implementation

### Step 1: Database Migration (`drizzle/0008_provider_schema.sql`)
**Context & Purpose:** Creates the PostgreSQL `provider_slug` enum (`PRODSELLER`, `PIXVERIFY`) and the `providers` table with the unique slug constraint.

```sql
CREATE TYPE "public"."provider_slug" AS ENUM('PRODSELLER', 'PIXVERIFY');--> statement-breakpoint
CREATE TABLE "providers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" "provider_slug" NOT NULL,
	"name" varchar(100) NOT NULL,
	"encrypted_api_key" text NOT NULL,
	"base_url" varchar(255) NOT NULL,
	"default_margin_pct" numeric(5, 2) NOT NULL,
	"balance_threshold_usd" numeric(18, 2) NOT NULL,
	"rate_limit_rpm" integer DEFAULT 60 NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "providers_slug_unique" UNIQUE("slug")
);
```

Register this migration in `drizzle/meta/_journal.json`:
```json
    {
      "idx": 8,
      "version": "7",
      "when": 1795541315397,
      "tag": "0008_provider_schema",
      "breakpoints": true
    }
```

---

### Step 2: Drizzle ORM Schema (`src/modules/provider/provider.schema.ts`)
**Context & Purpose:** Maps the database tables and columns into type-safe Drizzle constructs.

```typescript
import { pgTable, uuid, varchar, text, numeric, integer, boolean, timestamp, pgEnum } from "drizzle-orm/pg-core";

export const providerSlugEnum = pgEnum("provider_slug", [
	"PRODSELLER",
	"PIXVERIFY",
]);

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

export type ProviderSchema = typeof providers.$inferSelect;
export type NewProviderSchema = typeof providers.$inferInsert;

export type ProviderRow = ProviderSchema;
export type NewProviderRow = NewProviderSchema;
```

Export this from `src/core/database/schema.ts`:
```typescript
export * from "@/modules/provider/provider.schema";
```

---

### Step 3: Domain Errors (`src/modules/provider/provider.errors.ts`)
**Context & Purpose:** Establishes typed domain errors inheriting from `DomainError` for safe error handling.

```typescript
import { DomainError } from "@/core/shared/domain.error";

export class ProviderError extends DomainError {
	constructor(message: string, code = "PROVIDER_ERROR") {
		super(message, code);
	}
}

export class ProviderNotFoundError extends ProviderError {
	constructor(slugOrId: string) {
		super(`Provider '${slugOrId}' not found.`, "PROVIDER_NOT_FOUND");
	}
}

export class DuplicateProviderSlugError extends ProviderError {
	constructor(slug: string) {
		super(`Provider with slug '${slug}' already exists.`, "DUPLICATE_PROVIDER_SLUG");
	}
}

export class ProviderCryptoError extends ProviderError {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, "PROVIDER_CRYPTO_ERROR");
		if (options?.cause) {
			this.cause = options.cause;
		}
	}
}

export class ProviderAuthError extends ProviderError {
	constructor(message = "Provider API authentication failed: invalid or expired API key.") {
		super(message, "PROVIDER_AUTH_ERROR");
	}
}

export class ProviderRateLimitError extends ProviderError {
	constructor(message = "Provider API rate limit exceeded.") {
		super(message, "PROVIDER_RATE_LIMIT_ERROR");
	}
}

export class ProviderServerError extends ProviderError {
	public readonly statusCode?: number | undefined;
	constructor(message = "Provider API server error.", statusCode?: number | undefined) {
		super(message, "PROVIDER_SERVER_ERROR");
		this.statusCode = statusCode;
	}
}

export class ProviderNetworkError extends ProviderError {
	constructor(message = "Provider network error or timeout.", options?: { cause?: unknown }) {
		super(message, "PROVIDER_NETWORK_ERROR");
		if (options?.cause) {
			this.cause = options.cause;
		}
	}
}

export class ProviderBadResponseError extends ProviderError {
	constructor(message = "Provider returned invalid or malformed response.") {
		super(message, "PROVIDER_BAD_RESPONSE_ERROR");
	}
}
```

---

### Step 4: Domain Entity (`src/modules/provider/provider.entity.ts`)
**Context & Purpose:** Rich entity wrapping provider data with value objects (`UsdAmount`, `Decimal`) and domain threshold methods.

```typescript
import Decimal from "decimal.js";
import { UsdAmount } from "@/core/shared/money.vo";
import type { ProviderRow, ProviderSlug } from "@/modules/provider/provider.schema";

export interface ProviderProps {
	id: string;
	slug: ProviderSlug;
	name: string;
	encryptedApiKey: string;
	baseUrl: string;
	defaultMarginPct: Decimal;
	balanceThresholdUsd: UsdAmount;
	rateLimitRpm: number;
	isEnabled: boolean;
	createdAt: Date;
	updatedAt: Date;
}

export class Provider {
	private constructor(private readonly props: ProviderProps) {}

	public static create(props: ProviderProps): Provider {
		return new Provider(props);
	}

	public static fromRow(row: ProviderRow): Provider {
		return new Provider({
			id: row.id,
			slug: row.slug as ProviderSlug,
			name: row.name,
			encryptedApiKey: row.encryptedApiKey,
			baseUrl: row.baseUrl,
			defaultMarginPct: new Decimal(row.defaultMarginPct),
			balanceThresholdUsd: new UsdAmount(row.balanceThresholdUsd),
			rateLimitRpm: row.rateLimitRpm,
			isEnabled: row.isEnabled,
			createdAt: row.createdAt,
			updatedAt: row.updatedAt,
		});
	}

	public get id(): string {
		return this.props.id;
	}

	public get slug(): ProviderSlug {
		return this.props.slug;
	}

	public get name(): string {
		return this.props.name;
	}

	public get encryptedApiKey(): string {
		return this.props.encryptedApiKey;
	}

	public get baseUrl(): string {
		return this.props.baseUrl;
	}

	public get defaultMarginPct(): Decimal {
		return this.props.defaultMarginPct;
	}

	public get balanceThresholdUsd(): UsdAmount {
		return this.props.balanceThresholdUsd;
	}

	public get rateLimitRpm(): number {
		return this.props.rateLimitRpm;
	}

	public get isEnabled(): boolean {
		return this.props.isEnabled;
	}

	public get createdAt(): Date {
		return this.props.createdAt;
	}

	public get updatedAt(): Date {
		return this.props.updatedAt;
	}

	/**
	 * Checks if the given live balance is strictly less than the safety balance threshold.
	 */
	public isBalanceLow(balance: UsdAmount | Decimal | string | number): boolean {
		const bal = balance instanceof UsdAmount ? balance : new UsdAmount(balance);
		return bal.lt(this.props.balanceThresholdUsd);
	}

	/**
	 * Checks if the live balance is sufficient (greater than or equal to the threshold).
	 */
	public hasSufficientBalance(balance: UsdAmount | Decimal | string | number): boolean {
		return !this.isBalanceLow(balance);
	}
}
```

---

### Step 5: Provider Repository Interface & Drizzle Implementation

#### Repository Interface (`src/modules/provider/provider.repository.interface.ts`)
```typescript
import type { Provider } from "@/modules/provider/provider.entity";
import type { ProviderSlug } from "@/modules/provider/provider.schema";

export interface CreateProviderData {
	slug: ProviderSlug;
	name: string;
	encryptedApiKey: string;
	baseUrl: string;
	defaultMarginPct: string;
	balanceThresholdUsd: string;
	rateLimitRpm?: number;
	isEnabled?: boolean;
}

export interface UpdateProviderData {
	name?: string;
	encryptedApiKey?: string;
	baseUrl?: string;
	defaultMarginPct?: string;
	balanceThresholdUsd?: string;
	rateLimitRpm?: number;
	isEnabled?: boolean;
	updatedAt?: Date;
}

export interface IProviderRepository<TExecutor = unknown> {
	findById(id: string, executor?: TExecutor): Promise<Provider | null>;
	findBySlug(slug: ProviderSlug | string, executor?: TExecutor): Promise<Provider | null>;
	listAll(executor?: TExecutor): Promise<Provider[]>;
	listEnabled(executor?: TExecutor): Promise<Provider[]>;
	insert(data: CreateProviderData, executor?: TExecutor): Promise<Provider>;
	update(id: string, data: UpdateProviderData, executor?: TExecutor): Promise<Provider | null>;
}
```

#### Drizzle Repository Implementation (`src/modules/provider/provider.repository.ts`)
```typescript
import { injectable, inject } from "tsyringe";
import { eq, asc } from "drizzle-orm";
import { providers, type ProviderRow, type ProviderSlug } from "@/modules/provider/provider.schema";
import { getDefaultDb, type DbClient } from "@/core/database/client";
import type { DbExecutor } from "@/core/database/types";
import { Provider } from "@/modules/provider/provider.entity";
import type {
	IProviderRepository,
	CreateProviderData,
	UpdateProviderData,
} from "@/modules/provider/provider.repository.interface";
import { TOKENS } from "@/core/di/tokens";

@injectable()
export class DrizzleProviderRepository implements IProviderRepository<DbExecutor> {
	constructor(@inject(TOKENS.DbClient) private readonly defaultDb?: DbClient) {}

	private getDb(executor?: DbExecutor): DbExecutor {
		return executor ?? this.defaultDb ?? getDefaultDb();
	}

	public async findById(id: string, executor?: DbExecutor): Promise<Provider | null> {
		const db = this.getDb(executor);
		const [row] = await db.select().from(providers).where(eq(providers.id, id)).limit(1);

		if (!row) {
			return null;
		}

		return this.mapToEntity(row);
	}

	public async findBySlug(slug: ProviderSlug | string, executor?: DbExecutor): Promise<Provider | null> {
		const db = this.getDb(executor);
		const [row] = await db
			.select()
			.from(providers)
			.where(eq(providers.slug, slug as ProviderSlug))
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

---

### Step 6: Provider Client Contract & ProdSeller HTTP Adapter

#### Client Interface (`src/modules/provider/provider.client.interface.ts`)
```typescript
import type { UsdAmount } from "@/core/shared/money.vo";

/**
 * Common contract for external wholesale digital goods provider clients.
 */
export interface ProviderClient {
	/**
	 * Fetches the provider's current account balance in USD / USDT.
	 */
	getBalance(): Promise<UsdAmount>;
}
```

#### ProdSeller HTTP Client Adapter (`src/modules/provider/clients/prodseller.client.ts`)
```typescript
import { UsdAmount } from "@/core/shared/money.vo";
import type { ProviderClient } from "@/modules/provider/provider.client.interface";
import {
	ProviderAuthError,
	ProviderRateLimitError,
	ProviderServerError,
	ProviderNetworkError,
	ProviderBadResponseError,
	ProviderError,
} from "@/modules/provider/provider.errors";

export interface ProdSellerClientConfig {
	apiKey: string;
	baseUrl?: string;
	timeoutMs?: number;
}

export class ProdSellerClient implements ProviderClient {
	private readonly apiKey: string;
	private readonly baseUrl: string;
	private readonly timeoutMs: number;
	private readonly fetchFn: typeof fetch;

	constructor(config: ProdSellerClientConfig, fetchFn?: typeof fetch) {
		if (!config.apiKey || config.apiKey.trim() === "") {
			throw new ProviderAuthError("ProdSeller API key is required.");
		}
		this.apiKey = config.apiKey.trim();
		this.baseUrl = (config.baseUrl || "https://prodseller.com/v1").trim().replace(/\/+$/, "");
		this.timeoutMs = config.timeoutMs ?? 10000;
		this.fetchFn = fetchFn ?? globalThis.fetch;
	}

	/**
	 * Fetches the current live balance in USD/USDT from ProdSeller (GET /balance).
	 */
	public async getBalance(): Promise<UsdAmount> {
		const url = `${this.baseUrl}/balance`;
		const response = await this.request(url, {
			method: "GET",
		});

		const data = await this.parseJsonSafe(response);

		// Handle variations: { balance: 100.5 }, { data: { balance: 100.5 } }, { result: { balance: 100.5 } }
		const targetObj = data?.data ?? data?.result ?? data;
		const rawBalance = targetObj?.balance ?? targetObj?.credit ?? targetObj?.amount;

		if (rawBalance === undefined || rawBalance === null || rawBalance === "") {
			throw new ProviderBadResponseError(
				`ProdSeller balance response missing valid 'balance' field: ${JSON.stringify(data)}`,
			);
		}

		try {
			return new UsdAmount(rawBalance);
		} catch (error) {
			throw new ProviderBadResponseError(
				`ProdSeller balance response has invalid numeric value '${rawBalance}': ${JSON.stringify(data)}`,
			);
		}
	}

	private async request(url: string, init?: RequestInit): Promise<Response> {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), this.timeoutMs);

		try {
			const headers = new Headers(init?.headers);
			headers.set("X-API-Key", this.apiKey);
			headers.set("Accept", "application/json");

			const response = await this.fetchFn(url, {
				...init,
				headers,
				signal: controller.signal,
			});

			if (!response.ok) {
				await this.handleHttpError(response);
			}

			return response;
		} catch (error) {
			if (error instanceof ProviderError) {
				throw error;
			}
			if (error instanceof Error && (error.name === "AbortError" || error.message.includes("aborted"))) {
				throw new ProviderNetworkError(`ProdSeller request timed out after ${this.timeoutMs}ms.`, {
					cause: error,
				});
			}
			throw new ProviderNetworkError("ProdSeller network connection failed.", { cause: error });
		} finally {
			clearTimeout(timer);
		}
	}

	private async handleHttpError(response: Response): Promise<never> {
		const status = response.status;
		let bodyText = "";
		try {
			bodyText = await response.text();
		} catch {
			// Ignore read error
		}

		if (status === 401 || status === 403) {
			throw new ProviderAuthError(`ProdSeller API authentication failed (${status}): ${bodyText || "Unauthorized"}`);
		}

		if (status === 429) {
			throw new ProviderRateLimitError(`ProdSeller API rate limit exceeded (429): ${bodyText || "Too Many Requests"}`);
		}

		if (status >= 500) {
			throw new ProviderServerError(`ProdSeller API server error (${status}): ${bodyText || "Internal Server Error"}`, status);
		}

		throw new ProviderError(`ProdSeller API request failed with status ${status}: ${bodyText || "Bad Request"}`);
	}

	private async parseJsonSafe(response: Response): Promise<any> {
		try {
			return await response.json();
		} catch (error) {
			throw new ProviderBadResponseError("ProdSeller API returned invalid JSON response.");
		}
	}
}
```

---

### Step 7: Provider Service (`src/modules/provider/provider.service.ts`)
**Context & Purpose:** Encrypts API keys before saving, decrypts them safely on demand, and resolves client adapters.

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
import { ProdSellerClient } from "@/modules/provider/clients/prodseller.client";
import type { UsdAmount } from "@/core/shared/money.vo";
import {
	DuplicateProviderSlugError,
	ProviderCryptoError,
	ProviderNotFoundError,
	ProviderError,
} from "@/modules/provider/provider.errors";

export interface RegisterProviderDto {
	slug: ProviderSlug;
	name: string;
	apiKey: string;
	baseUrl: string;
	defaultMarginPct: number | string | Decimal;
	balanceThresholdUsd: number | string | Decimal;
	rateLimitRpm?: number;
	isEnabled?: boolean;
}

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

export type ProviderClientFactory = (provider: Provider, decryptedApiKey: string) => ProviderClient;

@injectable()
export class ProviderService {
	private clientFactory?: ProviderClientFactory | undefined;

	constructor(
		@inject(TOKENS.DbClient) private readonly db: DbClient,
		@inject(TOKENS.ProviderRepository)
		private readonly providerRepo: IProviderRepository<DbExecutor>,
		@inject(TOKENS.CredentialCryptoService)
		private readonly cryptoService?: ICredentialCryptoService,
	) {}

	/**
	 * Allows overriding the client factory (e.g. for testing with mock clients or mock fetch).
	 */
	public setClientFactory(factory: ProviderClientFactory): void {
		this.clientFactory = factory;
	}

	/**
	 * Registers a new external digital goods provider with encrypted API key at rest.
	 */
	public async registerProvider(dto: RegisterProviderDto, executor?: DbExecutor): Promise<Provider> {
		const existing = await this.providerRepo.findBySlug(dto.slug, executor);
		if (existing) {
			throw new DuplicateProviderSlugError(dto.slug);
		}

		const encryptedApiKey = this.encryptApiKey(dto.apiKey);

		const marginPctStr = new Decimal(dto.defaultMarginPct).toFixed(2);
		const thresholdStr = new Decimal(dto.balanceThresholdUsd).toFixed(2);

		return this.providerRepo.insert(
			{
				slug: dto.slug,
				name: dto.name,
				encryptedApiKey,
				baseUrl: dto.baseUrl.trim().replace(/\/+$/, ""),
				defaultMarginPct: marginPctStr,
				balanceThresholdUsd: thresholdStr,
				rateLimitRpm: dto.rateLimitRpm ?? 60,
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

		let payload: EncryptedCredential;
		try {
			payload = JSON.parse(provider.encryptedApiKey) as EncryptedCredential;
		} catch (error) {
			throw new ProviderCryptoError("Provider API key ciphertext is malformed JSON.", { cause: error });
		}

		if (!payload || !payload.ciphertext || !payload.iv || !payload.tag) {
			throw new ProviderCryptoError("Provider encrypted API key missing required fields (ciphertext, iv, tag).");
		}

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

	public async updateProvider(id: string, dto: UpdateProviderDto, executor?: DbExecutor): Promise<Provider> {
		const existing = await this.providerRepo.findById(id, executor);
		if (!existing) {
			throw new ProviderNotFoundError(id);
		}

		const updateData: Parameters<typeof this.providerRepo.update>[1] = {};

		if (dto.name !== undefined) updateData.name = dto.name;
		if (dto.baseUrl !== undefined) updateData.baseUrl = dto.baseUrl.trim().replace(/\/+$/, "");
		if (dto.defaultMarginPct !== undefined) {
			updateData.defaultMarginPct = new Decimal(dto.defaultMarginPct).toFixed(2);
		}
		if (dto.balanceThresholdUsd !== undefined) {
			updateData.balanceThresholdUsd = new Decimal(dto.balanceThresholdUsd).toFixed(2);
		}
		if (dto.rateLimitRpm !== undefined) updateData.rateLimitRpm = dto.rateLimitRpm;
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
	 * Resolves a ProviderClient adapter instance for the given provider slug.
	 */
	public async getClient(slug: ProviderSlug | string, executor?: DbExecutor): Promise<ProviderClient> {
		const provider = await this.getBySlugOrThrow(slug, executor);
		const decryptedKey = this.getDecryptedApiKey(provider);

		if (this.clientFactory) {
			return this.clientFactory(provider, decryptedKey);
		}

		switch (provider.slug) {
			case "PRODSELLER":
				return new ProdSellerClient({
					apiKey: decryptedKey,
					baseUrl: provider.baseUrl,
				});
			default:
				throw new ProviderError(`No client implementation available for provider '${provider.slug}'.`);
		}
	}

	/**
	 * Retrieves operational overview and live balance for a single provider.
	 */
	public async getProviderOverview(slug: ProviderSlug | string, executor?: DbExecutor): Promise<ProviderOverview> {
		const provider = await this.getBySlugOrThrow(slug, executor);
		try {
			const client = await this.getClient(provider.slug, executor);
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

	/**
	 * Retrieves operational overview and live balance across all registered providers.
	 */
	public async getProvidersOverview(executor?: DbExecutor): Promise<ProviderOverview[]> {
		const allProviders = await this.listAll(executor);
		return Promise.all(
			allProviders.map(async (provider) => {
				if (!provider.isEnabled) {
					return {
						provider,
					};
				}
				try {
					const client = await this.getClient(provider.slug, executor);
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
			}),
		);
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
}
```

---

### Step 8: Module Registration & DI Container

#### Provider Module (`src/modules/provider/provider.module.ts`)
```typescript
import type { DependencyContainer } from "tsyringe";
import { TOKENS } from "@/core/di/tokens";
import { DrizzleProviderRepository } from "./provider.repository";
import { ProviderService } from "./provider.service";

export function registerProviderModule(container: DependencyContainer): void {
	container.register(TOKENS.ProviderRepository, {
		useClass: DrizzleProviderRepository,
	});
	container.register(TOKENS.ProviderService, {
		useClass: ProviderService,
	});
}
```

#### Public Module Barrel (`src/modules/provider/index.ts`)
```typescript
export * from "./provider.schema";
export * from "./provider.entity";
export * from "./provider.errors";
export * from "./provider.repository.interface";
export * from "./provider.repository";
export * from "./provider.service";
export * from "./provider.client.interface";
export * from "./provider.module";
export * from "./clients/prodseller.client";
```

#### DI Tokens (`src/core/di/tokens.ts`)
Register `ProviderRepository` and `ProviderService`:
```typescript
	ProviderRepository: Symbol("ProviderRepository"),
	ProviderService: Symbol("ProviderService"),
```

#### DI Container (`src/core/di/container.ts`)
Call `registerProviderModule(targetContainer)` during container bootstrap.

---

### Step 9: Database Seeding (`src/core/database/seed.ts`)
**Context & Purpose:** Automatically seeds `PRODSELLER` with an encrypted dummy API key during local development or testing.

```typescript
// 11. Seed ProdSeller Provider
const cryptoKey =
	process.env.CREDENTIALS_ENCRYPTION_KEY ||
	"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
let encryptedApiKey = "";
try {
	const cryptoService = new CredentialCryptoService(cryptoKey);
	encryptedApiKey = JSON.stringify(cryptoService.encrypt("psk_demo_seed_key_prodseller"));
} catch {
	encryptedApiKey = JSON.stringify({
		ciphertext: "00".repeat(32),
		iv: "00".repeat(12),
		tag: "00".repeat(16),
	});
}

await db
	.insert(schema.providers)
	.values({
		slug: "PRODSELLER",
		name: "ProdSeller Wholesale",
		encryptedApiKey,
		baseUrl: "https://prodseller.com/v1",
		defaultMarginPct: "20.00",
		balanceThresholdUsd: "50.00",
		rateLimitRpm: 60,
		isEnabled: true,
	})
	.onConflictDoNothing();
```

---

### Step 10: Admin Telegram Commands & Keyboards

#### Inline Keyboard (`src/bot/admin/keyboards/provider.keyboards.ts`)
```typescript
import { InlineKeyboard } from "grammy";

export function getProvidersKeyboard(): InlineKeyboard {
	return new InlineKeyboard().text("🔄 به‌روزرسانی موجودی", "providers:refresh");
}
```

#### Providers Handler (`src/bot/admin/handlers/providers.handler.ts`)
```typescript
import type { Context } from "grammy";
import type { ProviderService, ProviderOverview } from "@/modules/provider/provider.service";
import { isAdmin } from "@/bot/middleware/admin.middleware";
import { escapeMarkdown } from "@/core/shared/telegram.utils";
import { getProvidersKeyboard } from "@/bot/admin/keyboards/provider.keyboards";

export interface ProvidersHandlerOptions {
	adminIds?: string | Set<bigint> | undefined;
}

/**
 * Formats a list of provider overviews and balances into an informative Telegram message.
 */
export function formatProviderOverviewMessage(overviews: ProviderOverview[]): string {
	if (overviews.length === 0) {
		return "🔌 هیچ ارائه‌دهنده‌ای (Provider) در سیستم ثبت نشده است.";
	}

	let message = "🔌 *وضعیت و موجودی ارائه‌دهندگان کالا*\n\n";

	for (const item of overviews) {
		const { provider, balance, isLow, error } = item;
		const statusIcon = provider.isEnabled ? "✅" : "⏸️";
		const statusText = provider.isEnabled ? "فعال" : "غیرفعال";

		message += `🏢 *${escapeMarkdown(provider.name)}* (\`${provider.slug}\`)\n`;
		message += `• وضعیت: ${statusIcon} ${statusText}\n`;
		message += `• آدرس وب‌سرویس: \`${escapeMarkdown(provider.baseUrl)}\`\n`;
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
 * Handles the /providers and /provider_balance Admin commands.
 */
export async function handleProvidersCommand(
	ctx: Context,
	providerService: ProviderService,
	options?: ProvidersHandlerOptions,
): Promise<void> {
	const senderId = ctx.from?.id;

	if (!isAdmin(senderId, options?.adminIds)) {
		await ctx.reply("⛔ دسترسی غیرمجاز. این دستور فقط برای مدیران سیستم قابل استفاده است.");
		return;
	}

	const overviews = await providerService.getProvidersOverview();
	const messageText = formatProviderOverviewMessage(overviews);
	const keyboard = getProvidersKeyboard();

	try {
		await ctx.reply(messageText, {
			parse_mode: "Markdown",
			reply_markup: keyboard,
		});
	} catch (replyErr: any) {
		if (replyErr?.message?.includes("can't parse entities")) {
			await ctx.reply(messageText.replace(/[*_`\\]/g, ""), {
				reply_markup: keyboard,
			});
		} else {
			throw replyErr;
		}
	}
}

/**
 * Handles the inline refresh callback 'providers:refresh'.
 */
export async function handleProvidersRefreshCallback(
	ctx: Context,
	providerService: ProviderService,
	options?: ProvidersHandlerOptions,
): Promise<void> {
	const senderId = ctx.from?.id;

	if (!isAdmin(senderId, options?.adminIds)) {
		await ctx.answerCallbackQuery({
			text: "⛔ دسترسی غیرمجاز.",
			show_alert: true,
		});
		return;
	}

	const overviews = await providerService.getProvidersOverview();
	const messageText = formatProviderOverviewMessage(overviews);
	const keyboard = getProvidersKeyboard();

	try {
		await ctx.editMessageText(messageText, {
			parse_mode: "Markdown",
			reply_markup: keyboard,
		});
	} catch {
		// If message is identical or edit fails, do nothing
	}

	await ctx.answerCallbackQuery({
		text: "موجودی ارائه‌دهندگان به‌روزرسانی شد.",
	});
}
```

#### Admin Composer Wiring (`src/bot/admin/admin.composer.ts`)
Add route mounting to `createAdminComposer`:
```typescript
	composer.command(["providers", "provider_balance"], async (ctx) => {
		if (providerService) {
			await handleProvidersCommand(ctx, providerService, {
				adminIds: options?.adminIds,
			});
		}
	});

	composer.callbackQuery("providers:refresh", adminAuth, async (ctx) => {
		if (providerService) {
			await handleProvidersRefreshCallback(ctx, providerService, {
				adminIds: options?.adminIds,
			});
		}
	});
```

---

## 5. Verification & Testing (TDD Walkthrough)

### Seam & Test Strategy
We test at three distinct architectural seams:
1. **HTTP Adapter Seam** (`ProdSellerClient`): Uses an injected `mockFetch` to assert that outbound headers (`X-API-Key`, `Accept`), endpoint URLs (`https://prodseller.com/v1/balance`), status mappings (401, 429, 500, network timeout), and response encodings (`UsdAmount`) function without reaching out to the live internet.
2. **Domain Service & Encryption Seam** (`ProviderService`): Uses the real PostgreSQL test database and real AES-256-GCM cipher to assert round-trip encryption, tampered ciphertext detection, and duplicate slug rejection.
3. **Presentation & Route Seam** (`/providers` & `/provider_balance`): Simulates incoming Telegram command updates and callback queries against the grammY bot, testing authorization gating, low-balance alert formatting, and UI refreshes.

### How to Verify Locally
Run the targeted unit and integration test suites:

```bash
# 1. Verify schema migrations
npx vitest run tests/core/database/migrations.test.ts

# 2. Verify ProdSeller HTTP client adapter
npx vitest run tests/modules/provider/prodseller.client.test.ts

# 3. Verify ProviderService and AES-256-GCM encrypted persistence
npx vitest run tests/modules/provider/provider.service.test.ts

# 4. Verify Admin Telegram commands and alerting
npx vitest run tests/bot/admin/providers.test.ts

# 5. Run full type check across the repository
npm run typecheck

# 6. Run the complete test suite
npm run test
```

### Acceptance Checklist
- [x] Database schema includes the `providers` table and migrations apply cleanly.
- [x] Provider API keys are stored encrypted at rest with AES-256-GCM and decrypted seamlessly when making outbound requests.
- [x] Missing or corrupted encryption key/ciphertext fails safely with domain error (`ProviderCryptoError`).
- [x] `ProdSellerClient` fetches current balance from mock API, correctly handling network timeouts, invalid keys, and rate limits.
- [x] Admin running `/providers` or `/provider_balance` receives an overview of registered providers and live ProdSeller balance.
- [x] An alert warning is shown if the live balance is below `balanceThresholdUsd`.
- [x] All automated tests pass with comprehensive unit and integration coverage.
