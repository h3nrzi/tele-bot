import { bigint, boolean, check, integer, pgTable, smallint, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const backupSettings = pgTable(
	"backup_settings",
	{
		id: smallint("id").primaryKey().default(1),
		enabled: boolean("enabled").notNull().default(false),
		intervalMinutes: integer("interval_minutes").notNull().default(60),
		retentionCount: integer("retention_count").notNull().default(48),
		updatedByAdminTelegramId: bigint("updated_by_admin_telegram_id", { mode: "bigint" }),
		createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
	},
	(table) => [
		check("backup_settings_singleton", sql`${table.id} = 1`),
		check("backup_settings_interval", sql`${table.intervalMinutes} BETWEEN 15 AND 10080`),
		check("backup_settings_retention", sql`${table.retentionCount} BETWEEN 1 AND 1000`),
	],
);

export type BackupSettings = typeof backupSettings.$inferSelect;
