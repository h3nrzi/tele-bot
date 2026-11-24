import type { UsdAmount } from "@/core/shared/money.vo";

/**
 * Common contract for external wholesale digital goods provider clients.
 */
export interface ProviderClient {
	/**
	 * Fetches the provider's current account balance in USD / USDT.
	 */
	getBalance(): Promise<UsdAmount>;
}
