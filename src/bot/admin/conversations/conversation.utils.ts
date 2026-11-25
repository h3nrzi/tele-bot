import type { Context } from "grammy";
import { InlineKeyboard } from "grammy";
import type { BotConversation } from "@/bot/context";
import { isAdmin } from "@/bot/middleware/admin.middleware";
import { isCancelCommand } from "@/core/shared/telegram.utils";

export type ConversationWaitOutcome =
	{ cancelled: true } | { cancelled: false; ctx: Context; text: string; cb: string | undefined };

export interface WaitForInputOptions {
	requireAdmin?: boolean | undefined;
	adminIds?: string | Set<bigint> | undefined;
}

export function getFlowCancelKeyboard(): InlineKeyboard {
	return new InlineKeyboard().text("❌ انصراف", "flow:cancel");
}

export async function answerCallbackSafely(ctx: Context): Promise<void> {
	if (ctx.callbackQuery) {
		try {
			await ctx.answerCallbackQuery();
		} catch {}
	}
}

export async function waitForInputOrCancel(
	conversation: BotConversation,
	cancelMessage: string,
	options?: WaitForInputOptions,
): Promise<ConversationWaitOutcome> {
	while (true) {
		const nextCtx = await conversation.wait();

		if (options?.requireAdmin && !isAdmin(nextCtx.from?.id, options.adminIds)) {
			if (nextCtx.callbackQuery) {
				try {
					await nextCtx.answerCallbackQuery({
						text: "⛔ دسترسی غیرمجاز.",
						show_alert: true,
					});
				} catch {}
			}
			continue;
		}

		const text = nextCtx.message?.text ?? "";
		const cb = nextCtx.callbackQuery?.data;

		if (cb === "flow:cancel" || isCancelCommand(text)) {
			await answerCallbackSafely(nextCtx);
			await nextCtx.reply(cancelMessage);
			return { cancelled: true };
		}

		return { cancelled: false, ctx: nextCtx, text, cb };
	}
}
