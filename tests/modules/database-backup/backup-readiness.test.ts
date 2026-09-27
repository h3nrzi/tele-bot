import "reflect-metadata";
import { afterEach, describe, expect, it } from "vitest";
import { SystemBackupReadinessProbe } from "@/modules/database-backup/backup-readiness";

const original = {
	storage: process.env.BACKUP_STORAGE_DIR,
	recipient: process.env.BACKUP_AGE_RECIPIENT,
	path: process.env.PATH,
};

afterEach(() => {
	if (original.storage === undefined) delete process.env.BACKUP_STORAGE_DIR;
	else process.env.BACKUP_STORAGE_DIR = original.storage;
	if (original.recipient === undefined) delete process.env.BACKUP_AGE_RECIPIENT;
	else process.env.BACKUP_AGE_RECIPIENT = original.recipient;
	if (original.path === undefined) delete process.env.PATH;
	else process.env.PATH = original.path;
});

describe("Backup creation readiness", () => {
	it("reports missing host configuration and tools without exposing configured values", async () => {
		delete process.env.BACKUP_STORAGE_DIR;
		process.env.BACKUP_AGE_RECIPIENT = "secret-invalid-recipient";
		process.env.PATH = "";
		const result = await new SystemBackupReadinessProbe().check();
		expect(result).toEqual({
			ready: false,
			issues: ["storage_unconfigured", "pg_dump_unavailable", "age_unavailable", "recovery_key_invalid"],
			keyFingerprint: null,
		});
		expect(JSON.stringify(result)).not.toContain("secret-invalid-recipient");
	});

	it("distinguishes an unusable storage target from an unset target", async () => {
		process.env.BACKUP_STORAGE_DIR = "/a-directory-that-does-not-exist/secret-name";
		delete process.env.BACKUP_AGE_RECIPIENT;
		const result = await new SystemBackupReadinessProbe().check();
		expect(result.issues).toContain("storage_unwritable");
		expect(result.issues).toContain("recovery_key_invalid");
		expect(JSON.stringify(result)).not.toContain("secret-name");
	});
});
