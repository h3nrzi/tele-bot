import type { Context } from "grammy";
import type { BotConversation } from "@/bot/context";
import type { ProviderService, UpdateProviderDto } from "@/modules/provider/provider.service";
import { Provider } from "@/modules/provider/provider.entity";
import type { ProviderSlug } from "@/modules/provider/provider.schema";
import {
	maskApiKey,
	parseBalanceThresholdInput,
	parseResellerMarginInput,
	validateProviderBaseUrl,
} from "@/modules/provider/provider-config";
import { ProviderError } from "@/modules/provider/provider.errors";
import { isAdmin } from "@/bot/middleware/admin.middleware";
import {
	answerCallbackSafely,
	getFlowCancelKeyboard,
	waitForInputOrCancel,
} from "@/bot/admin/conversations/conversation.utils";
import { buildProviderManageView } from "@/bot/admin/keyboards/provider.keyboards";
import {
	escapeMarkdown,
	escapeMarkdownCode,
	replyWithMarkdownFallback,
	tryDeleteMessage,
} from "@/core/shared/telegram.utils";

export type ProviderEditConversation = BotConversation;
export const EDIT_PROVIDER_FIELD_CONVERSATION_ID = "edit_provider_field";

const CANCEL_MESSAGE = "❌ عملیات ویرایش تنظیمات ارائه‌دهنده لغو شد.";
const EDIT_CALLBACK_REGEX = /^provider:edit:(apiKey|baseUrl|margin|threshold):([^:]+)$/;

type EditableProviderField = "apiKey" | "baseUrl" | "margin" | "threshold";

interface ProviderSnapshot {
	id: string;
	slug: ProviderSlug;
	name: string;
	baseUrl: string;
	maskedApiKey: string;
	defaultMarginPct: string;
	balanceThresholdUsd: string;
}

type FieldParseOutcome =
	{ ok: true; dto: UpdateProviderDto; displayValue: string } | { ok: false; errorMessage: string };

interface FieldEditSpec {
	label: string;
	deleteUserMessage?: boolean;
	prompt: (snapshot: ProviderSnapshot) => string;
	parse: (rawText: string) => FieldParseOutcome;
}

const FIELD_EDIT_SPECS: Record<EditableProviderField, FieldEditSpec> = {
	apiKey: {
		label: "کلید API",
		deleteUserMessage: true,
		prompt: (snapshot) =>
			`🔑 *تغییر کلید API ارائه‌دهنده: ${escapeMarkdown(snapshot.name)}*\n\n` +
			`کلید فعلی: \`${escapeMarkdownCode(snapshot.maskedApiKey)}\`\n\n` +
			`لطفاً کلید API جدید را ارسال کنید.\n` +
			`⚠️ پیام حاوی کلید بلافاصله از چت پاک شده و با رمزنگاری AES-256-GCM ذخیره می‌شود:`,
		parse: (rawText) => {
			const trimmed = rawText.trim();
			if (!trimmed) {
				return {
					ok: false,
					errorMessage: "❌ کلید API نمی‌تواند خالی باشد. لطفاً کلید معتبر وارد کنید:",
				};
			}
			return {
				ok: true,
				dto: { apiKey: trimmed },
				displayValue: maskApiKey(trimmed),
			};
		},
	},
	baseUrl: {
		label: "آدرس Base URL",
		prompt: (snapshot) =>
			`🌐 *تغییر آدرس وب‌سرویس: ${escapeMarkdown(snapshot.name)}*\n\n` +
			`آدرس فعلی: \`${escapeMarkdownCode(snapshot.baseUrl)}\`\n\n` +
			`لطفاً آدرس جدید (HTTP/HTTPS) را وارد کنید:`,
		parse: (rawText) => {
			const normalized = validateProviderBaseUrl(rawText);
			if (!normalized) {
				return {
					ok: false,
					errorMessage: "❌ آدرس وب‌سرویس نامعتبر است. لطفاً یک URL معتبر با http:// یا https:// وارد کنید:",
				};
			}
			return {
				ok: true,
				dto: { baseUrl: normalized },
				displayValue: normalized,
			};
		},
	},
	margin: {
		label: "درصد مارجین پیش‌فرض",
		prompt: (snapshot) =>
			`📊 *تغییر مارجین پیش‌فرض: ${escapeMarkdown(snapshot.name)}*\n\n` +
			`مقدار فعلی: \`${snapshot.defaultMarginPct}%\`\n\n` +
			`لطفاً درصد حاشیه سود جدید را وارد کنید (۰ تا ۹۹۹.۹۹، مثال: \`25\` یا \`15.5\`):`,
		parse: (rawText) => {
			const parsed = parseResellerMarginInput(rawText);
			if (parsed === null) {
				return {
					ok: false,
					errorMessage: "❌ درصد حاشیه سود نامعتبر است. لطفاً عددی بین ۰ تا ۹۹۹.۹۹ وارد کنید:",
				};
			}
			return {
				ok: true,
				dto: { defaultMarginPct: parsed },
				displayValue: `${parsed}%`,
			};
		},
	},
	threshold: {
		label: "آستانه هشدار موجودی",
		prompt: (snapshot) =>
			`💵 *تغییر آستانه هشدار موجودی: ${escapeMarkdown(snapshot.name)}*\n\n` +
			`مقدار فعلی: \`$${snapshot.balanceThresholdUsd}\`\n\n` +
			`لطفاً مبلغ آستانه جدید را به دلار وارد کنید (مثال: \`50\` یا \`25.50\`):`,
		parse: (rawText) => {
			const parsed = parseBalanceThresholdInput(rawText);
			if (parsed === null) {
				return {
					ok: false,
					errorMessage: "❌ مبلغ آستانه نامعتبر است. لطفاً یک عدد غیرمنفی به دلار وارد کنید (مثال: `50`):",
				};
			}
			return {
				ok: true,
				dto: { balanceThresholdUsd: parsed },
				displayValue: `$${parsed}`,
			};
		},
	},
};

