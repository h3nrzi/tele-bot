# Chapter 02: PixVerify Client Adapter & Multi-Provider Balance Inspection

## 1. The Goal & Big Picture

### What we are building
In Chapter 01, we built the `providers` PostgreSQL table, AES-256-GCM credential encryption, and our first wholesale adapter (`ProdSellerClient`), hardcoding a `switch` statement inside `ProviderService` to instantiate it. In this chapter, we generalize that foundation into a true multi-provider architecture by delivering four capabilities:

1. **Shared Provider HTTP Transport (`ProviderHttpClient`)**: Extracts `X-API-Key` header injection, `AbortController` timeouts, HTTP status error mapping (`401`/`403`, `429`, `5xx`, unhandled `4xx`), safe JSON parsing, and USD balance extraction out of `ProdSellerClient` so every adapter shares the exact same resilient transport mechanics.
2. **The `PixVerifyClient` Adapter**: Implements the `ProviderClient` contract for **PixVerify** (`https://pixverify.shop/api/v1` by default), querying `GET /profile` to retrieve live USD/credit balances while supporting custom base URLs and resilient payload shapes.
3. **Dynamic `ProviderRegistry` & DI Wiring**: Replaces the hardcoded `switch (provider.slug)` in `ProviderService` with a central `ProviderRegistry` keyed by normalized Provider slug (`PRODSELLER`, `PIXVERIFY`), wired cleanly into `tsyringe` (`TOKENS.ProviderRegistry`).
4. **Concurrent Multi-Provider Balance Inspection**: Updates `ProviderService` and seeds `PIXVERIFY` alongside `PRODSELLER` so Admin commands (`/providers`, `/provider_balance`, and `providers:refresh`) query all enabled providers concurrently, skip disabled providers, isolate individual supplier errors, and highlight low-balance warnings per provider.

### Where it fits
This slice turns our single-supplier prototype into an extensible multi-adapter seam. Future chapters (`03` through `12`) will add `fetchCatalog()`, `purchase()`, and `checkOrderStatus()` onto `ProviderClient` and register additional parsers without ever branching inside `ProviderService`.

```mermaid
sequenceDiagram
    autonumber
    actor Admin as System Admin
    participant Bot as Admin Composer (/providers, /provider_balance)
    participant Svc as ProviderService
    participant Reg as ProviderRegistry
    participant Repo as ProviderRepository (PostgreSQL)
    participant Prod as ProdSellerClient
    participant Pix as PixVerifyClient

    Admin->>Bot: /providers or /provider_balance
    Bot->>Svc: getProvidersOverview()
    Svc->>Repo: listAll()
    Repo-->>Svc: [PRODSELLER (enabled), PIXVERIFY (enabled)]
    par Concurrent balance inspection via Promise.all
        Svc->>Reg: resolve("PRODSELLER", { apiKey, baseUrl })
        Reg-->>Svc: ProdSellerClient
        Svc->>Prod: getBalance() [GET /balance]
        Prod-->>Svc: UsdAmount(150.75)
    and
        Svc->>Reg: resolve("PIXVERIFY", { apiKey, baseUrl })
        Reg-->>Svc: PixVerifyClient
        Svc->>Pix: getBalance() [GET /profile]
        Pix-->>Svc: UsdAmount(12.50)
    end
    Svc-->>Bot: ProviderOverview[] (PIXVERIFY flagged isLow: true)
    Bot-->>Admin: Telegram Card listing both providers & low-balance warning
```

### Prerequisites
This chapter builds directly on Chapter 01 (`01-provider-data-model-and-prodseller-client.md`) and expects:
- **`providers` schema & `Provider` entity** (`src/modules/provider/provider.schema.ts`, `src/modules/provider/provider.entity.ts`): Already defines `providerSlugEnum` (`"PRODSELLER"`, `"PIXVERIFY"`), `isBalanceLow()`, and `hasSufficientBalance()`.
- **`ProviderError` hierarchy** (`src/modules/provider/provider.errors.ts`): `ProviderError`, `ProviderAuthError`, `ProviderRateLimitError`, `ProviderServerError`, `ProviderNetworkError`, and `ProviderBadResponseError`.
- **`CredentialCryptoService`** (`src/core/crypto/credential-crypto.service.ts`) and **`UsdAmount`** (`src/core/shared/money.vo.ts`).

---

## 2. Architectural Deep Dive (The "Why")

### One Adapter Is Hypothetical; Two Adapters Make the Seam Real
In Chapter 01, `ProdSellerClient` owned its own `fetch` wrapper, `AbortController` timer, status classifier, and JSON parser. With only one adapter, keeping those 90 lines inside `ProdSellerClient` avoided premature abstraction.

The moment `PixVerifyClient` arrives, copy-pasting those mechanics would introduce **Duplicated Code** across every new supplier adapter. By extracting `ProviderHttpClient` (`src/modules/provider/clients/provider-http.ts`), we gain **locality** and **leverage**:
- **Locality**: Timeout bugs, `401`/`403` classification, or balance extraction edge cases are fixed once in `ProviderHttpClient` and immediately benefit both `ProdSellerClient` and `PixVerifyClient`.
- **Shallow adapter wrappers become deep modules**: `ProdSellerClient` (`GET /balance`) and `PixVerifyClient` (`GET /profile`) stay ~29 lines each, expressing only what differs between suppliers (their endpoint path, provider name for error context, and default base URL), while inheriting deep transport resilience from `ProviderHttpClient`.

### Replacing the `switch` Statement with `ProviderRegistry`
Hardcoding `switch (provider.slug)` inside `ProviderService.getClient()` created **Divergent Change**: adding or mocking an adapter forced edits to `ProviderService` itself. Introducing `ProviderRegistry` separates **credential/persistence orchestration** (`ProviderService`) from **adapter instantiation** (`ProviderRegistry`):
- `ProviderRegistry` normalizes slugs (`slug.trim().toUpperCase()`), pre-registers `"PRODSELLER"` and `"PIXVERIFY"` in its constructor, and exposes `resolve(slug, config)` plus `register(slug, factory)`.
- **Why `ProviderRegistry` has no `@injectable()` decorator**: In this TypeScript project (`emitDecoratorMetadata: true`), decorating a class with `@injectable()` forces `tsyringe` to load `reflect-metadata` whenever the module is imported—even in isolated unit tests that never touch the DI container. By keeping `ProviderRegistry` plain TypeScript and registering it in `provider.module.ts` via `{ useValue: new ProviderRegistry() }` and `{ useToken: TOKENS.ProviderRegistry }`, the registry stays completely framework-agnostic while remaining singleton-scoped per DI container.

