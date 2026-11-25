import { InlineKeyboard } from "grammy";
import Decimal from "decimal.js";
import { UsdAmount } from "@/core/shared/money.vo";
import type {
	ProviderMappingPreview,
	ProviderMappingSource,
	ProviderProductMappingSource,
} from "@/modules/provider/provider-mapping.service";
import {
	ALL_PRODUCT_PROFILE_KINDS,
	formatAllowedPlaceholdersList,
	getProviderProductTemplateProfile,
	type ProviderProductProfileKind,
	type ProviderProductTemplateProfile,
} from "@/modules/provider/delivery-template";
import { escapeMarkdown, escapeMarkdownCode } from "@/core/shared/telegram.utils";

export interface ProviderMappingViewResult {
	messageText: string;
	keyboard: InlineKeyboard;
}

export function getCancelInlineKeyboard(): InlineKeyboard {
	return new InlineKeyboard().text("❌ انصراف", "flow:cancel");
}

export function getMarginSelectionKeyboard(defaultMarginPct: string, suggestedPriceUsd: string): InlineKeyboard {
	return new InlineKeyboard()
		.text(`✓ تایید پیش‌فرض (${defaultMarginPct}% — $${suggestedPriceUsd})`, "pmap:margin:default")
		.row()
		.text("❌ انصراف", "flow:cancel");
}

export function getDeliveryTemplateKeyboard(currentKind: ProviderProductProfileKind): InlineKeyboard {
	const keyboard = new InlineKeyboard();
	for (const kind of ALL_PRODUCT_PROFILE_KINDS) {
		if (kind !== currentKind) {
			const profile = getProviderProductTemplateProfile(kind);
			keyboard.text(`🔄 تغییر نوع به: ${profile.label}`, `pmap:profile:${kind}`).row();
		}
	}
	keyboard.text("❌ انصراف", "flow:cancel");
	return keyboard;
}

export function getMappingPreviewKeyboard(): InlineKeyboard {
	return new InlineKeyboard()
		.text("✓ تایید و ثبت نهایی", "flow:confirm")
		.text("❌ انصراف", "flow:cancel")
		.row()
		.text("✏️ تغییر نام نمایشی", "pmap:rename");
}

/**
 * Builds the Margin configuration prompt showing wholesale price, provider default margin, and suggested buyer price.
 */
export function buildMarginPromptView(
	product: ProviderProductMappingSource,
	provider: ProviderMappingSource,
	suggestedPriceUsd: string,
): ProviderMappingViewResult {
	const rawPriceStr =
		product.rawPriceUsd instanceof UsdAmount
			? product.rawPriceUsd.toFixed(2)
			: new UsdAmount(product.rawPriceUsd).toFixed(2);
	const defaultMarginStr = new Decimal(provider.defaultMarginPct).toFixed(2);
	const stockWarning = !product.inStock ? "\n⚠️ *توجه:* این محصول در حال حاضر نزد ارائه‌دهنده ناموجود است.\n" : "";

	const messageText =
		`🔗 *نگاشت محصول به کاتالوگ فروشگاه*\n\n` +
		`🏷 محصول: *${escapeMarkdown(product.name)}*\n` +
		`🏢 ارائه‌دهنده: ${escapeMarkdown(provider.name)} (\`${escapeMarkdownCode(provider.slug)}\`)\n` +
		`🆔 شناسه خارجی: \`${escapeMarkdownCode(product.externalProductId)}\`\n` +
		`💵 قیمت عمده (خام): \`$${rawPriceStr}\`\n` +
		`📊 حاشیه سود پیش‌فرض ارائه‌دهنده: \`${defaultMarginStr}%\`\n` +
		`💰 قیمت پیشنهادی برای خریدار: *$${suggestedPriceUsd}*\n` +
		`_(فرمول: قیمت عمده × (۱ + درصد سود / ۱۰۰))_` +
		stockWarning +
		`\n\nلطفاً حاشیه سود پیش‌فرض را تایید کنید یا درصد حاشیه سود دلخواه خود را وارد نمایید (مثال: \`25\` یا \`15.5\`):`;

	return {
		messageText,
		keyboard: getMarginSelectionKeyboard(defaultMarginStr, suggestedPriceUsd),
	};
}

/**
 * Builds the Delivery Template prompt showing allowed placeholders and an example template for the product profile.
 */
export function buildDeliveryTemplatePromptView(
	marginPct: string,
	buyerPriceUsd: string,
	profile: ProviderProductTemplateProfile,
): ProviderMappingViewResult {
	const allowedList = formatAllowedPlaceholdersList(profile.allowedPlaceholders);

	const messageText =
		`✅ حاشیه سود انتخاب‌شده: \`${marginPct}%\`\n` +
		`💰 قیمت نهایی برای خریدار: *$${buyerPriceUsd}*\n\n` +
		`📝 *تنظیم قالب تحویل (Delivery Template)*\n` +
		`📦 نوع محصول: *${escapeMarkdown(profile.label)}*\n` +
		`🏷 متغیرهای مجاز: ${allowedList}\n\n` +
		`لطفاً متن قالب تحویل خود را ارسال کنید (پشتیبانی از Markdown). این قالب پس از خرید با مقادیر واقعی پر شده و برای خریدار ارسال می‌شود.\n\n` +
		`💡 نمونه قالب:\n${profile.defaultTemplate}`;

	return {
		messageText,
		keyboard: getDeliveryTemplateKeyboard(profile.kind),
	};
}

/**
 * Builds the final mapping preview card summarizing all CatalogItem attributes and the rendered sample output.
 */
export function buildMappingPreviewView(preview: ProviderMappingPreview): ProviderMappingViewResult {
	const marginSourceLabel = preview.isMarginOverride ? "سفارشی" : "پیش‌فرض ارائه‌دهنده";

	const messageText =
		`📋 *پیش‌نمایش نهایی نگاشت محصول*\n\n` +
		`🏷 نام محصول در فروشگاه: *${escapeMarkdown(preview.name)}*\n` +
		`🏢 ارائه‌دهنده: ${escapeMarkdown(preview.providerName)} (\`${escapeMarkdownCode(preview.providerSlug)}\`)\n` +
		`💵 قیمت عمده: \`$${preview.rawPriceUsd.toFixed(2)}\`\n` +
		`📊 حاشیه سود: \`${preview.marginPct}%\` (${marginSourceLabel})\n` +
		`💰 قیمت فروش (دلار): *$${preview.buyerPriceUsd.toFixed(2)}*\n` +
		`⚙️ استراتژی تحویل: \`${preview.fulfillmentStrategy}\`\n\n` +
		`📝 *قالب تحویل:*\n${escapeMarkdown(preview.deliveryTemplate)}\n\n` +
		`👁 *نمونه خروجی برای خریدار:*\n${preview.renderedSample}\n\n` +
		`آیا اطلاعات فوق را برای ایجاد خدمت فعال در کاتالوگ تایید می‌کنید؟`;

	return {
		messageText,
		keyboard: getMappingPreviewKeyboard(),
	};
}
