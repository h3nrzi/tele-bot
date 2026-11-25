import type { Context } from "grammy";
import { InlineKeyboard } from "grammy";
import type { BotConversation } from "@/bot/context";
import type { ProviderService } from "@/modules/provider/provider.service";
import type { ProviderSlug } from "@/modules/provider/provider.schema";
import {
	ALL_PROVIDER_SLUGS,
	getProviderDefaults,
	maskApiKey,
	parseBalanceThresholdInput,
	parseRateLimitRpmInput,
	parseResellerMarginInput,
	validateProviderBaseUrl,
	validateProviderName,
} from "@/modules/provider/provider-config";
import { DuplicateProviderSlugError, ProviderError } from "@/modules/provider/provider.errors";
import { isAdmin } from "@/bot/middleware/admin.middleware";
import { isConfirmCommand } from "@/bot/admin/conversations/catalog.conversation";
import {
	answerCallbackSafely,
	getFlowCancelKeyboard,
	waitForInputOrCancel,
	type WaitForInputOptions,
} from "@/bot/admin/conversations/conversation.utils";
import {
	buildProviderRegistrationPreviewView,
	formatProviderConfigLines,
	getProviderDefaultInputKeyboard,
	getProviderSlugSelectionKeyboard,
} from "@/bot/admin/keyboards/provider.keyboards";
import {
	escapeMarkdown,
	escapeMarkdownCode,
	replyWithMarkdownFallback,
	tryDeleteMessage,
} from "@/core/shared/telegram.utils";

export type ProviderRegisterConversation = BotConversation;
export const REGISTER_PROVIDER_CONVERSATION_ID = "register_provider";

const CANCEL_MESSAGE = "❌ عملیات ثبت ارائه‌دهنده جدید لغو شد.";
const SLUG_CALLBACK_PREFIX = "provider:reg:slug:";

function parseSlugCallback(callbackData: string | undefined): ProviderSlug | null {
	if (!callbackData?.startsWith(SLUG_CALLBACK_PREFIX)) {
		return null;
	}
	const candidate = callbackData.slice(SLUG_CALLBACK_PREFIX.length) as ProviderSlug;
	return ALL_PROVIDER_SLUGS.includes(candidate) ? candidate : null;
}

async function promptSlugStep(
	conversation: BotConversation,
	ctx: Context,
	availableSlugs: readonly ProviderSlug[],
	waitOptions: WaitForInputOptions,
): Promise<ProviderSlug | null> {
	const keyboard = getProviderSlugSelectionKeyboard(availableSlugs);
	await replyWithMarkdownFallback(
		ctx,
		`➕ *افزودن ارائه‌دهنده جدید (Provider)*\n\nلطفاً ارائه‌دهنده‌ای که قصد اتصال به آن را دارید انتخاب کنید:`,
		{ reply_markup: keyboard },
	);

	while (true) {
		const outcome = await waitForInputOrCancel(conversation, CANCEL_MESSAGE, waitOptions);
		if (outcome.cancelled) {
			return null;
		}

		const { ctx: nextCtx, text, cb } = outcome;
		const callbackSlug = parseSlugCallback(cb);
		if (callbackSlug) {
			await answerCallbackSafely(nextCtx);
			if (availableSlugs.includes(callbackSlug)) {
				return callbackSlug;
			}
			await replyWithMarkdownFallback(nextCtx, "⚠️ این ارائه‌دهنده قبلاً ثبت شده است. لطفاً گزینه دیگری انتخاب کنید:", {
				reply_markup: keyboard,
			});
			continue;
		}

		await answerCallbackSafely(nextCtx);
		const normalized = text.trim().toUpperCase() as ProviderSlug;
		if (availableSlugs.includes(normalized)) {
			return normalized;
		}

		if (ALL_PROVIDER_SLUGS.includes(normalized)) {
			await replyWithMarkdownFallback(
				nextCtx,
				"⚠️ این ارائه‌دهنده قبلاً ثبت شده است. لطفاً یکی از گزینه‌های موجود را انتخاب کنید:",
				{
					reply_markup: keyboard,
				},
			);
			continue;
		}

		await replyWithMarkdownFallback(nextCtx, "❌ انتخاب نامعتبر است. لطفاً یکی از ارائه‌دهندگان زیر را انتخاب کنید:", {
			reply_markup: keyboard,
		});
	}
}

