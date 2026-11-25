import type { Context } from "grammy";
import Decimal from "decimal.js";
import type { BotConversation } from "@/bot/context";
import type { ProviderCatalogService } from "@/modules/provider/provider-catalog.service";
import type { ProviderSlug } from "@/modules/provider/provider.schema";
import {
	ProviderMappingService,
	calculateResellerPrice,
	parseResellerMarginInput,
	type ProviderMappingSource,
	type ProviderProductMappingSource,
} from "@/modules/provider/provider-mapping.service";
import {
	getProviderProductTemplateProfile,
	resolveProviderProductTemplateProfile,
	validateDeliveryTemplate,
	type ProviderProductProfileKind,
	type ProviderProductTemplateProfile,
} from "@/modules/provider/delivery-template";
import { isCancelCommand, isConfirmCommand } from "@/bot/admin/conversations/catalog.conversation";
import { escapeMarkdown, replyWithMarkdownFallback } from "@/core/shared/telegram.utils";
import {
	buildDeliveryTemplatePromptView,
	buildMappingPreviewView,
	buildMarginPromptView,
	getCancelInlineKeyboard,
	getDeliveryTemplateKeyboard,
	getMarginSelectionKeyboard,
} from "@/bot/admin/keyboards/provider-mapping.keyboards";

export type MapProviderProductConversation = BotConversation;
export const MAP_PROVIDER_PRODUCT_CONVERSATION_ID = "map_provider_product";

const CANCEL_MESSAGE = "❌ عملیات نگاشت محصول به کاتالوگ لغو شد.";
const PROFILE_CALLBACK_REGEX = /^pmap:profile:(LICENSE_KEY|EMAIL_ACTIVATION|SHOP_ACCOUNT|VERIFICATION)$/;

type SerializedProduct = Omit<ProviderProductMappingSource, "rawPriceUsd"> & { rawPriceUsd: string };
type SerializedProvider = Omit<ProviderMappingSource, "defaultMarginPct"> & {
	slug: ProviderSlug;
	defaultMarginPct: string;
};

type WaitOutcome = { cancelled: true } | { cancelled: false; ctx: Context; text: string; cb: string | undefined };

async function answerCallbackSafely(ctx: Context): Promise<void> {
	if (ctx.callbackQuery) {
		try {
			await ctx.answerCallbackQuery();
		} catch {}
	}
}

async function waitForInputOrCancel(conversation: BotConversation): Promise<WaitOutcome> {
	const nextCtx = await conversation.wait();
	const text = nextCtx.message?.text ?? "";
	const cb = nextCtx.callbackQuery?.data;

	if (cb === "flow:cancel" || isCancelCommand(text)) {
		await answerCallbackSafely(nextCtx);
		await nextCtx.reply(CANCEL_MESSAGE);
		return { cancelled: true };
	}

	return { cancelled: false, ctx: nextCtx, text, cb };
}

interface MarginSelectionResult {
	marginPct: string;
	marginOverridePct: string | undefined;
	buyerPriceUsd: string;
}

async function promptMarginStep(
	conversation: BotConversation,
	ctx: Context,
	product: SerializedProduct,
	provider: SerializedProvider,
): Promise<MarginSelectionResult | null> {
	const defaultMarginPct = new Decimal(provider.defaultMarginPct).toFixed(2);
	const suggestedPrice = calculateResellerPrice(product.rawPriceUsd, defaultMarginPct);
	const suggestedPriceUsd = suggestedPrice.toFixed(2);
	const initialView = buildMarginPromptView(product, provider, suggestedPriceUsd);

	await replyWithMarkdownFallback(ctx, initialView.messageText, {
		reply_markup: initialView.keyboard,
	});

	const retryKeyboard = getMarginSelectionKeyboard(defaultMarginPct, suggestedPriceUsd);

	while (true) {
		const outcome = await waitForInputOrCancel(conversation);
		if (outcome.cancelled) {
			return null;
		}

		const { ctx: nextCtx, text, cb } = outcome;

		if (cb === "pmap:margin:default" || isConfirmCommand(text)) {
			await answerCallbackSafely(nextCtx);
			if (suggestedPrice.toDecimal().lte(0)) {
				await replyWithMarkdownFallback(
					nextCtx,
					"❌ قیمت محاسبه‌شده با حاشیه سود پیش‌فرض باید بیشتر از $0.00 باشد. لطفاً حاشیه سود بالاتری وارد کنید:",
					{ reply_markup: retryKeyboard },
				);
				continue;
			}
			return {
				marginPct: defaultMarginPct,
				marginOverridePct: undefined,
				buyerPriceUsd: suggestedPriceUsd,
			};
		}

		const parsedMargin = parseResellerMarginInput(text);
		if (parsedMargin !== null) {
			const calculated = calculateResellerPrice(product.rawPriceUsd, parsedMargin);
			if (calculated.toDecimal().gt(0)) {
				return {
					marginPct: parsedMargin,
					marginOverridePct: parsedMargin,
					buyerPriceUsd: calculated.toFixed(2),
				};
			}
			await replyWithMarkdownFallback(
				nextCtx,
				"❌ قیمت نهایی برای خریدار باید بیشتر از $0.00 باشد. لطفاً درصد حاشیه سود بالاتری وارد کنید:",
				{ reply_markup: retryKeyboard },
			);
			continue;
		}

		await replyWithMarkdownFallback(
			nextCtx,
			"❌ درصد حاشیه سود نامعتبر است. لطفاً یک عدد معتبر بین ۰ تا ۹۹۹.۹۹ وارد کنید (مثال: `25` یا `15.5`) یا پیش‌فرض را تایید نمایید:",
			{ reply_markup: retryKeyboard },
		);
	}
}

