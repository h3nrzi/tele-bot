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

			const client = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl, timeoutMs: 50 }, mockFetch);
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

	describe("Slice 3: fetchCatalog()", () => {
		it("fetches GET /products with X-API-Key and normalizes ProdSeller catalog entries into ProviderProductDto[]", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						products: [
							{
								id: "ps_win11_pro",
								name: "Windows 11 Pro Retail Key",
								description: "Instant license key delivery",
								price: 4.5,
								inStock: true,
								requiresEmailActivation: false,
								category: "licenses",
							},
							{
								product_id: 204,
								title: "Canva Pro 1 Year",
								price_usd: "3.25",
								available: 0,
								requires_email_activation: true,
								delivery_type: "async_activation",
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);

			const client = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			const catalog = await client.fetchCatalog();

			expect(mockFetch).toHaveBeenCalledTimes(1);
			const [url, init] = mockFetch.mock.calls[0]!;
			expect(url).toBe("https://prodseller.com/v1/products");
			expect(init?.method).toBe("GET");
			expect((init?.headers as Headers).get("X-API-Key")).toBe(dummyApiKey);

			expect(catalog).toHaveLength(2);
			expect(catalog[0]!.externalProductId).toBe("ps_win11_pro");
			expect(catalog[0]!.name).toBe("Windows 11 Pro Retail Key");
			expect(catalog[0]!.description).toBe("Instant license key delivery");
			expect(catalog[0]!.rawPriceUsd).toBeInstanceOf(UsdAmount);
			expect(catalog[0]!.rawPriceUsd.toFixed(2)).toBe("4.50");
			expect(catalog[0]!.inStock).toBe(true);
			expect(catalog[0]!.metadata).toEqual({
				requiresEmailActivation: false,
				category: "licenses",
			});

			expect(catalog[1]!.externalProductId).toBe("204");
			expect(catalog[1]!.name).toBe("Canva Pro 1 Year");
			expect(catalog[1]!.description).toBeNull();
			expect(catalog[1]!.rawPriceUsd.toFixed(2)).toBe("3.25");
			expect(catalog[1]!.inStock).toBe(false);
			expect(catalog[1]!.metadata).toEqual({
				requiresEmailActivation: true,
				deliveryType: "async_activation",
			});
		});

		it("supports top-level array, { data: [...] } envelope, and empty catalogs", async () => {
			const arrayFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify([
						{
							id: "sku-1",
							name: "Office 365",
							description: "  ",
							rawPriceUsd: "12.00",
							stock: 15,
						},
					]),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);
			const client1 = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, arrayFetch);
			const items1 = await client1.fetchCatalog();
			expect(items1).toHaveLength(1);
			expect(items1[0]!.description).toBeNull();
			expect(items1[0]!.inStock).toBe(true);
			expect(items1[0]!.metadata).toBeNull();

			const emptyFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ data: [] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
			const client2 = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, emptyFetch);
			expect(await client2.fetchCatalog()).toEqual([]);
		});

		it("propagates HTTP error mappings and rejects malformed catalog entries with ProviderBadResponseError", async () => {
			const authFetch = vi.fn().mockResolvedValue(new Response("Unauthorized", { status: 401 }));
			const authClient = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, authFetch);
			await expect(authClient.fetchCatalog()).rejects.toThrow(ProviderAuthError);

			const badEnvelopeFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ status: "ok" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
			const badEnvelopeClient = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, badEnvelopeFetch);
			await expect(badEnvelopeClient.fetchCatalog()).rejects.toThrow(ProviderBadResponseError);

			const badPriceFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ products: [{ id: "p1", name: "Broken", price: -1 }] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
			const badPriceClient = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, badPriceFetch);
			await expect(badPriceClient.fetchCatalog()).rejects.toThrow(ProviderBadResponseError);

			const missingIdFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ products: [{ name: "No ID", price: 5 }] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
			const missingIdClient = new ProdSellerClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, missingIdFetch);
			await expect(missingIdClient.fetchCatalog()).rejects.toThrow(ProviderBadResponseError);
		});
	});
});
