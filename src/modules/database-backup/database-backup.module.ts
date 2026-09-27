import type { DependencyContainer } from "tsyringe";
import { TOKENS } from "@/core/di/tokens";
import { BackupManagementService } from "@/modules/database-backup/backup-management.service";
import { DrizzleBackupSettingsRepository } from "@/modules/database-backup/backup-settings.repository";
import { SystemBackupReadinessProbe } from "@/modules/database-backup/backup-readiness";

export function registerDatabaseBackupModule(container: DependencyContainer): void {
	container.register(TOKENS.BackupSettingsRepository, { useClass: DrizzleBackupSettingsRepository });
	container.register(TOKENS.BackupReadinessProbe, { useClass: SystemBackupReadinessProbe });
	container.register(TOKENS.BackupManagementService, { useClass: BackupManagementService });
}
