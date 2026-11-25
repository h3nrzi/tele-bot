import { describe, it, expect, vi } from "vitest";
import { ProviderRegistry } from "@/modules/provider/provider.registry";
import { ProdSellerClient } from "@/modules/provider/clients/prodseller.client";
import { PixVerifyClient } from "@/modules/provider/clients/pixverify.client";
import { ProviderError } from "@/modules/provider/provider.errors";
import { UsdAmount } from "@/core/shared/money.vo";

describe("ProviderRegistry", () => {
	it("pre-registers PRODSELLER and PIXVERIFY clients by default and resolves them by slug", async () => {
		const registry = new ProviderRegistry();

		expect(registry.has("PRODSELLER")).toBe(true);
		expect(registry.has("PIXVERIFY")).toBe(true);
		expect(registry.getRegisteredSlugs()).toEqual(["PRODSELLER", "PIXVERIFY"]);

		const mockFetch = vi.fn().mockImplementation(async (url: string | URL | Request) => {
			const urlStr = String(url);
			if (urlStr.endsWith("/balance")) {
				return new Response(JSON.stringify({ balance: 120.5 }), { status: 200 });
			}
			if (urlStr.endsWith("/profile")) {
				return new Response(JSON.stringify({ balance: 45.25 }), { status: 200 });
			}
			return new Response("Not Found", { status: 404 });
		});

		const prodSellerClient = registry.resolve("PRODSELLER", {
			apiKey: "psk_test_123",
			baseUrl: "https://prodseller.com/v1",
			fetchFn: mockFetch,
		});
		const pixVerifyClient = registry.resolve("pixverify", {
			apiKey: "pk_live_456",
			baseUrl: "https://pixverify.shop/api/v1",
			fetchFn: mockFetch,
		});

		expect(prodSellerClient).toBeInstanceOf(ProdSellerClient);
		expect(pixVerifyClient).toBeInstanceOf(PixVerifyClient);

		expect((await prodSellerClient.getBalance()).toFixed(2)).toBe("120.50");
		expect((await pixVerifyClient.getBalance()).toFixed(2)).toBe("45.25");
	});

	it("starts empty with createEmpty() and throws ProviderError for unregistered slugs", () => {
		const registry = ProviderRegistry.createEmpty();

		expect(registry.has("PRODSELLER")).toBe(false);
		expect(registry.has("PIXVERIFY")).toBe(false);
		expect(registry.getRegisteredSlugs()).toEqual([]);

		expect(() => registry.resolve("PRODSELLER", { apiKey: "psk_123" })).toThrow(ProviderError);
		expect(() => registry.resolve("UNKNOWN_PROVIDER", { apiKey: "key" })).toThrow(ProviderError);
	});

	it("supports registering custom client factories and overriding existing slugs", async () => {
		const registry = ProviderRegistry.createEmpty();
		const fakeClient = {
			getBalance: vi.fn().mockResolvedValue(new UsdAmount("77.77")),
			fetchCatalog: vi.fn().mockResolvedValue([]),
		};

		registry.register("PIXVERIFY", () => fakeClient);

		expect(registry.has("PIXVERIFY")).toBe(true);
		const resolved = registry.resolve("PIXVERIFY", { apiKey: "custom_key" });
		expect(resolved).toBe(fakeClient);
		expect((await resolved.getBalance()).toFixed(2)).toBe("77.77");
	});

	it("rejects empty or whitespace-only slug on register()", () => {
		const registry = ProviderRegistry.createEmpty();
		expect(() =>
			registry.register("   ", () => ({ getBalance: async () => UsdAmount.zero(), fetchCatalog: async () => [] })),
		).toThrow(ProviderError);
	});
});
