import { UsdAmount } from "@/core/shared/money.vo";
import type { ProviderProductRow } from "@/modules/provider/provider.schema";

export interface ProviderProductProps {
	id: string;
	providerId: string;
	externalProductId: string;
	name: string;
	description: string | null;
	rawPriceUsd: UsdAmount;
	inStock: boolean;
	metadata: Record<string, unknown> | null;
	lastSyncedAt: Date;
	createdAt: Date;
	updatedAt: Date;
}

/**
 * Domain entity representing a cached Provider Product.
 */
export class ProviderProduct {
	private constructor(private readonly props: ProviderProductProps) {}

	public static fromRow(row: ProviderProductRow): ProviderProduct {
		return new ProviderProduct({
			id: row.id,
			providerId: row.providerId,
			externalProductId: row.externalProductId,
			name: row.name,
			description: row.description,
			rawPriceUsd: new UsdAmount(row.rawPriceUsd),
			inStock: row.inStock,
			metadata: row.metadata ?? null,
			lastSyncedAt: row.lastSyncedAt,
			createdAt: row.createdAt,
			updatedAt: row.updatedAt,
		});
	}

	public get id(): string {
		return this.props.id;
	}

	public get providerId(): string {
		return this.props.providerId;
	}

	public get externalProductId(): string {
		return this.props.externalProductId;
	}

	public get name(): string {
		return this.props.name;
	}

	public get description(): string | null {
		return this.props.description;
	}

	public get rawPriceUsd(): UsdAmount {
		return this.props.rawPriceUsd;
	}

	public get inStock(): boolean {
		return this.props.inStock;
	}

	public get metadata(): Record<string, unknown> | null {
		return this.props.metadata;
	}

	public get lastSyncedAt(): Date {
		return this.props.lastSyncedAt;
	}

	public get createdAt(): Date {
		return this.props.createdAt;
	}

	public get updatedAt(): Date {
		return this.props.updatedAt;
	}
}
