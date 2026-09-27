import "dotenv/config";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection } from "@/core/database/client";
import { createAppContainer } from "@/core/di/container";
import { TOKENS } from "@/core/di/tokens";
import { BackupManagementService } from "@/modules/database-backup/backup-management.service";
import { BackupCreationWorker } from "@/modules/database-backup/backup-creation.worker";
import { BackupCreationError, type BackupArtifactCreator } from "@/modules/database-backup/backup-artifact";
import type { BackupReadinessProbe } from "@/modules/database-backup/backup-readiness";
import {
	DrizzleBackupAttemptRepository,
	type BackupAttemptRepository,
	type CompletedBackup,
} from "@/modules/database-backup/backup-attempt.repository";

const testUrl = process.env.TEST_DATABASE_URL;
if (
	!testUrl ||
	new URL(testUrl).pathname === new URL(process.env.DATABASE_URL ?? "postgres://localhost/tele_bot_dev").pathname
) {
	throw new Error("Backup tests require a distinct disposable TEST_DATABASE_URL");
}

const ready: BackupReadinessProbe = {
	check: async () => ({ ready: true, issues: [], keyFingerprint: "public-key-hash" }),
};
const evidence: CompletedBackup = {
	artifactBytes: 123,
	artifactSha256: "cipher-hash",
	manifestSha256: "manifest-hash",
	keyFingerprint: "public-key-hash",
	manifest: { version: 1, files: [{ name: "test.age", bytes: 123 }] },
};

describe("manual Database Backup", () => {
	const first = createDatabaseConnection(testUrl);
	const second = createDatabaseConnection(testUrl);
	function app(connection: typeof first, artifact: BackupArtifactCreator) {
		const container = createAppContainer({ databaseConnection: connection, child: true });
		container.register(TOKENS.BackupReadinessProbe, { useValue: ready });
		container.register(TOKENS.BackupArtifactCreator, { useValue: artifact });
		return container;
	}

	beforeEach(async () => {
		await first.pool.query("TRUNCATE TABLE backup_action_audits, backup_attempts CASCADE");
	});
	afterAll(async () => {
		await first.pool.end();
		await second.pool.end();
	});

	it("returns one active attempt across connections and retains independent creation evidence", async () => {
		let finish!: (value: CompletedBackup) => void;
		const pending = new Promise<CompletedBackup>((resolve) => {
			finish = resolve;
		});
		let calls = 0;
		const artifact: BackupArtifactCreator = {
			create: async () => {
				calls++;
				return pending;
			},
			remove: async () => {},
		};
		const firstContainer = app(first, artifact);
		const secondContainer = app(second, artifact);
		const a = firstContainer.resolve(BackupManagementService);
		const b = secondContainer.resolve(BackupManagementService);
		const [one, two] = await Promise.all([a.backupNow(101n), b.backupNow(202n)]);
		expect(one.attempt.id).toBe(two.attempt.id);
		expect([one.created, two.created].sort()).toEqual([false, true]);
		expect(calls).toBe(1);
		expect((await b.getStatus()).activeCreation?.id).toBe(one.attempt.id);
		finish(evidence);
		await Promise.all([
			firstContainer.resolve<BackupCreationWorker>(TOKENS.BackupCreationWorker).drain(),
			secondContainer.resolve<BackupCreationWorker>(TOKENS.BackupCreationWorker).drain(),
		]);
		const status = await b.getStatus();
		expect(status.activeCreation).toBeNull();
		expect(status.lastSuccessfulCreation).toMatchObject({
			id: one.attempt.id,
			origin: "manual",
			state: "succeeded",
			artifactAvailable: true,
			artifactBytes: 123,
			artifactSha256: "cipher-hash",
			manifestSha256: "manifest-hash",
			keyFingerprint: "public-key-hash",
		});
		expect(status.lastCompleteDelivery).toBeNull();
		expect(status.restoreTest).toBeNull();
		const audits = await first.pool.query("SELECT outcome FROM backup_action_audits ORDER BY created_at");
		expect(audits.rows.map((row) => row.outcome).sort()).toEqual(["already_active", "started"]);
	});

	it("records a safe failure and preserves the previous healthy backup", async () => {
		let fail = false;
		const removed: string[] = [];
		const artifact: BackupArtifactCreator = {
			create: async () => {
				if (fail) throw new BackupCreationError("export_failed");
				return evidence;
			},
			remove: async (id) => {
				removed.push(id);
			},
		};
		const firstContainer = app(first, artifact);
		const service = firstContainer.resolve(BackupManagementService);
		const worker = firstContainer.resolve<BackupCreationWorker>(TOKENS.BackupCreationWorker);
		const healthy = await service.backupNow(101n);
		await worker.drain();
		fail = true;
		const failed = await service.backupNow(101n);
		await worker.drain();
		const status = await service.getStatus();
		expect(status.lastSuccessfulCreation?.id).toBe(healthy.attempt.id);
		expect(status.lastFailedCreation).toMatchObject({
			id: failed.attempt.id,
			state: "failed",
			failureCode: "export_failed",
		});
		expect(removed).toEqual([]);
		expect(
			JSON.stringify(status, (_, value: unknown) => (typeof value === "bigint" ? value.toString() : value)),
		).not.toContain(process.env.DATABASE_URL ?? "never-present");
	});

	it("cleans finalized files when recording creation evidence fails", async () => {
		const removed: string[] = [];
		const artifact: BackupArtifactCreator = {
			create: async () => evidence,
			remove: async (id) => {
				removed.push(id);
			},
		};
		const container = app(first, artifact);
		const real = new DrizzleBackupAttemptRepository(first.db);
		const attempts: BackupAttemptRepository = {
			requestManual: (actor) => real.requestManual(actor),
			find: (id) => real.find(id),
			active: () => real.active(),
			lastSuccess: () => real.lastSuccess(),
			lastFailure: () => real.lastFailure(),
			succeed: async () => {
				throw new Error("database write failed with secret credentials");
			},
			fail: (id, code) => real.fail(id, code),
		};
		container.register(TOKENS.BackupAttemptRepository, { useValue: attempts });
		const service = container.resolve(BackupManagementService);
		const requested = await service.backupNow(101n);
		await container.resolve<BackupCreationWorker>(TOKENS.BackupCreationWorker).drain();
		expect(removed).toEqual([requested.attempt.id]);
		expect((await service.getStatus()).lastFailedCreation).toMatchObject({
			id: requested.attempt.id,
			failureCode: "finalization_failed",
			artifactAvailable: false,
		});
	});
});