interface DeliveryTemplateStepResult {
	deliveryTemplate: string;
	productType: ProviderProductProfileKind;
}

async function promptDeliveryTemplateStep(
	conversation: BotConversation,
	ctx: Context,
	marginPct: string,
	buyerPriceUsd: string,
	initialProfile: ProviderProductTemplateProfile,
): Promise<DeliveryTemplateStepResult | null> {
	let profile = initialProfile;
	const initialView = buildDeliveryTemplatePromptView(marginPct, buyerPriceUsd, profile);
	await replyWithMarkdownFallback(ctx, initialView.messageText, {
		reply_markup: initialView.keyboard,
	});

	while (true) {
		const outcome = await waitForInputOrCancel(conversation);
		if (outcome.cancelled) {
			return null;
		}

		const { ctx: nextCtx, text, cb } = outcome;
		const profileMatch = cb?.match(PROFILE_CALLBACK_REGEX);
		if (profileMatch && profileMatch[1]) {
			await answerCallbackSafely(nextCtx);
			profile = getProviderProductTemplateProfile(profileMatch[1] as ProviderProductProfileKind);
			const updatedView = buildDeliveryTemplatePromptView(marginPct, buyerPriceUsd, profile);
			await replyWithMarkdownFallback(nextCtx, updatedView.messageText, {
				reply_markup: updatedView.keyboard,
			});
			continue;
		}

		const validation = validateDeliveryTemplate(text, profile.allowedPlaceholders);
		if (validation.valid) {
			return {
				deliveryTemplate: validation.normalizedTemplate,
				productType: profile.kind,
			};
		}

		await replyWithMarkdownFallback(nextCtx, validation.message, {
			reply_markup: getDeliveryTemplateKeyboard(profile.kind),
		});
	}
}

async function promptRenameStep(conversation: BotConversation, ctx: Context): Promise<string | null> {
	await ctx.reply("🏷 لطفاً نام نمایشی جدید محصول را برای فروشگاه وارد کنید:", {
		reply_markup: getCancelInlineKeyboard(),
	});

	while (true) {
		const outcome = await waitForInputOrCancel(conversation);
		if (outcome.cancelled) {
			return null;
		}

		const trimmed = outcome.text.trim();
		if (trimmed.length > 0) {
			return trimmed;
		}

		await outcome.ctx.reply("❌ نام محصول نمی‌تواند خالی باشد. لطفاً نام نمایشی محصول را وارد کنید:", {
			reply_markup: getCancelInlineKeyboard(),
		});
	}
}

/**
 * Creates the grammY conversation for mapping a cached ProviderProduct into an active CatalogItem
 * with automated margin pricing, Delivery Template configuration, preview card, and persistence.
 */
