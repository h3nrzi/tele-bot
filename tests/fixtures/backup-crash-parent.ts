import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { BackupExecutorLock } from "../../src/modules/database-backup/backup-executor-lock";
import { SystemBackupArtifactCreator } from "../../src/modules/database-backup/backup-artifact";

const directory = process.env.BACKUP_STORAGE_DIR;
if (!directory) throw new Error("BACKUP_STORAGE_DIR is required");
if (process.env.BACKUP_CRASH_MODE === "ownerless") {
	await mkdir(path.join(directory, ".backup-executor.lock"));
	process.stdout.write(`READY ${process.pid}\n`);
	setInterval(() => {}, 1000);
} else if (process.env.BACKUP_CRASH_MODE === "pipeline") {
	const id = process.env.BACKUP_TEST_ATTEMPT_ID;
	if (!id) throw new Error("BACKUP_TEST_ATTEMPT_ID is required");
	const recipient = process.env.BACKUP_AGE_RECIPIENT!;
	const creator = new SystemBackupArtifactCreator();
	void creator.create(id, new Date(), createHash("sha256").update(recipient).digest("hex"));
	let pid: number | null = null;
	for (let i = 0; i < 500 && !pid; i++) {
		try {
			pid = Number(await readFile(path.join(directory, "exporter.pid"), "utf8"));
		} catch {
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
	}
	if (!pid) throw new Error("Controlled exporter did not start");
	process.stdout.write(`READY ${pid}\n`);
	setInterval(() => {}, 1000);
} else {
	const lock = new BackupExecutorLock(directory);
	await lock.acquire();
	const child = spawn("/bin/sh", ["-c", "exec sleep 30"], { detached: true, stdio: "ignore" });
	if (!child.pid) throw new Error("Could not start controlled exporter");
	await lock.trackChild(child.pid);
	process.stdout.write(`READY ${child.pid}\n`);
	setInterval(() => {}, 1000);
}
