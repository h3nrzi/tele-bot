import "dotenv/config";
import "reflect-metadata";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection } from "@/core/database/client";
import { createAppContainer } from "@/core/di/container";
import { TOKENS } from "@/core/di/tokens";
import { BackupManagementService } from "@/modules/database-backup/backup-management.service";
import { DrizzleBackupAttemptRepository } from "@/modules/database-backup/backup-attempt.repository";
import { BackupDeliveryWorker, type BackupFileSender } from "@/modules/database-backup/backup-delivery.worker";
import {
	backupDeliveries,
	backupDeliveryFiles,
	backupUploadFence,
} from "@/modules/database-backup/backup-delivery.schema";
import { eq } from "drizzle-orm";

const testUrl = process.env.TEST_DATABASE_URL;
if (
	!testUrl ||
	new URL(testUrl).pathname === new URL(process.env.DATABASE_URL ?? "postgres://localhost/tele_bot_dev").pathname
) {
	throw new Error("Delivery tests require a distinct disposable TEST_DATABASE_URL");
}

const first = createDatabaseConnection(testUrl);
const second = createDatabaseConnection(testUrl);
const directory = await mkdtemp(path.join(os.tmpdir(), "backup-delivery-"));
let authorized = new Set([101n, 202n]);
const senderCalls: { admin: bigint; file: string }[] = [];
let behavior: BackupFileSender["send"] = async () => 1n;
const sender: BackupFileSender = {
	send: async (admin, file, name, signal) => {
		senderCalls.push({ admin, file: name });
		return behavior(admin, file, name, signal);
	},
};
const one = new BackupDeliveryWorker(first.db, sender, directory, () => authorized, 50);
const two = new BackupDeliveryWorker(second.db, sender, directory, () => authorized, 50);

async function backup() {
	const repository = new DrizzleBackupAttemptRepository(first.db);
	const attempt = (await repository.requestManual(101n)).attempt;
	await writeFile(path.join(directory, `${attempt.id}.age`), "encrypted");
	await writeFile(path.join(directory, `${attempt.id}.manifest.json`), "metadata");
	await repository.succeed(attempt.id, {
		artifactBytes: 9,
		artifactSha256: "hash",
		manifestSha256: "hash",
		keyFingerprint: "key",
		manifest: { version: 1, files: [{ name: `${attempt.id}.age` }] },
	});
	return attempt;
}

beforeEach(async () => {
	await first.pool.query(
		"TRUNCATE backup_action_audits, backup_delivery_files, backup_deliveries, backup_attempts, backup_upload_fence CASCADE",
	);
	authorized = new Set([101n, 202n]);
	senderCalls.length = 0;
	behavior = async () => 1n;
	process.env.ADMIN_IDS = "101,202";
});
afterAll(async () => {
	await first.pool.end();
	await second.pool.end();
	await rm(directory, { recursive: true, force: true });
});

