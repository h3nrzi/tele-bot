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
 * Normalized product entry returned by ProviderClient.fetchCatalog().
 */
export interface ProviderProductDto {
	externalProductId: string;
	name: string;
	description: string | null;
	rawPriceUsd: UsdAmount;
	inStock: boolean;
	metadata: Record<string, unknown> | null;
}

/**
 * Common contract for external wholesale digital goods provider clients.
 */
export interface ProviderClient {
	/**
	 * Fetches the provider's current account balance in USD / USDT.
	 */
	getBalance(): Promise<UsdAmount>;

	/**
	 * Fetches and normalizes the provider's available product catalog.
	 */
	fetchCatalog(): Promise<ProviderProductDto[]>;
}
