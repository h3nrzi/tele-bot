import { describe, it, expect, beforeEach, vi } from "vitest";
import { setupTestDatabase } from "@tests/helpers/test-db";
import { TOKENS } from "@/core/di/tokens";
import { createAppContainer } from "@/core/di/container";
import { ProviderService } from "@/modules/provider/provider.service";
import { ProviderCatalogService } from "@/modules/provider/provider-catalog.service";
import { ProviderRegistry } from "@/modules/provider/provider.registry";
import { ProviderDisabledError, ProviderNotFoundError } from "@/modules/provider/provider.errors";
import { providerProducts } from "@/modules/provider/provider.schema";
import { catalogItems } from "@/modules/catalog/catalog.schema";
import { UsdAmount } from "@/core/shared/money.vo";
import type { ProviderProductDto } from "@/modules/provider/provider.client.interface";
import { eq } from "drizzle-orm";

describe("ProviderCatalogService (Ingestion & Caching)", () => {
	const { db } = setupTestDatabase();

	let fetchCatalogMock: ReturnType<typeof vi.fn<() => Promise<ProviderProductDto[]>>>;
	let providerService: ProviderService;
	let catalogService: ProviderCatalogService;

	beforeEach(() => {
		fetchCatalogMock = vi.fn<() => Promise<ProviderProductDto[]>>();
		const registry = ProviderRegistry.createEmpty()
			.register("PRODSELLER", () => ({
				getBalance: async () => new UsdAmount("100.00"),
				fetchCatalog: fetchCatalogMock,
			}))
			.register("PIXVERIFY", () => ({
				getBalance: async () => new UsdAmount("80.00"),
				fetchCatalog: fetchCatalogMock,
			}));

		const container = createAppContainer({
			dbClient: db,
			providerRegistry: registry,
			child: true,
		});

		providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		catalogService = container.resolve<ProviderCatalogService>(TOKENS.ProviderCatalogService);
	});

	async function registerProdSeller(isEnabled = true) {
		return providerService.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller Wholesale",
			apiKey: "psk_test_123",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
			isEnabled,
		});
	}

	it("fetches and caches provider products on first lookup when cache is empty", async () => {
		const provider = await registerProdSeller();
		fetchCatalogMock.mockResolvedValueOnce([
			{
				externalProductId: "win11_pro",
				name: "Windows 11 Pro",
				description: "Retail key",
				rawPriceUsd: new UsdAmount("4.50"),
				inStock: true,
				metadata: { requiresEmailActivation: false },
			},
			{
				externalProductId: "canva_1y",
				name: "Canva Pro 1Y",
				description: null,
				rawPriceUsd: new UsdAmount("3.00"),
				inStock: false,
				metadata: { requiresEmailActivation: true },
			},
		]);

		const result = await catalogService.getCatalog("prodseller");

		expect(fetchCatalogMock).toHaveBeenCalledTimes(1);
		expect(result.fromCache).toBe(false);
		expect(result.provider.id).toBe(provider.id);
		expect(result.syncedAt).toBeInstanceOf(Date);
		expect(result.products).toHaveLength(2);

		// Sorted deterministically by name
		expect(result.products[0]!.externalProductId).toBe("canva_1y");
		expect(result.products[0]!.inStock).toBe(false);
		expect(result.products[0]!.rawPriceUsd.toFixed(2)).toBe("3.00");
		expect(result.products[0]!.metadata).toEqual({ requiresEmailActivation: true });

		expect(result.products[1]!.externalProductId).toBe("win11_pro");
		expect(result.products[1]!.inStock).toBe(true);

		// Verify DB persistence
		const rows = await db.select().from(providerProducts).where(eq(providerProducts.providerId, provider.id));
		expect(rows).toHaveLength(2);
	});

	it("returns cached products without calling external API on subsequent lookups", async () => {
		await registerProdSeller();
		fetchCatalogMock.mockResolvedValueOnce([
			{
				externalProductId: "sku_1",
				name: "Adobe CC",
				description: "1 month license",
				rawPriceUsd: new UsdAmount("9.99"),
				inStock: true,
				metadata: null,
			},
		]);

		const first = await catalogService.getCatalog("PRODSELLER");
		expect(first.fromCache).toBe(false);
		expect(fetchCatalogMock).toHaveBeenCalledTimes(1);

		const second = await catalogService.getCatalog("PRODSELLER");
		expect(second.fromCache).toBe(true);
		expect(second.products).toHaveLength(1);
		expect(second.products[0]!.id).toBe(first.products[0]!.id);
		expect(fetchCatalogMock).toHaveBeenCalledTimes(1);
	});

	it("updates existing rows, inserts new rows, deduplicates duplicates, and marks removed products out of stock on live refresh without breaking catalog_items FKs", async () => {
		const provider = await registerProdSeller();
		fetchCatalogMock.mockResolvedValueOnce([
			{
				externalProductId: "sku_keep",
				name: "Keep Item",
				description: "Old desc",
				rawPriceUsd: new UsdAmount("5.00"),
				inStock: true,
				metadata: null,
			},
			{
				externalProductId: "sku_removed",
				name: "Removed Item",
				description: "Will be omitted",
				rawPriceUsd: new UsdAmount("7.00"),
				inStock: true,
				metadata: null,
			},
		]);

		const initial = await catalogService.getCatalog("PRODSELLER");
		const keptProduct = initial.products.find((p) => p.externalProductId === "sku_keep")!;
		const removedProduct = initial.products.find((p) => p.externalProductId === "sku_removed")!;

		// Link a catalog_item to sku_removed to verify FK integrity is preserved on refresh
		await db.insert(catalogItems).values({
			name: "Mapped Removed Item",
			usdPrice: "8.40",
			isActive: true,
			providerProductId: removedProduct.id,
		});

		// Refresh returns updated sku_keep (with duplicate id in payload) + new sku_new, omitting sku_removed
		fetchCatalogMock.mockResolvedValueOnce([
			{
				externalProductId: "sku_keep",
				name: "Keep Item Stale",
				description: "Stale",
				rawPriceUsd: new UsdAmount("5.00"),
				inStock: true,
				metadata: null,
			},
			{
				externalProductId: "sku_keep",
				name: "Keep Item Updated",
				description: "New desc",
				rawPriceUsd: new UsdAmount("6.25"),
				inStock: false,
				metadata: { updated: true },
			},
			{
				externalProductId: "sku_new",
				name: "New Item",
				description: "Freshly added",
				rawPriceUsd: new UsdAmount("2.50"),
				inStock: true,
				metadata: null,
			},
		]);

		const refreshed = await catalogService.getCatalog("PRODSELLER", { refresh: true });

		expect(fetchCatalogMock).toHaveBeenCalledTimes(2);
		expect(refreshed.fromCache).toBe(false);
		expect(refreshed.products).toHaveLength(3);

		const updatedKeep = refreshed.products.find((p) => p.externalProductId === "sku_keep")!;
		expect(updatedKeep.id).toBe(keptProduct.id);
		expect(updatedKeep.name).toBe("Keep Item Updated");
		expect(updatedKeep.description).toBe("New desc");
		expect(updatedKeep.rawPriceUsd.toFixed(2)).toBe("6.25");
		expect(updatedKeep.inStock).toBe(false);
		expect(updatedKeep.metadata).toEqual({ updated: true });

		const markedOutOfStock = refreshed.products.find((p) => p.externalProductId === "sku_removed")!;
		expect(markedOutOfStock.id).toBe(removedProduct.id);
		expect(markedOutOfStock.inStock).toBe(false);

		const insertedNew = refreshed.products.find((p) => p.externalProductId === "sku_new")!;
		expect(insertedNew.name).toBe("New Item");
		expect(insertedNew.inStock).toBe(true);
	});

	it("throws ProviderNotFoundError for unknown slug and enforces disabled-provider policy", async () => {
		await expect(catalogService.getCatalog("UNKNOWN_SLUG")).rejects.toThrow(ProviderNotFoundError);

		await registerProdSeller(false);
		await expect(catalogService.getCatalog("PRODSELLER")).rejects.toThrow(ProviderDisabledError);
		await expect(catalogService.getCatalog("PRODSELLER", { refresh: true })).rejects.toThrow(ProviderDisabledError);
		expect(fetchCatalogMock).not.toHaveBeenCalled();
	});

	it("returns cached products for a disabled provider when cache exists, while blocking live refresh", async () => {
		const provider = await registerProdSeller(true);
		fetchCatalogMock.mockResolvedValueOnce([
			{
				externalProductId: "cached_1",
				name: "Cached Product",
				description: "Still readable",
				rawPriceUsd: new UsdAmount("8.00"),
				inStock: true,
				metadata: null,
			},
		]);
		const first = await catalogService.getCatalog("PRODSELLER");

		await providerService.updateProvider(provider.id, { isEnabled: false });

		const cached = await catalogService.getCatalog("PRODSELLER");
		expect(cached.fromCache).toBe(true);
		expect(cached.products).toHaveLength(1);
		expect(fetchCatalogMock).toHaveBeenCalledTimes(1);

		await expect(catalogService.getCatalog("PRODSELLER", { refresh: true })).rejects.toThrow(ProviderDisabledError);
		expect(fetchCatalogMock).toHaveBeenCalledTimes(1);

		const byId = await catalogService.getProductWithProvider(first.products[0]!.id);
		expect(byId?.product.externalProductId).toBe("cached_1");
		expect(byId?.provider.slug).toBe("PRODSELLER");

		expect(await catalogService.getProductWithProvider("not-a-uuid")).toBeNull();
	});
});
