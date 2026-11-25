import { InlineKeyboard } from "grammy";
import type { Provider } from "@/modules/provider/provider.entity";
import type { ProviderProduct } from "@/modules/provider/provider-product.entity";
import type { ProviderCatalogResult } from "@/modules/provider/provider-catalog.service";
import { escapeMarkdown, escapeMarkdownCode } from "@/core/shared/telegram.utils";
import { formatPersianDateTime } from "@/core/shared/date.utils";

export const PROVIDER_CATALOG_PAGE_SIZE = 5;

export interface ProviderCatalogViewResult {
	messageText: string;
	keyboard: InlineKeyboard;
}

function truncateText(text: string, maxLength: number): string {
	if (text.length <= maxLength) {
		return text;
	}
	return `${text.slice(0, maxLength - 3)}...`;
}

/**
 * Builds the provider selection prompt shown when /provider_catalog is invoked without a slug argument.
 */
export function buildProviderCatalogPickerView(providers: Provider[]): ProviderCatalogViewResult {
	const keyboard = new InlineKeyboard();

	if (providers.length === 0) {
		return {
			messageText: "🔌 هیچ ارائه‌دهنده‌ای (Provider) در سیستم ثبت نشده است.",
			keyboard,
		};
	}

	for (const provider of providers) {
		const statusIcon = provider.isEnabled ? "✅" : "⏸️";
		keyboard.text(`${statusIcon} ${provider.name} (${provider.slug})`, `pcat:list:${provider.slug}:1`).row();
	}

	const sampleSlug = providers[0]!.slug;
	const messageText =
		`📦 *مرورگر کاتالوگ ارائه‌دهندگان*\n\n` +
		`لطفاً یکی از ارائه‌دهندگان زیر را انتخاب کنید یا دستور را به شکل زیر ارسال نمایید:\n` +
		`\`/provider_catalog ${sampleSlug}\``;

	return { messageText, keyboard };
}

/**
 * Builds the paginated list view and inline keyboard for a provider's catalog.
 */
export function buildProviderCatalogListView(result: ProviderCatalogResult, targetPage = 1): ProviderCatalogViewResult {
	const { provider, products, fromCache, syncedAt } = result;
	const totalCount = products.length;
	const totalPages = Math.max(1, Math.ceil(totalCount / PROVIDER_CATALOG_PAGE_SIZE));
	const page = Math.max(1, Math.min(targetPage, totalPages));
	const startIndex = (page - 1) * PROVIDER_CATALOG_PAGE_SIZE;
	const itemsOnPage = products.slice(startIndex, startIndex + PROVIDER_CATALOG_PAGE_SIZE);

	const sourceLabel = fromCache ? "کش محلی" : "دریافت زنده";
	let header =
		`📦 *کاتالوگ ارائه‌دهنده: ${escapeMarkdown(provider.name)}* (\`${provider.slug}\`)\n` +
		`🔄 منبع: ${sourceLabel} | صفحه ${page} از ${totalPages} (${totalCount} محصول)`;

	if (syncedAt) {
		header += `\n🕒 آخرین همگام‌سازی: ${formatPersianDateTime(syncedAt)}`;
	}
	if (!provider.isEnabled) {
		header += `\n⚠️ *این ارائه‌دهنده در حال حاضر غیرفعال است.*`;
	}

	const keyboard = new InlineKeyboard();

	if (totalCount === 0) {
		keyboard.text("🔄 به‌روزرسانی زنده", `pcat:refresh:${provider.slug}`);
		return {
			messageText: `${header}\n\nهیچ محصولی در کاتالوگ این ارائه‌دهنده یافت نشد.`,
			keyboard,
		};
	}

	const lines = itemsOnPage.map((product, index) => {
		const itemNumber = startIndex + index + 1;
		const stockLabel = product.inStock ? "✅ موجود" : "❌ ناموجود";
		const rawDesc = product.description ? truncateText(product.description, 100) : "—";
		const descText = rawDesc === "—" ? "—" : escapeMarkdown(rawDesc);

		return (
			`${itemNumber}. ${stockLabel} | *${escapeMarkdown(product.name)}*\n` +
			`   💵 قیمت عمده: \`$${product.rawPriceUsd.toFixed(2)}\`\n` +
			`   📝 توضیحات: ${descText}`
		);
	});

	for (const product of itemsOnPage) {
		const stockIcon = product.inStock ? "✅" : "❌";
		const buttonTitle = truncateText(product.name, 28);
		keyboard
			.text(`${stockIcon} ${buttonTitle} — $${product.rawPriceUsd.toFixed(2)}`, `pcat:view:${product.id}:${page}`)
			.row();
	}

	if (totalPages > 1) {
		if (page > 1) {
			keyboard.text("← صفحه قبل", `pcat:list:${provider.slug}:${page - 1}`);
		}
		if (page < totalPages) {
			keyboard.text("صفحه بعد →", `pcat:list:${provider.slug}:${page + 1}`);
		}
		keyboard.row();
	}

	keyboard.text("🔄 به‌روزرسانی زنده", `pcat:refresh:${provider.slug}`);

	return {
		messageText: `${header}\n\n${lines.join("\n\n")}`,
		keyboard,
	};
}

/**
 * Builds the detailed card view and inline keyboard for a single ProviderProduct.
 */
export function buildProviderProductDetailView(
	product: ProviderProduct,
	provider: Provider,
	page = 1,
): ProviderCatalogViewResult {
	const stockLabel = product.inStock ? "✅ موجود" : "❌ ناموجود";
	const descText = product.description ? escapeMarkdown(product.description) : "ندارد";

	let metadataBlock = "";
	if (product.metadata && Object.keys(product.metadata).length > 0) {
		const entries = Object.entries(product.metadata).map(([key, value]) => {
			const formattedValue = typeof value === "boolean" ? (value ? "بله" : "خیر") : String(value);
			return `• ${escapeMarkdown(key)}: \`${escapeMarkdownCode(formattedValue)}\``;
		});
		metadataBlock = `\n⚙️ *مشخصات فنی:*\n${entries.join("\n")}`;
	}

	const messageText =
		`📦 *جزئیات محصول ارائه‌دهنده*\n\n` +
		`🏢 ارائه‌دهنده: ${escapeMarkdown(provider.name)} (\`${provider.slug}\`)\n` +
		`🏷 نام محصول: *${escapeMarkdown(product.name)}*\n` +
		`🆔 شناسه خارجی: \`${escapeMarkdownCode(product.externalProductId)}\`\n` +
		`💵 قیمت عمده (دلار): *$${product.rawPriceUsd.toFixed(2)}*\n` +
		`📊 وضعیت موجودی: ${stockLabel}\n` +
		`📝 توضیحات: ${descText}` +
		metadataBlock +
		`\n🕒 آخرین همگام‌سازی: ${formatPersianDateTime(product.lastSyncedAt)}`;

	const keyboard = new InlineKeyboard()
		.text("🔗 نگاشت به کاتالوگ", `pcat:map:${product.id}`)
		.row()
		.text("🔙 بازگشت به لیست", `pcat:list:${provider.slug}:${page}`);

	return { messageText, keyboard };
}
