import { createHash } from "node:crypto";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { createReadStream, createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { lstat, open, readdir, rename, rm, statfs } from "node:fs/promises";
import path from "node:path";
import type { CompletedBackup } from "./backup-attempt.repository";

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
	| "finalization_failed";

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

export class SystemBackupArtifactCreator implements BackupArtifactCreator {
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
		let failure: BackupFailureCode | null = null;
		const abort = new AbortController();
		const stop = (code: BackupFailureCode) => {
			failure ??= code;
			abort.abort();
			dumpProcess?.kill("SIGKILL");
			ageProcess?.kill("SIGKILL");
		};
		const timeout = setTimeout(() => stop("timeout"), limits.timeoutMs);
		const checkDeadline = () => {
			if (failure === "timeout") throw new BackupCreationError("timeout");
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
			const dump = spawn("pg_dump", ["--format=custom", "--compress=6"], {
				env: pgEnv,
				stdio: ["ignore", "pipe", "ignore"],
			});
			const age = spawn("age", ["-r", recipient], {
				stdio: ["pipe", "pipe", "ignore"],
			});
			dumpProcess = dump;
			ageProcess = age;
			if (!age.stdin || !age.stdout) throw new BackupCreationError("encryption_failed");
			dump.stdout.pipe(age.stdin);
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
			const closed = (child: ChildProcess): Promise<number | null> =>
				new Promise((resolve) => {
					child.once("error", () => resolve(null));
					child.once("close", (code) => resolve(code));
				});
			const dumpDone = closed(dump);
			const ageDone = closed(age);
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
			if (error instanceof BackupCreationError) throw error;
			throw new BackupCreationError("finalization_failed");
		} finally {
			clearTimeout(timeout);
		}
	}
}