### Eliminating Redundant DB Lookups Inside Concurrent Queries
In Chapter 01, `ProviderService.getProvidersOverview()` loaded all rows via `this.listAll(executor)` and then called `this.getClient(provider.slug, executor)` inside `allProviders.map(...)`, which re-queried PostgreSQL via `getBySlugOrThrow` once per provider!

Extracting `buildClientForProvider(provider)` and `fetchOverviewForProvider(provider)` inside `ProviderService` eliminates both that N+1 database lookup and the duplicated `try/catch` block shared with `getProviderOverview()`. Inside `Promise.all`, enabled providers immediately decrypt their keys and dispatch outbound HTTP requests concurrently, while disabled providers (`!provider.isEnabled`) resolve immediately with no outbound HTTP call.

### Lessons from Code Review & Edge Cases
Two-axis code review (**Standards** and **Spec**) caught four concrete traps during implementation:

1. **Balance Field Shadowing in Nested `/profile` Payloads**:
   An early draft of `extractUsdBalance()` resolved `targetObj = asRecord(envelope?.profile ?? envelope?.user ?? envelope)`. If PixVerify returns `{ profile: { email: "reseller@example.com" }, balance: 84.5 }`—a nested `profile` object that lacks `balance`, alongside a top-level `balance`—the nested `profile` object shadowed the outer `balance` and threw `ProviderBadResponseError`! Searching an ordered candidate list `[envelope, asRecord(envelope?.profile), asRecord(envelope?.user), root]` via `findRawBalance()` ensures top-level `balance`, nested `data.balance`, and nested `profile.credit` all resolve reliably without shadowing.
2. **Whitespace-Only `baseUrl` Fallback**:
   Using `(config.baseUrl || config.defaultBaseUrl).trim()` silently turned `baseUrl: "   "` into `""`, causing `requestJson("/profile")` to fetch `"/profile"` instead of `"https://pixverify.shop/api/v1/profile"`. Trimming `config.baseUrl?.trim()` *before* applying `|| config.defaultBaseUrl` guarantees whitespace-only URLs safely fall back to the default base URL.
3. **Markdown Parse Fallback Duplication in Admin Handler**:
   `handleProvidersCommand` and `handleProvidersRefreshCallback` both needed fallback plain-text sending if Telegram rejected Markdown (`"can't parse entities"`). Extracting a single `withMarkdownFallback()` helper inside `providers.handler.ts` removes the duplicated `try/catch` branch while keeping refresh callback suppression of `"message is not modified"` intact.
4. **Required Config at `ProviderRegistry.resolve()`**:
   Making `config` optional with a fallback `{ apiKey: "" }` was flagged as **Speculative Generality** because real adapters immediately reject empty keys with `ProviderAuthError`. Requiring `config: ProviderRegistryClientConfig` on `resolve(slug, config)` keeps the registry interface honest at compile time.

---

## 3. File Map (Build Order)

Every source, configuration, and test file created or modified in this chapter (`git diff 71d63ab...HEAD`):

1. **Interfaces & Shared HTTP Transport**
   - [ ] `src/modules/provider/provider.client.interface.ts` — Define shared `ProviderClientConfig` contract.
   - [ ] `src/modules/provider/clients/provider-http.ts` — Shared `ProviderHttpClient` transport, timeout, error mapping, and balance extraction.
2. **Provider Adapters**
   - [ ] `src/modules/provider/clients/prodseller.client.ts` — Refactor `ProdSellerClient` to delegate HTTP mechanics to `ProviderHttpClient`.
   - [ ] `src/modules/provider/clients/pixverify.client.ts` — Implement `PixVerifyClient` (`GET /profile`) against `ProviderHttpClient`.
3. **Registry, Service & DI Wiring**
   - [ ] `src/modules/provider/provider.registry.ts` — Central `ProviderRegistry` mapping normalized slugs (`PRODSELLER`, `PIXVERIFY`) to client factories.
   - [ ] `src/modules/provider/provider.service.ts` — Inject `ProviderRegistry`, remove `switch`, extract `buildClientForProvider` & `fetchOverviewForProvider`.
   - [ ] `src/core/di/tokens.ts` — Add `TOKENS.ProviderRegistry`.
   - [ ] `src/modules/provider/provider.module.ts` — Register `ProviderRegistry` singleton and token alias in DI container.
   - [ ] `src/modules/provider/index.ts` — Export `ProviderRegistry` and `PixVerifyClient` from the module barrel.
   - [ ] `src/core/di/container.ts` — Support optional `providerRegistry` override in `AppContainerOptions`.
4. **Database Seeding & Telegram Admin Presentation**
   - [ ] `src/core/database/seed.ts` — Seed `PIXVERIFY` alongside `PRODSELLER` with encrypted API keys.
   - [ ] `src/bot/admin/handlers/providers.handler.ts` — Extract `withMarkdownFallback()` helper shared by `/providers`, `/provider_balance`, and `providers:refresh`.
5. **Automated Tests & Ticket Tracking**
   - [ ] `tests/modules/provider/pixverify.client.test.ts` — Unit tests for `PixVerifyClient` (`GET /profile`, headers, custom URL, whitespace fallback, non-shadowing payloads, 401/403/429/500/4xx/network/malformed JSON errors).
   - [ ] `tests/modules/provider/provider.registry.test.ts` — Unit tests for `ProviderRegistry` defaults, case-insensitive resolution, `createEmpty()`, custom registration, and error cases.
   - [ ] `tests/core/di/container.test.ts` — Verify `TOKENS.ProviderRegistry` resolution in DI container.
   - [ ] `tests/modules/provider/provider.service.test.ts` — Integration tests for `PIXVERIFY` encrypted storage, `ProviderRegistry` resolution, concurrent `getProvidersOverview()`, disabled-provider skipping, and error isolation.
   - [ ] `tests/core/database/seed-clean.test.ts` — Assert both `PRODSELLER` and `PIXVERIFY` are seeded with encrypted API keys.
   - [ ] `tests/bot/admin/providers.test.ts` — End-to-end Telegram command tests for multi-provider `/providers`, `/provider_balance`, per-provider low-balance alerts, disabled-provider skipping, partial failure isolation, and `providers:refresh`.
   - [ ] `.scratch/10-multi-provider-reseller-engine/issues/02-pixverify-client-and-multi-provider-balance.md` — Ticket status marked `complete` with acceptance boxes checked.

---

## 4. Step-by-Step Implementation

