import Decimal from "decimal.js";
import { UsdAmount } from "@/core/shared/money.vo";
import {
	ProviderAuthError,
	ProviderBadResponseError,
	ProviderError,
	ProviderNetworkError,
	ProviderRateLimitError,
	ProviderServerError,
} from "@/modules/provider/provider.errors";

export interface ProviderHttpConfig {
	providerName: string;
	apiKey: string;
	baseUrl?: string | undefined;
	defaultBaseUrl: string;
	timeoutMs?: number | undefined;
	fetchFn?: typeof fetch | undefined;
}

const BALANCE_KEYS = ["balance", "credit", "credits", "amount"] as const;

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function findRawBalance(candidates: Array<Record<string, unknown> | undefined>): unknown {
	for (const candidate of candidates) {
		if (!candidate) {
			continue;
		}
		for (const key of BALANCE_KEYS) {
			const val = candidate[key];
			if (val !== undefined && val !== null && val !== "") {
				return val;
			}
		}
	}
	return undefined;
}

/**
 * Shared HTTP transport and response normalization helper for provider adapters.
 * Centralizes X-API-Key authentication, AbortController timeouts, HTTP error mapping,
 * safe JSON parsing, and USD balance extraction.
 */
export class ProviderHttpClient {
	public readonly baseUrl: string;
	private readonly providerName: string;
	private readonly apiKey: string;
	private readonly timeoutMs: number;
	private readonly fetchFn: typeof fetch;

	constructor(config: ProviderHttpConfig) {
		this.providerName = config.providerName;
		if (!config.apiKey || config.apiKey.trim() === "") {
			throw new ProviderAuthError(`${this.providerName} API key is required.`);
		}
		this.apiKey = config.apiKey.trim();
		const trimmedBaseUrl = config.baseUrl?.trim();
		this.baseUrl = (trimmedBaseUrl || config.defaultBaseUrl).trim().replace(/\/+$/, "");
		this.timeoutMs = config.timeoutMs ?? 10000;
		this.fetchFn = config.fetchFn ?? globalThis.fetch;
	}

	/**
	 * Executes an authenticated JSON request against the provider API.
	 */
	public async requestJson<T = unknown>(path: string, init?: RequestInit): Promise<T> {
		const normalizedPath = path.startsWith("/") ? path : `/${path}`;
		const url = `${this.baseUrl}${normalizedPath}`;
		const response = await this.request(url, init);
		return this.parseJsonSafe<T>(response);
	}

	/**
	 * Extracts a numeric USD balance from common provider response payload shapes.
	 */
	public extractUsdBalance(data: unknown): UsdAmount {
		const root = asRecord(data);
		const envelope = asRecord(root?.data ?? root?.result ?? root) ?? root;
		const rawBalance = findRawBalance([envelope, asRecord(envelope?.profile), asRecord(envelope?.user), root]);

		if (rawBalance === undefined || (typeof rawBalance !== "number" && typeof rawBalance !== "string")) {
			throw new ProviderBadResponseError(
				`${this.providerName} balance response missing valid 'balance' field: ${JSON.stringify(data)}`,
			);
		}

		try {
			const parsed = new Decimal(rawBalance);
			if (!parsed.isFinite()) {
				throw new Error("Non-finite numeric value");
			}
			return new UsdAmount(parsed);
		} catch {
			throw new ProviderBadResponseError(
				`${this.providerName} balance response has invalid numeric value '${rawBalance}': ${JSON.stringify(data)}`,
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
				throw new ProviderNetworkError(`${this.providerName} request timed out after ${this.timeoutMs}ms.`, {
					cause: error,
				});
			}
			throw new ProviderNetworkError(`${this.providerName} network connection failed.`, { cause: error });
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
			throw new ProviderAuthError(
				`${this.providerName} API authentication failed (${status}): ${bodyText || "Unauthorized"}`,
			);
		}

		if (status === 429) {
			throw new ProviderRateLimitError(
				`${this.providerName} API rate limit exceeded (429): ${bodyText || "Too Many Requests"}`,
			);
		}

		if (status >= 500) {
			throw new ProviderServerError(
				`${this.providerName} API server error (${status}): ${bodyText || "Internal Server Error"}`,
				status,
			);
		}

		throw new ProviderError(
			`${this.providerName} API request failed with status ${status}: ${bodyText || "Bad Request"}`,
		);
	}

	private async parseJsonSafe<T>(response: Response): Promise<T> {
		try {
			return (await response.json()) as T;
		} catch {
			throw new ProviderBadResponseError(`${this.providerName} API returned invalid JSON response.`);
		}
	}
}
