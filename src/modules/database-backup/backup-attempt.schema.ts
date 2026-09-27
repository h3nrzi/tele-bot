import { bigint, boolean, check, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const backupAttempts = pgTable(
	"backup_attempts",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		origin: text("origin").notNull().default("manual"),
		requestedByAdminTelegramId: bigint("requested_by_admin_telegram_id", { mode: "bigint" }).notNull(),
		state: text("state").notNull().default("active"),
		failureCode: text("failure_code"),
		startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
		completedAt: timestamp("completed_at", { withTimezone: true, mode: "date" }),
		artifactAvailable: boolean("artifact_available").notNull().default(false),
		artifactBytes: bigint("artifact_bytes", { mode: "number" }),
		artifactSha256: text("artifact_sha256"),
		manifestSha256: text("manifest_sha256"),
		keyFingerprint: text("key_fingerprint"),
		manifest: jsonb("manifest"),
	},
	(table) => [
		uniqueIndex("backup_one_active_attempt")
			.on(table.state)
			.where(sql`${table.state} = 'active'`),
		check("backup_attempt_origin", sql`${table.origin} = 'manual'`),
		check("backup_attempt_state", sql`${table.state} IN ('active', 'succeeded', 'failed')`),
	],
);

export const backupActionAudits = pgTable("backup_action_audits", {
	id: uuid("id").primaryKey().defaultRandom(),
	actorAdminTelegramId: bigint("actor_admin_telegram_id", { mode: "bigint" }).notNull(),
	action: text("action").notNull(),
	outcome: text("outcome").notNull(),
	attemptId: uuid("attempt_id").references(() => backupAttempts.id),
	createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

export type BackupAttempt = typeof backupAttempts.$inferSelect;
