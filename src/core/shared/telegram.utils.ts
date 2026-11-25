import type { Context } from "grammy";

/**
 * Normalizes a Telegram Chat ID from number, bigint, or string to bigint.
 */
export function normalizeChatId(chatId: bigint | number | string): bigint {
	return typeof chatId === "bigint" ? chatId : BigInt(chatId);
}

/**
 * Checks if the message text is a cancel command (/cancel or cancel).
 */
export function isCancelCommand(raw: string): boolean {
	if (!raw) {
		return false;
	}
	const trimmed = raw.trim();
	return (
		/^\/cancel(@\w+)?$/i.test(trimmed) ||
		trimmed.toLowerCase() === "cancel" ||
		trimmed === "انصراف" ||
		trimmed === "لغو" ||
		trimmed === "❌ انصراف" ||
		trimmed === "❌ لغو" ||
		trimmed === "❌ لغو درخواست" ||
		trimmed === "لغو درخواست"
	);
}

/**
 * Validates whether a string is a valid UUID v4 format.
 */
export function isValidUuid(id: string): boolean {
	if (!id) {
		return false;
	}
	return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

/**
 * Escapes special Telegram Markdown (legacy v1) characters in dynamic text.
 * Characters '_', '*', '`', '[' and '\' are escaped with a preceding backslash.
 */
export function escapeMarkdown(text: string): string {
	if (!text) {
		return "";
	}
	return text.replace(/([\\_*`\[])/g, "\\$1");
}

/**
 * Escapes characters that break Telegram legacy Markdown inside inline `code` spans.
 * Underscores and asterisks inside backticks are rendered literally by Telegram.
 */
export function escapeMarkdownCode(text: string): string {
	if (!text) {
		return "";
	}
	return text.replace(/([\\`])/g, "\\$1");
}

/**
 * Extracts the numerical bot Telegram ID from a Telegram Bot API token.
 * Telegram Bot API tokens are formatted as `<bot_id>:<token_secret>`.
 */
export function parseBotIdFromToken(token?: string | null): bigint | null {
	if (!token) {
		return null;
	}
	const match = token.trim().match(/^(\d+):/);
	if (!match || !match[1]) {
		return null;
	}
	return BigInt(match[1]);
}

/**
 * Formats a Telegram user's display name or handle.
 * Prefers `@username`, then `first_name`, and falls back to string representation of `id`.
 */
export function formatUserDisplayName(user: {
	id: number | bigint;
	username?: string | null | undefined;
	first_name?: string | null | undefined;
}): string {
	if (user.username) {
		return `@${user.username}`;
	}
	return user.first_name || String(user.id);
}

/**
 * Strips legacy Telegram Markdown formatting characters for plain-text fallback delivery.
 */
export function stripTelegramMarkdown(text: string): string {
	return text.replace(/[*_`\\]/g, "");
}

/**
 * Executes a Telegram send/edit call with legacy Markdown formatting, falling back to plain text
 * if Telegram rejects entity parsing.
 */
export async function withMarkdownFallback(
	send: (parseMode: "Markdown" | undefined) => Promise<unknown>,
): Promise<void> {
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
 * Replies to a context using Markdown formatting with automatic plain-text fallback on entity errors.
 */
export async function replyWithMarkdownFallback(
	ctx: Context,
	messageText: string,
	options?: {
		reply_markup?: Parameters<Context["reply"]>[1] extends infer O
			? O extends { reply_markup?: infer R }
				? R
				: never
			: never;
	},
): Promise<void> {
	await withMarkdownFallback((parseMode) =>
		parseMode
			? ctx.reply(messageText, { parse_mode: parseMode, ...options })
			: ctx.reply(stripTelegramMarkdown(messageText), options),
	);
}

/**
 * Edits a context's message using Markdown formatting with automatic plain-text fallback on entity errors.
 */
export async function editWithMarkdownFallback(
	ctx: Context,
	messageText: string,
	options?: {
		reply_markup?: Parameters<Context["editMessageText"]>[1] extends infer O
			? O extends { reply_markup?: infer R }
				? R
				: never
			: never;
	},
): Promise<void> {
	await withMarkdownFallback((parseMode) =>
		parseMode
			? ctx.editMessageText(messageText, { parse_mode: parseMode, ...options })
			: ctx.editMessageText(stripTelegramMarkdown(messageText), options),
	);
}

/**
 * Best-effort deletion of the incoming Buyer or Admin message (e.g., plaintext API keys or passwords).
 * Silently ignores failures when Telegram rejects deletion due to chat permissions or unsupported clients.
 */
export async function tryDeleteMessage(ctx: Context): Promise<void> {
	if (!ctx.message) {
		return;
	}
	try {
		if (typeof ctx.deleteMessage === "function") {
			await ctx.deleteMessage();
		} else if (ctx.chat?.id && ctx.message.message_id) {
			await ctx.api.deleteMessage(ctx.chat.id, ctx.message.message_id);
		}
	} catch {
		// Best-effort deletion: ignore unsupported/permission errors
	}
}
