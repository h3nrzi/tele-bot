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

	async function registerDefaultProviders(providerService: ProviderService) {
		await providerService.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller Wholesale",
			apiKey: "psk_live_prod_111",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
			isEnabled: true,
		});

		await providerService.registerProvider({
			slug: "PIXVERIFY",
			name: "PixVerify",
			apiKey: "pk_live_pix_222",
			baseUrl: "https://pixverify.shop/api/v1",
			defaultMarginPct: "25.00",
			balanceThresholdUsd: "40.00",
			isEnabled: true,
		});
	}

	it("lists both ProdSeller and PixVerify with their respective live balances and enabled status on /providers", async () => {
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		await registerDefaultProviders(providerService);

		vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
			const urlStr = String(url);
			const headers = init?.headers as Headers;

			if (urlStr === "https://prodseller.com/v1/balance") {
				expect(headers.get("X-API-Key")).toBe("psk_live_prod_111");
				return new Response(JSON.stringify({ balance: 150.75 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}

			if (urlStr === "https://pixverify.shop/api/v1/profile") {
				expect(headers.get("X-API-Key")).toBe("pk_live_pix_222");
				return new Response(JSON.stringify({ balance: 88.25 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}

			return new Response("Not Found", { status: 404 });
		});

		const { bot, repliedMessages } = createTestBot();
		await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/providers"));

		expect(repliedMessages).toHaveLength(1);
		const reply = repliedMessages[0]!;
		expect(reply).toContain("ProdSeller Wholesale");
		expect(reply).toContain("PRODSELLER");
		expect(reply).toContain("$150.75");
		expect(reply).toContain("PixVerify");
		expect(reply).toContain("PIXVERIFY");
		expect(reply).toContain("$88.25");
		expect(reply).toContain("✅ فعال");
		expect(reply).not.toContain("هشدار: موجودی");
	});

	it("flags low-balance warning specifically on the under-threshold provider and skips disabled providers on /provider_balance", async () => {
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		await registerDefaultProviders(providerService);

		const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
			const urlStr = String(url);
			if (urlStr === "https://prodseller.com/v1/balance") {
				return new Response(JSON.stringify({ balance: 120.0 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (urlStr === "https://pixverify.shop/api/v1/profile") {
				return new Response(JSON.stringify({ balance: 12.5 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response("Not Found", { status: 404 });
		});

		const { bot, repliedMessages } = createTestBot();
		await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/provider_balance"));

		expect(repliedMessages).toHaveLength(1);
		const reply = repliedMessages[0]!;
		expect(reply).toContain("$120.00");
		expect(reply).toContain("$12.50");
		expect(reply).toContain("⚠️ *هشدار: موجودی ($12.50) کمتر از حداقل مجاز ($40.00) است!*");
		expect(reply).not.toContain("موجودی ($120.00)");

		// Now disable PIXVERIFY and verify it displays disabled status without querying PixVerify API
		const pix = await providerService.getBySlugOrThrow("PIXVERIFY");
		await providerService.updateProvider(pix.id, { isEnabled: false });
		fetchSpy.mockClear();

		await bot.handleUpdate(makeCommandUpdate(2, adminChatId, "/providers"));
		expect(repliedMessages).toHaveLength(2);
		const reply2 = repliedMessages[1]!;
		expect(reply2).toContain("⏸️ غیرفعال");
		expect(reply2).toContain("• موجودی زنده: —");
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(String(fetchSpy.mock.calls[0]![0])).toBe("https://prodseller.com/v1/balance");
	});

	it("isolates one provider error while displaying healthy provider balance and refreshes both on callback", async () => {
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		await registerDefaultProviders(providerService);

		let pixHealthy = false;
		vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
			const urlStr = String(url);
			if (urlStr === "https://prodseller.com/v1/balance") {
				return new Response(JSON.stringify({ balance: 95.0 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (urlStr === "https://pixverify.shop/api/v1/profile") {
				if (!pixHealthy) {
					return new Response("Forbidden", { status: 403 });
				}
				return new Response(JSON.stringify({ balance: 64.0 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response("Not Found", { status: 404 });
		});

		const { bot, repliedMessages, editedMessages } = createTestBot();
		await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/providers"));

		expect(repliedMessages).toHaveLength(1);
		expect(repliedMessages[0]).toContain("$95.00");
		expect(repliedMessages[0]).toContain("❌ خطا در دریافت");
		expect(repliedMessages[0]).toContain("403");

		// Recover PixVerify and tap refresh
		pixHealthy = true;
		await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, "providers:refresh"));

		expect(editedMessages).toHaveLength(1);
		expect(editedMessages[0]?.text).toContain("$95.00");
		expect(editedMessages[0]?.text).toContain("$64.00");
	});

	describe("Enhanced /providers setup buttons & per-provider management actions", () => {
		it("shows [➕ افزودن ارائه‌دهنده] button on /providers and /provider_balance when zero providers exist", async () => {
			const { bot, sentMessages } = createTestBot();

			await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/providers"));
			await bot.handleUpdate(makeCommandUpdate(2, adminChatId, "/provider_balance"));

			expect(sentMessages).toHaveLength(2);
			for (const msg of sentMessages) {
				expect(msg.text).toContain("هیچ ارائه‌دهنده‌ای (Provider) در سیستم ثبت نشده است");
				const buttons = msg.reply_markup?.inline_keyboard?.flat() ?? [];
				const addBtn = buttons.find((b: any) => b.callback_data === "provider:add");
				expect(addBtn).toBeDefined();
				expect(addBtn.text).toContain("افزودن ارائه‌دهنده");
			}
		});

		it("shows management buttons, add button when slugs remain, and hides add button when all slugs registered", async () => {
			const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
			const ps = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller Wholesale",
				apiKey: "psk_live_only_one_1234",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});

			vi.spyOn(globalThis, "fetch").mockResolvedValue(
				new Response(JSON.stringify({ balance: 80.0 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);

			const { bot, sentMessages } = createTestBot();
			await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/providers"));

			const partialButtons = sentMessages[0]!.reply_markup.inline_keyboard.flat();
			expect(
				partialButtons.some(
					(b: any) => b.callback_data === `provider:manage:${ps.id}` && b.text.includes("مدیریت ProdSeller Wholesale"),
				),
			).toBe(true);
			expect(partialButtons.some((b: any) => b.callback_data === "provider:add")).toBe(true);
			expect(partialButtons.some((b: any) => b.callback_data === "providers:refresh")).toBe(true);

			// Register remaining slug (PIXVERIFY)
			const pv = await providerService.registerProvider({
				slug: "PIXVERIFY",
				name: "PixVerify",
				apiKey: "pk_live_second_5678",
				baseUrl: "https://pixverify.shop/api/v1",
				defaultMarginPct: "25.00",
				balanceThresholdUsd: "40.00",
			});

			await bot.handleUpdate(makeCommandUpdate(2, adminChatId, "/providers"));
			const fullButtons = sentMessages[1]!.reply_markup.inline_keyboard.flat();
			expect(fullButtons.some((b: any) => b.callback_data === `provider:manage:${ps.id}`)).toBe(true);
			expect(fullButtons.some((b: any) => b.callback_data === `provider:manage:${pv.id}`)).toBe(true);
			expect(fullButtons.some((b: any) => b.callback_data === "provider:add")).toBe(false);
			expect(fullButtons.some((b: any) => b.callback_data === "providers:refresh")).toBe(true);
		});

		it("opens management card with masked API key, toggles isEnabled, and navigates back to /providers", async () => {
			const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
			const ps = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller Wholesale",
				apiKey: "psk_live_secret_9876",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
				isEnabled: true,
			});

			const { bot, editedMessages, answeredCallbackQueries } = createTestBot();

			// 1. Open management card
			await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, `provider:manage:${ps.id}`));
			expect(editedMessages).toHaveLength(1);
			const manageMsg = editedMessages[0]!;
			expect(manageMsg.text).toContain("ProdSeller Wholesale");
			expect(manageMsg.text).toContain("psk_••••9876");
			expect(manageMsg.text).not.toContain("psk_live_secret_9876");
			expect(manageMsg.text).toContain("✅ فعال");

			const manageBtns = manageMsg.reply_markup.inline_keyboard.flat();
			expect(
				manageBtns.some((b: any) => b.callback_data === `provider:toggle:${ps.id}` && b.text.includes("غیرفعال‌سازی")),
			).toBe(true);
			expect(manageBtns.some((b: any) => b.callback_data === `provider:edit:apiKey:${ps.id}`)).toBe(true);
			expect(manageBtns.some((b: any) => b.callback_data === `provider:edit:baseUrl:${ps.id}`)).toBe(true);
			expect(manageBtns.some((b: any) => b.callback_data === `provider:edit:margin:${ps.id}`)).toBe(true);
			expect(manageBtns.some((b: any) => b.callback_data === `provider:edit:threshold:${ps.id}`)).toBe(true);
			expect(manageBtns.some((b: any) => b.callback_data === "providers:list")).toBe(true);

			// 2. Toggle isEnabled to false
			await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, `provider:toggle:${ps.id}`));
			const disabled = await providerService.findById(ps.id);
			expect(disabled?.isEnabled).toBe(false);
			expect(editedMessages[1]!.text).toContain("⏸️ غیرفعال");
			expect(
				editedMessages[1]!.reply_markup.inline_keyboard
					.flat()
					.some((b: any) => b.callback_data === `provider:toggle:${ps.id}` && b.text.includes("فعال‌سازی")),
			).toBe(true);
			expect(answeredCallbackQueries[1]?.text).toContain("غیرفعال شد");

			// 3. Toggle isEnabled back to true
			await bot.handleUpdate(makeCallbackQueryUpdate(3, adminChatId, `provider:toggle:${ps.id}`));
			const reenabled = await providerService.findById(ps.id);
			expect(reenabled?.isEnabled).toBe(true);
			expect(editedMessages[2]!.text).toContain("✅ فعال");
			expect(answeredCallbackQueries[2]?.text).toContain("فعال شد");

			// 4. Return to /providers list
			vi.spyOn(globalThis, "fetch").mockResolvedValue(
				new Response(JSON.stringify({ balance: 111.0 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
			await bot.handleUpdate(makeCallbackQueryUpdate(4, adminChatId, "providers:list"));
			expect(editedMessages[3]!.text).toContain("$111.00");
		});

		it("denies non-admin users on provider management, toggle, list, and refresh callbacks", async () => {
			const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
			const ps = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				apiKey: "psk_live_secret_9876",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});

			const { bot, answeredCallbackQueries, editedMessages } = createTestBot();
			const callbacks = ["providers:refresh", "providers:list", `provider:manage:${ps.id}`, `provider:toggle:${ps.id}`];

			for (let i = 0; i < callbacks.length; i++) {
				await bot.handleUpdate(makeCallbackQueryUpdate(i + 1, nonAdminChatId, callbacks[i]!));
			}

			expect(editedMessages).toHaveLength(0);
			expect(answeredCallbackQueries).toHaveLength(callbacks.length);
			for (const answer of answeredCallbackQueries) {
				expect(answer.show_alert).toBe(true);
				expect(answer.text).toContain("دسترسی غیرمجاز");
			}
		});

		it("handles malformed provider UUIDs in manage and toggle callbacks without crashing", async () => {
			const { bot, answeredCallbackQueries } = createTestBot();

			await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, "provider:manage:not-a-uuid"));
			await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, "provider:toggle:not-a-uuid"));

			expect(answeredCallbackQueries).toHaveLength(2);
			expect(answeredCallbackQueries[0]!.show_alert).toBe(true);
			expect(answeredCallbackQueries[0]!.text).toContain("یافت نشد");
			expect(answeredCallbackQueries[1]!.show_alert).toBe(true);
			expect(answeredCallbackQueries[1]!.text).toContain("یافت نشد");
		});
	});
});