async function promptWithDefault<T>(
	conversation: BotConversation,
	ctx: Context,
	options: {
		promptText: string;
		defaultLabel: string;
		defaultValue: T;
		invalidMessage: string;
		parse: (raw: string) => T | null;
		waitOptions: WaitForInputOptions;
	},
): Promise<T | null> {
	const keyboard = getProviderDefaultInputKeyboard(options.defaultLabel);
	await replyWithMarkdownFallback(ctx, options.promptText, { reply_markup: keyboard });

	while (true) {
		const outcome = await waitForInputOrCancel(conversation, CANCEL_MESSAGE, options.waitOptions);
		if (outcome.cancelled) {
			return null;
		}

		const { ctx: nextCtx, text, cb } = outcome;
		if (cb === "provider:reg:default" || isConfirmCommand(text)) {
			await answerCallbackSafely(nextCtx);
			return options.defaultValue;
		}

		await answerCallbackSafely(nextCtx);
		const parsed = options.parse(text);
		if (parsed !== null) {
			return parsed;
		}

		await replyWithMarkdownFallback(nextCtx, options.invalidMessage, { reply_markup: keyboard });
	}
}

async function promptApiKeyStep(
	conversation: BotConversation,
	ctx: Context,
	providerService: ProviderService,
	waitOptions: WaitForInputOptions,
): Promise<{ encryptedApiKey: string; maskedKey: string } | null> {
	await replyWithMarkdownFallback(
		ctx,
		`🔑 *کلید دسترسی وب‌سرویس (API Key)*\n\n` +
			`لطفاً کلید API ارائه‌دهنده را ارسال کنید.\n` +
			`⚠️ جهت امنیت، پیام حاوی کلید بلافاصله پس از دریافت از تاریخچه چت پاک شده و با رمزنگاری AES-256-GCM ذخیره می‌شود:`,
		{ reply_markup: getFlowCancelKeyboard() },
	);

	while (true) {
		const outcome = await waitForInputOrCancel(conversation, CANCEL_MESSAGE, waitOptions);
		if (outcome.cancelled) {
			return null;
		}

		const { ctx: nextCtx, text } = outcome;
		await answerCallbackSafely(nextCtx);

		const trimmed = text.trim();
		if (trimmed.startsWith("/")) {
			await replyWithMarkdownFallback(
				nextCtx,
				"❌ کلید API نمی‌تواند یک دستور ربات باشد. لطفاً کلید معتبر را ارسال کنید:",
				{ reply_markup: getFlowCancelKeyboard() },
			);
			continue;
		}

		await tryDeleteMessage(nextCtx);

		if (trimmed.length === 0) {
			await replyWithMarkdownFallback(nextCtx, "❌ کلید API نمی‌تواند خالی باشد. لطفاً کلید معتبر را ارسال کنید:", {
				reply_markup: getFlowCancelKeyboard(),
			});
			continue;
		}

		try {
			return await conversation.external(async () => ({
				encryptedApiKey: providerService.encryptApiKeyPayload(trimmed),
				maskedKey: maskApiKey(trimmed),
			}));
		} catch (error) {
			const message = error instanceof ProviderError ? error.message : "خطا در رمزنگاری کلید API.";
			await replyWithMarkdownFallback(nextCtx, `❌ ${escapeMarkdown(message)}`, {
				reply_markup: getFlowCancelKeyboard(),
			});
			return null;
		}
	}
}

/**
 * Creates the grammY conversation for Admin registering a new external Provider (PRODSELLER / PIXVERIFY)
 * with immediate AES-256-GCM key encryption, chat message cleanup, and masked preview confirmation.
 */
