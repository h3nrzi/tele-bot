import { inject, injectable } from "tsyringe";
import { TOKENS } from "@/core/di/tokens";
import type { BackupAttemptRepository } from "./backup-attempt.repository";
import type { BackupReadinessProbe } from "./backup-readiness";
import { BackupCreationError, type BackupArtifactCreator } from "./backup-artifact";
import type { BackupAttempt } from "./backup-attempt.schema";

@injectable()
export class BackupCreationWorker {
	private readonly running = new Set<Promise<void>>();

	constructor(
		@inject(TOKENS.BackupAttemptRepository) private readonly attempts: BackupAttemptRepository,
		@inject(TOKENS.BackupReadinessProbe) private readonly readiness: BackupReadinessProbe,
		@inject(TOKENS.BackupArtifactCreator) private readonly artifacts: BackupArtifactCreator,
	) {}

	public start(attempt: BackupAttempt): void {
		const task = this.execute(attempt);
		this.running.add(task);
		void task.finally(() => this.running.delete(task));
	}

	public async drain(): Promise<void> {
		await Promise.allSettled([...this.running]);
	}

	private async execute(attempt: BackupAttempt): Promise<void> {
		try {
			const readiness = await this.readiness.check();
			if (!readiness.ready || !readiness.keyFingerprint) throw new BackupCreationError("not_ready");
			const result = await this.artifacts.create(attempt.id, attempt.startedAt, readiness.keyFingerprint);
			try {
				await this.attempts.succeed(attempt.id, result);
			} catch {
				let persisted;
				try {
					persisted = await this.attempts.find(attempt.id);
				} catch {
					throw new BackupCreationError("finalization_failed");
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
			}
		}
	}
}