/**
 * Creates the grammY conversation for editing a single field of an existing Provider
 * (API key with chat deletion & masking, Base URL, default Reseller Margin, or Balance threshold).
 */
export function createProviderEditConversation(providerService: ProviderService, adminIds?: string | Set<bigint>) {
	return async function editProviderFieldConversation(
		conversation: ProviderEditConversation,
		ctx: Context,
	): Promise<void> {
		if (!isAdmin(ctx.from?.id, adminIds)) {
			return;
		}

		const match = ctx.callbackQuery?.data?.match(EDIT_CALLBACK_REGEX);
		await answerCallbackSafely(ctx);

		if (!match || !match[1] || !match[2]) {
			await ctx.reply("⚠️ درخواست ویرایش نامعتبر است.");
			return;
		}

		const field = match[1] as EditableProviderField;
		const providerId = match[2];
		const spec = FIELD_EDIT_SPECS[field];

		const snapshot = await conversation.external(async (): Promise<ProviderSnapshot | null> => {
			const provider = await providerService.findById(providerId);
			if (!provider) {
				return null;
			}
			return {
				id: provider.id,
				slug: provider.slug,
				name: provider.name,
				baseUrl: provider.baseUrl,
				maskedApiKey: providerService.getMaskedApiKey(provider),
				defaultMarginPct: provider.defaultMarginPct.toFixed(2),
				balanceThresholdUsd: provider.balanceThresholdUsd.toFixed(2),
			};
		});

		if (!snapshot) {
			await ctx.reply("⚠️ ارائه‌دهنده مورد نظر یافت نشد.");
			return;
		}

		await replyWithMarkdownFallback(ctx, spec.prompt(snapshot), {
			reply_markup: getFlowCancelKeyboard(),
		});

		let parsedOutcome: Extract<FieldParseOutcome, { ok: true }>;
		while (true) {
			const outcome = await waitForInputOrCancel(conversation, CANCEL_MESSAGE);
			if (outcome.cancelled) {
				return;
			}

			const { ctx: nextCtx, text } = outcome;
			await answerCallbackSafely(nextCtx);

			if (spec.deleteUserMessage) {
				await tryDeleteMessage(nextCtx);
			}

			const check = spec.parse(text);
			if (check.ok) {
				parsedOutcome = check;
				break;
			}

			await replyWithMarkdownFallback(nextCtx, check.errorMessage, {
				reply_markup: getFlowCancelKeyboard(),
			});
		}

		try {
			const updatedSnapshot = await conversation.external(async () => {
				const updated = await providerService.updateProvider(snapshot.id, parsedOutcome.dto);
				return {
					id: updated.id,
					slug: updated.slug,
					name: updated.name,
					encryptedApiKey: updated.encryptedApiKey,
					baseUrl: updated.baseUrl,
					defaultMarginPct: updated.defaultMarginPct.toFixed(2),
					balanceThresholdUsd: updated.balanceThresholdUsd.toFixed(2),
					rateLimitRpm: updated.rateLimitRpm,
					isEnabled: updated.isEnabled,
					createdAtIso: updated.createdAt.toISOString(),
					updatedAtIso: updated.updatedAt.toISOString(),
					maskedApiKey: providerService.getMaskedApiKey(updated),
				};
			});

			const updatedEntity = Provider.fromRow({
				id: updatedSnapshot.id,
				slug: updatedSnapshot.slug,
				name: updatedSnapshot.name,
				encryptedApiKey: updatedSnapshot.encryptedApiKey,
				baseUrl: updatedSnapshot.baseUrl,
				defaultMarginPct: updatedSnapshot.defaultMarginPct,
				balanceThresholdUsd: updatedSnapshot.balanceThresholdUsd,
				rateLimitRpm: updatedSnapshot.rateLimitRpm,
				isEnabled: updatedSnapshot.isEnabled,
				createdAt: new Date(updatedSnapshot.createdAtIso),
				updatedAt: new Date(updatedSnapshot.updatedAtIso),
			});

			const manageView = buildProviderManageView(updatedEntity, updatedSnapshot.maskedApiKey);

			await replyWithMarkdownFallback(
				ctx,
				`✅ *${spec.label} برای ${escapeMarkdown(updatedSnapshot.name)} با موفقیت به‌روزرسانی شد!*\n` +
					`مقدار جدید: \`${escapeMarkdownCode(parsedOutcome.displayValue)}\`\n\n` +
					manageView.messageText,
				{ reply_markup: manageView.keyboard },
			);
		} catch (error) {
			if (error instanceof ProviderError) {
				await ctx.reply(`❌ خطا در به‌روزرسانی ارائه‌دهنده: ${error.message}`);
				return;
			}
			throw error;
		}
	};
}
