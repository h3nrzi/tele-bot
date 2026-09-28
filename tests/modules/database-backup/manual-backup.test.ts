import "dotenv/config";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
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

	it("serializes recovery across independent database connections", async () => {
		const one = new DrizzleBackupAttemptRepository(first.db);
		const two = new DrizzleBackupAttemptRepository(second.db);
		let release!: () => void;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const order: string[] = [];
		const firstRecovery = one.withRecoveryLock(async () => {
			order.push("first entered");
			await held;
			order.push("first left");
		});
		while (order.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
		const secondRecovery = two.withRecoveryLock(async () => {
			order.push("second entered");
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(order).toEqual(["first entered"]);
		release();
		await Promise.all([firstRecovery, secondRecovery]);
		expect(order).toEqual(["first entered", "first left", "second entered"]);
	});

	it("reconciles an active attempt as interrupted without promoting an orphan artifact", async () => {
		const repository = new DrizzleBackupAttemptRepository(first.db);
		const active = (await repository.requestManual(101n)).attempt;
		const removed: string[] = [];
		const artifact: BackupArtifactCreator = {
			prepare: async () => {},
			create: async () => evidence,
			remove: async (id) => {
				removed.push(id);
			},
			verify: async () => true,
		};
		const container = app(second, artifact);
		await container.resolve<BackupCreationWorker>(TOKENS.BackupCreationWorker).initialize();
		expect(removed).toEqual([active.id]);
		const status = await container.resolve(BackupManagementService).getStatus();
		expect(status.activeCreation).toBeNull();
		expect(status.lastSuccessfulCreation).toBeNull();
		expect(status.lastFailedCreation).toMatchObject({ id: active.id, failureCode: "interrupted" });
	});

	it("retains durable success but marks a damaged artifact unavailable on restart", async () => {
		const repository = new DrizzleBackupAttemptRepository(first.db);
		const completed = (await repository.requestManual(101n)).attempt;
		await repository.succeed(completed.id, evidence);
		const artifact: BackupArtifactCreator = {
			prepare: async () => {},
			create: async () => evidence,
			remove: async () => {},
			verify: async () => false,
		};
		const container = app(second, artifact);
		await container.resolve<BackupCreationWorker>(TOKENS.BackupCreationWorker).initialize();
		const status = await container.resolve(BackupManagementService).getStatus();
		expect(status.lastSuccessfulCreation).toMatchObject({
			id: completed.id,
			state: "succeeded",
			artifactAvailable: false,
		});
	});

	it("lets creation finish within the shutdown grace period", async () => {
		let finish!: (value: CompletedBackup) => void;
		const artifact: BackupArtifactCreator = {
			create: () =>
				new Promise((resolve) => {
					finish = resolve;
				}),
			remove: async () => {},
		};
		const container = app(first, artifact);
		const service = container.resolve(BackupManagementService);
		const worker = container.resolve<BackupCreationWorker>(TOKENS.BackupCreationWorker);
		const { attempt } = await service.backupNow(101n);
		while (!finish) await new Promise((resolve) => setTimeout(resolve, 1));
		const shutdown = worker.shutdown(100);
		finish(evidence);
		await shutdown;
		expect((await service.getStatus()).lastSuccessfulCreation?.id).toBe(attempt.id);
	});

	it("interrupts a creation that misses the shutdown deadline", async () => {
		let rejectCreation!: (error: BackupCreationError) => void;
		const artifact: BackupArtifactCreator = {
			create: () =>
				new Promise((_resolve, reject) => {
					rejectCreation = reject;
				}),
			remove: async () => {},
			stop: (reason) => rejectCreation(new BackupCreationError(reason)),
		};
		const container = app(first, artifact);
		const service = container.resolve(BackupManagementService);
		const worker = container.resolve<BackupCreationWorker>(TOKENS.BackupCreationWorker);
		const { attempt } = await service.backupNow(101n);
		while (!rejectCreation) await new Promise((resolve) => setTimeout(resolve, 1));
		await worker.shutdown(20);
		expect((await service.getStatus()).lastFailedCreation).toMatchObject({
			id: attempt.id,
			failureCode: "interrupted",
		});
	});

	it("bounds shutdown even when readiness never returns", async () => {
		const stuck: BackupReadinessProbe = { check: () => new Promise(() => {}) };
		const artifact: BackupArtifactCreator = {
			create: async () => evidence,
			remove: async () => {},
		};
		const container = app(first, artifact);
		container.register(TOKENS.BackupReadinessProbe, { useValue: stuck });
		const service = container.resolve(BackupManagementService);
		const attempt = (await service.backupNow(101n)).attempt;
		await expect(container.resolve<BackupCreationWorker>(TOKENS.BackupCreationWorker).shutdown(20, 40)).rejects.toThrow(
			"deadline exceeded",
		);
		expect((await new DrizzleBackupAttemptRepository(first.db).find(attempt.id))?.failureCode).toBe("interrupted");
	});

	it("keeps safe local evidence when the database cannot record an outcome and reconciles later", async () => {
		const real = new DrizzleBackupAttemptRepository(first.db);
		const removed: string[] = [];
		const artifact: BackupArtifactCreator = {
			create: async () => evidence,
			remove: async (id) => {
				removed.push(id);
			},
		};
		const unavailable: BackupAttemptRepository = {
			withRecoveryLock: (action) => real.withRecoveryLock(action),
			requestManual: (actor) => real.requestManual(actor),
			find: async () => {
				throw new Error("database unavailable with secret credentials");
			},
			active: () => real.active(),
			interrupted: () => real.interrupted(),
			lastSuccess: () => real.lastSuccess(),
			lastFailure: () => real.lastFailure(),
			completed: () => real.completed(),
			markUnavailable: (id) => real.markUnavailable(id),
			succeed: async () => {
				throw new Error("database unavailable with secret credentials");
			},
			fail: async () => {
				throw new Error("database unavailable with secret credentials");
			},
		};
		const firstContainer = app(first, artifact);
		firstContainer.register(TOKENS.BackupAttemptRepository, { useValue: unavailable });
		const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const attempt = (await firstContainer.resolve(BackupManagementService).backupNow(101n)).attempt;
			await firstContainer.resolve<BackupCreationWorker>(TOKENS.BackupCreationWorker).drain();
			expect(removed).toEqual([attempt.id]);
			expect((await real.active())?.id).toBe(attempt.id);
			expect(JSON.stringify(errorLog.mock.calls)).not.toContain("secret credentials");
			const restarted = app(second, { ...artifact, prepare: async () => {} });
			await restarted.resolve<BackupCreationWorker>(TOKENS.BackupCreationWorker).initialize();
			expect((await real.find(attempt.id))?.failureCode).toBe("interrupted");
		} finally {
			errorLog.mockRestore();
		}
	});

	it("stops active creation when its database coordination is lost", async () => {
		const real = new DrizzleBackupAttemptRepository(first.db);
		let rejectCreation!: (error: BackupCreationError) => void;
		const stopped: string[] = [];
		const artifact: BackupArtifactCreator = {
			create: () =>
				new Promise((_resolve, reject) => {
					rejectCreation = reject;
				}),
			remove: async () => {},
			stop: (reason) => {
				stopped.push(reason);
				rejectCreation(new BackupCreationError(reason));
			},
		};
		const lost: BackupAttemptRepository = {
			withRecoveryLock: (action) => real.withRecoveryLock(action),
			requestManual: (actor) => real.requestManual(actor),
			find: async () => {
				throw new Error("database connection lost");
			},
			active: () => real.active(),
			interrupted: () => real.interrupted(),
			lastSuccess: () => real.lastSuccess(),
			lastFailure: () => real.lastFailure(),
			completed: () => real.completed(),
			markUnavailable: (id) => real.markUnavailable(id),
			succeed: (id, result) => real.succeed(id, result),
			fail: (id, code) => real.fail(id, code),
		};
		const container = app(first, artifact);
		container.register(TOKENS.BackupAttemptRepository, { useValue: lost });
		const service = container.resolve(BackupManagementService);
		const attempt = (await service.backupNow(101n)).attempt;
		await container.resolve<BackupCreationWorker>(TOKENS.BackupCreationWorker).drain();
		expect(stopped).toContain("coordination_lost");
		expect((await real.find(attempt.id))?.failureCode).toBe("coordination_lost");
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
			withRecoveryLock: (action) => real.withRecoveryLock(action),
			requestManual: (actor) => real.requestManual(actor),
			find: (id) => real.find(id),
			active: () => real.active(),
			interrupted: () => real.interrupted(),
			lastSuccess: () => real.lastSuccess(),
			lastFailure: () => real.lastFailure(),
			completed: () => real.completed(),
			markUnavailable: (id) => real.markUnavailable(id),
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
