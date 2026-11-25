import { InlineKeyboard } from "grammy";
import type { Provider } from "@/modules/provider/provider.entity";
import type { ProviderSlug } from "@/modules/provider/provider.schema";
import type { ProviderOverview } from "@/modules/provider/provider.service";
import { ALL_PROVIDER_SLUGS, getProviderDefaults } from "@/modules/provider/provider-config";
import { escapeMarkdown, escapeMarkdownCode } from "@/core/shared/telegram.utils";

export interface ProviderViewResult {
	messageText: string;
	keyboard: InlineKeyboard;
}

/**
 * Computes unregistered provider slugs from a list of registered providers or overviews.
 */
export function getRemainingProviderSlugs(overviews: readonly ProviderOverview[]): ProviderSlug[] {
	const registered = new Set(overviews.map((item) => item.provider.slug));
	return ALL_PROVIDER_SLUGS.filter((slug) => !registered.has(slug));
}

/**
 * Builds the inline keyboard for the /providers and /provider_balance views.
 */
export function getProvidersKeyboard(
	overviews: readonly ProviderOverview[] = [],
	availableSlugs: readonly ProviderSlug[] = getRemainingProviderSlugs(overviews),
): InlineKeyboard {
	const keyboard = new InlineKeyboard();

	if (overviews.length === 0) {
		if (availableSlugs.length > 0) {
			keyboard.text("➕ افزودن ارائه‌دهنده", "provider:add");
		}
		return keyboard;
	}

	for (const { provider } of overviews) {
		keyboard.text(`⚙️ مدیریت ${provider.name}`, `provider:manage:${provider.id}`).row();
	}

	if (availableSlugs.length > 0) {
		keyboard.text("➕ افزودن ارائه‌دهنده", "provider:add").row();
	}

	keyboard.text("🔄 به‌روزرسانی موجودی", "providers:refresh");
	return keyboard;
}

/**
 * Formats a list of provider overviews and balances into an informative Telegram message.
 */
export function formatProviderOverviewMessage(overviews: readonly ProviderOverview[]): string {
	if (overviews.length === 0) {
		return (
			"🔌 هیچ ارائه‌دهنده‌ای (Provider) در سیستم ثبت نشده است.\n\n" +
			"برای اتصال به وب‌سرویس‌های تامین کالا (ProdSeller، PixVerify) و شروع فروش خودکار، روی دکمه زیر کلیک کنید:"
		);
	}

	let message = "🔌 *وضعیت و موجودی ارائه‌دهندگان کالا*\n\n";

	for (const item of overviews) {
		const { provider, balance, isLow, error } = item;
		const statusIcon = provider.isEnabled ? "✅" : "⏸️";
		const statusText = provider.isEnabled ? "فعال" : "غیرفعال";

		message += `🏢 *${escapeMarkdown(provider.name)}* (\`${provider.slug}\`)\n`;
		message += `• وضعیت: ${statusIcon} ${statusText}\n`;
		message += `• آدرس وب‌سرویس: \`${escapeMarkdownCode(provider.baseUrl)}\`\n`;
		message += `• مارجین پیش‌فرض: ${provider.defaultMarginPct.toFixed(2)}%\n`;
		message += `• آستانه هشدار موجودی: $${provider.balanceThresholdUsd.toFixed(2)}\n`;
		message += `• سقف درخواست: ${provider.rateLimitRpm} RPM\n`;

		if (error) {
			message += `• موجودی زنده: ❌ خطا در دریافت (${escapeMarkdown(error)})\n`;
		} else if (balance) {
			message += `• موجودی زنده: 💰 *$${balance.toFixed(2)}*\n`;
			if (isLow) {
				message += `⚠️ *هشدار: موجودی ($${balance.toFixed(2)}) کمتر از حداقل مجاز ($${provider.balanceThresholdUsd.toFixed(2)}) است!*\n`;
			}
		} else {
			message += `• موجودی زنده: —\n`;
		}
		message += "\n";
	}

	return message.trim();
}

/**
 * Builds both message text and inline keyboard for /providers and /provider_balance views.
 */
export function buildProvidersOverviewView(overviews: readonly ProviderOverview[]): ProviderViewResult {
	const availableSlugs = getRemainingProviderSlugs(overviews);
	return {
		messageText: formatProviderOverviewMessage(overviews),
		keyboard: getProvidersKeyboard(overviews, availableSlugs),
	};
}

/**
 * Builds the inline keyboard for managing a single registered Provider.
 */
