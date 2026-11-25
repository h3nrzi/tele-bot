import type { Context } from "grammy";
import { InlineKeyboard } from "grammy";
import type { BotConversation } from "@/bot/context";
import { isCancelCommand } from "@/bot/admin/conversations/catalog.conversation";

export type ConversationWaitOutcome =
	{ cancelled: true } | { cancelled: false; ctx: Context; text: string; cb: string | undefined };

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
): Promise<ConversationWaitOutcome> {
	const nextCtx = await conversation.wait();
	const text = nextCtx.message?.text ?? "";
	const cb = nextCtx.callbackQuery?.data;

	if (cb === "flow:cancel" || isCancelCommand(text)) {
		await answerCallbackSafely(nextCtx);
		await nextCtx.reply(cancelMessage);
		return { cancelled: true };
	}

	return { cancelled: false, ctx: nextCtx, text, cb };
}