export function createProviderRegisterConversation(providerService: ProviderService, adminIds?: string | Set<bigint>) {
	return async function registerProviderConversation(
		conversation: ProviderRegisterConversation,
		ctx: Context,
	): Promise<void> {
		if (!isAdmin(ctx.from?.id, adminIds)) {
			return;
		}

		const waitOptions: WaitForInputOptions = { requireAdmin: true, adminIds };
		await answerCallbackSafely(ctx);

		const availableSlugs = await conversation.external(() => providerService.listAvailableSlugs());
		if (availableSlugs.length === 0) {
			await ctx.reply("✅ تمامی ارائه‌دهندگان پشتیبانی‌شده قبلاً در سیستم ثبت شده‌اند.");
			return;
		}

		const slug = await promptSlugStep(conversation, ctx, availableSlugs, waitOptions);
		if (!slug) {
			return;
		}

		const defaults = getProviderDefaults(slug);

		const name = await promptWithDefault(conversation, ctx, {
			promptText:
				`🏷 *نام نمایشی ارائه‌دهنده*\n\n` +
				`پیش‌فرض پیشنهادی: \`${defaults.defaultName}\`\n\n` +
				`لطفاً نام نمایشی دلخواه را وارد کنید یا از مقدار پیش‌فرض استفاده نمایید:`,
			defaultLabel: defaults.defaultName,
			defaultValue: defaults.defaultName,
			invalidMessage: "❌ نام نمایشی نامعتبر است (۱ تا ۱۰۰ کاراکتر). لطفاً دوباره وارد کنید:",
			parse: validateProviderName,
			waitOptions,
		});
		if (!name) {
			return;
		}

		const baseUrl = await promptWithDefault(conversation, ctx, {
			promptText:
				`🌐 *آدرس وب‌سرویس (API Base URL)*\n\n` +
				`پیش‌فرض: \`${escapeMarkdownCode(defaults.defaultBaseUrl)}\`\n\n` +
				`لطفاً آدرس پایه API را وارد کنید یا پیش‌فرض را انتخاب نمایید:`,
			defaultLabel: defaults.defaultBaseUrl,
			defaultValue: defaults.defaultBaseUrl,
			invalidMessage: "❌ آدرس وب‌سرویس نامعتبر است. لطفاً یک URL معتبر با http:// یا https:// وارد کنید:",
			parse: validateProviderBaseUrl,
			waitOptions,
		});
		if (!baseUrl) {
			return;
		}

		const apiKeyResult = await promptApiKeyStep(conversation, ctx, providerService, waitOptions);
		if (!apiKeyResult) {
			return;
		}

		const defaultMarginPct = await promptWithDefault(conversation, ctx, {
			promptText:
				`📊 *درصد حاشیه سود پیش‌فرض (Reseller Margin %)*\n\n` +
				`پیش‌فرض: \`${defaults.defaultMarginPct}%\`\n\n` +
				`لطفاً درصد سود پیش‌فرض را وارد کنید (۰ تا ۹۹۹.۹۹، مثال: \`20\` یا \`15.5\`) یا پیش‌فرض را انتخاب نمایید:`,
			defaultLabel: `${defaults.defaultMarginPct}%`,
			defaultValue: defaults.defaultMarginPct,
			invalidMessage: "❌ درصد حاشیه سود نامعتبر است. لطفاً عددی بین ۰ تا ۹۹۹.۹۹ وارد کنید (مثال: `20` یا `15.5`):",
			parse: parseResellerMarginInput,
			waitOptions,
		});
		if (defaultMarginPct === null) {
			return;
		}

		const balanceThresholdUsd = await promptWithDefault(conversation, ctx, {
			promptText:
				`💵 *آستانه هشدار موجودی (USD)*\n\n` +
				`پیش‌فرض: \`$${defaults.defaultBalanceThresholdUsd}\`\n\n` +
				`در صورت افت موجودی به کمتر از این مبلغ، هشدار برای مدیران ارسال می‌شود.\n` +
				`لطفاً مبلغ آستانه را به دلار وارد کنید یا پیش‌فرض را انتخاب نمایید:`,
			defaultLabel: `$${defaults.defaultBalanceThresholdUsd}`,
			defaultValue: defaults.defaultBalanceThresholdUsd,
			invalidMessage: "❌ مبلغ آستانه نامعتبر است. لطفاً یک عدد غیرمنفی به دلار وارد کنید (مثال: `50` یا `25.50`):",
			parse: parseBalanceThresholdInput,
			waitOptions,
		});
		if (balanceThresholdUsd === null) {
			return;
		}

		const rateLimitRpm = await promptWithDefault(conversation, ctx, {
			promptText:
				`⏱ *محدودیت نرخ درخواست (Rate Limit RPM)*\n\n` +
				`پیش‌فرض: \`${defaults.defaultRateLimitRpm} RPM\`\n\n` +
				`لطفاً سقف درخواست در دقیقه را وارد کنید یا پیش‌فرض را انتخاب نمایید:`,
			defaultLabel: `${defaults.defaultRateLimitRpm} RPM`,
			defaultValue: defaults.defaultRateLimitRpm,
			invalidMessage: "❌ مقدار سقف درخواست نامعتبر است. لطفاً یک عدد صحیح مثبت وارد کنید (مثال: `60`):",
			parse: parseRateLimitRpmInput,
			waitOptions,
		});
		if (rateLimitRpm === null) {
			return;
		}

		const previewView = buildProviderRegistrationPreviewView({
			slug,
			name,
			baseUrl,
			maskedApiKey: apiKeyResult.maskedKey,
			defaultMarginPct,
			balanceThresholdUsd,
			rateLimitRpm,
		});

		await replyWithMarkdownFallback(ctx, previewView.messageText, {
			reply_markup: previewView.keyboard,
		});

		while (true) {
			const confirmOutcome = await waitForInputOrCancel(conversation, CANCEL_MESSAGE, waitOptions);
			if (confirmOutcome.cancelled) {
				return;
			}

			const { ctx: confirmCtx, text: confirmText, cb: confirmCb } = confirmOutcome;
			await answerCallbackSafely(confirmCtx);

			if (confirmCb === "flow:confirm" || isConfirmCommand(confirmText)) {
				break;
			}

			await replyWithMarkdownFallback(confirmCtx, "❌ لطفاً برای نهایی‌سازی از دکمه‌های زیر استفاده کنید:", {
				reply_markup: previewView.keyboard,
			});
		}

		try {
			const created = await conversation.external(async () => {
				const provider = await providerService.registerProvider({
					slug,
					name,
					encryptedApiKey: apiKeyResult.encryptedApiKey,
					baseUrl,
					defaultMarginPct,
					balanceThresholdUsd,
					rateLimitRpm,
					isEnabled: true,
				});
				return {
					id: provider.id,
					slug: provider.slug,
					name: provider.name,
					baseUrl: provider.baseUrl,
					defaultMarginPct: provider.defaultMarginPct.toFixed(2),
					balanceThresholdUsd: provider.balanceThresholdUsd.toFixed(2),
					rateLimitRpm: provider.rateLimitRpm,
				};
			});

			const nextKeyboard = new InlineKeyboard()
				.text(`⚙️ مدیریت ${created.name}`, `provider:manage:${created.id}`)
				.row()
				.text("🔌 مشاهده لیست ارائه‌دهندگان", "providers:list");

			const summaryLines = formatProviderConfigLines({
				baseUrl: created.baseUrl,
				maskedApiKey: apiKeyResult.maskedKey,
				defaultMarginPct: created.defaultMarginPct,
				balanceThresholdUsd: created.balanceThresholdUsd,
				rateLimitRpm: created.rateLimitRpm,
			});

			await replyWithMarkdownFallback(
				ctx,
				`✅ *ارائه‌دهنده با موفقیت ثبت شد!*\n\n` +
					`🏢 نام: *${escapeMarkdown(created.name)}* (\`${created.slug}\`)\n` +
					`${summaryLines}\n\n` +
					`این ارائه‌دهنده هم‌اکنون در /providers، /provider\\_balance و /provider\\_catalog قابل مشاهده است.`,
				{ reply_markup: nextKeyboard },
			);
		} catch (error) {
			if (error instanceof DuplicateProviderSlugError) {
				await ctx.reply(`⚠️ ارائه‌دهنده '${slug}' قبلاً در سیستم ثبت شده است.`);
				return;
			}
			if (error instanceof ProviderError) {
				await ctx.reply(`❌ خطا در ثبت ارائه‌دهنده: ${error.message}`);
				return;
			}
			throw error;
		}
	};
}
