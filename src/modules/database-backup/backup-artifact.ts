import { createHash } from "node:crypto";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { isDeepStrictEqual, promisify } from "node:util";
import { createReadStream, createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { lstat, open, readFile, readdir, rename, rm, statfs } from "node:fs/promises";
import path from "node:path";
import type { CompletedBackup } from "./backup-attempt.repository";
import { BackupExecutorLock } from "./backup-executor-lock";

const execFileAsync = promisify(execFile);
const GiB = 1024 ** 3;

export type BackupFailureCode =
	| "not_ready"
	| "configuration"
	| "storage_limit"
	| "artifact_limit"
	| "free_space"
	| "timeout"
	| "export_failed"
	| "encryption_failed"
	| "incomplete_output"
	| "finalization_failed"
	| "interrupted"
	| "coordination_lost";

export type BackupStopReason = "interrupted" | "coordination_lost";

export class BackupCreationError extends Error {
	constructor(public readonly code: BackupFailureCode) {
		super(code);
	}
}

export interface BackupLimits {
	directoryBytes: number;
	artifactBytes: number;
	minimumFreeBytes: number;
	timeoutMs: number;
}

function configuredLimit(name: string, fallback: number): number {
	const raw = process.env[name];
	if (!raw) return fallback;
	const value = Number(raw);
	if (!Number.isSafeInteger(value) || value <= 0) throw new BackupCreationError("configuration");
	return value;
}

export function backupLimitsFromEnv(): BackupLimits {
	return {
		directoryBytes: configuredLimit("BACKUP_DIRECTORY_MAX_BYTES", 10 * GiB),
		artifactBytes: configuredLimit("BACKUP_ARTIFACT_MAX_BYTES", GiB),
		minimumFreeBytes: configuredLimit("BACKUP_MIN_FREE_BYTES", GiB),
		timeoutMs: configuredLimit("BACKUP_CREATION_TIMEOUT_MS", 30 * 60 * 1000),
	};
}

export interface BackupManifest {
	version: 1;
	backupId: string;
	createdAt: string;
	completedAt: string;
	format: "pg_dump-custom-age";
	tools: { pgDump: string; age: string };
	keyFingerprint: string;
	files: { name: string; bytes: number; sha256: string }[];
	ciphertextSha256: string;
}

export interface BackupArtifactCreator {
	create(id: string, startedAt: Date, keyFingerprint: string): Promise<CompletedBackup>;
	remove(id: string): Promise<void>;
	prepare?(recoverOwnerless?: boolean): Promise<void>;
	stop?(reason: BackupStopReason): void;
	release?(): Promise<void>;
	verify?(id: string, evidence: CompletedBackup): Promise<boolean>;
}

async function sha256(file: string, signal?: AbortSignal): Promise<string> {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
	return hash.digest("hex");
}

async function syncDirectory(directory: string): Promise<void> {
	const handle = await open(directory, "r");
	try {
		await handle.sync();
	} finally {
		await handle.close();
	}
}

function killChildGroup(child: ChildProcess | undefined): void {
	if (!child?.pid) return;
	try {
		process.kill(-child.pid, "SIGKILL");
	} catch {
		// The process group has already stopped.
	}
}

export class SystemBackupArtifactCreator implements BackupArtifactCreator {
	private lock: BackupExecutorLock | null = null;
	private prepared = false;
	private stopCurrent: ((reason: BackupStopReason) => void) | null = null;

	public async prepare(recoverOwnerless = false): Promise<void> {
		if (this.prepared) return;
		this.lock ??= new BackupExecutorLock(this.directory());
		await this.lock.acquire(recoverOwnerless);
		this.prepared = true;
	}

	public stop(reason: BackupStopReason): void {
		this.stopCurrent?.(reason);
	}

	public async release(): Promise<void> {
		await this.lock?.release();
		this.prepared = false;
	}

	public async verify(id: string, evidence: CompletedBackup): Promise<boolean> {
		try {
			const directory = this.directory();
			const manifestPath = path.join(directory, `${id}.manifest.json`);
			const artifactPath = path.join(directory, `${id}.age`);
			const manifest: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
			if (!isDeepStrictEqual(manifest, evidence.manifest)) return false;
			if ((await sha256(manifestPath)) !== evidence.manifestSha256) return false;
			const expected = manifest as BackupManifest;
			if (expected.backupId !== id || expected.files?.length !== 1 || expected.files[0]?.name !== `${id}.age`)
				return false;
			if (expected.files[0].bytes !== evidence.artifactBytes || expected.files[0].sha256 !== evidence.artifactSha256)
				return false;
			if (expected.ciphertextSha256 !== evidence.artifactSha256 || expected.keyFingerprint !== evidence.keyFingerprint)
				return false;
			if ((await lstat(artifactPath)).size !== evidence.artifactBytes) return false;
			return (await sha256(artifactPath)) === evidence.artifactSha256;
		} catch {
			return false;
		}
	}
	private directory(): string {
		const directory = process.env.BACKUP_STORAGE_DIR?.trim();
		if (!directory) throw new BackupCreationError("not_ready");
		return path.resolve(directory);
	}

	public async remove(id: string): Promise<void> {
		const directory = this.directory();
		await Promise.all(
			[".age", ".manifest.json", ".age.part", ".manifest.json.part"].map((suffix) =>
				rm(path.join(directory, `${id}${suffix}`), { force: true }),
			),
		);
	}

	private async usage(directory: string): Promise<number> {
		let bytes = (await lstat(directory)).blocks * 512;
		for (const entry of await readdir(directory, { withFileTypes: true })) {
			const target = path.join(directory, entry.name);
			if (entry.isDirectory()) bytes += await this.usage(target);
			else bytes += (await lstat(target)).blocks * 512;
		}
		return bytes;
	}

	private async checkStorage(directory: string, limits: BackupLimits): Promise<void> {
		if ((await this.usage(directory)) > limits.directoryBytes) throw new BackupCreationError("storage_limit");
		const disk = await statfs(directory);
		if (disk.bavail * disk.bsize < limits.minimumFreeBytes) throw new BackupCreationError("free_space");
	}

	public async create(id: string, startedAt: Date, keyFingerprint: string): Promise<CompletedBackup> {
		const temporaryLock = !this.prepared;
		if (temporaryLock) await this.prepare();
		try {
			return await this.createLocked(id, startedAt, keyFingerprint);
		} finally {
			if (temporaryLock) await this.release();
		}
	}

	private async createLocked(id: string, startedAt: Date, keyFingerprint: string): Promise<CompletedBackup> {
		const directory = this.directory();
		const limits = backupLimitsFromEnv();
		const recipient = process.env.BACKUP_AGE_RECIPIENT?.trim();
		const dbUrl = process.env.DATABASE_URL;
		if (!recipient || !dbUrl) throw new BackupCreationError("configuration");
		if (createHash("sha256").update(recipient).digest("hex") !== keyFingerprint) {
			throw new BackupCreationError("configuration");
		}
		const url = new URL(dbUrl);
		const database = decodeURIComponent(url.pathname.slice(1));
		if (!database) throw new BackupCreationError("configuration");
		const pgEnv = {
			...process.env,
			PGHOST: url.hostname,
			PGPORT: url.port || "5432",
			PGUSER: decodeURIComponent(url.username),
			PGPASSWORD: decodeURIComponent(url.password),
			PGDATABASE: database,
			...(url.searchParams.get("sslmode") ? { PGSSLMODE: url.searchParams.get("sslmode")! } : {}),
		};
		const cipherName = `${id}.age`;
		const cipherPart = path.join(directory, `${cipherName}.part`);
		const cipherPath = path.join(directory, cipherName);
		const manifestPath = path.join(directory, `${id}.manifest.json`);
		const manifestPart = `${manifestPath}.part`;
		let file;
		let manifestFile;
		let dumpProcess: ChildProcess | undefined;
		let ageProcess: ChildProcess | undefined;
		let failure: BackupFailureCode | BackupStopReason | null = null;
		const abort = new AbortController();
		const stop = (code: BackupFailureCode | BackupStopReason) => {
			failure ??= code;
			abort.abort();
			for (const child of [dumpProcess, ageProcess]) killChildGroup(child);
		};
		this.stopCurrent = stop;
		const timeout = setTimeout(() => stop("timeout"), limits.timeoutMs);
		const checkDeadline = () => {
			if (failure) throw new BackupCreationError(failure);
		};
		try {
			await this.checkStorage(directory, limits);
			checkDeadline();
			file = await open(cipherPart, "wx", 0o600);
			const [pgVersion, ageVersion] = await Promise.all([
				execFileAsync("pg_dump", ["--version"], { timeout: 5000 }).then((r) => r.stdout.trim()),
				execFileAsync("age", ["--version"], { timeout: 5000 }).then((r) => r.stdout.trim()),
			]);
			checkDeadline();
			const closed = (child: ChildProcess): Promise<number | null> =>
				new Promise((resolve) => {
					child.once("error", () => resolve(null));
					child.once("close", (code) => resolve(code));
				});
			const dump = spawn("/bin/sh", ["-c", "read gate || exit 1; exec pg_dump --format=custom --compress=6"], {
				env: pgEnv,
				stdio: ["pipe", "pipe", "ignore"],
				detached: true,
			});
			const dumpDone = closed(dump);
			dumpProcess = dump;
			if (!dump.pid) throw new BackupCreationError("export_failed");
			await this.lock!.trackChild(dump.pid);
			if (failure) throw new BackupCreationError("finalization_failed");
			const age = spawn("/bin/sh", ["-c", 'read gate <&3 || exit 1; exec age -r "$1"', "backup-age", recipient], {
				stdio: ["pipe", "pipe", "ignore", "pipe"],
				detached: true,
			});
			const ageDone = closed(age);
			ageProcess = age;
			if (!age.pid) throw new BackupCreationError("encryption_failed");
			await this.lock!.trackChild(age.pid);
			(age.stdio[3] as NodeJS.WritableStream).end("go\n");
			if (!age.stdin || !age.stdout) throw new BackupCreationError("encryption_failed");
			dump.stdout.pipe(age.stdin);
			dump.stdin.end("go\n");
			dump.stdout.on("error", () => stop("export_failed"));
			age.stdin.on("error", () => stop("encryption_failed"));
			let outputBytes = 0;
			const capped = new Transform({
				transform(chunk: Buffer, _encoding, callback) {
					outputBytes += chunk.length;
					if (outputBytes > limits.artifactBytes) callback(new BackupCreationError("artifact_limit"));
					else callback(null, chunk);
				},
			});
			const writeDone = pipeline(
				age.stdout,
				capped,
				createWriteStream(cipherPart, { fd: file.fd, autoClose: false }),
			).catch((error: unknown) => {
				stop(error instanceof BackupCreationError ? error.code : "finalization_failed");
			});
			const monitor = setInterval(() => {
				void (async () => {
					const size = (await file!.stat()).size;
					if (size > limits.artifactBytes) return stop("artifact_limit");
					await this.checkStorage(directory, limits);
				})().catch(() => stop("storage_limit"));
			}, 1000);
			let dumpExit: number | null;
			let ageExit: number | null;
			try {
				[dumpExit, ageExit] = await Promise.all([dumpDone, ageDone]);
				await writeDone;
			} finally {
				clearInterval(monitor);
			}
			if (failure) throw new BackupCreationError(failure);
			if (dumpExit !== 0) throw new BackupCreationError("export_failed");
			if (ageExit !== 0) throw new BackupCreationError("encryption_failed");
			const details = await file.stat();
			if (details.size === 0) throw new BackupCreationError("incomplete_output");
			if (details.size > limits.artifactBytes) throw new BackupCreationError("artifact_limit");
			await this.checkStorage(directory, limits);
			checkDeadline();
			await file.sync();
			await file.close();
			file = undefined;
			const digest = await sha256(cipherPart, abort.signal);
			checkDeadline();
			const manifest: BackupManifest = {
				version: 1,
				backupId: id,
				createdAt: startedAt.toISOString(),
				completedAt: new Date().toISOString(),
				format: "pg_dump-custom-age",
				tools: { pgDump: pgVersion, age: ageVersion },
				keyFingerprint,
				files: [{ name: cipherName, bytes: details.size, sha256: digest }],
				ciphertextSha256: digest,
			};
			manifestFile = await open(manifestPart, "wx", 0o600);
			await manifestFile.writeFile(`${JSON.stringify(manifest, null, 2)}\n`);
			await manifestFile.sync();
			await manifestFile.close();
			manifestFile = undefined;
			await this.checkStorage(directory, limits);
			checkDeadline();
			const manifestDigest = await sha256(manifestPart, abort.signal);
			await rename(cipherPart, cipherPath);
			await rename(manifestPart, manifestPath);
			await syncDirectory(directory);
			checkDeadline();
			return {
				artifactBytes: details.size,
				artifactSha256: digest,
				manifestSha256: manifestDigest,
				keyFingerprint,
				manifest,
			};
		} catch (error) {
			await file?.close().catch(() => {});
			await manifestFile?.close().catch(() => {});
			await this.remove(id).catch(() => {});
			if (failure === "timeout") throw new BackupCreationError("timeout");
			if (failure === "interrupted" || failure === "coordination_lost") throw new BackupCreationError(failure);
			if (error instanceof BackupCreationError) throw error;
			throw new BackupCreationError("finalization_failed");
		} finally {
			clearTimeout(timeout);
			this.stopCurrent = null;
			for (const child of [dumpProcess, ageProcess]) {
				if (!child?.pid) continue;
				if (child.exitCode === null && child.signalCode === null) {
					killChildGroup(child);
					await new Promise<void>((resolve) => child.once("close", () => resolve()));
				}
				await this.lock!.clearChild(child.pid);
			}
		}
	}
}
