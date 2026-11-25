import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDatabase } from "@tests/helpers/test-db";
import { createMockFetch, type MockEditedMessage, type MockAnsweredCallbackQuery } from "@tests/helpers/mock-context";
import { createBot } from "@/bot/bot";
import { TOKENS } from "@/core/di/tokens";
import { ProviderService } from "@/modules/provider/provider.service";
import type { IProviderProductRepository } from "@/modules/provider/provider-product.repository.interface";
import { UsdAmount } from "@/core/shared/money.vo";
import { catalogItems } from "@/modules/catalog/catalog.schema";
import { BuyerService } from "@/modules/buyer/buyer.service";
import type { IWalletRepository } from "@/modules/wallet/wallet.repository.interface";

describe("Admin Provider Product Mapping & Delivery Template Conversation", () => {
	const { db, container } = setupTestDatabase();
	const adminChatId = 111222333;
	const buyerChatId = 444555666;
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
			chat: { id: chatId, type: "private", first_name: "User" },
			from: { id: chatId, is_bot: false, first_name: "User" },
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
				from: { id: chatId, is_bot: false, first_name: "User" },
				data,
				message: {
					message_id: messageId,
					date: Math.floor(Date.now() / 1000),
					chat: { id: chatId, type: "private" },
					text: "📦 جزئیات محصول ارائه‌دهنده",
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

	async function seedProdSellerAndPixVerifyProducts() {
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		const productRepo = container.resolve<IProviderProductRepository>(TOKENS.ProviderProductRepository);

		const prodseller = await providerService.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller Wholesale",
			apiKey: "psk_test_111",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "50.00",
		});

		const pixverify = await providerService.registerProvider({
			slug: "PIXVERIFY",
			name: "PixVerify",
			apiKey: "pk_live_222",
			baseUrl: "https://pixverify.shop/api/v1",
			defaultMarginPct: "25.00",
			balanceThresholdUsd: "40.00",
		});

		const [psProduct] = await productRepo.upsertCatalog(prodseller.id, [
			{
				externalProductId: "ps_win11_pro",
				name: "Windows 11 Pro OEM",
				description: "Instant retail license key",
				rawPriceUsd: new UsdAmount("4.50"),
				inStock: true,
				metadata: null,
			},
		]);

		const [pvProduct] = await productRepo.upsertCatalog(pixverify.id, [
			{
				externalProductId: "pv_chatgpt_acc",
				name: "ChatGPT Plus Account",
				description: "Pre-stocked shared account",
				rawPriceUsd: new UsdAmount("8.00"),
				inStock: true,
				metadata: { serviceType: "shop" },
			},
		]);

		return { prodseller, pixverify, psProduct: psProduct!, pvProduct: pvProduct! };
	}

	it("blocks non-admin callback attempts on pcat:map:<productId>", async () => {
		const { psProduct } = await seedProdSellerAndPixVerifyProducts();
		const { bot, answeredCallbackQueries } = createTestBot();

		await bot.handleUpdate(makeCallbackQueryUpdate(1, nonAdminChatId, `pcat:map:${psProduct.id}`));

		expect(answeredCallbackQueries).toHaveLength(1);
		expect(answeredCallbackQueries[0]!.show_alert).toBe(true);
		expect(answeredCallbackQueries[0]!.text).toContain("دسترسی غیرمجاز");
	});

	it("completes end-to-end ProdSeller mapping with default margin, template validation, preview, persistence, and /shop visibility", async () => {
		const { psProduct } = await seedProdSellerAndPixVerifyProducts();
		const { bot, sentMessages, editedMessages } = createTestBot();

		// 1. Open /provider_catalog PRODSELLER -> view detail card -> tap [🔗 نگاشت به کاتالوگ]
		await bot.handleUpdate(makeMessageUpdate(1, adminChatId, "/provider_catalog PRODSELLER"));
		const listBtns = sentMessages[0]!.reply_markup.inline_keyboard.flat();
		const viewBtn = listBtns.find((b: any) => b.callback_data.startsWith("pcat:view:"));
		expect(viewBtn).toBeDefined();

		await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, viewBtn.callback_data));
		const detailBtns = editedMessages[0]!.reply_markup.inline_keyboard.flat();
		const mapBtn = detailBtns.find((b: any) => b.text.includes("نگاشت به کاتالوگ"));
		expect(mapBtn).toBeDefined();
		expect(mapBtn.callback_data).toBe(`pcat:map:${psProduct.id}`);

		// 2. Tap Map to Catalog -> shows raw price ($4.50), default margin (20.00%), suggested price ($5.40)
		await bot.handleUpdate(makeCallbackQueryUpdate(3, adminChatId, mapBtn.callback_data));
		const marginPrompt = sentMessages[1]!;
		expect(marginPrompt.text).toContain("4.50");
		expect(marginPrompt.text).toContain("20.00%");
		expect(marginPrompt.text).toContain("5.40");

		// 3. Accept default margin
		await bot.handleUpdate(makeCallbackQueryUpdate(4, adminChatId, "pmap:margin:default"));
		const templatePrompt = sentMessages[2]!;
		expect(templatePrompt.text).toContain("5.40");
		expect(templatePrompt.text).toContain("{{key}}");

		// 4. Reject invalid template without recognized placeholder and wrong placeholder
		await bot.handleUpdate(makeMessageUpdate(5, adminChatId, "سفارش شما آماده است بدون تگ"));
		expect(sentMessages[3]!.text).toContain("حداقل شامل یکی از متغیرهای مجاز");

		await bot.handleUpdate(makeMessageUpdate(6, adminChatId, "ایمیل: {{email}}"));
		expect(sentMessages[4]!.text).toContain("مجاز نیستند");

		// 5. Submit valid custom markdown template
		const customTemplate = "🎉 *سرویس تحویل شد:*\nکد فعال‌سازی: `{{key}}`";
		await bot.handleUpdate(makeMessageUpdate(7, adminChatId, customTemplate));

		// 6. Preview card displays internal name, USD price, margin, PROVIDER_FULFILLMENT, and rendered sample
		const previewMsg = sentMessages[5]!;
		expect(previewMsg.text).toContain("Windows 11 Pro OEM");
		expect(previewMsg.text).toContain("5.40");
		expect(previewMsg.text).toContain("20.00%");
		expect(previewMsg.text).toContain("PROVIDER_FULFILLMENT");
		expect(previewMsg.text).toContain("XXXX-YYYY-ZZZZ-1234");

		// 7. Confirm mapping -> creates active CatalogItem
		await bot.handleUpdate(makeCallbackQueryUpdate(8, adminChatId, "flow:confirm"));
		const successMsg = sentMessages[6]!;
		expect(successMsg.text).toContain("موفقیت");
		expect(successMsg.text).toContain("5.40");

		const rows = await db.select().from(catalogItems).where(eq(catalogItems.providerProductId, psProduct.id));
		expect(rows).toHaveLength(1);
		const item = rows[0]!;
		expect(item.name).toBe("Windows 11 Pro OEM");
		expect(item.usdPrice).toBe("5.40");
		expect(item.isActive).toBe(true);
		expect(item.fulfillmentStrategy).toBe("PROVIDER_FULFILLMENT");
		expect(item.providerProductId).toBe(psProduct.id);
		expect(item.requirementConfig).toEqual({
			deliveryTemplate: customTemplate,
		});

		// 8. Verify Buyer sees the newly mapped item immediately in /shop without exposing provider identity
		const buyerService = container.resolve<BuyerService>(TOKENS.BuyerService);
		const walletRepo = container.resolve<IWalletRepository>(TOKENS.WalletRepository);
		const { wallet } = await buyerService.register({ telegramChatId: buyerChatId, telegramUsername: "buyer" });
		await walletRepo.updateBalance(wallet.id, "20.00");

		await bot.handleUpdate(makeMessageUpdate(9, buyerChatId, "/shop"));
		const shopMsg = sentMessages[7]!;
		expect(shopMsg.text).toContain("فروشگاه خدمات");
		const shopButtons = shopMsg.reply_markup.inline_keyboard.flat();
		const mappedShopBtn = shopButtons.find((b: any) => b.callback_data === `shop:item:${item.id}`);
		expect(mappedShopBtn).toBeDefined();
		expect(mappedShopBtn.text).toContain("Windows 11 Pro OEM");
		expect(mappedShopBtn.text).toContain("$5.40");
		expect(JSON.stringify(shopMsg)).not.toContain("ProdSeller");

		// Buyer taps item -> reaches confirmation prompt cleanly
		await bot.handleUpdate(makeCallbackQueryUpdate(10, buyerChatId, mappedShopBtn.callback_data));
		const confirmView = editedMessages[1]!;
		expect(confirmView.text).toContain("Windows 11 Pro OEM");
		expect(confirmView.text).toContain("$5.40");
		expect(
			confirmView.reply_markup.inline_keyboard.flat().some((b: any) => b.callback_data === `shop:confirm:${item.id}`),
		).toBe(true);
	});

	it("supports custom Reseller Margin override, display name override, and multi-field PixVerify Shop templates", async () => {
		const { pvProduct } = await seedProdSellerAndPixVerifyProducts();
		const { bot, sentMessages } = createTestBot();

		await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, `pcat:map:${pvProduct.id}`));
		// Default margin is 25% -> $10.00
		expect(sentMessages[0]!.text).toContain("8.00");
		expect(sentMessages[0]!.text).toContain("25.00%");
		expect(sentMessages[0]!.text).toContain("10.00");

		// Enter invalid margin first, then valid Persian override margin "۳۵٪" -> $8.00 * 1.35 = $10.80
		await bot.handleUpdate(makeMessageUpdate(2, adminChatId, "not-a-number"));
		expect(sentMessages[1]!.text).toContain("نامعتبر");

		await bot.handleUpdate(makeMessageUpdate(3, adminChatId, "۳۵٪"));
		expect(sentMessages[2]!.text).toContain("35.00%");
		expect(sentMessages[2]!.text).toContain("10.80");
		expect(sentMessages[2]!.text).toContain("{{email}}");
		expect(sentMessages[2]!.text).toContain("{{password}}");
		expect(sentMessages[2]!.text).toContain("{{totp}}");

		// Enter multi-field template (email + password)
		const pvTemplate = "ایمیل: {{email}}\nرمز عبور: {{password}}";
		await bot.handleUpdate(makeMessageUpdate(4, adminChatId, pvTemplate));
		expect(sentMessages[3]!.text).toContain("10.80");
		expect(sentMessages[3]!.text).toContain("35.00%");
		expect(sentMessages[3]!.text).toContain("account@example.com");
		expect(sentMessages[3]!.text).toContain("SamplePassword123!");

		// Rename display name on preview card
		await bot.handleUpdate(makeCallbackQueryUpdate(5, adminChatId, "pmap:rename"));
		await bot.handleUpdate(makeMessageUpdate(6, adminChatId, "اکانت اختصاصی ChatGPT Plus"));

		const updatedPreview = sentMessages[5]!;
		expect(updatedPreview.text).toContain("اکانت اختصاصی ChatGPT Plus");
		expect(updatedPreview.text).toContain("10.80");

		// Confirm persistence
		await bot.handleUpdate(makeCallbackQueryUpdate(7, adminChatId, "flow:confirm"));

		const rows = await db.select().from(catalogItems).where(eq(catalogItems.providerProductId, pvProduct.id));
		expect(rows).toHaveLength(1);
		expect(rows[0]!.name).toBe("اکانت اختصاصی ChatGPT Plus");
		expect(rows[0]!.usdPrice).toBe("10.80");
		expect(rows[0]!.fulfillmentStrategy).toBe("PROVIDER_FULFILLMENT");
		expect(rows[0]!.requirementConfig).toEqual({
			deliveryTemplate: pvTemplate,
			marginOverridePct: 35,
		});
	});

	it("cancels cleanly at any step without creating a CatalogItem", async () => {
		const { psProduct } = await seedProdSellerAndPixVerifyProducts();
		const { bot, sentMessages } = createTestBot();

		await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, `pcat:map:${psProduct.id}`));
		await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, "pmap:margin:default"));
		await bot.handleUpdate(makeMessageUpdate(3, adminChatId, "کد: {{key}}"));
		await bot.handleUpdate(makeCallbackQueryUpdate(4, adminChatId, "flow:cancel"));

		expect(sentMessages[sentMessages.length - 1]!.text).toContain("لغو شد");

		const rows = await db.select().from(catalogItems).where(eq(catalogItems.providerProductId, psProduct.id));
		expect(rows).toHaveLength(0);
	});

	it("allows switching product type on template step, safely renders {{result_url}} in Markdown, and handles missing products", async () => {
		const providerService = container.resolve<ProviderService>(TOKENS.ProviderService);
		const productRepo = container.resolve<IProviderProductRepository>(TOKENS.ProviderProductRepository);
		const prodseller = await providerService.registerProvider({
			slug: "PRODSELLER",
			name: "ProdSeller",
			apiKey: "psk_live_333",
			baseUrl: "https://prodseller.com/v1",
			defaultMarginPct: "20.00",
			balanceThresholdUsd: "40.00",
		});

		const [verifyLikeProduct] = await productRepo.upsertCatalog(prodseller.id, [
			{
				externalProductId: "ps_verify_untagged",
				name: "Google One Verification",
				description: "Untagged verification product",
				rawPriceUsd: new UsdAmount("4.00"),
				inStock: true,
				metadata: null,
			},
		]);

		const { bot, sentMessages } = createTestBot();

		// 1. Missing/non-existent product ID responds cleanly
		await bot.handleUpdate(makeCallbackQueryUpdate(1, adminChatId, "pcat:map:00000000-0000-0000-0000-000000000099"));
		expect(sentMessages[0]!.text).toContain("یافت نشد");

		// 2. Switch product type from LICENSE_KEY to VERIFICATION during template prompt
		await bot.handleUpdate(makeCallbackQueryUpdate(2, adminChatId, `pcat:map:${verifyLikeProduct!.id}`));
		await bot.handleUpdate(makeCallbackQueryUpdate(3, adminChatId, "pmap:margin:default"));
		expect(sentMessages[2]!.text).toContain("{{key}}");

		await bot.handleUpdate(makeCallbackQueryUpdate(4, adminChatId, "pmap:profile:VERIFICATION"));
		expect(sentMessages[3]!.text).toContain("{{result_url}}");

		// 3. Submit custom Markdown template containing unbackticked {{result_url}}
		const customVerifyTemplate = "✅ *تایید سرویس انجام شد:*\n🔗 لینک نتیجه: {{result_url}}";
		await bot.handleUpdate(makeMessageUpdate(5, adminChatId, customVerifyTemplate));
		// Preview keeps Markdown intact and escapes underscore in template echo while rendering sample URL
		expect(sentMessages[4]!.text).toContain("*تایید سرویس انجام شد:*");
		expect(sentMessages[4]!.text).toContain("{{result\\_url}}");
		expect(sentMessages[4]!.text).toContain("https://pixverify.shop/verify/sample-123");
		expect(sentMessages[4]!.text).toContain("4.80");

		await bot.handleUpdate(makeCallbackQueryUpdate(6, adminChatId, "flow:confirm"));
		const rows = await db.select().from(catalogItems).where(eq(catalogItems.providerProductId, verifyLikeProduct!.id));
		expect(rows).toHaveLength(1);
		expect(rows[0]!.usdPrice).toBe("4.80");
		expect(rows[0]!.requirementConfig).toEqual({
			deliveryTemplate: customVerifyTemplate,
		});
	});
});