export function createProviderMappingConversation(
	providerCatalogService: ProviderCatalogService,
	providerMappingService: ProviderMappingService,
) {
	return async function mapProviderProductConversation(
		conversation: MapProviderProductConversation,
		ctx: Context,
	): Promise<void> {
		const callbackData = ctx.callbackQuery?.data;
		const match = callbackData?.match(/^pcat:map:([^:]+)$/);
		await answerCallbackSafely(ctx);

		if (!match || !match[1]) {
			await ctx.reply("⚠️ شناسه محصول ارائه‌دهنده نامعتبر است.");
			return;
		}

		const productId = match[1];
		const snapshot = await conversation.external(async () => {
			const found = await providerCatalogService.getProductWithProvider(productId);
			if (!found) {
				return null;
			}
			return {
				product: {
					id: found.product.id,
					externalProductId: found.product.externalProductId,
					name: found.product.name,
					description: found.product.description,
					rawPriceUsd: found.product.rawPriceUsd.toFixed(2),
					inStock: found.product.inStock,
					metadata: found.product.metadata,
				} satisfies SerializedProduct,
				provider: {
					id: found.provider.id,
					slug: found.provider.slug,
					name: found.provider.name,
					defaultMarginPct: found.provider.defaultMarginPct.toFixed(2),
				} satisfies SerializedProvider,
			};
		});

		if (!snapshot) {
			await ctx.reply("⚠️ محصول ارائه‌دهنده مورد نظر یافت نشد.");
			return;
		}

		const marginSelection = await promptMarginStep(conversation, ctx, snapshot.product, snapshot.provider);
		if (!marginSelection) {
			return;
		}

		const initialProfile = resolveProviderProductTemplateProfile(snapshot.provider.slug, snapshot.product.metadata);
		const templateSelection = await promptDeliveryTemplateStep(
			conversation,
			ctx,
			marginSelection.marginPct,
			marginSelection.buyerPriceUsd,
			initialProfile,
		);
		if (!templateSelection) {
			return;
		}

		let customName: string | undefined;
		while (true) {
			const preview = providerMappingService.buildMappingPreview({
				product: snapshot.product,
				provider: snapshot.provider,
				customName,
				marginOverridePct: marginSelection.marginOverridePct,
				productType: templateSelection.productType,
				deliveryTemplate: templateSelection.deliveryTemplate,
			});

			const previewView = buildMappingPreviewView(preview);
			await replyWithMarkdownFallback(ctx, previewView.messageText, {
				reply_markup: previewView.keyboard,
			});

			const outcome = await waitForInputOrCancel(conversation);
			if (outcome.cancelled) {
				return;
			}

			const { ctx: confirmCtx, text: confirmText, cb: confirmCb } = outcome;

			if (confirmCb === "pmap:rename") {
				await answerCallbackSafely(confirmCtx);
				const renamed = await promptRenameStep(conversation, confirmCtx);
				if (!renamed) {
					return;
				}
				customName = renamed;
				continue;
			}

			if (confirmCb === "flow:confirm" || isConfirmCommand(confirmText)) {
				await answerCallbackSafely(confirmCtx);
				break;
			}

			await confirmCtx.reply("❌ لطفاً برای نهایی‌سازی از دکمه‌های زیر استفاده کنید.");
		}

		const created = await conversation.external(async () => {
			const result = await providerMappingService.mapProductToCatalog({
				providerProductId: snapshot.product.id,
				customName,
				marginOverridePct: marginSelection.marginOverridePct,
				productType: templateSelection.productType,
				deliveryTemplate: templateSelection.deliveryTemplate,
			});
			return {
				id: result.catalogItem.id,
				name: result.catalogItem.name,
				usdPrice: result.catalogItem.usdPrice,
				isActive: result.catalogItem.isActive,
				fulfillmentStrategy: result.catalogItem.fulfillmentStrategy,
			};
		});

		const visibilityNote = created.isActive
			? "این خدمت هم‌اکنون در فروشگاه (/shop) برای خریداران فعال است."
			: "⚠️ این خدمت به دلیل ناموجود بودن نزد ارائه‌دهنده به صورت غیرفعال ذخیره شد و پس از موجود شدن در فروشگاه (/shop) فعال خواهد شد.";

		await replyWithMarkdownFallback(
			ctx,
			`✅ *محصول با موفقیت به کاتالوگ فروشگاه نگاشت شد!*\n\n` +
				`🏷 نام خدمت: *${escapeMarkdown(created.name)}*\n` +
				`🆔 شناسه خدمت: \`${created.id}\`\n` +
				`💰 قیمت فروش: *$${created.usdPrice}*\n` +
				`⚙️ استراتژی تحویل: \`${created.fulfillmentStrategy}\`\n\n` +
				visibilityNote,
		);
	};
}
