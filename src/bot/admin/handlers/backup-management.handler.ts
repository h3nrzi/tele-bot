import { InlineKeyboard, type Context } from "grammy";
import type {
	BackupManagementService,
	BackupManagementStatus,
} from "@/modules/database-backup/backup-management.service";
import type { BackupReadinessIssue } from "@/modules/database-backup/backup-readiness";
import type { BackupFailureCode } from "@/modules/database-backup/backup-artifact";
import { ADMIN_BACKUP_MENU_LABEL, getAdminMainMenuKeyboard } from "@/bot/keyboards/menu.keyboards";

const issueText: Record<BackupReadinessIssue, string> = {
	storage_unconfigured: "مسیر نگهداری پشتیبان تنظیم نشده است.",
	storage_unwritable: "محل نگهداری پشتیبان در دسترس یا قابل نوشتن نیست.",
	pg_dump_unavailable: "ابزار تهیه پشتیبان پایگاه داده در دسترس نیست.",
	age_unavailable: "ابزار رمزگذاری در دسترس نیست.",
	recovery_key_invalid: "کلید عمومی بازیابی تنظیم نشده یا معتبر نیست.",
	limits_invalid: "محدودیت‌های منابع میزبان معتبر نیست.",
};

const failureText: Record<BackupFailureCode, string> = {
	not_ready: "پیش‌نیازهای ایجاد فراهم نیست.",
	configuration: "تنظیمات میزبان معتبر نیست.",
	storage_limit: "ظرفیت محل نگهداری کافی نیست.",
	artifact_limit: "اندازهٔ فایل از حد مجاز گذشت.",
	free_space: "فضای آزاد دیسک کافی نیست.",
	timeout: "مهلت ایجاد به پایان رسید.",
	export_failed: "تهیهٔ دادهٔ پایگاه داده ناموفق بود.",
	encryption_failed: "رمزگذاری ناموفق بود.",
	incomplete_output: "فایل کامل تولید نشد.",
	finalization_failed: "ثبت نهایی پشتیبان ناموفق بود.",
	interrupted: "ایجاد پشتیبان متوقف شد.",
	coordination_lost: "ارتباط با پایگاه داده هنگام ایجاد قطع شد.",
};

function safeFailure(code: string | null): string {
	return code && code in failureText ? failureText[code as BackupFailureCode] : "خطای نامشخص";
}

function formatStatus(status: BackupManagementStatus): string {
	const readiness = status.readiness.ready
		? "آماده"
		: `آماده نیست:\n${status.readiness.issues.map((issue) => `• ${issueText[issue]}`).join("\n")}`;
	return [
		ADMIN_BACKUP_MENU_LABEL,
		"",
		`پشتیبان‌گیری خودکار: ${status.settings.enabled ? "روشن" : "خاموش"}`,
		`فاصلهٔ اجرا: ${status.settings.intervalMinutes} دقیقه`,
		`نگهداری محلی: ${status.settings.retentionCount} پشتیبان`,
		"اجرای بعدی: تنظیم نشده",
		`ایجاد فعال: ${status.activeCreation ? `${status.activeCreation.id} (${status.activeCreation.startedAt.toLocaleString("fa-IR")})` : "ندارد"}`,
		`آخرین ایجاد موفق: ${status.lastSuccessfulCreation ? `${status.lastSuccessfulCreation.completedAt?.toLocaleString("fa-IR")} — ${status.lastSuccessfulCreation.id} (فایل محلی ${status.lastSuccessfulCreation.artifactAvailable ? "موجود" : "ناموجود"}؛ بازیابی آزمایش نشده)` : "ندارد"}`,
		`آخرین خطای ایجاد: ${status.lastFailedCreation ? `${safeFailure(status.lastFailedCreation.failureCode)} (${status.lastFailedCreation.completedAt?.toLocaleString("fa-IR")})` : "ندارد"}`,
		`آخرین ارسال کامل به ادمین: ${status.lastCompleteDelivery ? `${status.lastCompleteDeliveryAt?.toLocaleString("fa-IR")} — ${status.lastCompleteDelivery.id}` : "ندارد"}`,
		`ارسال آخرین پشتیبان: ${status.currentDeliveries.length ? status.currentDeliveries.map((delivery) => `${delivery.adminTelegramId}: ${delivery.state === "complete" ? "کامل" : delivery.state === "pending" ? "در انتظار" : delivery.state === "cancelled" ? "لغو شده" : "ناموفق"}${delivery.failureCode ? ` (${delivery.failureCode})` : ""}`).join("، ") : "دریافت‌کننده‌ای ثبت نشده"}`,
		`آمادگی ایجاد: ${readiness}`,
		`اثر انگشت کلید بازیابی: ${status.readiness.keyFingerprint ?? "در دسترس نیست"}`,
		`محدودیت‌ها: ${status.limits ? `فضای پشتیبان ${Math.floor(status.limits.directoryBytes / 1024 ** 3)} GiB، فایل ${Math.floor(status.limits.artifactBytes / 1024 ** 3)} GiB، فضای آزاد ${Math.floor(status.limits.minimumFreeBytes / 1024 ** 3)} GiB، زمان ${Math.floor(status.limits.timeoutMs / 60000)} دقیقه` : "تنظیمات نامعتبر"}`,
		"تأیید بازیابی: انجام نشده است",
	].join("\n");
}

function controls(): InlineKeyboard {
	return new InlineKeyboard()
		.text("🗄️ پشتیبان اکنون", "backup:now")
		.row()
		.text("🔄 تازه‌سازی", "backup:refresh")
		.row()
		.text("🔙 بازگشت", "backup:back");
}

export async function backupNow(ctx: Context, service: BackupManagementService): Promise<void> {
	try {
		const actor = ctx.from?.id;
		if (!actor) return;
		const { attempt, created } = await service.backupNow(BigInt(actor));
		await ctx.answerCallbackQuery({ text: created ? "ایجاد پشتیبان آغاز شد." : "ایجاد پشتیبان در حال اجرا است." });
		await ctx.editMessageText(`${formatStatus(await service.getStatus())}\n\nشناسهٔ تلاش: ${attempt.id}`, {
			reply_markup: controls(),
		});
	} catch {
		await ctx.answerCallbackQuery({ text: "درخواست پشتیبان فعلاً ممکن نیست.", show_alert: true });
	}
}

export async function showBackupManagement(
	ctx: Context,
	service: BackupManagementService,
	refresh = false,
): Promise<void> {
	try {
		const message = formatStatus(await service.getStatus());
		if (refresh) {
			await ctx.editMessageText(message, { reply_markup: controls() });
			await ctx.answerCallbackQuery();
		} else {
			await ctx.reply(message, { reply_markup: controls() });
		}
	} catch {
		const message = "وضعیت پشتیبان‌گیری فعلاً در دسترس نیست. لطفاً بعداً دوباره تلاش کنید.";
		if (refresh) {
			await ctx.answerCallbackQuery({ text: message, show_alert: true });
		} else {
			await ctx.reply(message);
		}
	}
}

export async function closeBackupManagement(ctx: Context): Promise<void> {
	await ctx.answerCallbackQuery();
	await ctx.editMessageText("به منوی مدیریت بازگشتید.");
	await ctx.reply("منوی مدیریت:", { reply_markup: getAdminMainMenuKeyboard() });
}
