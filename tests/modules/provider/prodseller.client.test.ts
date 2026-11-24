import { describe, it, expect, vi } from "vitest";
import { ProdSellerClient } from "@/modules/provider/clients/prodseller.client";
import {
	ProviderAuthError,
	ProviderRateLimitError,
	ProviderServerError,
	ProviderNetworkError,
	ProviderBadResponseError,
} from "@/modules/provider/provider.errors";
import { UsdAmount } from "@/core/shared/money.vo";

describe("ProdSellerClient (HTTP Adapter)", () => {
	const dummyApiKey = "psk_test_key_12345";
	const dummyBaseUrl = "https://prodseller.com/v1";

	describe("Slice 1: getBalance() Happy Path", () => {
		it("fetches balance using X-API-Key header and returns UsdAmount", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						balance: 145.75,
						currency: "USDT",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);

			const client = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			const balance = await client.getBalance();

			expect(mockFetch).toHaveBeenCalledTimes(1);
			const [url, init] = mockFetch.mock.calls[0]!;
			expect(url).toBe("https://prodseller.com/v1/balance");
			expect(init?.method).toBe("GET");

			const headers = init?.headers as Headers;
			expect(headers.get("X-API-Key")).toBe(dummyApiKey);
			expect(headers.get("Accept")).toBe("application/json");

			expect(balance).toBeInstanceOf(UsdAmount);
			expect(balance.toFixed(2)).toBe("145.75");
		});

		it("correctly extracts balance from nested { data: { balance } } or string balance", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						status: "success",
						data: {
							balance: "250.00",
						},
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);

			const client = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			const balance = await client.getBalance();

			expect(balance.toFixed(2)).toBe("250.00");
		});

		it("normalizes trailing slashes on baseUrl", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ balance: 50.0 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);

			const client = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: "https://prodseller.com/v1///" }, mockFetch);
			await client.getBalance();

			const [url] = mockFetch.mock.calls[0]!;
			expect(url).toBe("https://prodseller.com/v1/balance");
		});
	});

	describe("Slice 2: Error Handling & Resilience", () => {
		it("throws ProviderAuthError on missing or blank API key", () => {
			expect(() => new ProdSellerClient({ apiKey: "" })).toThrow(ProviderAuthError);
			expect(() => new ProdSellerClient({ apiKey: "   " })).toThrow(ProviderAuthError);
		});

		it("throws ProviderAuthError on HTTP 401 Unauthorized", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response("Invalid API Key", {
					status: 401,
					statusText: "Unauthorized",
				}),
			);

			const client = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			await expect(client.getBalance()).rejects.toThrow(ProviderAuthError);
		});

		it("throws ProviderRateLimitError on HTTP 429 Too Many Requests", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response("Rate limit exceeded", {
					status: 429,
					statusText: "Too Many Requests",
				}),
			);

			const client = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			await expect(client.getBalance()).rejects.toThrow(ProviderRateLimitError);
		});

		it("throws ProviderServerError on HTTP 500 / 503 Internal Server Error", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response("Service Unavailable", {
					status: 503,
					statusText: "Service Unavailable",
				}),
			);

			const client = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			await expect(client.getBalance()).rejects.toThrow(ProviderServerError);
		});

		it("throws ProviderNetworkError when fetch fails or network drops", async () => {
			const mockFetch = vi.fn().mockRejectedValue(new TypeError("fetch failed: ECONNREFUSED"));

			const client = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			await expect(client.getBalance()).rejects.toThrow(ProviderNetworkError);
		});

		it("throws ProviderNetworkError on request timeout", async () => {
			const abortError = new Error("The operation was aborted");
			abortError.name = "AbortError";
			const mockFetch = vi.fn().mockRejectedValue(abortError);

			const client = new ProdSellerClient(
				{ apiKey: dummyApiKey, baseUrl: dummyBaseUrl, timeoutMs: 50 },
				mockFetch,
			);
			await expect(client.getBalance()).rejects.toThrow(ProviderNetworkError);
		});

		it("throws ProviderBadResponseError on malformed JSON", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response("<html>Not JSON</html>", {
					status: 200,
					headers: { "Content-Type": "text/html" },
				}),
			);

			const client = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			await expect(client.getBalance()).rejects.toThrow(ProviderBadResponseError);
		});

		it("throws ProviderBadResponseError when response JSON lacks balance field", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ status: "success", username: "admin" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);

			const client = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			await expect(client.getBalance()).rejects.toThrow(ProviderBadResponseError);
		});

		it("throws ProviderBadResponseError when balance is non-numeric", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ balance: "not-a-number" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);

			const client = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			await expect(client.getBalance()).rejects.toThrow(ProviderBadResponseError);
		});
	});
});
