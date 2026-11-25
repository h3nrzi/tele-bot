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
