import "reflect-metadata";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupTestDatabase } from "@tests/helpers/test-db";
import { TOKENS } from "@/core/di/tokens";
import { ProviderService } from "@/modules/provider/provider.service";
import type { IProviderProductRepository } from "@/modules/provider/provider-product.repository.interface";
import { CatalogService } from "@/modules/catalog/catalog.service";
import { UsdAmount } from "@/core/shared/money.vo";
import {
	InvalidDeliveryTemplateError,
	InvalidResellerMarginError,
	ProviderProductNotFoundError,
} from "@/modules/provider/provider.errors";
import {
	ProviderMappingService,
	calculateResellerPrice,
	parseResellerMarginInput,
} from "@/modules/provider/provider-mapping.service";

describe("ProviderMappingService (Integration & Pricing)", () => {
	const { container } = setupTestDatabase();
	const originalEnv = { ...process.env };
	const validCryptoKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

	let providerService: ProviderService;
	let providerProductRepo: IProviderProductRepository;
	let catalogService: CatalogService;
	let mappingService: ProviderMappingService;

	beforeEach(() => {
		process.env.CREDENTIALS_ENCRYPTION_KEY = validCryptoKey;
		providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		providerProductRepo = container.resolve<IProviderProductRepository>(TOKENS.ProviderProductRepository);
		catalogService = container.resolve<CatalogService>(TOKENS.CatalogService);
		mappingService = container.resolve<ProviderMappingService>(TOKENS.ProviderMappingService);
	});

	afterEach(() => {
		process.env = { ...originalEnv };
	});

	describe("Pricing & Margin Helpers", () => {
		it("calculates buyer price with Decimal precision and half-up rounding", () => {
			expect(calculateResellerPrice("9.50", "20.00").toFixed(2)).toBe("11.40");
			expect(calculateResellerPrice("3.33", "10.00").toFixed(2)).toBe("3.66");
			expect(calculateResellerPrice("3.35", "15.00").toFixed(2)).toBe("3.85");
			expect(calculateResellerPrice("10.00", "0").toFixed(2)).toBe("10.00");
		});

		it("parses localized Persian/Arabic digits and rejects invalid margins", () => {
			expect(parseResellerMarginInput("۲۵٪")).toBe("25.00");
			expect(parseResellerMarginInput(" 12.5 % ")).toBe("12.50");
			expect(parseResellerMarginInput("٠")).toBe("0.00");
			expect(parseResellerMarginInput("-5")).toBeNull();
			expect(parseResellerMarginInput("1000")).toBeNull();
			expect(parseResellerMarginInput("12.345")).toBeNull();
			expect(parseResellerMarginInput("abc")).toBeNull();
		});
	});

	describe("mapProductToCatalog()", () => {
		it("creates an active CatalogItem using provider default margin and persisted deliveryTemplate", async () => {
			const provider = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				apiKey: "psk_test_123",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});

			const [product] = await providerProductRepo.upsertCatalog(provider.id, [
				{
					externalProductId: "ps_win11_pro",
					name: "Windows 11 Pro Retail Key",
					description: "Instant license key",
					rawPriceUsd: new UsdAmount("4.50"),
					inStock: true,
					metadata: null,
				},
			]);

			const result = await mappingService.mapProductToCatalog({
				providerProductId: product!.id,
				deliveryTemplate: "🎉 سرویس تحویل شد:\nکد فعال‌سازی: {{key}}",
			});

			expect(result.catalogItem.id).toBeDefined();
			expect(result.catalogItem.name).toBe("Windows 11 Pro Retail Key");
			expect(result.catalogItem.usdPrice).toBe("5.40"); // 4.50 * 1.20
			expect(result.catalogItem.isActive).toBe(true);
			expect(result.catalogItem.providerProductId).toBe(product!.id);
			expect(result.catalogItem.fulfillmentStrategy).toBe("PROVIDER_FULFILLMENT");
			expect(result.catalogItem.catalogType).toBe("STATIC_DELIVERY");
			expect(result.catalogItem.requirementConfig).toEqual({
				deliveryTemplate: "🎉 سرویس تحویل شد:\nکد فعال‌سازی: {{key}}",
			});
			expect(result.preview.renderedSample).toContain("XXXX-YYYY-ZZZZ-1234");

			const activeItems = await catalogService.listActive();
			expect(activeItems.some((item) => item.id === result.catalogItem.id)).toBe(true);
		});

		it("applies custom marginOverridePct and custom display name when provided", async () => {
			const provider = await providerService.registerProvider({
				slug: "PIXVERIFY",
				name: "PixVerify",
				apiKey: "pk_live_123",
				baseUrl: "https://pixverify.shop/api/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "40.00",
			});

			const [product] = await providerProductRepo.upsertCatalog(provider.id, [
				{
					externalProductId: "pv_gpt_plus",
					name: "ChatGPT Plus Pre-stocked",
					description: "Monthly shared account",
					rawPriceUsd: new UsdAmount("8.00"),
					inStock: true,
					metadata: { serviceType: "shop" },
				},
			]);

			const result = await mappingService.mapProductToCatalog({
				providerProductId: product!.id,
				customName: "اکانت اختصاصی ChatGPT Plus",
				marginOverridePct: "35",
				deliveryTemplate: "ایمیل: {{email}}\nرمز عبور: {{password}}",
			});

			expect(result.catalogItem.name).toBe("اکانت اختصاصی ChatGPT Plus");
			expect(result.catalogItem.usdPrice).toBe("10.80"); // 8.00 * 1.35
			expect(result.catalogItem.requirementConfig).toEqual({
				deliveryTemplate: "ایمیل: {{email}}\nرمز عبور: {{password}}",
				marginOverridePct: 35,
			});
			expect(result.preview.isMarginOverride).toBe(true);
			expect(result.preview.marginPct).toBe("35.00");
			expect(result.preview.renderedSample).toContain("account@example.com");
		});

		it("creates out-of-stock provider items as inactive and supports explicit productType override", async () => {
			const provider = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				apiKey: "psk_test_123",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});

			const [product] = await providerProductRepo.upsertCatalog(provider.id, [
				{
					externalProductId: "ps_oos_acc",
					name: "Out of Stock Account",
					description: null,
					rawPriceUsd: new UsdAmount("5.00"),
					inStock: false,
					metadata: null,
				},
			]);

			const result = await mappingService.mapProductToCatalog({
				providerProductId: product!.id,
				productType: "SHOP_ACCOUNT",
				deliveryTemplate: "ایمیل: {{email}}\nرمز عبور: {{password}}",
			});

			expect(result.catalogItem.isActive).toBe(false);
			const activeItems = await catalogService.listActive();
			expect(activeItems.some((item) => item.id === result.catalogItem.id)).toBe(false);
		});

		it("rejects unknown productId, invalid margin overrides, and invalid delivery templates", async () => {
			await expect(
				mappingService.mapProductToCatalog({
					providerProductId: "00000000-0000-0000-0000-000000000099",
					deliveryTemplate: "{{key}}",
				}),
			).rejects.toThrow(ProviderProductNotFoundError);

			const provider = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				apiKey: "psk_test_123",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});
			const [product] = await providerProductRepo.upsertCatalog(provider.id, [
				{
					externalProductId: "ps_key",
					name: "Key Item",
					description: null,
					rawPriceUsd: new UsdAmount("5.00"),
					inStock: true,
					metadata: null,
				},
			]);

			await expect(
				mappingService.mapProductToCatalog({
					providerProductId: product!.id,
					marginOverridePct: "-10",
					deliveryTemplate: "Key: {{key}}",
				}),
			).rejects.toThrow(InvalidResellerMarginError);

			await expect(
				mappingService.mapProductToCatalog({
					providerProductId: product!.id,
					deliveryTemplate: "Plain text without placeholder",
				}),
			).rejects.toThrow(InvalidDeliveryTemplateError);
		});
	});
});
