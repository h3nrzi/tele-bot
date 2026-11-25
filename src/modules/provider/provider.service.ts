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