### Step 1: Shared Client Config Contract (`src/modules/provider/provider.client.interface.ts`)
**Context & Purpose:** Unifies the configuration object accepted by all `ProviderClient` implementations (`ProdSellerClient`, `PixVerifyClient`, and `ProviderRegistry`). Note the explicit `| undefined` on optional fields to satisfy TypeScript's `exactOptionalPropertyTypes: true`.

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
 * Common contract for external wholesale digital goods provider clients.
 */
export interface ProviderClient {
	/**
	 * Fetches the provider's current account balance in USD / USDT.
	 */
	getBalance(): Promise<UsdAmount>;
}
```

---

### Step 2: Shared HTTP Transport (`src/modules/provider/clients/provider-http.ts`)
**Context & Purpose:** Centralizes outbound authentication (`X-API-Key`), `AbortController` timeouts, HTTP status-to-domain error translation, safe JSON parsing, and non-shadowing USD balance extraction.

```typescript
import Decimal from "decimal.js";
import { UsdAmount } from "@/core/shared/money.vo";
import {
	ProviderAuthError,
	ProviderBadResponseError,
	ProviderError,
	ProviderNetworkError,
	ProviderRateLimitError,
	ProviderServerError,
} from "@/modules/provider/provider.errors";

export interface ProviderHttpConfig {
	providerName: string;
	apiKey: string;
	baseUrl?: string | undefined;
	defaultBaseUrl: string;
	timeoutMs?: number | undefined;
	fetchFn?: typeof fetch | undefined;
}

const BALANCE_KEYS = ["balance", "credit", "credits", "amount"] as const;

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function findRawBalance(candidates: Array<Record<string, unknown> | undefined>): unknown {
	for (const candidate of candidates) {
		if (!candidate) {
			continue;
		}
		for (const key of BALANCE_KEYS) {
			const val = candidate[key];
			if (val !== undefined && val !== null && val !== "") {
				return val;
			}
		}
	}
	return undefined;
}

/**
 * Shared HTTP transport and response normalization helper for provider adapters.
 * Centralizes X-API-Key authentication, AbortController timeouts, HTTP error mapping,
 * safe JSON parsing, and USD balance extraction.
 */
export class ProviderHttpClient {
	public readonly baseUrl: string;
	private readonly providerName: string;
	private readonly apiKey: string;
	private readonly timeoutMs: number;
	private readonly fetchFn: typeof fetch;

	constructor(config: ProviderHttpConfig) {
		this.providerName = config.providerName;
		if (!config.apiKey || config.apiKey.trim() === "") {
			throw new ProviderAuthError(`${this.providerName} API key is required.`);
		}
		this.apiKey = config.apiKey.trim();
		const trimmedBaseUrl = config.baseUrl?.trim();
		this.baseUrl = (trimmedBaseUrl || config.defaultBaseUrl).trim().replace(/\/+$/, "");
		this.timeoutMs = config.timeoutMs ?? 10000;
		this.fetchFn = config.fetchFn ?? globalThis.fetch;
	}

	/**
	 * Executes an authenticated JSON request against the provider API.
	 */
	public async requestJson<T = unknown>(path: string, init?: RequestInit): Promise<T> {
		const normalizedPath = path.startsWith("/") ? path : `/${path}`;
		const url = `${this.baseUrl}${normalizedPath}`;
		const response = await this.request(url, init);
		return this.parseJsonSafe<T>(response);
	}

	/**
	 * Extracts a numeric USD balance from common provider response payload shapes.
	 */
	public extractUsdBalance(data: unknown): UsdAmount {
		const root = asRecord(data);
		const envelope = asRecord(root?.data ?? root?.result ?? root) ?? root;
		const rawBalance = findRawBalance([envelope, asRecord(envelope?.profile), asRecord(envelope?.user), root]);

		if (rawBalance === undefined || (typeof rawBalance !== "number" && typeof rawBalance !== "string")) {
			throw new ProviderBadResponseError(
				`${this.providerName} balance response missing valid 'balance' field: ${JSON.stringify(data)}`,
			);
		}

		try {
			const parsed = new Decimal(rawBalance);
			if (!parsed.isFinite()) {
				throw new Error("Non-finite numeric value");
			}
			return new UsdAmount(parsed);
		} catch {
			throw new ProviderBadResponseError(
				`${this.providerName} balance response has invalid numeric value '${rawBalance}': ${JSON.stringify(data)}`,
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
				throw new ProviderNetworkError(`${this.providerName} request timed out after ${this.timeoutMs}ms.`, {
					cause: error,
				});
			}
			throw new ProviderNetworkError(`${this.providerName} network connection failed.`, { cause: error });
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
			throw new ProviderAuthError(
				`${this.providerName} API authentication failed (${status}): ${bodyText || "Unauthorized"}`,
			);
		}

		if (status === 429) {
			throw new ProviderRateLimitError(
				`${this.providerName} API rate limit exceeded (429): ${bodyText || "Too Many Requests"}`,
			);
		}

		if (status >= 500) {
			throw new ProviderServerError(
				`${this.providerName} API server error (${status}): ${bodyText || "Internal Server Error"}`,
				status,
			);
		}

		throw new ProviderError(
			`${this.providerName} API request failed with status ${status}: ${bodyText || "Bad Request"}`,
		);
	}

	private async parseJsonSafe<T>(response: Response): Promise<T> {
		try {
			return (await response.json()) as T;
		} catch {
			throw new ProviderBadResponseError(`${this.providerName} API returned invalid JSON response.`);
		}
	}
}
```

**Code Walkthrough:**
- **Lines 21–42 (`BALANCE_KEYS`, `findRawBalance`)**: Checks `balance`, `credit`, `credits`, and `amount` across an ordered list of candidate objects (`[envelope, envelope.profile, envelope.user, root]`). Note `val !== undefined && val !== null && val !== ""` treats `0` as a valid balance rather than missing!
- **Lines 62–63**: Trims `config.baseUrl?.trim()` first before falling back to `config.defaultBaseUrl`, then strips trailing slashes so paths always join cleanly.
- **Lines 93–97**: Parses via `Decimal` and explicitly checks `parsed.isFinite()` before creating `UsdAmount` (compliant with ADR-0004, avoiding JS floating-point math and rejecting `Infinity`).
- **Lines 106–137**: Uses `AbortController` + `try / finally { clearTimeout(timer); }` so timers never leak on fast responses or errors.

---

### Step 3: Refactor `ProdSellerClient` & Implement `PixVerifyClient`
**Context & Purpose:** Both adapters now delegate HTTP mechanics to `ProviderHttpClient`, keeping their code focused solely on supplier-specific base URLs and endpoint paths (`GET /balance` vs `GET /profile`).

#### `src/modules/provider/clients/prodseller.client.ts`
```typescript
import type { UsdAmount } from "@/core/shared/money.vo";
import type { ProviderClient, ProviderClientConfig } from "@/modules/provider/provider.client.interface";
import { ProviderHttpClient } from "@/modules/provider/clients/provider-http";

