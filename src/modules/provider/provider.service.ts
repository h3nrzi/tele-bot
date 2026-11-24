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
