import type { Context, InlineKeyboard } from "grammy";
import type { BotContext } from "@/bot/context";
import type { ProviderService } from "@/modules/provider/provider.service";
import type { ProviderCatalogService } from "@/modules/provider/provider-catalog.service";
import { ProviderDisabledError, ProviderError, ProviderNotFoundError } from "@/modules/provider/provider.errors";
import { isAdmin } from "@/bot/middleware/admin.middleware";
import { editWithMarkdownFallback, replyWithMarkdownFallback } from "@/core/shared/telegram.utils";
import {
	buildProviderCatalogListView,
	buildProviderCatalogPickerView,
	buildProviderProductDetailView,
} from "@/bot/admin/keyboards/provider-catalog.keyboards";
import { MAP_PROVIDER_PRODUCT_CONVERSATION_ID } from "@/bot/admin/conversations/provider-mapping.conversation";

export interface ProviderCatalogHandlerOptions {
	adminIds?: string | Set<bigint> | undefined;
}

async function ensureAdminCallback(ctx: Context, options?: ProviderCatalogHandlerOptions): Promise<boolean> {
	if (isAdmin(ctx.from?.id, options?.adminIds)) {
		return true;
	}
	await ctx.answerCallbackQuery({
		text: "⛔ دسترسی غیرمجاز.",
		show_alert: true,
	});
	return false;
}

async function safeEditMarkdown(ctx: Context, messageText: string, keyboard: InlineKeyboard): Promise<void> {
	try {
		await editWithMarkdownFallback(ctx, messageText, { reply_markup: keyboard });
	} catch {
		// Ignore identical message ("message is not modified") or transient Telegram edit failures
	}
}

function formatCatalogFetchError(error: unknown, slug: string): string {
	if (error instanceof ProviderNotFoundError) {
		return `❌ ارائه‌دهنده‌ای با شناسه '${slug}' یافت نشد.`;
	}
	if (error instanceof ProviderDisabledError) {
		return `⛔ ارائه‌دهنده '${slug}' در حال حاضر غیرفعال است و دریافت زنده امکان‌پذیر نیست.`;
	}
	const message = error instanceof Error ? error.message : String(error);
	return `❌ خطا در دریافت کاتالوگ ارائه‌دهنده: ${message}`;
}

/**
 * Handles the /provider_catalog [<SLUG>] [refresh] Admin command.
 */
export async function handleProviderCatalogCommand(
	ctx: Context,
	providerCatalogService: ProviderCatalogService,
	providerService: ProviderService,
	options?: ProviderCatalogHandlerOptions,
): Promise<void> {
	if (!isAdmin(ctx.from?.id, options?.adminIds)) {
		await ctx.reply("⛔ دسترسی غیرمجاز. این دستور فقط برای مدیران سیستم قابل استفاده است.");
		return;
	}

	const rawArg =
		typeof ctx.match === "string" ? ctx.match : (ctx.message?.text ?? "").replace(/^\/provider_catalog(@\w+)?/i, "");
	const tokens = rawArg.trim().split(/\s+/).filter(Boolean);

	if (tokens.length === 0) {
		const providers = await providerService.listAll();
		const { messageText, keyboard } = buildProviderCatalogPickerView(providers);
		await replyWithMarkdownFallback(ctx, messageText, { reply_markup: keyboard });
		return;
	}

	const slug = tokens[0]!.toUpperCase();
	const refreshFlag = tokens[1]?.toLowerCase();
	const refresh = refreshFlag === "refresh" || refreshFlag === "--refresh";

	try {
		const result = await providerCatalogService.getCatalog(slug, { refresh });
		const { messageText, keyboard } = buildProviderCatalogListView(result, 1);
		await replyWithMarkdownFallback(ctx, messageText, { reply_markup: keyboard });
	} catch (error) {
		await ctx.reply(formatCatalogFetchError(error, slug));
	}
}

/**
 * Handles pagination / provider selection callbacks: pcat:list:<SLUG>:<page>.
 */