export type ProdSellerClientConfig = ProviderClientConfig;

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
}
```

#### `src/modules/provider/clients/pixverify.client.ts`
```typescript
import type { UsdAmount } from "@/core/shared/money.vo";
import type { ProviderClient, ProviderClientConfig } from "@/modules/provider/provider.client.interface";
import { ProviderHttpClient } from "@/modules/provider/clients/provider-http";

export type PixVerifyClientConfig = ProviderClientConfig;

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
}
```

---

### Step 4: Central `ProviderRegistry` (`src/modules/provider/provider.registry.ts`)
**Context & Purpose:** Maps Provider slugs (`PRODSELLER`, `PIXVERIFY`) to concrete `ProviderClient` factories, decoupling `ProviderService` from specific client classes.

```typescript
import type { ProviderClient, ProviderClientConfig } from "@/modules/provider/provider.client.interface";
import type { ProviderSlug } from "@/modules/provider/provider.schema";
import { ProviderError } from "@/modules/provider/provider.errors";
import { ProdSellerClient } from "@/modules/provider/clients/prodseller.client";
import { PixVerifyClient } from "@/modules/provider/clients/pixverify.client";

export interface ProviderRegistryClientConfig extends ProviderClientConfig {
	fetchFn?: typeof fetch | undefined;
}

export type ProviderClientCreator = (config: ProviderRegistryClientConfig) => ProviderClient;

/**
 * Central registry mapping Provider slugs (PRODSELLER, PIXVERIFY, ...) to ProviderClient adapters.
 */
export class ProviderRegistry {
	private readonly factories = new Map<string, ProviderClientCreator>();

	constructor() {
		this.registerDefaultClients();
	}

	/**
	 * Creates an unpopulated registry without pre-registered provider adapters (useful for isolated tests).
	 */
	public static createEmpty(): ProviderRegistry {
		const registry = new ProviderRegistry();
		registry.factories.clear();
		return registry;
	}

	/**
	 * Registers or replaces the client factory for a given Provider slug.
	 */
	public register(slug: ProviderSlug | string, factory: ProviderClientCreator): this {
		const key = this.normalizeSlug(slug);
		if (!key) {
			throw new ProviderError("Provider slug cannot be empty.");
		}
		this.factories.set(key, factory);
		return this;
	}

	/**
	 * Returns true if a client factory is registered for the given Provider slug.
	 */
	public has(slug: ProviderSlug | string): boolean {
		const key = this.normalizeSlug(slug);
		return key !== "" && this.factories.has(key);
	}

	/**
	 * Lists all currently registered Provider slugs.
	 */
	public getRegisteredSlugs(): string[] {
		return Array.from(this.factories.keys());
	}

	/**
	 * Resolves and instantiates a ProviderClient for the given Provider slug.
	 */
	public resolve(slug: ProviderSlug | string, config: ProviderRegistryClientConfig): ProviderClient {
		const key = this.normalizeSlug(slug);
		const factory = this.factories.get(key);
		if (!factory) {
			throw new ProviderError(`No client implementation available for provider '${slug}'.`);
		}
		return factory(config);
	}

	private normalizeSlug(slug: string): string {
		return slug.trim().toUpperCase();
	}

	private registerDefaultClients(): void {
		this.register("PRODSELLER", (config) => new ProdSellerClient(config, config.fetchFn));
		this.register("PIXVERIFY", (config) => new PixVerifyClient(config, config.fetchFn));
	}
}
```

**Code Walkthrough:**
- **Lines 19–21 & 75–78**: A newly constructed `ProviderRegistry()` comes pre-wired with `"PRODSELLER"` and `"PIXVERIFY"` so production and standard integration tests require zero boilerplate.
- **Lines 26–30 (`createEmpty()`)**: Lets unit tests verify unregistered-slug errors or register isolated mock clients without inheriting default adapters.
- **Lines 71–73 (`normalizeSlug`)**: Trims and upper-cases slugs so lookups like `"pixverify"` safely resolve `"PIXVERIFY"`.

---

### Step 5: Wire `ProviderRegistry` into `ProviderService` & DI Container

#### `src/modules/provider/provider.service.ts`
**Context & Purpose:** Injects `ProviderRegistry` via `@inject(TOKENS.ProviderRegistry)`, delegates client construction in `buildClientForProvider()`, and shares `fetchOverviewForProvider()` between single-provider and concurrent multi-provider overview methods.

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
	ProviderCryptoError,
	ProviderNotFoundError,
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
}
```

#### `src/core/di/tokens.ts`
Add `ProviderRegistry` under the repository/provider tokens:
```typescript
	ProviderRepository: Symbol("ProviderRepository"),
	ProviderRegistry: Symbol("ProviderRegistry"),
```

#### `src/modules/provider/provider.module.ts`
```typescript
import type { DependencyContainer } from "tsyringe";
import { TOKENS } from "@/core/di/tokens";
import { DrizzleProviderRepository } from "./provider.repository";
import { ProviderRegistry } from "./provider.registry";
import { ProviderService } from "./provider.service";

export function registerProviderModule(container: DependencyContainer): void {
	container.register(TOKENS.ProviderRepository, {
		useClass: DrizzleProviderRepository,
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
}
```

#### `src/modules/provider/index.ts`
```typescript
export * from "./provider.schema";
export * from "./provider.entity";
export * from "./provider.errors";
export * from "./provider.repository.interface";
export * from "./provider.repository";
export * from "./provider.service";
export * from "./provider.client.interface";
export * from "./provider.registry";
export * from "./provider.module";
export * from "./clients/prodseller.client";
export * from "./clients/pixverify.client";
```

#### `src/core/di/container.ts`
Allow an optional `providerRegistry` override in `AppContainerOptions` (consistent with `wallexClient` and `credentialCryptoService`):
```typescript
import type { ProviderRegistry } from "@/modules/provider/provider.registry";
```
```typescript
export interface AppContainerOptions {
	dbClient?: DbClient | undefined;
	databaseConnection?: DatabaseConnection | undefined;
	topUpLimits?: TopUpLimits | undefined;
	wallexClient?: WallexClient | undefined;
	wallexConfig?: WallexConfig | undefined;
	credentialCryptoService?: ICredentialCryptoService | undefined;
	providerRegistry?: ProviderRegistry | undefined;
	child?: boolean | undefined;
}
```
```typescript
	if (options?.providerRegistry) {
		targetContainer.register(TOKENS.ProviderRegistry, {
			useValue: options.providerRegistry,
		});
	}
```

