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
