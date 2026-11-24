import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setupTestDatabase } from "@tests/helpers/test-db";
import { createMockFetch, type MockEditedMessage, type MockAnsweredCallbackQuery } from "@tests/helpers/mock-context";
import { createBot } from "@/bot/bot";
import { TOKENS } from "@/core/di/tokens";
import { ProviderService } from "@/modules/provider/provider.service";
import { CredentialCryptoService } from "@/core/crypto/credential-crypto.service";

describe("/providers & /provider_balance Admin Commands", () => {
	const { db, container } = setupTestDatabase();
	const adminChatId = 111222333;
	const nonAdminChatId = 999888777;
	const validCryptoKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
	const originalEnv = { ...process.env };

	beforeEach(() => {
		process.env.ADMIN_IDS = `${adminChatId}`;
		process.env.CREDENTIALS_ENCRYPTION_KEY = validCryptoKey;
	});

	afterEach(() => {
		process.env = { ...originalEnv };
		vi.restoreAllMocks();
	});

	function makeCommandUpdate(updateId: number, chatId: number, text: string) {
		const commandLength = text.indexOf(" ") > 0 ? text.indexOf(" ") : text.length;
		return {
			update_id: updateId,
			message: {
				message_id: updateId,
				date: Math.floor(Date.now() / 1000),
				chat: { id: chatId, type: "private", first_name: "Admin" },
				from: { id: chatId, is_bot: false, first_name: "Admin" },
				text,
				entities: [{ offset: 0, length: commandLength, type: "bot_command" }],
			},
		} as any;
	}

	function makeCallbackQueryUpdate(updateId: number, chatId: number, data: string, messageId = 10) {
		return {
			update_id: updateId,
			callback_query: {
				id: `cq_${updateId}`,
				from: { id: chatId, is_bot: false, first_name: "Admin" },
				data,
				message: {
					message_id: messageId,
					date: Math.floor(Date.now() / 1000),
					chat: { id: chatId, type: "private" },
					text: "🔌 ارائه‌دهندگان",
				},
			},
		} as any;
	}

	function createTestBot() {
		const repliedMessages: string[] = [];
		const editedMessages: MockEditedMessage[] = [];
		const answeredCallbackQueries: MockAnsweredCallbackQuery[] = [];
		const sentMessages: any[] = [];

		const { fetch: mockTelegramFetch } = createMockFetch(
			repliedMessages,
			[],
			editedMessages,
			answeredCallbackQueries,
			sentMessages,
		);

		const bot = createBot({
			token: "test_token",
			dbClient: db,
			adminIds: `${adminChatId}`,
			client: {
				fetch: mockTelegramFetch,
			},
			botInfo: {
				id: 1000,
				is_bot: true,
				first_name: "TeleBot",
				username: "tele_bot",
				can_join_groups: true,
				can_read_all_group_messages: false,
				supports_inline_queries: false,
			} as any,
		});

		return {
			bot,
			repliedMessages,
			editedMessages,
			answeredCallbackQueries,
			sentMessages,
		};
	}

	it("denies access to non-admin users running /providers", async () => {
		const { bot, repliedMessages } = createTestBot();

		await bot.handleUpdate(makeCommandUpdate(1, nonAdminChatId, "/providers"));

		expect(repliedMessages).toHaveLength(1);
		expect(repliedMessages[0]).toContain("دسترسی غیرمجاز");
	});

	it("denies access to non-admin users running /provider_balance", async () => {
		const { bot, repliedMessages } = createTestBot();

		await bot.handleUpdate(makeCommandUpdate(1, nonAdminChatId, "/provider_balance"));

		expect(repliedMessages).toHaveLength(1);
		expect(repliedMessages[0]).toContain("دسترسی غیرمجاز");
	});

	it("displays empty state when no providers are registered", async () => {
		const { bot, repliedMessages } = createTestBot();

		await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/providers"));

		expect(repliedMessages).toHaveLength(1);
		expect(repliedMessages[0]).toContain("هیچ ارائه‌دهنده‌ای (Provider) در سیستم ثبت نشده است");
	});

	it("retrieves and displays live ProdSeller balance when balance is above threshold", async () => {
		const cryptoService = new CredentialCryptoService(validCryptoKey);
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);

		// Register ProdSeller with threshold $50.00
		await providerService.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller Wholesale",
			apiKey: "psk_live_test_12345",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
			rateLimitRpm: 60,
			isEnabled: true,
		});

		// Mock external ProdSeller HTTP balance endpoint
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
			if (String(url).includes("prodseller.com/v1/balance")) {
				expect(init?.headers).toBeDefined();
				const headers = init?.headers as Headers;
				expect(headers.get("X-API-Key")).toBe("psk_live_test_12345");

				return new Response(
					JSON.stringify({
						balance: 150.75,
						currency: "USDT",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response("Not Found", { status: 404 });
		});

		const { bot, repliedMessages } = createTestBot();

		await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/providers"));

		expect(repliedMessages).toHaveLength(1);
		const reply = repliedMessages[0]!;
		expect(reply).toContain("ProdSeller Wholesale");
		expect(reply).toContain("PRODSELLER");
		expect(reply).toContain("فعال");
		expect(reply).toContain("20.00%");
		expect(reply).toContain("$50.00");
		expect(reply).toContain("$150.75");
		// No low balance alert warning since $150.75 >= $50.00
		expect(reply).not.toContain("هشدار: موجودی");
	});

	it("dispatches warning alert when live balance is below configured threshold", async () => {
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);

		await providerService.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller Wholesale",
			apiKey: "psk_live_test_12345",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
			rateLimitRpm: 60,
			isEnabled: true,
		});

		// Balance is $18.50, which is below the $50.00 threshold
		vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
			if (String(url).includes("prodseller.com/v1/balance")) {
				return new Response(
					JSON.stringify({
						balance: 18.5,
						currency: "USDT",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response("Not Found", { status: 404 });
		});

		const { bot, repliedMessages } = createTestBot();

		await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/provider_balance"));

		expect(repliedMessages).toHaveLength(1);
		const reply = repliedMessages[0]!;
		expect(reply).toContain("$18.50");
		// Warning alert must be present
		expect(reply).toContain("⚠️ *هشدار: موجودی ($18.50) کمتر از حداقل مجاز ($50.00) است!*");
	});

	it("handles provider API error gracefully and displays error text without crashing", async () => {
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);

		await providerService.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller Wholesale",
			apiKey: "psk_invalid_key",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
			isEnabled: true,
		});

		// External API returns 401 Unauthorized
		vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
			if (String(url).includes("prodseller.com/v1/balance")) {
				return new Response("Invalid API Key", {
					status: 401,
					statusText: "Unauthorized",
				});
			}
			return new Response("Not Found", { status: 404 });
		});

		const { bot, repliedMessages } = createTestBot();

		await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/providers"));

		expect(repliedMessages).toHaveLength(1);
		const reply = repliedMessages[0]!;
		expect(reply).toContain("ProdSeller Wholesale");
		expect(reply).toContain("❌ خطا در دریافت");
		expect(reply).toContain("authentication failed");
	});

	it("refreshes balance on providers:refresh callback query", async () => {
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);

		await providerService.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller Wholesale",
			apiKey: "psk_live_test_12345",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
			isEnabled: true,
		});

		vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
			if (String(url).includes("prodseller.com/v1/balance")) {
				return new Response(JSON.stringify({ balance: 99.0 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response("Not Found", { status: 404 });
		});

		const { bot, editedMessages, answeredCallbackQueries } = createTestBot();

		await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, "providers:refresh"));

		expect(editedMessages).toHaveLength(1);
		expect(editedMessages[0]?.text).toContain("$99.00");
		expect(answeredCallbackQueries).toHaveLength(1);
		expect(answeredCallbackQueries[0]?.text).toContain("به‌روزرسانی شد");
	});
});
