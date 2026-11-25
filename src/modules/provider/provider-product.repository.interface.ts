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
