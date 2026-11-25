import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDatabase } from "@tests/helpers/test-db";
import { CredentialCryptoService } from "@/core/crypto/credential-crypto.service";
import { DrizzleProviderRepository } from "@/modules/provider/provider.repository";
import { ProviderService } from "@/modules/provider/provider.service";
import { providers } from "@/modules/provider/provider.schema";
import { InvalidProviderConfigError, ProviderNotFoundError } from "@/modules/provider/provider.errors";
import {
	maskApiKey,
	validateProviderName,
	validateProviderBaseUrl,
	parseBalanceThresholdInput,
	parseRateLimitRpmInput,
	getProviderDefaults,
} from "@/modules/provider/provider-config";

describe("Provider Config Validation, Masking, Management & .env Bootstrap", () => {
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

	describe("Pure config & masking helpers", () => {
		it("masks API keys without exposing full plaintext for long, medium, and short keys", () => {
			expect(maskApiKey("psk_live_secret_key_9876")).toBe("psk_••••9876");
			expect(maskApiKey("pk_live_123")).toBe("pk_••••23");
			expect(maskApiKey("short")).toBe("••••");
			expect(maskApiKey("12345678")).toBe("••••");
			expect(maskApiKey("   ")).toBe("");
		});

		it("validates provider names and rejects empty or >100 char names", () => {
			expect(validateProviderName("  ProdSeller  ")).toBe("ProdSeller");
			expect(validateProviderName("   ")).toBeNull();
			expect(validateProviderName("a".repeat(101))).toBeNull();
		});

		it("validates http/https base URLs and strips trailing slashes", () => {
			expect(validateProviderBaseUrl("https://prodseller.com/v1///")).toBe("https://prodseller.com/v1");
			expect(validateProviderBaseUrl("http://localhost:3000/api")).toBe("http://localhost:3000/api");
			expect(validateProviderBaseUrl("ftp://example.com")).toBeNull();
			expect(validateProviderBaseUrl("not a url")).toBeNull();
		});

		it("parses non-negative USD balance thresholds including Persian/Arabic digits", () => {
			expect(parseBalanceThresholdInput("50")).toBe("50.00");
			expect(parseBalanceThresholdInput("$25.5")).toBe("25.50");
			expect(parseBalanceThresholdInput("۰")).toBe("0.00");
			expect(parseBalanceThresholdInput("۷۵.۲۵")).toBe("75.25");
			expect(parseBalanceThresholdInput("-5")).toBeNull();
			expect(parseBalanceThresholdInput("abc")).toBeNull();
		});

		it("parses positive integer rate limits including Persian digits", () => {
			expect(parseRateLimitRpmInput("60")).toBe(60);
			expect(parseRateLimitRpmInput("۱۲۰")).toBe(120);
			expect(parseRateLimitRpmInput("0")).toBeNull();
			expect(parseRateLimitRpmInput("-10")).toBeNull();
			expect(parseRateLimitRpmInput("12.5")).toBeNull();
		});

		it("returns defaults for PRODSELLER and PIXVERIFY", () => {
			const ps = getProviderDefaults("PRODSELLER");
			expect(ps.defaultName).toBe("ProdSeller");
			expect(ps.defaultBaseUrl).toBe("https://prodseller.com/v1");
			expect(ps.defaultRateLimitRpm).toBe(60);

			const pv = getProviderDefaults("PIXVERIFY");
			expect(pv.defaultName).toBe("PixVerify");
			expect(pv.defaultBaseUrl).toBe("https://pixverify.shop/api/v1");
			expect(pv.defaultRateLimitRpm).toBe(60);
		});
	});

	describe("ProviderService management & validation", () => {
		it("lists unregistered slugs and updates as providers are registered", async () => {
			expect(await providerService.listAvailableSlugs()).toEqual(["PRODSELLER", "PIXVERIFY"]);

			await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				apiKey: "psk_test_11112222",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});

			expect(await providerService.listAvailableSlugs()).toEqual(["PIXVERIFY"]);

			await providerService.registerProvider({
				slug: "PIXVERIFY",
				name: "PixVerify",
				apiKey: "pk_test_33334444",
				baseUrl: "https://pixverify.shop/api/v1",
				defaultMarginPct: "25.00",
				balanceThresholdUsd: "50.00",
			});

			expect(await providerService.listAvailableSlugs()).toEqual([]);
		});

		it("toggles isEnabled via toggleEnabled and rejects unknown IDs", async () => {
			const created = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				apiKey: "psk_live_secret_9876",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
				isEnabled: true,
			});

			const disabled = await providerService.toggleEnabled(created.id);
			expect(disabled.isEnabled).toBe(false);

			const reenabled = await providerService.toggleEnabled(created.id);
			expect(reenabled.isEnabled).toBe(true);

			await expect(providerService.toggleEnabled("00000000-0000-0000-0000-000000000099")).rejects.toThrow(
				ProviderNotFoundError,
			);
			expect(await providerService.findById("not-a-uuid")).toBeNull();
			await expect(providerService.toggleEnabled("not-a-uuid")).rejects.toThrow(ProviderNotFoundError);
		});

		it("supports immediate encryptApiKeyPayload registration and rejects invalid encrypted payloads", async () => {
			const encryptedPayload = providerService.encryptApiKeyPayload("psk_pre_encrypted_7788");
			const created = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				encryptedApiKey: encryptedPayload,
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});

			expect(providerService.getDecryptedApiKey(created)).toBe("psk_pre_encrypted_7788");

			await expect(
				providerService.registerProvider({
					slug: "PIXVERIFY",
					name: "PixVerify",
					encryptedApiKey: JSON.stringify({ ciphertext: "bad", iv: "bad", tag: "bad" }),
					baseUrl: "https://pixverify.shop/api/v1",
					defaultMarginPct: "25.00",
					balanceThresholdUsd: "50.00",
				}),
			).rejects.toThrow();
		});

		it("returns masked API key via getMaskedApiKey and validates register/update inputs", async () => {
			await expect(
				providerService.registerProvider({
					slug: "PRODSELLER",
					name: "ProdSeller",
					apiKey: "psk_live_key",
					baseUrl: "ftp://invalid.example.com",
					defaultMarginPct: "20.00",
					balanceThresholdUsd: "50.00",
				}),
			).rejects.toThrow(InvalidProviderConfigError);

			const created = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				apiKey: "psk_live_secret_9876",
				baseUrl: "https://prodseller.com/v1/",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});

			expect(created.baseUrl).toBe("https://prodseller.com/v1");
			expect(providerService.getMaskedApiKey(created)).toBe("psk_••••9876");

			// Re-encrypt new API key via updateProvider
			const updated = await providerService.updateProvider(created.id, {
				apiKey: "psk_rotated_key_1234",
				baseUrl: "https://alt.prodseller.com/v2/",
				defaultMarginPct: "32.5",
				balanceThresholdUsd: "80",
			});

			expect(updated.baseUrl).toBe("https://alt.prodseller.com/v2");
			expect(updated.defaultMarginPct.toFixed(2)).toBe("32.50");
			expect(updated.balanceThresholdUsd.toFixed(2)).toBe("80.00");
			expect(providerService.getDecryptedApiKey(updated)).toBe("psk_rotated_key_1234");
			expect(providerService.getMaskedApiKey(updated)).toBe("psk_••••1234");
		});
	});

	describe("Idempotent .env startup bootstrap", () => {
		it("does nothing when no provider API keys are present in env", async () => {
			const result = await providerService.bootstrapFromEnv({});
			expect(result).toEqual({ registered: [], skipped: [], failed: [] });
			expect(await providerService.listAll()).toHaveLength(0);
		});

		it("registers missing providers from env with defaults and optional overrides", async () => {
			const result = await providerService.bootstrapFromEnv({
				PRODSELLER_API_KEY: "psk_env_secret_1111",
				PIXVERIFY_API_KEY: "pk_env_secret_2222",
				PIXVERIFY_BASE_URL: "https://custom.pixverify.shop/api/v2/",
				PIXVERIFY_DEFAULT_MARGIN_PCT: "30",
				PIXVERIFY_BALANCE_THRESHOLD_USD: "75.50",
			});

			expect(result).toEqual({
				registered: ["PRODSELLER", "PIXVERIFY"],
				skipped: [],
				failed: [],
			});

			const ps = await providerService.getBySlugOrThrow("PRODSELLER");
			expect(ps.name).toBe("ProdSeller");
			expect(ps.baseUrl).toBe("https://prodseller.com/v1");
			expect(ps.defaultMarginPct.toFixed(2)).toBe("20.00");
			expect(ps.balanceThresholdUsd.toFixed(2)).toBe("50.00");
			expect(ps.rateLimitRpm).toBe(60);
			expect(providerService.getDecryptedApiKey(ps)).toBe("psk_env_secret_1111");

			const pv = await providerService.getBySlugOrThrow("PIXVERIFY");
			expect(pv.name).toBe("PixVerify");
			expect(pv.baseUrl).toBe("https://custom.pixverify.shop/api/v2");
			expect(pv.defaultMarginPct.toFixed(2)).toBe("30.00");
			expect(pv.balanceThresholdUsd.toFixed(2)).toBe("75.50");
			expect(providerService.getDecryptedApiKey(pv)).toBe("pk_env_secret_2222");

			// Verify encrypted at rest
			const [row] = await db.select().from(providers).where(eq(providers.id, pv.id));
			expect(row!.encryptedApiKey).not.toContain("pk_env_secret_2222");
		});

		it("is idempotent across restarts and never overwrites Admin-edited DB configurations", async () => {
			await providerService.bootstrapFromEnv({
				PRODSELLER_API_KEY: "psk_env_initial_1111",
				PRODSELLER_DEFAULT_MARGIN_PCT: "15",
			});

			// Simulate Admin editing PRODSELLER via Telegram
			const existing = await providerService.getBySlugOrThrow("PRODSELLER");
			await providerService.updateProvider(existing.id, {
				name: "Admin Custom ProdSeller",
				apiKey: "psk_admin_rotated_9999",
				baseUrl: "https://admin-edited.example.com/v1",
				defaultMarginPct: "42.00",
				balanceThresholdUsd: "120.00",
				isEnabled: false,
			});

			// Re-run bootstrap with old env values + newly added PIXVERIFY
			const secondRun = await providerService.bootstrapFromEnv({
				PRODSELLER_API_KEY: "psk_env_initial_1111",
				PRODSELLER_BASE_URL: "https://prodseller.com/v1",
				PRODSELLER_DEFAULT_MARGIN_PCT: "15",
				PRODSELLER_BALANCE_THRESHOLD_USD: "25",
				PIXVERIFY_API_KEY: "pk_env_new_5555",
			});

			expect(secondRun).toEqual({
				registered: ["PIXVERIFY"],
				skipped: ["PRODSELLER"],
				failed: [],
			});

			// Admin edits must remain completely untouched
			const afterRestart = await providerService.getBySlugOrThrow("PRODSELLER");
			expect(afterRestart.name).toBe("Admin Custom ProdSeller");
			expect(afterRestart.baseUrl).toBe("https://admin-edited.example.com/v1");
			expect(afterRestart.defaultMarginPct.toFixed(2)).toBe("42.00");
			expect(afterRestart.balanceThresholdUsd.toFixed(2)).toBe("120.00");
			expect(afterRestart.isEnabled).toBe(false);
			expect(providerService.getDecryptedApiKey(afterRestart)).toBe("psk_admin_rotated_9999");
		});

		it("isolates invalid env config on one provider so valid providers still bootstrap", async () => {
			const result = await providerService.bootstrapFromEnv({
				PRODSELLER_API_KEY: "psk_env_initial_1111",
				PRODSELLER_BASE_URL: "ftp://invalid-url",
				PIXVERIFY_API_KEY: "pk_env_valid_2222",
			});

			expect(result.registered).toEqual(["PIXVERIFY"]);
			expect(result.skipped).toEqual([]);
			expect(result.failed).toHaveLength(1);
			expect(result.failed[0]!.slug).toBe("PRODSELLER");

			expect(await providerService.findBySlug("PRODSELLER")).toBeNull();
			expect(await providerService.findBySlug("PIXVERIFY")).not.toBeNull();
		});
	});
});
