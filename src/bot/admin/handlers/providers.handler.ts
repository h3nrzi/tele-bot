import type { Context } from "grammy";
import type { ProviderService, ProviderOverview } from "@/modules/provider/provider.service";
import { isAdmin } from "@/bot/middleware/admin.middleware";
import { escapeMarkdown } from "@/core/shared/telegram.utils";
import { getProvidersKeyboard } from "@/bot/admin/keyboards/provider.keyboards";

export interface ProvidersHandlerOptions {
	adminIds?: string | Set<bigint> | undefined;
}

/**
 * Formats a list of provider overviews and balances into an informative Telegram message.
 */
export function formatProviderOverviewMessage(overviews: ProviderOverview[]): string {
	if (overviews.length === 0) {
		return "🔌 هیچ ارائه‌دهنده‌ای (Provider) در سیستم ثبت نشده است.";
	}

	let message = "🔌 *وضعیت و موجودی ارائه‌دهندگان کالا*\n\n";

	for (const item of overviews) {
		const { provider, balance, isLow, error } = item;
		const statusIcon = provider.isEnabled ? "✅" : "⏸️";
		const statusText = provider.isEnabled ? "فعال" : "غیرفعال";

		message += `🏢 *${escapeMarkdown(provider.name)}* (\`${provider.slug}\`)\n`;
		message += `• وضعیت: ${statusIcon} ${statusText}\n`;
		message += `• آدرس وب‌سرویس: \`${escapeMarkdown(provider.baseUrl)}\`\n`;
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

async function withMarkdownFallback(send: (parseMode: "Markdown" | undefined) => Promise<unknown>): Promise<void> {
	try {
		await send("Markdown");
	} catch (err: unknown) {
		if (err instanceof Error && err.message.includes("can't parse entities")) {
			await send(undefined);
			return;
		}
		throw err;
	}
}

/**
 * Handles the /providers and /provider_balance Admin commands.
 */
export async function handleProvidersCommand(
	ctx: Context,
	providerService: ProviderService,
	options?: ProvidersHandlerOptions,
): Promise<void> {
	const senderId = ctx.from?.id;

	if (!isAdmin(senderId, options?.adminIds)) {
		await ctx.reply("⛔ دسترسی غیرمجاز. این دستور فقط برای مدیران سیستم قابل استفاده است.");
		return;
	}

	const overviews = await providerService.getProvidersOverview();
	const messageText = formatProviderOverviewMessage(overviews);
	const keyboard = getProvidersKeyboard();

	await withMarkdownFallback((parseMode) =>
		parseMode
			? ctx.reply(messageText, { parse_mode: parseMode, reply_markup: keyboard })
			: ctx.reply(messageText.replace(/[*_`\\]/g, ""), { reply_markup: keyboard }),
	);
}

/**
 * Handles the inline refresh callback 'providers:refresh'.
 */
export async function handleProvidersRefreshCallback(
	ctx: Context,
	providerService: ProviderService,
	options?: ProvidersHandlerOptions,
): Promise<void> {
	const senderId = ctx.from?.id;

	if (!isAdmin(senderId, options?.adminIds)) {
		await ctx.answerCallbackQuery({
			text: "⛔ دسترسی غیرمجاز.",
			show_alert: true,
		});
		return;
	}

	const overviews = await providerService.getProvidersOverview();
	const messageText = formatProviderOverviewMessage(overviews);
	const keyboard = getProvidersKeyboard();

	try {
		await withMarkdownFallback((parseMode) =>
			parseMode
				? ctx.editMessageText(messageText, { parse_mode: parseMode, reply_markup: keyboard })
				: ctx.editMessageText(messageText.replace(/[*_`\\]/g, ""), { reply_markup: keyboard }),
		);
	} catch {
		// Ignore identical message ("message is not modified") or transient edit failures
	}

	await ctx.answerCallbackQuery({
		text: "موجودی ارائه‌دهندگان به‌روزرسانی شد.",
	});
}