---

### Step 6: Seed `PIXVERIFY` (`src/core/database/seed.ts`)
**Context & Purpose:** Seeds both `PRODSELLER` and `PIXVERIFY` using a single `encryptSeedKey()` helper and data array so development environments immediately support multi-provider balance inspection without duplicate encryption boilerplate.

```typescript
		// 11. Seed Providers (PRODSELLER & PIXVERIFY)
		const cryptoKey =
			process.env.CREDENTIALS_ENCRYPTION_KEY || "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

		const encryptSeedKey = (rawKey: string): string => {
			try {
				const cryptoService = new CredentialCryptoService(cryptoKey);
				return JSON.stringify(cryptoService.encrypt(rawKey));
			} catch {
				return JSON.stringify({
					ciphertext: "00".repeat(32),
					iv: "00".repeat(12),
					tag: "00".repeat(16),
				});
			}
		};

		const providerSeeds: schema.NewProviderSchema[] = [
			{
				slug: "PRODSELLER",
				name: "ProdSeller Wholesale",
				encryptedApiKey: encryptSeedKey("psk_demo_seed_key_prodseller"),
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
				rateLimitRpm: 60,
				isEnabled: true,
			},
			{
				slug: "PIXVERIFY",
				name: "PixVerify",
				encryptedApiKey: encryptSeedKey("pk_live_demo_seed_key_pixverify"),
				baseUrl: "https://pixverify.shop/api/v1",
				defaultMarginPct: "25.00",
				balanceThresholdUsd: "50.00",
				rateLimitRpm: 60,
				isEnabled: true,
			},
		];

		const providerRows = await db.insert(schema.providers).values(providerSeeds).onConflictDoNothing().returning();
```

---

### Step 7: Admin Telegram Handler (`src/bot/admin/handlers/providers.handler.ts`)
**Context & Purpose:** Renders the multi-provider balance card (listing every registered provider's status, live balance, and per-provider low-balance threshold alerts) and centralizes the `"can't parse entities"` Markdown fallback inside `withMarkdownFallback()`.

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

async function withMarkdownFallback(send: (parseMode: "Markdown" | undefined) => Promise<unknown>): Promise<void> {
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

	await withMarkdownFallback((parseMode) =>
		parseMode
			? ctx.reply(messageText, { parse_mode: parseMode, reply_markup: keyboard })
			: ctx.reply(messageText.replace(/[*_`\\]/g, ""), { reply_markup: keyboard }),
	);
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
		await withMarkdownFallback((parseMode) =>
			parseMode
				? ctx.editMessageText(messageText, { parse_mode: parseMode, reply_markup: keyboard })
				: ctx.editMessageText(messageText.replace(/[*_`\\]/g, ""), { reply_markup: keyboard }),
		);
	} catch {
		// Ignore identical message ("message is not modified") or transient edit failures
	}

	await ctx.answerCallbackQuery({
		text: "موجودی ارائه‌دهندگان به‌روزرسانی شد.",
	});
}
```

---

## 5. Verification & Testing (TDD Walkthrough)

### Seam & Test Strategy
We test at four external seams without mocking internal collaborators:
1. **PixVerify HTTP Adapter Seam (`PixVerifyClient`)**: Injects `mockFetch` into `new PixVerifyClient(...)` to assert `GET /profile`, `X-API-Key` header, custom/trailing-slash/whitespace `baseUrl` normalization, nested and non-shadowed balance extraction, and error translation (`401`, `403`, `429`, `500`, `400`, network drops, `AbortError` timeouts, and invalid JSON).
2. **Client Registry & DI Seam (`ProviderRegistry` & `createAppContainer`)**: Exercises dynamic resolution by slug (`PRODSELLER`, `PIXVERIFY`, case-insensitive normalization), `createEmpty()`, custom factory registration, empty-slug validation, and `TOKENS.ProviderRegistry` resolution in `tsyringe`.
3. **Domain Service & Persistence Seam (`ProviderService` + PostgreSQL)**: Persists `PIXVERIFY` with real AES-256-GCM encryption, verifies `getClient("PIXVERIFY")` returns `PixVerifyClient` via `ProviderRegistry`, proves `getProvidersOverview()` dispatches enabled provider balance checks concurrently (using deterministic Promise barriers), skips disabled providers, and isolates per-provider errors.
4. **Admin Telegram Command Seam (`/providers`, `/provider_balance`, `providers:refresh`)**: Drives the full grammY `Bot` update pipeline against real PostgreSQL and mocked `globalThis.fetch` endpoints for both `prodseller.com/v1/balance` and `pixverify.shop/api/v1/profile`, verifying multi-provider formatting, threshold warnings, disabled-provider skipping, partial failure resilience, and refresh edits.

### Verified Test Code

#### `tests/modules/provider/pixverify.client.test.ts`
```typescript
import { describe, it, expect, vi } from "vitest";
import { PixVerifyClient } from "@/modules/provider/clients/pixverify.client";
import {
	ProviderAuthError,
	ProviderRateLimitError,
	ProviderServerError,
	ProviderNetworkError,
	ProviderBadResponseError,
	ProviderError,
} from "@/modules/provider/provider.errors";
import { UsdAmount } from "@/core/shared/money.vo";

