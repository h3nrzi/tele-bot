import { inject, injectable } from "tsyringe";
import type { DbClient } from "@/core/database/client";
import { TOKENS } from "@/core/di/tokens";
import { backupSettings, type BackupSettings } from "@/modules/database-backup/backup-settings.schema";

export interface BackupSettingsRepository {
	getOrCreate(): Promise<BackupSettings>;
}

@injectable()
export class DrizzleBackupSettingsRepository implements BackupSettingsRepository {
	constructor(@inject(TOKENS.DbClient) private readonly db: DbClient) {}

	public async getOrCreate(): Promise<BackupSettings> {
		await this.db.insert(backupSettings).values({}).onConflictDoNothing();
		const [settings] = await this.db.select().from(backupSettings).limit(1);
		if (!settings) throw new Error("Backup settings are unavailable");
		return settings;
	}
}
