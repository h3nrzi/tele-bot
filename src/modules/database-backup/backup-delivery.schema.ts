import { bigint, integer, pgTable, primaryKey, smallint, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { backupAttempts } from "./backup-attempt.schema";

export const backupDeliveries = pgTable(
	"backup_deliveries",
	{
		backupId: uuid("backup_id")
			.notNull()
			.references(() => backupAttempts.id),
		adminTelegramId: bigint("admin_telegram_id", { mode: "bigint" }).notNull(),
		state: text("state").notNull().default("pending"),
		startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }),
		completedAt: timestamp("completed_at", { withTimezone: true, mode: "date" }),
		lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true, mode: "date" }),
		failureCode: text("failure_code"),
	},
	(table) => [primaryKey({ columns: [table.backupId, table.adminTelegramId] })],
);

export const backupDeliveryFiles = pgTable(
	"backup_delivery_files",
	{
		backupId: uuid("backup_id").notNull(),
		adminTelegramId: bigint("admin_telegram_id", { mode: "bigint" }).notNull(),
		name: text("name").notNull(),
		position: integer("position").notNull(),
		confirmedAt: timestamp("confirmed_at", { withTimezone: true, mode: "date" }),
		telegramMessageId: bigint("telegram_message_id", { mode: "bigint" }),
		lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true, mode: "date" }),
		failureCode: text("failure_code"),
	},
	(table) => [primaryKey({ columns: [table.backupId, table.adminTelegramId, table.name] })],
);

export type BackupDelivery = typeof backupDeliveries.$inferSelect;
export type BackupDeliveryFile = typeof backupDeliveryFiles.$inferSelect;

export const backupUploadFence = pgTable("backup_upload_fence", {
	id: smallint("id").primaryKey(),
	owner: uuid("owner"),
	expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
});
