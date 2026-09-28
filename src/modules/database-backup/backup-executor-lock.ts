import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";

interface Owner {
	pid: number;
	childGroups: number[];
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** A host-local fence that survives loss of the PostgreSQL connection. */
export class BackupExecutorLock {
	private readonly lockPath: string;
	private owned = false;
	private readonly childGroups = new Set<number>();

	constructor(directory: string) {
		this.lockPath = path.join(directory, ".backup-executor.lock");
	}

	private async owner(): Promise<Owner | "missing" | "invalid"> {
		try {
			const value: unknown = JSON.parse(await readFile(path.join(this.lockPath, "owner.json"), "utf8"));
			if (typeof value !== "object" || value === null || !("pid" in value)) return "invalid";
			const owner = value as Owner;
			return Number.isSafeInteger(owner.pid) && owner.pid > 0 ? owner : "invalid";
		} catch (error) {
			return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "invalid";
		}
	}

	private async record(): Promise<void> {
		const temporary = path.join(this.lockPath, `owner.${process.pid}.part`);
		const file = await open(temporary, "w", 0o600);
		try {
			await file.writeFile(JSON.stringify({ pid: process.pid, childGroups: [...this.childGroups] }));
			await file.sync();
		} finally {
			await file.close();
		}
		await rename(temporary, path.join(this.lockPath, "owner.json"));
		const directory = await open(this.lockPath, "r");
		try {
			await directory.sync();
		} finally {
			await directory.close();
		}
	}

	public async acquire(recoverOwnerless = false): Promise<void> {
		if (this.owned) return;
		for (let attempt = 0; attempt < 20; attempt++) {
			try {
				await mkdir(this.lockPath, { mode: 0o700 });
				this.owned = true;
				try {
					await this.record();
				} catch (error) {
					this.owned = false;
					await rm(this.lockPath, { recursive: true, force: true });
					throw error;
				}
				return;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			}
			let owner = await this.owner();
			if (owner === "missing") {
				await pause(100);
				owner = await this.owner();
				if (owner === "missing" && recoverOwnerless) {
					// The database recovery lock excludes a live initializer. No child can launch before owner.json is durable.
					await rm(this.lockPath, { recursive: true, force: true });
					continue;
				}
			}
			if (owner === "missing" || owner === "invalid")
				throw new Error("Backup executor ownership cannot be established");
			if (alive(owner.pid)) throw new Error("Another backup executor is still running");
			for (const group of owner.childGroups ?? []) {
				if (!Number.isSafeInteger(group) || group <= 0) throw new Error("Invalid backup child ownership");
				try {
					process.kill(-group, "SIGKILL");
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
				}
				for (let i = 0; i < 50 && alive(-group); i++) await pause(100);
				if (alive(-group)) throw new Error("Previous backup child has not stopped");
			}
			// The repository's advisory lock serializes stale-owner retirement.
			const retired = `${this.lockPath}.stale.${process.pid}`;
			try {
				await rename(this.lockPath, retired);
				await rm(retired, { recursive: true, force: true });
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
		}
		throw new Error("Backup executor lock is unavailable");
	}

	public async trackChild(group: number): Promise<void> {
		if (!this.owned) throw new Error("Backup executor lock is not held");
		this.childGroups.add(group);
		await this.record();
	}

	public async clearChild(group: number): Promise<void> {
		if (alive(-group)) {
			try {
				process.kill(-group, "SIGKILL");
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
			}
			for (let i = 0; i < 50 && alive(-group); i++) await pause(100);
			if (alive(-group)) throw new Error("Backup child process group has not stopped");
		}
		this.childGroups.delete(group);
		if (this.owned) await this.record();
	}

	public async release(): Promise<void> {
		if (!this.owned) return;
		if (this.childGroups.size > 0) throw new Error("Cannot release running backup children");
		await rm(this.lockPath, { recursive: true });
		this.owned = false;
	}
}
