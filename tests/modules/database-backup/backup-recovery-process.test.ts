import "dotenv/config";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection } from "@/core/database/client";
import { createAppContainer } from "@/core/di/container";
import { TOKENS } from "@/core/di/tokens";
import { BackupCreationWorker } from "@/modules/database-backup/backup-creation.worker";
import { DrizzleBackupAttemptRepository } from "@/modules/database-backup/backup-attempt.repository";
import type { BackupAttemptRepository, CompletedBackup } from "@/modules/database-backup/backup-attempt.repository";
import { SystemBackupArtifactCreator } from "@/modules/database-backup/backup-artifact";
import type { BackupReadinessProbe } from "@/modules/database-backup/backup-readiness";

const testUrl = process.env.TEST_DATABASE_URL;
if (
	!testUrl ||
	new URL(testUrl).pathname === new URL(process.env.DATABASE_URL ?? "postgres://localhost/tele_bot_dev").pathname
) {
	throw new Error("Recovery process tests require a distinct disposable TEST_DATABASE_URL");
}
const connection = createDatabaseConnection(testUrl);
const repository = new DrizzleBackupAttemptRepository(connection.db);
const originalStorage = process.env.BACKUP_STORAGE_DIR;
let storage: string;

async function installControlledTools(): Promise<string> {
	const bin = path.join(storage, "bin");
	await mkdir(bin);
	const dump = path.join(bin, "pg_dump");
	const age = path.join(bin, "age");
	await writeFile(
		dump,
		'#!/bin/sh\nif [ "$1" = "--version" ]; then echo "pg_dump test"; exit 0; fi\nprintf "SENSITIVE-DATABASE-CONTENT"\necho $$ > "$BACKUP_STORAGE_DIR/exporter.pid"\nsleep 30\n',
	);
	await writeFile(
		age,
		'#!/bin/sh\nif [ "$1" = "--version" ]; then echo "age test"; exit 0; fi\nprintf "ENCRYPTED"\ncat >/dev/null\n',
	);
	await Promise.all([chmod(dump, 0o700), chmod(age, 0o700)]);
	return bin;
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function crashExecutor(mode?: "pipeline" | "ownerless", attemptId?: string): Promise<number> {
	const fixture = path.resolve("tests/fixtures/backup-crash-parent.ts");
	const parent = spawn(process.execPath, ["--import", "tsx", fixture], {
		env: {
			...process.env,
			BACKUP_STORAGE_DIR: storage,
			DATABASE_URL: testUrl,
			BACKUP_MIN_FREE_BYTES: "1",
			BACKUP_AGE_RECIPIENT: "age1test-public-key",
			...(mode ? { BACKUP_CRASH_MODE: mode, BACKUP_TEST_ATTEMPT_ID: attemptId } : {}),
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	const exporterPid = await new Promise<number>((resolve, reject) => {
		let output = "";
		const timeout = setTimeout(() => reject(new Error("Controlled executor did not become ready")), 10_000);
		parent.stdout.on("data", (chunk: Buffer) => {
			output += chunk.toString();
			const match = /READY (\d+)/.exec(output);
			if (match) {
				clearTimeout(timeout);
				resolve(Number(match[1]));
			}
		});
		parent.once("error", reject);
		parent.once("exit", () => reject(new Error("Controlled executor exited before ready")));
	});
	const closed = new Promise<void>((resolve) => parent.once("close", () => resolve()));
	parent.kill("SIGKILL");
	await closed;
	expect(alive(exporterPid)).toBe(mode !== "ownerless");
	return exporterPid;
}

async function restartedWorker(): Promise<BackupCreationWorker> {
	const container = createAppContainer({ databaseConnection: connection, child: true });
	const worker = container.resolve<BackupCreationWorker>(TOKENS.BackupCreationWorker);
	await worker.initialize();
	return worker;
}

describe("Database Backup recovery after executor crash", () => {
	beforeEach(async () => {
		await connection.pool.query("TRUNCATE TABLE backup_action_audits, backup_attempts CASCADE");
		storage = await mkdtemp(path.join(os.tmpdir(), "backup-crash-test-"));
		process.env.BACKUP_STORAGE_DIR = storage;
	});
	afterEach(async () => {
		await rm(storage, { recursive: true, force: true });
		if (originalStorage === undefined) delete process.env.BACKUP_STORAGE_DIR;
		else process.env.BACKUP_STORAGE_DIR = originalStorage;
	});
	afterAll(async () => {
		await connection.pool.end();
	});

	it("recovers a crash before the executor owner record was written", async () => {
		const attempt = (await repository.requestManual(101n)).attempt;
		await crashExecutor("ownerless");
		const worker = await restartedWorker();
		try {
			expect((await repository.find(attempt.id))?.failureCode).toBe("interrupted");
		} finally {
			await worker.shutdown(50);
		}
	});

	it("stops the surviving exporter before rejecting an orphan created before durable success", async () => {
		const attempt = (await repository.requestManual(101n)).attempt;
		const bin = await installControlledTools();
		const previousPath = process.env.PATH;
		process.env.PATH = `${bin}:${previousPath}`;
		try {
			await writeFile(path.join(storage, `${attempt.id}.age`), "plausible ciphertext");
			await writeFile(path.join(storage, `${attempt.id}.manifest.json`), "{}");
			const exporterPid = await crashExecutor("pipeline", attempt.id);
			expect((await readFile(path.join(storage, `${attempt.id}.age.part`))).toString()).not.toContain(
				"SENSITIVE-DATABASE-CONTENT",
			);
			const worker = await restartedWorker();
			try {
				expect(alive(exporterPid)).toBe(false);
				expect((await repository.find(attempt.id))?.failureCode).toBe("interrupted");
				expect((await readdir(storage)).filter((name) => name.startsWith(attempt.id))).toEqual([]);
				expect((await readdir(storage)).some((name) => /\.(sql|dump)$/.test(name))).toBe(false);
			} finally {
				await worker.shutdown(50);
			}
		} finally {
			process.env.PATH = previousPath;
		}
	});

	it("kills a real export pipeline when database coordination is lost", async () => {
		const bin = await installControlledTools();
		const previous = {
			PATH: process.env.PATH,
			DATABASE_URL: process.env.DATABASE_URL,
			BACKUP_AGE_RECIPIENT: process.env.BACKUP_AGE_RECIPIENT,
			BACKUP_MIN_FREE_BYTES: process.env.BACKUP_MIN_FREE_BYTES,
		};
		process.env.PATH = `${bin}:${previous.PATH}`;
		process.env.DATABASE_URL = testUrl;
		process.env.BACKUP_AGE_RECIPIENT = "age1test-public-key";
		process.env.BACKUP_MIN_FREE_BYTES = "1";
		const lost: BackupAttemptRepository = {
			withRecoveryLock: (action) => repository.withRecoveryLock(action),
			requestManual: (actor) => repository.requestManual(actor),
			find: async () => {
				throw new Error("database connection unavailable");
			},
			active: () => repository.active(),
			interrupted: () => repository.interrupted(),
			lastSuccess: () => repository.lastSuccess(),
			lastFailure: () => repository.lastFailure(),
			completed: () => repository.completed(),
			markUnavailable: (id) => repository.markUnavailable(id),
			succeed: (id, result) => repository.succeed(id, result),
			fail: (id, code) => repository.fail(id, code),
		};
		const keyFingerprint = createHash("sha256").update("age1test-public-key").digest("hex");
		const readiness: BackupReadinessProbe = {
			check: async () => ({ ready: true, issues: [], keyFingerprint }),
		};
		const worker = new BackupCreationWorker(lost, readiness, new SystemBackupArtifactCreator());
		try {
			await worker.initialize();
			const attempt = (await repository.requestManual(101n)).attempt;
			worker.start(attempt);
			let exporterPid = 0;
			for (let i = 0; i < 500 && !exporterPid; i++) {
				try {
					exporterPid = Number(await readFile(path.join(storage, "exporter.pid"), "utf8"));
				} catch {
					await new Promise((resolve) => setTimeout(resolve, 10));
				}
			}
			expect(exporterPid).toBeGreaterThan(0);
			await worker.drain();
			expect(alive(exporterPid)).toBe(false);
			expect((await repository.find(attempt.id))?.failureCode).toBe("coordination_lost");
			expect((await readdir(storage)).filter((name) => name.startsWith(attempt.id))).toEqual([]);
		} finally {
			await worker.shutdown(50);
			for (const [name, value] of Object.entries(previous)) {
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			}
		}
	});

	it("keeps a checksummed artifact with persisted success after a crash", async () => {
		const attempt = (await repository.requestManual(101n)).attempt;
		const ciphertext = Buffer.from("ciphertext-only-test-data");
		const artifactSha256 = createHash("sha256").update(ciphertext).digest("hex");
		const manifest = {
			version: 1,
			backupId: attempt.id,
			createdAt: attempt.startedAt.toISOString(),
			completedAt: new Date().toISOString(),
			format: "pg_dump-custom-age",
			tools: { pgDump: "test", age: "test" },
			keyFingerprint: "test-key",
			files: [{ name: `${attempt.id}.age`, bytes: ciphertext.length, sha256: artifactSha256 }],
			ciphertextSha256: artifactSha256,
		};
		const manifestData = `${JSON.stringify(manifest)}\n`;
		await writeFile(path.join(storage, `${attempt.id}.age`), ciphertext);
		await writeFile(path.join(storage, `${attempt.id}.manifest.json`), manifestData);
		const evidence: CompletedBackup = {
			artifactBytes: ciphertext.length,
			artifactSha256,
			manifestSha256: createHash("sha256").update(manifestData).digest("hex"),
			keyFingerprint: "test-key",
			manifest,
		};
		await repository.succeed(attempt.id, evidence);
		const exporterPid = await crashExecutor();
		const worker = await restartedWorker();
		try {
			expect(alive(exporterPid)).toBe(false);
			expect(await repository.find(attempt.id)).toMatchObject({ state: "succeeded", artifactAvailable: true });
			expect(await readFile(path.join(storage, `${attempt.id}.age`))).toEqual(ciphertext);
			expect((await readdir(storage)).sort()).toEqual(
				[".backup-executor.lock", `${attempt.id}.age`, `${attempt.id}.manifest.json`].sort(),
			);
		} finally {
			await worker.shutdown(50);
		}
	});
});
