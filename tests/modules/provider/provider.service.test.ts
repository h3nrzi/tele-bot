import { describe, it, expect, beforeEach } from "vitest";
import Decimal from "decimal.js";
import { UsdAmount } from "@/core/shared/money.vo";
import { setupTestDatabase } from "@tests/helpers/test-db";
import { ProviderService } from "@/modules/provider/provider.service";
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
});
