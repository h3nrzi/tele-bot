import "dotenv/config";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection } from "@/core/database/client";
import { createAppContainer } from "@/core/di/container";
import { TOKENS } from "@/core/di/tokens";
import { createBot } from "@/bot/bot";
import { createMockFetch } from "@tests/helpers/mock-context";
import type { MockAnsweredCallbackQuery, MockEditedMessage } from "@tests/helpers/mock-context";
import type { BackupReadinessProbe } from "@/modules/database-backup/backup-readiness";
import { BackupCreationWorker } from "@/modules/database-backup/backup-creation.worker";
import type { BackupArtifactCreator } from "@/modules/database-backup/backup-artifact";
import type { UserFromGetMe } from "grammy/types";

const testUrl = process.env.TEST_DATABASE_URL;
if (
	!testUrl ||
	new URL(testUrl).pathname === new URL(process.env.DATABASE_URL ?? "postgres://localhost/tele_bot_dev").pathname
) {
	throw new Error("Backup tests require TEST_DATABASE_URL pointing to a distinct disposable database");
}

const admin = 123456789;
const buyer = 987654321;
const botInfo = {
	id: 1000,
	is_bot: true,
	first_name: "TeleBot",
	username: "tele_bot",
	can_join_groups: true,
	can_read_all_group_messages: false,
	supports_inline_queries: false,
} as UserFromGetMe;

function chat(id: number, type: "private" | "supergroup") {
	return type === "private"
		? { id, type: "private" as const, first_name: "Admin" }
		: { id, type: "supergroup" as const, title: "Group" };
}

describe("Backup Management Telegram boundary", () => {
	const connection = createDatabaseConnection(testUrl);
	const container = createAppContainer({ databaseConnection: connection, child: true });
	let probeCheck: BackupReadinessProbe["check"] = async () => ({
		ready: false,
		issues: ["recovery_key_invalid"],
		keyFingerprint: null,
	});
	const probe: BackupReadinessProbe = {
		check: () => probeCheck(),
	};
	container.register(TOKENS.BackupReadinessProbe, { useValue: probe });
	const artifacts: BackupArtifactCreator = {
		prepare: async () => {},
		create: async () => {
			throw new Error("Creation should be blocked by readiness");
		},
		remove: async () => {},
	};
	container.register(TOKENS.BackupArtifactCreator, { useValue: artifacts });
	const replies: string[] = [];
	const edits: MockEditedMessage[] = [];
	const answers: MockAnsweredCallbackQuery[] = [];
	const fetch = createMockFetch(replies, [], edits, answers).fetch;
	let bot: ReturnType<typeof createBot>;

	beforeEach(async () => {
		await connection.pool.query("TRUNCATE TABLE backup_settings, backup_action_audits, backup_attempts CASCADE");
		replies.length = 0;
		edits.length = 0;
		answers.length = 0;
		probeCheck = async () => ({ ready: false, issues: ["recovery_key_invalid"], keyFingerprint: null });
		bot = createBot({ token: "test_token", container, adminIds: `${admin}`, client: { fetch }, botInfo });
	});

	afterAll(async () => {
		await connection.pool.end();
	});

	async function sendText(sender: number, chatId: number, type: "private" | "supergroup", text: string) {
		await bot.handleUpdate({
			update_id: Math.floor(Math.random() * 1_000_000),
			message: {
				message_id: 1,
				date: Math.floor(Date.now() / 1000),
				chat: chat(chatId, type),
				from: { id: sender, is_bot: false, first_name: "Admin" },
				text,
				...(text.startsWith("/")
					? { entities: [{ offset: 0, length: text.length, type: "bot_command" as const }] }
					: {}),
			},
		});
	}

	async function sendCallback(sender: number, chatId: number, type: "private" | "supergroup", data: string) {
		await bot.handleUpdate({
			update_id: Math.floor(Math.random() * 1_000_000),
			callback_query: {
				id: `callback-${sender}`,
				from: { id: sender, is_bot: false, first_name: "Admin" },
				chat_instance: "test",
				data,
				message: {
					message_id: 10,
					date: Math.floor(Date.now() / 1000),
					chat: chat(chatId, type),
					text: "مدیریت پشتیبان",
				},
			},
		});
	}

	it("opens Persian status for a private Admin with honest empty states", async () => {
		await sendText(admin, admin, "private", "🗄️ مدیریت پشتیبان پایگاه داده");
		expect(replies).toHaveLength(1);
		expect(replies[0]).toContain("پشتیبان‌گیری خودکار: خاموش");
		expect(replies[0]).toContain("فاصلهٔ اجرا: 60 دقیقه");
		expect(replies[0]).toContain("آخرین ارسال کامل به ادمین: ندارد");
		expect(replies[0]).toContain("کلید عمومی بازیابی تنظیم نشده یا معتبر نیست");
		expect(replies[0]).toContain("تأیید بازیابی: انجام نشده است");
	});

	it("rejects Buyer and group access through commands, menu and callbacks", async () => {
		await sendText(buyer, buyer, "private", "🗄️ مدیریت پشتیبان پایگاه داده");
		await sendText(admin, -1001, "supergroup", "/backups");
		await sendCallback(buyer, buyer, "private", "backup:refresh");
		await sendCallback(admin, -1001, "supergroup", "backup:refresh");
		await sendCallback(buyer, buyer, "private", "backup:now");
		await sendCallback(admin, -1001, "supergroup", "backup:now");
		expect(replies).toHaveLength(0);
		expect(edits).toHaveLength(0);
		expect(answers).toHaveLength(0);
	});

	it("starts Backup Now without confirmation and records a safe readiness failure", async () => {
		await sendCallback(admin, admin, "private", "backup:now");
		await container.resolve<BackupCreationWorker>(TOKENS.BackupCreationWorker).drain();
		expect(answers).toHaveLength(1);
		expect(edits.at(-1)?.text).toContain("شناسهٔ تلاش");
		const attempts = await connection.pool.query("SELECT origin, state, failure_code FROM backup_attempts");
		expect(attempts.rows).toHaveLength(1);
		expect(attempts.rows[0]).toMatchObject({ origin: "manual", failure_code: "not_ready" });
		const audits = await connection.pool.query(
			"SELECT action, outcome, actor_admin_telegram_id FROM backup_action_audits",
		);
		expect(audits.rows).toMatchObject([
			{ action: "backup_now", outcome: "started", actor_admin_telegram_id: String(admin) },
		]);
	});

	it("reauthorizes refresh and returns to the Admin menu", async () => {
		await sendText(admin, admin, "private", "/backups");
		await sendCallback(admin, admin, "private", "backup:refresh");
		expect(edits.at(-1)?.text).toContain("مدیریت پشتیبان پایگاه داده");
		expect(answers).toHaveLength(1);
		await sendCallback(admin, admin, "private", "backup:back");
		expect(replies.at(-1)).toContain("منوی مدیریت");
	});

	it("shows a safe error when status cannot be loaded", async () => {
		probeCheck = async () => {
			throw new Error("postgres://secret:password@host/db");
		};
		await sendText(admin, admin, "private", "/backups");
		expect(replies).toHaveLength(1);
		expect(replies[0]).toContain("در دسترس نیست");
		expect(replies[0]).not.toContain("secret");
	});
});
