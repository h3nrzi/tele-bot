import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BackupExecutorLock } from "@/modules/database-backup/backup-executor-lock";

const directories: string[] = [];
afterEach(async () => {
	for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

async function storage(): Promise<string> {
	const directory = await mkdtemp(path.join(os.tmpdir(), "backup-lock-test-"));
	directories.push(directory);
	return directory;
}

describe("Database Backup executor fence", () => {
	it("refuses a replacement while the previous owner is alive", async () => {
		const directory = await storage();
		const first = new BackupExecutorLock(directory);
		await first.acquire();
		await expect(new BackupExecutorLock(directory).acquire()).rejects.toThrow("still running");
		await first.release();
	});

	it("stops a crash survivor before assigning the fence to a replacement", async () => {
		const directory = await storage();
		const child = spawn("/bin/sh", ["-c", "exec sleep 20"], { detached: true, stdio: "ignore" });
		if (!child.pid) throw new Error("Could not start test child");
		const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
		const lockDirectory = path.join(directory, ".backup-executor.lock");
		await mkdir(lockDirectory);
		await writeFile(
			path.join(lockDirectory, "owner.json"),
			JSON.stringify({ pid: 2147483647, childGroups: [child.pid] }),
		);
		const next = new BackupExecutorLock(directory);
		await next.acquire();
		await closed;
		expect(child.signalCode).toBe("SIGKILL");
		await next.release();
	});
});
