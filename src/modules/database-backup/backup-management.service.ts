import { inject, injectable } from "tsyringe";
import { TOKENS } from "@/core/di/tokens";
import type { BackupSettingsRepository } from "@/modules/database-backup/backup-settings.repository";
import type { BackupReadiness, BackupReadinessProbe } from "@/modules/database-backup/backup-readiness";
import type { BackupSettings } from "@/modules/database-backup/backup-settings.schema";

export interface BackupManagementStatus {
	settings: BackupSettings;
	readiness: BackupReadiness;
	nextScheduledRun: null;
	activeCreation: null;
	lastSuccessfulCreation: null;
	lastCompleteDelivery: null;
	restoreTest: null;
}

@injectable()
export class BackupManagementService {
	constructor(
		@inject(TOKENS.BackupSettingsRepository) private readonly settings: BackupSettingsRepository,
		@inject(TOKENS.BackupReadinessProbe) private readonly readiness: BackupReadinessProbe,
	) {}

	public async getStatus(): Promise<BackupManagementStatus> {
		const [settings, readiness] = await Promise.all([this.settings.getOrCreate(), this.readiness.check()]);
		return {
			settings,
			readiness,
			nextScheduledRun: null,
			activeCreation: null,
			lastSuccessfulCreation: null,
			lastCompleteDelivery: null,
			restoreTest: null,
		};
	}
}
