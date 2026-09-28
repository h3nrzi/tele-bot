import { inject, injectable } from "tsyringe";
import { TOKENS } from "@/core/di/tokens";
import type { BackupAttemptRepository } from "./backup-attempt.repository";
import type { BackupReadinessProbe } from "./backup-readiness";
import { BackupCreationError, type BackupArtifactCreator } from "./backup-artifact";
import type { BackupAttempt } from "./backup-attempt.schema";

@injectable()
export class BackupCreationWorker {
	private readonly running = new Set<Promise<void>>();
	private readonly runningIds = new Set<string>();
	private initialization: Promise<void> | null = null;
	private closing = false;
	private interrupted = false;

	constructor(
		@inject(TOKENS.BackupAttemptRepository) private readonly attempts: BackupAttemptRepository,
		@inject(TOKENS.BackupReadinessProbe) private readonly readiness: BackupReadinessProbe,
		@inject(TOKENS.BackupArtifactCreator) private readonly artifacts: BackupArtifactCreator,
	) {}

	public initialize(): Promise<void> {
		if (this.closing) return Promise.reject(new Error("Backup worker is stopping"));
		this.initialization ??= this.reconcile().catch((error: unknown) => {
			this.initialization = null;
			console.error("Backup reconciliation could not finish", { reason: "coordination_or_storage_unavailable" });
			throw error;
		});
		return this.initialization;
	}

	private async reconcile(): Promise<void> {
		if (!this.artifacts.prepare) return;
		await this.attempts.withRecoveryLock(async () => {
			await this.artifacts.prepare!(true);
			const active = await this.attempts.active();
			if (active) {
				await this.artifacts.remove(active.id);
				await this.attempts.fail(active.id, "interrupted");
			}
			for (const attempt of await this.attempts.interrupted()) {
				if (attempt.id !== active?.id) await this.artifacts.remove(attempt.id);
			}
			if (this.artifacts.verify) {
				for (const completed of await this.attempts.completed()) {
					if (!completed.artifactAvailable) continue;
					const valid = await this.artifacts.verify(completed.id, {
						artifactBytes: completed.artifactBytes ?? 0,
						artifactSha256: completed.artifactSha256 ?? "",
						manifestSha256: completed.manifestSha256 ?? "",
						keyFingerprint: completed.keyFingerprint ?? "",
						manifest: completed.manifest,
					});
					if (!valid) await this.attempts.markUnavailable(completed.id);
				}
			}
		});
	}

	public start(attempt: BackupAttempt): void {
		if (this.closing) throw new Error("Backup worker is stopping");
		const task = this.execute(attempt);
		this.running.add(task);
		this.runningIds.add(attempt.id);
		void task.finally(() => {
			this.running.delete(task);
			this.runningIds.delete(attempt.id);
		});
	}

	public async drain(): Promise<void> {
		await Promise.allSettled([...this.running]);
	}

	public async shutdown(graceMs = 30_000, terminationMs = 5_000): Promise<void> {
		this.closing = true;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const expired = await Promise.race([
			this.drain().then(() => false),
			new Promise<boolean>((resolve) => {
				timer = setTimeout(() => resolve(true), graceMs);
			}),
		]);
		if (timer) clearTimeout(timer);
		if (expired) {
			this.interrupted = true;
			this.artifacts.stop?.("interrupted");
			const recordInterrupted = Promise.allSettled(
				[...this.runningIds].map(async (id) => {
					try {
						await this.attempts.fail(id, "interrupted");
					} catch {
						console.error("Backup interruption could not be recorded", { attemptId: id, code: "interrupted" });
					}
				}),
			);
			let finalTimer: ReturnType<typeof setTimeout> | undefined;
			try {
				await Promise.race([
					Promise.all([this.drain(), recordInterrupted]),
					new Promise<never>((_resolve, reject) => {
						finalTimer = setTimeout(() => reject(new Error("Backup shutdown deadline exceeded")), terminationMs);
					}),
				]);
			} finally {
				if (finalTimer) clearTimeout(finalTimer);
			}
		}
		await this.artifacts.release?.();
	}

	private async execute(attempt: BackupAttempt): Promise<void> {
		let monitor: ReturnType<typeof setInterval> | undefined;
		let checking = false;
		let lostCoordination = false;
		try {
			const readiness = await this.readiness.check();
			if (!readiness.ready || !readiness.keyFingerprint) throw new BackupCreationError("not_ready");
			if (this.interrupted) throw new BackupCreationError("interrupted");
			monitor = setInterval(() => {
				if (checking) return;
				checking = true;
				void this.attempts
					.find(attempt.id)
					.then((current) => {
						if (current?.state !== "active") throw new Error("Backup coordination lost");
					})
					.catch(() => {
						lostCoordination = true;
						this.artifacts.stop?.("coordination_lost");
					})
					.finally(() => {
						checking = false;
					});
			}, 1000);
			const result = await this.artifacts.create(attempt.id, attempt.startedAt, readiness.keyFingerprint);
			if (lostCoordination || this.interrupted) {
				await this.artifacts.remove(attempt.id);
				throw new BackupCreationError(lostCoordination ? "coordination_lost" : "interrupted");
			}
			try {
				await this.attempts.succeed(attempt.id, result);
			} catch {
				let persisted: BackupAttempt | null = null;
				try {
					persisted = await this.attempts.find(attempt.id);
				} catch {
					// The database cannot establish success, so the artifact is not retained.
				}
				if (persisted?.state === "succeeded") return;
				await this.artifacts.remove(attempt.id);
				throw new BackupCreationError("finalization_failed");
			}
		} catch (error) {
			const code = error instanceof BackupCreationError ? error.code : "finalization_failed";
			try {
				await this.attempts.fail(attempt.id, code);
			} catch {
				console.error("Backup attempt outcome could not be recorded", { attemptId: attempt.id, code });
				this.initialization = null;
			}
		} finally {
			if (monitor) clearInterval(monitor);
		}
	}
}
