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