describe("PixVerifyClient (HTTP Adapter)", () => {
	const dummyApiKey = "pk_live_pixverify_test_12345";
	const dummyBaseUrl = "https://pixverify.shop/api/v1";

	describe("Slice 1: getBalance() Happy Path", () => {
		it("fetches balance from GET /profile with X-API-Key header and returns UsdAmount", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						id: "usr_123",
						email: "reseller@example.com",
						balance: 84.5,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey }, mockFetch);
			const balance = await client.getBalance();

			expect(mockFetch).toHaveBeenCalledTimes(1);
			const [url, init] = mockFetch.mock.calls[0]!;
			expect(url).toBe("https://pixverify.shop/api/v1/profile");
			expect(init?.method).toBe("GET");

			const headers = init?.headers as Headers;
			expect(headers.get("X-API-Key")).toBe(dummyApiKey);
			expect(headers.get("Accept")).toBe("application/json");

			expect(balance).toBeInstanceOf(UsdAmount);
			expect(balance.toFixed(2)).toBe("84.50");
		});

		it("supports custom baseUrl and normalizes trailing slashes", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ balance: "42.10" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);

			const client = new PixVerifyClient(
				{ apiKey: dummyApiKey, baseUrl: "https://sandbox.pixverify.shop/api/v1///" },
				mockFetch,
			);
			const balance = await client.getBalance();

			const [url] = mockFetch.mock.calls[0]!;
			expect(url).toBe("https://sandbox.pixverify.shop/api/v1/profile");
			expect(balance.toFixed(2)).toBe("42.10");
		});

		it("extracts balance from nested { data: { balance } }, { profile: { credit } }, or zero balance", async () => {
			const nestedFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						status: "ok",
						data: { balance: "199.95" },
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);
			const client1 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, nestedFetch);
			expect((await client1.getBalance()).toFixed(2)).toBe("199.95");

			const profileFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						profile: { credit: 0 },
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);
			const client2 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, profileFetch);
			expect((await client2.getBalance()).toFixed(2)).toBe("0.00");

			const nonShadowedFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						profile: { email: "reseller@example.com" },
						balance: 84.5,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);
			const client3 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, nonShadowedFetch);
			expect((await client3.getBalance()).toFixed(2)).toBe("84.50");
		});

		it("falls back to default baseUrl when baseUrl is whitespace-only", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ balance: 10 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: "   " }, mockFetch);
			await client.getBalance();

			const [url] = mockFetch.mock.calls[0]!;
			expect(url).toBe("https://pixverify.shop/api/v1/profile");
		});
	});

	describe("Slice 2: Error Handling & HTTP Status Mapping", () => {
		it("throws ProviderAuthError on missing or blank API key", () => {
			expect(() => new PixVerifyClient({ apiKey: "" })).toThrow(ProviderAuthError);
			expect(() => new PixVerifyClient({ apiKey: "   " })).toThrow(ProviderAuthError);
		});

		it("throws ProviderAuthError on HTTP 401 Unauthorized", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response("Invalid API Key", {
					status: 401,
					statusText: "Unauthorized",
				}),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			await expect(client.getBalance()).rejects.toThrow(ProviderAuthError);
		});

		it("throws ProviderAuthError on HTTP 403 Forbidden", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response("Forbidden", {
					status: 403,
					statusText: "Forbidden",
				}),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			await expect(client.getBalance()).rejects.toThrow(ProviderAuthError);
		});

		it("throws ProviderRateLimitError on HTTP 429 Too Many Requests", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response("Too many requests", {
					status: 429,
					statusText: "Too Many Requests",
				}),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			await expect(client.getBalance()).rejects.toThrow(ProviderRateLimitError);
		});

		it("throws ProviderServerError with statusCode on HTTP 500 / 502 / 503", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response("Internal Server Error", {
					status: 500,
					statusText: "Internal Server Error",
				}),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			await expect(client.getBalance()).rejects.toMatchObject({
				name: "ProviderServerError",
				code: "PROVIDER_SERVER_ERROR",
				statusCode: 500,
			});
		});

		it("throws ProviderError on unhandled 4xx client errors (e.g. 400 Bad Request)", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response("Bad Request", {
					status: 400,
					statusText: "Bad Request",
				}),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			await expect(client.getBalance()).rejects.toThrow(ProviderError);
		});

		it("throws ProviderNetworkError when fetch fails or times out", async () => {
			const networkFetch = vi.fn().mockRejectedValue(new TypeError("fetch failed: ECONNRESET"));
			const client1 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, networkFetch);
			await expect(client1.getBalance()).rejects.toThrow(ProviderNetworkError);

			const abortError = new Error("The operation was aborted");
			abortError.name = "AbortError";
			const timeoutFetch = vi.fn().mockRejectedValue(abortError);
			const client2 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl, timeoutMs: 50 }, timeoutFetch);
			await expect(client2.getBalance()).rejects.toThrow(ProviderNetworkError);
		});

		it("throws ProviderBadResponseError on malformed JSON, missing balance, or non-numeric value", async () => {
			const badJsonFetch = vi.fn().mockResolvedValue(new Response("<html>502</html>", { status: 200 }));
			const client1 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, badJsonFetch);
			await expect(client1.getBalance()).rejects.toThrow(ProviderBadResponseError);

			const missingFieldFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ email: "reseller@example.com" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
			const client2 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, missingFieldFetch);
			await expect(client2.getBalance()).rejects.toThrow(ProviderBadResponseError);

			const badNumberFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ balance: "NaN-value" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
			const client3 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, badNumberFetch);
			await expect(client3.getBalance()).rejects.toThrow(ProviderBadResponseError);
		});
	});
});
```

#### `tests/modules/provider/provider.registry.test.ts`
```typescript
import { describe, it, expect, vi } from "vitest";
import { ProviderRegistry } from "@/modules/provider/provider.registry";
import { ProdSellerClient } from "@/modules/provider/clients/prodseller.client";
import { PixVerifyClient } from "@/modules/provider/clients/pixverify.client";
import { ProviderError } from "@/modules/provider/provider.errors";
import { UsdAmount } from "@/core/shared/money.vo";

