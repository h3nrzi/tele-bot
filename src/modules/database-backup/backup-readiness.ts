import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { injectable } from "tsyringe";
import { backupLimitsFromEnv } from "./backup-artifact";

export type BackupReadinessIssue =
	| "storage_unconfigured"
	| "storage_unwritable"
	| "pg_dump_unavailable"
	| "age_unavailable"
	| "recovery_key_invalid"
	| "limits_invalid";

export interface BackupReadiness {
	ready: boolean;
	issues: BackupReadinessIssue[];
	keyFingerprint: string | null;
}

export interface BackupReadinessProbe {
	check(): Promise<BackupReadiness>;
}

function commandSucceeds(command: string, args: string[]): Promise<boolean> {
	return new Promise((resolve) => {
		const child = spawn(command, args, { stdio: ["pipe", "ignore", "ignore"], timeout: 5000 });
		child.stdin.end();
		child.once("error", () => resolve(false));
		child.once("close", (code) => resolve(code === 0));
	});
}

@injectable()
export class SystemBackupReadinessProbe implements BackupReadinessProbe {
	public async check(): Promise<BackupReadiness> {
		const issues: BackupReadinessIssue[] = [];
		try {
			backupLimitsFromEnv();
		} catch {
			issues.push("limits_invalid");
		}
		const directory = process.env.BACKUP_STORAGE_DIR?.trim();
		if (!directory) {
			issues.push("storage_unconfigured");
		} else {
			try {
				const details = await stat(directory);
				if (!details.isDirectory()) throw new Error("not directory");
				await access(directory, constants.W_OK | constants.X_OK);
			} catch {
				issues.push("storage_unwritable");
			}
		}

		const [dumpAvailable, ageAvailable] = await Promise.all([
			commandSucceeds("pg_dump", ["--version"]),
			commandSucceeds("age", ["--version"]),
		]);
		if (!dumpAvailable) issues.push("pg_dump_unavailable");
		if (!ageAvailable) issues.push("age_unavailable");

		const recipient = process.env.BACKUP_AGE_RECIPIENT?.trim();
		let keyFingerprint: string | null = null;
		if (!recipient || !/^age1[023456789acdefghjklmnpqrstuvwxyz]{58}$/.test(recipient)) {
			issues.push("recovery_key_invalid");
		} else if (ageAvailable && !(await commandSucceeds("age", ["-r", recipient, "-o", "/dev/null"]))) {
			issues.push("recovery_key_invalid");
		} else if (ageAvailable) {
			keyFingerprint = createHash("sha256").update(recipient).digest("hex");
		}

		return { ready: issues.length === 0, issues, keyFingerprint };
	}
}