export function getProviderManageKeyboard(provider: Provider): InlineKeyboard {
	const toggleLabel = provider.isEnabled ? "⏸️ غیرفعال‌سازی" : "✅ فعال‌سازی";
	return new InlineKeyboard()
		.text(toggleLabel, `provider:toggle:${provider.id}`)
		.row()
		.text("🔑 تغییر کلید API", `provider:edit:apiKey:${provider.id}`)
		.text("🌐 تغییر Base URL", `provider:edit:baseUrl:${provider.id}`)
		.row()
		.text("📊 تغییر مارجین پیش‌فرض", `provider:edit:margin:${provider.id}`)
		.text("💵 تغییر آستانه موجودی", `provider:edit:threshold:${provider.id}`)
		.row()
		.text("🔙 بازگشت به لیست ارائه‌دهندگان", "providers:list");
}

/**
 * Builds the detailed per-provider management card with masked API key and action buttons.
 */
export function buildProviderManageView(provider: Provider, maskedApiKey: string): ProviderViewResult {
	const statusIcon = provider.isEnabled ? "✅" : "⏸️";
	const statusText = provider.isEnabled ? "فعال" : "غیرفعال";
	const keyPreview = maskedApiKey || "••••";

	const messageText =
		`⚙️ *مدیریت ارائه‌دهنده: ${escapeMarkdown(provider.name)}* (\`${provider.slug}\`)\n\n` +
		`🔘 وضعیت: ${statusIcon} ${statusText}\n` +
		`🌐 آدرس وب‌سرویس: \`${escapeMarkdownCode(provider.baseUrl)}\`\n` +
		`🔑 کلید API: \`${escapeMarkdownCode(keyPreview)}\` _(رمزنگاری AES-256-GCM)_\n` +
		`📊 مارجین پیش‌فرض: \`${provider.defaultMarginPct.toFixed(2)}%\`\n` +
		`💵 آستانه هشدار موجودی: \`$${provider.balanceThresholdUsd.toFixed(2)}\`\n` +
		`⏱ سقف درخواست: \`${provider.rateLimitRpm} RPM\`\n\n` +
		`برای تغییر وضعیت یا ویرایش تنظیمات، از دکمه‌های زیر استفاده کنید:`;

	return {
		messageText,
		keyboard: getProviderManageKeyboard(provider),
	};
}

export function getProviderSlugSelectionKeyboard(availableSlugs: readonly ProviderSlug[]): InlineKeyboard {
	const keyboard = new InlineKeyboard();
	for (const slug of availableSlugs) {
		const defaults = getProviderDefaults(slug);
		keyboard.text(`🏢 ${defaults.defaultName} (${slug})`, `provider:reg:slug:${slug}`).row();
	}
	keyboard.text("❌ انصراف", "flow:cancel");
	return keyboard;
}

export function getProviderDefaultInputKeyboard(defaultLabel: string): InlineKeyboard {
	return new InlineKeyboard()
		.text(`✓ پیش‌فرض (${defaultLabel})`, "provider:reg:default")
		.row()
		.text("❌ انصراف", "flow:cancel");
}

export function getProviderRegistrationConfirmKeyboard(): InlineKeyboard {
	return new InlineKeyboard().text("✓ تایید و ثبت ارائه‌دهنده", "flow:confirm").text("❌ انصراف", "flow:cancel");
}

export interface ProviderRegistrationPreviewInput {
	slug: ProviderSlug;
	name: string;
	baseUrl: string;
	maskedApiKey: string;
	defaultMarginPct: string;
	balanceThresholdUsd: string;
	rateLimitRpm: number;
}

/**
 * Builds the masked registration summary preview card before persistence.
 */
export function buildProviderRegistrationPreviewView(input: ProviderRegistrationPreviewInput): ProviderViewResult {
	const messageText =
		`📋 *پیش‌نمایش ثبت ارائه‌دهنده جدید*\n\n` +
		`🆔 شناسه سیستمی (Slug): \`${input.slug}\`\n` +
		`🏷 نام نمایشی: *${escapeMarkdown(input.name)}*\n` +
		`🌐 آدرس وب‌سرویس: \`${escapeMarkdownCode(input.baseUrl)}\`\n` +
		`🔑 کلید API: \`${escapeMarkdownCode(input.maskedApiKey || "••••")}\` _(رمزنگاری AES-256-GCM)_\n` +
		`📊 مارجین پیش‌فرض: \`${input.defaultMarginPct}%\`\n` +
		`💵 آستانه هشدار موجودی: \`$${input.balanceThresholdUsd}\`\n` +
		`⏱ سقف درخواست: \`${input.rateLimitRpm} RPM\`\n\n` +
		`آیا اطلاعات فوق را برای ثبت تایید می‌کنید؟`;

	return {
		messageText,
		keyboard: getProviderRegistrationConfirmKeyboard(),
	};
}
