import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDatabase } from "@tests/helpers/test-db";
import {
	createMockFetch,
	type MockEditedMessage,
	type MockAnsweredCallbackQuery,
	type MockDeletedMessage,
} from "@tests/helpers/mock-context";
import { createBot } from "@/bot/bot";
import { TOKENS } from "@/core/di/tokens";
import { ProviderService } from "@/modules/provider/provider.service";
import { providers } from "@/modules/provider/provider.schema";

describe("Admin Provider Registration & Field Management Conversations", () => {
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

	function makeMessageUpdate(updateId: number, chatId: number, text: string) {
		const isCommand = text.startsWith("/");
		const commandLength = text.indexOf(" ") > 0 ? text.indexOf(" ") : text.length;

		const message: Record<string, unknown> = {
			message_id: updateId,
			date: Math.floor(Date.now() / 1000),
			chat: { id: chatId, type: "private", first_name: "Admin" },
			from: { id: chatId, is_bot: false, first_name: "Admin" },
			text,
		};

		if (isCommand) {
			message.entities = [{ offset: 0, length: commandLength, type: "bot_command" }];
		}

		return {
			update_id: updateId,
			message,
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

	function createTestBot(options?: { failDeleteMessage?: boolean }) {
		const repliedMessages: string[] = [];
		const editedMessages: MockEditedMessage[] = [];
		const answeredCallbackQueries: MockAnsweredCallbackQuery[] = [];
		const sentMessages: any[] = [];
		const deletedMessages: MockDeletedMessage[] = [];

		const { fetch: baseTelegramFetch } = createMockFetch(
			repliedMessages,
			[],
			editedMessages,
			answeredCallbackQueries,
			sentMessages,
			deletedMessages,
		);

		const telegramFetch: typeof fetch = async (url, init) => {
			if (options?.failDeleteMessage && String(url).endsWith("/deleteMessage")) {
				return new Response(
					JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: message can't be deleted" }),
					{ status: 400, headers: { "Content-Type": "application/json" } },
				);
			}
			return baseTelegramFetch(url, init);
		};

		const bot = createBot({
			token: "test_token",
			dbClient: db,
			adminIds: `${adminChatId}`,
			client: {
				fetch: telegramFetch,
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
			deletedMessages,
		};
	}

	it("blocks non-admin users from starting provider registration (provider:add)", async () => {
		const { bot, answeredCallbackQueries, sentMessages } = createTestBot();

		await bot.handleUpdate(makeCallbackQueryUpdate(1, nonAdminChatId, "provider:add"));

		expect(sentMessages).toHaveLength(0);
		expect(answeredCallbackQueries).toHaveLength(1);
		expect(answeredCallbackQueries[0]!.show_alert).toBe(true);
		expect(answeredCallbackQueries[0]!.text).toContain("دسترسی غیرمجاز");
	});

	it("completes full PRODSELLER registration, encrypts API key, deletes plaintext message, masks previews, and integrates with /providers, /provider_balance & /provider_catalog", async () => {
		const secretKey = "psk_live_ultra_secret_9876";
		const { bot, sentMessages, deletedMessages } = createTestBot();

		// 1. Tap [➕ افزودن ارائه‌دهنده] from empty /providers
		await bot.handleUpdate(makeMessageUpdate(1, adminChatId, "/providers"));
		const emptyButtons = sentMessages[0]!.reply_markup.inline_keyboard.flat();
		const addBtn = emptyButtons.find((b: any) => b.callback_data === "provider:add");
		expect(addBtn).toBeDefined();

		await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, "provider:add"));
		const slugPrompt = sentMessages[1]!;
		const slugButtons = slugPrompt.reply_markup.inline_keyboard.flat();
		expect(slugButtons.some((b: any) => b.callback_data === "provider:reg:slug:PRODSELLER")).toBe(true);
		expect(slugButtons.some((b: any) => b.callback_data === "provider:reg:slug:PIXVERIFY")).toBe(true);

		// 2. Select PRODSELLER -> prompts Display Name with default "ProdSeller"
		await bot.handleUpdate(makeCallbackQueryUpdate(3, adminChatId, "provider:reg:slug:PRODSELLER"));
		expect(sentMessages[2]!.text).toContain("ProdSeller");

		// 3. Accept default display name -> prompts Base URL with default "https://prodseller.com/v1"
		await bot.handleUpdate(makeCallbackQueryUpdate(4, adminChatId, "provider:reg:default"));
		expect(sentMessages[3]!.text).toContain("https://prodseller.com/v1");

		// 4. Reject invalid URL, then accept default Base URL
		await bot.handleUpdate(makeMessageUpdate(5, adminChatId, "not-a-valid-url"));
		expect(sentMessages[4]!.text).toContain("نامعتبر");

		await bot.handleUpdate(makeCallbackQueryUpdate(6, adminChatId, "provider:reg:default"));
		expect(sentMessages[5]!.text).toContain("API Key");

		// 5. Submit plaintext API key (message_id = 7) -> deleted immediately, never echoed in full
		await bot.handleUpdate(makeMessageUpdate(7, adminChatId, secretKey));
		expect(deletedMessages).toHaveLength(1);
		expect(deletedMessages[0]!.message_id).toBe(7);

		// Prompts Reseller Margin
		expect(sentMessages[6]!.text).toContain("20.00%");

		// 6. Enter custom margin with Persian digits "۲۲.۵٪"
		await bot.handleUpdate(makeMessageUpdate(8, adminChatId, "۲۲.۵٪"));
		expect(sentMessages[7]!.text).toContain("50.00");

		// 7. Enter custom balance threshold "$35.50"
		await bot.handleUpdate(makeMessageUpdate(9, adminChatId, "$35.50"));
		expect(sentMessages[8]!.text).toContain("60");

		// 8. Accept default rate limit (60 RPM) -> shows masked summary preview
		await bot.handleUpdate(makeCallbackQueryUpdate(10, adminChatId, "provider:reg:default"));
		const previewMsg = sentMessages[9]!;
		expect(previewMsg.text).toContain("PRODSELLER");
		expect(previewMsg.text).toContain("ProdSeller");
		expect(previewMsg.text).toContain("https://prodseller.com/v1");
		expect(previewMsg.text).toContain("psk_••••9876");
		expect(previewMsg.text).toContain("22.50%");
		expect(previewMsg.text).toContain("$35.50");
		expect(previewMsg.text).toContain("60 RPM");
		expect(previewMsg.text).not.toContain(secretKey);

		// 9. Confirm registration
		await bot.handleUpdate(makeCallbackQueryUpdate(11, adminChatId, "flow:confirm"));
		const confirmMsg = sentMessages[10]!;
		expect(confirmMsg.text).toContain("ثبت شد");
		expect(confirmMsg.text).toContain("psk_••••9876");
		expect(confirmMsg.text).not.toContain(secretKey);

		// Verify DB persistence & AES-256-GCM encryption
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		const [row] = await db.select().from(providers).where(eq(providers.slug, "PRODSELLER"));
		expect(row).toBeDefined();
		expect(row!.encryptedApiKey).not.toContain(secretKey);
		const ps = await providerService.getBySlugOrThrow("PRODSELLER");
		expect(providerService.getDecryptedApiKey(ps)).toBe(secretKey);
		expect(ps.defaultMarginPct.toFixed(2)).toBe("22.50");
		expect(ps.balanceThresholdUsd.toFixed(2)).toBe("35.50");
		expect(ps.rateLimitRpm).toBe(60);

		// Ensure NO outbound bot message ever leaked the plaintext API key
		for (const msg of sentMessages) {
			expect(JSON.stringify(msg)).not.toContain(secretKey);
		}

		// 10. Newly registered Provider immediately appears in /providers, /provider_balance, and /provider_catalog
		vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
			if (String(url) === "https://prodseller.com/v1/balance") {
				return new Response(JSON.stringify({ balance: 145.0 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response("Not Found", { status: 404 });
		});

		await bot.handleUpdate(makeMessageUpdate(12, adminChatId, "/providers"));
		const providersMsg = sentMessages[11]!;
		expect(providersMsg.text).toContain("ProdSeller");
		expect(providersMsg.text).toContain("$145.00");

		await bot.handleUpdate(makeMessageUpdate(13, adminChatId, "/provider_balance"));
		expect(sentMessages[12]!.text).toContain("$145.00");

		await bot.handleUpdate(makeMessageUpdate(14, adminChatId, "/provider_catalog"));
		const pickerBtns = sentMessages[13]!.reply_markup.inline_keyboard.flat();
		expect(pickerBtns.some((b: any) => b.callback_data === "pcat:list:PRODSELLER:1")).toBe(true);
	});

	it("registers PIXVERIFY with custom values and tolerates Telegram deleteMessage failure gracefully", async () => {
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		await providerService.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller",
			apiKey: "psk_existing_1234",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
		});

		const pixKey = "pk_live_pixverify_4321";
		const { bot, sentMessages } = createTestBot({ failDeleteMessage: true });

		await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, "provider:add"));
		// Only unregistered PIXVERIFY slug should be offered
		const slugBtns = sentMessages[0]!.reply_markup.inline_keyboard.flat();
		expect(slugBtns.some((b: any) => b.callback_data === "provider:reg:slug:PIXVERIFY")).toBe(true);
		expect(slugBtns.some((b: any) => b.callback_data === "provider:reg:slug:PRODSELLER")).toBe(false);

		await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, "provider:reg:slug:PIXVERIFY"));
		await bot.handleUpdate(makeMessageUpdate(3, adminChatId, "PixVerify Custom"));
		await bot.handleUpdate(makeMessageUpdate(4, adminChatId, "https://sandbox.pixverify.shop/api/v1/"));
		await bot.handleUpdate(makeMessageUpdate(5, adminChatId, pixKey)); // deleteMessage fails -> must not crash
		await bot.handleUpdate(makeMessageUpdate(6, adminChatId, "18"));
		await bot.handleUpdate(makeMessageUpdate(7, adminChatId, "10"));
		await bot.handleUpdate(makeMessageUpdate(8, adminChatId, "90"));
		await bot.handleUpdate(makeCallbackQueryUpdate(9, adminChatId, "flow:confirm"));

		const pv = await providerService.getBySlugOrThrow("PIXVERIFY");
		expect(pv.name).toBe("PixVerify Custom");
		expect(pv.baseUrl).toBe("https://sandbox.pixverify.shop/api/v1");
		expect(pv.defaultMarginPct.toFixed(2)).toBe("18.00");
		expect(pv.balanceThresholdUsd.toFixed(2)).toBe("10.00");
		expect(pv.rateLimitRpm).toBe(90);
		expect(providerService.getDecryptedApiKey(pv)).toBe(pixKey);
	});

	it("cancels registration cleanly without inserting any row", async () => {
		const { bot, sentMessages } = createTestBot();

		await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, "provider:add"));
		await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, "provider:reg:slug:PRODSELLER"));
		await bot.handleUpdate(makeCallbackQueryUpdate(3, adminChatId, "flow:cancel"));

		expect(sentMessages[sentMessages.length - 1]!.text).toContain("لغو شد");
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		expect(await providerService.listAll()).toHaveLength(0);
	});

	it("rejects slash commands as API keys and ignores non-admin mid-conversation turns", async () => {
		const { bot, sentMessages, deletedMessages, answeredCallbackQueries } = createTestBot();

		await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, "provider:add"));
		// Non-admin injects a callback in the same chat mid-conversation -> rejected without hijacking flow
		await bot.handleUpdate({
			update_id: 2,
			callback_query: {
				id: "cq_2",
				from: { id: nonAdminChatId, is_bot: false, first_name: "Attacker" },
				data: "provider:reg:slug:PRODSELLER",
				message: {
					message_id: 10,
					date: Math.floor(Date.now() / 1000),
					chat: { id: adminChatId, type: "group" },
					text: "➕ افزودن ارائه‌دهنده",
				},
			},
		} as any);
		expect(answeredCallbackQueries.some((q) => q.show_alert && q.text?.includes("دسترسی غیرمجاز"))).toBe(true);

		// Admin continues legitimately
		await bot.handleUpdate(makeCallbackQueryUpdate(3, adminChatId, "provider:reg:slug:PRODSELLER"));
		await bot.handleUpdate(makeCallbackQueryUpdate(4, adminChatId, "provider:reg:default"));
		await bot.handleUpdate(makeCallbackQueryUpdate(5, adminChatId, "provider:reg:default"));

		// Admin accidentally types slash command at API key prompt -> rejected without deletion
		await bot.handleUpdate(makeMessageUpdate(6, adminChatId, "/providers"));
		expect(deletedMessages).toHaveLength(0);
		expect(sentMessages[sentMessages.length - 1]!.text).toContain("دستور ربات");

		// Admin sends real API key -> deleted and accepted
		await bot.handleUpdate(makeMessageUpdate(7, adminChatId, "psk_valid_after_cmd_1234"));
		expect(deletedMessages).toHaveLength(1);
		expect(deletedMessages[0]!.message_id).toBe(7);

		// Cancel cleanly before finishing
		await bot.handleUpdate(makeCallbackQueryUpdate(8, adminChatId, "flow:cancel"));
	});

	describe("Per-provider field edit conversation (apiKey, baseUrl, margin, threshold)", () => {
		it("denies non-admin users on provider:edit:* callbacks", async () => {
			const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
			const ps = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				apiKey: "psk_initial_secret_1111",
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});

			const { bot, answeredCallbackQueries, sentMessages } = createTestBot();
			await bot.handleUpdate(makeCallbackQueryUpdate(1, nonAdminChatId, `provider:edit:apiKey:${ps.id}`));

			expect(sentMessages).toHaveLength(0);
			expect(answeredCallbackQueries).toHaveLength(1);
			expect(answeredCallbackQueries[0]!.show_alert).toBe(true);
			expect(answeredCallbackQueries[0]!.text).toContain("دسترسی غیرمجاز");
		});

		it("rotates API key with chat message deletion, masking, and AES-256-GCM re-encryption", async () => {
			const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
			const oldKey = "psk_initial_secret_1111";
			const newKey = "psk_rotated_secret_5678";
			const ps = await providerService.registerProvider({
				slug: "PRODSELLER",
				name: "ProdSeller",
				apiKey: oldKey,
				baseUrl: "https://prodseller.com/v1",
				defaultMarginPct: "20.00",
				balanceThresholdUsd: "50.00",
			});

			const { bot, sentMessages, deletedMessages } = createTestBot();

			await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, `provider:edit:apiKey:${ps.id}`));
			expect(sentMessages[0]!.text).toContain("psk_••••1111");
			expect(sentMessages[0]!.text).not.toContain(oldKey);

			await bot.handleUpdate(makeMessageUpdate(2, adminChatId, newKey));
			expect(deletedMessages).toHaveLength(1);
			expect(deletedMessages[0]!.message_id).toBe(2);

			const confirmMsg = sentMessages[1]!;
			expect(confirmMsg.text).toContain("به‌روزرسانی شد");
			expect(confirmMsg.text).toContain("psk_••••5678");
			expect(confirmMsg.text).not.toContain(newKey);
			expect(
				confirmMsg.reply_markup.inline_keyboard.flat().some((b: any) => b.callback_data === `provider:toggle:${ps.id}`),
			).toBe(true);

			const updated = await providerService.findById(ps.id);
			expect(providerService.getDecryptedApiKey(updated!)).toBe(newKey);
			for (const msg of sentMessages) {
				expect(JSON.stringify(msg)).not.toContain(newKey);
			}
		});

		it("updates baseUrl, defaultMarginPct, and balanceThresholdUsd with validation and cancel safety", async () => {
			const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
			const pv = await providerService.registerProvider({
				slug: "PIXVERIFY",
				name: "PixVerify",
				apiKey: "pk_live_11112222",
				baseUrl: "https://pixverify.shop/api/v1",
				defaultMarginPct: "25.00",
				balanceThresholdUsd: "40.00",
			});

			const { bot, sentMessages } = createTestBot();

			// 1. Update Base URL (reject invalid first, then accept valid)
			await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, `provider:edit:baseUrl:${pv.id}`));
			await bot.handleUpdate(makeMessageUpdate(2, adminChatId, "ftp://bad-url"));
			expect(sentMessages[1]!.text).toContain("نامعتبر");
			await bot.handleUpdate(makeMessageUpdate(3, adminChatId, "https://v2.pixverify.shop/api/v1/"));
			expect(sentMessages[2]!.text).toContain("https://v2.pixverify.shop/api/v1");

			// 2. Update Reseller Margin (reject >999.99, then accept Persian digits "۲۷.۵٪")
			await bot.handleUpdate(makeCallbackQueryUpdate(4, adminChatId, `provider:edit:margin:${pv.id}`));
			await bot.handleUpdate(makeMessageUpdate(5, adminChatId, "1500"));
			expect(sentMessages[4]!.text).toContain("نامعتبر");
			await bot.handleUpdate(makeMessageUpdate(6, adminChatId, "۲۷.۵٪"));
			expect(sentMessages[5]!.text).toContain("27.50%");

			// 3. Update Balance Threshold (reject negative, then accept "$125.5")
			await bot.handleUpdate(makeCallbackQueryUpdate(7, adminChatId, `provider:edit:threshold:${pv.id}`));
			await bot.handleUpdate(makeMessageUpdate(8, adminChatId, "-20"));
			expect(sentMessages[7]!.text).toContain("نامعتبر");
			await bot.handleUpdate(makeMessageUpdate(9, adminChatId, "$125.5"));
			expect(sentMessages[8]!.text).toContain("$125.50");

			// 4. Start editing margin then cancel -> must preserve 27.50
			await bot.handleUpdate(makeCallbackQueryUpdate(10, adminChatId, `provider:edit:margin:${pv.id}`));
			await bot.handleUpdate(makeCallbackQueryUpdate(11, adminChatId, "flow:cancel"));
			expect(sentMessages[sentMessages.length - 1]!.text).toContain("لغو شد");

			const updated = await providerService.findById(pv.id);
			expect(updated!.baseUrl).toBe("https://v2.pixverify.shop/api/v1");
			expect(updated!.defaultMarginPct.toFixed(2)).toBe("27.50");
			expect(updated!.balanceThresholdUsd.toFixed(2)).toBe("125.50");
		});
	});
});
