import { describe, it, expect, beforeEach, vi } from "vitest";
import Decimal from "decimal.js";
import { UsdAmount } from "@/core/shared/money.vo";
import { setupTestDatabase } from "@tests/helpers/test-db";
import { ProviderService } from "@/modules/provider/provider.service";
import { ProviderRegistry } from "@/modules/provider/provider.registry";
import { ProdSellerClient } from "@/modules/provider/clients/prodseller.client";
import { PixVerifyClient } from "@/modules/provider/clients/pixverify.client";
import { DrizzleProviderRepository } from "@/modules/provider/provider.repository";
import { CredentialCryptoService } from "@/core/crypto/credential-crypto.service";
import {
	DuplicateProviderSlugError,
	ProviderCryptoError,
	ProviderNotFoundError,
} from "@/modules/provider/provider.errors";
import { DomainError } from "@/core/shared/domain.error";
import { providers } from "@/modules/provider/provider.schema";
import { eq } from "drizzle-orm";
import { Provider } from "@/modules/provider/provider.entity";

describe("ProviderService & Encrypted Key Storage", () => {
	const { db } = setupTestDatabase();
	const validKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
	let cryptoService: CredentialCryptoService;
	let providerRepo: DrizzleProviderRepository;
	let providerService: ProviderService;

	beforeEach(() => {
		cryptoService = new CredentialCryptoService(validKey);
		providerRepo = new DrizzleProviderRepository(db);
		providerService = new ProviderService(db, providerRepo, cryptoService);
	});

	it("registers a provider with API key encrypted at rest", async () => {
		const plainKey = "psk_live_test_api_key_999";
		const provider = await providerService.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller Wholesale",
			apiKey: plainKey,
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
			rateLimitRpm: 60,
			isEnabled: true,
		});

		expect(provider.id).toBeDefined();
		expect(provider.slug).toBe("PRODSELLER");
		expect(provider.name).toBe("ProdSeller Wholesale");
		expect(provider.baseUrl).toBe("https://prodseller.com/v1");
		expect(provider.defaultMarginPct.toString()).toBe("20");
		expect(provider.balanceThresholdUsd.toFixed()).toBe("50.00");
		expect(provider.rateLimitRpm).toBe(60);
		expect(provider.isEnabled).toBe(true);

		// Verify database row has ciphertext and not plaintext
		const [row] = await db.select().from(providers).where(eq(providers.id, provider.id));
		expect(row).toBeDefined();
		expect(row!.encryptedApiKey).not.toBe(plainKey);
		expect(row!.encryptedApiKey).not.toContain("psk_live_test");

		const parsedJson = JSON.parse(row!.encryptedApiKey);
		expect(parsedJson.ciphertext).toBeDefined();
		expect(parsedJson.iv).toBeDefined();
		expect(parsedJson.tag).toBeDefined();

		// Decryption should restore original key
		const decrypted = providerService.getDecryptedApiKey(provider);
		expect(decrypted).toBe(plainKey);
	});

	it("prevents duplicate provider registration with the same slug", async () => {
		await providerService.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller Primary",
			apiKey: "key-1",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "15.00",
			balanceThresholdUsd: "30.00",
		});

		await expect(
			providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller Duplicate",
				apiKey: "key-2",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			}),
		).rejects.toThrow(DuplicateProviderSlugError);
	});

	it("fails safely with domain error ProviderCryptoError when ciphertext is corrupted", async () => {
		const provider = await providerService.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller Wholesale",
			apiKey: "psk_valid_key",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
		});

		// Tamper with the ciphertext in the database
		const parsed = JSON.parse(provider.encryptedApiKey);
		parsed.ciphertext = "ff".repeat(parsed.ciphertext.length / 2); // corrupt ciphertext
		const tamperedJson = JSON.stringify(parsed);

		const corruptedProvider = Provider.fromRow({
			id: provider.id,
			slug: provider.slug,
			name: provider.name,
			encryptedApiKey: tamperedJson,
			baseUrl: provider.baseUrl,
			defaultMarginPct: provider.defaultMarginPct.toFixed(2),
			balanceThresholdUsd: provider.balanceThresholdUsd.toFixed(2),
			rateLimitRpm: provider.rateLimitRpm,
			isEnabled: provider.isEnabled,
			createdAt: provider.createdAt,
			updatedAt: provider.updatedAt,
		});

		expect(() => providerService.getDecryptedApiKey(corruptedProvider)).toThrow(ProviderCryptoError);
		try {
			providerService.getDecryptedApiKey(corruptedProvider);
		} catch (error) {
			expect(error instanceof DomainError).toBe(true);
			expect((error as DomainError).code).toBe("PROVIDER_CRYPTO_ERROR");
		}
	});

	it("fails safely with ProviderCryptoError when encryptedApiKey is malformed JSON", () => {
		const corruptedProvider = Provider.create({
			id: "test-id",
			slug: "PRODSELLER",
			name: "ProdSeller",
			encryptedApiKey: "not-json-content",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: new Decimal("20"),
			balanceThresholdUsd: new UsdAmount("50.00"),
			rateLimitRpm: 60,
			isEnabled: true,
			createdAt: new Date(),
			updatedAt: new Date(),
		});

		expect(() => providerService.getDecryptedApiKey(corruptedProvider)).toThrow(ProviderCryptoError);
	});

	it("fails safely with ProviderCryptoError when crypto service is not configured", () => {
		const serviceWithoutCrypto = new ProviderService(db, providerRepo, undefined);
		const provider = Provider.create({
			id: "test-id",
			slug: "PRODSELLER",
			name: "ProdSeller",
			encryptedApiKey: JSON.stringify({ ciphertext: "abc", iv: "123", tag: "def" }),
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: new Decimal("20"),
			balanceThresholdUsd: new UsdAmount("50.00"),
			rateLimitRpm: 60,
			isEnabled: true,
			createdAt: new Date(),
			updatedAt: new Date(),
		});

		expect(() => serviceWithoutCrypto.getDecryptedApiKey(provider)).toThrow(ProviderCryptoError);
	});

	it("lists enabled providers and updates provider attributes", async () => {
		const p1 = await providerService.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller",
			apiKey: "key-1",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
			isEnabled: true,
		});

		const p2 = await providerService.registerProvider({
			slug: "PIXVERIFY",
			name: "PixVerify",
			apiKey: "key-2",
			baseUrl: "https://pixverify.shop/api/v1",
			defaultMarginPct: "25.00",
			balanceThresholdUsd: "100.00",
			isEnabled: false,
		});

		const all = await providerService.listAll();
		expect(all).toHaveLength(2);

		const enabled = await providerService.listEnabled();
		expect(enabled).toHaveLength(1);
		expect(enabled[0]!.slug).toBe("PRODSELLER");

		// Update p1 margin and balance threshold
		const updated = await providerService.updateProvider(p1.id, {
			defaultMarginPct: "30.00",
			balanceThresholdUsd: "75.00",
		});
		expect(updated.defaultMarginPct.toString()).toBe("30");
		expect(updated.balanceThresholdUsd.toFixed()).toBe("75.00");
	});

	it("registers PIXVERIFY with encrypted API key and resolves PixVerifyClient and ProdSellerClient via ProviderRegistry", async () => {
		const registry = new ProviderRegistry();
		const service = new ProviderService(db, providerRepo, cryptoService, registry);

		await service.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller Wholesale",
			apiKey: "psk_live_abc",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
		});

		const pixVerify = await service.registerProvider({
			slug: "PIXVERIFY",
			name: "PixVerify",
			apiKey: "pk_live_xyz_secret",
			baseUrl: "https://pixverify.shop/api/v1",
			defaultMarginPct: "25.00",
			balanceThresholdUsd: "40.00",
		});

		const [row] = await db.select().from(providers).where(eq(providers.id, pixVerify.id));
		expect(row?.encryptedApiKey).not.toContain("pk_live_xyz_secret");
		expect(service.getDecryptedApiKey(pixVerify)).toBe("pk_live_xyz_secret");

		const prodClient = await service.getClient("PRODSELLER");
		const pixClient = await service.getClient("PIXVERIFY");

		expect(prodClient).toBeInstanceOf(ProdSellerClient);
		expect(pixClient).toBeInstanceOf(PixVerifyClient);
	});

	it("queries balances concurrently across enabled providers and skips disabled providers", async () => {
		const started: string[] = [];
		let resolveProd!: (val: UsdAmount) => void;
		let resolvePix!: (val: UsdAmount) => void;
		const prodPromise = new Promise<UsdAmount>((r) => {
			resolveProd = r;
		});
		const pixPromise = new Promise<UsdAmount>((r) => {
			resolvePix = r;
		});

		const registry = ProviderRegistry.createEmpty()
			.register("PRODSELLER", () => ({
				getBalance: () => {
					started.push("PRODSELLER");
					return prodPromise;
				},
				fetchCatalog: async () => [],
			}))
			.register("PIXVERIFY", () => ({
				getBalance: () => {
					started.push("PIXVERIFY");
					return pixPromise;
				},
				fetchCatalog: async () => [],
			}));

		const service = new ProviderService(db, providerRepo, cryptoService, registry);

		await service.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller",
			apiKey: "psk_1",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
			isEnabled: true,
		});

		await service.registerProvider({
			slug: "PIXVERIFY",
			name: "PixVerify",
			apiKey: "pk_2",
			baseUrl: "https://pixverify.shop/api/v1",
			defaultMarginPct: "25.00",
			balanceThresholdUsd: "30.00",
			isEnabled: true,
		});

		const overviewPromise = service.getProvidersOverview();

		// Wait one tick for async listAll() to resolve and kick off concurrent client calls
		await new Promise((r) => setTimeout(r, 20));
		expect(started).toEqual(["PRODSELLER", "PIXVERIFY"]);

		resolveProd(new UsdAmount("100.00"));
		resolvePix(new UsdAmount("15.00"));

		const overviews = await overviewPromise;
		expect(overviews).toHaveLength(2);
		expect(overviews[0]!.provider.slug).toBe("PRODSELLER");
		expect(overviews[0]!.balance?.toFixed(2)).toBe("100.00");
		expect(overviews[0]!.isLow).toBe(false);

		expect(overviews[1]!.provider.slug).toBe("PIXVERIFY");
		expect(overviews[1]!.balance?.toFixed(2)).toBe("15.00");
		expect(overviews[1]!.isLow).toBe(true);
	});

	it("isolates individual provider errors and skips disabled providers in getProvidersOverview()", async () => {
		const pixSpy = vi.fn();
		const registry = ProviderRegistry.createEmpty()
			.register("PRODSELLER", () => ({
				getBalance: async () => new UsdAmount("75.00"),
				fetchCatalog: async () => [],
			}))
			.register("PIXVERIFY", () => ({
				getBalance: pixSpy,
				fetchCatalog: async () => [],
			}));

		const service = new ProviderService(db, providerRepo, cryptoService, registry);

		await service.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller",
			apiKey: "psk_1",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
			isEnabled: true,
		});

		const pix = await service.registerProvider({
			slug: "PIXVERIFY",
			name: "PixVerify",
			apiKey: "pk_2",
			baseUrl: "https://pixverify.shop/api/v1",
			defaultMarginPct: "25.00",
			balanceThresholdUsd: "30.00",
			isEnabled: false,
		});

		const disabledOverviews = await service.getProvidersOverview();
		expect(pixSpy).not.toHaveBeenCalled();
		expect(disabledOverviews[1]!.balance).toBeUndefined();
		expect(disabledOverviews[1]!.error).toBeUndefined();

		// Enable PIXVERIFY and simulate failure while PRODSELLER succeeds
		await service.updateProvider(pix.id, { isEnabled: true });
		pixSpy.mockRejectedValueOnce(new Error("PixVerify API server error (500)"));

		const mixedOverviews = await service.getProvidersOverview();
		expect(mixedOverviews[0]!.balance?.toFixed(2)).toBe("75.00");
		expect(mixedOverviews[1]!.balance).toBeUndefined();
		expect(mixedOverviews[1]!.error).toContain("500");
	});
});
