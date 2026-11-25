import { describe, it, expect, vi } from "vitest";
import { PixVerifyClient } from "@/modules/provider/clients/pixverify.client";
import {
	ProviderAuthError,
	ProviderRateLimitError,
	ProviderServerError,
	ProviderNetworkError,
	ProviderBadResponseError,
	ProviderError,
} from "@/modules/provider/provider.errors";
import { UsdAmount } from "@/core/shared/money.vo";

describe("PixVerifyClient (HTTP Adapter)", () => {
	const dummyApiKey = "pk_live_pixverify_test_12345";
	const dummyBaseUrl = "https://pixverify.shop/api/v1";

	describe("Slice 1: getBalance() Happy Path", () => {
		it("fetches balance from GET /profile with X-API-Key header and returns UsdAmount", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						id: "usr_123",
						email: "reseller@example.com",
						balance: 84.5,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey }, mockFetch);
			const balance = await client.getBalance();

			expect(mockFetch).toHaveBeenCalledTimes(1);
			const [url, init] = mockFetch.mock.calls[0]!;
			expect(url).toBe("https://pixverify.shop/api/v1/profile");
			expect(init?.method).toBe("GET");

			const headers = init?.headers as Headers;
			expect(headers.get("X-API-Key")).toBe(dummyApiKey);
			expect(headers.get("Accept")).toBe("application/json");

			expect(balance).toBeInstanceOf(UsdAmount);
			expect(balance.toFixed(2)).toBe("84.50");
		});

		it("supports custom baseUrl and normalizes trailing slashes", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ balance: "42.10" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);

			const client = new PixVerifyClient(
				{ apiKey: dummyApiKey, baseUrl: "https://sandbox.pixverify.shop/api/v1///" },
				mockFetch,
			);
			const balance = await client.getBalance();

			const [url] = mockFetch.mock.calls[0]!;
			expect(url).toBe("https://sandbox.pixverify.shop/api/v1/profile");
			expect(balance.toFixed(2)).toBe("42.10");
		});

		it("extracts balance from nested { data: { balance } }, { profile: { credit } }, or zero balance", async () => {
			const nestedFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						status: "ok",
						data: { balance: "199.95" },
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);
			const client1 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, nestedFetch);
			expect((await client1.getBalance()).toFixed(2)).toBe("199.95");

			const profileFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						profile: { credit: 0 },
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);
			const client2 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, profileFetch);
			expect((await client2.getBalance()).toFixed(2)).toBe("0.00");

			const nonShadowedFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						profile: { email: "reseller@example.com" },
						balance: 84.5,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);
			const client3 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, nonShadowedFetch);
			expect((await client3.getBalance()).toFixed(2)).toBe("84.50");
		});

		it("falls back to default baseUrl when baseUrl is whitespace-only", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ balance: 10 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: "   " }, mockFetch);
			await client.getBalance();

			const [url] = mockFetch.mock.calls[0]!;
			expect(url).toBe("https://pixverify.shop/api/v1/profile");
		});
	});

	describe("Slice 2: Error Handling & HTTP Status Mapping", () => {
		it("throws ProviderAuthError on missing or blank API key", () => {
			expect(() => new PixVerifyClient({ apiKey: "" })).toThrow(ProviderAuthError);
			expect(() => new PixVerifyClient({ apiKey: "   " })).toThrow(ProviderAuthError);
		});

		it("throws ProviderAuthError on HTTP 401 Unauthorized", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response("Invalid API Key", {
					status: 401,
					statusText: "Unauthorized",
				}),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			await expect(client.getBalance()).rejects.toThrow(ProviderAuthError);
		});

		it("throws ProviderAuthError on HTTP 403 Forbidden", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response("Forbidden", {
					status: 403,
					statusText: "Forbidden",
				}),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			await expect(client.getBalance()).rejects.toThrow(ProviderAuthError);
		});

		it("throws ProviderRateLimitError on HTTP 429 Too Many Requests", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response("Too many requests", {
					status: 429,
					statusText: "Too Many Requests",
				}),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			await expect(client.getBalance()).rejects.toThrow(ProviderRateLimitError);
		});

		it("throws ProviderServerError with statusCode on HTTP 500 / 502 / 503", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response("Internal Server Error", {
					status: 500,
					statusText: "Internal Server Error",
				}),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			await expect(client.getBalance()).rejects.toMatchObject({
				name: "ProviderServerError",
				code: "PROVIDER_SERVER_ERROR",
				statusCode: 500,
			});
		});

		it("throws ProviderError on unhandled 4xx client errors (e.g. 400 Bad Request)", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response("Bad Request", {
					status: 400,
					statusText: "Bad Request",
				}),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			await expect(client.getBalance()).rejects.toThrow(ProviderError);
		});

		it("throws ProviderNetworkError when fetch fails or times out", async () => {
			const networkFetch = vi.fn().mockRejectedValue(new TypeError("fetch failed: ECONNRESET"));
			const client1 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, networkFetch);
			await expect(client1.getBalance()).rejects.toThrow(ProviderNetworkError);

			const abortError = new Error("The operation was aborted");
			abortError.name = "AbortError";
			const timeoutFetch = vi.fn().mockRejectedValue(abortError);
			const client2 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl, timeoutMs: 50 }, timeoutFetch);
			await expect(client2.getBalance()).rejects.toThrow(ProviderNetworkError);
		});

		it("throws ProviderBadResponseError on malformed JSON, missing balance, or non-numeric value", async () => {
			const badJsonFetch = vi.fn().mockResolvedValue(new Response("<html>502</html>", { status: 200 }));
			const client1 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, badJsonFetch);
			await expect(client1.getBalance()).rejects.toThrow(ProviderBadResponseError);

			const missingFieldFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ email: "reseller@example.com" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
			const client2 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, missingFieldFetch);
			await expect(client2.getBalance()).rejects.toThrow(ProviderBadResponseError);

			const badNumberFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ balance: "NaN-value" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
			const client3 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, badNumberFetch);
			await expect(client3.getBalance()).rejects.toThrow(ProviderBadResponseError);
		});
	});

	describe("Slice 3: fetchCatalog()", () => {
		it("fetches GET /products with X-API-Key and normalizes PixVerify shop & verification entries", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						products: [
							{
								id: "pv_chatgpt_acc",
								name: "ChatGPT Plus Account",
								description: "Pre-stocked email|password|totp account",
								price_usd: "6.50",
								in_stock: true,
								service_type: "shop",
							},
							{
								service_id: "pv_google_one_vip",
								name: "Google One 2TB VIP Verification",
								details: "Requires buyer Gmail credentials",
								price: 4.0,
								available: 0,
								type: "verification",
								verification_type: "GOOGLE_ONE",
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey }, mockFetch);
			const catalog = await client.fetchCatalog();

			expect(mockFetch).toHaveBeenCalledTimes(1);
			const [url, init] = mockFetch.mock.calls[0]!;
			expect(url).toBe("https://pixverify.shop/api/v1/products");
			expect(init?.method).toBe("GET");
			expect((init?.headers as Headers).get("X-API-Key")).toBe(dummyApiKey);

			expect(catalog).toHaveLength(2);
			expect(catalog[0]!.externalProductId).toBe("pv_chatgpt_acc");
			expect(catalog[0]!.name).toBe("ChatGPT Plus Account");
			expect(catalog[0]!.description).toBe("Pre-stocked email|password|totp account");
			expect(catalog[0]!.rawPriceUsd).toBeInstanceOf(UsdAmount);
			expect(catalog[0]!.rawPriceUsd.toFixed(2)).toBe("6.50");
			expect(catalog[0]!.inStock).toBe(true);
			expect(catalog[0]!.metadata).toEqual({
				serviceType: "shop",
			});

			expect(catalog[1]!.externalProductId).toBe("pv_google_one_vip");
			expect(catalog[1]!.name).toBe("Google One 2TB VIP Verification");
			expect(catalog[1]!.description).toBe("Requires buyer Gmail credentials");
			expect(catalog[1]!.rawPriceUsd.toFixed(2)).toBe("4.00");
			expect(catalog[1]!.inStock).toBe(false);
			expect(catalog[1]!.metadata).toEqual({
				serviceType: "verification",
				verificationType: "GOOGLE_ONE",
			});
		});

		it("supports { services: [...] } envelope and status-based out-of-stock indicators", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						services: [
							{
								code: "PV-YT-FAM",
								title: "YouTube Premium Invite",
								cost: "2.25",
								status: "out_of_stock",
							},
							{
								code: "PV-SPOTIFY",
								title: "Spotify Duo",
								rate: 3.1,
								status: "active",
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			const catalog = await client.fetchCatalog();

			expect(catalog).toHaveLength(2);
			expect(catalog[0]!.externalProductId).toBe("PV-YT-FAM");
			expect(catalog[0]!.inStock).toBe(false);
			expect(catalog[1]!.externalProductId).toBe("PV-SPOTIFY");
			expect(catalog[1]!.rawPriceUsd.toFixed(2)).toBe("3.10");
			expect(catalog[1]!.inStock).toBe(true);
		});

		it("handles numeric 0/1 boolean stock flags and preserves arbitrary top-level provider metadata flags", async () => {
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						products: [
							{
								id: "pv_num_zero",
								name: "Out of stock numeric flag",
								price: 5.0,
								in_stock: 0,
								durationDays: 30,
								region: "US",
							},
							{
								id: "pv_num_one",
								name: "In stock numeric flag",
								price: 5.0,
								inStock: 1,
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);

			const client = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, mockFetch);
			const catalog = await client.fetchCatalog();

			expect(catalog[0]!.inStock).toBe(false);
			expect(catalog[0]!.metadata).toEqual({
				durationDays: 30,
				region: "US",
			});
			expect(catalog[1]!.inStock).toBe(true);
			expect(catalog[1]!.metadata).toBeNull();
		});

		it("throws appropriate ProviderError subclasses on HTTP 403/429/500 and malformed catalog responses", async () => {
			const forbiddenFetch = vi.fn().mockResolvedValue(new Response("Forbidden", { status: 403 }));
			const client1 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, forbiddenFetch);
			await expect(client1.fetchCatalog()).rejects.toThrow(ProviderAuthError);

			const rateLimitFetch = vi.fn().mockResolvedValue(new Response("Too Many Requests", { status: 429 }));
			const client2 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, rateLimitFetch);
			await expect(client2.fetchCatalog()).rejects.toThrow(ProviderRateLimitError);

			const serverErrorFetch = vi.fn().mockResolvedValue(new Response("Error", { status: 500 }));
			const client3 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, serverErrorFetch);
			await expect(client3.fetchCatalog()).rejects.toThrow(ProviderServerError);

			const badCatalogFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ products: [{ id: "p1", name: "Bad", price: "not-num" }] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
			const client4 = new PixVerifyClient({ apiKey: dummyApiKey, baseUrl: dummyBaseUrl }, badCatalogFetch);
			await expect(client4.fetchCatalog()).rejects.toThrow(ProviderBadResponseError);
		});
	});
});
