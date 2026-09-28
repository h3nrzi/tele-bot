import { inject, injectable } from "tsyringe";
import { TOKENS } from "@/core/di/tokens";
import type { BackupSettingsRepository } from "@/modules/database-backup/backup-settings.repository";
import type { BackupReadiness, BackupReadinessProbe } from "@/modules/database-backup/backup-readiness";
import type { BackupSettings } from "@/modules/database-backup/backup-settings.schema";
import type { BackupAttempt } from "./backup-attempt.schema";
import type { BackupAttemptRepository } from "./backup-attempt.repository";
import { BackupCreationWorker } from "./backup-creation.worker";
import { backupLimitsFromEnv, type BackupLimits } from "./backup-artifact";

export interface BackupManagementStatus {
	settings: BackupSettings;
	readiness: BackupReadiness;
	nextScheduledRun: null;
	activeCreation: BackupAttempt | null;
	lastSuccessfulCreation: BackupAttempt | null;
	lastFailedCreation: BackupAttempt | null;
	lastCompleteDelivery: null;
	restoreTest: null;
	limits: BackupLimits | null;
}

@injectable()
export class BackupManagementService {
	constructor(
		@inject(TOKENS.BackupSettingsRepository) private readonly settings: BackupSettingsRepository,
		@inject(TOKENS.BackupReadinessProbe) private readonly readiness: BackupReadinessProbe,
		@inject(TOKENS.BackupAttemptRepository) private readonly attempts: BackupAttemptRepository,
		@inject(TOKENS.BackupCreationWorker) private readonly worker: BackupCreationWorker,
	) {}

	public async backupNow(actorAdminTelegramId: bigint): Promise<{ attempt: BackupAttempt; created: boolean }> {
		await this.worker.initialize();
		const result = await this.attempts.requestManual(actorAdminTelegramId);
		if (result.created) {
			try {
				this.worker.start(result.attempt);
			} catch (error) {
				await this.attempts.fail(result.attempt.id, "interrupted");
				throw error;
			}
		}
		return result;
	}

	public async getStatus(): Promise<BackupManagementStatus> {
		const [settings, readiness, activeCreation, lastSuccessfulCreation, lastFailedCreation] = await Promise.all([
			this.settings.getOrCreate(),
			this.readiness.check(),
			this.attempts.active(),
			this.attempts.lastSuccess(),
			this.attempts.lastFailure(),
		]);
		return {
			settings,
			readiness,
			nextScheduledRun: null,
			activeCreation,
			lastSuccessfulCreation,
			lastFailedCreation,
			lastCompleteDelivery: null,
			restoreTest: null,
			limits: (() => {
				try {
					return backupLimitsFromEnv();
				} catch {
					return null;
				}
			})(),
		};
	}
}
