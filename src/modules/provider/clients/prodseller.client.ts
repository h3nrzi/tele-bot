import { UsdAmount } from "@/core/shared/money.vo";
import type { ProviderClient } from "@/modules/provider/provider.client.interface";
import {
	ProviderAuthError,
	ProviderRateLimitError,
	ProviderServerError,
	ProviderNetworkError,
	ProviderBadResponseError,
	ProviderError,
} from "@/modules/provider/provider.errors";

export interface ProdSellerClientConfig {
	apiKey: string;
	baseUrl?: string;
	timeoutMs?: number;
}

export class ProdSellerClient implements ProviderClient {
	private readonly apiKey: string;
	private readonly baseUrl: string;
	private readonly timeoutMs: number;
	private readonly fetchFn: typeof fetch;

	constructor(config: ProdSellerClientConfig, fetchFn?: typeof fetch) {
		if (!config.apiKey || config.apiKey.trim() === "") {
			throw new ProviderAuthError("ProdSeller API key is required.");
		}
		this.apiKey = config.apiKey.trim();
		this.baseUrl = (config.baseUrl || "https://prodseller.com/v1").trim().replace(/\/+$/, "");
		this.timeoutMs = config.timeoutMs ?? 10000;
		this.fetchFn = fetchFn ?? globalThis.fetch;
	}

	/**
	 * Fetches the current live balance in USD/USDT from ProdSeller (GET /balance).
	 */
	public async getBalance(): Promise<UsdAmount> {
		const url = `${this.baseUrl}/balance`;
		const response = await this.request(url, {
			method: "GET",
		});

		const data = await this.parseJsonSafe(response);

		// Handle variations: { balance: 100.5 }, { data: { balance: 100.5 } }, { result: { balance: 100.5 } }
		const targetObj = data?.data ?? data?.result ?? data;
		const rawBalance = targetObj?.balance ?? targetObj?.credit ?? targetObj?.amount;

		if (rawBalance === undefined || rawBalance === null || rawBalance === "") {
			throw new ProviderBadResponseError(
				`ProdSeller balance response missing valid 'balance' field: ${JSON.stringify(data)}`,
			);
		}

		try {
			return new UsdAmount(rawBalance);
		} catch (error) {
			throw new ProviderBadResponseError(
				`ProdSeller balance response has invalid numeric value '${rawBalance}': ${JSON.stringify(data)}`,
			);
		}
	}

	private async request(url: string, init?: RequestInit): Promise<Response> {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), this.timeoutMs);

		try {
			const headers = new Headers(init?.headers);
			headers.set("X-API-Key", this.apiKey);
			headers.set("Accept", "application/json");

			const response = await this.fetchFn(url, {
				...init,
				headers,
				signal: controller.signal,
			});

			if (!response.ok) {
				await this.handleHttpError(response);
			}

			return response;
		} catch (error) {
			if (error instanceof ProviderError) {
				throw error;
			}
			if (error instanceof Error && (error.name === "AbortError" || error.message.includes("aborted"))) {
				throw new ProviderNetworkError(`ProdSeller request timed out after ${this.timeoutMs}ms.`, {
					cause: error,
				});
			}
			throw new ProviderNetworkError("ProdSeller network connection failed.", { cause: error });
		} finally {
			clearTimeout(timer);
		}
	}

	private async handleHttpError(response: Response): Promise<never> {
		const status = response.status;
		let bodyText = "";
		try {
			bodyText = await response.text();
		} catch {
			// Ignore read error
		}

		if (status === 401 || status === 403) {
			throw new ProviderAuthError(`ProdSeller API authentication failed (${status}): ${bodyText || "Unauthorized"}`);
		}

		if (status === 429) {
			throw new ProviderRateLimitError(`ProdSeller API rate limit exceeded (429): ${bodyText || "Too Many Requests"}`);
		}

		if (status >= 500) {
			throw new ProviderServerError(`ProdSeller API server error (${status}): ${bodyText || "Internal Server Error"}`, status);
		}

		throw new ProviderError(`ProdSeller API request failed with status ${status}: ${bodyText || "Bad Request"}`);
	}

	private async parseJsonSafe(response: Response): Promise<any> {
		try {
			return await response.json();
		} catch (error) {
			throw new ProviderBadResponseError("ProdSeller API returned invalid JSON response.");
		}
	}
}
