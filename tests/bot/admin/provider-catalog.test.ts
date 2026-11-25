import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setupTestDatabase } from "@tests/helpers/test-db";
import { createMockFetch, type MockEditedMessage, type MockAnsweredCallbackQuery } from "@tests/helpers/mock-context";
import { createBot } from "@/bot/bot";
import { TOKENS } from "@/core/di/tokens";
import { ProviderService } from "@/modules/provider/provider.service";

describe("/provider_catalog Admin Command & Inline Browser", () => {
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
					text: "📦 کاتالوگ ارائه‌دهنده",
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

	async function registerProviders() {
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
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

	it("denies access to non-admin users running /provider_catalog", async () => {
		const { bot, repliedMessages } = createTestBot();

		await bot.handleUpdate(makeCommandUpdate(1, nonAdminChatId, "/provider_catalog PRODSELLER"));

		expect(repliedMessages).toHaveLength(1);
		expect(repliedMessages[0]).toContain("دسترسی غیرمجاز");
	});

	it("prompts with provider selector buttons when /provider_catalog is called without a slug", async () => {
		await registerProviders();
		const { bot, sentMessages } = createTestBot();

		await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/provider_catalog"));

		expect(sentMessages).toHaveLength(1);
		expect(sentMessages[0]!.text).toContain("/provider_catalog PRODSELLER");
		const buttons = sentMessages[0]!.reply_markup.inline_keyboard.flat();
		expect(buttons.map((b: any) => b.callback_data)).toEqual(["pcat:list:PRODSELLER:1", "pcat:list:PIXVERIFY:1"]);
	});

	it("returns friendly error for unknown provider slug", async () => {
		await registerProviders();
		const { bot, repliedMessages } = createTestBot();

		await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/provider_catalog NONEXISTENT"));

		expect(repliedMessages).toHaveLength(1);
		expect(repliedMessages[0]).toContain("NONEXISTENT");
		expect(repliedMessages[0]).toContain("یافت نشد");
	});

	it("fetches, caches, and paginates ProdSeller catalog with stock status and navigates to detail card & back", async () => {
		await registerProviders();

		const productsPayload = [
			{
				id: "ps_01",
				name: "Adobe Creative Cloud",
				description: "1 month team invite",
				price: 9.5,
				inStock: true,
				requiresEmailActivation: true,
			},
			{
				id: "ps_02",
				name: "Canva Pro 1 Year",
				description: "Team invite link",
				price: 3.2,
				inStock: true,
			},
			{
				id: "ps_03",
				name: "JetBrains All Products",
				description: "Annual license key",
				price: 18.0,
				available: 0,
			},
			{
				id: "ps_04",
				name: "Microsoft 365 Family",
				description: "Global activation key",
				price: 6.75,
				inStock: true,
			},
			{
				id: "ps_05",
				name: "NordVPN 2 Years",
				description: "Multi-device key",
				price: 11.0,
				inStock: false,
			},
			{
				id: "ps_06",
				name: "Windows 11 Pro OEM",
				description: "Instant retail key",
				price: 4.5,
				inStock: true,
			},
		];

		const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
			if (String(url) === "https://prodseller.com/v1/products") {
				return new Response(JSON.stringify({ products: productsPayload }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response("Not Found", { status: 404 });
		});

		const { bot, sentMessages, editedMessages, answeredCallbackQueries } = createTestBot();

		// 1. Initial command fetches live catalog and renders page 1 (5 items)
		await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/provider_catalog PRODSELLER"));

		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(sentMessages).toHaveLength(1);
		const page1Msg = sentMessages[0]!;
		expect(page1Msg.text).toContain("ProdSeller Wholesale");
		expect(page1Msg.text).toContain("صفحه 1 از 2");
		expect(page1Msg.text).toContain("Adobe Creative Cloud");
		expect(page1Msg.text).toContain("1 month team invite");
		expect(page1Msg.text).toContain("$9.50");
		expect(page1Msg.text).toContain("✅ موجود");
		expect(page1Msg.text).toContain("JetBrains All Products");
		expect(page1Msg.text).toContain("❌ ناموجود");
		expect(page1Msg.text).not.toContain("Windows 11 Pro OEM"); // on page 2

		const page1Buttons = page1Msg.reply_markup.inline_keyboard.flat();
		expect(page1Buttons.some((b: any) => b.callback_data === "pcat:list:PRODSELLER:2")).toBe(true);
		expect(page1Buttons.some((b: any) => b.callback_data === "pcat:refresh:PRODSELLER")).toBe(true);

		// 2. Second /provider_catalog PRODSELLER command hits cache (no extra fetch!)
		await bot.handleUpdate(makeCommandUpdate(2, adminChatId, "/provider_catalog prodseller"));
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(sentMessages[1]!.text).toContain("کش محلی");

		// 3. Navigate to page 2 via inline button
		await bot.handleUpdate(makeCallbackQueryUpdate(3, adminChatId, "pcat:list:PRODSELLER:2"));
		expect(editedMessages).toHaveLength(1);
		const page2Edit = editedMessages[0]!;
		expect(page2Edit.text).toContain("صفحه 2 از 2");
		expect(page2Edit.text).toContain("Windows 11 Pro OEM");
		expect(page2Edit.text).toContain("$4.50");
		const page2Buttons = page2Edit.reply_markup.inline_keyboard.flat();
		expect(page2Buttons.some((b: any) => b.callback_data === "pcat:list:PRODSELLER:1")).toBe(true);

		// 4. Tap an out-of-stock product on page 1 (JetBrains All Products) to view detail card
		const jetBrainsBtn = page1Buttons.find((b: any) => b.text.includes("JetBrains All Products"));
		expect(jetBrainsBtn).toBeDefined();
		await bot.handleUpdate(makeCallbackQueryUpdate(4, adminChatId, jetBrainsBtn.callback_data));

		expect(editedMessages).toHaveLength(2);
		const detailEdit = editedMessages[1]!;
		expect(detailEdit.text).toContain("جزئیات محصول ارائه‌دهنده");
		expect(detailEdit.text).toContain("JetBrains All Products");
		expect(detailEdit.text).toContain("ps_03");
		expect(detailEdit.text).toContain("Annual license key");
		expect(detailEdit.text).toContain("$18.00");
		expect(detailEdit.text).toContain("❌ ناموجود");

		const detailButtons = detailEdit.reply_markup.inline_keyboard.flat();
		expect(detailButtons.some((b: any) => b.callback_data?.startsWith("pcat:map:"))).toBe(true);
		expect(detailButtons.some((b: any) => b.callback_data === "pcat:list:PRODSELLER:1")).toBe(true);

		// 5. Refresh catalog via inline button updates cache with new price/stock
		productsPayload[2]!.available = 5; // JetBrains back in stock
		productsPayload[5]!.price = 5.25; // Windows 11 price updated
		await bot.handleUpdate(makeCallbackQueryUpdate(5, adminChatId, "pcat:refresh:PRODSELLER"));

		expect(fetchSpy).toHaveBeenCalledTimes(2);
		expect(editedMessages).toHaveLength(3);
		expect(editedMessages[2]!.text).toContain("دریافت زنده");
		expect(editedMessages[2]!.text).toContain("JetBrains All Products");
		expect(answeredCallbackQueries.some((q) => q.text?.includes("به‌روزرسانی شد"))).toBe(true);
	});

	it("renders PixVerify catalog including verification metadata and handles API failures gracefully", async () => {
		await registerProviders();

		vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
			if (String(url) === "https://pixverify.shop/api/v1/products") {
				return new Response(
					JSON.stringify({
						products: [
							{
								id: "pv_g1_vip",
								name: "Google One 2TB VIP",
								description: "Account verification service",
								price_usd: "4.00",
								in_stock: true,
								service_type: "verification",
								verification_type: "GOOGLE_ONE",
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response("Not Found", { status: 404 });
		});

		const { bot, sentMessages, editedMessages } = createTestBot();
		await bot.handleUpdate(makeCommandUpdate(1, adminChatId, "/provider_catalog PIXVERIFY"));

		expect(sentMessages).toHaveLength(1);
		expect(sentMessages[0]!.text).toContain("PixVerify");
		expect(sentMessages[0]!.text).toContain("Google One 2TB VIP");
		expect(sentMessages[0]!.text).toContain("$4.00");

		const itemBtn = sentMessages[0]!.reply_markup.inline_keyboard
			.flat()
			.find((b: any) => b.callback_data.startsWith("pcat:view:"));
		await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, itemBtn.callback_data));
		expect(editedMessages[0]!.text).toContain("pv_g1_vip");
		expect(editedMessages[0]!.text).toContain("GOOGLE_ONE");

		// Simulate live refresh failure (500) -> does not crash bot
		vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("Server Error", { status: 500 }));
		const { answeredCallbackQueries } = createTestBot();
		const bot2 = createBot({
			token: "test_token",
			dbClient: db,
			adminIds: `${adminChatId}`,
			client: {
				fetch: createMockFetch([], [], [], answeredCallbackQueries).fetch,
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

		await bot2.handleUpdate(makeCallbackQueryUpdate(3, adminChatId, "pcat:refresh:PIXVERIFY"));
		expect(answeredCallbackQueries).toHaveLength(1);
		expect(answeredCallbackQueries[0]!.show_alert).toBe(true);
		expect(answeredCallbackQueries[0]!.text).toContain("خطا");
	});
});
