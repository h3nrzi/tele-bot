import "dotenv/config";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { count } from "drizzle-orm";
import { createDatabaseConnection } from "@/core/database/client";
import { createAppContainer } from "@/core/di/container";
import { TOKENS } from "@/core/di/tokens";
import { backupSettings } from "@/modules/database-backup/backup-settings.schema";
import { BackupManagementService } from "@/modules/database-backup/backup-management.service";
import type { BackupReadinessProbe } from "@/modules/database-backup/backup-readiness";

const testUrl = process.env.TEST_DATABASE_URL;
if (
	!testUrl ||
	new URL(testUrl).pathname === new URL(process.env.DATABASE_URL ?? "postgres://localhost/tele_bot_dev").pathname
) {
	throw new Error("Backup tests require TEST_DATABASE_URL pointing to a distinct disposable database");
}

describe("Backup Management application service", () => {
	const first = createDatabaseConnection(testUrl);
	const second = createDatabaseConnection(testUrl);
	const firstContainer = createAppContainer({ databaseConnection: first, child: true });
	const secondContainer = createAppContainer({ databaseConnection: second, child: true });
	const ready: BackupReadinessProbe = {
		check: async () => ({ ready: true, issues: [], keyFingerprint: "test-fingerprint" }),
	};
	firstContainer.register(TOKENS.BackupReadinessProbe, { useValue: ready });
	secondContainer.register(TOKENS.BackupReadinessProbe, { useValue: ready });

	beforeEach(async () => {
		await first.pool.query("TRUNCATE TABLE backup_settings");
	});

	afterAll(async () => {
		await first.pool.end();
		await second.pool.end();
	});

	it("creates one durable OFF policy under concurrent first reads", async () => {
		const [a, b] = await Promise.all([
			firstContainer.resolve(BackupManagementService).getStatus(),
			secondContainer.resolve(BackupManagementService).getStatus(),
		]);
		for (const status of [a, b]) {
			expect(status.settings).toMatchObject({
				enabled: false,
				intervalMinutes: 60,
				retentionCount: 48,
				updatedByAdminTelegramId: null,
			});
			expect(status).toMatchObject({
				readiness: { ready: true, keyFingerprint: "test-fingerprint" },
				nextScheduledRun: null,
				activeCreation: null,
				lastSuccessfulCreation: null,
				lastCompleteDelivery: null,
				restoreTest: null,
			});
		}
		const [rowCount] = await first.db.select({ value: count() }).from(backupSettings);
		expect(Number(rowCount?.value)).toBe(1);
		const afterRestart = await createAppContainer({ databaseConnection: second, child: true })
			.resolve(BackupManagementService)
			.getStatus();
		expect(afterRestart.settings.createdAt).toEqual(a.settings.createdAt);
	});

	it("reports missing prerequisites without altering policy or claiming a backup", async () => {
		const unavailable: BackupReadinessProbe = {
			check: async () => ({
				ready: false,
				issues: ["pg_dump_unavailable", "storage_unwritable"],
				keyFingerprint: null,
			}),
		};
		firstContainer.register(TOKENS.BackupReadinessProbe, { useValue: unavailable });
		const status = await firstContainer.resolve(BackupManagementService).getStatus();
		expect(status.readiness.issues).toEqual(["pg_dump_unavailable", "storage_unwritable"]);
		expect(status.settings.enabled).toBe(false);
		expect(status.lastSuccessfulCreation).toBeNull();
	});
});
