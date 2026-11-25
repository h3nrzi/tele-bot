import type { Context, InlineKeyboard } from "grammy";
import type { BotContext } from "@/bot/context";
import type { ProviderService } from "@/modules/provider/provider.service";
import { ensureAdminCallback, isAdmin } from "@/bot/middleware/admin.middleware";
import { editWithMarkdownFallback, replyWithMarkdownFallback } from "@/core/shared/telegram.utils";
import {
	buildProviderManageView,
	buildProvidersOverviewView,
	formatProviderOverviewMessage,
} from "@/bot/admin/keyboards/provider.keyboards";
import { ProviderNotFoundError } from "@/modules/provider/provider.errors";
import { REGISTER_PROVIDER_CONVERSATION_ID } from "@/bot/admin/conversations/provider-register.conversation";
import { EDIT_PROVIDER_FIELD_CONVERSATION_ID } from "@/bot/admin/conversations/provider-edit.conversation";

export { formatProviderOverviewMessage };

export interface ProvidersHandlerOptions {
	adminIds?: string | Set<bigint> | undefined;
}

async function safeEditMarkdown(ctx: Context, messageText: string, keyboard: InlineKeyboard): Promise<void> {
	try {
		await editWithMarkdownFallback(ctx, messageText, { reply_markup: keyboard });
	} catch {
		// Ignore identical message ("message is not modified") or transient edit failures
	}
}

async function renderOverviewEdit(ctx: Context, providerService: ProviderService): Promise<void> {
	const overviews = await providerService.getProvidersOverview();
	const { messageText, keyboard } = buildProvidersOverviewView(overviews);
	await safeEditMarkdown(ctx, messageText, keyboard);
}

async function enterFreshConversation(
	ctx: BotContext,
	conversationId: string,
	options?: ProvidersHandlerOptions,
): Promise<void> {
	if (!(await ensureAdminCallback(ctx, options))) {
		return;
	}

	try {
		await ctx.conversation.exit(conversationId);
	} catch {}

	await ctx.conversation.enter(conversationId);
}

/**
 * Handles the /providers and /provider_balance Admin commands.
 */
export async function handleProvidersCommand(
	ctx: Context,
	providerService: ProviderService,
	options?: ProvidersHandlerOptions,
): Promise<void> {
	if (!isAdmin(ctx.from?.id, options?.adminIds)) {
		await ctx.reply("⛔ دسترسی غیرمجاز. این دستور فقط برای مدیران سیستم قابل استفاده است.");
		return;
	}

	const overviews = await providerService.getProvidersOverview();
	const { messageText, keyboard } = buildProvidersOverviewView(overviews);

	await replyWithMarkdownFallback(ctx, messageText, { reply_markup: keyboard });
}

/**
 * Handles the inline refresh callback 'providers:refresh'.
 */
export async function handleProvidersRefreshCallback(
	ctx: Context,
	providerService: ProviderService,
	options?: ProvidersHandlerOptions,
): Promise<void> {
	if (!(await ensureAdminCallback(ctx, options))) {
		return;
	}

	await renderOverviewEdit(ctx, providerService);

	await ctx.answerCallbackQuery({
		text: "موجودی ارائه‌دهندگان به‌روزرسانی شد.",
	});
}

/**
 * Handles returning to the /providers overview list via 'providers:list'.
 */
export async function handleProvidersListCallback(
	ctx: Context,
	providerService: ProviderService,
	options?: ProvidersHandlerOptions,
): Promise<void> {
	if (!(await ensureAdminCallback(ctx, options))) {
		return;
	}

	await renderOverviewEdit(ctx, providerService);
	await ctx.answerCallbackQuery();
}

/**
 * Handles tapping [⚙️ مدیریت <Name>] (`provider:manage:<providerId>`).
 */
export async function handleProviderManageCallback(
	ctx: Context,
	providerService: ProviderService,
	options?: ProvidersHandlerOptions,
): Promise<void> {
	if (!(await ensureAdminCallback(ctx, options))) {
		return;
	}

	const match = ctx.callbackQuery?.data?.match(/^provider:manage:([^:]+)$/);
	if (!match || !match[1]) {
		await ctx.answerCallbackQuery({ text: "⚠️ شناسه ارائه‌دهنده نامعتبر است.", show_alert: true });
		return;
	}

	const provider = await providerService.findById(match[1]);
	if (!provider) {
		await ctx.answerCallbackQuery({ text: "⚠️ ارائه‌دهنده مورد نظر یافت نشد.", show_alert: true });
		return;
	}

	const { messageText, keyboard } = buildProviderManageView(provider, providerService.getMaskedApiKey(provider));
	await safeEditMarkdown(ctx, messageText, keyboard);
	await ctx.answerCallbackQuery();
}

/**
 * Handles toggling a Provider's enabled state (`provider:toggle:<providerId>`).
 */
export async function handleProviderToggleCallback(
	ctx: Context,
	providerService: ProviderService,
	options?: ProvidersHandlerOptions,
): Promise<void> {
	if (!(await ensureAdminCallback(ctx, options))) {
		return;
	}

	const match = ctx.callbackQuery?.data?.match(/^provider:toggle:([^:]+)$/);
	if (!match || !match[1]) {
		await ctx.answerCallbackQuery({ text: "⚠️ شناسه ارائه‌دهنده نامعتبر است.", show_alert: true });
		return;
	}

	try {
		const updated = await providerService.toggleEnabled(match[1]);
		const { messageText, keyboard } = buildProviderManageView(updated, providerService.getMaskedApiKey(updated));
		await safeEditMarkdown(ctx, messageText, keyboard);
		await ctx.answerCallbackQuery({
			text: updated.isEnabled ? "✅ ارائه‌دهنده فعال شد." : "⏸️ ارائه‌دهنده غیرفعال شد.",
		});
	} catch (error) {
		if (error instanceof ProviderNotFoundError) {
			await ctx.answerCallbackQuery({ text: "⚠️ ارائه‌دهنده مورد نظر یافت نشد.", show_alert: true });
			return;
		}
		await ctx.answerCallbackQuery({ text: "❌ خطا در تغییر وضعیت ارائه‌دهنده.", show_alert: true });
	}
}

/**
 * Handles tapping [➕ افزودن ارائه‌دهنده] (`provider:add`).
 */
export async function handleProviderAddCallback(ctx: BotContext, options?: ProvidersHandlerOptions): Promise<void> {
	await enterFreshConversation(ctx, REGISTER_PROVIDER_CONVERSATION_ID, options);
}

/**
 * Handles tapping field edit actions (`provider:edit:<field>:<providerId>`).
 */
export async function handleProviderEditCallback(ctx: BotContext, options?: ProvidersHandlerOptions): Promise<void> {
	await enterFreshConversation(ctx, EDIT_PROVIDER_FIELD_CONVERSATION_ID, options);
}
