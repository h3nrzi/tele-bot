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