describe("ProviderRegistry", () => {
	it("pre-registers PRODSELLER and PIXVERIFY clients by default and resolves them by slug", async () => {
		const registry = new ProviderRegistry();

		expect(registry.has("PRODSELLER")).toBe(true);
		expect(registry.has("PIXVERIFY")).toBe(true);
		expect(registry.getRegisteredSlugs()).toEqual(["PRODSELLER", "PIXVERIFY"]);

		const mockFetch = vi.fn().mockImplementation(async (url: string | URL | Request) => {
			const urlStr = String(url);
			if (urlStr.endsWith("/balance")) {
				return new Response(JSON.stringify({ balance: 120.5 }), { status: 200 });
			}
			if (urlStr.endsWith("/profile")) {
				return new Response(JSON.stringify({ balance: 45.25 }), { status: 200 });
			}
			return new Response("Not Found", { status: 404 });
		});

		const prodSellerClient = registry.resolve("PRODSELLER", {
			apiKey: "psk_test_123",
			baseUrl: "https://prodseller.com/v1",
			fetchFn: mockFetch,
		});
		const pixVerifyClient = registry.resolve("pixverify", {
			apiKey: "pk_live_456",
			baseUrl: "https://pixverify.shop/api/v1",
			fetchFn: mockFetch,
		});

		expect(prodSellerClient).toBeInstanceOf(ProdSellerClient);
		expect(pixVerifyClient).toBeInstanceOf(PixVerifyClient);

		expect((await prodSellerClient.getBalance()).toFixed(2)).toBe("120.50");
		expect((await pixVerifyClient.getBalance()).toFixed(2)).toBe("45.25");
	});

	it("starts empty with createEmpty() and throws ProviderError for unregistered slugs", () => {
		const registry = ProviderRegistry.createEmpty();

		expect(registry.has("PRODSELLER")).toBe(false);
		expect(registry.has("PIXVERIFY")).toBe(false);
		expect(registry.getRegisteredSlugs()).toEqual([]);

		expect(() => registry.resolve("PRODSELLER", { apiKey: "psk_123" })).toThrow(ProviderError);
		expect(() => registry.resolve("UNKNOWN_PROVIDER", { apiKey: "key" })).toThrow(ProviderError);
	});

	it("supports registering custom client factories and overriding existing slugs", async () => {
		const registry = ProviderRegistry.createEmpty();
		const fakeClient = {
			getBalance: vi.fn().mockResolvedValue(new UsdAmount("77.77")),
		};

		registry.register("PIXVERIFY", () => fakeClient);

		expect(registry.has("PIXVERIFY")).toBe(true);
		const resolved = registry.resolve("PIXVERIFY", { apiKey: "custom_key" });
		expect(resolved).toBe(fakeClient);
		expect((await resolved.getBalance()).toFixed(2)).toBe("77.77");
	});

	it("rejects empty or whitespace-only slug on register()", () => {
		const registry = ProviderRegistry.createEmpty();
		expect(() => registry.register("   ", () => ({ getBalance: async () => UsdAmount.zero() }))).toThrow(ProviderError);
	});
});
```

#### Multi-Provider & Concurrency Additions (`tests/modules/provider/provider.service.test.ts`)
```typescript
	it("registers PIXVERIFY with encrypted API key and resolves PixVerifyClient and ProdSellerClient via ProviderRegistry", async () => {
		const registry = new ProviderRegistry();
		const service = new ProviderService(db, providerRepo, cryptoService, registry);

		await service.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller Wholesale",
			apiKey: "psk_live_abc",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
		});

		const pixVerify = await service.registerProvider({
			slug: "PIXVERIFY",
			name: "PixVerify",
			apiKey: "pk_live_xyz_secret",
			baseUrl: "https://pixverify.shop/api/v1",
			defaultMarginPct: "25.00",
			balanceThresholdUsd: "40.00",
		});

		const [row] = await db.select().from(providers).where(eq(providers.id, pixVerify.id));
		expect(row?.encryptedApiKey).not.toContain("pk_live_xyz_secret");
		expect(service.getDecryptedApiKey(pixVerify)).toBe("pk_live_xyz_secret");

		const prodClient = await service.getClient("PRODSELLER");
		const pixClient = await service.getClient("PIXVERIFY");

		expect(prodClient).toBeInstanceOf(ProdSellerClient);
		expect(pixClient).toBeInstanceOf(PixVerifyClient);
	});

	it("queries balances concurrently across enabled providers and skips disabled providers", async () => {
		const started: string[] = [];
		let resolveProd!: (val: UsdAmount) => void;
		let resolvePix!: (val: UsdAmount) => void;
		const prodPromise = new Promise<UsdAmount>((r) => {
			resolveProd = r;
		});
		const pixPromise = new Promise<UsdAmount>((r) => {
			resolvePix = r;
		});

		const registry = ProviderRegistry.createEmpty()
			.register("PRODSELLER", () => ({
				getBalance: () => {
					started.push("PRODSELLER");
					return prodPromise;
				},
			}))
			.register("PIXVERIFY", () => ({
				getBalance: () => {
					started.push("PIXVERIFY");
					return pixPromise;
				},
			}));

		const service = new ProviderService(db, providerRepo, cryptoService, registry);

		await service.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller",
			apiKey: "psk_1",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
			isEnabled: true,
		});

		await service.registerProvider({
			slug: "PIXVERIFY",
			name: "PixVerify",
			apiKey: "pk_2",
			baseUrl: "https://pixverify.shop/api/v1",
			defaultMarginPct: "25.00",
			balanceThresholdUsd: "30.00",
			isEnabled: true,
		});

		const overviewPromise = service.getProvidersOverview();

		// Wait one tick for async listAll() to resolve and kick off concurrent client calls
		await new Promise((r) => setTimeout(r, 20));
		expect(started).toEqual(["PRODSELLER", "PIXVERIFY"]);

		resolveProd(new UsdAmount("100.00"));
		resolvePix(new UsdAmount("15.00"));

		const overviews = await overviewPromise;
		expect(overviews).toHaveLength(2);
		expect(overviews[0]!.provider.slug).toBe("PRODSELLER");
		expect(overviews[0]!.balance?.toFixed(2)).toBe("100.00");
		expect(overviews[0]!.isLow).toBe(false);

		expect(overviews[1]!.provider.slug).toBe("PIXVERIFY");
		expect(overviews[1]!.balance?.toFixed(2)).toBe("15.00");
		expect(overviews[1]!.isLow).toBe(true);
	});

	it("isolates individual provider errors and skips disabled providers in getProvidersOverview()", async () => {
		const pixSpy = vi.fn();
		const registry = ProviderRegistry.createEmpty()
			.register("PRODSELLER", () => ({
				getBalance: async () => new UsdAmount("75.00"),
			}))
			.register("PIXVERIFY", () => ({
				getBalance: pixSpy,
			}));

		const service = new ProviderService(db, providerRepo, cryptoService, registry);

		await service.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller",
			apiKey: "psk_1",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
			isEnabled: true,
		});

		const pix = await service.registerProvider({
			slug: "PIXVERIFY",
			name: "PixVerify",
			apiKey: "pk_2",
			baseUrl: "https://pixverify.shop/api/v1",
			defaultMarginPct: "25.00",
			balanceThresholdUsd: "30.00",
			isEnabled: false,
		});

		const disabledOverviews = await service.getProvidersOverview();
		expect(pixSpy).not.toHaveBeenCalled();
		expect(disabledOverviews[1]!.balance).toBeUndefined();
		expect(disabledOverviews[1]!.error).toBeUndefined();

		// Enable PIXVERIFY and simulate failure while PRODSELLER succeeds
		await service.updateProvider(pix.id, { isEnabled: true });
		pixSpy.mockRejectedValueOnce(new Error("PixVerify API server error (500)"));

		const mixedOverviews = await service.getProvidersOverview();
		expect(mixedOverviews[0]!.balance?.toFixed(2)).toBe("75.00");
		expect(mixedOverviews[1]!.balance).toBeUndefined();
		expect(mixedOverviews[1]!.error).toContain("500");
	});