export async function handleProviderCatalogListCallback(
	ctx: Context,
	providerCatalogService: ProviderCatalogService,
	options?: ProviderCatalogHandlerOptions,
): Promise<void> {
	if (!(await ensureAdminCallback(ctx, options))) {
		return;
	}

	const match = ctx.callbackQuery?.data?.match(/^pcat:list:([^:]+):(\d+)$/);
	if (!match || !match[1] || !match[2]) {
		await ctx.answerCallbackQuery({ text: "⚠️ درخواست نامعتبر است.", show_alert: true });
		return;
	}

	const slug = match[1].toUpperCase();
	const page = parseInt(match[2], 10);

	try {
		const result = await providerCatalogService.getCatalog(slug);
		const { messageText, keyboard } = buildProviderCatalogListView(result, page);
		await safeEditMarkdown(ctx, messageText, keyboard);
		await ctx.answerCallbackQuery();
	} catch (error) {
		await ctx.answerCallbackQuery({
			text: formatCatalogFetchError(error, slug),
			show_alert: true,
		});
	}
}

/**
 * Handles live refresh callbacks: pcat:refresh:<SLUG>.
 */
export async function handleProviderCatalogRefreshCallback(
	ctx: Context,
	providerCatalogService: ProviderCatalogService,
	options?: ProviderCatalogHandlerOptions,
): Promise<void> {
	if (!(await ensureAdminCallback(ctx, options))) {
		return;
	}

	const match = ctx.callbackQuery?.data?.match(/^pcat:refresh:([^:]+)$/);
	if (!match || !match[1]) {
		await ctx.answerCallbackQuery({ text: "⚠️ درخواست نامعتبر است.", show_alert: true });
		return;
	}

	const slug = match[1].toUpperCase();

	try {
		const result = await providerCatalogService.getCatalog(slug, { refresh: true });
		const { messageText, keyboard } = buildProviderCatalogListView(result, 1);
		await safeEditMarkdown(ctx, messageText, keyboard);
		await ctx.answerCallbackQuery({
			text: "✅ کاتالوگ از وب‌سرویس به‌روزرسانی شد.",
		});
	} catch (error) {
		const alertMessage =
			error instanceof ProviderError
				? formatCatalogFetchError(error, slug)
				: "❌ خطا در ارتباط با وب‌سرویس ارائه‌دهنده.";
		await ctx.answerCallbackQuery({
			text: alertMessage.slice(0, 190),
			show_alert: true,
		});
	}
}

/**
 * Handles product detail card callbacks: pcat:view:<productId>[:<page>].
 */
export async function handleProviderCatalogViewCallback(
	ctx: Context,
	providerCatalogService: ProviderCatalogService,
	options?: ProviderCatalogHandlerOptions,
): Promise<void> {
	if (!(await ensureAdminCallback(ctx, options))) {
		return;
	}

	const match = ctx.callbackQuery?.data?.match(/^pcat:view:([^:]+)(?::(\d+))?$/);
	if (!match || !match[1]) {
		await ctx.answerCallbackQuery({ text: "⚠️ شناسه محصول نامعتبر است.", show_alert: true });
		return;
	}

	const productId = match[1];
	const page = match[2] ? parseInt(match[2], 10) : 1;

	const found = await providerCatalogService.getProductWithProvider(productId);
	if (!found) {
		await ctx.answerCallbackQuery({
			text: "⚠️ محصول مورد نظر یافت نشد.",
			show_alert: true,
		});
		return;
	}

	const { messageText, keyboard } = buildProviderProductDetailView(found.product, found.provider, page);
	await safeEditMarkdown(ctx, messageText, keyboard);
	await ctx.answerCallbackQuery();
}

/**
 * Handles tapping [🔗 نگاشت به کاتالوگ] (`pcat:map:<productId>`):
 * verifies Admin privilege and starts a fresh provider-mapping setup conversation.
 */
export async function handleProviderCatalogMapCallback(
	ctx: BotContext,
	options?: ProviderCatalogHandlerOptions,
): Promise<void> {
	if (!(await ensureAdminCallback(ctx, options))) {
		return;
	}

	try {
		await ctx.conversation.exit(MAP_PROVIDER_PRODUCT_CONVERSATION_ID);
	} catch {}

	await ctx.conversation.enter(MAP_PROVIDER_PRODUCT_CONVERSATION_ID);
}
