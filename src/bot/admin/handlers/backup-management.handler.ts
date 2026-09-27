import { InlineKeyboard, type Context } from "grammy";
import type {
	BackupManagementService,
	BackupManagementStatus,
} from "@/modules/database-backup/backup-management.service";
import type { BackupReadinessIssue } from "@/modules/database-backup/backup-readiness";
import { ADMIN_BACKUP_MENU_LABEL, getAdminMainMenuKeyboard } from "@/bot/keyboards/menu.keyboards";

const issueText: Record<BackupReadinessIssue, string> = {
	storage_unconfigured: "مسیر نگهداری پشتیبان تنظیم نشده است.",
	storage_unwritable: "محل نگهداری پشتیبان در دسترس یا قابل نوشتن نیست.",
	pg_dump_unavailable: "ابزار تهیه پشتیبان پایگاه داده در دسترس نیست.",
	age_unavailable: "ابزار رمزگذاری در دسترس نیست.",
	recovery_key_invalid: "کلید عمومی بازیابی تنظیم نشده یا معتبر نیست.",
};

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
		"ایجاد فعال: ندارد",
		"آخرین ایجاد موفق: ندارد",
		"آخرین ارسال کامل به ادمین: ندارد",
		`آمادگی ایجاد: ${readiness}`,
		`اثر انگشت کلید بازیابی: ${status.readiness.keyFingerprint ?? "در دسترس نیست"}`,
		"تأیید بازیابی: انجام نشده است",
	].join("\n");
}

function controls(): InlineKeyboard {
	return new InlineKeyboard().text("🔄 تازه‌سازی", "backup:refresh").row().text("🔙 بازگشت", "backup:back");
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