```

#### Container & Seed Verification Additions
In `tests/core/di/container.test.ts`:
```typescript
		expect(container.resolve(TOKENS.ProviderRegistry)).toBeDefined();
```

In `tests/core/database/seed-clean.test.ts`:
```typescript
		// Verify providers (PRODSELLER and PIXVERIFY)
		expect(seedResult.providersCount).toBe(2);
		const providersRes = await pool.query("SELECT slug, base_url, encrypted_api_key FROM providers ORDER BY slug;");
		expect(providersRes.rows.map((p) => p.slug)).toEqual(["PRODSELLER", "PIXVERIFY"]);
		for (const row of providersRes.rows) {
			const parsed = JSON.parse(row.encrypted_api_key);
			expect(parsed.ciphertext).toBeDefined();
			expect(parsed.iv).toBeDefined();
			expect(parsed.tag).toBeDefined();
		}
```

#### Multi-Provider Telegram Admin Tests (`tests/bot/admin/providers.test.ts`)
```typescript
	async function registerDefaultProviders(providerService: ProviderService) {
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

	it("lists both ProdSeller and PixVerify with their respective live balances and enabled status on /providers", async () => {
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		await registerDefaultProviders(providerService);

		vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
			const urlStr = String(url);
			const headers = init?.headers as Headers;

			if (urlStr === "https://prodseller.com/v1/balance") {
				expect(headers.get("X-API-Key")).toBe("psk_live_prod_111");
				return new Response(JSON.stringify({ balance: 150.75 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}

			if (urlStr === "https://pixverify.shop/api/v1/profile") {
				expect(headers.get("X-API-Key")).toBe("pk_live_pix_222");
				return new Response(JSON.stringify({ balance: 88.25 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}

			return new Response("Not Found", { status: 404 });
		});

		const { bot, repliedMessages } = createTestBot();
		await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/providers"));

		expect(repliedMessages).toHaveLength(1);
		const reply = repliedMessages[0]!;
		expect(reply).toContain("ProdSeller Wholesale");
		expect(reply).toContain("PRODSELLER");
		expect(reply).toContain("$150.75");
		expect(reply).toContain("PixVerify");
		expect(reply).toContain("PIXVERIFY");
		expect(reply).toContain("$88.25");
		expect(reply).toContain("✅ فعال");
		expect(reply).not.toContain("هشدار: موجودی");
	});

	it("flags low-balance warning specifically on the under-threshold provider and skips disabled providers on /provider_balance", async () => {
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		await registerDefaultProviders(providerService);

		const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
			const urlStr = String(url);
			if (urlStr === "https://prodseller.com/v1/balance") {
				return new Response(JSON.stringify({ balance: 120.0 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (urlStr === "https://pixverify.shop/api/v1/profile") {
				return new Response(JSON.stringify({ balance: 12.5 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response("Not Found", { status: 404 });
		});

		const { bot, repliedMessages } = createTestBot();
		await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/provider_balance"));

		expect(repliedMessages).toHaveLength(1);
		const reply = repliedMessages[0]!;
		expect(reply).toContain("$120.00");
		expect(reply).toContain("$12.50");
		expect(reply).toContain("⚠️ *هشدار: موجودی ($12.50) کمتر از حداقل مجاز ($40.00) است!*");
		expect(reply).not.toContain("موجودی ($120.00)");

		// Now disable PIXVERIFY and verify it displays disabled status without querying PixVerify API
		const pix = await providerService.getBySlugOrThrow("PIXVERIFY");
		await providerService.updateProvider(pix.id, { isEnabled: false });
		fetchSpy.mockClear();

		await bot.handleUpdate(makeCommandUpdate(2, adminChatId, "/providers"));
		expect(repliedMessages).toHaveLength(2);
		const reply2 = repliedMessages[1]!;
		expect(reply2).toContain("⏸️ غیرفعال");
		expect(reply2).toContain("• موجودی زنده: —");
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(String(fetchSpy.mock.calls[0]![0])).toBe("https://prodseller.com/v1/balance");
	});

	it("isolates one provider error while displaying healthy provider balance and refreshes both on callback", async () => {
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		await registerDefaultProviders(providerService);

		let pixHealthy = false;
		vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
			const urlStr = String(url);
			if (urlStr === "https://prodseller.com/v1/balance") {
				return new Response(JSON.stringify({ balance: 95.0 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (urlStr === "https://pixverify.shop/api/v1/profile") {
				if (!pixHealthy) {
					return new Response("Forbidden", { status: 403 });
				}
				return new Response(JSON.stringify({ balance: 64.0 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response("Not Found", { status: 404 });
		});

		const { bot, repliedMessages, editedMessages } = createTestBot();
		await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/providers"));

		expect(repliedMessages).toHaveLength(1);
		expect(repliedMessages[0]).toContain("$95.00");
		expect(repliedMessages[0]).toContain("❌ خطا در دریافت");
		expect(repliedMessages[0]).toContain("403");

		// Recover PixVerify and tap refresh
		pixHealthy = true;
		await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, "providers:refresh"));

		expect(editedMessages).toHaveLength(1);
		expect(editedMessages[0]?.text).toContain("$95.00");
		expect(editedMessages[0]?.text).toContain("$64.00");
	});
```

### How to Verify Locally
```bash
# 1. Verify ProdSeller & PixVerify HTTP client adapters
npx vitest run tests/modules/provider/prodseller.client.test.ts tests/modules/provider/pixverify.client.test.ts

# 2. Verify ProviderRegistry and DI container wiring
npx vitest run tests/modules/provider/provider.registry.test.ts tests/core/di/container.test.ts

# 3. Verify ProviderService multi-provider encryption, concurrency, and error isolation
npx vitest run tests/modules/provider/provider.service.test.ts tests/core/database/seed-clean.test.ts

# 4. Verify Admin Telegram /providers and /provider_balance multi-provider flows
npx vitest run tests/bot/admin/providers.test.ts

# 5. Run full type check and full test suite
npm run typecheck && npm run test
```

### Acceptance Checklist
- [x] `PixVerifyClient` integrates into the `ProviderClient` interface and successfully fetches balance from mock PixVerify API endpoints.
- [x] Outbound HTTP authentication headers and error mapping (401, 403, 429, 500) operate reliably.
- [x] `ProviderRegistry` resolves provider client instances dynamically by slug.
- [x] Admin `/providers` command lists both ProdSeller and PixVerify with their respective live balance and enabled status.
- [x] Low-balance threshold warning correctly flags any provider under its designated minimum balance.
- [x] Automated tests cover both clients and the multi-provider Admin Telegram command.