describe("durable Backup Delivery", () => {
	it("records every intended Admin and confirms artifact plus metadata separately", async () => {
		const attempt = await backup();
		expect(await first.db.select().from(backupDeliveries)).toHaveLength(2);
		await one.tick();
		const partial = await first.db.select().from(backupDeliveries).where(eq(backupDeliveries.adminTelegramId, 101n));
		expect(partial[0]?.state).toBe("pending");
		await one.tick();
		await one.tick();
		await one.tick();
		const deliveries = await first.db.select().from(backupDeliveries);
		expect(deliveries.map((row) => row.state)).toEqual(["complete", "complete"]);
		const files = await first.db.select().from(backupDeliveryFiles);
		expect(files).toHaveLength(4);
		expect(files.every((file) => file.confirmedAt && file.telegramMessageId === 1n)).toBe(true);
		expect(senderCalls.map((call) => call.file)).toEqual([
			`${attempt.id}.age`,
			`${attempt.id}.manifest.json`,
			`${attempt.id}.age`,
			`${attempt.id}.manifest.json`,
		]);
		const container = createAppContainer({ databaseConnection: first, child: true });
		container.register(TOKENS.BackupReadinessProbe, {
			useValue: { check: async () => ({ ready: true, issues: [], keyFingerprint: "key" }) },
		});
		const status = await container.resolve(BackupManagementService).getStatus();
		expect(status.lastSuccessfulCreation?.id).toBe(attempt.id);
		expect(status.lastCompleteDelivery?.id).toBe(attempt.id);
		expect(status.lastCompleteDeliveryAt?.getTime()).toBeGreaterThan(attempt.startedAt.getTime());
		expect(status.currentDeliveries.map((delivery) => delivery.state)).toEqual(["complete", "complete"]);
	});

	it("isolates failure, resumes confirmed files after restart, and never backfills a new Admin", async () => {
		const attempt = await backup();
		let failed = false;
		behavior = async (admin, _file, name) => {
			if (admin === 101n && name.endsWith(".manifest.json") && !failed) {
				failed = true;
				throw new Error("secret token");
			}
			return 2n;
		};
		await one.tick();
		const restarted = new BackupDeliveryWorker(second.db, sender, directory, () => authorized, 50);
		await restarted.tick();
		await two.tick();
		await two.tick();
		expect(
			(await first.db.select().from(backupDeliveries).where(eq(backupDeliveries.adminTelegramId, 101n)))[0]?.state,
		).toBe("failed");
		expect(
			(await first.db.select().from(backupDeliveries).where(eq(backupDeliveries.adminTelegramId, 202n)))[0]?.state,
		).toBe("complete");
		authorized.add(303n);
		process.env.ADMIN_IDS = "101,202,303";
		await one.tick();
		expect(await first.db.select().from(backupDeliveries)).toHaveLength(2);
		expect(senderCalls.filter((call) => call.admin === 303n)).toHaveLength(0);
		await first.db.update(backupDeliveries).set({ state: "pending" }).where(eq(backupDeliveries.adminTelegramId, 101n));
		await two.tick();
		expect(senderCalls.filter((call) => call.admin === 101n).map((call) => call.file)).toEqual([
			`${attempt.id}.age`,
			`${attempt.id}.manifest.json`,
			`${attempt.id}.manifest.json`,
		]);
		expect(
			(await first.db.select().from(backupDeliveries).where(eq(backupDeliveries.adminTelegramId, 101n)))[0]?.state,
		).toBe("complete");
		expect((await new DrizzleBackupAttemptRepository(first.db).find(attempt.id))?.state).toBe("succeeded");
	});

	it("cancels removed Admins and serializes concurrent workers", async () => {
		await backup();
		let release!: () => void;
		let entered!: () => void;
		const sent = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		behavior = async () => {
			entered();
			await held;
			return 3n;
		};
		const firstTick = one.tick();
		await sent;
		const secondTick = two.tick();
		await new Promise((resolve) => setTimeout(resolve, 15));
		expect(senderCalls).toHaveLength(1);
		release();
		await Promise.all([firstTick, secondTick]);
		authorized.delete(202n);
		await one.tick();
		await one.tick();
		expect(senderCalls.filter((call) => call.admin === 202n)).toHaveLength(0);
		expect(
			(await first.db.select().from(backupDeliveries).where(eq(backupDeliveries.adminTelegramId, 202n)))[0]?.state,
		).toBe("cancelled");
	});

	it("records an upload timeout and allows ambiguous files to be sent again", async () => {
		await backup();
		behavior = (_admin, _file, _name, signal) =>
			new Promise((_resolve, reject) => {
				signal.addEventListener("abort", () => reject(new Error("private network detail")), { once: true });
			});
		await one.tick();
		const timedOut = (await first.db.select().from(backupDeliveryFiles)).find(
			(file) => file.adminTelegramId === 101n && file.name.endsWith(".age"),
		);
		expect(timedOut?.confirmedAt).toBeNull();
		expect(timedOut?.failureCode).toBe("timeout");
		expect(
			(await first.db.select().from(backupDeliveries).where(eq(backupDeliveries.adminTelegramId, 101n)))[0]?.state,
		).toBe("failed");

		// A Telegram server can accept a file even when the client sees an error.
		// Ticket 08 owns retry policy; resetting state here models a later retry cycle.
		await first.db.update(backupDeliveries).set({ state: "pending" }).where(eq(backupDeliveries.adminTelegramId, 101n));
		behavior = async () => {
			throw new Error("response lost after acceptance");
		};
		await two.tick();
		await first.db.update(backupDeliveries).set({ state: "pending" }).where(eq(backupDeliveries.adminTelegramId, 101n));
		behavior = async () => 4n;
		await one.tick();
		expect(senderCalls.filter((call) => call.admin === 101n)).toHaveLength(3);
		const files = await first.db
			.select()
			.from(backupDeliveryFiles)
			.where(eq(backupDeliveryFiles.adminTelegramId, 101n));
		expect(files.filter((file) => file.confirmedAt)).toHaveLength(1);
	});

	it("cancels revoked pending work even when the artifact is unavailable", async () => {
		const attempt = await backup();
		await new DrizzleBackupAttemptRepository(first.db).markUnavailable(attempt.id);
		authorized.delete(202n);
		await one.tick();
		expect(senderCalls).toHaveLength(0);
		expect(
			(await first.db.select().from(backupDeliveries).where(eq(backupDeliveries.adminTelegramId, 202n)))[0]?.state,
		).toBe("cancelled");
	});

	it("keeps a durable upload fence until its lease expires", async () => {
		await backup();
		await first.db
			.insert(backupUploadFence)
			.values({ id: 1, owner: "00000000-0000-4000-8000-000000000001", expiresAt: new Date(Date.now() + 60_000) });
		await one.tick();
		expect(senderCalls).toHaveLength(0);
		await first.db.update(backupUploadFence).set({ expiresAt: new Date(0) });
		await two.tick();
		expect(senderCalls).toHaveLength(1);
	});
});
