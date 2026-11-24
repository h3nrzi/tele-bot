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
